# Corrección de edición y trazas — 8 de diciembre de 2026

## Alcance

Versión 3.0.3 sobre la rama del PR #2. Continúa el diagnóstico registrado en e32af2e y la candidata desplegada cffd973. No cambia el modelo configurado (alias grok-4-1-fast, respuesta grok-4.3), dependencias, almacenamiento ni conexión de WhatsApp.

- La fidelidad inicial asigna apariciones originales a campos visibles sin solaparlas. Una única localidad final copiada también al cierre se separa de forma determinista solo si el resultado completo conserva el original. Las repeticiones intencionales y menciones dentro de frases se mantienen.
- Una instrucción contextual como «Dopo la parola lieve… eliminalo» llega al intérprete. Las consultas claras, quejas conocidas, negaciones simples y ok no escriben. Para otras frases se interpreta intención con el contrato existente ask/show/edit; la IA sigue siendo responsable de la comprensión semántica.
- Nueva operación delete: fragmento del borrador, campo y contexto opcional inmediato antes/después. Coincidencia sin exigir la capitalización de la instrucción, preservando el texto no afectado. Si hay varias coincidencias se pregunta cuál. No se permite vaciar datos obligatorios.
- La propuesta se valida antes de aceptarla en el historial. Una propuesta inválida puede corregirse una sola vez, dentro del límite de dos respuestas ya existente; cada solicitud HTTP mantiene el límite previo del SDK. Esto puede usar la segunda llamada en turnos que antes se rechazaban inmediatamente; se registra el consumo, no se promete costo idéntico.
- No-op rechazado; para eliminar una localidad duplicada se comprueba que quede una sola y que solo desaparezca la copia del cuerpo. Una solicitud ya satisfecha se explica. Un show ante una modificación pendiente pide aclaración/corrección en vez de mostrar silenciosamente lo mismo.
- Conserva revisiones, serialización, invalidación de vistas previas, confirmación explícita y los bloqueos PREVIEW_ONLY/DRY_RUN.

## Observabilidad

JSON por stdout, event=flow, schema=1. Docker conserva los registros según su configuración vigente. No se agregan base de datos, servicio de métricas ni endpoints. La nueva instrumentación sustituye ai:usage por ai.response: el filtro antiguo de consumo debe reemplazarse por el lector indicado abajo.

Cada turno autorizado que llega al handler tiene traceId aleatorio. sessionId correlaciona los turnos de una sesión; runId cambia al reiniciar el proceso. Ninguno contiene teléfono/JID. La revisión identifica el borrador; no se registran hashes reversibles de su contenido. Eventos administrativos/de conexión pueden ser eventos de ciclo de vida sin pareja turn.received/turn.end.

| Etapa | Evidencia técnica |
| --- | --- |
| turn.received / started / route / end | longitud de entrada, presencia de foto, modos efectivos, espera de cola, ruta, acción, revisión, estado y resultado final |
| ai.request / http / response | intento lógico, cada intento HTTP real del SDK, estado HTTP, tiempos, modelo devuelto y tokens de entrada/salida/cache/razonamiento si el proveedor los informa |
| ai.validation / error | aceptación/rechazo por intento, motivo tipado, tiempo y error de transporte/API sin excepción cruda |
| draft.repaired / validated | campo técnico corregido, caracteres retirados y revisión aceptada |
| edit.operation / result | fase proposal o apply, índice/tipo/campo, coincidencias, caracteres retirados, cantidad de campos cambiados y revisión resultante |
| preview.* / delivery | envío de texto, preparación del formulario, imagen, vista lista o bloqueada, duración y entrega |
| confirmation / publication / cancellation / session.end | confirmación obsoleta, bloqueo por modo prueba, resultado incierto/fallido/aplicado y cierre/cancelación |

La instrumentación tiene listas de campos y etiquetas permitidas en runtime. No registra mensajes, valores de campos, respuestas JSON de IA, buffers, claves, headers, JID ni excepciones crudas. Las pruebas comprueban esas exclusiones. Esto no convierte todos los logs históricos o de dependencias en un extracto compartible: usar el filtro, no enviar docker logs completos.

