# Foto y opciones visuales: reparación 3.0.7

## Evidencia y alcance

Las trazas del ensayo del 9 de diciembre muestran recepción de imagen a las 13:23:54Z, propuestas de edición sobre simbolo/foto_tipo/foto_colonne a las 13:24:13Z y rechazo `invalid_draft`. Un segundo intercambio repite el rechazo y ambos reintentos terminan en `ask`. El proceso no se reinició. Los valores propuestos no estaban registrados: no se puede afirmar cuál de esos campos provocó el rechazo real.

El adaptador no informaba si ya había foto, regresión de la reparación de fidelidad de texto. Esa omisión dificulta el diálogo, aunque por sí sola no explica la propuesta rechazada de este ensayo. La prueba local reproduce rechazos por variantes de color, columnas como cadena y símbolo vacío expresado como `nessuno`.

## Cambio puntual

- Se transmite `hasPhoto` en el contexto actual de IA, para imagen sola, con pie y turnos posteriores. No se transmite el contenido ni el buffer a la IA.
- La recepción sin pie pregunta color y columnas naturalmente. Si ya existe una selección de foto, reemplazar la imagen conserva las opciones y genera otra vista previa, invalidando la confirmación anterior.
- El prompt incluye el contrato de foto, retirada de símbolo/foto, valores de campos ausentes y conservación del texto y del símbolo cuando no se pide cambiarlos.
- Solo se normalizan metadatos visuales: variantes acotadas de color/B/N, columnas `"1"`/`"2"` y ausencia de símbolo/foto. No se normaliza texto del anuncio. Se mantienen las precondiciones de versión y la aplicación atómica de ediciones.
- Un rechazo identifica campo y regla en `draft.validation` y `ai.validation`. El único reintento de IA recibe esos detalles para corregir el formato. Los registros y el resumidor solo admiten etiquetas conocidas, sin contenido, valores de la IA, imágenes ni credenciales. `photo.received` y `ai.request.hasPhoto` permiten seguir la recepción y el contexto.

## Verificación

96 pruebas y build aprobados con Node 24.14.1 y con Node 20.20.2 en ambos CI del commit a4b44f735233046f238fd8995742c6f31c639b30. Incluyen flujo handler/adaptador real con IA y WhatsApp simulados: recibir imagen sin pie, elegir color/columnas, reemplazar, cambiar a B/N, quitar foto, conservar texto/símbolo, reparar un valor inválido, mantener precondiciones y filtrar métricas. CI push: https://github.com/jimbbe/necrologia-bot/actions/runs/48320895985 ; CI PR: https://github.com/jimbbe/necrologia-bot/actions/runs/48320907680 . Ambos exitosos; publicación de imagen incluida en el push.

Los registros posteriores compartidos por el usuario confirman la 3.0.7 instalada y un ensayo real de conversación con siete ediciones aplicadas, ocho vistas previas textuales y una foto recibida, sin `invalid_draft`, desconexiones ni reinicios. Hubo un `invalid_response` reparado al inicio y demora por mensajes en cola. No contienen valores finales o texto para certificar equivalencia semántica; el formulario y la publicación reales aún deben comprobarse. El usuario dejó pendientes la agrupación de mensajes y métricas adicionales para iniciar pruebas productivas. Procedimiento separado: docs/PRODUCTION-2026-12-09.md. En PREVIEW_ONLY la foto se representa por una indicación textual y no se abre la página.

## Publicación, despliegue y recuperación

Los cambios pertenecen a la rama `fix/text-draft-fidelity-20261207`, PR #2. Sin merge a main.

Imagen `3.0.7-a4b44f735233046f238fd8995742c6f31c639b30` publicada y verificada en los registros de CI, con digest `sha256:d2a458c5678f752e166a76e2f109340e2c19d565dcc16cb8d06d4450a2e3fac7`. El script operativo queda fijado a ese digest y exige como baseline la candidata 3.0.6 actual, revisión `7460f1b22459c0d5daaad9b18fbd64fc1b88b0f0`, imagen `jimbe01/necrologia-bot@sha256:829d2037d13c2301b8f80fa729f7185b681c418dab6ef2a638deade587ad5718`. Antes de detener el bot verifica la etiqueta de revisión de la imagen descargada.

Despliegue preparado, todavía no ejecutado: SSH de esta sesión devuelve Permission denied antes de autenticar. Requiere ejecución del script desde PowerShell del usuario. Respalda datos de forma consistente, preserva auth/Compose/redes y exige ambos flags de prueba. Recuperación: script generado en ese nuevo respaldo hacia la 3.0.6 anterior conservando los datos/auth actuales. El respaldo de la 3.0.6 existente está en `/docker/necrologia-bot/repair-backups/20261209T131910Z-edit`; su rollback vuelve a 3.0.5, por lo que no reemplaza al nuevo rollback hacia 3.0.6. La sonda local `python scripts/check-text-deploy.py scripts/deploy-edit-preview.sh` valida los bloques Python con fixtures; `bash -n` se ejecuta en la VPS antes del despliegue porque el ejecutable Bash local está bloqueado por el entorno.

Aceptación: en WhatsApp preparar borrador ficticio, enviar foto, elegir a colores y una columna en conversación, comprobar `[FOTO 1 col. colori]`, reemplazar imagen, pasar a B/N y dos columnas, quitar foto, y confirmar que el texto permanece y no hay publicación real. Revisar `photo.received`, `hasPhoto`, revisiones, `draft.validation` y `ai.validation`. No atribuir una causa exacta al ensayo anterior a partir de estas nuevas métricas.
