export type SessionPrincipal = { principalId: string };

export async function inspectSession(
  authorization: string | undefined,
  url: string,
  internalToken: string,
  fetcher: typeof fetch = fetch,
): Promise<SessionPrincipal | null> {
  if (!authorization || !/^Bearer [^\s]+$/.test(authorization) || authorization.length > 8199) return null;
  const response = await fetcher(url, {
    method: 'POST',
    headers: { authorization, 'x-session-internal-token': internalToken },
    signal: AbortSignal.timeout(3000),
    redirect: 'error',
  });
  if (response.status === 401) return null;
  if (!response.ok) throw new Error('Session introspection unavailable');
  const body: unknown = await response.json();
  if (!body || typeof body !== 'object' || !('principalId' in body) ||
      typeof body.principalId !== 'string' || !/^\d{1,30}$/.test(body.principalId)) {
    throw new Error('Invalid session principal');
  }
  return { principalId: body.principalId };
}
