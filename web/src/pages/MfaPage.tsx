import { useState, type FormEvent } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { ApiError, api } from '../api';
import { EXPIRED_MESSAGE, useSession } from '../session';

const METHOD_LABELS: Record<string, string> = {
  TOTP: 'Aplicativo autenticador',
  EMAIL: 'Código por e-mail',
  RECOVERY: 'Código de recuperação',
};

export function MfaPage() {
  const navigate = useNavigate();
  const { mfaMethods, activate, clear, setNotice } = useSession();
  const [method, setMethod] = useState(mfaMethods?.includes('TOTP') ? 'TOTP' : (mfaMethods?.[0] ?? 'TOTP'));
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!mfaMethods) return <Navigate to="/login" replace />;

  async function onSubmit(ev: FormEvent) {
    ev.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const { data } = await api<{ email: string; csrfToken: string }>('POST', '/session/mfa', {
        body: { code: code.trim(), method },
      });
      activate(data.email, data.csrfToken);
      navigate('/aplicacoes', { replace: true });
    } catch (e) {
      const apiErr = e instanceof ApiError ? e : null;
      if (apiErr?.code === 'MFA_EXPIRED') {
        setNotice(EXPIRED_MESSAGE);
        clear();
        navigate('/login', { replace: true });
        return;
      }
      if (apiErr?.code === 'NOT_ADMIN') setError('Acesso restrito a administradores.');
      else if (apiErr?.code === 'INVALID_CODE') setError('Código inválido.');
      else if (apiErr?.status === 429) setError('Muitas tentativas. Aguarde e tente novamente.');
      else setError('Não foi possível verificar o código. Tente novamente.');
      setBusy(false);
    }
  }

  return (
    <main className="auth-card">
      <h1>Verificação em duas etapas</h1>
      <form onSubmit={onSubmit}>
        <fieldset>
          <legend>Método</legend>
          {mfaMethods.map((m) => (
            <label key={m} className="inline">
              <input type="radio" name="method" value={m} checked={method === m} onChange={() => setMethod(m)} />
              {METHOD_LABELS[m] ?? m}
            </label>
          ))}
        </fieldset>
        <label>
          Código
          <input value={code} onChange={(e) => setCode(e.target.value)} required inputMode="numeric" autoComplete="one-time-code" />
        </label>
        {error && <p role="alert" className="error">{error}</p>}
        <button type="submit" disabled={busy}>Verificar</button>
      </form>
    </main>
  );
}