El resumen separa errores recuperables de validación de errores terminales por su etapa. aiLogicalRequests cuenta llamadas de la aplicación; aiHttpAttempts cuenta intentos de transporte, incluidos reintentos del SDK. Los tokens se suman solo en ai.response para no duplicarlos entre etapas. La ausencia de usage no equivale a consumo cero facturado. No se calculan dólares sin una tarifa verificada. P50/P95 son percentiles de la ventana seleccionada, no un servicio de monitoreo permanente.

## Lectura desde PowerShell

Ejecutar en el repositorio local después de desplegar la nueva imagen:

```powershell
ssh -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10 -i C:/Users/Win11/.ssh/id_ed25519 -p 22 root@177.7.32.90 "docker logs --timestamps --since 30m necrologia-bot 2>&1" | node scripts/summarize-flow.mjs
```

Para ver una secuencia individual, repetir el comando agregando `--trace UUID` después de summarize-flow.mjs, con un traceId del extracto. El lector descarta otras líneas y vuelve a filtrar campos. Para obtener los IDs de todos los turnos de la ventana sin mensajes:

```powershell
ssh -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10 -i C:/Users/Win11/.ssh/id_ed25519 -p 22 root@177.7.32.90 "docker logs --timestamps --since 30m necrologia-bot 2>&1" | ForEach-Object {
    $line = $_.ToString() -replace '^\d{4}-\d\d-\d\dT\S+\s+', ''
    try {
        $event = $line | ConvertFrom-Json
        if ($event.event -eq 'flow' -and $event.stage -eq 'turn.received' -and $event.traceId -match '^[0-9a-f-]{36}$') {
            [PSCustomObject]@{utc=$event.at;traceId=$event.traceId} | ConvertTo-Json -Compress
        }
    } catch {}
}
```

El lector limita la carga a 100000 eventos y declara truncated si se supera. incompleteTraceIds y completedWithoutReceipt también pueden deberse al recorte de la ventana o rotación de logs; no prueban por sí solos un bloqueo. La instrumentación nueva no reconstruye decisiones de la versión anterior.

## Validación y aceptación

88 pruebas locales aprobadas, incluidos casos originales de WhatsApp y formulario, tres instrucciones de las capturas, localidad intencionalmente repetida, mayúsculas, contexto ambiguo, negación, no-op, postcondición, integración handler+adaptador, reintentos HTTP reales del SDK con fetch simulado, privacidad y correlación concurrente. Build TypeScript aprobado. La infraestructura de pruebas ahora carga una sola instancia de cada módulo, incluso cuando el enlazador solicita la misma dependencia en paralelo; esto permite comprobar correctamente AsyncLocalStorage y errores tipados.

Las pruebas no consumen la API real, no abren WhatsApp ni publican. El script reproduce-location-friction.mjs ejecuta ahora regresiones del arreglo; las antiguas aserciones que esperaban defectos quedan en e32af2e. La aceptación con el modelo real todavía es necesaria.

Tras verificar imagen y ambos flags en la VPS:

1. `#necro`; enviar el texto ficticio Prova Collaudo de las capturas. Debe salir una única localidad y mantenerse el párrafo de recuerdo completo.
2. `Togli il doppio Nulvi`: si ya aparece una sola vez, debe explicarlo sin cambiar el texto.
3. `Sostituisci gruppo con comitato`: solo debe cambiar esa palabra.
4. `Dopo il nome c'è la frase Ciao Prova, che la terra ti sia lieve. Eliminala`: debe quitar solo el saludo, conservar el recuerdo y la localidad.
5. Preguntar dónde está el párrafo de recuerdo: no debe modificarlo.
6. Esperar la última vista y enviar `#conferma`: solo PREVIEW, ninguna publicación. Compartir resultado y extracto filtrado si hay discrepancias. Audio y fotos fuera de esta aceptación.

## Despliegue y recuperación pendientes

Publicar únicamente la rama del PR #2, comprobar CI e imagen por commit y registrar digest antes de preparar el reemplazo. No reutilizar deploy-text-preview.sh para esta versión: sigue fijado a la candidata anterior. Mantener Compose real y Caddy; detener solo app para respaldo consistente; nunca dos clientes con la misma auth; mantener PREVIEW_ONLY=true y DRY_RUN=true. El nuevo respaldo y rollback deben recuperar cffd973 con datos actuales, sin borrar/restaurar auth.

