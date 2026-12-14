import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../../api';

export interface ClientAppItem {
  id: string;
  name: string;
  clientId: string;
  grantTypes: string[];
  isActive: boolean;
}

export function ClientAppsPage() {
  const navigate = useNavigate();
  const [items, setItems] = useState<ClientAppItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api<ClientAppItem[]>('GET', '/auth/client-apps')
      .then(({ data }) => !cancelled && setItems(data))
      .catch(() => !cancelled && setError('Não foi possível carregar os clientes.'));
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <>
      <h1>Clientes OAuth</h1>
      <button type="button" onClick={() => navigate('/clientes-oauth/novo')}>
        Novo cliente
      </button>
      {error && <p role="alert">{error}</p>}
      {!error && items === null && <p>Carregando…</p>}
      {items && (
        <table>
          <thead>
            <tr>
              <th>Nome</th>
              <th>Client ID</th>
              <th>Tipos de concessão</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {items.map((c) => (
              <tr key={c.id}>
                <td>
                  <Link to={`/clientes-oauth/${encodeURIComponent(c.id)}`}>{c.name}</Link>
                </td>
                <td>{c.clientId}</td>
                <td>{c.grantTypes.join(', ')}</td>
                <td>{c.isActive ? 'Ativo' : 'Inativo'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
