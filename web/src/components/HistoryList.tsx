export interface AuditEvent {
  id: string;
  actorId: string;
  action: string;
  targetType?: string;
  targetId?: string;
  changes: Record<string, { from: unknown; to: unknown }>;
  createdAt: string;
}

const DATE_FORMAT = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: 'America/Sao_Paulo',
});

export function formatDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : DATE_FORMAT.format(d);
}

export function formatValue(v: unknown): string {
  if (v === null || v === undefined || v === '') return '—';
  if (Array.isArray(v)) return v.length === 0 ? '—' : v.join(', ');
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

export function HistoryList({ events }: { events: AuditEvent[] }) {
  if (events.length === 0) return <p>Nenhuma alteração registrada.</p>;
  return (
    <ul className="history" aria-label="Histórico de alterações">
      {events.map((e) => (
        <li key={e.id}>
          <div>
            <strong>{e.actorId}</strong> em <time dateTime={e.createdAt}>{formatDate(e.createdAt)}</time>
          </div>
          <ul>
            {Object.entries(e.changes ?? {}).map(([field, c]) => (
              <li key={field}>
                {field}: {formatValue(c.from)} → {formatValue(c.to)}
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}