En esta revisión SSH del agente continúa bloqueado y gh api devolvió rate limit 403. Lectura por git ls-remote y conector disponible: main remoto sigue fb12b633 y la rama UX estaba en ede6be6, PR #2 abierto en borrador sin merge al inspeccionarlo. No se confunde lectura con autorización de escritura. Los resultados de publicación, CI e imagen deben añadirse al completar esas operaciones.

## Preparación operativa y bloqueo de publicación

Implementación de aplicación: `6e85c270f330959e7a8c0b27c33d87f299c29702`. Build aprobado y suite completa de 88 pruebas aprobada; git diff --check sin errores. Ninguna dependencia cambió: el lockfile solo actualiza las dos versiones del proyecto a 3.0.3.

El intento de push falló porque el sandbox impide iniciar el shell MSYS usado por el helper de credenciales de GitHub CLI (NtCreateDirectoryObject 0xC0000022); no se pudo leer usuario sin interacción. El conector también rechazó actualizar el PR con 403 Resource not accessible by integration. No se extrajeron tokens, no se cambiaron credenciales ni se solicitó acceso amplio. Se dejó al usuario un bloque concreto para hacer push de la rama y actualizar el PR desde su PowerShell. El PR remoto no contiene todavía esta implementación al redactar este registro.

`scripts/deploy-edit-preview.sh` prepara el reemplazo de cffd973, conservando los controles y respaldo del script anterior. Está fijado sin parámetros al digest OCI y SHA de aplicación verificados juntos en CI; comprueba la label de la imagen antes de detener. Los cambios operativos posteriores no alteran el árbol src de la imagen candidata.

El script no resuelve tags mutables ni hace publicaciones. Guarda la configuración real, verifica modos, montajes, redes, hash Compose y exclusividad de datos; detiene solo app, verifica el tar y SHA256 y crea recuperación de cffd973 con datos actuales y ambos flags. Respaldo nuevo bajo `repair-backups/FECHA-edit`, imagen anterior con tag `rollback-edit-FECHA`. El directorio concreto y los IDs solo existirán tras ejecutarlo. No borrar/restaurar auth ni reemplazar Compose/Caddy.

Comprobación local del script: cinco bloques Python parseados y preflight con fixture válido más ocho casos inseguros rechazados (`python scripts/check-text-deploy.py scripts/deploy-edit-preview.sh`). No se invocó Docker ni SSH en esa comprobación. La sintaxis Bash no se pudo validar localmente por el bloqueo MSYS; el procedimiento remoto debe ejecutar bash -n antes de bash. El script preparado no se ejecutó.

## Publicación y CI comprobadas

El usuario publicó 6e85c27 y actualizó el PR #2. El conector y git ls-remote confirmaron ese head; PR abierto en borrador y sin merge, base 252ad98, main remoto fb12b633. Los bloqueos de escritura del agente descritos arriba continúan; la publicación la realizó el usuario con su PowerShell.

- Push: https://github.com/jimbbe/necrologia-bot/actions/runs/48120459952 . Verify 147669302608 y publish 147669618727 aprobados.
- PR: https://github.com/jimbbe/necrologia-bot/actions/runs/48120468272 . Verify 147669335293 aprobado; publish omitido, como corresponde a pull_request.
- Logs de verify: Node 20.20.2, npm ci completo, 88 pruebas / 88 aprobadas / 0 fallos y build aprobado. Persisten las 24 vulnerabilidades conocidas (1 low, 4 moderate, 16 high, 3 critical); no se ejecutó audit fix ni se actualizaron dependencias.
- Tag publicado: `jimbe01/necrologia-bot:3.0.3-6e85c270f330959e7a8c0b27c33d87f299c29702`.
- Digest del índice OCI: `sha256:02ff5b123a847913d53e6e8a6fb2492bd25a0c973cf0347c9a1c354f66e330bd`. Coincide en exporting manifest list, containerimage.digest y el paso Record candidate digest del job. No se confundió con el digest del manifiesto de plataforma ni del config.
- Pendientes: publicar la preparación operativa en el mismo PR, ejecutar el despliegue fijado y registrar respaldo, flags, health, recuperación y aceptación por WhatsApp. No se activaron publicaciones reales ni se cambió el modelo.

