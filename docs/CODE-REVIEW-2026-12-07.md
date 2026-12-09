# Revisión de código y propuesta mínima para el flujo de texto

Este informe describe el estado anterior al arreglo editorial. Las reproducciones originales están en el commit `252ad98`; el script histórico fue reemplazado por pruebas de regresión en `test/`. La implementación y las comprobaciones posteriores se registran en `docs/TEXT-FIDELITY-2026-12-07.md`.

Fecha: 7 de diciembre de 2026. Aplicación personal, un usuario. Revisión del checkout `d7f6a723de4c7254239fbecc6c8e4a187b1261ed`, rama `fix/whatsapp-reconnect-20261206`. La candidata documentada contiene el código de aplicación de `9611dcc`; los commits posteriores previos a esta revisión son operativos o documentales.

## Resultado y alcance

La conexión recuperada permite usar el bot, pero el flujo de texto todavía no ofrece fidelidad suficiente para habilitar publicaciones reales. El problema principal es que el texto vuelve a ser redactado por la IA en cada corrección, sin un original independiente y sin comprobar qué cambios estaban autorizados. Hay además problemas deterministas de estado, validación y confirmación que un modelo mejor no puede resolver por sí solo.

Se revisaron todos los módulos de `src/`: WhatsApp, entrada de mensajes, sesiones, IA y prompt, renderizador, automatización del sitio, configuración, panel y autenticación, whitelist, transcripción y fotos. También las pruebas existentes, dependencias declaradas, Dockerfile, Compose, workflow, guías de operación y script de despliegue de la reparación. Audio y fotografía se leyeron para entender las interacciones; su validación funcional queda fuera del alcance acordado.

Esta revisión no cambió el comportamiento de la aplicación, no accedió a credenciales ni a archivos de autenticación y no ejecutó llamadas pagas, operaciones en el sitio ni publicaciones reales. No se inspeccionó nuevamente el estado vivo de la VPS. La configuración efectiva vigente y las respuestas crudas de IA correspondientes a las capturas no están disponibles en esta revisión.

## Hallazgos prioritarios

P1: corregir antes de habilitar publicación real. P2: corregir con el flujo o abordar como seguimiento acotado. Las referencias corresponden al código revisado, antes de implementar las correcciones.

### 1. P1 — No existe un original fiable y las correcciones reemplazan el borrador

- `src/session.ts:64`: la sesión guarda los datos estructurados cuando ya están completos, pero no conserva por separado el texto original, la versión del borrador ni qué vista previa se entregó.
- `src/ai/chat.ts:16` y `:164`: el historial se recorta por cantidad de mensajes y se elimina al devolver datos completos, antes de la confirmación definitiva.
- `src/handler.ts:38`: corregir cierra el navegador, borra el historial y llama a `startSession`, que pone los datos en `null`. Después manda a la IA una reconstrucción de los campos y le pide producir otro resumen.
- `src/handler.ts:315`: cualquier texto en estado de confirmación, incluso una pregunta o queja, se transforma en una solicitud de edición.

**Consecuencia:** se pierde la referencia original y una pregunta como «¿dónde quedó el párrafo final?» puede iniciar otra redacción. Se reprodujo localmente que esa pregunta borra el borrador guardado y deja la sesión recopilando. Explica por qué el usuario termina reenviando el texto completo.

**Cambio:** conservar original y borrador actual en la sesión; editar sobre el borrador existente mediante cambios puntuales validados. Una pregunta no modifica datos. Un error de IA tampoco elimina la última versión válida.

### 2. P1 — El prompt contiene instrucciones incompatibles con conservar el texto

- `src/ai/prompt.ts:124` y `:261` ordenan quitar el nombre de todos los campos y reformular las frases.
- `:291` ordena usar exactamente el texto del operador.
- `:38`, `:195` y `:196` encasillan las participaciones y desalientan campos posteriores al nombre, aunque el operador haya enviado una despedida que debe conservarse.
- `:183` y `:276` imponen capitalización aun cuando el operador eligió mayúsculas.
- `:157` exige un primer «ok» para generar los datos. Luego el handler exige otra confirmación sobre otra representación.

