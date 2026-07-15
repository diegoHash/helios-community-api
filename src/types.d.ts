import '@fastify/jwt';
import type { UserRole, UserStatus } from '@prisma/client';

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: { sub: string; role: UserRole; status: UserStatus };
    user: { sub: string; role: UserRole; status: UserStatus };
  }
}