En los eventos edit.result, phase=proposal corresponde a una simulación de validación: no significa que haya cambiado la sesión. La fase apply y el paso de revision a nextRevision acreditan el cambio; preview.ready acredita que la vista fue entregada y quedó confirmable. Los logs sin contenido no sustituyen la comparación visual del usuario con su texto original.

## Despliegue ejecutado — 8 de diciembre de 2026

La salida de PowerShell aportada por el usuario confirma que publicó bdaca8a en la rama del PR #2, actualizó el PR y ejecutó deploy-edit-preview.sh. El agente no tuvo acceso SSH directo; la evidencia de runtime es esa salida del procedimiento, no una inspección independiente posterior.

- Respaldo y evidencias privados: `/docker/necrologia-bot/repair-backups/20261208T174931Z-edit` (inicio 14:49:31 de Argentina). No compartir los archivos privados.
- Aprobaron las comprobaciones de imagen anterior, configuración Compose efectiva, modos de prueba, montajes, redes y acceso exclusivo a datos. El procedimiento ejecutó bash -n antes de bash y pudo continuar.
- Descarga por digest confirmada: `sha256:02ff5b123a847913d53e6e8a6fb2492bd25a0c973cf0347c9a1c354f66e330bd`; revisión de aplicación `6e85c270f330959e7a8c0b27c33d87f299c29702`.
- Se detuvo únicamente app para el respaldo consistente. data.tar.gz aprobó el índice y la comprobación SHA256 devolvió OK antes de arrancar.
- Runtime verificado por el script: PREVIEW_ONLY=true y DRY_RUN=true. Health con uptime 19 segundos: status=ok y waStatus=open. Versión WA `2.3000.1057620564`; no se observaron códigos de desconexión en esa ventana. Esto acredita el arranque/conexión, no la aceptación de las ediciones.
- Compose original y autenticación conservados; no se cambió el modelo. No se activaron publicaciones reales.
- Recuperación: `bash /docker/necrologia-bot/repair-backups/20261208T174931Z-edit/rollback.sh`. Recupera cffd973 conservando datos actuales y ambos modos de prueba, sin restaurar/borrar auth. Tag anterior preparado por el script: `jimbe01/necrologia-bot:rollback-edit-20261208T174931Z`. Los IDs y las configuraciones completos permanecen en los archivos privados; no fueron incluidos en la salida compartida.
- Pendiente: aceptación del usuario por texto con el modelo real y extracto filtrado de las nuevas trazas. No se declara solucionada la fricción solo por HTTP 200 o waStatus=open.
- El conector confirma el PR #2 abierto en borrador, sin merge, head bdaca8a. CI de ese head operativo aprobada: https://github.com/jimbbe/necrologia-bot/actions/runs/48122877664 . La imagen ejecutada sigue siendo 6e85c27; bdaca8a no cambia src ni dependencias.

## Primer ensayo favorable y nuevo fallo de creación

El usuario informa que la primera prueba funcionó. El extracto real confirma sustitución y eliminación aplicadas hasta revisión 3, vistas entregadas y confirmación bloqueada por test_mode. Después, dos sesiones nuevas con otra estructura de encabezado terminan sin bozza: tres turnos seguidos producen source_missing en el primer intento y ask aceptado en el segundo, siempre con revisión 0 y HTTP 200. La respuesta conversacional de rechazo también se añade a las fuentes del anuncio.

La aceptación general sigue pendiente. Análisis de las trazas, reproducción ficticia y plan en [DIAGNOSIS-CREATION-2026-12-08.md](DIAGNOSIS-CREATION-2026-12-08.md). El diagnóstico no modifica src, imagen ni modos de prueba. summarize-flow.mjs admite ahora --events para extraer cronologías filtradas sin mensajes; solo cambió la herramienta local de lectura.

## 3.0.4: interpretación conversacional con prompt y cambios puntuales

