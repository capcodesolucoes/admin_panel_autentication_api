import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api, setCsrfToken, setOnSessionExpired } from './api';

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

describe('api', () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    setCsrfToken('csrf-1');
    setOnSessionExpired(null);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('sends X-CSRF-Token on POST and not on GET', async () => {
    fetchMock.mockImplementation(async () => jsonResponse(200, { ok: true }));
    await api('POST', '/session/mfa', { body: { code: '1' } });
    await api('GET', '/session');
    const [postUrl, post] = fetchMock.mock.calls[0]!;
    const [getUrl, get] = fetchMock.mock.calls[1]!;
    expect(postUrl).toBe('/admin/api/session/mfa');
    expect(post.headers['X-CSRF-Token']).toBe('csrf-1');
    expect(post.credentials).toBe('same-origin');
    expect(JSON.parse(post.body)).toEqual({ code: '1' });
    expect(getUrl).toBe('/admin/api/session');
    expect(get.headers['X-CSRF-Token']).toBeUndefined();
  });

  it('returns data and etag, and forwards If-Match', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { a: 1 }, { ETag: '"v3"' }));
    const res = await api<{ a: number }>('PATCH', '/auth/x', { body: {}, ifMatch: '"v2"' });
    expect(res).toEqual({ data: { a: 1 }, etag: '"v3"' });
    expect(fetchMock.mock.calls[0]![1].headers['If-Match']).toBe('"v2"');
  });

  it('throws ApiError with status and code', async () => {
    fetchMock.mockImplementation(async () => jsonResponse(403, { code: 'NOT_ADMIN' }));
    await expect(api('POST', '/session/login', { body: {} })).rejects.toMatchObject({
      status: 403,
      code: 'NOT_ADMIN',
    });
    await expect(api('POST', '/session/login', { body: {} })).rejects.toBeInstanceOf(ApiError);
  });

  it('calls onSessionExpired on 401 SESSION_EXPIRED', async () => {
    const cb = vi.fn();
    setOnSessionExpired(cb);
    fetchMock.mockResolvedValue(jsonResponse(401, { code: 'SESSION_EXPIRED' }));
    await expect(api('GET', '/auth/applications')).rejects.toMatchObject({ code: 'SESSION_EXPIRED' });
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('does not call onSessionExpired for other 401 codes', async () => {
    const cb = vi.fn();
    setOnSessionExpired(cb);
    fetchMock.mockResolvedValue(jsonResponse(401, { code: 'INVALID_CREDENTIALS' }));
    await expect(api('POST', '/session/login', { body: {} })).rejects.toMatchObject({ status: 401 });
    expect(cb).not.toHaveBeenCalled();
  });
});
