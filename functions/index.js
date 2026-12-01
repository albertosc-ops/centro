/* ====================================================================
   CENTRO v16 — Cloud Function geminiProxy
   --------------------------------------------------------------------
   Proxy autenticado a la Generative Language API (Gemini).
   - Verifica Firebase Auth ID Token y dominio @labertsl.com
   - Lee la API key desde un Secret (GEMINI_API_KEY)
   - Rate limit por usuario: 30 llamadas/minuto
   - Hard cap global: 1500 llamadas/día por proyecto
   - Normaliza la respuesta a {text, usage}
   ==================================================================== */

const { onRequest } = require('firebase-functions/v2/https');
const { defineSecret } = require('firebase-functions/params');
const { setGlobalOptions } = require('firebase-functions/v2');
const logger = require('firebase-functions/logger');
const admin = require('firebase-admin');
const fetch = require('node-fetch');

if (!admin.apps.length) admin.initializeApp();

setGlobalOptions({ region: 'europe-west1', maxInstances: 5 });

const GEMINI_API_KEY = defineSecret('GEMINI_API_KEY');

const ORG_DOMAIN = 'labertsl.com';
const DEFAULT_MODEL = 'gemini-2.5-flash';
const USER_RPM_LIMIT = 30;          // calls per minute per user
const DAILY_HARD_CAP = 1500;        // calls per day across whole project
const FETCH_TIMEOUT_MS = 25_000;

/* ---------- Rate limit en memoria por instancia ----------
   Cloud Functions v2 puede tener varias instancias; este limiter es
   suficiente como freno-defensivo en el camino caliente. El hard cap
   diario sí se persiste en Firestore para que sea global. */
const RPM_BUCKETS = new Map();   // uid -> [{ts}, ...]

function checkUserRpm(uid) {
  const now = Date.now();
  const cutoff = now - 60_000;
  let bucket = RPM_BUCKETS.get(uid) || [];
  bucket = bucket.filter(t => t > cutoff);
  if (bucket.length >= USER_RPM_LIMIT) {
    RPM_BUCKETS.set(uid, bucket);
    return false;
  }
  bucket.push(now);
  RPM_BUCKETS.set(uid, bucket);
  return true;
}

/* ---------- Hard cap diario en Firestore ----------
   Documento: meta/geminiUsage/YYYY-MM-DD { count: <int>, updated: ts }
*/
async function checkAndIncrementDailyCap() {
  const day = new Date().toISOString().slice(0, 10); // YYYY-MM-DD UTC
  const ref = admin.firestore().collection('meta').doc('geminiUsage')
    .collection('days').doc(day);
  let allowed = true;
  let newCount = 0;
  await admin.firestore().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const current = (snap.exists && snap.data().count) || 0;
    if (current >= DAILY_HARD_CAP) {
      allowed = false;
      newCount = current;
      return;
    }
    newCount = current + 1;
    tx.set(ref, {
      count: newCount,
      updated: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });
  });
  return { allowed, count: newCount };
}

/* ---------- Helpers ---------- */
function sendError(res, status, code, message, extra) {
  res.set('Cache-Control', 'no-store');
  res.status(status).json(Object.assign({ error: { code, message } }, extra || {}));
}

function corsHeaders(res, req) {
  // Same-origin via Firebase Hosting rewrite ⇒ CORS no debería disparar.
  // Permitimos same-origin explícitamente para entornos de prueba.
  const origin = req.headers.origin || '';
  res.set('Vary', 'Origin');
  if (origin) res.set('Access-Control-Allow-Origin', origin);
  res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.set('Access-Control-Max-Age', '600');
}

async function verifyCaller(req) {
  const authHeader = req.headers.authorization || '';
  const m = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!m) return { error: { status: 401, code: 'no_token', message: 'Falta header Authorization Bearer.' } };
  let decoded;
  try {
    decoded = await admin.auth().verifyIdToken(m[1]);
  } catch (e) {
    return { error: { status: 401, code: 'bad_token', message: 'ID token inválido o expirado.' } };
  }
  const email = (decoded.email || '').toLowerCase();
  if (!email.endsWith('@' + ORG_DOMAIN)) {
    return { error: { status: 403, code: 'wrong_domain', message: 'Acceso restringido a @' + ORG_DOMAIN + '.' } };
  }
  if (decoded.email_verified === false) {
    return { error: { status: 403, code: 'email_unverified', message: 'Email no verificado.' } };
  }
  return { uid: decoded.uid, email };
}

