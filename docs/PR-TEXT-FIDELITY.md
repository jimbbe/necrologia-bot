El flujo anterior regeneraba el anuncio al corregirlo: podía perder párrafos, reintroducir apellidos y contradecir la vista previa. Este cambio conserva el original y un borrador versionado, permite ediciones puntuales verificadas y mantiene las preguntas fuera del circuito de edición. La confirmación final corresponde a una vista previa entregada de la misma revisión; se bloquean confirmaciones anticipadas o sin vista previa.

También valida las respuestas de IA, limita reintentos, comprueba los campos del formulario y distingue un guardado incierto para evitar el reenvío inmediato. Los ejemplos de configuración arrancan en modo prueba. Se mantiene el modelo actual y no se actualizan dependencias.

Validación local: npm test (64 pruebas, 0 fallos), npm run build y git diff --check aprobados. Las pruebas usan transporte, API y sitio simulados; no publican contenido ni consumen la API real. Las 21 pruebas originales de conexión se conservan. El workflow verifica PRs y publica candidatas identificadas por versión+commit en pushes autorizados.

CI del commit de aplicación cffd973 aprobada: 64 pruebas y build con Node 20.20.2, más construcción y publicación Docker. Run de push: https://github.com/jimbbe/necrologia-bot/actions/runs/47891517242 . La verificación del PR también aprobó: https://github.com/jimbbe/necrologia-bot/actions/runs/47891539001 . Imagen: `jimbe01/necrologia-bot:3.0.2-cffd973002db93f75cb96029073f310398faab92`; digest `sha256:51d6a49073eaab8096193593b0403b60be28072828c15ccf7689083766bc7e8a`.

Depende de la reparación de conexión del PR #1; por eso este PR apunta a su rama. No mergear automáticamente. Scripts operativos posteriores preparan el despliegue por ese digest con respaldo consistente y recuperación de la candidata de conexión anterior; no cambian el código de la imagen. Pendientes: ejecutar el despliegue y probar solo texto con PREVIEW_ONLY=true y DRY_RUN=true. Audio y fotografía quedan fuera de la aceptación de esta iteración.

Detalles, límites, comprobaciones y recuperación: docs/TEXT-FIDELITY-2026-12-07.md.
