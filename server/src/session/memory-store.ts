import { hashSessionId, newSessionId } from '../crypto.js';
import { isExpired, type NewSession, type Session, type SessionStore } from './store.js';

/** In-memory store for tests; keyed by the session id hash, like the Postgres one. */
export class MemorySessionStore implements SessionStore {
  private rows = new Map<string, Session>();

  constructor(
    private idleMinutes = 30,
    private absoluteHours = 8,
  ) {}

  async create(s: NewSession) {
    const id = newSessionId();
    const now = new Date();
    const session: Session = { ...s, id, createdAt: now, lastSeenAt: now };
    this.rows.set(hashSessionId(id), session);
    return { id, session: { ...session } };
  }

  async get(id: string, now: Date) {
    const h = hashSessionId(id);
    const row = this.rows.get(h);
    if (!row) return null;
    if (isExpired(row.createdAt, row.lastSeenAt, now, this.idleMinutes, this.absoluteHours)) {
      this.rows.delete(h);
      return null;
    }
    return { ...row };
  }

  async touch(id: string, now: Date) {
    const row = this.rows.get(hashSessionId(id));
    if (row) row.lastSeenAt = now;
  }

  async updateTokens(id: string, accessToken: string, refreshToken: string) {
    const row = this.rows.get(hashSessionId(id));
    if (row) Object.assign(row, { accessToken, refreshToken });
  }

  async destroy(id: string) {
    this.rows.delete(hashSessionId(id));
  }

  /** Test helper: internal keys. */
  keys(): string[] {
    return [...this.rows.keys()];
  }
}
