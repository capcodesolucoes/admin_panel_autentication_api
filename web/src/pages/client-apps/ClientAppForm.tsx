import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ApiError, api } from '../../api';
import { ConflictNotice } from '../../components/ConflictNotice';
import { Field, saveErrorMessage } from '../../components/Field';
import { HistoryList, type AuditEvent } from '../../components/HistoryList';
import { useRecord } from '../../components/useRecord';
import { SecretOnceDialog } from './SecretOnceDialog';

interface ClientAppRecord {
  id: string;
  name: string;
  clientId: string;
  redirectUrls: string[];
  grantTypes: string[];
  scopes: string[];
  tokenEndpointAuth: string;
  serviceAudience: string | null;
  isActive: boolean;
  version: number;
}

const GRANTS = ['authorization_code', 'client_credentials'] as const;
const AUTH_METHODS = ['client_secret_basic', 'client_secret_post', 'none'] as const;

interface Values {
  name: string;
  redirectUrls: string;
  grantTypes: string[];
  scopes: string;
  tokenEndpointAuth: string;
  serviceAudience: string;
}
type Errors = Partial<Record<keyof Values, string>>;

const EMPTY: Values = {
  name: '',
  redirectUrls: '',
  grantTypes: ['authorization_code'],
  scopes: '',
  tokenEndpointAuth: 'client_secret_basic',
  serviceAudience: '',
};

const lines = (t: string) => t.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
const words = (t: string) => t.split(/[\s,]+/).filter(Boolean);

function toValues(r: ClientAppRecord): Values {
  return {
    name: r.name,
    redirectUrls: r.redirectUrls.join('\n'),
    grantTypes: r.grantTypes,
    scopes: r.scopes.join(' '),
    tokenEndpointAuth: r.tokenEndpointAuth,
    serviceAudience: r.serviceAudience ?? '',
  };
}

function isUrl(v: string): boolean {
  try {
    new URL(v);
    return true;
  } catch {
    return false;
  }
}

export function validate(v: Values, creating: boolean): Errors {
  const e: Errors = {};
  if (v.name.trim().length < 2 || v.name.length > 100) e.name = 'Informe o nome (2 a 100 caracteres).';
  const urls = lines(v.redirectUrls);
  if (urls.length > 50 || urls.some((u) => !isUrl(u) || u.length > 2048)) e.redirectUrls = 'Informe URLs válidas, uma por linha (até 50).';
  else if (creating && urls.length === 0 && !v.grantTypes.includes('client_credentials'))
    e.redirectUrls = 'Informe ao menos uma URL de redirecionamento.';
  if (creating) {
    if (v.grantTypes.length === 0) e.grantTypes = 'Selecione ao menos um tipo de concessão.';
    if (v.grantTypes.includes('client_credentials') && v.serviceAudience.trim() === '') e.serviceAudience = 'Informe a audiência do serviço.';
    else if (v.serviceAudience.length > 100) e.serviceAudience = 'Até 100 caracteres.';
  }
  return e;
}

