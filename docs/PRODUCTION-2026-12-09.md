# Activación productiva de 3.0.7

## Decisión y estado

El usuario indicó dejar pendientes las mejoras de mensajes consecutivos y diagnóstico adicional de respuestas IA para comenzar pruebas productivas con la versión que está funcionando. No se modifica código de aplicación, modelo, dependencia ni imagen. La agrupación de mensajes, clasificación más detallada de `invalid_response` y registro de valores finales de opciones visuales quedan pendientes.

Los registros compartidos confirman 3.0.7 activa, revisión `a4b44f735233046f238fd8995742c6f31c639b30`, imagen `jimbe01/necrologia-bot@sha256:d2a458c5678f752e166a76e2f109340e2c19d565dcc16cb8d06d4450a2e3fac7`, sin reinicios ni cierres de WhatsApp durante el período observado. Hubo siete ediciones aplicadas y ocho vistas previas textuales. La sesión terminó por cancelación del usuario, sin confirmación final. El formulario real y su publicación todavía deben comprobarse en el ensayo productivo.

Activación preparada, todavía no ejecutada desde esta sesión: SSH sigue bloqueado antes de autenticar. La evidencia de ejecución del usuario debe confirmar el estado final antes de declarar producción activa.

## Activación y recuperación

Ejecutar `scripts/activate-production.sh` en la VPS después de `bash -n`, sin enviar mensajes al bot durante la operación. El script exige exactamente la imagen 3.0.7 actual y ambos flags iniciales en true. Conserva archivos Compose, variables restantes, modelo, red, volumen de datos y autenticación. Genera un override separado con la misma imagen y `PREVIEW_ONLY=false`, `DRY_RUN=false`.

Antes de detener el bot comprueba configuración y hash de Compose contra el contenedor, imagen/revisión, volumen exclusivo, redes, espacio y presencia de credenciales del sitio/IA/panel sin mostrarlas. Exige destino HTTPS de amcannunci.it. Inicia sesión internamente en el panel y exige WhatsApp abierto y cero conversaciones activas; lo repite inmediatamente antes de detener el bot. No cancela conversaciones automáticamente.

Abre Chromium en un proceso separado, inicia sesión en el sitio y comprueba la entrada al editor en el dashboard. No entra al editor, carga fotos, crea anuncios ni pulsa confirmación/guardado. Los comandos internos usan credenciales ya configuradas y muestran solo resultados técnicos; nunca se imprimen contraseñas o tokens.

Después crea y verifica un respaldo consistente de datos con únicamente el bot detenido, recrea el bot con ambos flags false y observa cinco minutos sin reinicios, exigiendo WhatsApp abierto al final. Mantiene evidencia privada en `/docker/necrologia-bot/repair-backups/<fecha>-production`. No modifica Compose/Caddy originales ni ejecuta merge a main. No compartir los archivos privados del respaldo.

El script imprime `Recovery: bash .../rollback.sh` con la ruta exacta de esa ejecución. Devuelve a **la misma 3.0.7 con ambos flags true**, preservando datos/auth actuales. No restaura el archivo de datos sobre el volumen ni elimina autenticación. Un fallo después de detener el bot intenta esa recuperación automáticamente; un fallo previo bloquea la activación. El respaldo anterior no reemplaza esta nueva recuperación. No reutilizar `deploy-edit-preview.sh` para activar producción: corresponde al despliegue de imagen anterior.

## Verificación

- 96 pruebas y build de 3.0.7 aprobados localmente con Node 24.14.1. La imagen ya pasó CI push/PR con Node 20.20.2 (runs 48320895985 y 48320907680).
- `python scripts/check-text-deploy.py scripts/activate-production.sh --production`: bloques Python y fixtures de configuración, aislamiento, estabilidad y flags. Rechaza modos incorrectos de producción y recuperación.
- `node --experimental-vm-modules scripts/check-production.mjs`: preflights con red/browser simulados. Rechaza sesiones activas, conexión cerrada, login inválido y falta de entrada al editor, sin exponer valores privados. Solo permite login/dashboard/cierre de browser.
- El verificador anterior continúa pasando para `scripts/deploy-edit-preview.sh`. La sintaxis Bash se comprueba en la VPS antes de ejecutar por el bloqueo del Bash local.

Las pruebas automatizadas no certifican el comportamiento actual del sitio real. El login real se verifica durante el preflight; formulario, foto y guardado se verifican con el primer anuncio autorizado.

## Primera prueba productiva

1. Esperar la salida final del script: false/false, cero reinicios y WhatsApp abierto.
2. Iniciar sesión nueva con `#necro`, usando datos de un anuncio real autorizado. Los textos ficticios anteriores no son anuncios para publicar.
3. Revisar texto y captura real del sitio: nombre, párrafos, localidad, foto/color/columnas y cambios pedidos.
4. `#conferma` publica de verdad únicamente la última vista previa válida. `#cancella`/`#rifiuta` descartan antes del envío; `#elimina` vuelve a actuar sobre el sitio y puede eliminar el último anuncio registrado por el bot.
5. Comprobar el anuncio en la página tras la respuesta de éxito. Si informa resultado incierto, verificar el sitio antes de volver a crear el anuncio para evitar duplicados.

La activación habilita el comportamiento productivo existente. No realiza por sí misma ninguna publicación ni envía mensajes de prueba a terceros.