/* ---------- Construcción del payload de Gemini ----------
   Aceptamos dos formatos de entrada para máxima flexibilidad:

   A) { messages: [{role:'user'|'model'|'system', text:'...'}, ...],
        model, temperature, maxTokens, responseMimeType }
   B) { contents: [...Gemini-native...], systemInstruction, generationConfig, model }

   Ambos producen un body compatible con generativelanguage.googleapis.com.
*/
function buildGeminiBody(input) {
  const out = {};
  if (Array.isArray(input.contents)) {
    out.contents = input.contents;
    if (input.systemInstruction) out.systemInstruction = input.systemInstruction;
    if (input.generationConfig) out.generationConfig = input.generationConfig;
  } else if (Array.isArray(input.messages)) {
    const sys = input.messages.filter(m => m && m.role === 'system')
      .map(m => m.text || m.content || '').filter(Boolean).join('\n\n');
    const turns = input.messages.filter(m => m && m.role !== 'system').map(m => ({
      role: m.role === 'assistant' ? 'model' : (m.role || 'user'),
      parts: [{ text: String(m.text || m.content || '') }],
    }));
    out.contents = turns.length ? turns : [{ role: 'user', parts: [{ text: '' }] }];
    if (sys) out.systemInstruction = { parts: [{ text: sys }] };
  } else {
    out.contents = [{ role: 'user', parts: [{ text: '' }] }];
  }
  const gc = out.generationConfig || {};
  if (input.temperature != null && gc.temperature == null) gc.temperature = Number(input.temperature);
  if (input.maxTokens != null && gc.maxOutputTokens == null) gc.maxOutputTokens = Number(input.maxTokens);
  if (input.responseMimeType && !gc.responseMimeType) gc.responseMimeType = input.responseMimeType;
  out.generationConfig = gc;
  return out;
}

function pickModel(input) {
  const m = String(input.model || DEFAULT_MODEL).trim();
  // Lista blanca para evitar abusos.
  const ALLOW = ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-1.5-flash', 'gemini-1.5-pro'];
  return ALLOW.indexOf(m) >= 0 ? m : DEFAULT_MODEL;
}

function fetchWithTimeout(url, opts, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('Timeout llamando a Gemini.')), ms);
    fetch(url, opts).then(r => { clearTimeout(t); resolve(r); }, e => { clearTimeout(t); reject(e); });
  });
}

/* ---------- Cloud Function ---------- */
exports.geminiProxy = onRequest(
  { secrets: [GEMINI_API_KEY], cors: false, timeoutSeconds: 30, memory: '256MiB' },
  async (req, res) => {
    corsHeaders(res, req);
    if (req.method === 'OPTIONS') { res.status(204).send(''); return; }
    if (req.method !== 'POST') return sendError(res, 405, 'method', 'Solo POST.');

    // Limitar tamaño básico
    const ct = (req.headers['content-type'] || '').toLowerCase();
    if (ct.indexOf('application/json') < 0) {
      return sendError(res, 415, 'bad_ct', 'Content-Type debe ser application/json.');
    }

    const auth = await verifyCaller(req);
    if (auth.error) return sendError(res, auth.error.status, auth.error.code, auth.error.message);

    if (!checkUserRpm(auth.uid)) {
      return sendError(res, 429, 'rpm', 'Demasiadas peticiones por minuto. Espera unos segundos.');
    }

    let body = req.body;
    if (typeof body === 'string') {
      try { body = JSON.parse(body); } catch (e) { return sendError(res, 400, 'bad_json', 'JSON inválido.'); }
    }
    if (!body || typeof body !== 'object') {
      return sendError(res, 400, 'no_body', 'Body vacío.');
    }

    let cap;
    try {
      cap = await checkAndIncrementDailyCap();
    } catch (e) {
      logger.error('Daily cap check failed', e);
      return sendError(res, 500, 'cap_err', 'No se pudo comprobar el cap diario.');
    }
    if (!cap.allowed) {
      return sendError(res, 429, 'daily_cap',
        'Se ha alcanzado el límite diario de llamadas a Gemini ('+DAILY_HARD_CAP+'). Reintenta mañana.');
    }

    const model = pickModel(body);
    const geminiBody = buildGeminiBody(body);
    const key = GEMINI_API_KEY.value();
    if (!key) {
      logger.error('GEMINI_API_KEY no configurado (defineSecret vacío).');
      return sendError(res, 500, 'no_key', 'API key del proveedor IA no configurada en el servidor.');
    }
    const url = 'https://generativelanguage.googleapis.com/v1beta/models/' +
      encodeURIComponent(model) + ':generateContent?key=' + encodeURIComponent(key);

    let upstream;
    try {
      upstream = await fetchWithTimeout(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(geminiBody),
      }, FETCH_TIMEOUT_MS);
    } catch (e) {
      logger.error('Upstream fetch failed', { msg: e && e.message });
      return sendError(res, 502, 'upstream', 'No se pudo contactar con Gemini: ' + (e && e.message || 'error'));
    }

    const text = await upstream.text();
    let parsed;
    try { parsed = text ? JSON.parse(text) : {}; } catch (e) { parsed = { raw: text }; }

    if (!upstream.ok) {
      logger.warn('Upstream non-200', { status: upstream.status, body: text.slice(0, 400) });
      return sendError(res, upstream.status === 429 ? 429 : (upstream.status >= 500 ? 502 : 400),
        'upstream_'+upstream.status,
        (parsed && parsed.error && parsed.error.message) || ('Gemini devolvió HTTP '+upstream.status));
    }

    // Normalización
    let outText = '';
    try { outText = parsed.candidates[0].content.parts.map(p => p.text || '').join(''); } catch (e) {}
    const usage = parsed.usageMetadata || null;
    const blockReason = (parsed.promptFeedback && parsed.promptFeedback.blockReason) || null;

    res.set('Cache-Control', 'no-store');
    res.status(200).json({
      text: outText,
      usage: usage,
      blockReason: blockReason,
      model: model,
      raw: parsed,                 // útil para clientes que esperan candidates[]
      meta: { dailyCount: cap.count, dailyCap: DAILY_HARD_CAP }
    });
  }
);

