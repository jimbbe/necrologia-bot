# Diagnóstico: anuncio nuevo tratado como corrección — 8 de diciembre de 2026

## Alcance y estado

El usuario informa que la primera prueba de texto funcionó y aporta capturas de dos intentos posteriores fallidos. Se registra ese resultado sin extenderlo a una aceptación general: una nueva entrada distinta no llegó a producir vista previa.

Candidata documentada en runtime: 3.0.3, aplicación 6e85c270f330959e7a8c0b27c33d87f299c29702, digest OCI sha256:02ff5b123a847913d53e6e8a6fb2492bd25a0c973cf0347c9a1c354f66e330bd. Último despliegue acreditado: ambos flags de prueba activos y WhatsApp abierto. No se cambió aplicación, configuración, modelo ni despliegue durante este diagnóstico.

SSH del agente sigue rechazado en connect antes de autenticar. El usuario ejecutó y aportó el extracto filtrado de eventos flow de Docker entre 17:54 y 18:06 UTC (14:54–15:06 de Argentina), con truncated=false. El lector local recibió --events para conservar el recorrido de los turnos sin imprimir mensajes ni datos personales; no modifica la aplicación desplegada. Las conclusiones siguientes distinguen evidencia de ese extracto, reproducción local y contenido que no se registró.

## Secuencia confirmada en los registros reales

Todas las horas de esta tabla son de Argentina, el 8 de diciembre.

| Turno | TraceId | Validación del primer intento | Segundo intento | Estado final | Tiempo total | Tokens totales informados |
| --- | --- | --- | --- | --- | --- | --- |
| Anuncio nuevo, 14:58:40 | 5be9176c-1640-4de1-b59c-5154628d92e8 | source_missing a las 14:58:56 | ask aceptado a las 14:59:06 | collecting, revisión 0 | 26,253 s | 6347 |
| Respuesta de rechazo, 14:59:28 | e1caa29e-773f-4650-b7f2-b0e367b21d66 | source_missing a las 14:59:46 | ask aceptado a las 14:59:57 | collecting, revisión 0 | 28,982 s | 5796 |
| Reenvío tras cancelar/reiniciar, 15:00:37 | 437c61ff-7646-4daf-a6e2-4f83c8d4d6b5 | source_missing a las 15:00:50 | ask aceptado a las 15:01:09 | collecting, revisión 0 | 32,165 s | 6548 |

En los seis intentos HTTP de esos tres turnos el estado fue 200, con Grok 4.3 en las respuestas. No hubo reintento por error HTTP: el segundo intento fue provocado por la validación de la aplicación. queueMs=0 en los tres turnos. No hubo draft.validated ni preview.ready en esos turnos: nunca se aceptó la primera bozza.

El código solo produce source_missing en la comprobación de fidelidad de un borrador inicial. Por tanto, los primeros intentos sí produjeron una propuesta que llegó a ese validador, aunque no se guardó el JSON. El patrón real confirma rechazo de creación → corrección orientada a editar → ask aceptado sin borrador. Los logs no permiten identificar el fragmento concreto que faltaba en cada propuesta: el defecto de encabezado reproducido abajo es una causa suficiente y coincide con la estructura de la captura; no se afirma haber recuperado los valores de los campos del modelo.

Se confirma la contaminación de fuentes: antes de la respuesta negativa había sourceCount=1/sourceChars=195; la entrada siguiente tiene inputChars=17 y produce sourceCount=2/sourceChars=212. Coincide exactamente con la adición de «Nessuna delle due».

También se confirma la separación de sesiones: la prueba anterior usaba sessionId 992f471b-356a-4c0c-a366-1757ebd73258, cerrada a las 14:57:26 tras confirmar revisión 3. La sesión fallida nueva fue a6fd8a2d-f725-4b47-8d7e-4e093399ca31. Se canceló a las 15:00:23; a las 15:00:31 se creó 8dd1a007-67a8-4856-a62a-996d9bec31ad, revisión 0. El reenvío comienza de nuevo con una fuente de 195 caracteres. No es el borrador anterior que haya quedado abierto.

