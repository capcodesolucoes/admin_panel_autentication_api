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
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);

  if (!mfaMethods) return <Navigate to="/login" replace />;

  function backToLogin() {
    setNotice(EXPIRED_MESSAGE);
    clear();
    navigate('/login', { replace: true });
  }

  async function sendEmailCode() {
    setError(null);
    setInfo(null);
    setSending(true);
    try {
      await api('POST', '/session/mfa/email-code');
      setInfo('Código enviado para o seu e-mail.');
    } catch (e) {
      const apiErr = e instanceof ApiError ? e : null;
      if (apiErr?.code === 'MFA_EXPIRED') return backToLogin();
      if (apiErr?.status === 429) setError('Aguarde um minuto antes de pedir outro código.');
      else setError('Não foi possível enviar o código. Tente novamente.');
    } finally {
      setSending(false);
    }
  }

  async function onSubmit(ev: FormEvent) {
    ev.preventDefault();
    setError(null);
    setInfo(null);
    setBusy(true);
    try {
      const { data } = await api<{ email: string; csrfToken: string }>('POST', '/session/mfa', {
        body: { code: code.trim(), method },
      });
      activate(data.email, data.csrfToken);
      navigate('/aplicacoes', { replace: true });
    } catch (e) {
      const apiErr = e instanceof ApiError ? e : null;
      if (apiErr?.code === 'MFA_EXPIRED') return backToLogin();
      if (apiErr?.code === 'NOT_ADMIN') setError('Acesso restrito a administradores.');
      else if (apiErr?.code === 'USER_INACTIVE') setError('Usuário inativo.');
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
        {method === 'EMAIL' && (
          <button type="button" onClick={sendEmailCode} disabled={sending}>
            Enviar código por e-mail
          </button>
        )}
        {info && <p className="notice">{info}</p>}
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