/* ====================================================================
   CENTRO v18 — Cloud Function telegramWebhook
   --------------------------------------------------------------------
   Bot de Telegram para agentes de campo.
   - Recibe texto / fotos / audio del agente
   - Identifica activo (por mención M07449 o sesión activa)
   - Procesa fotos con Gemini Vision, audio con Gemini transcripción
   - Guarda en activos/{aid}/visitas/{ts}
   - Responde por Telegram con confirmación
   ==================================================================== */

const TELEGRAM_BOT_TOKEN = defineSecret('TELEGRAM_BOT_TOKEN');

const TG_BASE = 'https://api.telegram.org';

async function tgSendMessage(token, chatId, text, opts) {
  return fetch(`${TG_BASE}/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({ chat_id: chatId, text: text.slice(0, 4000), parse_mode: 'Markdown' }, opts || {}))
  });
}

async function tgGetFileUrl(token, fileId) {
  const r = await fetch(`${TG_BASE}/bot${token}/getFile?file_id=${encodeURIComponent(fileId)}`);
  const j = await r.json();
  if (!j.ok) throw new Error('Telegram getFile: ' + (j.description || 'fail'));
  return `${TG_BASE}/file/bot${token}/${j.result.file_path}`;
}

async function fetchToBase64(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error('Download ' + r.status);
  const buf = await r.buffer();
  return buf.toString('base64');
}

async function fetchAsBuffer(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error('Download ' + r.status);
  return await r.buffer();
}

function extFromMime(m) {
  if (!m) return 'bin';
  const map = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
    'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/wav': 'wav',
    'video/mp4': 'mp4' };
  if (map[m]) return map[m];
  const after = m.split('/')[1] || 'bin';
  return after.replace(/[^a-z0-9]/gi, '').slice(0, 6) || 'bin';
}

async function uploadMediaToStorage(buf, aid, visitaId, kind, mimeType) {
  const ext = extFromMime(mimeType) || (kind === 'foto' ? 'jpg' : (kind === 'audio' ? 'ogg' : 'bin'));
  const path = 'media/' + aid + '/' + visitaId + '/' + kind + '.' + ext;
  const bucket = admin.storage().bucket();
  const file = bucket.file(path);
  const downloadToken = require('crypto').randomBytes(16).toString('hex');
  await file.save(buf, {
    metadata: {
      contentType: mimeType || 'application/octet-stream',
      metadata: { firebaseStorageDownloadTokens: downloadToken }
    },
    resumable: false
  });
  const encoded = encodeURIComponent(path);
  const url = `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encoded}?alt=media&token=${downloadToken}`;
  return { url, path };
}

async function geminiVisionDescribe(apiKey, imageUrl, captionPrompt) {
  const b64 = await fetchToBase64(imageUrl);
  const body = {
    contents: [{
      role: 'user',
      parts: [
        { text: 'Eres Meri, asistente de CENTRO. Describe brevemente (máx 100 palabras) lo relevante de esta foto para una visita de campo a un activo inmobiliario: estado del inmueble, ocupación, daños visibles, vecinos, contexto. ' + (captionPrompt ? 'Comentario del agente: ' + captionPrompt : '') },
        { inline_data: { mime_type: 'image/jpeg', data: b64 } }
      ]
    }],
    generationConfig: { temperature: 0.3, maxOutputTokens: 400 }
  };
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const j = await r.json();
  if (!r.ok) throw new Error('Gemini Vision ' + r.status + ': ' + (j.error && j.error.message || ''));
  try { return j.candidates[0].content.parts.map(p => p.text || '').join('').trim(); } catch (e) { return '(sin descripción)'; }
}

async function geminiTranscribe(apiKey, audioUrl, mimeType) {
  const b64 = await fetchToBase64(audioUrl);
  const body = {
    contents: [{
      role: 'user',
      parts: [
        { text: 'Transcribe este audio en español. Devuelve solo el texto, sin comentarios.' },
        { inline_data: { mime_type: mimeType || 'audio/ogg', data: b64 } }
      ]
    }],
    generationConfig: { temperature: 0, maxOutputTokens: 800 }
  };
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const j = await r.json();
  if (!r.ok) throw new Error('Gemini Audio ' + r.status + ': ' + (j.error && j.error.message || ''));
  try { return j.candidates[0].content.parts.map(p => p.text || '').join('').trim(); } catch (e) { return '(no se pudo transcribir)'; }
}

async function getActiveSession(chatId) {
  const ref = admin.firestore().collection('telegramSessions').doc(String(chatId));
  const snap = await ref.get();
  return snap.exists ? snap.data() : null;
}

async function setActiveSession(chatId, aid) {
  await admin.firestore().collection('telegramSessions').doc(String(chatId)).set({
    activo: aid,
    updated: admin.firestore.FieldValue.serverTimestamp()
  }, { merge: true });
}

async function saveVisita(aid, chatId, agentName, payload) {
  const ref = admin.firestore().collection('activos').doc(aid).collection('visitas').doc();
  await ref.set(Object.assign({
    aid,
    chatId: String(chatId),
    agente: agentName || '',
    canal: 'telegram',
    ts: admin.firestore.FieldValue.serverTimestamp()
  }, payload));
  return ref.id;
}

async function archiveMedia(aid, chatId, agentName, kind, telegramUrl, mimeType, payload) {
  // Crear primero el doc para tener visitaId, luego subir bytes y actualizar
  const docRef = admin.firestore().collection('activos').doc(aid).collection('visitas').doc();
  await docRef.set(Object.assign({
    aid,
    chatId: String(chatId),
    agente: agentName || '',
    canal: 'telegram',
    type: kind,
    archiveStatus: 'pending',
    ts: admin.firestore.FieldValue.serverTimestamp()
  }, payload));
  let mediaUrl = null, mediaPath = null;
  try {
    const buf = await fetchAsBuffer(telegramUrl);
    const up = await uploadMediaToStorage(buf, aid, docRef.id, kind, mimeType);
    mediaUrl = up.url; mediaPath = up.path;
  } catch (e) {
    logger.warn('archiveMedia failed', { msg: e && e.message, aid, visitaId: docRef.id });
  }
  await docRef.set({
    mediaUrl: mediaUrl,
    mediaPath: mediaPath,
    archiveStatus: mediaUrl ? 'archived' : 'failed'
  }, { merge: true });
  return { id: docRef.id, mediaUrl };
}

function findActivoId(text) {
  if (!text) return null;
  const m = text.match(/M\d{4,7}/i);
  return m ? m[0].toUpperCase() : null;
}

/* ====================================================================
   CENTRO v18 — Cloud Function pushTest
   Envía una push notification al usuario autenticado (a todos sus tokens
   guardados en centro/{uid}.fcmTokens).
   ==================================================================== */
exports.pushTest = onRequest(
  { region: 'europe-west1', cors: false, timeoutSeconds: 30, memory: '256MiB' },
  async (req, res) => {
    res.set('Access-Control-Allow-Origin', req.headers.origin || '*');
    res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    if (req.method === 'OPTIONS') { res.status(204).send(''); return; }
    if (req.method !== 'POST') { res.status(405).json({ error: 'Solo POST' }); return; }

    const authHeader = req.headers.authorization || '';
    const m = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!m) { res.status(401).json({ error: 'no_token' }); return; }
    let decoded;
    try { decoded = await admin.auth().verifyIdToken(m[1]); }
    catch (e) { res.status(401).json({ error: 'bad_token' }); return; }
    const email = (decoded.email || '').toLowerCase();
    if (!email.endsWith('@labertsl.com')) { res.status(403).json({ error: 'wrong_domain' }); return; }

    const body = req.body || {};
    const title = (body.title || 'CENTRO').slice(0, 120);
    const text = (body.body || 'Notificación de prueba').slice(0, 240);

    try {
      const snap = await admin.firestore().collection('centro').doc(decoded.uid).get();
      if (!snap.exists) { res.status(404).json({ ok: false, error: 'sin_doc' }); return; }
      const tokens = (snap.data().fcmTokens) || [];
      if (!tokens.length) { res.status(404).json({ ok: false, error: 'sin_tokens' }); return; }

      const messaging = admin.messaging();
      const results = await messaging.sendEachForMulticast({
        tokens: tokens,
        notification: { title: title, body: text },
        webpush: {
          fcmOptions: { link: body.url || 'https://tool.labertsl.com' }
        }
      });

      // Limpiar tokens inválidos
      const badTokens = [];
      results.responses.forEach((r, i) => {
        if (!r.success && r.error && /registration-token-not-registered|invalid-registration-token/i.test(r.error.code || '')) {
          badTokens.push(tokens[i]);
        }
      });
      if (badTokens.length) {
        await admin.firestore().collection('centro').doc(decoded.uid).update({
          fcmTokens: admin.firestore.FieldValue.arrayRemove(...badTokens)
        });
      }

      res.json({ ok: true, success: results.successCount, failure: results.failureCount, cleaned: badTokens.length });
    } catch (e) {
      logger.error('pushTest error', { msg: e && e.message });
      res.status(500).json({ ok: false, error: (e && e.message) || 'error' });
    }
  }
);

exports.telegramWebhook = onRequest(
  { secrets: [TELEGRAM_BOT_TOKEN, GEMINI_API_KEY], cors: false, timeoutSeconds: 60, memory: '512MiB' },
  async (req, res) => {
    if (req.method !== 'POST') { res.status(200).send('OK'); return; }
    const update = req.body || {};
    const msg = update.message || update.edited_message;
    if (!msg) { res.sendStatus(200); return; }

    const chatId = msg.chat && msg.chat.id;
    const userName = ((msg.from && msg.from.first_name) || '') + ((msg.from && msg.from.last_name) ? ' ' + msg.from.last_name : '');
    const text = msg.text || msg.caption || '';
    const tgToken = TELEGRAM_BOT_TOKEN.value();
    const geminiKey = GEMINI_API_KEY.value();

    res.sendStatus(200); // ACK rápido a Telegram

    try {
      if (!chatId) return;

      // Comandos
      if (text.startsWith('/start')) {
        await tgSendMessage(tgToken, chatId,
          '*👋 Soy Meri*, asistente IA de CENTRO para agentes de campo.\n\n' +
          'Cómo usarme:\n' +
          '• Empieza con el ID del activo (ej. `M07449`) o usa `/activo M07449`\n' +
          '• Envía texto, fotos o audios sobre la visita\n' +
          '• Yo lo guardo en CENTRO y resumo lo importante\n\n' +
          '`/activo <ID>` — cambiar de activo\n' +
          '`/donde` — ver activo actual\n' +
          '`/fin` — cerrar sesión');
        return;
      }
      if (text.startsWith('/donde') || text.startsWith('/dónde')) {
        const s = await getActiveSession(chatId);
        await tgSendMessage(tgToken, chatId, s && s.activo ? `📍 Activo actual: *${s.activo}*` : 'Aún no hay activo. Manda su ID (ej. `M07449`).');
        return;
      }
      if (text.startsWith('/fin')) {
        await admin.firestore().collection('telegramSessions').doc(String(chatId)).delete().catch(()=>{});
        await tgSendMessage(tgToken, chatId, '👋 Sesión cerrada.');
        return;
      }
      if (text.startsWith('/activo')) {
        const id = findActivoId(text.replace('/activo','').trim());
        if (!id) { await tgSendMessage(tgToken, chatId, 'Formato: `/activo M07449`'); return; }
        await setActiveSession(chatId, id);
        await tgSendMessage(tgToken, chatId, `📍 Sesión activa: *${id}*\nMándame fotos, audios o notas.`);
        return;
      }

      // Detectar ID en texto y establecerlo si no hay sesión
      const mentionedId = findActivoId(text);
      let session = await getActiveSession(chatId);
      let aid = (session && session.activo) || null;
      if (mentionedId && (!aid || mentionedId !== aid)) {
        aid = mentionedId;
        await setActiveSession(chatId, aid);
      }

      if (!aid) {
        await tgSendMessage(tgToken, chatId, '⚠️ Primero dime el activo (ej. `M07449`) o usa `/activo M07449`.');
        return;
      }

      // Foto
      if (msg.photo && msg.photo.length) {
        const fileId = msg.photo[msg.photo.length - 1].file_id;
        const url = await tgGetFileUrl(tgToken, fileId);
        const desc = await geminiVisionDescribe(geminiKey, url, text);
        await archiveMedia(aid, chatId, userName, 'foto', url, 'image/jpeg', {
          telegramFileId: fileId,
          telegramFileUrl: url,
          caption: text,
          descripcion: desc
        });
        await tgSendMessage(tgToken, chatId, `✓ Foto guardada en *${aid}*\n\n📝 ${desc}`);
        return;
      }

      // Audio / voz
      if (msg.voice || msg.audio) {
        const m = msg.voice || msg.audio;
        const fileId = m.file_id;
        const url = await tgGetFileUrl(tgToken, fileId);
        const mime = m.mime_type || 'audio/ogg';
        const transcript = await geminiTranscribe(geminiKey, url, mime);
        await archiveMedia(aid, chatId, userName, 'audio', url, mime, {
          telegramFileId: fileId,
          telegramFileUrl: url,
          durationSec: m.duration || 0,
          transcript
        });
        await tgSendMessage(tgToken, chatId, `✓ Audio transcrito y guardado en *${aid}*\n\n🎙️ ${transcript}`);
        return;
      }

      // Texto / nota
      if (text) {
        await saveVisita(aid, chatId, userName, { type: 'nota', texto: text });
        await tgSendMessage(tgToken, chatId, `✓ Nota guardada en *${aid}*.`);
        return;
      }

      await tgSendMessage(tgToken, chatId, 'Formato no soportado todavía. Manda texto, foto o audio.');
    } catch (e) {
      logger.error('telegramWebhook error', { msg: e && e.message, stack: e && e.stack });
      try { await tgSendMessage(tgToken, chatId, '⚠️ Error procesando: ' + (e && e.message || 'desconocido')); } catch (e2) {}
    }
  }
);

/* ====================================================================
   CENTRO v19 — Seguimiento de móviles (Traccar Client → Firestore)
   --------------------------------------------------------------------
   El móvil Android lleva la app gratuita "Traccar Client" apuntando a
     https://tool.labertsl.com/api/track/<ID_DISPOSITIVO>
   El ID lo genera CENTRO al dar de alta el móvil (pestaña Seguimiento)
   y hace de clave: si no existe en tracking/{id} o está pausado, se
   rechaza. Acepta los tres formatos que ha usado Traccar Client:
   query string (OsmAnd), form-urlencoded y JSON (v9+).
   ==================================================================== */
const { onSchedule } = require('firebase-functions/v2/scheduler');

const TRK_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;
const TRK_MAX_POINTS = 500;
const TRK_RETENTION_DAYS = 90;
const TRK_DEV_CACHE = new Map(); // id -> {ts, data}

async function trkGetDevice(id) {
  const c = TRK_DEV_CACHE.get(id);
  if (c && Date.now() - c.ts < 60_000) return c.data;
  const snap = await admin.firestore().collection('tracking').doc(id).get();
  const data = snap.exists ? snap.data() : null;
  TRK_DEV_CACHE.set(id, { ts: Date.now(), data });
  return data;
}

function trkNum(v) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function trkTime(v) {
  const now = Date.now();
  let t = null;
  if (v !== undefined && v !== null && v !== '') {
    const n = Number(v);
    if (Number.isFinite(n)) t = n < 1e11 ? n * 1000 : n;   // segundos o ms
    else { const p = Date.parse(String(v)); if (Number.isFinite(p)) t = p; }
  }
  if (!t || t > now + 10 * 60_000) t = now;
  return t;
}

/* Normaliza todos los formatos a [{lat,lon,acc,vel(km/h),rumbo,alt,bat,carga,ts}] */
function trkExtract(req) {
  const out = [];
  const body = (req.body && typeof req.body === 'object') ? req.body : {};
  const q = req.query || {};

  // Formato JSON (Traccar Client v9+): {location:{coords:{...},timestamp,battery}, device_id}
  let locs = body.location;
  if (locs && typeof locs === 'object') {
    if (!Array.isArray(locs)) locs = [locs];
    for (const l of locs) {
      const c = (l && l.coords) || {};
      const sp = trkNum(c.speed);
      const bl = l && l.battery ? trkNum(l.battery.level) : null;
      out.push({
        lat: trkNum(c.latitude), lon: trkNum(c.longitude),
        acc: trkNum(c.accuracy),
        vel: sp !== null && sp >= 0 ? Math.round(sp * 3.6 * 10) / 10 : null,  // m/s → km/h
        rumbo: trkNum(c.heading), alt: trkNum(c.altitude),
        bat: bl !== null ? Math.round(bl <= 1 ? bl * 100 : bl) : null,
        carga: l && l.battery ? !!l.battery.is_charging : null,
        ts: trkTime(l && l.timestamp)
      });
    }
    return out;
  }

  // Formato OsmAnd (query o form): lat, lon, timestamp, speed(nudos), bearing, altitude, accuracy, batt
  const p = Object.assign({}, q, body);
  let lat = trkNum(p.lat), lon = trkNum(p.lon);
  if ((lat === null || lon === null) && typeof p.location === 'string' && p.location.includes(',')) {
    const [a, b] = p.location.split(',');
    lat = trkNum(a); lon = trkNum(b);
  }
  const kn = trkNum(p.speed);
  out.push({
    lat, lon, acc: trkNum(p.accuracy) ?? trkNum(p.hdop),
    vel: kn !== null && kn >= 0 ? Math.round(kn * 1.852 * 10) / 10 : null,  // nudos → km/h
    rumbo: trkNum(p.bearing), alt: trkNum(p.altitude),
    bat: trkNum(p.batt), carga: p.charge !== undefined ? String(p.charge) === 'true' : null,
    ts: trkTime(p.timestamp)
  });
  return out;
}

/* ¿Cae el punto dentro del horario configurado? (hora de Madrid) */
function trkEnHorario(dev, ts) {
  const h = dev && dev.horario;
  if (!h || !h.activo) return true;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Madrid', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false
  }).formatToParts(new Date(ts));
  const get = (t) => (parts.find((x) => x.type === t) || {}).value;
  const dow = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }[get('weekday')];
  const hhmm = `${get('hour')}:${get('minute')}`.replace(/^24/, '00');
  const dias = Array.isArray(h.dias) && h.dias.length ? h.dias : [1, 2, 3, 4, 5];
  const desde = h.desde || '08:00';
  const hasta = h.hasta || '20:00';
  if (hasta >= desde) {
    // Horario dentro del mismo día (p. ej. 08:00–20:00)
    if (!dias.includes(dow)) return false;
    return hhmm >= desde && hhmm <= hasta;
  }
  // Horario que cruza la medianoche (p. ej. 20:00–07:00): vale si hhmm >= desde O hhmm <= hasta.
  // La parte de madrugada pertenece al turno que empezó el día anterior.
  if (hhmm >= desde) return dias.includes(dow);
  if (hhmm <= hasta) return dias.includes(dow === 1 ? 7 : dow - 1);
  return false;
}

exports.trackIngest = onRequest(
  { cors: false, timeoutSeconds: 30, memory: '256MiB', maxInstances: 3 },
  async (req, res) => {
    try {
      if (req.method !== 'POST' && req.method !== 'GET') { res.status(405).send('Method'); return; }
      const segs = String(req.path || '').split('/').filter(Boolean);
      const id = segs[segs.length - 1];
      if (!id || !TRK_ID_RE.test(id)) { res.status(404).send('Unknown'); return; }

      const dev = await trkGetDevice(id);
      if (!dev || dev.borrado) { res.status(404).send('Unknown'); return; }
      if (dev.activo === false) { res.status(200).send('Paused'); return; }  // 200: que el móvil no reintente

      const pts = trkExtract(req)
        .filter((p) => p.lat !== null && p.lon !== null
          && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180
          && !(p.lat === 0 && p.lon === 0))
        .slice(0, TRK_MAX_POINTS);
      if (!pts.length) { res.status(400).send('No location'); return; }

      const keep = pts.filter((p) => trkEnHorario(dev, p.ts));
      if (!keep.length) { res.status(200).send('Out of hours'); return; }

      const db = admin.firestore();
      const devRef = db.collection('tracking').doc(id);
      const batch = db.batch();
      let last = null;
      for (const p of keep) {
        const doc = {
          lat: p.lat, lon: p.lon, acc: p.acc, vel: p.vel, rumbo: p.rumbo, alt: p.alt, bat: p.bat,
          ts: admin.firestore.Timestamp.fromMillis(p.ts),
          recv: admin.firestore.FieldValue.serverTimestamp()
        };
        batch.set(devRef.collection('puntos').doc(), doc);
        if (!last || p.ts > last.ts) last = p;
      }
      const prevTs = dev.ultimo && dev.ultimo.ts && dev.ultimo.ts.toMillis ? dev.ultimo.ts.toMillis() : 0;
      if (last.ts >= prevTs) {
        batch.set(devRef, {
          ultimo: {
            lat: last.lat, lon: last.lon, acc: last.acc, vel: last.vel, bat: last.bat, carga: last.carga,
            ts: admin.firestore.Timestamp.fromMillis(last.ts)
          },
          recibido: admin.firestore.FieldValue.serverTimestamp()
        }, { merge: true });
      }
      await batch.commit();
      res.status(200).send('OK');
    } catch (e) {
      logger.error('trackIngest error', { msg: e && e.message });
      res.status(500).send('Error');
    }
  }
);

/* Limpieza diaria: borra puntos de más de 90 días y los móviles dados de baja. */
exports.trackCleanup = onSchedule(
  { schedule: 'every day 03:30', timeZone: 'Europe/Madrid', timeoutSeconds: 540, memory: '256MiB' },
  async () => {
    const db = admin.firestore();
    const cutoff = admin.firestore.Timestamp.fromMillis(Date.now() - TRK_RETENTION_DAYS * 86_400_000);
    const devs = await db.collection('tracking').get();
    let borrados = 0;
    for (const d of devs.docs) {
      const todo = !!d.data().borrado;
      for (;;) {
        let q = d.ref.collection('puntos');
        q = todo ? q.limit(400) : q.where('ts', '<', cutoff).limit(400);
        const s = await q.get();
        if (s.empty) break;
        const b = db.batch();
        s.docs.forEach((x) => b.delete(x.ref));
        await b.commit();
        borrados += s.size;
      }
      if (todo) await d.ref.delete();
    }
    logger.info('trackCleanup', { borrados });
  }
);

/* ====================================================================
   CENTRO v25 — Cloud Function claudeProxy
   --------------------------------------------------------------------
   Igual que geminiProxy pero contra la API de Anthropic (Claude).
   - Mismo control: token de Firebase, dominio @labertsl.com, límite por
     minuto y tope diario (meta/claudeUsage/days/YYYY-MM-DD).
   - La API key vive en el secret ANTHROPIC_API_KEY:
       firebase functions:secrets:set ANTHROPIC_API_KEY
   - Acepta el mismo formato que el cliente ya manda a Gemini
     ({contents, systemInstruction, generationConfig} o {messages,...})
     y devuelve la misma forma {text, usage, model, raw.candidates[...]}
     para que el resto de la app no note el cambio.
   ==================================================================== */
const ANTHROPIC_API_KEY = defineSecret('ANTHROPIC_API_KEY');
const CLAUDE_DEFAULT_MODEL = 'claude-sonnet-5-5';
const CLAUDE_ALLOW = ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5'];
const CLAUDE_DAILY_CAP = 800;

async function claudeDailyCap() {
  const day = new Date().toISOString().slice(0, 10);
  const ref = admin.firestore().collection('meta').doc('claudeUsage').collection('days').doc(day);
  let allowed = true, newCount = 0;
  await admin.firestore().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const current = (snap.exists && snap.data().count) || 0;
    if (current >= CLAUDE_DAILY_CAP) { allowed = false; newCount = current; return; }
    newCount = current + 1;
    tx.set(ref, { count: newCount, updated: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
  });
  return { allowed, count: newCount };
}

function buildClaudeBody(input, model) {
  let system = '';
  let turns = [];
  if (Array.isArray(input.contents)) {
    if (input.systemInstruction && Array.isArray(input.systemInstruction.parts)) {
      system = input.systemInstruction.parts.map(p => p.text || '').join('\n\n');
    }
    turns = input.contents.map(c => ({
      role: c.role === 'model' || c.role === 'assistant' ? 'assistant' : 'user',
      text: (c.parts || []).map(p => p.text || '').join(''),
    }));
  } else if (Array.isArray(input.messages)) {
    system = input.messages.filter(m => m && m.role === 'system').map(m => m.text || m.content || '').join('\n\n');
    turns = input.messages.filter(m => m && m.role !== 'system').map(m => ({
      role: m.role === 'model' || m.role === 'assistant' ? 'assistant' : 'user',
      text: String(m.text || m.content || ''),
    }));
  }
  // Claude exige alternar user/assistant y empezar por user.
  const msgs = [];
  turns.filter(t => t.text && t.text.trim()).forEach(t => {
    const last = msgs[msgs.length - 1];
    if (last && last.role === t.role) last.content += '\n\n' + t.text;
    else msgs.push({ role: t.role, content: t.text });
  });
  if (!msgs.length || msgs[0].role !== 'user') msgs.unshift({ role: 'user', content: '(inicio de la conversación)' });
  if (msgs[msgs.length - 1].role !== 'user') msgs.push({ role: 'user', content: 'Continúa.' });

  const gc = input.generationConfig || {};
  const maxTokens = Number(gc.maxOutputTokens || input.maxTokens || 2048);
  const temperature = gc.temperature != null ? Number(gc.temperature) : (input.temperature != null ? Number(input.temperature) : undefined);
  const wantsJson = (gc.responseMimeType || input.responseMimeType) === 'application/json';
  if (wantsJson) system += '\n\nResponde ÚNICAMENTE con JSON válido, sin texto antes ni después y sin bloques de código.';

  const body = { model, max_tokens: Math.min(Math.max(maxTokens, 256), 8192), messages: msgs };
  if (system.trim()) body.system = system.trim();
  if (temperature != null && !isNaN(temperature)) body.temperature = Math.min(Math.max(temperature, 0), 1);
  return body;
}

exports.claudeProxy = onRequest(
  { secrets: [ANTHROPIC_API_KEY], cors: false, timeoutSeconds: 60, memory: '256MiB' },
  async (req, res) => {
    corsHeaders(res, req);
    if (req.method === 'OPTIONS') { res.status(204).send(''); return; }
    if (req.method !== 'POST') return sendError(res, 405, 'method', 'Solo POST.');
    const ct = (req.headers['content-type'] || '').toLowerCase();
    if (ct.indexOf('application/json') < 0) return sendError(res, 415, 'bad_ct', 'Content-Type debe ser application/json.');

    const auth = await verifyCaller(req);
    if (auth.error) return sendError(res, auth.error.status, auth.error.code, auth.error.message);
    if (!checkUserRpm(auth.uid)) return sendError(res, 429, 'rpm', 'Demasiadas peticiones por minuto. Espera unos segundos.');

    let body = req.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { return sendError(res, 400, 'bad_json', 'JSON inválido.'); } }
    if (!body || typeof body !== 'object') return sendError(res, 400, 'no_body', 'Body vacío.');

    let cap;
    try { cap = await claudeDailyCap(); } catch (e) { logger.error('Claude cap', e); return sendError(res, 500, 'cap_err', 'No se pudo comprobar el tope diario.'); }
    if (!cap.allowed) return sendError(res, 429, 'daily_cap', 'Se ha alcanzado el límite diario de llamadas a Claude (' + CLAUDE_DAILY_CAP + ').');

    const key = ANTHROPIC_API_KEY.value();
    if (!key) return sendError(res, 500, 'no_key', 'API key de Anthropic no configurada en el servidor.');
    const model = CLAUDE_ALLOW.indexOf(String(body.model || '')) >= 0 ? String(body.model) : CLAUDE_DEFAULT_MODEL;
    const claudeBody = buildClaudeBody(body, model);

    let upstream;
    try {
      upstream = await new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('Timeout llamando a Claude.')), 55_000);
        fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
          body: JSON.stringify(claudeBody),
        }).then(r => { clearTimeout(t); resolve(r); }, e => { clearTimeout(t); reject(e); });
      });
    } catch (e) {
      logger.error('Claude fetch failed', { msg: e && e.message });
      return sendError(res, 502, 'upstream', 'No se pudo contactar con Claude: ' + (e && e.message || 'error'));
    }
    const text = await upstream.text();
    let parsed; try { parsed = text ? JSON.parse(text) : {}; } catch (e) { parsed = { raw: text }; }
    if (!upstream.ok) {
      logger.warn('Claude non-200', { status: upstream.status, body: text.slice(0, 400) });
      return sendError(res, upstream.status === 429 ? 429 : (upstream.status >= 500 ? 502 : 400), 'upstream_' + upstream.status,
        (parsed && parsed.error && parsed.error.message) || ('Claude devolvió HTTP ' + upstream.status));
    }
    const outText = (parsed.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
    res.set('Cache-Control', 'no-store');
    res.status(200).json({
      text: outText,
      usage: parsed.usage || null,
      blockReason: null,
      model: model,
      provider: 'claude',
      raw: { candidates: [{ content: { parts: [{ text: outText }] } }] },
      meta: { dailyCount: cap.count, dailyCap: CLAUDE_DAILY_CAP },
    });
  }
);
