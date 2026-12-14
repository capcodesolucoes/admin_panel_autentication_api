export const CONFLICT_MESSAGE = 'Alguém alterou este registro. Recarregue para ver a versão atual.';

export function ConflictNotice({ onReload }: { onReload: () => void }) {
  return (
    <div role="alert" className="notice conflict">
      <p>{CONFLICT_MESSAGE}</p>
      <button type="button" onClick={onReload}>
        Recarregar
      </button>
    </div>
  );
}
