# CENTRO — Listado de ideas y pendientes (post v17.1)

Generado: 17 jun 2026 tras el deploy de v17.1

---

## Pendientes operativos

1. Borrar la API key vieja `AIzaSyCnNO...` cuando Google desbloquee `centro-labert`
2. Marcar ~1.753 candidatos como vendido/cerrado tras comprobaciones (Servihabitat / doValue)
3. Migrar billing real cuando active uso intensivo (los €49,99 retenidos esperan)
4. Restringir el origen de `labert-tools` si veo tráfico raro

---

## Ideas para construir

### Vista por deudor consolidada
- Agrupa activos del mismo deudor (matching por DNI/NIE / nombre normalizado)
- Pantalla "Deudores" con exposición total por persona
- Permite negociar y ofertar en bloque, no activo por activo
- **Esfuerzo:** bajo (~3 días). **Impacto:** enorme

### Briefing matutino de Meri
- Al abrir la app, panel "Hoy en tu cartera": vencimientos, cambios de banco, movimientos de barrio, próximas subastas, alertas
- Generado por Meri analizando los deltas frente al día anterior
- Cron diario (Cloud Function) que prepara el resumen cacheado
- **Esfuerzo:** medio (~1 semana). **Impacto:** hace que abras la app cada día

### Export Excel para agentes de campo
- Comando en lenguaje natural: "Para el agente Juan, los 30 cerca de Barcelona con score>80, exporta Excel"
- Meri filtra cartera + selecciona columnas + monta XLSX en cliente (SheetJS) → descarga
- Columnas típicas: dirección, nombre del deudor, deuda pendiente, último contacto, notas críticas, teléfono si lo hay
- **Esfuerzo:** bajo (½ día)

### Bot de WhatsApp / Telegram con Meri
- Desde el móvil mandas foto de nota simple o audio: "M07449 visitado, ocupado, sin daños"
- Meri identifica el activo, extrae datos y guarda en CENTRO sin abrir la app
- Pensado para trabajo de campo (visitas, calle)
- Stack: webhook Telegram/WhatsApp Cloud API → Cloud Function → Gemini → Firestore
- **Esfuerzo:** medio-alto (~1-2 semanas). **Impacto:** uso real diario

### Importador inteligente de perímetros
- Subes Excel/PDF del servicer → Meri parsea y mapea columnas al esquema CENTRO
- Primera vez por servicer: confirmas el mapeo (deuda, LTV, ID, dirección, score, banco origen)
- El mapeo se guarda → los siguientes perímetros del mismo servicer se cargan automáticos
- Preview + dedupe contra la cartera existente antes de ingestar
- Validaciones (formatos, rangos)
- **Esfuerzo:** muy alto (1-2 semanas). **Impacto:** minutos por perímetro frente a horas

### Copiloto Meri (function calling)
- Meri redacta y guarda directo en los campos del activo
  - Lenguaje natural: "Negocié con M07449, acuerdo 10k a 12 cuotas" → Meri estructura → app pide confirmar → escribe en `negociación`
  - Subir nota simple PDF → OCR + extracción (carga, hipoteca, propietario) → confirmas → guardada en el activo
  - Botón "✨ generar con Meri" en campos largos (notas, cartas, propuestas)
- **Esfuerzo:** alto (~1 semana). **Impacto:** salto de "asistente" a "copiloto real"

### Datos y multiusuario
- **Migración Firestore** → multiusuario real + sync entre dispositivos
- **Audit log persistente en Firestore** (hoy solo localStorage)
- **Portal de inversores** read-only para co-inversores

### Integraciones externas
- Verificación CEE / Cédula vía API Generalitat
- API Correos para envío postal real de los contratos generados

### Generador de contratos (ampliar)
- Plantilla carta deudor cordial
- Plantilla dación con cláusula salida 6 meses

### Reporting
- Reportes mensuales PDF con tracking de KPIs históricos

### Productividad
- Push reales (no solo toast en tareas)

---

## Ya hecho (referencia)

- Generador contratos básico (v15)
- Reportes PDF puntuales (v15)
- Tareas / Mi Día (v15)
- Auditoría local (v15)
- Buy-box IA (v15)
- Cerca de mí + ruta TSP (v15)
- Arquitectura segura Gemini vía Cloud Function (v16)
- Fix Cruzados → abrir ficha (v17.1)
- Restricciones API key labert-tools (17 jun 2026)
- Billing prepay Gemini €50 (17 jun 2026)
- Cloud Run Invoker público (17 jun 2026)
