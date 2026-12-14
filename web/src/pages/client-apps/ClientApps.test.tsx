import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderAt, setupApi } from '../../test-utils';

afterEach(() => vi.unstubAllGlobals());

const SECRET = 's3cr3t-value-123';
const DETAIL = {
  id: 'ca1',
  name: 'Meu cliente',
  clientId: 'cid-1',
  redirectUrls: ['https://a.example.com/cb'],
  grantTypes: ['authorization_code'],
  scopes: ['openid'],
  tokenEndpointAuth: 'client_secret_basic',
  serviceAudience: null,
  isActive: true,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  version: 2,
};

describe('client apps', () => {
  it('lists clients with a create button', async () => {
    setupApi({
      'GET /admin/api/auth/client-apps': () => ({ status: 200, body: [{ ...DETAIL, isActive: true }] }),
    });
    const user = userEvent.setup();
    renderAt('/clientes-oauth');
    expect(await screen.findByRole('link', { name: 'Meu cliente' })).toHaveAttribute('href', '/clientes-oauth/ca1');
    expect(screen.getByText('cid-1')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Novo cliente' }));
    expect(await screen.findByRole('heading', { name: 'Novo cliente' })).toBeInTheDocument();
  });

  it('creating a confidential client shows the secret once; after closing the dialog it is not in the DOM', async () => {
    const { routes, calls } = setupApi({
      'POST /admin/api/auth/client-apps': () => ({ status: 201, body: { ...DETAIL, clientSecret: SECRET } }),
    });
    routes['GET /admin/api/auth/client-apps/ca1'] = () => ({ status: 200, body: DETAIL, headers: { ETag: '"2"' } });
    routes['GET /admin/api/auth/client-apps/ca1/history'] = () => ({ status: 200, body: [] });
    const user = userEvent.setup();
    renderAt('/clientes-oauth/novo');
    await user.type(await screen.findByLabelText('Nome'), 'Meu cliente');
    await user.type(screen.getByLabelText('URLs de redirecionamento'), 'https://a.example.com/cb');
    await user.click(screen.getByRole('button', { name: 'Criar' }));

    expect(await screen.findByText(SECRET)).toBeInTheDocument();
    expect(screen.getByText('Copie o segredo agora. Ele não será exibido novamente.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copiar' })).toBeInTheDocument();
    const post = calls.find((c) => c.key === 'POST /admin/api/auth/client-apps')!;
    expect(post.body).toEqual({
      name: 'Meu cliente',
      redirectUrls: ['https://a.example.com/cb'],
      grantTypes: ['authorization_code'],
      tokenEndpointAuth: 'client_secret_basic',
    });

    await user.click(screen.getByRole('button', { name: 'Entendi' }));
    expect(await screen.findByRole('heading', { name: 'Cliente Meu cliente' })).toBeInTheDocument();
    expect(screen.queryByText(SECRET)).not.toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain(SECRET);
    expect(JSON.stringify({ ...sessionStorage, ...localStorage })).not.toContain(SECRET);
  });

  it('client_credentials client requires serviceAudience', async () => {
    const { calls } = setupApi();
    const user = userEvent.setup();
    renderAt('/clientes-oauth/novo');
    await user.type(await screen.findByLabelText('Nome'), 'Servico');
    await user.click(screen.getByLabelText('client_credentials'));
    await user.click(screen.getByRole('button', { name: 'Criar' }));
    expect(await screen.findByText('Informe a audiência do serviço.')).toBeInTheDocument();
    expect(calls.some((c) => c.key.startsWith('POST'))).toBe(false);
  });

  it('editing sends If-Match with the ETag and shows history', async () => {
    const { routes, calls } = setupApi({
      'GET /admin/api/auth/client-apps/ca1': () => ({ status: 200, body: DETAIL, headers: { ETag: '"2"' } }),
      'GET /admin/api/auth/client-apps/ca1/history': () => ({
        status: 200,
        body: [{ id: 'e1', actorId: 'adm', action: 'update', changes: { name: { from: 'A', to: 'B' } }, createdAt: '2026-01-02T00:00:00Z' }],
      }),
    });
    routes['PATCH /admin/api/auth/client-apps/ca1'] = () => ({
      status: 200,
      body: { ...DETAIL, name: 'Novo', version: 3 },
      headers: { ETag: '"3"' },
    });
    const user = userEvent.setup();
    renderAt('/clientes-oauth/ca1');
    const name = await screen.findByLabelText('Nome');
    expect(await screen.findByText(/name: A → B/)).toBeInTheDocument();
    await user.clear(name);
    await user.type(name, 'Novo');
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(await screen.findByText('Alterações salvas.')).toBeInTheDocument();
    const patch = calls.find((c) => c.key === 'PATCH /admin/api/auth/client-apps/ca1')!;
    expect(patch.ifMatch).toBe('"2"');
    expect(patch.body).toEqual({ name: 'Novo' });
    await waitFor(() => expect(screen.getByLabelText('Nome')).toHaveValue('Novo'));
  });

  it('a second submit while the secret dialog is open makes no second POST and focus goes to Copiar', async () => {
    const { calls } = setupApi({
      'POST /admin/api/auth/client-apps': () => ({ status: 201, body: { ...DETAIL, clientSecret: SECRET } }),
    });
    const user = userEvent.setup();
    renderAt('/clientes-oauth/novo');
    await user.type(await screen.findByLabelText('Nome'), 'Meu cliente');
    await user.type(screen.getByLabelText('URLs de redirecionamento'), 'https://a.example.com/cb');
    await user.click(screen.getByRole('button', { name: 'Criar' }));
    await screen.findByText(SECRET);
    expect(screen.getByRole('button', { name: 'Copiar' })).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Criar' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Criar' }));
    fireEvent.submit(screen.getByRole('button', { name: 'Criar' }).closest('form')!);
    expect(calls.filter((c) => c.key === 'POST /admin/api/auth/client-apps')).toHaveLength(1);
    expect(screen.getByText(SECRET)).toBeInTheDocument();
  });

  it('pressing Escape keeps the secret dialog open', async () => {
    setupApi({
      'POST /admin/api/auth/client-apps': () => ({ status: 201, body: { ...DETAIL, clientSecret: SECRET } }),
    });
    const user = userEvent.setup();
    renderAt('/clientes-oauth/novo');
    await user.type(await screen.findByLabelText('Nome'), 'Meu cliente');
    await user.type(screen.getByLabelText('URLs de redirecionamento'), 'https://a.example.com/cb');
    await user.click(screen.getByRole('button', { name: 'Criar' }));
    await screen.findByText(SECRET);
    await user.keyboard('{Escape}');
    expect(screen.getByText(SECRET)).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('a failed create leaves no secret and no dialog', async () => {
    setupApi({ 'POST /admin/api/auth/client-apps': () => ({ status: 400, body: { code: 'BAD' } }) });
    const user = userEvent.setup();
    renderAt('/clientes-oauth/novo');
    await user.type(await screen.findByLabelText('Nome'), 'Meu cliente');
    await user.type(screen.getByLabelText('URLs de redirecionamento'), 'https://a.example.com/cb');
    await user.click(screen.getByRole('button', { name: 'Criar' }));
    expect(await screen.findByText('Dados inválidos. Revise os campos e tente novamente.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('412 on edit shows the conflict notice', async () => {
    setupApi({
      'GET /admin/api/auth/client-apps/ca1': () => ({ status: 200, body: DETAIL, headers: { ETag: '"2"' } }),
      'GET /admin/api/auth/client-apps/ca1/history': () => ({ status: 200, body: [] }),
      'PATCH /admin/api/auth/client-apps/ca1': () => ({ status: 412, body: { code: 'PRECONDITION_FAILED' } }),
    });
    const user = userEvent.setup();
    renderAt('/clientes-oauth/ca1');
    const name = await screen.findByLabelText('Nome');
    await user.clear(name);
    await user.type(name, 'Xyz');
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(await screen.findByText('Alguém alterou este registro. Recarregue para ver a versão atual.')).toBeInTheDocument();
  });
});
