# CENTRO v25 — Claude dentro de la app (rama ia-claude)

- Nueva función `claudeProxy` (/api/claude): mismo control que Gemini (login @labertsl.com, límite por minuto, tope diario 800) y la key en el secret ANTHROPIC_API_KEY.
- El asistente IA tiene selector Claude / Gemini en la cabecera. Por defecto Claude; si Claude falla, sigue con Gemini y avisa.
- Requisito antes de publicar: `firebase functions:secrets:set ANTHROPIC_API_KEY` (si no existe el secret, el despliegue falla).
