import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatDate } from '../../components/HistoryList';
import { renderAt, setupApi } from '../../test-utils';

afterEach(() => vi.unstubAllGlobals());

const APP = {
  applicationId: 'meu-app',
  clientAppId: null,
  appUrl: 'https://app.example.com',
  productName: 'Meu App',
  fromAddress: 'no-reply@example.com',
  logoUrl: null,
  products: ['billing'],
  version: 3,
};
const URL_ = '/admin/api/auth/admin/applications/meu-app';

function setup(extra: Parameters<typeof setupApi>[0] = {}) {
  return setupApi({
    [`GET ${URL_}`]: () => ({ status: 200, body: APP, headers: { ETag: '"3"' } }),
    [`GET ${URL_}/history`]: () => ({ status: 200, body: [] }),
    ...extra,
  });
}

describe('applications', () => {
  it('lists applications with a create button', async () => {
    setup({
      'GET /admin/api/auth/admin/applications': () => ({
        status: 200,
        body: [
          { ...APP, source: 'database' },
          { ...APP, applicationId: 'legado', source: 'env', version: null },
        ],
      }),
    });
    const user = userEvent.setup();
    renderAt('/aplicacoes');
    expect(await screen.findByRole('link', { name: 'meu-app' })).toHaveAttribute('href', '/aplicacoes/meu-app');
    expect(screen.queryByRole('link', { name: 'legado' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Nova aplicação' }));
    expect(await screen.findByRole('heading', { name: 'Nova aplicação' })).toBeInTheDocument();
  });

  it('editing an application sends If-Match with the ETag from GET', async () => {
    const { routes, calls } = setup();
    routes[`PATCH ${URL_}`] = () => ({ status: 200, body: { ...APP, productName: 'Novo', version: 4 }, headers: { ETag: '"4"' } });
    const user = userEvent.setup();
    renderAt('/aplicacoes/meu-app');
    const name = await screen.findByLabelText('Nome do produto');
    await user.clear(name);
    await user.type(name, 'Novo');
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(await screen.findByText('Alterações salvas.')).toBeInTheDocument();
    const patch = calls.find((c) => c.key === `PATCH ${URL_}`)!;
    expect(patch.ifMatch).toBe('"3"');
    expect(patch.csrf).toBe('tok');
    expect(patch.body).toEqual({ productName: 'Novo' });
  });

  it('412 shows the conflict message and Recarregar re-fetches and discards edits', async () => {
    const { routes, calls } = setup();
    routes[`PATCH ${URL_}`] = () => ({ status: 412, body: { code: 'PRECONDITION_FAILED' } });
    const user = userEvent.setup();
    renderAt('/aplicacoes/meu-app');
    const name = await screen.findByLabelText('Nome do produto');
    await user.clear(name);
    await user.type(name, 'Editado');
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(
      await screen.findByText('Alguém alterou este registro. Recarregue para ver a versão atual.'),
    ).toBeInTheDocument();
    routes[`GET ${URL_}`] = () => ({ status: 200, body: { ...APP, productName: 'Do servidor', version: 5 }, headers: { ETag: '"5"' } });
    await user.click(screen.getByRole('button', { name: 'Recarregar' }));
    await waitFor(() => expect(screen.getByLabelText('Nome do produto')).toHaveValue('Do servidor'));
    expect(screen.queryByText(/Alguém alterou/)).not.toBeInTheDocument();
    expect(calls.filter((c) => c.key === `GET ${URL_}`)).toHaveLength(2);
  });

  it('email preview renders subject and link for kind verify', async () => {
    const { routes, calls } = setup();
    routes[`POST ${URL_}/email-preview`] = () => ({
      status: 200,
      body: {
        subject: 'Confirme seu e-mail',
        html: '<p>Olá</p><script>alert(1)</script>',
        text: 'Olá',
        link: 'https://app.example.com/verify?token=abc',
        fromAddress: 'no-reply@example.com',
      },
    });
    const user = userEvent.setup();
    renderAt('/aplicacoes/meu-app');
    await screen.findByLabelText('Nome do produto');
    await user.click(screen.getByRole('button', { name: 'Pré-visualizar' }));
    expect(await screen.findByText('Confirme seu e-mail')).toBeInTheDocument();
    expect(screen.getByText('https://app.example.com/verify?token=abc')).toBeInTheDocument();
    const frame = screen.getByTitle('Pré-visualização do e-mail');
    expect(frame).toHaveAttribute('sandbox', '');
    expect(frame).toHaveAttribute('srcdoc', '<p>Olá</p><script>alert(1)</script>');
    expect(calls.find((c) => c.key === `POST ${URL_}/email-preview`)!.body).toEqual({ kind: 'verify' });
  });

  it('email preview sends kind reset when selected', async () => {
    const { routes, calls } = setup();
    routes[`POST ${URL_}/email-preview`] = () => ({
      status: 200,
      body: { subject: 'S', html: '', text: '', link: 'l', fromAddress: 'a@b.c' },
    });
    const user = userEvent.setup();
    renderAt('/aplicacoes/meu-app');
    await screen.findByLabelText('Nome do produto');
    await user.selectOptions(screen.getByLabelText('Tipo de e-mail'), 'reset');
    await user.click(screen.getByRole('button', { name: 'Pré-visualizar' }));
    await screen.findByText('S');
    expect(calls.find((c) => c.key === `POST ${URL_}/email-preview`)!.body.kind).toBe('reset');
  });

  it('history lists author, date and changed fields', async () => {
    const createdAt = '2026-12-10T15:30:00.000Z';
    setup({
      [`GET ${URL_}/history`]: () => ({
        status: 200,
        body: [
          {
            id: 'e1',
            actorId: 'admin-123',
            action: 'application.updated',
            targetType: 'application',
            targetId: 'meu-app',
            createdAt,
            changes: { productName: { from: 'Antigo', to: 'Meu App' }, products: { from: [], to: ['billing'] } },
          },
        ],
      }),
    });
    renderAt('/aplicacoes/meu-app');
    const list = await screen.findByRole('list', { name: 'Histórico de alterações' });
    expect(within(list).getByText('admin-123')).toBeInTheDocument();
    expect(within(list).getByText(formatDate(createdAt))).toBeInTheDocument();
    expect(formatDate(createdAt)).toMatch(/^10\/12\/2026,? 12:30$/);
    expect(within(list).getByText('productName: Antigo → Meu App')).toBeInTheDocument();
    expect(within(list).getByText('products: — → billing')).toBeInTheDocument();
  });

  it('create validates before calling the API and posts on success', async () => {
    const { routes, calls } = setup();
    routes['POST /admin/api/auth/admin/applications'] = () => ({ status: 201, body: { ...APP, applicationId: 'novo-app' }, headers: { ETag: '"1"' } });
    routes['GET /admin/api/auth/admin/applications/novo-app'] = () => ({ status: 200, body: { ...APP, applicationId: 'novo-app' }, headers: { ETag: '"1"' } });
    routes['GET /admin/api/auth/admin/applications/novo-app/history'] = () => ({ status: 200, body: [] });
    const user = userEvent.setup();
    renderAt('/aplicacoes/nova');
    await user.type(await screen.findByLabelText('Identificador'), 'Inválido!');
    await user.type(screen.getByLabelText('URL da aplicação'), 'nao-e-url');
    await user.click(screen.getByRole('button', { name: 'Criar' }));
    expect(await screen.findByText(/Use letras minúsculas/)).toBeInTheDocument();
    expect(screen.getByText(/Informe uma URL válida \(http ou https\)/)).toBeInTheDocument();
    expect(screen.getByText('Informe o nome do produto (1 a 100 caracteres).')).toBeInTheDocument();
    expect(calls.some((c) => c.key.startsWith('POST /admin/api/auth'))).toBe(false);

    await user.clear(screen.getByLabelText('Identificador'));
    await user.type(screen.getByLabelText('Identificador'), 'novo-app');
    await user.clear(screen.getByLabelText('URL da aplicação'));
    await user.type(screen.getByLabelText('URL da aplicação'), 'https://novo.example.com');
    await user.type(screen.getByLabelText('Nome do produto'), 'Novo');
    await user.type(screen.getByLabelText('Remetente dos e-mails'), 'no-reply@example.com');
    await user.type(screen.getByLabelText('Produtos'), 'billing');
    await user.click(screen.getByRole('button', { name: 'Criar' }));
    expect(await screen.findByRole('heading', { name: 'Aplicação novo-app' })).toBeInTheDocument();
    expect(calls.find((c) => c.key === 'POST /admin/api/auth/admin/applications')!.body).toEqual({
      applicationId: 'novo-app',
      appUrl: 'https://novo.example.com',
      productName: 'Novo',
      fromAddress: 'no-reply@example.com',
      products: ['billing'],
    });
  });

  it('a 400 from the server shows a general message', async () => {
    const { routes } = setup();
    routes[`PATCH ${URL_}`] = () => ({ status: 400, body: { code: 'INVALID_APPLICATION_CONFIG', details: ['x'] } });
    const user = userEvent.setup();
    renderAt('/aplicacoes/meu-app');
    const name = await screen.findByLabelText('Nome do produto');
    await user.type(name, 'x');
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(await screen.findByText('Dados inválidos. Revise os campos e tente novamente.')).toBeInTheDocument();
  });
});
