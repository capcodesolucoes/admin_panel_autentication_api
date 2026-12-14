import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { hashSessionId, newSessionId, openToken, safeEqual, sealToken } from '../src/crypto.js';

describe('crypto', () => {
  const key = randomBytes(32);

  it('seal then open returns the plain text', () => {
    expect(openToken(key, sealToken(key, 'tok-123'))).toBe('tok-123');
  });
  it('open with another key throws', () => {
    expect(() => openToken(randomBytes(32), sealToken(key, 'x'))).toThrow();
  });
  it('two seals of the same text differ', () => {
    expect(sealToken(key, 'x')).not.toBe(sealToken(key, 'x'));
  });
  it('hashSessionId is deterministic and 64 hex', () => {
    const id = newSessionId();
    expect(hashSessionId(id)).toBe(hashSessionId(id));
    expect(hashSessionId(id)).toMatch(/^[0-9a-f]{64}$/);
  });
  it('newSessionId is 32 bytes base64url', () => {
    expect(Buffer.from(newSessionId(), 'base64url')).toHaveLength(32);
  });
  it('safeEqual false for different lengths', () => {
    expect(safeEqual('abc', 'abcd')).toBe(false);
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
  });
});
