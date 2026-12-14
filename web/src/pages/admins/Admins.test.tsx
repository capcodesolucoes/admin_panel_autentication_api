import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderAt, setupApi } from '../../test-utils';

afterEach(() => vi.unstubAllGlobals());

const ADMIN = { id: 'u1', name: 'Ana Admin', email: 'ana@x.com', role: 'ADMIN', status: 'ACTIVE', createdAt: '2026-01-01T12:00:00Z' };
const OTHER = { id: 'u2', name: 'Beto', email: 'beto@x.com', role: 'USER', status: 'ACTIVE', createdAt: '2026-02-01T12:00:00Z' };
const page = (data: unknown[]) => ({ status: 200, body: { data, total: data.length, page: 1, limit: 20, totalPages: 1 } });

describe('admins', () => {
  it('admins page lists ADMIN users and promotes a user found by e-mail', async () => {
    let admins = [ADMIN];
    const { routes, calls } = setupApi({
      'GET /admin/api/auth/users?role=ADMIN': () => page(admins),
      'GET /admin/api/auth/users?search=beto%40x.com': () => page([OTHER]),
    });
    routes['PATCH /admin/api/auth/users/u2'] = () => {
      admins = [ADMIN, { ...OTHER, role: 'ADMIN' }];
      return { status: 200, body: { ...OTHER, role: 'ADMIN' } };
    };
    const user = userEvent.setup();
    renderAt('/administradores');
    expect(await screen.findByText('ana@x.com')).toBeInTheDocument();
    expect(screen.getByText('Ana Admin')).toBeInTheDocument();

    await user.type(screen.getByLabelText('Buscar por e-mail'), 'beto@x.com');
    await user.click(screen.getByRole('button', { name: 'Buscar' }));
    const result = await screen.findByRole('region', { name: 'Resultado da busca' });
    await user.click(within(result).getByRole('button', { name: 'Tornar administrador' }));

    expect(await screen.findByText('beto@x.com')).toBeInTheDocument();
    const patch = calls.find((c) => c.key === 'PATCH /admin/api/auth/users/u2')!;
    expect(patch.body).toEqual({ role: 'ADMIN' });
    expect(patch.csrf).toBe('tok');
  });

  it('removing access asks for confirmation before sending PATCH', async () => {
    const { routes, calls } = setupApi({
      'GET /admin/api/auth/users?role=ADMIN': () => page([ADMIN]),
    });
    routes['PATCH /admin/api/auth/users/u1'] = () => ({ status: 200, body: { ...ADMIN, role: 'USER' } });
    const user = userEvent.setup();
    renderAt('/administradores');
    await user.click(await screen.findByRole('button', { name: 'Remover acesso' }));
    expect(calls.some((c) => c.key.startsWith('PATCH'))).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Confirmar' }));
    await screen.findByText('Acesso removido.');
    expect(calls.find((c) => c.key.startsWith('PATCH'))!.body).toEqual({ role: 'USER' });
  });

  it('SELF_DEMOTION and LAST_ADMIN show their messages', async () => {
    let code = 'SELF_DEMOTION';
    const { routes } = setupApi({
      'GET /admin/api/auth/users?role=ADMIN': () => page([ADMIN]),
    });
    routes['PATCH /admin/api/auth/users/u1'] = () => ({ status: 409, body: { code } });
    const user = userEvent.setup();
    renderAt('/administradores');
    await user.click(await screen.findByRole('button', { name: 'Remover acesso' }));
    await user.click(screen.getByRole('button', { name: 'Confirmar' }));
    expect(await screen.findByText('Você não pode remover seu próprio acesso.')).toBeInTheDocument();

    code = 'LAST_ADMIN';
    await user.click(screen.getByRole('button', { name: 'Remover acesso' }));
    await user.click(screen.getByRole('button', { name: 'Confirmar' }));
    expect(await screen.findByText('É preciso manter ao menos um administrador.')).toBeInTheDocument();
    expect(screen.queryByText('Você não pode remover seu próprio acesso.')).not.toBeInTheDocument();
  });

  it('shows "já é administrador" for a found user who is already admin', async () => {
    setupApi({
      'GET /admin/api/auth/users?role=ADMIN': () => page([ADMIN]),
      'GET /admin/api/auth/users?search=ana%40x.com': () => page([ADMIN]),
    });
    const user = userEvent.setup();
    renderAt('/administradores');
    await screen.findByText('Ana Admin', { selector: 'td' });
    await user.type(screen.getByLabelText('Buscar por e-mail'), 'ana@x.com');
    await user.click(screen.getByRole('button', { name: 'Buscar' }));
    const result = await screen.findByRole('region', { name: 'Resultado da busca' });
    expect(within(result).getByText(/já é administrador/)).toBeInTheDocument();
    expect(within(result).queryByRole('button', { name: 'Tornar administrador' })).not.toBeInTheDocument();
  });

  it('paginates the admin list with Anterior/Próxima', async () => {
    const { calls } = setupApi({
      'GET /admin/api/auth/users?role=ADMIN': () => ({ status: 200, body: { data: [ADMIN], total: 21, page: 1, limit: 20, totalPages: 2 } }),
      'GET /admin/api/auth/users?role=ADMIN&page=2': () => ({
        status: 200,
        body: { data: [{ ...ADMIN, id: 'u9', name: 'Zed', email: 'zed@x.com' }], total: 21, page: 2, limit: 20, totalPages: 2 },
      }),
    });
    const user = userEvent.setup();
    renderAt('/administradores');
    await screen.findByText('ana@x.com');
    expect(screen.getByText(/Página 1 de 2 \(21 administradores\)/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Anterior' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Próxima' }));
    expect(await screen.findByText('zed@x.com')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Próxima' })).toBeDisabled();
    expect(calls.some((c) => c.key === 'GET /admin/api/auth/users?role=ADMIN&page=2')).toBe(true);
  });
});
