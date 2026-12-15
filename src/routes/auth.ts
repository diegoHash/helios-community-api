import type { FastifyInstance } from 'fastify';
import argon2 from 'argon2';
import { z } from 'zod';
import { createHash, randomBytes } from 'node:crypto';
import { prisma } from '../lib/prisma.js';
import { cleanText, normalizeEmail } from '../lib/text.js';
import { identify, allow } from '../lib/access.js';
import { env } from '../config.js';

const safe = (max: number) => z.string().min(1).max(max).transform(cleanText).refine(Boolean, 'Campo requerido');
const registerSchema = z.object({
  firstName: safe(120), lastName: safe(120), email: z.string().email().max(320).transform(normalizeEmail),
  password: z.string().min(12).max(128), idNumber: z.string().min(5).max(30).regex(/^[A-Za-z0-9-]+$/),
  phone: z.string().max(40).optional(), properties: z.array(z.object({
    code: z.string().min(1).max(50).transform(cleanText), ownershipShare: z.number().positive().max(100).default(1),
  })).min(1).max(20),
});

export async function authRoutes(app: FastifyInstance) {
  app.addHook('onRequest', async (request, reply) => {
    if (env.SESSION_AUTH_MODE === 'shared' &&
        ['/v1/auth/register', '/v1/auth/login', '/v1/auth/refresh', '/v1/auth/logout', '/v1/admins'].includes(request.routeOptions.url ?? '')) {
      return reply.code(410).send({ error: 'Gestiona la identidad y la sesiÃ³n desde los servicios centrales' });
    }
  });
  app.post('/auth/register', { config: { rateLimit: { max: 5, timeWindow: '1 hour' } } }, async (request, reply) => {
    const input = registerSchema.parse(request.body);
    const passwordHash = await argon2.hash(input.password, { type: argon2.argon2id });
    try {
      const user = await prisma.user.create({ data: {
        firstName: input.firstName, lastName: input.lastName, email: input.email, passwordHash,
        idNumber: input.idNumber, phone: input.phone ? cleanText(input.phone) : null,
        properties: { create: input.properties.map(p => ({ code: p.code, ownershipShare: p.ownershipShare })) },
      }, include: { properties: true } });
      const uploadToken = app.jwt.sign({ sub: user.id, role: user.role, status: user.status }, { expiresIn: '30m' });
      return reply.code(201).send({ userId: user.id, status: user.status, uploadToken });
    } catch (error: any) {
      if (error?.code === 'P2002') return reply.conflict('El correo, cÃ©dula o inmueble ya estÃ¡ registrado');
      throw error;
    }
  });

  app.post('/auth/login', { config: { rateLimit: { max: 10, timeWindow: '15 minutes' } } }, async (request, reply) => {
    const input = z.object({ email: z.string().email().transform(normalizeEmail), password: z.string().min(1).max(128) }).parse(request.body);
    const user = await prisma.user.findUnique({ where: { email: input.email }, include: { properties: { where: { active: true } } } });
    if (!user || !user.passwordHash || !(await argon2.verify(user.passwordHash, input.password))) return reply.unauthorized('Credenciales invÃ¡lidas');
    if (user.status !== 'APPROVED') return reply.code(403).send({ error: 'Cuenta pendiente, rechazada o deshabilitada', status: user.status, reason: user.rejectionReason });
    const token = app.jwt.sign({ sub: user.id, role: user.role, status: user.status }, { expiresIn: '15m' });
    const refresh = randomBytes(48).toString('base64url');
    await prisma.authSession.create({ data: { userId: user.id, tokenHash: digest(refresh), expiresAt: new Date(Date.now() + 30 * 86_400_000) } });
    reply.setCookie('helios_refresh', refresh, refreshCookie());
    return { token, expiresIn: 900, user: publicUser(user) };
  });

  app.post('/auth/refresh', async (request, reply) => {
    const raw = request.cookies.helios_refresh;
    if (!raw) return reply.unauthorized('SesiÃ³n de renovaciÃ³n ausente');
    const session = await prisma.authSession.findUnique({ where: { tokenHash: digest(raw) }, include: { user: { include: { properties: { where: { active: true } } } } } });
    if (!session || session.revokedAt || session.expiresAt <= new Date() || session.user.status !== 'APPROVED') return reply.unauthorized('SesiÃ³n de renovaciÃ³n invÃ¡lida');
    const next = randomBytes(48).toString('base64url');
    await prisma.$transaction([prisma.authSession.update({ where: { id: session.id }, data: { revokedAt: new Date() } }), prisma.authSession.create({ data: { userId: session.userId, tokenHash: digest(next), expiresAt: new Date(Date.now() + 30 * 86_400_000) } })]);
    reply.setCookie('helios_refresh', next, refreshCookie());
    return { token: app.jwt.sign({ sub: session.user.id, role: session.user.role, status: session.user.status }, { expiresIn: '15m' }), expiresIn: 900, user: publicUser(session.user) };
  });

  app.post('/auth/logout', async (request, reply) => {
    const raw = request.cookies.helios_refresh;
    if (raw) await prisma.authSession.updateMany({ where: { tokenHash: digest(raw), revokedAt: null }, data: { revokedAt: new Date() } });
    reply.clearCookie('helios_refresh', { path: '/' });
    return reply.code(204).send();
  });

  app.get('/auth/me', { preHandler: identify }, async request => {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: request.user.sub }, include: { properties: { where: { active: true } } } });
    return publicUser(user);
  });

  app.post('/admins', { preHandler: allow('ROOT') }, async (request, reply) => {
    const input = z.object({ firstName: safe(120), lastName: safe(120), email: z.string().email().transform(normalizeEmail), password: z.string().min(12).max(128) }).parse(request.body);
    const { password, ...profile } = input;
    const user = await prisma.user.create({ data: { ...profile, passwordHash: await argon2.hash(password), role: 'ADMIN', status: 'APPROVED', approvedAt: new Date(), approvedById: request.user.sub } });
    await audit(request, 'ADMIN_CREATED', 'User', user.id);
    return reply.code(201).send(publicUser(user));
  });
}

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const refreshCookie = () => ({ path: '/', httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict' as const, maxAge: 30 * 86_400 });

function publicUser(user: any) {
  return { id: user.id, firstName: user.firstName, lastName: user.lastName, email: user.email, role: user.role, status: user.status, properties: user.properties ?? [] };
}

export async function audit(request: any, action: string, entityType: string, entityId: string, metadata?: object) {
  await prisma.auditLog.create({ data: { actorId: request.user?.sub, action, entityType, entityId, metadata, ipAddress: request.ip } });
}