En la primera prueba se observan un replace de testo_apertura (revisión 1→2), un delete de 39 caracteres de testo_chiusura (2→3), vistas entregadas de cada revisión y publicación bloqueada por test_mode al confirmar revisión 3. Los flags son true en todos los turnos recibidos. Esto respalda el resultado favorable informado para ese flujo, sin probar variantes que no se ensayaron.

Los tres turnos fallidos consumieron seis respuestas y 18691 tokens totales informados, sin obtener borrador. No se convierten a dólares ni se infiere una tarifa. No hubo llamadas adicionales a la API durante el diagnóstico local.

## Lo que muestran las capturas

1. La sesión de prueba anterior termina con respuesta PREVIEW, sin publicación.
2. El usuario abre otra con #necro y envía una participación completa. La instrucción inicial contiene nombre y localidad; el cuerpo tiene una organización con otra localidad en su denominación, nombre en renglón separado terminado en punto y localidad final.
3. El bot pregunta qué modificación/corrección se desea, aunque aún no mostró una bozza.
4. El usuario responde «Nessuna delle due» y recibe otra pregunta de edición.
5. #cancella y un #necro nuevo no evitan que reaparezca el problema con el mismo texto.

Las capturas prueban el síntoma, no la propuesta JSON ni la validación exacta que precedió a cada pregunta. No se transcriben nombres personales ni identificadores de WhatsApp al repositorio.

## Fallos confirmados por código y reproducción

### A. Inconsistencia al separar la instrucción inicial del anuncio

En src/draft.ts, validateSourceFidelity excluye todas las instrucciones «Fai una partecipazione per…» al asignar apariciones a campos, pero su comprobación posterior de cobertura solo excluye esa línea si lo que sigue a per coincide exactamente con el nombre reconstruido o visible.

Así, con una entrada ficticia «Fai una partecipazione per Prova Collaudo Castelsardo», cuerpo con «Prova Collaudo.» y localidad Castelsardo, el borrador correcto con identidad Prova/Collaudo es rechazado como source_missing. La comprobación exige encontrar la instrucción completa dentro del anuncio visible. Al quitar únicamente Castelsardo de la instrucción, el mismo borrador literal pasa, conservando el punto del nombre y todas las palabras. No es necesario modificar el nombre o eliminar puntuación del usuario para reproducirlo.

Este es un defecto determinista con la estructura de la captura. El extracto confirma source_missing antes del ask en los tres turnos fallidos, pero no contiene las propuestas: no permite descartar además una omisión de otra línea o puntuación por parte del modelo. Una pregunta incorrecta también puede ser aceptada directamente en el primer intento, aunque no fue la secuencia de esos tres turnos.

### B. Recuperación orientada a editar incluso cuando se está creando

En src/ai/chat.ts, el mensaje de corrección para cualquier fallo de validación indica cómo eliminar fragmentos y termina ordenando usar ask si no se puede aplicar la modificación. Se utiliza igual con currentDraft=null.

Por otra parte, parseAiResponse y la validación contextual aceptan action ask con cualquier pregunta no vacía del formato permitido. No exigen que, sin borrador, la pregunta corresponda a datos faltantes o una ambigüedad concreta. Por eso una pregunta sobre «qué modificación deseas» cuenta como respuesta válida, se guarda en el historial y se entrega al usuario sin borrador ni error terminal.

La reproducción con respuestas hipotéticas draft correcto → source_missing → ask de modificación genera exactamente esa clase de pregunta. No son respuestas recuperadas del modelo real.

### C. Las respuestas a preguntas se mezclan con el texto fuente

En src/handler.ts, mientras session.data sea null, se agrega el mensaje recibido a originalMessages antes de llamar a la IA, salvo comandos/consultas reconocidos. «Nessuna delle due» se incorpora como si fuera texto del anuncio. La misma reproducción confirma que después queda en las fuentes junto con el original, sin haberse solicitado añadirla al anuncio.

