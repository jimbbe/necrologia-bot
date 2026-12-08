El flujo original podía perder párrafos y reintroducir apellidos al regenerar el anuncio. Los primeros parches añadieron restricciones textuales que también bloqueaban datos naturales y entradas con nombre más localidad en la instrucción. Este PR mantiene un borrador versionado y cambios puntuales, pero devuelve la interpretación del diálogo al modelo: pregunta por datos faltantes, asesora, distingue comentario de contenido y aplica propuestas aceptadas sin exigir que el usuario dicte el resultado literal.

Versión 3.0.4: prompt conversacional en italiano con modos crear/editar y contexto recibido; elimina las reglas de verbos, copia literal de cada mensaje y coincidencia del texto nuevo con la última petición. Conserva tipos/campos obligatorios, precondiciones de edición, rechazo de operaciones ambiguas o sin efecto, revisiones, serialización, cancelación, vista previa y confirmación explícita. La IA no puede publicar por su cuenta. No se modifican en esta iteración WhatsApp, formulario, modelo ni dependencias.

La fidelidad lingüística inicial se guía por prompt y revisión de la vista previa, sin afirmar una garantía mecánica sobre la comprensión. Una operación solo cambia sus campos; las demás propiedades se conservan. Se retiró también la deduplicación automática inicial: el modelo debe separar correctamente texto y localidad, algo que debe verificarse con el modelo real.

Trazas por turno/sesión sin contenido personal: cola, llamadas/intentos HTTP, tokens, latencias, validación, operaciones, revisión, entrega y confirmación. Se agregan mode y hasDraft para distinguir creación de edición. No se agregan servicios ni base de datos.

Validación local de 3.0.4: 79 pruebas aprobadas, build TypeScript y diff check. Se mantienen las 21 pruebas de conexión y las protecciones del formulario. Se reemplazaron pruebas que exigían las restricciones ahora retiradas por casos de metadatos naturales, encabezado con localidad, conversación progresiva, propuesta aceptada, reformulación, dos sesiones consecutivas y edición sin tocar otros campos. Las respuestas de IA son simuladas: estas pruebas no certifican la calidad real del modelo. Pendientes CI, imagen y aceptación de 3.0.4.

Último despliegue confirmado: aplicación 6e85c27 (3.0.3), digest sha256:02ff5b123a847913d53e6e8a6fb2492bd25a0c973cf0347c9a1c354f66e330bd, PREVIEW_ONLY=true y DRY_RUN=true. La primera prueba de edición fue favorable, pero fallaron otras creaciones; no activar producción con ese resultado. Recuperación de ese despliegue: /docker/necrologia-bot/repair-backups/20261208T174931Z-edit/rollback.sh. El próximo despliegue tendrá su propio respaldo y rollback a 3.0.3 con datos actuales y auth conservada.

Depende del PR #1 y mantiene su base en fix/whatsapp-reconnect-20261206. No hacer merge automático. Todo ensayo continúa sin publicación real; audio y fotos fuera de aceptación.

Detalles: docs/TEXT-EDIT-OBSERVABILITY-2026-12-08.md y docs/DIAGNOSIS-CREATION-2026-12-08.md.
