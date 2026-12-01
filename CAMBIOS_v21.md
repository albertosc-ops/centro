# CENTRO v21 — 01/12/2026

Base: v20 publicada (con runtime Node 22 en firebase.json y functions/package.json).

## Tareas pendientes = lista única
- Junta tres orígenes: 🔻 Pipeline (próxima acción con fecha), ⏸️ Parado (más de 7 días sin cambios, mismo criterio que el aviso del Pipeline) y 📝 Manual (tareas de cada activo, como antes).
- Filtro por origen con contador. Columna de fase del expediente.
- Colores: vencidas en rojo, hoy/mañana en ámbar, parados en naranja.
- Marcar hecha una acción del Pipeline: pide la nueva próxima acción y fecha (o "Hecha, sin próxima acción"); guarda en el expediente (último paso + notas) y sincroniza con Firestore.
- Marcar un parado: "Revisado" (con nota opcional), reinicia el contador de días.
- Clic en la fila: abre el expediente en el Pipeline (o la ficha del activo si es manual).
- Contador rojo de vencidas en el botón "Tareas pendientes" del menú.
- Pipeline expone abrirExp, fase, diasParado y avisa con el evento `centro:pipeline` cuando cambia.

## Seguimiento
- functions/index.js `trkEnHorario`: horarios que cruzan la medianoche (p. ej. 20:00–07:00) aceptan horas ≥ desde o ≤ hasta. La madrugada cuenta para el día en que empezó el turno.
- Modal de horario: aviso 🌙 cuando "hasta" es anterior a "desde".

## Comprobado
- index.html termina en `</body></html>`; 0 errores de sintaxis en los scripts; prueba en navegador sin errores.