**Consecuencia:** las instrucciones favorecen la supresión de nombres dentro de frases legítimas y la redistribución del contenido. La conversación muestra ambas cosas. La regla del nombre no distingue un nombre central ya separado de una mención intencional en una despedida.

**Cambio:** unificar la regla de fidelidad; no corregir estilo, capitalización, puntuación o menciones internas sin pedido explícito. Permitir texto posterior al nombre en una participación. Separar extracción de datos de autorización para publicar. La única confirmación final la administra el código.

### 3. P1 — Una vista previa fallida puede quedar habilitada para publicación

- `src/handler.ts:135`: se ignora el booleano de entrega de la vista previa textual.
- `:168`: se habilita `confirming` antes de comprobar el envío de la captura.
- `:178`: si falla la captura se invita igualmente a publicar con `#conferma`.
- `src/browser/form.ts:288`: si falla la captura de la vista previa se usa una captura de la página actual y se informa como vista previa, sin verificar que sea la representación esperada.

**Reproducción:** con envíos de texto e imagen simulados que devuelven `false`, un `#conferma` alcanza el sustituto de `submitForm`. No se abrió un navegador real ni se publicó nada.

**Cambio:** guardar la revisión de borrador cuya vista previa se envió correctamente. Toda edición invalida esa autorización. Para modo real, exigir también formulario verificado y vista previa del sitio válida; una captura arbitraria o un envío fallido no habilitan la publicación. Un envío exitoso significa que WhatsApp aceptó el envío, no que la persona lo haya leído; la confirmación explícita sigue siendo necesaria.

### 4. P1 — El formulario tolera campos ausentes y no verifica el contenido final

- `src/browser/helpers.ts:77` y `:93`: un selector inexistente devuelve `false`.
- `src/browser/form.ts:191` y `:194`: se ignora el resultado para nombre y campos comunes, incluso para textos no vacíos. El registro de «campos completados» tampoco prueba que se hayan escrito.
- El código escribe `testo_chiusura` para todas las tipologías (`:204`): no hay una prohibición del renderer o formulario que por sí sola explique el párrafo perdido de las capturas.
- No hay una lectura comparativa de los valores del DOM contra el borrador antes de habilitar la confirmación.

**Consecuencia:** un cambio de selectores del sitio puede dejar contenido sin cargar y aun así permitir seguir. Es un riesgo observado en el código; no se comprobó un cambio real del sitio ni se atribuye a esto la pérdida concreta de las capturas.

**Cambio:** distinguir campos opcionales vacíos de contenido solicitado que debe escribirse; fallar si falta un destino necesario. Limpiar inputs explícitamente, leer los valores escritos y compararlos con los esperados, admitiendo solo normalizaciones técnicas documentadas, como CRLF/LF. Asociar formulario, vista previa y confirmación a la misma revisión del borrador.

### 5. P1 — El contrato de salida de IA no se valida completamente

- `src/ai/chat.ts:124`: la anotación TypeScript no valida el JSON recibido en ejecución.
- `:126`: se aceptan valores por su presencia; no hay validación completa de enum, tipos y contenido obligatorio por tipología. Una tipología desconocida se aceptó en la reproducción local.
- `:28`: el extractor cuenta llaves sin considerar si están dentro de cadenas JSON.
- `:76`: la respuesta del segundo intento por campos faltantes se devuelve como texto sin pasar por el mismo parser. Se reprodujo que un JSON correcto con la etiqueta interna termina como respuesta textual, sin generar una vista previa.

**Cambio:** un único parser/validador para todas las respuestas, con errores recuperables y límite de intentos. Usar salida estructurada si el modelo seleccionado la admite, pero mantener la validación local. Rechazar tipos, enums y operaciones no admitidos; no exponer etiquetas ni JSON internos al usuario. Para participación, validar también apertura y localidad, además de identidad y nombre visible.

