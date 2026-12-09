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

## CI e imagen verificadas

El usuario publicó el commit de aplicación `16316304cd964be9d61afea6885bb324a031e96c`; PR #2 confirmado abierto en borrador y sin merge. Push CI https://github.com/jimbbe/necrologia-bot/actions/runs/48138608012 y PR CI https://github.com/jimbbe/necrologia-bot/actions/runs/48138615357 aprobados. Logs verify confirman Node 20.20.2, postinstall/checksum correcto, 84 pruebas aprobadas y build. Los logs de publicación verifican postinstall en ambas etapas del Dockerfile.

Imagen publicada: `jimbe01/necrologia-bot:3.0.5-16316304cd964be9d61afea6885bb324a031e96c`. Digest coincidente en manifest list, containerimage.digest y paso Record candidate digest: `sha256:74b2c1af4a1938e68cd183383b878ba7e6df57ed0f04896f99059e12979f3a20`.

El script deploy-edit-preview.sh queda fijado a esa imagen y baseline ec2808a. Comprueba treinta muestras separadas por diez segundos, RestartCount=0 y StartedAt constante; las tres últimas además exigen waStatus=open. Si falla, captura inspect/logs privados antes del rollback. Al terminar informa resultados y códigos seguros de recuperación observados durante esa ventana. Los seis bloques Python se analizaron; fixture válido y ocho escenarios inseguros de preflight, más siete fallos de estabilidad rechazados. Bash -n remoto sigue siendo obligatorio antes de ejecutar: Bash local está restringido. SSH directo se reintentó y sigue bloqueado antes de autenticar; requiere ejecución del bloque preparado desde PowerShell del usuario. Aún no se ejecutó el despliegue al registrar esta sección.

## Despliegue y estabilidad observada

La salida completa de PowerShell aportada por el usuario confirma push operativo a 76abc2b y despliegue de la aplicación 16316304cd964be9d61afea6885bb324a031e96c. El digest descargado y ejecutado coincide con el verificado arriba. Bash remoto pasó bash -n; el agente no accedió directamente a SSH.

- Respaldo privado: `/docker/necrologia-bot/repair-backups/20261208T225428Z-edit` (19:54:28 de Argentina). Preflight aprobado y tar consistente con SHA OK; se detuvo únicamente app. Auth y Compose original conservados.
- Runtime PREVIEW_ONLY=true y DRY_RUN=true. Treinta muestras durante al menos 300 segundos sin cambio de contenedor/StartedAt ni incremento de reinicios, con RestartCount=0. Las tres últimas exigieron WhatsApp abierto. Health final: status=ok, waStatus=open, uptime=309.
- WA observada: 2.3000.1057620564. Ningún código de desconexión reportado en la ventana. Una recuperación terminó en failed con serverCode=400 y el proceso siguió corriendo: el guard contuvo un rechazo real durante la observación.
- 400 es el código del rechazo de esa recuperación; no demuestra que la cuenta o las credenciales estén dañadas ni que el mensaje se haya podido recuperar. No se afirma que desaparecieron los fallos de transporte. La evidencia sí acredita que ese fallo registrado no volvió a derribar el proceso durante esta ventana.
- Recuperación preparada hacia 3.0.4 con datos/auth actuales y modos de prueba: `bash /docker/necrologia-bot/repair-backups/20261208T225428Z-edit/rollback.sh`. No se ejecutó rollback.

Aceptación pendiente: conversación real, modificaciones pedidas, confirmación en PREVIEW y segunda sesión independiente. Cinco minutos de observación no certifican estabilidad indefinida, entrega de todo mensaje ni publicación real. No habilitar publicaciones todavía.
