import argon2 from 'argon2';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const email = process.env.ROOT_EMAIL;
const password = process.env.ROOT_PASSWORD;
if (!email || !password || password.length < 12) throw new Error('ROOT_EMAIL y ROOT_PASSWORD (12+ caracteres) son obligatorios para crear root');
await prisma.user.upsert({
  where: { email: email.toLowerCase() }, update: {},
  create: { firstName: 'Root', lastName: 'Helios', email: email.toLowerCase(), passwordHash: await argon2.hash(password), role: 'ROOT', status: 'APPROVED', approvedAt: new Date() },
});
console.log(`Usuario root preparado: ${email}`);
await prisma.$disconnect();
