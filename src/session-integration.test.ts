import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';

const lookup = vi.hoisted(() => vi.fn());
vi.mock('./lib/prisma.js', () => ({ prisma: { user: { findUnique: lookup, findUniqueOrThrow: lookup } } }));

describe('shared session API', () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('DATABASE_URL', 'mysql://test:test@localhost:3306/test');
    vi.stubEnv('JWT_SECRET', 'test-only-jwt-secret-at-least-32-characters');
    vi.stubEnv('S3_BUCKET', 'test-bucket');
    vi.stubEnv('SESSION_AUTH_MODE', 'shared');
    vi.stubEnv('SESSION_INTROSPECTION_URL', 'http://127.0.0.1:9596/internal/v1/introspect');
    vi.stubEnv('SESSION_INTERNAL_TOKEN', 'test-only-internal-token-at-least-32-characters');
    const { buildApp } = await import('./app.js');
    app = await buildApp();
  });
  beforeEach(() => {
    lookup.mockReset();
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () => Response.json({ principalId: '123' })));
  });
  afterEach(() => vi.unstubAllGlobals());
  afterAll(async () => {
    await app?.close();
    vi.unstubAllEnvs();
  });

  it('disables local credential and account creation routes', async () => {
    for (const url of ['/v1/auth/login', '/v1/auth/register', '/v1/auth/refresh', '/v1/auth/logout', '/v1/admins']) {
      const result = await app.inject({ method: 'POST', url, payload: {} });
      expect(result.statusCode, url).toBe(410);
    }
  });

  it('uses the linked local profile and business role', async () => {
    lookup.mockResolvedValue({ id: 'community-id', sessionPrincipalId: '123', role: 'OWNER',
      status: 'APPROVED', firstName: 'Test', lastName: 'Owner', properties: [] });
    const result = await app.inject({ method: 'GET', url: '/v1/auth/me', headers: { authorization: 'Bearer test' } });
    expect(result.statusCode).toBe(200);
    expect(result.json()).toMatchObject({ id: 'community-id', role: 'OWNER' });
    expect(lookup).toHaveBeenCalledWith({ where: { sessionPrincipalId: '123' } });
  });

  it('allows pending profiles to view their status but denies business access', async () => {
    lookup.mockResolvedValue({ id: 'pending-id', role: 'OWNER', status: 'PENDING',
      firstName: 'Test', lastName: 'Owner', properties: [] });
    const headers = { authorization: 'Bearer test' };
    expect((await app.inject({ method: 'GET', url: '/v1/auth/me', headers })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/v1/owners/pending', headers })).statusCode).toBe(403);
  });

  it('denies unlinked, disabled and unavailable sessions', async () => {
    const request = () => app.inject({ method: 'GET', url: '/v1/auth/me', headers: { authorization: 'Bearer test' } });
    lookup.mockResolvedValueOnce(null);
    expect((await request()).statusCode).toBe(403);
    lookup.mockResolvedValueOnce({ id: 'id', role: 'OWNER', status: 'DISABLED' });
    expect((await request()).statusCode).toBe(403);
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 503 }));
    expect((await request()).statusCode).toBe(503);
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 401 }));
    expect((await request()).statusCode).toBe(401);
  });
});
