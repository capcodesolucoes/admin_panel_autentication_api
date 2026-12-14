import { parse } from 'pg-connection-string';
import { describe, expect, it } from 'vitest';
import { poolConfig } from '../src/db.js';

describe('poolConfig', () => {
  it('sslmode=require encrypts without verifying the CA', () => {
    const cfg = poolConfig('postgres://u:p@db:5432/admin?sslmode=require');
    const parsed = parse(cfg.connectionString!);
    expect(parsed.ssl).toEqual({ rejectUnauthorized: false });
  });

  it('leaves URLs without sslmode alone', () => {
    expect(poolConfig('postgres://u:p@db:5432/admin').connectionString).toBe('postgres://u:p@db:5432/admin');
  });

  it('respects an explicit uselibpqcompat', () => {
    const url = 'postgres://u:p@db/admin?sslmode=require&uselibpqcompat=false';
    expect(poolConfig(url).connectionString).toBe(url);
  });
});
