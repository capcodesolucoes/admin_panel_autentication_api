import type { PoolConfig } from 'pg';

/**
 * pg >= 8.16 treats `sslmode=require` in the URL as `verify-full`, which fails against the
 * self-signed certificate of the homolog Postgres. We keep libpq semantics instead
 * (require = encrypt, do not verify the CA) by adding `uselibpqcompat=true`, unless the
 * operator already chose a libpq mode explicitly.
 */
export function poolConfig(databaseUrl: string): PoolConfig {
  let url: URL;
  try {
    url = new URL(databaseUrl);
  } catch {
    return { connectionString: databaseUrl };
  }
  if (url.searchParams.get('sslmode') === 'require' && !url.searchParams.has('uselibpqcompat')) {
    url.searchParams.set('uselibpqcompat', 'true');
  }
  return { connectionString: url.toString() };
}
