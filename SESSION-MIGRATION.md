# Integración con Session Service

El modo `shared` delega la validación de sesiones al servicio central. La API conserva los perfiles, inmuebles y permisos de negocio de Community. El modo predeterminado `legacy` conserva el comportamiento anterior durante la migración.

## Preparar

1. Haz un respaldo de la base de Community y prueba la migración en una copia.
2. Ejecuta `npm run db:deploy` con una cuenta de migración. La columna `sessionPrincipalId` es única y admite valores nulos. El identificador es el ID numérico del usuario de Super Admin, expresado como texto.
3. Vincula cada perfil mediante una revisión explícita de identidad. Evita asociar cuentas automáticamente por correo. Los perfiles sin vínculo reciben acceso denegado en modo compartido.
4. Configura `SESSION_AUTH_MODE=shared`, `SESSION_INTROSPECTION_URL=http://127.0.0.1:9596/internal/v1/introspect` y `SESSION_INTERNAL_TOKEN` con el valor protegido del servicio central. Mantén el endpoint interno fuera de las rutas públicas.
5. Configura en la aplicación web `VITE_API_URL` con la ruta pública de Community y `VITE_SESSION_URL=https://gateway.caribbean-one.site/api/v1/session`. Añade el origen exacto de la aplicación a la lista permitida del servicio de sesiones. Compila de nuevo la imagen web.
6. Verifica login, renovación, cierre y revocación, perfiles sin vínculo y permisos sobre inmuebles en un entorno de prueba. La API rechaza los endpoints locales de registro, login, refresh, logout y creación de administradores cuando está activo el modo compartido. Los usuarios se crean desde Super Admin y requieren un perfil de negocio vinculado.
7. Despliega ambas versiones juntas después de validar las rutas. Conserva un respaldo y la versión anterior. Para volver al modo anterior, coordina la reversión de la API y la web; las cuentas sin contraseña local no podrán iniciar sesión en el modo anterior.

La carga de documentos y el alta de perfiles nuevos requieren que el administrador prepare el perfil vinculado y el estado correspondiente. El registro público heredado queda deshabilitado en modo compartido. La configuración externa y la vinculación de perfiles siguen siendo pasos necesarios para activar el modo en producción.

## Imágenes de migración

Cada release publica la imagen de aplicación con la etiqueta del commit y una imagen de migración con el sufijo `-migrate`. Ejecuta la segunda como tarea única con la cuenta de migración y su archivo de entorno protegido. El contenedor de aplicación utiliza la cuenta de ejecución sin privilegios DDL. El flujo manual **Export Community images** permite descargar ambas imágenes con su suma SHA-256 para recuperar el servidor sin un token permanente de GHCR.
