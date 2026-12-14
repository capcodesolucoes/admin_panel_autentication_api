import { useEffect, useRef, useState } from 'react';

export const SECRET_NOTICE = 'Copie o segredo agora. Ele não será exibido novamente.';

/** Shows a client secret exactly once. The parent owns the secret in memory only and must drop it in onClose. */
export function SecretOnceDialog({ secret, onClose }: { secret: string; onClose: () => void }) {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');

  const copyRef = useRef<HTMLButtonElement>(null);
  useEffect(() => copyRef.current?.focus(), []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(secret);
      setCopyState('copied');
    } catch {
      setCopyState('failed');
    }
  }

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="secret-title" className="dialog" onKeyDown={(e) => e.key === 'Escape' && e.preventDefault()}>
      <h2 id="secret-title">Segredo do cliente</h2>
      <p>{SECRET_NOTICE}</p>
      <code>{secret}</code>
      <div>
        <button type="button" ref={copyRef} onClick={() => void copy()}>
          Copiar
        </button>
        <button type="button" onClick={onClose}>
          Entendi
        </button>
      </div>
      {copyState === 'copied' && <p role="status">Segredo copiado.</p>}
      {copyState === 'failed' && <p role="alert">Não foi possível copiar. Selecione e copie manualmente.</p>}
    </div>
  );
}
