import type { FastifyInstance } from 'fastify';
import ExcelJS from 'exceljs';
import puppeteer from 'puppeteer-core';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { allow, authenticate } from '../lib/access.js';
import { cleanText } from '../lib/text.js';
import { audit } from './auth.js';
import { env } from '../config.js';

const optionSchema = z.object({ label: z.string().min(1).max(250).transform(cleanText) });
const questionSchema = z.object({
  prompt: z.string().min(1).max(1000).transform(cleanText), type: z.enum(['TEXT', 'SINGLE', 'MULTIPLE']), required: z.boolean().default(true),
  options: z.array(optionSchema).max(20).default([]),
}).superRefine((q, ctx) => { if (q.type !== 'TEXT' && q.options.length < 2) ctx.addIssue({ code: 'custom', message: 'Una selección necesita al menos dos opciones' }); });
const consultationSchema = z.object({
  title: z.string().min(1).max(200).transform(cleanText), description: z.string().max(20_000).transform(cleanText),
  headerObjectKey: z.string().max(500).optional(), votingMode: z.enum(['UNINOMINAL', 'OWNERSHIP_SHARE']),
  resultsVisibility: z.enum(['PRIVATE', 'PUBLIC_AFTER_CLOSE']).default('PRIVATE'), startsAt: z.coerce.date(), endsAt: z.coerce.date(),
  rounds: z.number().int().min(1).max(10).default(1), questions: z.array(questionSchema).min(1).max(100),
  logic: z.array(z.object({ source: z.number().int().nonnegative(), option: z.number().int().nonnegative(), target: z.number().int().nonnegative(), action: z.enum(['DISABLE', 'HIDE']).default('DISABLE') })).default([]),
}).refine(v => v.endsAt > v.startsAt, { message: 'La fecha final debe ser posterior al inicio' });

