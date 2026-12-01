# CENTRO v18 — 23/11/2026

Base: v17.1_fix (datos hasta may-2026). Mismos IDs M##### → notas, estados y pipeline se conservan.

- Activos: 24.116 → 27.011 (+2.895 nuevos, 4.294 actualizados con deuda/fase/ocupación al día)
- Cruzados: 44 → 46 (nuevos: Av. Eduardo Blanco Amor 90A [Hoist + Anticipa Quasar]; Barítono José M. Aguilar Blanco [EOS + GCBE])
- Histórico de deuda: cambios de deuda guardados en HIST

Perímetros incorporados
- GCBE NACIONAL 25/06 (NPL, CDR, REO) → actualiza "NACIONAL (Gescobro)"
- Servihabitat listado CDR/ventas crédito 12/06 (A. García)
- Anticipa: venta NPL 05/08, no judicializado 07/08, listado actualizado 24/09 (F. Manzanaro); cartera REO 21/09 (C. Peiró); cartera Quasar 15/10
- Hipoges: Calypso completo 05/10 (B. Álvarez)
- Copernicus: Camino/Segovia 05/10 (solo no cerradas); Cataluña Hoist y subastas 11/11 (P. Gutiérrez); NACIONAL HOIST 16/11
- Hoist: perímetro Cataluña 15/10 (A. Blasco)
- Servihabitat: pendiente CDR bucket 2 07/10
- Listado ventas de crédito BCN (Àlex Sánchez, 28/10)

Notas
- Las posiciones de Copernicus sobre carteras Hoist se cargan como Hoist Finance (misma deuda, distinto gestor).
- doValue "hoja H" se trata como Hoist para no inventar cruces falsos.
- Score de activos nuevos: heurístico por LTV (100 − 50·LTV), REO = 50.

Deploy (desde esta carpeta):  firebase deploy --only hosting
