import { buildApp } from './app.js';
import { env } from './config.js';
import { prisma } from './lib/prisma.js';

const app = await buildApp();
const shutdown = async () => { await app.close(); await prisma.$disconnect(); process.exit(0); };
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
await app.listen({ port: env.PORT, host: env.HOST });
