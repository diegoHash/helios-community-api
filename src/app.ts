import Fastify from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import jwt from '@fastify/jwt';
import rateLimit from '@fastify/rate-limit';
import sensible from '@fastify/sensible';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import cookie from '@fastify/cookie';
import { ZodError } from 'zod';
import { env } from './config.js';
import { authRoutes } from './routes/auth.js';
import { ownerRoutes } from './routes/owners.js';
import { consultationRoutes } from './routes/consultations.js';

export async function buildApp() {
  const app = Fastify({ logger: { redact: ['req.headers.authorization', 'req.headers.cookie', 'body.password'] }, trustProxy: true, bodyLimit: 1_048_576 });
  await app.register(sensible);
  await app.register(helmet, { contentSecurityPolicy: false });
  await app.register(cors, { origin: env.CORS_ORIGIN.split(',').map(x => x.trim()), credentials: true, methods: ['GET', 'POST', 'PATCH', 'DELETE'] });
  await app.register(cookie, { hook: 'onRequest' });
  await app.register(rateLimit, { max: 120, timeWindow: '1 minute' });
  await app.register(jwt, { secret: env.JWT_SECRET });
  await app.register(swagger, { openapi: { info: { title: 'Helios Community API', version: '1.0.0' }, components: { securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } } } } });
  await app.register(swaggerUi, { routePrefix: '/docs' });

  if (env.NODE_ENV === 'production') app.addHook('onRequest', async (request, reply) => {
    if (request.headers['x-forwarded-proto'] !== 'https') return reply.code(426).send({ error: 'HTTPS requerido' });
  });

  app.get('/health', async () => ({ status: 'ok', timestamp: new Date().toISOString() }));
  await app.register(authRoutes, { prefix: '/v1' });
  await app.register(ownerRoutes, { prefix: '/v1' });
  await app.register(consultationRoutes, { prefix: '/v1' });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ZodError) return reply.code(400).send({ error: 'Datos inválidos', details: error.issues.map(i => ({ path: i.path.join('.'), message: i.message })) });
    if ((error as any).code === 'P2025') return reply.notFound('Recurso no encontrado');
    app.log.error(error);
    const known = error as Error & { statusCode?: number };
    return reply.code(known.statusCode ?? 500).send({ error: known.statusCode && known.statusCode < 500 ? known.message : 'Error interno' });
  });
  return app;
}
