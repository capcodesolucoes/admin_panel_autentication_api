import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { setCsrfToken, setOnSessionExpired } from '../api';
import { SessionProvider, useSession } from '../session';

type Result = { status: number; body?: unknown };
type Handler = (body: any) => Result | Promise<Result>;
let routes: Record<string, Handler>;
let calls: { key: string; body: any; csrf: string | null }[];

function mockFetch() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: any = {}) => {
      const key = `${init.method ?? 'GET'} ${url}`;
      const body = init.body ? JSON.parse(init.body) : undefined;
      calls.push({ key, body, csrf: init.headers?.['X-CSRF-Token'] ?? null });
      const h = routes[key];
      const r = h ? await h(body) : { status: 404, body: { code: 'NOT_FOUND' } };
      return new Response(r.status === 204 ? null : JSON.stringify(r.body ?? {}), {
        status: r.status,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  calls = [];
  routes = { 'GET /admin/api/session': () => ({ status: 401, body: { code: 'SESSION_EXPIRED' } }) };
  setCsrfToken(null);
  setOnSessionExpired(null);
  mockFetch();
});
afterEach(() => vi.unstubAllGlobals());

async function fillLogin(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByLabelText('E-mail'), 'a@b.com');
  await user.type(screen.getByLabelText('Senha'), 'secret');
  await user.click(screen.getByRole('button', { name: 'Entrar' }));
}

