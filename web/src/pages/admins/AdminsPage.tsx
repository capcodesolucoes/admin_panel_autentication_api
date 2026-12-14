import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ApiError, api } from '../../api';
import { formatDate } from '../../components/HistoryList';

interface UserItem {
  id: string;
  name: string;
  email: string;
  role: string;
  createdAt: string;
}
interface UsersPage {
  data: UserItem[];
  total: number;
  page: number;
  totalPages: number;
}

function changeError(e: unknown): string | null {
  if (e instanceof ApiError) {
    if (e.code === 'SESSION_EXPIRED') return null;
    if (e.code === 'SELF_DEMOTION') return 'Você não pode remover seu próprio acesso.';
    if (e.code === 'LAST_ADMIN') return 'É preciso manter ao menos um administrador.';
  }
  return 'Não foi possível alterar o acesso. Tente novamente.';
}

export function AdminsPage() {
  const [admins, setAdmins] = useState<UserItem[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: 'status' | 'alert'; text: string } | null>(null);
  const [search, setSearch] = useState('');
  const [found, setFound] = useState<UserItem[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState(1);
  const [totals, setTotals] = useState({ total: 0, totalPages: 1 });

  const load = useCallback(async () => {
    try {
      const { data } = await api<UsersPage>('GET', `/auth/users?role=ADMIN${page > 1 ? `&page=${page}` : ''}`);
      if (data.data.length === 0 && page > 1) {
        setPage(page - 1);
        return;
      }
      setAdmins(data.data);
      setTotals({ total: data.total, totalPages: data.totalPages });
      setLoadError(null);
    } catch {
      setLoadError('Não foi possível carregar os administradores.');
    }
  }, [page]);

  useEffect(() => {
    void load();
  }, [load]);

  async function changeRole(u: UserItem, role: 'ADMIN' | 'USER') {
    setBusy(true);
    setMessage(null);
    try {
      await api('PATCH', `/auth/users/${encodeURIComponent(u.id)}`, { body: { role } });
      setConfirming(null);
      if (role === 'ADMIN') setFound(null);
      setMessage({ kind: 'status', text: role === 'ADMIN' ? 'Administrador adicionado.' : 'Acesso removido.' });
      await load();
    } catch (e) {
      setConfirming(null);
      const text = changeError(e);
      if (text) setMessage({ kind: 'alert', text });
    } finally {
      setBusy(false);
    }
  }

  async function onSearch(ev: FormEvent) {
    ev.preventDefault();
    const q = search.trim();
    if (!q) return;
    setMessage(null);
    try {
      const { data } = await api<UsersPage>('GET', `/auth/users?search=${encodeURIComponent(q)}`);
      setFound(data.data);
    } catch {
      setFound(null);
      setMessage({ kind: 'alert', text: 'Não foi possível buscar usuários.' });
    }
  }

  return (
    <>
      <h1>Administradores</h1>
      {message && <p role={message.kind}>{message.text}</p>}
      {loadError && <p role="alert">{loadError}</p>}
      {!loadError && admins === null && <p>Carregando…</p>}
      {admins && (
        <table>
          <thead>
            <tr>
              <th>Nome</th>
              <th>E-mail</th>
              <th>Criado em</th>
              <th>Ações</th>
            </tr>
          </thead>
          <tbody>
            {admins.map((a) => (
              <tr key={a.id}>
                <td>{a.name}</td>
                <td>{a.email}</td>
                <td>{formatDate(a.createdAt)}</td>
                <td>
                  {confirming === a.id ? (
                    <>
                      <span>Remover o acesso de {a.email}?</span>
                      <button type="button" disabled={busy} onClick={() => void changeRole(a, 'USER')}>
                        Confirmar
                      </button>
                      <button type="button" onClick={() => setConfirming(null)}>
                        Cancelar
                      </button>
                    </>
                  ) : (
                    <button type="button" onClick={() => { setMessage(null); setConfirming(a.id); }}>
                      Remover acesso
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {admins && totals.total > 0 && (
        <nav aria-label="Paginação">
          <button type="button" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            Anterior
          </button>
          <span>
            Página {page} de {totals.totalPages} ({totals.total} administradores)
          </span>
          <button type="button" disabled={page >= totals.totalPages} onClick={() => setPage(page + 1)}>
            Próxima
          </button>
        </nav>
      )}

      <h2>Adicionar administrador</h2>
      <form onSubmit={onSearch} role="search">
        <label htmlFor="admin-search">Buscar por e-mail</label>
        <input id="admin-search" type="search" value={search} onChange={(e) => setSearch(e.target.value)} />
        <button type="submit">Buscar</button>
      </form>
      {found && (
        <section aria-label="Resultado da busca">
          {found.length === 0 && <p>Nenhum usuário encontrado.</p>}
          <ul>
            {found.map((u) => (
              <li key={u.id}>
                {u.name} ({u.email})
                {u.role === 'ADMIN' ? (
                  <span> já é administrador</span>
                ) : (
                  <button type="button" disabled={busy} onClick={() => void changeRole(u, 'ADMIN')}>
                    Tornar administrador
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
