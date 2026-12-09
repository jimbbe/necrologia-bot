# Diagnóstico de la prueba de texto — 8 de diciembre de 2026

## Resultado y evidencia

La prueba de aceptación falló. El parche de fidelidad evita algunas reescrituras, pero admite duplicaciones y bloquea instrucciones válidas. La operadora no debería tener que aprender los campos internos del bot para quitar una localidad duplicada.

Se revisaron las capturas, el código y las pruebas existentes. `src` del HEAD local `a8a0b69` coincide con la candidata de aplicación `cffd973002db93f75cb96029073f310398faab92`. Esta revisión no cambia aplicación, modelo, configuración ni despliegue.

SSH del agente sigue fallando en connect con Permission denied, antes de autenticar; no hay `data/logs` local. El usuario ejecutó la inspección de solo lectura y aportó el extracto filtrado de Docker. Confirma imagen `jimbe01/necrologia-bot@sha256:51d6a49073eaab8096193593b0403b60be28072828c15ccf7689083766bc7e8a`, running=true, y estas llamadas:

| UTC del registro, 2026-12-08 | Modelo devuelto | Latencia | Intento de validación | Tokens totales |
| --- | --- | --- | --- | --- |
| 16:52:47.940411480Z | grok-4.3 | 8235 ms | 1 | 2405 |
| 16:53:34.573449651Z | grok-4.3 | 7566 ms | 1 | 2471 |
| 16:55:02.661341387Z | grok-4.3 | 4822 ms | 1 | 2908 |

En Argentina corresponden a 13:52:47, 13:53:34 y 13:55:02. El patrón es compatible con generación inicial, primera modificación y última modificación. La segunda instrucción queda descartada localmente en la reproducción. El extracto no tiene identificadores de turno ni operaciones, por lo que no prueba por sí solo esa correlación individual ni la causa del primer rechazo. Se revisó este extracto aportado, no los logs completos de la VPS.

Últimos flags acreditados por el despliegue y la inspección anteriores: PREVIEW_ONLY=true y DRY_RUN=true. Esta inspección nueva no vuelve a consultar los flags. Se conservan ambos modos de prueba.

## Qué ocurrió en la conversación

El original ficticio tiene una sola línea `Nulvi`, al final. La primera vista previa la muestra debajo de «Ciao Prova, che la terra ti sia lieve.» y otra vez como localidad separada.

| Instrucción | Resultado observado | Diagnóstico comprobable |
| --- | --- | --- |
| `Togli nulvi sotto lieve` | Modificación rechazada con mensaje genérico | Hubo un error; no se registró qué operación propuso la IA ni qué validación falló. |
| `Dopo la parola lieve. C'è scritto Nulvi, eliminalo` | Vista previa idéntica | El filtro local devuelve false y el handler muestra el borrador sin consultar a la IA. Reproducido. |
| `Togli il doppio Nulvi` | Vista previa idéntica | Pasa el filtro, pero el código admite tanto action show sin comprobar el objetivo como ediciones sin efecto. Sin telemetría no se puede elegir entre esas posibilidades. |

El cierre con `#rifiuta` no demuestra publicación ni aceptación. La conexión de WhatsApp no valida la corrección del contenido.

## Causas en el código

### 1. Se permite reutilizar una aparición original en dos campos

`src/draft.ts:68`, `validateSourceFidelity`, comprueba que cada campo aparezca literalmente en un mensaje y que las líneas originales sigan presentes y en orden. No comprueba que una misma aparición se asigne una sola vez.

Así, `testo_chiusura` puede terminar en `Nulvi` y `localita` también contener `Nulvi`: ambos valores son literales y pasan la validación aunque solo exista una aparición original. La protección especial para el nombre no cubre la localidad.

`src/ai/prompt.ts` indica que lo posterior al nombre es cierre, mientras exige localidad por separado. No excluye del cierre la línea asignada a localidad, favoreciendo el solapamiento. No se recuperó el JSON real de la IA; un fixture con localidad dentro del cierre reproduce el aspecto exacto de la captura.

`src/preview.ts` imprime cierre y localidad por separado. `src/browser/fields.ts` también los envía a campos separados del sitio. Hay que corregir el borrador canónico: ocultar el duplicado solo en la vista previa dejaría datos incorrectos para el formulario.

### 2. Una lista de verbos al inicio decide si una frase puede ser edición

`src/draft.ts:111`, `isEditRequest`, usa una expresión anclada al principio. Reconoce «Togli…», pero no «Dopo la parola lieve… eliminalo».

`src/handler.ts:214` muestra inmediatamente el borrador si devuelve false. Esa segunda instrucción nunca llega al modelo en esta versión. La misma condición existe dentro de `applyEdits`; corregir solo el handler no bastaría.

### 3. El contrato dificulta eliminar un fragmento y admite cambios sin efecto

`DraftEdit` / `applyEdits` admite remove_surname, replace, set y move, sin una operación general de eliminación delimitada por aparición o contexto.

Posibles rechazos reproducidos, sin atribuirlos a la respuesta real de la IA:

- Un `set` con el cierre completo ya corregido falla porque ese resultado no está escrito entero en la última instrucción: `request.includes(value)`.
- Un `replace` de `nulvi` falla contra `Nulvi`, por coincidencia sensible a mayúsculas.
- Vaciar `localita` falla porque es obligatoria. Hay que quitar la aparición sobrante del cuerpo, conservando la localidad correcta.
- El reconocimiento de eliminación por palabras completas tampoco cubre por sí solo `eliminalo`.

