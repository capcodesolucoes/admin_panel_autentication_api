import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { ApiError, api } from '../api';
import { useSession } from '../session';

const LOGIN_ERRORS: Record<string, string> = {
  INVALID_CREDENTIALS: 'E-mail ou senha inválidos.',
  NOT_ADMIN: 'Acesso restrito a administradores.',
  ACCOUNT_LOCKED: 'Conta bloqueada temporariamente. Tente mais tarde.',
  RATE_LIMITED: 'Muitas tentativas. Aguarde e tente novamente.',
  EMAIL_NOT_VERIFIED: 'Confirme seu e-mail antes de entrar.',
  USER_INACTIVE: 'Usuário inativo.',
};

export function loginErrorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    if (LOGIN_ERRORS[e.code]) return LOGIN_ERRORS[e.code]!;
    if (e.status === 423) return LOGIN_ERRORS.ACCOUNT_LOCKED!;
    if (e.status === 429) return LOGIN_ERRORS.RATE_LIMITED!;
  }
  return 'Não foi possível entrar. Tente novamente.';
}

type LoginResponse =
  | { state: 'mfa_required'; methods: string[] }
  | { state: 'mfa_enrollment'; csrfToken: string };

export function LoginPage() {
  const navigate = useNavigate();
  const { status, setMfaMethods, startEnrollment, notice, setNotice } = useSession();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(ev: FormEvent) {
    ev.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const { data } = await api<LoginResponse>('POST', '/session/login', { body: { email, password } });
      if (data.state === 'mfa_required') {
        setMfaMethods(data.methods);
        navigate('/login/mfa');
      } else {
        startEnrollment(data.csrfToken);
        navigate('/mfa/ativar');
      }
    } catch (e) {
      setError(loginErrorMessage(e));
      setBusy(false);
    }
  }

  return (
    <main className="auth-card">
      <h1>Painel administrativo</h1>
      {notice && <p className="notice">{notice}</p>}
      <form onSubmit={onSubmit}>
        <label>
          E-mail
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="username" />
        </label>
        <label>
          Senha
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="current-password" />
        </label>
        {error && <p role="alert" className="error">{error}</p>}
        <button type="submit" disabled={busy || status === 'loading'}>Entrar</button>
      </form>
    </main>
  );
}