### 6. P2 — Nombre interno y nombre visible se mezclan, y el código cambia mayúsculas

- `src/ai/chat.ts:151`: cambia `PROVA` a `Prova` incluso si la IA lo devolvió exactamente como se pidió. Reproducido sin llamar a la API.
- `src/preview.ts:62` y `src/browser/form.ts:188`: usan `nome_visualizzato`, con fallback al apellido y nombre internos.
- `src/handler.ts:84` y `:94`: el mensaje de finalización usa siempre la identidad interna. `src/session.ts:105` y `:155` también muestran esa identidad al panel.

**Consecuencia:** el usuario quita el apellido visible pero puede volver a verlo en la confirmación de prueba y creer que se reintrodujo. Esa respuesta, por sí sola, no demuestra que se hubiera vuelto a cargar en el sitio. El fallback sí puede reintroducirlo visualmente si la nueva respuesta de IA omite `nome_visualizzato`.

**Cambio:** conservar la identidad administrativa cuando el sitio la requiere, pero hacer obligatorio y estable el nombre visible. «Quitar el apellido» modifica únicamente el nombre visible, salvo indicación distinta. Usar el mismo acceso al nombre visible en vista previa, formulario y mensajes; no aplicar Title Case automáticamente.

### 7. P2 — Cancelar o vencer una sesión no invalida tareas pendientes

`src/handler.ts:69` y `:397` cancelan fuera de la cola de mensajes. Tras los `await chat(...)` no se comprueba que siga existiendo la misma sesión/revisión.

Se reprodujo: cancelar desde el panel durante una respuesta de IA pendiente elimina la sesión, pero la respuesta tardía todavía envía otra vista previa. En modo con navegador también existe una ruta de trabajo posterior a la cancelación, aunque esa variante no se probó contra el sitio.

**Cambio:** identificador de sesión/revisión y comprobaciones después de cada espera relevante; invalidación inmediata al cancelar, con abort de la llamada de IA cuando sea posible. No alcanza con encolar la cancelación detrás de una petición bloqueada. Hacer segura la limpieza concurrente del navegador.

### 8. P2 — Reintentos de IA superpuestos, esperas y diagnóstico de gasto incompletos

`src/ai/chat.ts:7` no configura timeout ni reintentos del SDK y `:45` agrega tres intentos propios, para cualquier error. Con el SDK instalado y respuestas HTTP 500 simuladas se observaron **nueve intentos HTTP**. Esto no equivale a nueve respuestas facturadas: depende de qué haya procesado el proveedor.

Los logs incluyen tokens (`:59`), pero no identifican respuesta/modelo efectivo, duración y reintentos por operación. Además, `:162` registra el contenido personal completo; `src/whatsapp.ts:363` registra fragmentos de mensajes.

**Cambio:** una sola política de reintentos para fallos transitorios, timeout explícito y cancelación. No reintentar errores de autenticación o solicitudes inválidas como si fueran transitorios. Registrar identificadores técnicos, modelo de la respuesta, tokens disponibles y latencia sin volcar el texto completo. La factura del proveedor sigue siendo la fuente de gasto real.

## Otros resultados de la revisión