El usuario reiteró el alcance: reparar la aplicación existente y mejorar modificaciones, conservando conversación fluida, asesoramiento, recolección de datos y publicación correcta, sin refactor completo. Pidió sustituir las restricciones rígidas por una solución apoyada en el system prompt y el contexto.

Se retiraron las listas de verbos para decidir si consultar a la IA, el requisito de encontrar cada línea de conversación dentro del anuncio y la exigencia de que el texto nuevo estuviera dictado literalmente en la última petición. También se retiraron atajos de interpretación de apellidos/duplicados y la deduplicación automática inicial. La aplicación ya no interpreta cada respuesta de conversación como contenido que obligatoriamente deba aparecer publicado. originalMessages conserva los turnos recibidos para recuperación, con nombre interno heredado; se envían al modelo como receivedMessages, explícitamente conversación y no contenido literal.

El prompt recupera diálogo natural en italiano, preguntas solo por datos faltantes, propuestas sin aplicar hasta su aceptación, reformulaciones solicitadas y conservación de todo lo no solicitado. Distingue instrucción de encabezado, nombre visible con puntuación y localidad final frente a un topónimo dentro de una organización. El contexto y la corrección de formato indican mode=create/edit a partir del borrador real. Las trazas ai.request/ai.validation agregan mode y hasDraft; el lector conserva esos campos filtrados.

Se mantienen validación de estructura/fechas/campos obligatorios, operaciones sobre campos determinados, coincidencia del before contra el borrador actual, rechazo de objetivos ausentes/ambiguos y no-op, revisiones, serialización, cancelación, verificación del formulario y confirmación de la última vista entregada. No se cambiaron WhatsApp ni browser/form/helpers/media en esta iteración, ni modelo/dependencias. La versión del proyecto pasa a 3.0.4; el lockfile solo modifica esas dos versiones de metadata.

Límite deliberado: el prompt orienta la fidelidad y la comprensión, pero no las garantiza. El programa garantiza que una operación no cambie campos ajenos a ella; no puede probar que el modelo haya entendido la intención. Un set de un campo puede reformularlo entero si lo pide el usuario. La bozza inicial y los duplicados deben compararse visualmente en el ensayo real. Nunca afirmar que un prompt por sí solo elimina alucinaciones o pérdidas de texto.

La conversación natural ahora consulta a la IA también en turnos que antes tenían respuestas locales por regex. No se cambió tarifa/modelo ni límite de reintentos, pero pueden aumentar llamadas frente al parche rígido; las trazas permiten medirlo. No se consumió API real durante las pruebas locales.

Validación local: 79 pruebas aprobadas y build. Se sustituyeron pruebas que exigían las restricciones retiradas por regresiones de datos naturales, encabezado con localidad, conversación progresiva con negativa, consejo y aceptación de propuesta, reformulación, preguntas, dos sesiones, preservación de otros campos y confirmación concurrente. Se mantienen las 21 de conexión y verificaciones de formulario/privacidad. La cantidad menor respecto de 88 refleja el cambio de requisitos, no una validación más extensa de la IA: todas las respuestas del modelo son preparadas/simuladas. Falta aceptación real con el modelo configurado.

El script reproduce-new-draft-friction.mjs ejecuta ahora las regresiones conversacionales actuales; las aserciones del defecto histórico están conservadas en 30ad45c. Próximo despliegue solo después de CI e imagen verificadas, con ambos flags, respaldo y rollback a 6e85c27. El script operativo histórico todavía apunta a 3.0.3 hasta fijar la nueva candidata; no ejecutarlo para instalar 3.0.4.

## Candidata conversacional publicada y comprobada

El usuario publicó `ec2808a728659ccbc9d3fc43034a670d93b00917` y actualizó el PR #2. El conector confirmó ese head, nuevo título conversacional y PR abierto en borrador sin merge. Git push del agente sigue bloqueado al iniciar el helper MSYS; SSH directo sigue rechazado antes de autenticar. No se cambiaron claves ni permisos.

