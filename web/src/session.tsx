import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, setCsrfToken, setOnSessionExpired } from './api';

export const EXPIRED_MESSAGE = 'Sua sessão expirou. Entre novamente.';

export type SessionStatus = 'loading' | 'anonymous' | 'mfa_enrollment' | 'active';

interface SessionValue {
  status: SessionStatus;
  email: string | null;
  /** Methods offered by the login step that is waiting for an MFA code. */
  mfaMethods: string[] | null;
  /** Message shown on the login page (e.g. session expired). */
  notice: string | null;
  setNotice: (message: string | null) => void;
  setMfaMethods: (methods: string[] | null) => void;
  startEnrollment: (csrfToken: string) => void;
  activate: (email: string, csrfToken: string) => void;
  /** Drops the local session (the server side is already gone or being destroyed). */
  clear: () => void;
  logout: () => Promise<void>;
}

const SessionContext = createContext<SessionValue | null>(null);

interface SessionResponse {
  state: 'active' | 'mfa_enrollment';
  email?: string;
  csrfToken?: string;
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const [status, setStatus] = useState<SessionStatus>('loading');
  const [email, setEmail] = useState<string | null>(null);
  const [mfaMethods, setMfaMethods] = useState<string[] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Bumped on every local status change so a late bootstrap response cannot overwrite it.
  const generation = useRef(0);

  const clear = useCallback(() => {
    generation.current++;
    setCsrfToken(null);
    setEmail(null);
    setMfaMethods(null);
    setStatus('anonymous');
  }, []);

  const startEnrollment = useCallback((csrfToken: string) => {
    generation.current++;
    setCsrfToken(csrfToken);
    setStatus('mfa_enrollment');
  }, []);

  const activate = useCallback((e: string, csrfToken: string) => {
    generation.current++;
    setCsrfToken(csrfToken);
    setEmail(e);
    setStatus('active');
  }, []);

  useEffect(() => {
    setOnSessionExpired(() => {
      setNotice(EXPIRED_MESSAGE);
      clear();
      navigate('/login', { replace: true });
    });
    return () => setOnSessionExpired(null);
  }, [clear, navigate]);

  useEffect(() => {
    let cancelled = false;
    const started = generation.current;
    const stale = () => cancelled || generation.current !== started;
    api<SessionResponse>('GET', '/session', { silent: true })
      .then(({ data }) => {
        if (stale()) return;
        if (data.csrfToken) setCsrfToken(data.csrfToken);
        if (data.state === 'active') {
          setEmail(data.email ?? null);
          setStatus('active');
        } else if (data.state === 'mfa_enrollment') {
          setStatus('mfa_enrollment');
        } else {
          setStatus('anonymous');
        }
      })
      .catch(() => {
        if (!stale()) setStatus('anonymous');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const logout = useCallback(async () => {
    try {
      await api('DELETE', '/session');
    } catch {
      /* the local session is dropped regardless */
    }
    clear();
    navigate('/login', { replace: true });
  }, [clear, navigate]);

  const value = useMemo(
    () => ({ status, email, mfaMethods, setMfaMethods, notice, setNotice, startEnrollment, activate, clear, logout }),
    [status, email, mfaMethods, notice, startEnrollment, activate, clear, logout],
  );
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  const v = useContext(SessionContext);
  if (!v) throw new Error('useSession outside SessionProvider');
  return v;
}