| Área | Resultado / seguimiento acotado |
| --- | --- |
| Transporte WhatsApp | Conservar la reparación actual: inicio serializado, control de sockets anteriores, backoff, corte de 405 y preservación de autenticación. Las 21 pruebas existentes cubren este módulo; no prueban fidelidad editorial. |
| Mensajes repetidos | `src/whatsapp.ts:293` no distingue tipo de upsert ni deduplica mensajes entrantes por ID. Revisar con una reproducción de reentrega antes de añadir una solución; no atribuirle las capturas ni introducir infraestructura nueva. |
| Eliminación real | `src/browser/cancel.ts:42` toma el primer enlace encontrado y `:76` puede devolver éxito sin marcador de confirmación. Se busca por nombre y fecha actual, no ID de publicación; no es una identificación inequívoca ni cubre bien las últimas 24 horas al cambiar de día. Resolver antes de ofrecer eliminación real fiable. |
| Modos de prueba | `handleConfirm` sí bloquea `submitForm` con PREVIEW_ONLY o DRY_RUN; no se encontró publicación real en esa ruta con los flags activos. Añadir defensa también dentro de las operaciones que crean/eliminan. `#elimina` comprueba PREVIEW_ONLY pero no DRY_RUN. Hoy `lastPublished` solo se llena tras una publicación real y se pierde al reiniciar: esta omisión no demuestra una eliminación alcanzable en el despliegue de prueba actual. |
| Configuración y guías | `src/config.ts` tiene defaults seguros, pero Compose y `.env.example` inyectan `false` para ambos modos cuando faltan valores. Contradice la promesa de README. Cambiar defaults de ejemplo/Compose a prueba y documentar activación explícita. |
| Operación de la VPS | La prueba usa un override privado. Un comando futuro de Compose que omita ese override puede perder sus flags. Documentar y comprobar los archivos efectivos en cada operación; no reemplazar el Compose real con el del repo ni afectar Caddy compartido. La guía DEPLOY conserva consejos de borrar auth y recrear stacks ante errores: deben reemplazarse por diagnóstico y recuperación conservadora. |
| Panel | `src/admin/public/index.html:255`, `:438`, `:503`: POST/DELETE no comprueban siempre HTTP ok y se muestran éxitos de cancelación/baja aunque falle la petición. Mostrar resultado real y recuperar botones ante error. |
| QR | `src/admin/ws.ts` difunde eventos nuevos; no conserva y reenvía el QR vigente al cliente que abre el panel después. Conviene poder consultar el QR actual sin borrar auth. No es motivo para volver a tocar el ciclo de conexión completo. |
| Autorización | `src/whitelist.ts` permite coincidencia por últimos seis dígitos, más amplia que una identidad exacta. Evaluar coincidencia exacta y tratamiento explícito de LID con las identidades reales, sin romper a ciegas el acceso del único usuario. La whitelist versionada está vacía; no se incluyeron números en esta revisión. |
| Dependencias | npm informó previamente 24 vulnerabilidades, incluidas 3 críticas. No se auditó su detalle ni exposición en esta revisión; no ejecutar audit fix --force ni mezclar una actualización masiva con el arreglo de fidelidad. |
| CI | El workflow verifica y publica en pushes a main y a la rama de reparación; no hay evento pull_request ni cobertura de otra rama UX. Incorporar verificación para PRs y separar la condición de publicación; conservar tags por versión+commit y digest. |
| Audio y fotos | No se propone ampliarlos ahora. Mantenerlos fuera de la aceptación de esta iteración, según lo pedido por el usuario. |

## Qué prueba la conversación y qué todavía no

Las capturas prueban pérdida o reescritura visible de contenido y contradicciones entre mensajes sucesivos del bot. No contienen el JSON crudo de cada etapa: no permiten determinar en qué respuesta exacta se perdió un campo.

La comprobación de control sobre `src/preview.ts` conserva tanto el párrafo final como las mayúsculas cuando recibe esos valores. Por eso no corresponde afirmar que el renderizador elimina siempre el cierre: el contenido puede haber llegado ya perdido o redistribuido por la IA. La captura del sitio tampoco fue parte de esas pruebas con PREVIEW_ONLY=true.

## Implementación propuesta, por archivo

La solución conserva el proceso actual, las sesiones en memoria y Puppeteer. No requiere Baileys 7, SQLite, colas externas, microservicios ni otro panel.

