import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderAt, setupApi } from '../../test-utils';

afterEach(() => vi.unstubAllGlobals());

const PRODUCT = { productId: 'billing', audience: 'billing-api', name: 'Cobrança', termsVersion: 'v1', version: 2 };
const URL_ = '/admin/api/auth/admin/products/billing';

describe('products', () => {
  it('lists products', async () => {
    setupApi({
      'GET /admin/api/auth/admin/products': () => ({
        status: 200,
        body: [{ ...PRODUCT, source: 'database' }],
      }),
    });
    renderAt('/produtos');
    expect(await screen.findByRole('link', { name: 'billing' })).toHaveAttribute('href', '/produtos/billing');
    expect(screen.getByRole('button', { name: 'Novo produto' })).toBeInTheDocument();
  });

  it('product create rejects empty audience before calling the API', async () => {
    const { calls } = setupApi();
    const user = userEvent.setup();
    renderAt('/produtos/novo');
    await user.type(await screen.findByLabelText('Identificador'), 'billing');
    await user.type(screen.getByLabelText('Nome'), 'Cobrança');
    await user.click(screen.getByRole('button', { name: 'Criar' }));
    expect(
      await screen.findByText('Informe a audiência (1 a 255 caracteres, sem espaços nas pontas).'),
    ).toBeInTheDocument();
    expect(calls.some((c) => c.key.startsWith('POST /admin/api/auth'))).toBe(false);
  });

  it('create posts the product and opens it', async () => {
    const { routes, calls } = setupApi();
    routes['POST /admin/api/auth/admin/products'] = () => ({ status: 201, body: PRODUCT, headers: { ETag: '"1"' } });
    routes[`GET ${URL_}`] = () => ({ status: 200, body: PRODUCT, headers: { ETag: '"1"' } });
    routes[`GET ${URL_}/history`] = () => ({ status: 200, body: [] });
    const user = userEvent.setup();
    renderAt('/produtos/novo');
    await user.type(await screen.findByLabelText('Identificador'), 'billing');
    await user.type(screen.getByLabelText('Nome'), 'Cobrança');
    await user.type(screen.getByLabelText('Audiência'), 'billing-api');
    await user.click(screen.getByRole('button', { name: 'Criar' }));
    expect(await screen.findByRole('heading', { name: 'Produto billing' })).toBeInTheDocument();
    expect(calls.find((c) => c.key === 'POST /admin/api/auth/admin/products')!.body).toEqual({
      productId: 'billing',
      audience: 'billing-api',
      name: 'Cobrança',
    });
  });

  it('edit sends If-Match, clears termsVersion with null, and 412 shows the conflict notice', async () => {
    const { routes, calls } = setupApi();
    routes[`GET ${URL_}`] = () => ({ status: 200, body: PRODUCT, headers: { ETag: '"2"' } });
    routes[`GET ${URL_}/history`] = () => ({ status: 200, body: [] });
    routes[`PATCH ${URL_}`] = () => ({ status: 412, body: { code: 'PRECONDITION_FAILED' } });
    const user = userEvent.setup();
    renderAt('/produtos/billing');
    await user.clear(await screen.findByLabelText('Versão dos termos'));
    await user.click(screen.getByRole('button', { name: 'Salvar' }));
    expect(
      await screen.findByText('Alguém alterou este registro. Recarregue para ver a versão atual.'),
    ).toBeInTheDocument();
    const patch = calls.find((c) => c.key === `PATCH ${URL_}`)!;
    expect(patch.ifMatch).toBe('"2"');
    expect(patch.body).toEqual({ termsVersion: null });
  });
});
