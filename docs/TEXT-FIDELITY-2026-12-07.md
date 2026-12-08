# Implementación del flujo de texto — 7 de diciembre de 2026

Rama: `fix/text-draft-fidelity-20261207`, creada desde `252ad98` sin cambios locales ajenos. Versión de aplicación: `3.0.2`. La rama conserva la reparación de WhatsApp; no se modificaron `src/whatsapp.ts`, dependencias ni el modelo de IA. El lockfile solo cambia la versión del paquete raíz.

## Comportamiento implementado

- La sesión mantiene los mensajes originales, la primera extracción válida y el borrador actual, con revisión y cancelación mediante AbortController. Sigue siendo memoria del proceso: no sobrevive a un reinicio y no se agregó base de datos.
- El prompt deja de pedir una confirmación preliminar y de ordenar quitar nombres internos o reescribir frases. Se pide copiar el texto literalmente y distinguir la identidad administrativa del nombre visible.
- La primera extracción se valida en ejecución: enum, tipos, límites, campos necesarios, fechas, nombre visible y contenido literal. Las líneas del original deben estar representadas en orden. Se permiten instrucciones iniciales identificadas por tipo y nombre y respuestas de metadatos reconocibles; no se descartan párrafos por decisión libre de la IA. Un nombre escrito en una línea independiente debe conservarse exactamente y no duplicarse en el cuerpo.
- Las respuestas de IA son JSON con acciones ask, draft, edit o show. Todos los intentos pasan por el mismo parser; no se envían etiquetas internas al operador. Una respuesta inválida puede repararse una sola vez. Si no se puede validar, se conserva el original o el borrador previo.
- Las correcciones usan operaciones pequeñas: quitar apellido visible, sustituir un fragmento único, establecer un valor indicado literalmente o mover un fragmento existente entre apertura/centro/cierre. Se rechazan campos desconocidos, coincidencias ambiguas y valores que no fueron indicados en la solicitud. No se acepta sustituir el borrador completo durante una edición.
- Quitar solo el apellido se resuelve localmente para solicitudes simples. Conserva la identidad interna y el resto del texto. Los mensajes finales usan el mismo nombre visible de la vista previa.
- Preguntas, quejas y «ok» no editan ni publican. El operador ve el borrador vigente y confirma explícitamente con `#conferma`. Las consultas reconocidas sobre un original todavía incompleto tampoco se agregan a su contenido.
- Toda edición invalida la revisión confirmable. Una confirmación recibida mientras se procesa otro mensaje no puede aprobar automáticamente la vista previa posterior.
- La cancelación del usuario, del panel o por timeout invalida respuestas de IA pendientes. Las tareas comprueban que la sesión siga siendo la misma después de esperas relevantes. Durante el envío final al sitio se informa que no se puede garantizar la cancelación.
- El formulario exige destinos para datos no vacíos y lee los valores después de escribir. Verifica otra vez después de la vista previa y justo antes de enviar. El formulario preparado es de un solo uso y corresponde al contenido exacto del borrador.
- Una captura de una página cualquiera ya no sustituye una vista previa fallida. La página de vista previa debe pertenecer al sitio, no ser el editor y contener los textos esperados. El envío del texto y, cuando corresponde, de la captura debe resultar exitoso para habilitar confirmación. Esto acredita envío aceptado por WhatsApp, no lectura por la persona.
- PREVIEW_ONLY bloquea incluso la entrada al navegador. PREVIEW_ONLY o DRY_RUN bloquean el envío y la eliminación también en la capa del navegador. Los defaults de Compose y `.env.example` pasan a `true`.
- Un fallo después del clic en Salva queda como resultado incierto. Se bloquea otra publicación en esa sesión hasta verificar el resultado y cerrarla explícitamente. No se indica repetir una creación sin verificar.
- La política de transporte de IA queda únicamente en el SDK: timeout por intento de 45 segundos y un reintento de fallos transitorios. Se registran modelo de respuesta, ID, tokens y duración sin imprimir el JSON completo del anuncio. Un intento de reparación de formato es una llamada adicional distinta de ese reintento de transporte; no se promete un máximo de dos solicitudes para todo trámite.
- El panel comprueba errores HTTP antes de mostrar éxito al cancelar sesiones o quitar números. Se muestran los estados Publicando y Verificar en el sitio.

