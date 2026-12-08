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
