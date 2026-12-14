export type SessionState = 'active' | 'mfa_enrollment';

export interface Session {
  id: string;
  userId: string;
  email: string;
  state: SessionState;
  accessToken: string;
  refreshToken: string;
  csrfToken: string;
  createdAt: Date;
  lastSeenAt: Date;
}

export type NewSession = Omit<Session, 'id' | 'createdAt' | 'lastSeenAt'>;

export interface SessionStore {
  create(s: NewSession): Promise<{ id: string; session: Session }>;
  /** null if missing or expired (expired rows are deleted). */
  get(id: string, now: Date): Promise<Session | null>;
  touch(id: string, now: Date): Promise<void>;
  updateTokens(id: string, accessToken: string, refreshToken: string): Promise<void>;
  destroy(id: string): Promise<void>;
}

export function isExpired(
  createdAt: Date,
  lastSeenAt: Date,
  now: Date,
  idleMinutes: number,
  absoluteHours: number,
): boolean {
  return (
    now.getTime() - lastSeenAt.getTime() > idleMinutes * 60_000 ||
    now.getTime() - createdAt.getTime() > absoluteHours * 3_600_000
  );
}
