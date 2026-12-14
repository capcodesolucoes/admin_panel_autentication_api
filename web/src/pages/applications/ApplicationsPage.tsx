import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../../api';

export interface ApplicationItem {
  applicationId: string;
  clientAppId: string | null;
  appUrl: string;
  productName: string;
  fromAddress: string;
  logoUrl: string | null;
  products: string[];
  source: 'database' | 'env';
  version: number | null;
}

export function ApplicationsPage() {
  const navigate = useNavigate();
  const [items, setItems] = useState<ApplicationItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api<ApplicationItem[]>('GET', '/auth/admin/applications')
      .then(({ data }) => !cancelled && setItems(data))
      .catch(() => !cancelled && setError('Não foi possível carregar as aplicações.'));
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <>
      <h1>Aplicações</h1>
      <button type="button" onClick={() => navigate('/aplicacoes/nova')}>
        Nova aplicação
      </button>
      {error && <p role="alert">{error}</p>}
      {!error && items === null && <p>Carregando…</p>}
      {items && (
        <table>
          <thead>
            <tr>
              <th>Identificador</th>
              <th>Produto</th>
              <th>URL</th>
              <th>Produtos</th>
              <th>Origem</th>
            </tr>
          </thead>
          <tbody>
            {items.map((a) => (
              <tr key={a.applicationId}>
                <td>
                  {a.source === 'database' ? (
                    <Link to={`/aplicacoes/${encodeURIComponent(a.applicationId)}`}>{a.applicationId}</Link>
                  ) : (
                    a.applicationId
                  )}
                </td>
                <td>{a.productName}</td>
                <td>{a.appUrl}</td>
                <td>{a.products.join(', ')}</td>
                <td>{a.source === 'database' ? 'Banco' : 'Ambiente (somente leitura)'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