Esto agrava el bucle: una futura bozza fiel puede quedar obligada a incluir una respuesta de conversación que nunca debía publicarse. Es distinto del requisito legítimo de conservar párrafos enviados en varios mensajes o respuestas con datos administrativos.

### D. La cancelación sí limpia el estado en la reproducción

cleanupSession llama clearChatHistory y deleteSession; startSession crea un objeto con data=null, fuentes vacías y revisión 0. La reproducción confirma que una nueva llamada a IA no lleva mensajes assistant de la sesión cancelada. La falla A se reproduce sin haber ejecutado la primera prueba exitosa.

Los IDs y revisiones del extracto real confirman nuevas sesiones en esos turnos. Junto con la reproducción de limpieza del historial, no hay fundamento para atribuir este fallo a que la primera sesión haya quedado abierta.

## La captura del panel no es una traza de desconexión de WhatsApp

En src/admin/public/index.html:575 se crea el WebSocket navegador-panel; en :618, ws.onerror escribe exactamente «WS / Conexion perdida, reconectando…». Ese registro corresponde al canal del panel. No equivale a un código de desconexión de Baileys.

La captura del panel tampoco muestra eventos flow de la franja de los turnos fallidos. Las métricas nuevas se escriben en stdout de Docker y no se reenvían al panel. El lector filtra esos eventos técnicos; el panel actual contiene además previews de mensajes y no debe compartirse como log completo sin revisar datos personales.

## Reproducción realizada

```text
node --experimental-vm-modules scripts/reproduce-new-draft-friction.mjs
```

Aprueban los controles del borrador correcto con puntuación, rechazo al añadir localidad al encabezado, recuperación hipotética hacia una pregunta incorrecta, contaminación de fuentes por respuesta conversacional y limpieza de estado/historial al cancelar. Usa datos ficticios, API/WhatsApp/navegador simulados, cero llamadas de red y cero publicaciones. Son aserciones diagnósticas del defecto actual, no criterios de aceptación del próximo arreglo.

El lector --events se comprobó desde PowerShell con una línea ajena y un evento con un campo privado: solo devolvió el evento y los campos técnicos permitidos. No hace falta reinstalar la imagen para extraer estos registros.

## Plan de corrección propuesto

1. Usar el mismo criterio para clasificar encabezados de instrucción tanto en asignación como en cobertura. Admitir nombre más localidad en la instrucción, sin exigir que esa instrucción aparezca en el texto publicado ni convertir la localidad en apellido. Mantener intactos nombre visible, puntuación y contenido del cuerpo; no arreglarlo borrando caracteres del usuario.
2. Enviar y validar explícitamente el modo crear/editar a partir de la existencia del borrador. La recuperación de creación debe preparar el original o preguntar por el dato/segmento ambiguo concreto; nunca por una modificación de una bozza inexistente. Tipar la razón de ask para comprobarla contra ese modo, sin añadir servicios ni cambiar el modelo.
3. Distinguir fuente del anuncio de respuestas de control/aclaración. No incorporar automáticamente una negativa o una pregunta al texto que se exige reproducir. Conservar la posibilidad de completar el anuncio en varios mensajes y aportar metadatos.
4. Detectar aclaraciones repetidas sin progreso, conservar el original y preguntar una sola vez por el dato concreto en lugar de entrar en un bucle genérico.
5. Añadir a las trazas modo, existencia de borrador, motivo técnico de aclaración y clase/índice de línea que no pasa validación, sin contenido personal. Distinguir ask aceptado de creación fallida recuperada; clarification no significa que se haya generado una bozza.
6. Probar entrada con y sin localidad en la instrucción, organización con otro topónimo, nombre terminado en punto, primera sesión exitosa seguida de otra, cancelación/reinicio, rechazo de pregunta incorrecta y anuncio en varios mensajes. Comparar una bozza literal correcta y una pregunta espuria, sin dar por válida cualquier action ask. Después suite/build, PR, imagen nueva y ensayo con ambos modos de prueba activos.

Por ahora no se propone cambiar Grok, borrar autenticación ni reiniciar WhatsApp: esos cambios no corrigen la inconsistencia del validador ni la falta de control sobre las preguntas.