## Archivos y comprobaciones

Lógica literal y operaciones: `src/draft.ts`. Estado: `src/session.ts`. Coordinación y confirmación: `src/handler.ts`. Contrato y prompt: `src/ai/chat.ts`, `src/ai/prompt.ts`. Representación: `src/preview.ts`. Destinos y verificación del sitio: `src/browser/fields.ts`, `helpers.ts`, `form.ts`. Defensa del modo de prueba en eliminación: `src/browser/cancel.ts`.

Las reproducciones del informe previo están en el commit `252ad98`. Su script se retiró y se sustituyó por pruebas del comportamiento esperado en `test/draft.test.mjs`, `handler.test.mjs`, `ai.test.mjs` y `browser.test.mjs`. `test/source-harness.mjs` permite cargar módulos reales con sus fronteras externas simuladas. Las 21 pruebas de WhatsApp continúan intactas.

Validación al cierre de implementación: `npm test` aprobado, 64 pruebas y 0 fallos, incluidas las 21 de conexión originales; `npm run build` aprobado; `git diff --check` aprobado. Se ejecutó con Node 24.14.1. El fallback de transpilación de pruebas para Node 20 queda además sujeto a CI remota. API, WhatsApp y sitio están simulados; no hubo llamadas pagas ni publicaciones reales.

Docker local: el daemon `dockerDesktopLinuxEngine` no está disponible. No se construyó una imagen local. El workflow se separó en verificación de PR y publicación de candidata; no ejecuta publicación con secretos en eventos pull_request. Se conserva la etiqueta versión+commit y se escribe el digest en el resumen de Actions.

## Límites y seguimientos

- Falta la prueba contra el modelo actual y WhatsApp en la VPS. La extracción inicial puede necesitar una aclaración si el mensaje mezcla instrucciones con el cuerpo en una sola línea o incluye metadatos no reconocibles. El control prefiere rechazar antes que aceptar una omisión o reescritura silenciosa. `#riprova` reusa el original sin pedir que se vuelva a pegar.
- Las ediciones libres se interpretan con IA, pero solo pueden aplicarse las operaciones admitidas. El clasificador local reconoce pedidos explícitos frecuentes en italiano; un pedido formulado de otra manera puede mostrarse como consulta. No se promete comprensión universal de lenguaje natural.
- El original, borrador y bloqueo de resultado incierto están en memoria. Tras reiniciar, un guardado que hubiera quedado incierto debe verificarse manualmente en el sitio antes de crear otra publicación. Esta iteración se despliega únicamente en prueba; el ensayo de persistencia de una publicación real no forma parte de su aceptación.
- La comprobación de textos del sitio es deliberadamente estricta. Debe validarse el formato del sitio real con DRY_RUN antes de activar producción. Puede rechazar una representación legítima si el sitio transforma su contenido; se diagnostica esa diferencia antes de relajar el control.
- La eliminación solo recibió guardias de modo de prueba, rechazo de enlaces ambiguos y eliminación del éxito incondicional. La identificación inequívoca por ID y la búsqueda al cambiar de día siguen pendientes de una tarea separada. No usarla como mecanismo de recuperación de esta prueba.
- Deduplicación de mensajes entrantes, reenvío del QR vigente a un panel recién abierto, coincidencia exacta de identidades LID y auditoría detallada de dependencias quedan como seguimientos del informe previo. No se cambiaron autenticación ni whitelist en esta iteración.
- Audio y fotografía no forman parte de la aceptación acordada. No se ejecutaron sus flujos reales ni se anuncia validación de ellos.

## Publicación y situación de accesos

