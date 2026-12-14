import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

const KEY = 'a'.repeat(64);
const base = { AUTH_API_URL: 'http://auth-api:3000', DATABASE_URL: 'postgres://x/y', SESSION_KEY: KEY };

describe('loadConfig', () => {
  it('rejects SESSION_KEY that is not 64 hex chars', () => {
    const bad = 'secret-not-hex-value';
    expect(() => loadConfig({ ...base, SESSION_KEY: bad })).toThrow(/SESSION_KEY/);
    try {
      loadConfig({ ...base, SESSION_KEY: bad });
    } catch (e) {
      expect((e as Error).message).not.toContain(bad);
    }
  });

  it('rejects AUTH_API_URL that is not http(s)', () => {
    expect(() => loadConfig({ ...base, AUTH_API_URL: 'ftp://x' })).toThrow(/AUTH_API_URL/);
    expect(() => loadConfig({ ...base, AUTH_API_URL: 'nope' })).toThrow(/AUTH_API_URL/);
  });

  it('applies defaults', () => {
    const c = loadConfig(base);
    expect(c.port).toBe(3200);
    expect(c.idleMinutes).toBe(30);
    expect(c.absoluteHours).toBe(8);
    expect(c.staticDir).toBe('./public');
    expect(c.sessionKey).toHaveLength(32);
  });
});

describe('TRUSTED_PROXY_CIDRS', () => {
  it('defaults to empty', () => {
    expect(loadConfig(base).trustedProxyCidrs).toEqual([]);
  });
  it('parses a comma-separated list, trimmed', () => {
    const c = loadConfig({ ...base, TRUSTED_PROXY_CIDRS: ' 172.30.0.0/24 , 10.0.0.1,, ' });
    expect(c.trustedProxyCidrs).toEqual(['172.30.0.0/24', '10.0.0.1']);
  });
});