- Push CI: https://github.com/jimbbe/necrologia-bot/actions/runs/48131747341 . Verify 147709456485 y publish 147709818354 aprobados.
- PR CI: https://github.com/jimbbe/necrologia-bot/actions/runs/48131757378 . Verify 147709493315 aprobado; publish omitido.
- Logs de verify: npm ci completo, Node 20.20.2, 79 pruebas / 79 aprobadas / 0 fallos y build aprobado. Persisten las 24 vulnerabilidades informadas anteriormente; no se actualizaron dependencias.
- Imagen: `jimbe01/necrologia-bot:3.0.4-ec2808a728659ccbc9d3fc43034a670d93b00917`.
- Digest OCI: `sha256:7d309c1db62d81d896c2c1953733e15abff0b663bd8a412aad9e41301d10b907`. Verificado en exporting manifest list, containerimage.digest y Record candidate digest del job.
- Se actualiza el script existente deploy-edit-preview.sh, sin crear otro mecanismo de despliegue: baseline 6e85c27/digest 02ff5b..., candidata ec2808a/digest 7d309c... . La versión anterior del script y la recuperación de cada despliegue quedan en Git y sus respaldos privados. Las protecciones de Compose, modos, exclusividad de datos, tar consistente y recuperación no cambian.
- Se comprobaron cinco bloques Python y el preflight con un caso válido y ocho casos inseguros rechazados. Bash local sigue bloqueado; el comando remoto debe ejecutar bash -n antes de ejecutar. No se desplegó aún esta candidata al redactar este registro.

Aceptación prevista: (1) texto completo ficticio con nombre y localidad en la instrucción, nombre con punto y topónimo dentro de la organización; (2) datos parciales aportados conversando, con preguntas específicas por lo que falta; (3) consejo de redacción, aceptación de la propuesta y modificación de un solo campo; (4) quitar apellido visible o mover un párrafo sin perder otros; (5) pregunta/negativa sin modificación; (6) confirmar en PREVIEW y abrir una segunda sesión independiente. No usar datos reales ni habilitar publicaciones durante el ensayo. Comparar contenido, no solo status=ok o ausencia de errores técnicos.

## Despliegue conversacional 3.0.4 ejecutado

La salida de PowerShell aportada por el usuario confirma push operativo a d2ba5f2, actualización del PR y ejecución del script fijado a ec2808a. El agente no tuvo acceso SSH directo.

- Respaldo privado: `/docker/necrologia-bot/repair-backups/20261208T183817Z-edit` (inicio 15:38:17 de Argentina). Comprobaciones previas de imagen/configuración/modos/montajes/redes/exclusividad aprobadas. Bash pudo pasar bash -n y ejecutarse en la VPS.
- Digest descargado y runtime de aplicación verificado: `sha256:7d309c1db62d81d896c2c1953733e15abff0b663bd8a412aad9e41301d10b907`, revisión `ec2808a728659ccbc9d3fc43034a670d93b00917`.
- Se detuvo solo app para respaldar datos; índice del tar verificado y data.tar.gz.sha256 devolvió OK antes de iniciar la candidata. No se borró/restauró auth y no se modificaron Compose original ni Caddy.
- Runtime: PREVIEW_ONLY=true y DRY_RUN=true. Health con uptime 19 segundos: status=ok y waStatus=open. WA `2.3000.1057620564`; ningún código de desconexión observado en esa ventana. No acredita aún comprensión del modelo ni publicación real.
- Recuperación de 3.0.3 conservando datos actuales y ambos flags: `bash /docker/necrologia-bot/repair-backups/20261208T183817Z-edit/rollback.sh`. Tag anterior preparado por el script: `jimbe01/necrologia-bot:rollback-edit-20261208T183817Z`. IDs y archivos completos quedan privados; no se solicitaron ni compartieron credenciales.
- El conector confirmó PR #2 abierto en borrador, sin merge, head operativo d2ba5f2. CI de ese head también aprobada: https://github.com/jimbbe/necrologia-bot/actions/runs/48132584291 . El código de aplicación sigue ec2808a.
- Pendiente: ensayo conversacional real de los escenarios anteriores, revisión de contenido y trazas de mode/hasDraft/acción/revisiones. No habilitar publicaciones reales por el solo resultado de health.
