import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { vi } from 'vitest';
import { App } from './App';
import { setCsrfToken, setOnSessionExpired } from './api';

export type Result = { status: number; body?: unknown; headers?: Record<string, string> };
export type Handler = (body: any, init: any) => Result | Promise<Result>;
export interface Call {
  key: string;
  body: any;
  csrf: string | null;
  ifMatch: string | null;
}

/** Route-keyed fetch mock ("METHOD /url"); unknown routes answer 404. */
export function setupApi(extra: Record<string, Handler> = {}) {
  const routes: Record<string, Handler> = {
    'GET /admin/api/session': () => ({
      status: 200,
      body: { state: 'active', email: 'root@x.com', csrfToken: 'tok' },
    }),
    ...extra,
  };
  const calls: Call[] = [];
  setCsrfToken(null);
  setOnSessionExpired(null);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: any = {}) => {
      const key = `${init.method ?? 'GET'} ${url}`;
      const body = init.body ? JSON.parse(init.body) : undefined;
      calls.push({ key, body, csrf: init.headers?.['X-CSRF-Token'] ?? null, ifMatch: init.headers?.['If-Match'] ?? null });
      const h = routes[key];
      const r = h ? await h(body, init) : { status: 404, body: { code: 'NOT_FOUND' } };
      return new Response(r.status === 204 ? null : JSON.stringify(r.body ?? {}), {
        status: r.status,
        headers: { 'content-type': 'application/json', ...r.headers },
      });
    }),
  );
  return { routes, calls };
}

export function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}
