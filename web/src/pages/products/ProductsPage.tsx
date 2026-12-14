import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../../api';

export interface ProductItem {
  productId: string;
  audience: string;
  name: string;
  termsVersion: string | null;
  source: 'database' | 'env';
  version: number | null;
}

export function ProductsPage() {
  const navigate = useNavigate();
  const [items, setItems] = useState<ProductItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api<ProductItem[]>('GET', '/auth/admin/products')
      .then(({ data }) => !cancelled && setItems(data))
      .catch(() => !cancelled && setError('Não foi possível carregar os produtos.'));
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <>
      <h1>Produtos</h1>
      <button type="button" onClick={() => navigate('/produtos/novo')}>
        Novo produto
      </button>
      {error && <p role="alert">{error}</p>}
      {!error && items === null && <p>Carregando…</p>}
      {items && (
        <table>
          <thead>
            <tr>
              <th>Identificador</th>
              <th>Nome</th>
              <th>Audiência</th>
              <th>Versão dos termos</th>
              <th>Origem</th>
            </tr>
          </thead>
          <tbody>
            {items.map((p) => (
              <tr key={p.productId}>
                <td>
                  {p.source === 'database' ? (
                    <Link to={`/produtos/${encodeURIComponent(p.productId)}`}>{p.productId}</Link>
                  ) : (
                    p.productId
                  )}
                </td>
                <td>{p.name}</td>
                <td>{p.audience}</td>
                <td>{p.termsVersion ?? '—'}</td>
                <td>{p.source === 'database' ? 'Banco' : 'Ambiente (somente leitura)'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
