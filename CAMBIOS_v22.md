# CENTRO v22 — 01/12/2026

Incluye todo lo de v21 (Pendientes unificado + horario nocturno de Seguimiento) más:

## Tareas manuales sincronizadas de verdad
- Ya existía una sincronización básica (v18) que solo bajaba la nube si tenía MÁS tareas y no recibía cambios en directo.
- v22-tareas-sync la sustituye usando el mismo campo (centro/{uid}.tasks): une local y nube tarea a tarea, sube cada cambio y recibe en directo lo hecho en otro dispositivo.

## Pipeline: 🧮 Números y margen
- En la ficha: precio de compra, gastos de compra, gastos de gestión, valor de salida y plazo → inversión, beneficio, margen % y anualizado.
- En rojo si no llega al 20 %. Columna "Margen" en la lista y margen sumado por fase en el embudo.

## Pipeline: ✉️ Primer correo al abogado (plantilla estándar)
- Campos: tratamiento, apellido, abogado, email, deudor, procedimiento, nº autos, juzgado, finca.
- "Buscar su email en Gmail", "Abrir borrador en Gmail" (no se envía solo; lo revisa y manda Labert).
- "Ya lo he enviado": pasa a Contactados (si estaba en revisión/perímetro), próxima acción de seguimiento a 5 días y abre Google Calendar para dejar el rastro.

## Arreglo menor
- El aviso de tareas vencidas mostraba el código del icono en texto; ahora sale 📅.
