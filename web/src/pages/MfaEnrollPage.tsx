import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { api } from '../api';
import { useSession } from '../session';

export function MfaEnrollPage() {
  const navigate = useNavigate();
  const { status, clear } = useSession();
  const [qr, setQr] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const started = useRef(false);
  const enrolling = status === 'mfa_enrollment';

  useEffect(() => {
    if (!enrolling || started.current) return;
    started.current = true;
    api<{ qrCodeUrl: string }>('POST', '/session/mfa-setup')
      .then(({ data }) => setQr(data.qrCodeUrl))
      .catch(() => setError('Não foi possível gerar o QR code. Entre novamente.'));
  }, [enrolling]);

  if (status === 'loading') return <p className="center">Carregando…</p>;
  if (!enrolling && !codes) return <Navigate to="/login" replace />;

  async function onSubmit(ev: FormEvent) {
    ev.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const { data } = await api<{ recoveryCodes: string[] }>('POST', '/session/mfa-setup/verify', {
        body: { code: code.trim() },
      });
      setCodes(data.recoveryCodes);
      clear(); // the server destroys the session after enrollment
    } catch {
      setError('Código inválido. Tente novamente.');
      setBusy(false);
    }
  }

  if (codes) {
    return (
      <main className="auth-card">
        <h1>Códigos de recuperação</h1>
        <p>Guarde estes códigos em local seguro. Eles não serão exibidos novamente.</p>
        <ul className="recovery-codes">
          {codes.map((c) => (
            <li key={c}><code>{c}</code></li>
          ))}
        </ul>
        <button type="button" onClick={() => navigate('/login', { replace: true })}>Entrar novamente</button>
      </main>
    );
  }

  return (
    <main className="auth-card">
      <h1>Ativar verificação em duas etapas</h1>
      <p>Leia o QR code com um aplicativo autenticador e informe o código gerado.</p>
      {qr && <img src={qr} alt="QR code para o aplicativo autenticador" width={200} height={200} />}
      <form onSubmit={onSubmit}>
        <label>
          Código
          <input value={code} onChange={(e) => setCode(e.target.value)} required inputMode="numeric" autoComplete="one-time-code" />
        </label>
        {error && <p role="alert" className="error">{error}</p>}
        <button type="submit" disabled={busy || !qr}>Ativar</button>
      </form>
    </main>
  );
}
