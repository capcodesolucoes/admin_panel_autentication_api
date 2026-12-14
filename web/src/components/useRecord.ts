import { useCallback, useEffect, useState } from 'react';
import { ApiError, api } from '../api';

/** Loads a record and its ETag; `reload` re-fetches both. `version` bumps on every successful load. */
export function useRecord<T>(path: string | null) {
  const [record, setRecord] = useState<T | null>(null);
  const [etag, setEtag] = useState<string | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    setError(null);
    api<T>('GET', path)
      .then(({ data, etag: e }) => {
        if (cancelled) return;
        setRecord(data);
        setEtag(e);
        setVersion((v) => v + 1);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof ApiError && err.status === 404 ? 'Registro não encontrado.' : 'Não foi possível carregar.');
      });
    return () => {
      cancelled = true;
    };
  }, [path, tick]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  const replace = useCallback((data: T, e?: string) => {
    setRecord(data);
    setEtag(e);
    setVersion((v) => v + 1);
  }, []);
  return { record, etag, error, version, reload, replace };
}