export async function consultationRoutes(app: FastifyInstance) {
  app.post('/consultations', { preHandler: allow('ROOT', 'ADMIN') }, async (request, reply) => {
    const input = consultationSchema.parse(request.body);
    if (input.headerObjectKey && !input.headerObjectKey.startsWith('consultations/')) return reply.badRequest('Cabecera inválida');
    const consultation = await prisma.$transaction(async tx => {
      const created = await tx.consultation.create({ data: { title: input.title, description: input.description, headerObjectKey: input.headerObjectKey, votingMode: input.votingMode, resultsVisibility: input.resultsVisibility, startsAt: input.startsAt, endsAt: input.endsAt, rounds: input.rounds, createdById: request.user.sub } });
      const questions = [];
      for (let i = 0; i < input.questions.length; i++) {
        const q = input.questions[i];
        questions.push(await tx.question.create({ data: { consultationId: created.id, position: i + 1, prompt: q.prompt, type: q.type, required: q.required, options: { create: q.options.map((o, j) => ({ label: o.label, position: j + 1 })) } }, include: { options: true } }));
      }
      for (const rule of input.logic) {
        const source = questions[rule.source], target = questions[rule.target], trigger = source?.options[rule.option];
        if (!source || !target || !trigger || rule.target <= rule.source) throw new Error('Regla lógica inválida');
        await tx.questionLogic.create({ data: { sourceQuestionId: source.id, triggerOptionId: trigger.id, targetQuestionId: target.id, action: rule.action } });
      }
      return tx.consultation.findUniqueOrThrow({ where: { id: created.id }, include: fullConsultation });
    });
    await audit(request, 'CONSULTATION_CREATED', 'Consultation', consultation.id);
    return reply.code(201).send(consultation);
  });

  app.get('/consultations', { preHandler: authenticate }, async request => {
    const admin = request.user.role !== 'OWNER';
    const rows = await prisma.consultation.findMany({
      where: admin ? {} : { status: { in: ['SCHEDULED', 'OPEN', 'CLOSED'] } },
      include: { _count: { select: { ballots: true } } }, orderBy: { startsAt: 'desc' },
    });
    return rows.map(c => ({ ...c, effectiveStatus: statusAt(c), canSeeResults: admin || (c.status === 'CLOSED' && c.resultsVisibility === 'PUBLIC_AFTER_CLOSE') }));
  });

  app.get('/consultations/:id', { preHandler: authenticate }, async (request, reply) => {
    const { id } = z.object({ id: z.string() }).parse(request.params);
    const row = await prisma.consultation.findUnique({ where: { id }, include: fullConsultation });
    if (!row) return reply.notFound();
    if (request.user.role === 'OWNER' && !['SCHEDULED', 'OPEN', 'CLOSED'].includes(row.status)) return reply.notFound();
    const voted = request.user.role === 'OWNER' ? await prisma.ballot.findMany({ where: { consultationId: id, submittedById: request.user.sub, round: row.currentRound }, select: { propertyId: true } }) : [];
    return { ...row, effectiveStatus: statusAt(row), votedPropertyIds: voted.map(v => v.propertyId) };
  });

  app.patch('/consultations/:id/status', { preHandler: allow('ROOT', 'ADMIN') }, async (request, reply) => {
    const { id } = z.object({ id: z.string() }).parse(request.params);
    const input = z.object({ status: z.enum(['DRAFT', 'SCHEDULED', 'OPEN', 'CLOSED', 'ARCHIVED']), showResults: z.boolean().optional(), currentRound: z.number().int().positive().optional() }).parse(request.body);
    const existing = await prisma.consultation.findUnique({ where: { id } });
    if (!existing) return reply.notFound();
    if (input.currentRound && input.currentRound > existing.rounds) return reply.badRequest('La ronda excede las configuradas');
    const updated = await prisma.consultation.update({ where: { id }, data: { status: input.status, currentRound: input.currentRound, resultsVisibility: input.showResults === undefined ? undefined : input.showResults ? 'PUBLIC_AFTER_CLOSE' : 'PRIVATE' } });
    await audit(request, `CONSULTATION_${input.status}`, 'Consultation', id, input);
    return updated;
  });

  app.delete('/consultations/:id', { preHandler: allow('ROOT', 'ADMIN') }, async (request, reply) => {
    const { id } = z.object({ id: z.string() }).parse(request.params);
    const item = await prisma.consultation.findUnique({ where: { id }, include: { _count: { select: { ballots: true } } } });
    if (!item) return reply.notFound();
    if (item._count.ballots > 0) return reply.conflict('Una carta con votos debe archivarse, no eliminarse');
    await prisma.consultation.delete({ where: { id } });
    await audit(request, 'CONSULTATION_DELETED', 'Consultation', id);
    return reply.code(204).send();
  });

  app.post('/consultations/:id/votes', { preHandler: allow('OWNER'), config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (request, reply) => {
    const { id } = z.object({ id: z.string() }).parse(request.params);
    const input = z.object({ propertyId: z.string(), answers: z.array(z.object({ questionId: z.string(), textValue: z.string().max(10_000).optional(), optionIds: z.array(z.string()).max(20).default([]) })) }).parse(request.body);
    const consultation = await prisma.consultation.findUnique({ where: { id }, include: fullConsultation });
    if (!consultation || statusAt(consultation) !== 'OPEN') return reply.conflict('La carta no está abierta para votar');
    const property = await prisma.property.findFirst({ where: { id: input.propertyId, ownerId: request.user.sub, active: true } });
    if (!property) return reply.forbidden('El inmueble no pertenece al usuario');
    const prepared = validateAnswers(consultation.questions, input.answers);
    try {
      const ballot = await prisma.ballot.create({ data: {
        consultationId: id, propertyId: property.id, submittedById: request.user.sub, round: consultation.currentRound,
        weight: consultation.votingMode === 'OWNERSHIP_SHARE' ? property.ownershipShare : 1,
        answers: { create: prepared.map(a => ({ questionId: a.questionId, textValue: a.textValue, selectedOptions: { create: a.optionIds.map((optionId: string) => ({ optionId })) } })) },
      } });
      await audit(request, 'VOTE_SUBMITTED', 'Ballot', ballot.id, { consultationId: id, propertyId: property.id, round: consultation.currentRound });
      return reply.code(201).send({ ballotId: ballot.id, submittedAt: ballot.submittedAt });
    } catch (error: any) {
      if (error?.code === 'P2002') return reply.conflict('Este inmueble ya votó en la ronda actual');
      throw error;
    }
  });

  app.get('/consultations/:id/results', { preHandler: authenticate }, async (request, reply) => {
    const { id } = z.object({ id: z.string() }).parse(request.params);
    const consultation = await prisma.consultation.findUnique({ where: { id } });
    if (!consultation) return reply.notFound();
    if (request.user.role === 'OWNER' && !(statusAt(consultation) === 'CLOSED' && consultation.resultsVisibility === 'PUBLIC_AFTER_CLOSE')) return reply.forbidden('Resultados no publicados');
    return buildResults(id);
  });

  app.get('/consultations/:id/export.xlsx', { preHandler: allow('ROOT', 'ADMIN') }, async (request, reply) => {
    const { id } = z.object({ id: z.string() }).parse(request.params);
    const results = await buildResults(id);
    const workbook = new ExcelJS.Workbook();
    const summary = workbook.addWorksheet('Resumen');
    summary.columns = [{ header: 'Pregunta', key: 'question', width: 45 }, { header: 'Respuesta', key: 'option', width: 30 }, { header: 'Votos', key: 'votes', width: 15 }, { header: 'Peso', key: 'weight', width: 15 }];
    for (const q of results.questions) for (const o of q.options) summary.addRow({ question: q.prompt, option: o.label, votes: o.votes, weight: o.weight });
    const participation = workbook.addWorksheet('Participación');
    participation.columns = [{ header: 'Propietario', key: 'owner', width: 35 }, { header: 'Correo', key: 'email', width: 35 }, { header: 'Inmueble', key: 'property', width: 18 }, { header: 'Ronda', key: 'round', width: 10 }, { header: 'Fecha', key: 'date', width: 24 }, { header: 'Decisiones', key: 'decisionsText', width: 80 }];
    results.participants.forEach(p => participation.addRow(p));
    const data = await workbook.xlsx.writeBuffer();
    return reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').header('Content-Disposition', `attachment; filename="resultados-${id}.xlsx"`).send(Buffer.from(data));
  });

  app.get('/consultations/:id/export.pdf', { preHandler: allow('ROOT', 'ADMIN') }, async (request, reply) => {
    const { id } = z.object({ id: z.string() }).parse(request.params);
    if (!env.CHROMIUM_EXECUTABLE_PATH) return reply.serviceUnavailable('Chromium no está configurado para generar PDF');
    const results = await buildResults(id);
    const browser = await puppeteer.launch({ executablePath: env.CHROMIUM_EXECUTABLE_PATH, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    try {
      const page = await browser.newPage();
      await page.setContent(resultHtml(results), { waitUntil: 'load' });
      const pdf = await page.pdf({ format: 'A4', printBackground: true, margin: { top: '18mm', right: '14mm', bottom: '18mm', left: '14mm' } });
      return reply.header('Content-Type', 'application/pdf').header('Content-Disposition', `attachment; filename="resultados-${id}.pdf"`).send(Buffer.from(pdf));
    } finally { await browser.close(); }
  });
}

const fullConsultation = { questions: { orderBy: { position: 'asc' as const }, include: { options: { orderBy: { position: 'asc' as const } }, sourceRules: true } } };
function statusAt(c: any) { const now = new Date(); if (c.status === 'SCHEDULED' && now >= c.startsAt && now <= c.endsAt) return 'OPEN'; if (c.status === 'OPEN' && now > c.endsAt) return 'CLOSED'; return c.status; }

function validateAnswers(questions: any[], answers: any[]) {
  const byQuestion = new Map(answers.map(a => [a.questionId, a]));
  const optionIds = new Set(answers.flatMap(a => a.optionIds));
  const disabled = new Set(questions.flatMap(q => q.sourceRules.filter((r: any) => optionIds.has(r.triggerOptionId)).map((r: any) => r.targetQuestionId)));
  return questions.flatMap(q => {
    const a: any = byQuestion.get(q.id);
    if (disabled.has(q.id)) return [];
    if (!a && q.required) throw new Error(`Falta responder: ${q.prompt}`);
    if (!a) return [];
    const valid = new Set(q.options.map((o: any) => o.id));
    if (a.optionIds.some((x: string) => !valid.has(x))) throw new Error('Opción ajena a la pregunta');
    if (q.type === 'TEXT' && !a.textValue?.trim()) throw new Error('Respuesta de texto vacía');
    if (q.type === 'SINGLE' && a.optionIds.length !== 1) throw new Error('La pregunta requiere una sola opción');
    if (q.type === 'MULTIPLE' && a.optionIds.length < 1) throw new Error('Seleccione al menos una opción');
    return [{ questionId: q.id, textValue: q.type === 'TEXT' ? cleanText(a.textValue) : null, optionIds: q.type === 'TEXT' ? [] : a.optionIds }];
  });
}

async function buildResults(id: string) {
  const consultation = await prisma.consultation.findUniqueOrThrow({ where: { id }, include: { questions: { orderBy: { position: 'asc' }, include: { options: { orderBy: { position: 'asc' } } } }, ballots: { include: { property: true, submittedBy: true, answers: { include: { selectedOptions: true } } } } } });
  return {
    consultation: { id: consultation.id, title: consultation.title, votingMode: consultation.votingMode, status: consultation.status }, totalBallots: consultation.ballots.length,
    questions: consultation.questions.map(q => ({ id: q.id, prompt: q.prompt, type: q.type, options: q.options.map(o => { const matching = consultation.ballots.filter(b => b.answers.some(a => a.questionId === q.id && a.selectedOptions.some(x => x.optionId === o.id))); return { id: o.id, label: o.label, votes: matching.length, weight: matching.reduce((sum, b) => sum + Number(b.weight), 0) }; }) })),
    participants: consultation.ballots.map(b => {
      const decisions = b.answers.map(a => {
        const question = consultation.questions.find(q => q.id === a.questionId)!;
        const selected = a.selectedOptions.map(x => question.options.find(o => o.id === x.optionId)?.label).filter(Boolean);
        return { question: question.prompt, response: a.textValue ?? selected.join(', ') };
      });
      return { owner: `${b.submittedBy.firstName} ${b.submittedBy.lastName}`, email: b.submittedBy.email, property: b.property.code, round: b.round, date: b.submittedAt.toISOString(), decisions, decisionsText: decisions.map(d => `${d.question}: ${d.response}`).join(' | ') };
    }),
  };
}

function resultHtml(results: Awaited<ReturnType<typeof buildResults>>) {
  const esc = (v: unknown) => String(v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
  const sections = results.questions.filter(q => q.type !== 'TEXT').map(q => `<section><h2>${esc(q.prompt)}</h2>${q.options.map(o => `<div class="answer"><span>${esc(o.label)}</span><b>${o.votes} votos · peso ${o.weight.toFixed(4)}</b></div>`).join('')}</section>`).join('');
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><style>@page{size:A4}*{box-sizing:border-box}body{font-family:Arial,sans-serif;color:#17324c;margin:0}header{border-bottom:3px solid #c5a45b;padding-bottom:18px;margin-bottom:24px}.brand{font-family:Georgia,serif;font-size:24px;color:#0d2c4d}.brand span{color:#c5a45b}h1{font-family:Georgia,serif;font-weight:400;font-size:28px;margin:28px 0 5px}header p,footer{color:#758392;font-size:11px}section{border:1px solid #e1e6ea;border-radius:8px;padding:18px;margin:0 0 15px;break-inside:avoid}h2{font-size:14px;margin:0 0 14px}.answer{display:flex;justify-content:space-between;border-top:1px solid #edf0f2;padding:9px 0;font-size:11px}.answer b{color:#a17a2d}.summary{display:flex;gap:25px;background:#f5f7f8;padding:12px 16px;border-radius:7px;margin:16px 0;font-size:11px}footer{margin-top:28px;border-top:1px solid #dde3e8;padding-top:10px}</style></head><body><header><div class="brand">HELIOS <span>COMMUNITY</span></div><h1>${esc(results.consultation.title)}</h1><p>ID ${esc(results.consultation.id)} · Reporte oficial de resultados</p></header><div class="summary"><b>${results.totalBallots} participaciones</b><span>Modalidad: ${esc(results.consultation.votingMode)}</span><span>Estado: ${esc(results.consultation.status)}</span></div>${sections}<footer>Documento generado por Helios Community · ${new Date().toLocaleString('es-VE')}</footer></body></html>`;
}
