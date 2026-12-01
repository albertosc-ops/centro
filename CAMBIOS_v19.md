# CENTRO v19 — 01/12/2026 · Seguimiento de móviles

Base: v18.1 (mismos datos, nada cambia en activos ni pipeline).

Nuevo: pestaña **📍 Seguimiento** (menú lateral y botón «Mapa» en la barra inferior del móvil; enlace directo tool.labertsl.com/#seguimiento).
- Alta de móviles Android con «+ Añadir móvil»: genera un identificador secreto y los datos para Traccar Client (botones Copiar y Enviar por WhatsApp).
- Mapa en vivo con la última posición de cada móvil (verde <10 min, ámbar <2 h, gris más antiguo), batería y velocidad.
- Recorrido de cualquier día: línea del trayecto, primera/última hora, km aproximados y paradas de 8+ min con enlace a Google Maps.
- Horario por móvil (por defecto L–V 08:00–20:00): fuera de horario el servidor descarta las posiciones.
- Pausar / Reanudar / Dar de baja (la baja borra su historial esa noche).
- Solo los owners de CENTRO ven esta pestaña.

Backend
- functions/index.js: `trackIngest` (recibe posiciones en /api/track/<id>; acepta los formatos antiguo y nuevo de Traccar Client) y `trackCleanup` (cada noche 03:30 borra puntos de más de 90 días y móviles dados de baja).
- firebase.json: rewrite /api/track/** → trackIngest.
- firestore.rules: colección `tracking/{id}` y `tracking/{id}/puntos` (lectura solo owners; los puntos solo los escribe el backend).

Deploy (desde esta carpeta, en el Mac):
  cd functions && npm install && cd ..
  firebase deploy --only functions,hosting,firestore:rules --project centro-labert-c298c
(La primera vez puede pedir activar Cloud Scheduler para la limpieza nocturna: responde que sí.)

Aviso aparte: el index.html (ya desde v18, y también el que está publicado) termina cortado a mitad del bloque `v15-reports` (informes PDF), así que ese bloque no llega a ejecutarse. No se ha tocado; el seguimiento va en un bloque propio antes de él.
