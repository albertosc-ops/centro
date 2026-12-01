# CENTRO v20 — 01/12/2026 · Versión única (unifica las dos v19)

Base: v19 del Drive (Seguimiento de móviles + 16 activos de Àlex Sánchez).
Se le añade lo que solo estaba en la v19 publicada y lo nuevo:

- **Solicitudes web** (leads de propietarios.labertsl.com / inversores.labertsl.com), que faltaba en la v19 del Drive. + su regla `leads`.
- **🔻 Pipeline** (nuevo): desplegable en el menú izquierdo con el embudo Perímetro → En revisión → Contactados → En negociación → Cerradas, y Descartadas aparte.
  - Número de expedientes y suma de deuda / precio por fase.
  - Al pulsar una fase, lista de expedientes; al pulsar uno, su ficha: deudor, abogado, contactos, último paso, próxima acción con fecha, notas e historial.
  - Subir / bajar de fase, descartar con motivo obligatorio, reabrir, "Nueva operación".
  - Avisos ⚠ si la próxima acción está vencida o lleva más de 7 días parado.
  - Datos en Firestore `operaciones/{id}` (lectura org, escritura owners). La primera vez se siembran solas las 94 operaciones del resumen del 01/12/2026.
  - El kanban antiguo pasa a llamarse "Tablero (kanban)".
- Quitado el bloque `v15-reports` (informes PDF): llegaba cortado desde v18 y daba error de sintaxis en todas las cargas. Pendiente de rehacer.

Deploy (desde esta carpeta, en el Mac):
  cd functions && npm install && cd ..
  firebase deploy --only functions,hosting,firestore:rules --project centro-labert-c298c
