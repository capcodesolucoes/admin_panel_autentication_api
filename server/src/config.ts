export interface Config {
  port: number;
  authApiUrl: string;
  databaseUrl: string;
  sessionKey: Buffer;
  idleMinutes: number;
  absoluteHours: number;
  staticDir: string;
  /** CIDRs/IPs of proxies whose X-Forwarded-For is trusted for req.ip; empty = trust none. */
  trustedProxyCidrs: string[];
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const v = env[name];
  if (!v) throw new Error(`${name} is required`);
  return v;
}

function positiveInt(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} must be a positive integer`);
  return n;
}

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const authApiUrl = required(env, 'AUTH_API_URL');
  let protocol: string;
  try {
    protocol = new URL(authApiUrl).protocol;
  } catch {
    throw new Error('AUTH_API_URL must be an http(s) URL');
  }
  if (protocol !== 'http:' && protocol !== 'https:') {
    throw new Error('AUTH_API_URL must be an http(s) URL');
  }

  const key = required(env, 'SESSION_KEY');
  if (!/^[0-9a-fA-F]{64}$/.test(key)) {
    throw new Error('SESSION_KEY must be 64 hex characters');
  }

  return {
    port: positiveInt(env, 'PORT', 3200),
    authApiUrl: authApiUrl.replace(/\/+$/, ''),
    databaseUrl: required(env, 'DATABASE_URL'),
    sessionKey: Buffer.from(key, 'hex'),
    idleMinutes: positiveInt(env, 'SESSION_IDLE_MINUTES', 30),
    absoluteHours: positiveInt(env, 'SESSION_ABSOLUTE_HOURS', 8),
    staticDir: env.STATIC_DIR || './public',
    trustedProxyCidrs: (env.TRUSTED_PROXY_CIDRS ?? '')
      .split(',')
      .map((c) => c.trim())
      .filter(Boolean),
  };
}
