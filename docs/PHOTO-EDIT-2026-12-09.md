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

96 pruebas y build aprobados con Node 24.14.1. Incluyen flujo handler/adaptador real con IA y WhatsApp simulados: recibir imagen sin pie, elegir color/columnas, reemplazar, cambiar a B/N, quitar foto, conservar texto/símbolo, reparar un valor inválido, mantener precondiciones y filtrar métricas. CI debe comprobar también Node 20 antes de desplegar.

Las pruebas simuladas verifican el procesamiento, no la comprensión del modelo real ni la selección del formulario web. El ensayo real sigue pendiente. El modelo permanece sin cambios. PREVIEW_ONLY y DRY_RUN no se modifican; en PREVIEW_ONLY la foto se representa por una indicación textual y no se abre la página.

## Publicación, despliegue y recuperación

Los cambios pertenecen a la rama `fix/text-draft-fidelity-20261207`, PR #2. Sin merge a main.

Antes de desplegar: push, CI exitoso de este commit y comprobación del digest de imagen `3.0.7-<commit>`. Después fijar el script operativo al digest verificado y usar como baseline la candidata 3.0.6 actual, revisión `7460f1b22459c0d5daaad9b18fbd64fc1b88b0f0`, imagen `jimbe01/necrologia-bot@sha256:829d2037d13c2301b8f80fa729f7185b681c418dab6ef2a638deade587ad5718`.

El script existente aún corresponde al despliegue anterior: no ejecutarlo para instalar 3.0.7 hasta actualizar su candidata. El nuevo despliegue debe respaldar datos de forma consistente, preservar auth/Compose/redes y exigir ambos flags de prueba. Recuperación: script generado en ese nuevo respaldo hacia la 3.0.6 anterior conservando los datos/auth actuales. El respaldo de la 3.0.6 existente está en `/docker/necrologia-bot/repair-backups/20261209T131910Z-edit`; su rollback vuelve a 3.0.5, por lo que no reemplaza al nuevo rollback hacia 3.0.6.

Aceptación: en WhatsApp preparar borrador ficticio, enviar foto, elegir a colores y una columna en conversación, comprobar `[FOTO 1 col. colori]`, reemplazar imagen, pasar a B/N y dos columnas, quitar foto, y confirmar que el texto permanece y no hay publicación real. Revisar `photo.received`, `hasPhoto`, revisiones, `draft.validation` y `ai.validation`. No atribuir una causa exacta al ensayo anterior a partir de estas nuevas métricas.
