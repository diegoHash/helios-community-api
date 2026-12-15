import { describe, expect, it, vi } from 'vitest';
import { inspectSession } from './session-client.js';

const url = 'http://127.0.0.1:9596/internal/v1/introspect';
const secret = 'test-only-internal-token';

describe('session introspection', () => {
  it('rejects malformed authorization without calling the service', async () => {
    const fetcher = vi.fn<typeof fetch>();
    expect(await inspectSession('Basic abc', url, secret, fetcher)).toBeNull();
    expect(await inspectSession(undefined, url, secret, fetcher)).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('uses the internal credential and returns only the principal ID', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({ principalId: '123', role: 'ROOT' }));
    expect(await inspectSession('Bearer access', url, secret, fetcher)).toEqual({ principalId: '123' });
    expect(fetcher).toHaveBeenCalledWith(url, expect.objectContaining({
      method: 'POST', redirect: 'error',
      headers: { authorization: 'Bearer access', 'x-session-internal-token': secret },
    }));
  });

  it('rejects expired tokens and fails closed on service errors', async () => {
    const fetcher = vi.fn<typeof fetch>();
    fetcher.mockResolvedValueOnce(new Response(null, { status: 401 }));
    expect(await inspectSession('Bearer access', url, secret, fetcher)).toBeNull();
    fetcher.mockResolvedValueOnce(new Response(null, { status: 403 }));
    await expect(inspectSession('Bearer access', url, secret, fetcher)).rejects.toThrow();
    fetcher.mockResolvedValueOnce(Response.json({ principalId: 'invalid' }));
    await expect(inspectSession('Bearer access', url, secret, fetcher)).rejects.toThrow();
  });
});
