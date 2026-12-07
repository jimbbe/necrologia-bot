El flujo anterior regeneraba el anuncio al corregirlo: podía perder párrafos, reintroducir apellidos y contradecir la vista previa. Este cambio conserva el original y un borrador versionado, permite ediciones puntuales verificadas y mantiene las preguntas fuera del circuito de edición. La confirmación final corresponde a una vista previa entregada de la misma revisión; se bloquean confirmaciones anticipadas o sin vista previa.

También valida las respuestas de IA, limita reintentos, comprueba los campos del formulario y distingue un guardado incierto para evitar el reenvío inmediato. Los ejemplos de configuración arrancan en modo prueba. Se mantiene el modelo actual y no se actualizan dependencias.

Validación local: npm test (64 pruebas, 0 fallos), npm run build y git diff --check aprobados. Las pruebas usan transporte, API y sitio simulados; no publican contenido ni consumen la API real. Las 21 pruebas originales de conexión se conservan. El workflow verifica PRs y publica candidatas identificadas por versión+commit en pushes autorizados.

Depende de la reparación de conexión del PR #1; por eso este PR apunta a su rama. No mergear automáticamente. Pendientes: CI remota, digest, despliegue aislado con respaldo y prueba del usuario solo con texto, PREVIEW_ONLY=true y DRY_RUN=true. Audio y fotografía quedan fuera de la aceptación de esta iteración.

Detalles, límites, comprobaciones y recuperación: docs/TEXT-FIDELITY-2026-12-07.md.