| Archivo | Cambio concreto |
| --- | --- |
| `src/session.ts` | Agregar texto original, borrador actual, ID/revisión y revisión de vista previa entregada. Mantener datos válidos al editar; invalidar confirmación al cambiar. Conservar el timeout actual, con invalidación de operaciones pendientes. |
| `src/draft.ts` (nuevo, pequeño) | Funciones puras para validar borrador y aplicar cambios admitidos sobre la revisión esperada. Empezar por quitar apellido visible, reemplazar texto exacto y mover un fragmento existente entre apertura/cierre. Validar texto anterior y destino; rechazar coincidencias ambiguas. No implementar un editor general ni borrar coincidencias globalmente. |
| `src/ai/chat.ts` | Interpretar consulta, datos nuevos o solicitud de cambio con contrato estructurado; validar todas las respuestas. Para texto aportado, copiar fragmentos literales y verificar que no se omitan párrafos; no aceptar una reescritura como sustituto silencioso. Una instrucción ambigua pide aclaración y conserva el borrador. Unificar retry/timeout y métricas mínimas. |
| `src/ai/prompt.ts` | Reducir reglas repetidas y eliminar contradicciones. Distinguir instrucciones del operador y cuerpo del anuncio. Permitir despedidas posteriores al nombre; preservar palabras, saltos, mayúsculas y menciones internas. No prometer haber aplicado cambios que el código no haya aceptado. |
| `src/handler.ts` | Consultar/editar sin reiniciar la sesión; aplicar cambios validados. Generar una sola vista previa del borrador actual y pedir únicamente la confirmación final explícita. Informar qué cambió y conservar el resto. Validar sesión/revisión tras llamadas asíncronas y antes de publicar. |
| `src/preview.ts` | Renderizar exclusivamente el borrador aceptado; compartir selección del nombre visible y orden de campos con el formulario. No producir un resumen nuevo por IA para representar el mismo borrador. |
| `src/browser/helpers.ts`, `src/browser/form.ts` | Exigir los campos necesarios, escribir/limpiar explícitamente y comparar valores del DOM con el borrador. Devolver evidencia de formulario y vista previa válida ligada a la revisión. Impedir enviar con revisión distinta o sin evidencia. |
| `src/browser/cancel.ts` | Guardia de modo de prueba en la propia operación. Corregir identificación y resultado de eliminación en una tarea separada antes de usarla realmente. |
| `src/config.ts`, Compose, `.env.example`, guías | Defaults de prueba coherentes; no perder flags al operar el despliegue. Documentar la configuración real sin copiar credenciales. |
| `test/*.test.mjs`, workflow | Agregar pruebas de dominio, handler y formulario, y verificación de PR. Conservar las 21 pruebas de conexión. |

No basta con pedir al modelo «no cambies nada». El código debe comprobar que una operación solo cambie sus campos autorizados. Para segmentar inicialmente un texto, el modelo puede señalar fragmentos del original que el código copia; si la distribución es ambigua, se pregunta. La identidad administrativa se extrae por separado. La preservación literal del cuerpo no implica tratar la instrucción «hacé una participación para...» como parte del anuncio.

Ejemplo de aceptación con datos ficticios: al quitar el apellido visible, solo cambia `nome_visualizzato`; se conserva la identidad interna requerida por el sitio y todos los demás campos permanecen idénticos. Al mover una despedida debajo del nombre, se mueve el fragmento exacto, sin sustituirlo por otra frase ni borrar su mención del nombre.

Antes de la publicación real también debe tratarse el resultado incierto de `Salva` (`src/browser/form.ts:348`, `src/handler.ts:118`). Un timeout posterior al clic puede ocurrir después de guardar. En ese caso no indicar simplemente «reintentá con #necro»: marcar resultado desconocido y verificar en el sitio para evitar una duplicación. No se reprodujo ese fallo contra producción.

## Modelo de IA y evaluación

La integración actual es xAI, con SDK OpenAI apuntando a `https://api.x.ai/v1`. El default del código es `grok-4-1-fast`; el modelo efectivo puede estar sobreescrito por `AI_MODEL`. El endpoint autenticado existente `/api/config` ya permite consultar la configuración no secreta; no hace falta construir otro endpoint para averiguarlo.

