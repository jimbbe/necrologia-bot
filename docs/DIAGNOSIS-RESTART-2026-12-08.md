# Diagnóstico del ensayo de 3.0.4: reinicios y pérdida de sesión

Estado: diagnóstico, sin reparación de runtime ni nuevo despliegue. Evidencia de dos sondas de solo lectura ejecutadas por el usuario en la VPS, capturas del ensayo y código local correspondiente al lockfile. SSH del agente sigue bloqueado. No se accedió a mensajes privados, credenciales o auth con las sondas; se compartieron únicamente metadatos filtrados.

## Resultado comprobado

El anuncio no llegó a la IA. El proceso que abrió la sesión terminó; Docker inició otro proceso sin esa sesión en memoria. El handler descartó el siguiente mensaje por `no_session`. Este ensayo no permite evaluar el nuevo prompt ni la calidad de las modificaciones conversacionales.

Imagen observada: `jimbe01/necrologia-bot@sha256:7d309c1db62d81d896c2c1953733e15abff0b663bd8a412aad9e41301d10b907`, revisión `ec2808a728659ccbc9d3fc43034a670d93b00917`. PREVIEW_ONLY y DRY_RUN continuaban en true.

| Hora Argentina (UTC−3) | Evidencia |
| --- | --- |
| 15:42:15 | Ya se observaban errores de runtime y aperturas repetidas de WhatsApp, antes del ensayo. |
| 15:44:25.686 | `#necro` abre sesión, revisión 0; entrega aprobada y estado collecting. RunId comienza `9c7b28f4`. |
| 15:44:37.829 | Nueva excepción de runtime; reapertura de WhatsApp a las 15:44:39.449. |
| 15:45:09.124 | Llega el anuncio de 125 caracteres en otro runId (`b2a62f1e`), sin sessionId. Ruta no_session, ignored, 2 ms. No hay llamada de IA para ese turno. |
| Inspecciones posteriores | RestartCount pasa de 34 a 36. Los eventos Docker muestran die/exitCode=1 y start repetidos. |

En la ventana 18:42–18:52 UTC se cuentan 29 líneas de error de runtime, 29 aperturas y 296 líneas de descifrado. Son conteos de líneas clasificadas, no 296 mensajes diferentes. OOMKilled=false; la muestra de memoria actual ronda 73 MiB de 1.5 GiB. No hay evidencia de OOM en lo observado, ni medición del pico histórico. El exitCode=0 de la inspección actual corresponde al contenedor que está corriendo; los eventos históricos sí muestran exitCode=1.

## Mecanismo identificado en Baileys

El lockfile instala Baileys 6.7.21. Las primeras líneas de las cuatro últimas excepciones repetidas coinciden con esta cadena en los archivos instalados:

1. `Socket/messages-recv.js:655–669`: ante un mensaje CIPHERTEXT se inicia `retryMutex.mutex(async () => ...)` sin await ni catch. El try/catch externo de handleMessage no espera esa promesa.
2. `messages-recv.js:661` llama sendRetryRequest; su línea 100 llama requestPlaceholderResend.
3. requestPlaceholderResend espera 5 segundos y solicita recuperar el mensaje desde el teléfono mediante sendPeerDataOperationMessage (`messages-recv.js:723–753`).
4. El envío comprueba sesiones criptográficas: `messages-send.js:421` → assertSessions → query de claves en línea 176.
5. `Socket/socket.js:140` valida la respuesta. `WABinary/generic-utils.js:46` lanza Boom cuando la respuesta contiene un nodo error.
6. La promesa no manejada termina el proceso; Docker lo vuelve a iniciar por la política unless-stopped.

El rechazo del servidor está demostrado por el origen de la excepción en assertNodeErrorFree. **Su texto/código exacto no está en la salida filtrada**: no atribuirlo a bloqueo de cuenta, número inválido, sesión corrupta, límite de solicitudes o falta de conexión sin más evidencia. Los avisos de descifrado no justifican borrar auth ni pedir otro QR.

La primera versión de la sonda podía juntar frames de un descifrado posterior con el error fatal previo. Se acotó ahora la captura a frames consecutivos; la conclusión se basa en la cadena inicial Baileys, que sí conecta exactamente con las líneas observadas, y en los eventos de salida Docker. Los frames libsignal posteriores no se interpretan como parte confirmada de la misma pila.

