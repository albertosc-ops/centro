/* CENTRO Service Worker — v17 (2026-05-28).
   Cambios v17:
    - Fix click en seccion "Cruzados" (la ficha no se abria tras el v8 rerender)
      y handler de click en filas de Auditoria.
    - Bump de cache para forzar auto-reload en todos los dispositivos.
   Cambios v16:
    - Bump de cache para forzar refresco tras refactor de seguridad (Gemini vía Cloud Function).
    - /api/* NUNCA se cachea (network-only) — son llamadas autenticadas.
   Estrategia:
    - HTML/index: network-first con fallback a caché (siempre intentar la última versión)
    - Assets estáticos (PNG, ICO): cache-first
    - /api/*: network-only (autenticado, no cachear)
    - Activate dispara claim + notifica a clientes para forzar reload.
*/
var CACHE = 'centro-pwa-v18-1-2026-11-24';
var HTML_CACHE = 'centro-html-v18-1';
var SHELL = ['./','./index.html','./icon-192.png','./icon-512.png','./icon-180.png'];

self.addEventListener('install', function(e){
 e.waitUntil(
  caches.open(CACHE).then(function(c){
   return Promise.all(SHELL.map(function(u){ return c.add(u).catch(function(){}); }));
  }).then(function(){ return self.skipWaiting(); })
 );
});

self.addEventListener('activate', function(e){
 e.waitUntil(
  caches.keys().then(function(ks){
   return Promise.all(ks.map(function(k){
    if(k !== CACHE && k !== HTML_CACHE) return caches.delete(k);
   }));
  }).then(function(){ return self.clients.claim(); })
  .then(function(){
   // Notificar a todos los clientes que hay nueva versión
   return self.clients.matchAll({type:'window'}).then(function(clients){
    clients.forEach(function(c){
     try{ c.postMessage({type:'centro-sw-updated', version:CACHE}); }catch(e){}
    });
   });
  })
 );
});

self.addEventListener('fetch', function(e){
 if(e.request.method !== 'GET') return;
 var u;
 try{ u = new URL(e.request.url); }catch(_){ return; }
 if(u.origin !== location.origin) return;

 // NUNCA cachear la API (autenticada)
 if(u.pathname.indexOf('/api/') === 0) return;

 // Detectar si es HTML
 var isHTML = /\.html?(\?|$)/.test(u.pathname) || u.pathname === '/' || u.pathname.endsWith('/');
 var isIndex = isHTML && (u.pathname.endsWith('/') || u.pathname.endsWith('index.html'));

 if(isIndex){
  // Network-first para index.html — siempre intentar la última versión
  e.respondWith(
   fetch(e.request).then(function(resp){
    if(resp && resp.status === 200){
     var cc = resp.clone();
     caches.open(HTML_CACHE).then(function(c){ c.put(e.request, cc); });
    }
    return resp;
   }).catch(function(){
    return caches.match(e.request).then(function(r){ return r || caches.match('./index.html'); });
   })
  );
  return;
 }

 // Cache-first para el resto (assets)
 e.respondWith(
  caches.match(e.request).then(function(r){
   if(r) return r;
   return fetch(e.request).then(function(resp){
    if(resp && resp.status === 200){
     var cc = resp.clone();
     caches.open(CACHE).then(function(c){ c.put(e.request, cc); });
    }
    return resp;
   }).catch(function(){ return caches.match('./index.html'); });
  })
 );
});

self.addEventListener('message', function(e){
 if(e.data && e.data.type === 'skipWaiting'){ self.skipWaiting(); }
});
