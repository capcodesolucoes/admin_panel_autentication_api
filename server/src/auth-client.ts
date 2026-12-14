export interface RequestContext {
  forwardedFor?: string;
  userAgent?: string;
}

export interface AuthResponse<T = any> {
  status: number;
  headers: Record<string, string>;
  body: T;
}

export interface AuthRequestOptions {
  accessToken?: string;
  body?: unknown;
  query?: Record<string, string | undefined>;
  ifMatch?: string;
  ctx?: RequestContext;
}

const PREFIX = '/authentication_api/api/v1';

/** Thin client for the auth-api; never throws on 4xx/5xx. */
export class AuthClient {
  private readonly baseUrl: string;

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  async request(method: string, path: string, opts: AuthRequestOptions = {}): Promise<AuthResponse> {
    const url = new URL(`${this.baseUrl}${PREFIX}${path}`);
    for (const [k, v] of Object.entries(opts.query ?? {})) {
      if (v !== undefined) url.searchParams.set(k, v);
    }
    const headers: Record<string, string> = { accept: 'application/json' };
    if (opts.body !== undefined) headers['content-type'] = 'application/json';
    if (opts.accessToken) headers.authorization = `Bearer ${opts.accessToken}`;
    if (opts.ifMatch) headers['if-match'] = opts.ifMatch;
    if (opts.ctx?.forwardedFor) headers['x-forwarded-for'] = opts.ctx.forwardedFor;
    if (opts.ctx?.userAgent) headers['x-original-user-agent'] = opts.ctx.userAgent;

    const res = await fetch(url, {
      method,
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
    const text = await res.text();
    let body: unknown = null;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = null;
      }
    }
    const outHeaders: Record<string, string> = {};
    res.headers.forEach((v, k) => {
      outHeaders[k] = v;
    });
    return { status: res.status, headers: outHeaders, body };
  }

  login(email: string, password: string, ctx?: RequestContext) {
    return this.request('POST', '/auth/login', { body: { email, password }, ctx });
  }

  mfaVerify(mfaToken: string, code: string, method: string, ctx?: RequestContext) {
    return this.request('POST', '/auth/mfa/verify', { body: { mfaToken, code, method }, ctx });
  }

  refresh(refreshToken: string, ctx?: RequestContext) {
    return this.request('POST', '/auth/refresh', { body: { refreshToken }, ctx });
  }

  /** LogoutBodySchema is a required JSON object; refreshToken is its (optional) only field. */
  logout(accessToken: string, refreshToken?: string, ctx?: RequestContext) {
    return this.request('POST', '/auth/logout', { accessToken, body: refreshToken ? { refreshToken } : {}, ctx });
  }

  /** Login step 2 helper: sends the e-mail code for the MFA challenge (no Bearer). */
  mfaEmailCode(mfaToken: string, ctx?: RequestContext) {
    return this.request('POST', '/auth/mfa/email-code', { body: { mfaToken }, ctx });
  }

  mfaSetup(accessToken: string, ctx?: RequestContext) {
    return this.request('POST', '/auth/mfa/setup', { accessToken, body: { method: 'TOTP' }, ctx });
  }

  mfaVerifySetup(accessToken: string, code: string, ctx?: RequestContext) {
    return this.request('POST', '/auth/mfa/verify-setup', { accessToken, body: { code }, ctx });
  }
}
