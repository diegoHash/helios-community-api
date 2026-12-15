import type { FastifyReply, FastifyRequest } from 'fastify';
import type { UserRole } from '@prisma/client';
import { env } from '../config.js';
import { prisma } from './prisma.js';
import { inspectSession } from './session-client.js';

// Legacy upload tokens may belong to a pending registration.
export async function identify(request: FastifyRequest, reply: FastifyReply) {
  if (env.SESSION_AUTH_MODE === 'legacy') {
    try { await request.jwtVerify(); }
    catch { return reply.unauthorized('SesiÃ³n invÃ¡lida o expirada'); }
    return;
  }
  let principal;
  try {
    principal = await inspectSession(request.headers.authorization,
      env.SESSION_INTROSPECTION_URL!, env.SESSION_INTERNAL_TOKEN!);
  } catch {
    return reply.code(503).send({ error: 'Servicio de sesiones no disponible' });
  }
  if (!principal) return reply.unauthorized('SesiÃ³n invÃ¡lida o expirada');
  const user = await prisma.user.findUnique({ where: { sessionPrincipalId: principal.principalId } });
  if (!user) return reply.forbidden('Perfil de Community no vinculado');
  if (user.status === 'DISABLED' || user.status === 'REJECTED') return reply.forbidden('Cuenta deshabilitada');
  // Business permissions and resource ownership use the local profile ID.
  request.user = { sub: user.id, role: user.role, status: user.status };
}

export async function authenticate(request: FastifyRequest, reply: FastifyReply) {
  await identify(request, reply);
  if (reply.sent) return;
  if (request.user.status !== 'APPROVED') return reply.forbidden('Cuenta no aprobada o deshabilitada');
}

export function allow(...roles: UserRole[]) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    await authenticate(request, reply);
    if (reply.sent) return;
    if (!roles.includes(request.user.role)) return reply.forbidden('Permisos insuficientes');
  };
}