export function ClientAppForm() {
  const { id } = useParams();
  const creating = id === 'novo';
  const navigate = useNavigate();
  const { record, etag, error: loadError, version, reload, replace } = useRecord<ClientAppRecord>(
    creating ? null : `/auth/client-apps/${encodeURIComponent(id ?? '')}`,
  );
  const [values, setValues] = useState<Values>(EMPTY);
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [history, setHistory] = useState<AuditEvent[] | null>(null);
  // The secret lives only in this component's memory: never in the URL, router state or storage.
  const [created, setCreated] = useState<{ id: string; secret: string } | null>(null);

  const [syncedVersion, setSyncedVersion] = useState(0);
  if (record && syncedVersion !== version) {
    setSyncedVersion(version);
    setValues(toValues(record));
    setErrors({});
    setFormError(null);
    setConflict(false);
  }

  useEffect(() => {
    if (creating || !id) return;
    let cancelled = false;
    api<AuditEvent[]>('GET', `/auth/client-apps/${encodeURIComponent(id)}/history`)
      .then(({ data }) => !cancelled && setHistory(data))
      .catch(() => !cancelled && setHistory([]));
    return () => {
      cancelled = true;
    };
  }, [creating, id, version]);

  const set = (k: keyof Values) => (ev: { target: { value: string } }) => {
    setValues((p) => ({ ...p, [k]: ev.target.value }));
    setSaved(false);
  };
  const toggleGrant = (g: string) => {
    setValues((p) => ({
      ...p,
      grantTypes: p.grantTypes.includes(g) ? p.grantTypes.filter((x) => x !== g) : [...p.grantTypes, g],
    }));
    setSaved(false);
  };

  async function onSubmit(ev: FormEvent) {
    ev.preventDefault();
    if (created) return;
    setSaved(false);
    setFormError(null);
    const errs = validate(values, creating);
    setErrors(errs);
    if (Object.keys(errs).length > 0) return;
    setSaving(true);
    try {
      if (creating) {
        const body: Record<string, unknown> = {
          name: values.name.trim(),
          redirectUrls: lines(values.redirectUrls),
          grantTypes: values.grantTypes,
          tokenEndpointAuth: values.tokenEndpointAuth,
        };
        const scopes = words(values.scopes);
        if (scopes.length > 0) body.scopes = scopes;
        if (values.grantTypes.includes('client_credentials')) body.serviceAudience = values.serviceAudience.trim();
        const res = await api<{ id: string; clientSecret?: string }>('POST', '/auth/client-apps', { body });
        if (res.data.clientSecret) setCreated({ id: res.data.id, secret: res.data.clientSecret });
        else navigate(`/clientes-oauth/${encodeURIComponent(res.data.id)}`);
      } else if (record) {
        const patch: Record<string, unknown> = {};
        if (values.name.trim() !== record.name) patch.name = values.name.trim();
        const urls = lines(values.redirectUrls);
        if (urls.join('\n') !== record.redirectUrls.join('\n')) patch.redirectUrls = urls;
        const scopes = words(values.scopes);
        if (scopes.join(' ') !== record.scopes.join(' ')) patch.scopes = scopes;
        if (Object.keys(patch).length === 0) {
          setFormError('Nenhuma alteração para salvar.');
          return;
        }
        const res = await api<ClientAppRecord>('PATCH', `/auth/client-apps/${encodeURIComponent(record.id)}`, {
          body: patch,
          ifMatch: etag,
        });
        replace(res.data, res.etag);
        setSaved(true);
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 412) setConflict(true);
      else if (!(e instanceof ApiError && e.code === 'SESSION_EXPIRED')) setFormError(saveErrorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  function closeSecret() {
    const target = created?.id;
    setCreated(null); // drops the secret from state, so it leaves the DOM
    if (target) navigate(`/clientes-oauth/${encodeURIComponent(target)}`);
  }

  if (!creating && loadError) return <p role="alert">{loadError}</p>;
  if (!creating && (!record || syncedVersion !== version)) return <p>Carregando…</p>;

  const readOnlyOnEdit = !creating;
  return (
    <>
      <h1>{creating ? 'Novo cliente' : `Cliente ${record!.name}`}</h1>
      {conflict && <ConflictNotice onReload={reload} />}
      {created && <SecretOnceDialog secret={created.secret} onClose={closeSecret} />}
      <form onSubmit={onSubmit} noValidate inert={!!created}>
        <fieldset disabled={!!created} className="bare">
        {!creating && <p>Client ID: <code>{record!.clientId}</code></p>}
        <Field id="name" label="Nome" error={errors.name}>
          <input id="name" value={values.name} onChange={set('name')} />
        </Field>
        <Field id="redirectUrls" label="URLs de redirecionamento" hint="Uma por linha." error={errors.redirectUrls}>
          <textarea id="redirectUrls" rows={4} value={values.redirectUrls} onChange={set('redirectUrls')} />
        </Field>
        <fieldset disabled={readOnlyOnEdit}>
          <legend>Tipos de concessão</legend>
          {GRANTS.map((g) => (
            <label key={g}>
              <input type="checkbox" checked={values.grantTypes.includes(g)} onChange={() => toggleGrant(g)} />
              {g}
            </label>
          ))}
          {errors.grantTypes && <span className="field-error" role="alert">{errors.grantTypes}</span>}
        </fieldset>
        <Field id="scopes" label="Escopos" hint="Separados por espaço.">
          <input id="scopes" value={values.scopes} onChange={set('scopes')} />
        </Field>
        <Field id="tokenEndpointAuth" label="Autenticação no endpoint de token">
          <select id="tokenEndpointAuth" value={values.tokenEndpointAuth} onChange={set('tokenEndpointAuth')} disabled={readOnlyOnEdit}>
            {AUTH_METHODS.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </Field>
        {(values.grantTypes.includes('client_credentials') || (!creating && values.serviceAudience)) && (
          <Field id="serviceAudience" label="Audiência do serviço" error={errors.serviceAudience}>
            <input id="serviceAudience" value={values.serviceAudience} onChange={set('serviceAudience')} disabled={readOnlyOnEdit} />
          </Field>
        )}
        {formError && <p role="alert">{formError}</p>}
        {saved && <p role="status">Alterações salvas.</p>}
        <button type="submit" disabled={saving}>
          {creating ? 'Criar' : 'Salvar'}
        </button>
        </fieldset>
      </form>

      {!creating && (
        <section aria-labelledby="history-title">
          <h2 id="history-title">Histórico</h2>
          {history === null ? <p>Carregando…</p> : <HistoryList events={history} />}
        </section>
      )}
    </>
  );
}