Control: reemplazar la aparición exacta `Nulvi` por cadena vacía dentro de `testo_chiusura` sí funciona con «Togli nulvi sotto lieve» y conserva `localita`. El motor puede corregirlo, pero exige una representación demasiado específica.

Por otro lado, una sustitución de `Nulvi` por `Nulvi` es aceptada sin comprobar que el borrador cambie. `src/handler.ts:243` acepta action show sin verificar si una petición de cambio sigue incumplida. La vista previa idéntica no distingue «ya estaba hecho», «no lo entendí» y «no se pudo aplicar».

### 4. El error concreto queda oculto

`src/handler.ts:256` descarta el error en catch y siempre envía el mismo mensaje. Confunde transporte, JSON inválido, propuesta incompatible, texto ausente/ambiguo y campo obligatorio.

`src/ai/chat.ts` registra ai:usage antes de validar el resultado: modelo, latencia, intento y consumo. No registra acción, operación, campo, efecto ni motivo de rechazo. Consumo exitoso no significa edición correcta. Los tres registros aportados no permiten reconstruir las propuestas reales.

## Validación local y hueco de cobertura

```text
node --experimental-vm-modules scripts/reproduce-location-friction.mjs
npm test
```

El diagnóstico reproduce duplicación, filtro defectuoso, tres posibles rechazos, eliminación correcta y sustitución sin efecto aceptada. También reproduce el handler con respuestas de IA HIPOTÉTICAS, expresamente marcadas; no son respuestas recuperadas de producción. No abre red, WhatsApp ni navegador de publicación.

Las 64 pruebas existentes vuelven a pasar. Faltaba cubrir la secuencia de las capturas, el uso exclusivo de apariciones originales, instrucciones con imperativo al final y operaciones sin efecto. El fallo está en la implementación anterior y su cobertura; no en cómo la operadora pidió el cambio.

## Plan pequeño de corrección

1. **Trazas sin contenido personal.** Añadir identificador aleatorio de turno, ruta/acción, tipo de operación, campo técnico, cantidad de coincidencias, revisión anterior/nueva y motivo tipado: applied, unchanged, ambiguous, target_missing, required_field, invalid_response o api_error. No registrar JID, mensajes, valores de campos, JSON de IA, auth ni excepciones crudas. Dar una aclaración concreta cuando corresponda, evitando repetir el mensaje genérico.
2. **Separar localidad y cierre desde el primer borrador.** Aclarar el prompt y comprobar en `draft.ts` que dos campos visibles no consuman la misma aparición original. Usar funciones puras sobre mensajes/campos existentes; no añadir base de datos ni rediseñar la aplicación. Conservar las comprobaciones de omisión y orden. No deduplicar palabras globalmente: una localidad dentro de una frase o repetida expresamente en el original debe permanecer. Ante separación ambigua, preguntar.
3. **Interpretar intención sin depender de la primera palabra.** Revisar juntos enrutamiento y autorización. Mantener comandos y consultas claras sin escritura; para intención no resuelta usar el contrato ask/show/edit del modelo actual. La frase «Dopo… eliminalo» debe poder ser una edición. Ampliar solo la regex no resuelve el problema de fondo; una queja o pregunta tampoco debe autorizar cambios por sí sola.
4. **Eliminación puntual y comprobable.** Añadir operación de eliminación con campo, fragmento y contexto/aparición si hace falta. El programa calcula el resultado retirando ese tramo, sin pedir el párrafo restante ni permitir reescritura libre. Resolver referencias sin exigir la misma capitalización de la instrucción, preservando el texto no afectado. Si hay varios objetivos posibles, preguntar cuál. En este caso: retirar la localidad sobrante del cuerpo y conservar `localita`.
5. **Verificar el efecto.** Rechazar operaciones sin efecto y distinguir solicitud ya satisfecha de solicitud no comprendida. Para esta corrección: dos apariciones pasan a una, localidad obligatoria intacta y texto restante sin cambios. Revisar action show para evitar otra vista idéntica sin explicación ante una modificación pendiente. Conservar serialización, revisión del borrador, invalidación de vistas previas y confirmación explícita.
6. **Regresión completa y otra aceptación controlada.** Cubrir original y tres instrucciones, tanto por separado como en secuencia; mayúsculas, eliminalo, localidad repetida intencionalmente, localidad dentro de una frase, ambigüedad, no-op, consultas y confirmación de la última revisión. Comprobar el mismo dato canónico en vista previa y formulario. Suite y build; PR, imagen por commit y despliegue con respaldo/rollback y ambos flags activos. Después repetir WhatsApp solo con texto ficticio.

Archivos principales: `src/draft.ts`, `src/handler.ts`, `src/ai/prompt.ts`, `src/ai/chat.ts` y pruebas de draft/handler. Verificar `preview.ts` y el mapeo del formulario, sin usarlos para disimular datos duplicados.

Se conserva exactamente la configuración actual de modelo, que devuelve `grok-4.3`. No cambiar Baileys, dependencias, almacenamiento ni proveedor. Un modelo más caro no arreglaría el descarte local de instrucciones ni estas reglas del validador.

## Estado y recuperación

No hubo cambios de aplicación ni despliegue en esta revisión. La candidata de texto no tiene aceptación funcional para activar publicaciones reales. Cualquier corrección debe seguir mediante PR, sin push a main ni merge sin aprobación.

Recuperación previamente documentada: `bash /docker/necrologia-bot/repair-backups/20261207T184526Z-text/rollback.sh`. Recupera la candidata anterior de conexión, conserva datos actuales y ambos flags de prueba; no borra ni restaura auth. No se ejecutó durante este diagnóstico.
