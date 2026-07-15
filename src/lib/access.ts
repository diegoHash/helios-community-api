import type { FastifyReply, FastifyRequest } from 'fastify';
import type { UserRole } from '@prisma/client';

export async function authenticate(request: FastifyRequest, reply: FastifyReply) {
  try {
    await request.jwtVerify();
    if (request.user.status !== 'APPROVED') return reply.forbidden('Cuenta no aprobada o deshabilitada');
  } catch { return reply.unauthorized('Sesión inválida o expirada'); }
}

export function allow(...roles: UserRole[]) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    await authenticate(request, reply);
    if (reply.sent) return;
    if (!roles.includes(request.user.role)) return reply.forbidden('Permisos insuficientes');
  };
}