## Relación con los cambios recientes

La comparación `git diff 6e85c27 ec2808a` no muestra cambios en src/whatsapp.ts, src/admin/ws.ts ni src/admin/auth.ts. El lockfile cambia únicamente las dos versiones de metadata del proyecto (3.0.3 → 3.0.4); Baileys no se actualizó. El defecto de promesa desprendida ya existe en la dependencia instalada. No se ha probado por qué el servidor rechaza esta recuperación ahora ni si el nuevo arranque hizo aflorar mensajes pendientes. No afirmar que el despliegue carece de relación con el incidente; sí se puede descartar que la IA haya procesado mal este anuncio, porque no fue invocada.

Las sesiones del handler viven en memoria, por eso se pierden al morir Node. El panel también usa tokens en memoria y WebSocket del mismo proceso: sus errores son compatibles con estos reinicios. El handler de una conversación no puede capturar una promesa interna de Baileys que se ejecuta fuera de él.

El health inicial con uptime=19 y waStatus=open solo acreditaba ese instante. Fue insuficiente para detectar el ciclo posterior. La última muestra uptime=159 tampoco acredita estabilidad sostenida. Las 79 pruebas y el build no cubrían esta ruta interna real de Baileys.

## Verificaciones locales y límites

- Se extrajo y ejecutó el bloque real retryMutex del archivo instalado, con transporte simulado que rechaza sendRetryRequest. En un proceso hijo Node v24.14.1, el catch externo no se ejecuta y el hijo sale con código 1. Es una reproducción aislada del manejo de promesas, no una conexión real ni una reproducción completa de WhatsApp.
- La imagen usa Node 20. La documentación oficial de Node 20 confirma el modo throw predeterminado para rechazos no manejados y salida 1 para excepciones no capturadas: https://nodejs.org/download/release/latest-v20.x/docs/api/process.html .
- Sonda inspect-runtime.py validada con fixtures de subprocess simulados: solo comandos de lectura, límites de tiempo, filtrado de datos sensibles, separación de pilas y conservación de eventos die/exitCode.
- No se volvió a ejecutar la suite de aplicación por cambios únicamente documentales y de diagnóstico. No se modificó código de aplicación, dependencias, configuración remota ni datos.

## Plan de reparación acotado

1. Capturar el rechazo en la tarea concreta de recuperación de Baileys, con un parche reproducible y versionado en el PR. Registrar etapa/código seguro/contador/duración; conservar errores de programación como fallos visibles. No usar un manejador global que ignore todas las excepciones ni deshabilitar el descifrado o los reintentos indiscriminadamente.
2. Comprobar con pruebas de regresión rechazo, éxito y repeticiones; limitar la recuperación de un mensaje fallido sin perder el resto de mensajes. No cambiar el prompt, modelo o flujo de publicación para resolver este crash.
3. En el despliegue de prueba, comprobar imagen, flags, reinicios y continuidad del proceso durante varios minutos (al menos cinco, más que los intervalos observados), no solo un health inicial. Añadir detección de incremento del contador y eventos de error de transporte a la aceptación.
4. Repetir después la conversación: abrir sesión, enviar anuncio, modificar, confirmar en modo prueba y empezar otra sesión. Correlacionar runId/sessionId, llamadas de IA, revisión y entrega. Si se pierde una sesión por un arranque real, evaluar un aviso específico para una conversación interrumpida en lugar de silencio, conservando las reglas de acceso y sin responder indiscriminadamente a todo mensaje ajeno a una sesión.

No hace falta un refactor completo ni una base de datos para corregir esta excepción. La aceptación de publicación real sigue pendiente y no se habilita con este diagnóstico.

Recuperación ya disponible, sin ejecutarla en este diagnóstico: `bash /docker/necrologia-bot/repair-backups/20261208T183817Z-edit/rollback.sh`, hacia 3.0.3 con datos/auth actuales y flags de prueba. Como esa imagen contiene la misma dependencia, el rollback no garantiza por sí solo resolver esta recuperación criptográfica.