El conector confirmó main en `fb12b633eab6084d5f563f3675517c7dcaa5439e` y el PR #1 abierto en borrador, sin merge, con head remoto `dac57221f8e829c8ca0f1109eb2acd906133481c`. Al crear la rama UX, volvió a devolver HTTP 403 Resource not accessible by integration. La terminal no resolvió GitHub (`getaddrinfo() thread failed to start`) y SSH falló antes de autenticar. Estos resultados no invalidan el gh ni el SSH que funcionan en la terminal del usuario.

Hubo además un bloqueo transitorio por un perfil con `/workspace` inválido en Windows; quedó corregido y se retomó el checkout existente sin perder cambios.

Para publicar desde el PowerShell del usuario, después del commit y con el checkout limpio:

```powershell
cd C:\Users\Win11\Documents\ChatGPT\VPS\necrologia-bot
git push origin fix/whatsapp-reconnect-20261206
if ($LASTEXITCODE -ne 0) { throw "Fallo el push de documentacion de la reparacion" }
git push -u origin fix/text-draft-fidelity-20261207
if ($LASTEXITCODE -ne 0) { throw "Fallo el push del arreglo de texto" }
gh pr create --repo jimbbe/necrologia-bot --draft --base fix/whatsapp-reconnect-20261206 --head fix/text-draft-fidelity-20261207 --title "fix: preserve literal obituary text and bind preview confirmation" --body-file docs/PR-TEXT-FIDELITY.md
if ($LASTEXITCODE -ne 0) { throw "Fallo la creacion del PR; revisar si ya existe antes de repetir" }
```

No se hace push a main ni merge. El primer push publica solo los cuatro commits documentales locales ya preparados para el PR #1. El segundo publica la nueva implementación. El nuevo PR queda apoyado en la reparación; tras aprobar y mergear la reparación, se puede cambiar su base a main y volver a comprobar su diff antes de mergearlo con aprobación.

## Imagen y despliegue siguientes

La imagen de esta versión fue publicada y verificada en CI para `cffd973002db93f75cb96029073f310398faab92`. Tag: `jimbe01/necrologia-bot:3.0.2-cffd973002db93f75cb96029073f310398faab92`. Digest del índice OCI: `sha256:51d6a49073eaab8096193593b0403b60be28072828c15ccf7689083766bc7e8a`. Se descarga por digest y se comprueba la label de revisión antes de detener el bot. Los cambios operativos posteriores no alteran el código de esta imagen.

La última candidata documentada en la VPS es la de conexión, imagen de revisión `9611dcc`, digest `sha256:a1953d8d9262be6582efd42aef612439ca7354740824f4812136ade06734a4d7`, en PREVIEW_ONLY=true y DRY_RUN=true. No se volvió a consultar su estado vivo desde esta implementación.

Antes de reemplazarla: inspeccionar imagen y configuración efectivas, mantener los archivos de Compose/overrides actuales, verificar cliente único y conservarlos en un nuevo directorio privado. Detener solo app para respaldar consistentemente data, verificar el tar y su SHA-256, y conservar la imagen anterior con un tag único. Arrancar la candidata con ambos flags de prueba y comprobarlos dentro del contenedor. No copiar el Compose del repositorio sobre el de la VPS ni operar Caddy compartido.

El respaldo previo documentado es `/docker/necrologia-bot/repair-backups/20261206T233725Z`; su rollback recupera la imagen anterior 3.0.0 en modo prueba. Para el próximo despliegue hay que crear un rollback nuevo que recupere la candidata de conexión `9611dcc`, conservando datos actuales y ambos flags. No restaurar ni borrar auth automáticamente.

## Prueba de texto pendiente del usuario

Solo después de confirmar el nuevo digest desplegado y ambos flags efectivos:

1. Enviar `#necro` y luego una participación ficticia con identidad en la instrucción, un nombre en línea separada y una despedida posterior. Comprobar que aparece directamente una sola vista previa, sin un «ok» preliminar.
2. Comparar palabras, mayúsculas y saltos; la despedida y la mención del nombre dentro del saludo deben estar intactas.
3. En otra participación con nombre y apellido visibles, enviar «Togli Collaudo». Debe cambiar solo el apellido visible; la identidad interna permanece para el sitio y el resto del texto sigue igual.
4. Preguntar dónde está el párrafo final. Debe mostrarse el borrador vigente sin editarlo ni pedir reenviar el original.
5. En una prueba con un párrafo de recuerdo antes del nombre, pedir moverlo inmediatamente después del nombre. Debe trasladarse literalmente antes del saludo que ya estuviera en el cierre.
6. Esperar la vista previa nueva y enviar `#conferma`. Debe responder PREVIEW con el mismo nombre visible y ninguna publicación. No enviar datos reales.

