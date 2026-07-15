# Helios Community API

API de participación comunitaria construida con Fastify, TypeScript, Prisma y MySQL. Incluye registro de propietarios, KYC manual, roles `ROOT`/`ADMIN`/`OWNER`, cartas consulta, lógica condicional, rondas, voto unitario o ponderado por alícuota, resultados, auditoría y exportación XLSX/PDF.

## Decisiones de seguridad

- Contraseñas con Argon2id; nunca se guardan ni registran en texto plano.
- Access JWT de 15 minutos y sesión de renovación rotativa de 30 días en cookie `HttpOnly`, `Secure`, `SameSite=Strict`.
- Autorización por recurso: el `propertyId` del voto debe pertenecer al `sub` del JWT. La restricción única `(consultation_id, property_id, round)` garantiza un solo voto incluso con solicitudes concurrentes.
- Entrada validada con Zod y texto convertido a texto plano. CSP/Helmet, CORS explícito, límites de cuerpo y rate limit global/específico.
- S3 privado. La API entrega URLs de carga de 5 minutos y CloudFront entrega vistas KYC firmadas durante 5 minutos. Nunca se almacena una URL firmada en MySQL.
- Borrado físico permitido solo para cartas sin votos. Una carta con participación conserva la trazabilidad y debe archivarse.
- HTTPS se termina en ALB/API Gateway; en producción la API exige `X-Forwarded-Proto: https`.

## Desarrollo local

1. Copiar `.env.example` a `.env` y reemplazar los secretos.
2. Iniciar MySQL: `docker compose up -d mysql`.
3. Ejecutar `npm run db:generate`, `npm run db:migrate` y `npm run db:seed`.
4. Iniciar con `npm run dev`. Swagger queda en `http://localhost:4000/docs`.

El seed requiere `ROOT_EMAIL` y `ROOT_PASSWORD`; es la única vía inicial para crear el usuario root. Desde el endpoint root se crean administradores.

## Amazon RDS MySQL

Destino previsto: `caribbeanone.cz0sgcouizp4.us-west-1.rds.amazonaws.com:3306/helios_platform`. No hay credenciales dentro del repositorio. La aplicación debe recibir `DATABASE_URL` desde AWS Secrets Manager:

```text
mysql://USER:PASSWORD@caribbeanone.cz0sgcouizp4.us-west-1.rds.amazonaws.com:3306/helios_platform?sslcert=/app/certs/global-bundle.pem&sslaccept=strict&connection_limit=10
```

- RDS debe ser privado, accesible únicamente desde el security group de la API.
- Activar backups automáticos, Performance Insights, cifrado KMS y protección contra eliminación.
- Ejecutar `npm run db:deploy` como una tarea única de CI/CD antes de actualizar el servicio. No ejecutar migraciones en cada réplica.
- Comenzar con `connection_limit=10` por tarea y ajustar con métricas. Para alta concurrencia usar RDS Proxy.

## S3 y CloudFront

Bloquear todo acceso público al bucket, habilitar cifrado predeterminado y versionado. CloudFront debe usar Origin Access Control (OAC) y trusted key group. Las plantillas mínimas están en `infra/`; se deben reemplazar los valores `REPLACE_*`. El rol de la API no necesita `s3:ListBucket` ni permisos administrativos.

## Despliegue

El `Dockerfile` incluye Chromium para renderizar el HTML del reporte con el mismo estilo y convertirlo a PDF. Desplegar en ECS/Fargate detrás de un ALB HTTPS. Variables sensibles en Secrets Manager; variables no sensibles en la definición de tarea. El endpoint `/health` sirve para health checks.

## Reglas pendientes para producción

- Integrar un proveedor de correo para notificaciones y recuperación de contraseña.
- Definir retención/borrado legal de documentos KYC y logs.
- Añadir antivirus/moderación mediante evento S3 antes de marcar un documento como apto para revisión.
- Configurar WAF, alarmas y trazas centralizadas antes de abrir tráfico público.
