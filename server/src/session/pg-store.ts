import { readdir, readFile } from 'node:fs/promises';
import type { Pool } from 'pg';
import { hashSessionId, newSessionId, openToken, sealToken } from '../crypto.js';
import { isExpired, type NewSession, type Session, type SessionState, type SessionStore } from './store.js';

// Single place that resolves the migrations dir: works from src/session (vitest)
// and from dist/session (compiled), both two levels below server/.
const MIGRATIONS_DIR = new URL('../../migrations/', import.meta.url);

export async function runMigrations(pool: Pool): Promise<void> {
  const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    await pool.query(await readFile(new URL(f, MIGRATIONS_DIR), 'utf8'));
  }
}

interface Row {
  user_id: string;
  email: string;
  state: SessionState;
  access_sealed: string;
  refresh_sealed: string;
  csrf_token: string;
  created_at: Date;
  last_seen_at: Date;
}

export class PgSessionStore implements SessionStore {
  constructor(
    private pool: Pool,
    private key: Buffer,
    private idleMinutes: number,
    private absoluteHours: number,
  ) {}

  async create(s: NewSession) {
    const id = newSessionId();
    const { rows } = await this.pool.query<Row>(
      `INSERT INTO admin_sessions
         (id_hash, user_id, email, state, access_sealed, refresh_sealed, csrf_token, created_at, last_seen_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7, now(), now())
       RETURNING *`,
      [
        hashSessionId(id),
        s.userId,
        s.email,
        s.state,
        sealToken(this.key, s.accessToken),
        sealToken(this.key, s.refreshToken),
        s.csrfToken,
      ],
    );
    return { id, session: this.toSession(id, rows[0]!) };
  }

  async get(id: string, now: Date) {
    const h = hashSessionId(id);
    const { rows } = await this.pool.query<Row>('SELECT * FROM admin_sessions WHERE id_hash = $1', [h]);
    const row = rows[0];
    if (!row) return null;
    if (isExpired(row.created_at, row.last_seen_at, now, this.idleMinutes, this.absoluteHours)) {
      await this.pool.query('DELETE FROM admin_sessions WHERE id_hash = $1', [h]);
      return null;
    }
    try {
      return this.toSession(id, row);
    } catch {
      // Undecryptable row (rotated SESSION_KEY or corruption): treat as invalid. No values logged.
      console.warn('admin session row could not be decrypted; deleting it');
      await this.pool.query('DELETE FROM admin_sessions WHERE id_hash = $1', [h]);
      return null;
    }
  }

  async touch(id: string, now: Date) {
    await this.pool.query('UPDATE admin_sessions SET last_seen_at = $2 WHERE id_hash = $1', [hashSessionId(id), now]);
  }

  async updateTokens(id: string, accessToken: string, refreshToken: string) {
    await this.pool.query('UPDATE admin_sessions SET access_sealed = $2, refresh_sealed = $3 WHERE id_hash = $1', [
      hashSessionId(id),
      sealToken(this.key, accessToken),
      sealToken(this.key, refreshToken),
    ]);
  }

  async destroy(id: string) {
    await this.pool.query('DELETE FROM admin_sessions WHERE id_hash = $1', [hashSessionId(id)]);
  }

  private toSession(id: string, r: Row): Session {
    return {
      id,
      userId: r.user_id,
      email: r.email,
      state: r.state,
      accessToken: openToken(this.key, r.access_sealed),
      refreshToken: openToken(this.key, r.refresh_sealed),
      csrfToken: r.csrf_token,
      createdAt: r.created_at,
      lastSeenAt: r.last_seen_at,
    };
  }
}