Tiene sentido comparar un modelo mejor siguiendo instrucciones, pero después de corregir el contrato y las reglas. Cambiar el modelo no elimina la capitalización impuesta por TypeScript, la pérdida del borrador al reiniciar ni el permiso de confirmar una vista previa fallida.

Propuesta: comparar el modelo efectivo y un candidato habilitado en la cuenta, con el mismo prompt corregido y las mismas secuencias sintéticas. Medir conservación literal, éxito de edición puntual, preguntas sin efectos, cantidad de turnos para terminar, latencia y tokens/costo por trámite completo. Incluir repeticiones para detectar variabilidad. No se hizo ningún benchmark pago ni se seleccionó otro modelo durante esta revisión; los precios y la disponibilidad se verificarán al elegirlo.

[Consola de consumo y facturación](https://console.x.ai/). [Estado del servicio](https://status.x.ai/). No son el panel del bot ni la facturación de ChatGPT.

## Validaciones de esta revisión

- `npm test`: 21 pruebas existentes aprobadas, 0 fallos.
- `npm run build`: aprobado.
- `node --experimental-vm-modules scripts/review-current-behavior.mjs`: 9 comprobaciones offline aprobadas en Node 24.14.1. Una es control del renderer y ocho reproducen comportamientos defectuosos. El script incluye fallback de transpilación para entornos sin stripTypeScriptTypes; ese fallback no se ejecutó en esta validación.
- El script sustituye IA, WhatsApp, temporizadores y automatización del sitio; en la comprobación de retry usa el SDK instalado con fetch simulado. Resultado: cero llamadas de red y cero publicaciones reales.
- Las reproducciones no son pruebas de aceptación del arreglo: hoy pasan porque los fallos existen. Convertirlas en pruebas del comportamiento esperado al implementar; no incluirlas tal como están como condición de calidad en CI.
- `git diff --check`: aprobado; se comprueba también el contenido agregado antes del commit.

Pruebas de regresión necesarias para la implementación: conservar párrafo final; conservar «Ciao Prova»; mayúsculas y saltos; quitar solo apellido visible; mover literalmente una despedida; varias correcciones sin recuperar contenido anterior; una consulta no edita; error de IA conserva borrador; salida inválida/segundo intento se valida; cancelación invalida respuesta tardía; revisión vieja o vista previa no entregada no permite enviar; selector ausente o DOM distinto impiden confirmar; política de reintentos acotada; ambos modos de prueba impiden efectos reales.

## Orden de entrega y recuperación

1. Mantener la reparación de conexión del PR #1 y la prueba de texto separadas del cambio editorial. No declarar validación editorial por el solo hecho de que WhatsApp conecte.
2. Implementar el cambio UX en un PR identificable, apoyado en la reparación, con las pruebas anteriores. Si la reparación todavía no está mergeada, declarar esa dependencia; no mergear nada automáticamente. Este informe y la reproducción offline se agregan a la rama de reparación para que también queden revisables mediante PR.
3. Crear una candidata por versión+commit y registrar digest. Probar primero sin sitio con PREVIEW_ONLY=true y DRY_RUN=true; luego comprobar mapeo del formulario con DRY_RUN=true y sin ejecutar Salva. Usar ejemplos ficticios.
4. Mantener una sola instancia con la autenticación, respaldo consistente y configuración anterior. No cambiar la sesión de WhatsApp ni otros servicios como parte del arreglo editorial.
5. Pedir al usuario repetir la secuencia de texto: pegar original, quitar apellido, mover cierre, preguntar por el borrador y confirmar la vista previa. Habilitar publicaciones reales solo después de aceptación explícita de esa etapa.

El registro de despliegue, digest de candidata actual, respaldo y rollback anterior se conserva en `docs/REPAIR-2026-12-06.md`. Esta revisión no genera imagen nueva ni ejecuta recuperación o despliegue.
