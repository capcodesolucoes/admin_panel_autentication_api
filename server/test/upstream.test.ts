import { describe, expect, it } from 'vitest';
import { isTokenRejection } from '../src/upstream.js';

const res = (status: number, body: unknown) => ({ status, headers: {}, body });

describe('isTokenRejection (which upstream 401s trigger a refresh)', () => {
  it.each(['MISSING_TOKEN', 'INVALID_TOKEN', 'TOKEN_EXPIRED', 'TOKEN_REVOKED', 'SESSION_REVOKED', 'USER_INACTIVE'])(
    '401 %s is about the token',
    (code) => expect(isTokenRejection(res(401, { statusCode: 401, code }))).toBe(true),
  );

  it.each(['MFA_CODE_INVALID', 'MFA_TOKEN_INVALID', 'MFA_TOKEN_EXPIRED', 'INVALID_CLIENT', 'INVALID_CREDENTIALS'])(
    '401 %s is a route answer and is passed through',
    (code) => expect(isTokenRejection(res(401, { statusCode: 401, code }))).toBe(false),
  );

  it('a 401 without a code fails closed (treated as a token problem)', () => {
    expect(isTokenRejection(res(401, null))).toBe(true);
    expect(isTokenRejection(res(401, { message: 'x' }))).toBe(true);
  });

  it('non-401 statuses never are', () => {
    expect(isTokenRejection(res(403, { code: 'INVALID_TOKEN' }))).toBe(false);
    expect(isTokenRejection(res(200, {}))).toBe(false);
  });
});