describe('login flow', () => {
  it('login with mfa_required navigates to the code screen', async () => {
    routes['POST /admin/api/session/login'] = () => ({
      status: 200,
      body: { state: 'mfa_required', methods: ['TOTP', 'EMAIL', 'RECOVERY'] },
    });
    routes['POST /admin/api/session/mfa'] = () => ({
      status: 200,
      body: { state: 'active', email: 'a@b.com', csrfToken: 'tok' },
    });
    const user = userEvent.setup();
    renderAt('/login');
    await fillLogin(user);
    expect(await screen.findByRole('heading', { name: 'Verificação em duas etapas' })).toBeInTheDocument();
    expect(screen.getByLabelText('Aplicativo autenticador')).toBeChecked();
    expect(screen.getByLabelText('Código por e-mail')).not.toBeChecked();

    await user.type(screen.getByLabelText('Código'), '123456');
    await user.click(screen.getByRole('button', { name: 'Verificar' }));
    expect(await screen.findByText('a@b.com')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Aplicações' })).toBeInTheDocument();
    expect(calls.find((c) => c.key === 'POST /admin/api/session/mfa')!.body).toEqual({
      code: '123456',
      method: 'TOTP',
    });
  });

  it('NOT_ADMIN shows "Acesso restrito a administradores."', async () => {
    routes['POST /admin/api/session/login'] = () => ({ status: 403, body: { code: 'NOT_ADMIN' } });
    const user = userEvent.setup();
    renderAt('/login');
    await fillLogin(user);
    expect(await screen.findByText('Acesso restrito a administradores.')).toBeInTheDocument();
  });

  it.each([
    [401, 'INVALID_CREDENTIALS', 'E-mail ou senha inválidos.'],
    [423, 'ACCOUNT_LOCKED', 'Conta bloqueada temporariamente. Tente mais tarde.'],
    [429, 'RATE_LIMITED', 'Muitas tentativas. Aguarde e tente novamente.'],
    [429, 'ACCOUNT_LOCKED', 'Conta bloqueada temporariamente. Tente mais tarde.'],
    [403, 'EMAIL_NOT_VERIFIED', 'Confirme seu e-mail antes de entrar.'],
    [403, 'USER_INACTIVE', 'Usuário inativo.'],
  ])('maps %i %s to its message', async (status, code, message) => {
    routes['POST /admin/api/session/login'] = () => ({ status, body: { code } });
    const user = userEvent.setup();
    renderAt('/login');
    await fillLogin(user);
    expect(await screen.findByText(message)).toBeInTheDocument();
  });

  it('mfa_enrollment shows the QR code and, after verify, lists the 10 recovery codes once', async () => {
    const codes = Array.from({ length: 10 }, (_, i) => `rec-code-${i}`);
    routes['POST /admin/api/session/login'] = () => ({
      status: 200,
      body: { state: 'mfa_enrollment', csrfToken: 'enr-tok' },
    });
    routes['POST /admin/api/session/mfa-setup'] = () => ({
      status: 200,
      body: { qrCodeUrl: 'data:image/png;base64,AAAA' },
    });
    routes['POST /admin/api/session/mfa-setup/verify'] = () => ({
      status: 200,
      body: { recoveryCodes: codes },
    });
    const user = userEvent.setup();
    renderAt('/login');
    await fillLogin(user);
    const img = await screen.findByAltText('QR code para o aplicativo autenticador');
    expect(img).toHaveAttribute('src', 'data:image/png;base64,AAAA');
    expect(calls.find((c) => c.key === 'POST /admin/api/session/mfa-setup')!.csrf).toBe('enr-tok');

    await user.type(screen.getByLabelText('Código'), '654321');
    await user.click(screen.getByRole('button', { name: 'Ativar' }));
    expect(
      await screen.findByText('Guarde estes códigos em local seguro. Eles não serão exibidos novamente.'),
    ).toBeInTheDocument();
    for (const c of codes) expect(screen.getByText(c)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Entrar novamente' }));
    expect(await screen.findByRole('button', { name: 'Entrar' })).toBeInTheDocument();
    expect(screen.queryByText('rec-code-0')).not.toBeInTheDocument();
  });

  it('redirects to /login when the session is not active', async () => {
    renderAt('/aplicacoes');
    expect(await screen.findByRole('button', { name: 'Entrar' })).toBeInTheDocument();
  });

  it('shows the Shell with menu and logs out with DELETE', async () => {
    routes['GET /admin/api/session'] = () => ({
      status: 200,
      body: { state: 'active', email: 'root@x.com', csrfToken: 'tok' },
    });
    routes['DELETE /admin/api/session'] = () => ({ status: 204 });
    const user = userEvent.setup();
    renderAt('/produtos');
    expect(await screen.findByText('root@x.com')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Produtos' })).toBeInTheDocument();
    for (const n of ['Aplicações', 'Produtos', 'Clientes OAuth', 'Administradores'])
      expect(screen.getByRole('link', { name: n })).toBeInTheDocument();
    expect(screen.getAllByText('em breve').length).toBeGreaterThan(0);
    await user.click(screen.getByRole('button', { name: 'Sair' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Entrar' })).toBeInTheDocument());
    expect(calls.find((c) => c.key === 'DELETE /admin/api/session')!.csrf).toBe('tok');
  });

  it('shows the expiry message on /login when a session expires mid-use', async () => {
    routes['GET /admin/api/session'] = () => ({
      status: 200,
      body: { state: 'active', email: 'root@x.com', csrfToken: 'tok' },
    });
    renderAt('/aplicacoes');
    await screen.findByText('root@x.com');
    routes['GET /admin/api/auth/applications'] = () => ({ status: 401, body: { code: 'SESSION_EXPIRED' } });
    const { api } = await import('../api');
    await act(async () => {
      await expect(api('GET', '/auth/applications')).rejects.toBeTruthy();
    });
    expect(await screen.findByText('Sua sessão expirou. Entre novamente.')).toBeInTheDocument();
  });

  it('disables the login submit while the bootstrap is pending', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    routes['GET /admin/api/session'] = async () => {
      await gate;
      return { status: 401, body: { code: 'SESSION_EXPIRED' } };
    };
    renderAt('/login');
    expect(await screen.findByRole('button', { name: 'Entrar' })).toBeDisabled();
    await act(async () => release());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Entrar' })).toBeEnabled());
  });

  it('a late bootstrap 401 does not override mfa_enrollment', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    routes['GET /admin/api/session'] = async () => {
      await gate;
      return { status: 401, body: { code: 'SESSION_EXPIRED' } };
    };
    function Probe() {
      const { status, startEnrollment } = useSession();
      return (
        <>
          <span data-testid="status">{status}</span>
          <button onClick={() => startEnrollment('t')}>go</button>
        </>
      );
    }
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <SessionProvider>
          <Probe />
        </SessionProvider>
      </MemoryRouter>,
    );
    await user.click(screen.getByRole('button', { name: 'go' }));
    expect(screen.getByTestId('status')).toHaveTextContent('mfa_enrollment');
    await act(async () => release());
    expect(screen.getByTestId('status')).toHaveTextContent('mfa_enrollment');
  });
});

describe('enrollment errors', () => {
  async function toVerify(verify: Handler) {
    routes['POST /admin/api/session/login'] = () => ({
      status: 200,
      body: { state: 'mfa_enrollment', csrfToken: 'enr-tok' },
    });
    routes['POST /admin/api/session/mfa-setup'] = () => ({
      status: 200,
      body: { qrCodeUrl: 'data:image/png;base64,AAAA' },
    });
    routes['POST /admin/api/session/mfa-setup/verify'] = verify;
    const user = userEvent.setup();
    renderAt('/login');
    await fillLogin(user);
    await screen.findByAltText('QR code para o aplicativo autenticador');
    await user.type(screen.getByLabelText('Código'), '111111');
    await user.click(screen.getByRole('button', { name: 'Ativar' }));
  }

  it.each([
    [401, 'INVALID_CODE', 'Código inválido.'],
    [429, 'RATE_LIMITED', 'Muitas tentativas. Aguarde e tente novamente.'],
    [429, 'WHATEVER', 'Muitas tentativas. Aguarde e tente novamente.'],
    [500, 'UPSTREAM_ERROR', 'Não foi possível concluir. Tente novamente.'],
  ])('verify %i %s shows its message', async (status, code, message) => {
    await toVerify(() => ({ status, body: { code } }));
    expect(await screen.findByText(message)).toBeInTheDocument();
  });

  it('verify SESSION_EXPIRED goes to the login with the expiry message', async () => {
    await toVerify(() => ({ status: 401, body: { code: 'SESSION_EXPIRED' } }));
    expect(await screen.findByText('Sua sessão expirou. Entre novamente.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Entrar' })).toBeInTheDocument();
  });

  it('retries the QR setup after a failure', async () => {
    routes['POST /admin/api/session/login'] = () => ({
      status: 200,
      body: { state: 'mfa_enrollment', csrfToken: 'enr-tok' },
    });
    let n = 0;
    routes['POST /admin/api/session/mfa-setup'] = () =>
      ++n === 1
        ? { status: 502, body: { code: 'UPSTREAM_ERROR' } }
        : { status: 200, body: { qrCodeUrl: 'data:image/png;base64,BBBB' } };
    const user = userEvent.setup();
    renderAt('/login');
    await fillLogin(user);
    await user.click(await screen.findByRole('button', { name: 'Tentar novamente' }));
    expect(await screen.findByAltText('QR code para o aplicativo autenticador')).toHaveAttribute(
      'src',
      'data:image/png;base64,BBBB',
    );
    expect(screen.queryByRole('button', { name: 'Tentar novamente' })).not.toBeInTheDocument();
  });
});

describe('MFA code screen', () => {
  async function toMfa(methods: string[]) {
    routes['POST /admin/api/session/login'] = () => ({ status: 200, body: { state: 'mfa_required', methods } });
    const user = userEvent.setup();
    renderAt('/login');
    await fillLogin(user);
    await screen.findByRole('heading', { name: 'Verificação em duas etapas' });
    return user;
  }

  it('a wrong code shows "Código inválido." and stays on the screen', async () => {
    routes['POST /admin/api/session/mfa'] = () => ({ status: 401, body: { code: 'INVALID_CODE' } });
    const user = await toMfa(['TOTP']);
    await user.type(screen.getByLabelText('Código'), '000000');
    await user.click(screen.getByRole('button', { name: 'Verificar' }));
    expect(await screen.findByText('Código inválido.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Verificação em duas etapas' })).toBeInTheDocument();
  });

  it('MFA_EXPIRED goes back to the login with a message', async () => {
    routes['POST /admin/api/session/mfa'] = () => ({ status: 401, body: { code: 'MFA_EXPIRED' } });
    const user = await toMfa(['TOTP']);
    await user.type(screen.getByLabelText('Código'), '123456');
    await user.click(screen.getByRole('button', { name: 'Verificar' }));
    expect(await screen.findByText('Sua sessão expirou. Entre novamente.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Entrar' })).toBeInTheDocument();
  });

  it('the e-mail button appears only when EMAIL is selected and sends the code', async () => {
    routes['POST /admin/api/session/mfa/email-code'] = () => ({ status: 200, body: { sent: true } });
    const user = await toMfa(['TOTP', 'EMAIL']);
    expect(screen.queryByRole('button', { name: 'Enviar código por e-mail' })).not.toBeInTheDocument();
    await user.click(screen.getByLabelText('Código por e-mail'));
    await user.click(screen.getByRole('button', { name: 'Enviar código por e-mail' }));
    expect(await screen.findByText('Código enviado para o seu e-mail.')).toBeInTheDocument();
    const call = calls.find((c) => c.key === 'POST /admin/api/session/mfa/email-code')!;
    expect(call).toBeDefined();
    expect(calls.some((c) => c.key === 'POST /admin/api/session/mfa')).toBe(false);
  });

  it('selects EMAIL by default when it is the only code method and the code is then verified with EMAIL', async () => {
    routes['POST /admin/api/session/mfa/email-code'] = () => ({ status: 200, body: { sent: true } });
    routes['POST /admin/api/session/mfa'] = () => ({ status: 200, body: { state: 'active', email: 'a@b.com', csrfToken: 't' } });
    const user = await toMfa(['EMAIL', 'RECOVERY']);
    await user.click(screen.getByRole('button', { name: 'Enviar código por e-mail' }));
    await screen.findByText('Código enviado para o seu e-mail.');
    await user.type(screen.getByLabelText('Código'), '123456');
    await user.click(screen.getByRole('button', { name: 'Verificar' }));
    await screen.findByText('a@b.com');
    expect(calls.find((c) => c.key === 'POST /admin/api/session/mfa')!.body).toEqual({ code: '123456', method: 'EMAIL' });
  });

  it.each([
    [429, 'RATE_LIMITED', 'Aguarde um minuto antes de pedir outro código.'],
    [502, 'UPSTREAM_ERROR', 'Não foi possível enviar o código. Tente novamente.'],
  ])('e-mail send %i %s shows its message', async (status, code, message) => {
    routes['POST /admin/api/session/mfa/email-code'] = () => ({ status, body: { code } });
    const user = await toMfa(['EMAIL']);
    await user.click(screen.getByRole('button', { name: 'Enviar código por e-mail' }));
    expect(await screen.findByText(message)).toBeInTheDocument();
  });

  it('e-mail send MFA_EXPIRED goes back to the login', async () => {
    routes['POST /admin/api/session/mfa/email-code'] = () => ({ status: 401, body: { code: 'MFA_EXPIRED' } });
    const user = await toMfa(['EMAIL']);
    await user.click(screen.getByRole('button', { name: 'Enviar código por e-mail' }));
    expect(await screen.findByText('Sua sessão expirou. Entre novamente.')).toBeInTheDocument();
  });
});