No ejecutar el script histórico de despliegue de la reparación para instalar 3.0.2: tiene un digest fijo de 3.0.1 y un baseline anterior distinto. Para esta etapa se preparó `scripts/deploy-text-preview.sh`, fijado al digest de la imagen UX verificada.

## PR, CI e imagen publicados; despliegue UX preparado

- El usuario publicó ambas ramas. PR #1 conserva la reparación con head documental `252ad98`; PR #2 está abierto en borrador, sin merge: https://github.com/jimbbe/necrologia-bot/pull/2 . Base del PR #2: rama de reparación en `252ad9866bffd3de5a6ae7d5e7acabf98ffb7594`; primer head UX: `cffd973002db93f75cb96029073f310398faab92`.
- El usuario inspeccionó los flags dentro del contenedor y aportó `PREVIEW_ONLY=true` y `DRY_RUN=true`. Esto confirma los flags de esa inspección; no identifica por sí solo la imagen ni valida el nuevo flujo UX.
- CI de push: https://github.com/jimbbe/necrologia-bot/actions/runs/47891517242 . Job verify `146882725334` y publish `146882953951`: aprobados. Instalación, 64 pruebas, build y publicación Docker completos. Node de pruebas: `20.20.2`; queda verificado el fallback de transpilación que no se ejecutó localmente con Node 24. npm vuelve a informar las 24 vulnerabilidades conocidas; no se actualizaron dependencias.
- CI del PR: https://github.com/jimbbe/necrologia-bot/actions/runs/47891539001 . Verificación aprobada y publicación omitida, como corresponde al evento pull_request.
- El digest anterior se confirmó tanto en la exportación de Buildx como en el resumen del job. La candidata sigue siendo la del commit cffd973 aunque el PR reciba documentación o scripts operativos posteriores.
- `scripts/deploy-text-preview.sh` reemplaza la operación histórica para esta etapa. Exige la imagen de conexión anterior y su revisión, ambos flags activos, configuración efectiva sin deriva, servicio único app, mismo montaje/redes/entorno y ausencia de otros contenedores con acceso al directorio de datos, incluso mediante montajes de un directorio padre.
- Conserva copias privadas de todos los archivos Compose usados realmente por el contenedor, incluidos overrides previos, y de .env si existe. Verifica el hash de configuración del contenedor y que la candidata solo cambie imagen y flags. No edita ni reemplaza el Compose original ni otros servicios.
- Descarga la imagen por digest y verifica su label antes de detener. Conserva la imagen de conexión con un tag único `rollback-text-FECHA`; genera rollback privado que comprueba imagen anterior, estado running y ambos flags de prueba.
- Detiene solo app, crea un tar consistente de data, comprueba su índice y SHA-256, y luego recrea solo app. Nunca arranca dos clientes con la misma autenticación ni borra/restaura auth. Un error después de detener activa recuperación de la candidata de conexión previa con datos actuales y ambos modos de prueba.
- Evidencia por ejecución: `/docker/necrologia-bot/repair-backups/FECHA-text`. Puede contener credenciales y mensajes: no compartirla ni commitearla. La salida pública solo muestra identificadores de imagen, flags, health, versión/códigos de WhatsApp y ruta de recuperación; no muestra QR ni mensajes.
- Validación local del script: cinco bloques Python parseados; fixture válido aceptado y ocho configuraciones inseguras rechazadas con `python scripts/check-text-deploy.py`. Se comprobó localmente el formato de `docker compose config --hash app`, sin daemon ni red. Git Bash local no pudo iniciar por el sandbox de Windows: no se declara validación Bash local. La transferencia remota exige `bash -n` antes de ejecutar el script.
- Todavía no se ejecutó este despliegue UX. Tras recibir la salida real, registrar directorio, IDs, resultado de flags/health, recuperación y prueba funcional; no inferir éxito de WhatsApp a partir del HTTP 200.

