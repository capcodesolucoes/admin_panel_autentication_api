import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { hashSessionId } from '../src/crypto.js';
import { MemorySessionStore } from '../src/session/memory-store.js';
import { PgSessionStore, runMigrations } from '../src/session/pg-store.js';
import type { SessionStore } from '../src/session/store.js';

const input = {
  userId: 'u1',
  email: 'a@b.c',
  state: 'active' as const,
  accessToken: 'access-1',
  refreshToken: 'refresh-1',
  csrfToken: 'csrf-1',
};
const min = (n: number) => n * 60_000;

function suite(make: () => Promise<SessionStore>, keyCheck: (id: string) => Promise<void>) {
  let store: SessionStore;
  beforeEach(async () => {
    store = await make();
  });

  it('create then get returns tokens in plain text', async () => {
    const { id, session } = await store.create(input);
    const got = await store.get(id, new Date());
    expect(got).toMatchObject({ ...input, id });
    expect(session.id).toBe(id);
  });
  it('get after 31 min idle returns null', async () => {
    const { id, session } = await store.create(input);
    expect(await store.get(id, new Date(session.createdAt.getTime() + min(31)))).toBeNull();
    expect(await store.get(id, session.createdAt)).toBeNull(); // deleted
  });
  it('get after 8h01 total returns null even if touched', async () => {
    const { id, session } = await store.create(input);
    const t0 = session.createdAt.getTime();
    for (let m = 20; m <= 480; m += 20) await store.touch(id, new Date(t0 + min(m)));
    expect(await store.get(id, new Date(t0 + min(480)))).not.toBeNull();
    expect(await store.get(id, new Date(t0 + min(481)))).toBeNull();
  });
  it('touch extends idle window', async () => {
    const { id, session } = await store.create(input);
    const t0 = session.createdAt.getTime();
    await store.touch(id, new Date(t0 + min(20)));
    expect(await store.get(id, new Date(t0 + min(40)))).not.toBeNull();
  });
  it('updateTokens replaces both tokens', async () => {
    const { id } = await store.create(input);
    await store.updateTokens(id, 'access-2', 'refresh-2');
    expect(await store.get(id, new Date())).toMatchObject({ accessToken: 'access-2', refreshToken: 'refresh-2' });
  });
  it('destroy removes', async () => {
    const { id } = await store.create(input);
    await store.destroy(id);
    expect(await store.get(id, new Date())).toBeNull();
  });
  it('get of unknown id returns null', async () => {
    expect(await store.get('nope', new Date())).toBeNull();
  });
  it('store keeps only the hash', async () => {
    const { id } = await store.create(input);
    await keyCheck(id);
  });
}

describe('MemorySessionStore', () => {
  let store: MemorySessionStore;
  suite(
    async () => (store = new MemorySessionStore(30, 8)),
    async (id) => {
      expect(store.keys()).toEqual([hashSessionId(id)]);
    },
  );
});

const url = process.env.TEST_DATABASE_URL;
describe.skipIf(!url)('PgSessionStore', () => {
  let pool: pg.Pool;
  const key = randomBytes(32);
  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: url });
    await runMigrations(pool);
    await runMigrations(pool); // idempotent
  });
  afterAll(async () => {
    await pool.end();
  });
  it('get deletes and returns null for rows sealed with another key or tampered', async () => {
    await pool.query('DELETE FROM admin_sessions');
    const store = new PgSessionStore(pool, key, 30, 8);
    const other = new PgSessionStore(pool, randomBytes(32), 30, 8);
    const a = await other.create(input);
    expect(await store.get(a.id, new Date())).toBeNull();
    const b = await store.create(input);
    await pool.query("UPDATE admin_sessions SET refresh_sealed = 'x.y.z' WHERE id_hash = $1", [hashSessionId(b.id)]);
    expect(await store.get(b.id, new Date())).toBeNull();
    const { rows } = await pool.query('SELECT 1 FROM admin_sessions');
    expect(rows).toHaveLength(0);
  });
  suite(
    async () => {
      await pool.query('DELETE FROM admin_sessions');
      return new PgSessionStore(pool, key, 30, 8);
    },
    async (id) => {
      const { rows } = await pool.query('SELECT id_hash, access_sealed, refresh_sealed FROM admin_sessions');
      expect(rows).toHaveLength(1);
      expect(rows[0].id_hash).toBe(hashSessionId(id));
      expect(rows[0].id_hash).not.toBe(id);
      expect(rows[0].access_sealed).not.toContain('access-1');
      expect(rows[0].refresh_sealed).not.toContain('refresh-1');
    },
  );
});
