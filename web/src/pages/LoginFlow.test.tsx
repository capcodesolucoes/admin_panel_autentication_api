import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { setCsrfToken, setOnSessionExpired } from '../api';

type Handler = (body: any) => { status: number; body?: unknown };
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
      const r = h ? h(body) : { status: 404, body: { code: 'NOT_FOUND' } };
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
  ])('maps %i to its message', async (status, code, message) => {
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
});
