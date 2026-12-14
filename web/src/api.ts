export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
  ) {
    super(code);
    this.name = 'ApiError';
  }
}

let csrfToken: string | null = null;
let onSessionExpired: (() => void) | null = null;

export function setCsrfToken(token: string | null) {
  csrfToken = token;
}
export function getCsrfToken() {
  return csrfToken;
}
export function setOnSessionExpired(cb: (() => void) | null) {
  onSessionExpired = cb;
}

export interface ApiOptions {
  body?: unknown;
  ifMatch?: string;
  /** Do not trigger the session-expired callback (used by the session bootstrap). */
  silent?: boolean;
}

export async function api<T = unknown>(
  method: string,
  path: string,
  opts: ApiOptions = {},
): Promise<{ data: T; etag?: string }> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET' && method !== 'HEAD' && csrfToken) headers['X-CSRF-Token'] = csrfToken;
  if (opts.ifMatch) headers['If-Match'] = opts.ifMatch;

  const res = await fetch(`/admin/api${path}`, {
    method,
    headers,
    credentials: 'same-origin',
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });

  const text = res.status === 204 ? '' : await res.text();
  let data: unknown = undefined;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = undefined;
    }
  }

  if (!res.ok) {
    const code = (data as { code?: string } | undefined)?.code ?? 'UNKNOWN';
    if (res.status === 401 && code === 'SESSION_EXPIRED' && !opts.silent) onSessionExpired?.();
    throw new ApiError(res.status, code);
  }
  return { data: data as T, etag: res.headers.get('ETag') ?? undefined };
}
