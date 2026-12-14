import { decodeJwt } from 'jose';

export interface Claims {
  sub: string;
  email?: string;
  role: string;
  amr: string[];
  exp: number;
}

/** Reads (does not verify) the claims of an access token issued by the auth-api. */
export function readClaims(token: string): Claims {
  const p = decodeJwt(token);
  return {
    sub: String(p.sub ?? ''),
    email: typeof p.email === 'string' ? p.email : undefined,
    role: typeof p.role === 'string' ? p.role : '',
    amr: Array.isArray(p.amr) ? p.amr.filter((a): a is string => typeof a === 'string') : [],
    exp: typeof p.exp === 'number' ? p.exp : 0,
  };
}
