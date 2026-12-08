# Recuperación de descifrado: parche 3.0.5

Implementación acotada al rechazo no manejado identificado en Baileys 6.7.21. El prompt, modelo, handler conversacional, formulario, autenticación y flujo de publicación no se modifican.

## Instalación reproducible

`npm ci` aplica `patches/apply-baileys-retry.mjs` mediante postinstall, tanto en CI como en ambas etapas del Dockerfile. Se fija la dependencia a la versión 6.7.21 que ya estaba instalada; no se actualizan paquetes transitivos ni se agrega una dependencia de parcheo. El instalador exige versión y SHA-256 del archivo original, verifica objetivos únicos y admite reinstalar solo el resultado exacto esperado. Un archivo inesperado falla la instalación; nunca se acepta solo un marcador textual.

- Original messages-recv.js: `f949a18ee1dfef50a00a767bc2fd5e696dc7b2c1af386a31b4ac7fbb167b6519`.
- Parcheado: `e00381e706a7b074a0fccc777b468c4e07f4399f99ba158b9821592f32e101be`.
- El helper versionado se copia a lib/Socket/necro-retry-guard.mjs dentro de Baileys. Se conserva la ejecución en segundo plano y la serialización por el mutex existente. El guard maneja exclusivamente esa tarea y su error, sin manejador global de unhandledRejection.
- Se conservan el cache, el máximo de reintentos y la recuperación criptográfica existentes. Cuando una tarea falla queda registrada y las siguientes tareas del mutex pueden continuar. No se promete recuperar un mensaje que el servidor sigue rechazando.

## Métricas

JSON `event=wa.retry`, schema=1, con transportRunId aleatorio por proceso y recoveryId aleatorio por tarea; no son identificadores del usuario o del mensaje. Las etapas son queued, started, attempt y end. Se informan tiempo de cola, duración total, intento/límite existentes, contadores acumulados de tareas/completadas/fallidas y resultado request_completed, failed, limit, skipped_closed o skipped_unavailable.

En un fallo se captura serverCode numérico de Boom.data, statusCode HTTP de Boom.output por separado, tipo de excepción acotado y código de red de una lista conocida. El statusCode genérico de Boom puede ser 500 aunque el servidor tenga otro código: para diagnosticar el rechazo se debe mirar serverCode. request_completed significa que terminó la solicitud de recuperación; no acredita que el mensaje haya sido finalmente descifrado o entregado.

No se imprime error.message, stack, nodo, JID, clave de mensaje, QR, auth ni contenido del anuncio. Las trazas previas de conversación conservan runId/sessionId/traceId; transportRunId es una correlación separada de la dependencia, comparable por horario y reinicio. `node scripts/summarize-flow.mjs --events` agrega transportEvents filtrados; sin argumentos agrega un resumen de recuperaciones y códigos. --trace continúa mostrando solo un turno de conversación.

## Verificación

Local: 84 pruebas aprobadas, build TypeScript y git diff --check. Son 79 regresiones existentes más cinco pruebas de esta ruta:

1. Socket de recepción realmente instalado, con red/cripto/reloj simulados: rechazo en placeholder resend; siguiente mensaje procesado, código seguro registrado y sin contenido privado.
2. Recuperación exitosa y socket cerrado, diferenciados en métricas.
3. Repeticiones hasta el límite original, sin descartar el resto de la cola.
4. Proceso hijo real con tarea desprendida que rechaza: salida 0, sin manejador global y con fallo registrado.
5. Reinstalación idempotente y rechazo de fuente distinta al checksum esperado.

El adaptador de pruebas usa el módulo completo de recepción y el mutex instalado, no solo una copia del algoritmo. No usa una cuenta de WhatsApp ni API de IA. Node local v24.14.1; se requiere CI con Node 20 y el npm ci limpio de Docker antes de fijar la candidata. Las verificaciones locales no certifican recuperación con el servidor real ni aceptación del diálogo.

Git push del agente se intentó y sigue fallando antes de obtener credenciales por NtCreateDirectoryObject/0xC0000022 del helper MSYS. Publicación mediante el PowerShell del usuario y PR #2; sin merge.

## Operación y aceptación pendiente

Baseline real observada: aplicación ec2808a, digest `sha256:7d309c1db62d81d896c2c1953733e15abff0b663bd8a412aad9e41301d10b907`, PREVIEW_ONLY=true y DRY_RUN=true. Todavía no se ha desplegado 3.0.5 al crear este registro.

Después de CI/publicación: fijar revisión y digest inmutables en el script operativo, respaldar deteniendo únicamente app y conservar auth/Compose/redes. Comprobar durante al menos cinco minutos que no cambien StartedAt ni RestartCount, que health responda y que WhatsApp esté abierto al final; comparar con la imagen esperada. Un fallo debe recuperar la imagen previa con los datos actuales y dejar evidencia privada. El rollback vuelve a una imagen con el defecto anterior: es recuperación del despliegue, no garantía de estabilidad.

Recién después repetir apertura, anuncio, edición, confirmación en modo prueba y segunda sesión. Contrastar métricas de transporte, continuidad de sesión y contenido de las vistas previas. Publicación real sigue deshabilitada; conservar ambas banderas. La recuperación histórica existente es `/docker/necrologia-bot/repair-backups/20261208T183817Z-edit/rollback.sh` (hacia 3.0.3); el próximo despliegue generará su propia ruta hacia 3.0.4.
