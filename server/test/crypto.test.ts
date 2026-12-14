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
  it('open rejects malformed sealed value', () => {
    expect(() => openToken(key, 'a.b')).toThrow('invalid sealed token');
    expect(() => openToken(key, 'a.b.c.d')).toThrow('invalid sealed token');
  });
  it('open rejects tampered ciphertext', () => {
    const [iv, tag, enc] = sealToken(key, 'secret').split('.');
    const flipped = Buffer.from(enc!, 'base64url');
    flipped[0] = flipped[0]! ^ 0xff;
    expect(() => openToken(key, [iv, tag, flipped.toString('base64url')].join('.'))).toThrow();
  });
  it('open rejects wrong iv or tag length', () => {
    const [iv, tag, enc] = sealToken(key, 'secret').split('.');
    const short = (b64: string) => Buffer.from(b64, 'base64url').subarray(0, 4).toString('base64url');
    expect(() => openToken(key, [iv, short(tag!), enc].join('.'))).toThrow('invalid sealed token');
    expect(() => openToken(key, [short(iv!), tag, enc].join('.'))).toThrow('invalid sealed token');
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
