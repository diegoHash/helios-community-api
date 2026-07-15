import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { allow } from '../lib/access.js';
import { assertImage, createUploadUrl, createViewUrl, verifyUploadedImage } from '../lib/storage.js';
import { audit } from './auth.js';

export async function ownerRoutes(app: FastifyInstance) {
  app.post('/uploads/presign', async (request, reply) => {
    try { await request.jwtVerify(); } catch { return reply.unauthorized('Token de carga inválido'); }
    const input = z.object({ kind: z.enum(['ID_FRONT', 'SELFIE', 'CONSULTATION_HEADER']), mimeType: z.string(), sizeBytes: z.number().int() }).parse(request.body);
    assertImage(input.mimeType, input.sizeBytes);
    if (input.kind === 'CONSULTATION_HEADER' && !['ROOT', 'ADMIN'].includes(request.user.role)) return reply.forbidden();
    if (input.kind !== 'CONSULTATION_HEADER' && request.user.role !== 'OWNER') return reply.forbidden();
    const ext = input.mimeType.split('/')[1].replace('jpeg', 'jpg');
    const objectKey = `${input.kind === 'CONSULTATION_HEADER' ? 'consultations' : `kyc/${request.user.sub}`}/${randomUUID()}.${ext}`;
    return { objectKey, uploadUrl: await createUploadUrl(objectKey, input.mimeType), expiresIn: 300 };
  });

  app.post('/kyc/documents', async (request, reply) => {
    try { await request.jwtVerify(); } catch { return reply.unauthorized(); }
    if (request.user.role !== 'OWNER') return reply.forbidden();
    const input = z.object({ type: z.enum(['ID_FRONT', 'SELFIE']), objectKey: z.string().max(500), mimeType: z.string(), sizeBytes: z.number().int() }).parse(request.body);
    assertImage(input.mimeType, input.sizeBytes);
    if (!input.objectKey.startsWith(`kyc/${request.user.sub}/`)) return reply.forbidden('Objeto fuera del espacio del usuario');
    await verifyUploadedImage(input.objectKey, input.mimeType, input.sizeBytes);
    return reply.code(201).send(await prisma.kycDocument.create({ data: { ...input, ownerId: request.user.sub } }));
  });

  app.get('/owners/pending', { preHandler: allow('ROOT', 'ADMIN') }, async () => {
    const owners = await prisma.user.findMany({ where: { role: 'OWNER', status: 'PENDING' }, include: { properties: true, documents: true }, orderBy: { createdAt: 'asc' } });
    return owners.map(owner => ({ ...owner, passwordHash: undefined, documents: owner.documents.map(d => ({ ...d, viewUrl: createViewUrl(d.objectKey) })) }));
  });

  app.patch('/owners/:id/review', { preHandler: allow('ROOT', 'ADMIN') }, async (request, reply) => {
    const { id } = z.object({ id: z.string() }).parse(request.params);
    const input = z.object({ decision: z.enum(['APPROVED', 'REJECTED']), reason: z.string().max(500).optional() }).parse(request.body);
    const owner = await prisma.user.findFirst({ where: { id, role: 'OWNER', status: 'PENDING' }, include: { documents: true } });
    if (!owner) return reply.notFound('Solicitud no encontrada');
    if (input.decision === 'APPROVED' && (!owner.documents.some(d => d.type === 'ID_FRONT') || !owner.documents.some(d => d.type === 'SELFIE'))) return reply.badRequest('Faltan cédula o selfie');
    const updated = await prisma.$transaction(async tx => {
      const user = await tx.user.update({ where: { id }, data: { status: input.decision, rejectionReason: input.reason, approvedAt: input.decision === 'APPROVED' ? new Date() : null, approvedById: request.user.sub } });
      await tx.kycDocument.updateMany({ where: { ownerId: id }, data: { status: input.decision === 'APPROVED' ? 'VERIFIED' : 'REJECTED' } });
      return user;
    });
    await audit(request, `OWNER_${input.decision}`, 'User', id, { reason: input.reason });
    return { id: updated.id, status: updated.status };
  });
}