## Despliegue UX ejecutado y conexión recuperada

La salida de PowerShell aportada por el usuario confirma la ejecución de `scripts/deploy-text-preview.sh` del commit operativo `ede6be6c0ceba7bb13991ee2d09b1437e9329be2`. El usuario publicó ese commit y actualizó el PR #2 antes de ejecutarlo. No se mergeó ningún PR.

- Respaldo y evidencias privados: `/docker/necrologia-bot/repair-backups/20261207T184526Z-text` (inicio 7 de diciembre, 15:45:26 de Argentina). No compartir los archivos privados.
- Aprobaron las comprobaciones de imagen previa, Compose efectivo y su hash, ambos modos de prueba, montaje, redes, entorno y acceso exclusivo a los datos. La sintaxis Bash también aprobó en la VPS antes de ejecutar el script.
- Descarga por digest verificada: `sha256:51d6a49073eaab8096193593b0403b60be28072828c15ccf7689083766bc7e8a`. Revisión de aplicación: `cffd973002db93f75cb96029073f310398faab92`.
- Se detuvo únicamente app. El respaldo consistente `data.tar.gz` aprobó comprobación del índice y SHA-256; la salida de sha256sum devolvió OK antes del arranque de la candidata.
- La imagen anterior de conexión fue conservada con el tag `jimbe01/necrologia-bot:rollback-text-20261207T184526Z`. Los IDs completos y las configuraciones están en los JSON privados del respaldo; no se inventan IDs que no fueron incluidos en la salida compartida.
- El arranque de la candidata aprobó comprobación de imagen y flags efectivos: PREVIEW_ONLY=true y DRY_RUN=true. Los archivos Compose originales no se editaron; la operación usa copias privadas de la configuración y un override de imagen y modos de prueba.
- Health observado con uptime 19 segundos: status=ok, waStatus=open. Versión de WhatsApp: `2.3000.1057620564`. No se observaron códigos de desconexión en esa ventana. Esto confirma conexión en el arranque; queda pendiente la aceptación del contenido por el usuario.
- No se borró ni restauró auth y no hubo publicación real durante esta operación. Se mantiene el modelo de IA configurado previamente.
- Recuperación de la candidata de conexión anterior, conservando los datos actuales y ambos modos de prueba: `bash /docker/necrologia-bot/repair-backups/20261207T184526Z-text/rollback.sh`. No restaura auth ni utiliza el rollback histórico de 3.0.0.
- El conector verificó el PR #2 en ede6be6, abierto en borrador y sin merge. CI de ese head operativo: https://github.com/jimbbe/necrologia-bot/actions/runs/47894378695 , aprobado. La imagen sigue siendo la de cffd973; el código de aplicación no cambió en ede6be6.
- Pendiente: prueba del usuario por texto, conservación literal de nombre/párrafos, eliminación solo del apellido visible, consulta sin edición y traslado exacto de un párrafo. La activación de publicaciones reales y cualquier cambio de modelo quedan para una etapa posterior.

## Aceptación de texto fallida — 8 de diciembre de 2026

Las capturas posteriores muestran localidad Nulvi duplicada desde la primera vista previa y tres instrucciones de eliminación sin el resultado esperado. El extracto Docker aportado confirma la misma imagen candidata y respuestas del modelo grok-4.3. Las 64 pruebas existentes pasan, pero no cubrían esta secuencia. La aceptación funcional queda fallida; conservar los modos de prueba y no activar publicaciones reales con esta candidata.

Diagnóstico, reproducciones, límites de los logs y plan de corrección en [DIAGNOSIS-TEXT-2026-12-08.md](DIAGNOSIS-TEXT-2026-12-08.md). Esta revisión no modifica el código de aplicación, el modelo ni el despliegue.
