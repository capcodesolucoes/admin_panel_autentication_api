import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ApiError, api } from '../../api';
import { ConflictNotice } from '../../components/ConflictNotice';
import { Field, ID_MESSAGE, ID_PATTERN, saveErrorMessage } from '../../components/Field';
import { HistoryList, type AuditEvent } from '../../components/HistoryList';
import { useRecord } from '../../components/useRecord';

interface ApplicationRecord {
  applicationId: string;
  clientAppId: string | null;
  appUrl: string;
  productName: string;
  fromAddress: string;
  logoUrl: string | null;
  products: string[];
  version: number;
}

interface Values {
  applicationId: string;
  appUrl: string;
  productName: string;
  fromAddress: string;
  logoUrl: string;
  products: string;
  clientAppId: string;
}

type Errors = Partial<Record<keyof Values, string>>;

const EMPTY: Values = {
  applicationId: '',
  appUrl: '',
  productName: '',
  fromAddress: '',
  logoUrl: '',
  products: '',
  clientAppId: '',
};

function toValues(r: ApplicationRecord): Values {
  return {
    applicationId: r.applicationId,
    appUrl: r.appUrl,
    productName: r.productName,
    fromAddress: r.fromAddress,
    logoUrl: r.logoUrl ?? '',
    products: r.products.join(', '),
    clientAppId: r.clientAppId ?? '',
  };
}

function parseProducts(text: string): string[] {
  return text
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function isUrl(v: string, protocols: string[]): boolean {
  try {
    return protocols.includes(new URL(v).protocol);
  } catch {
    return false;
  }
}

export function validate(v: Values, creating: boolean): Errors {
  const e: Errors = {};
  if (creating && !ID_PATTERN.test(v.applicationId)) e.applicationId = ID_MESSAGE;
  if (v.appUrl.length < 1 || v.appUrl.length > 2048 || !isUrl(v.appUrl, ['http:', 'https:']))
    e.appUrl = 'Informe uma URL válida (http ou https) com até 2048 caracteres.';
  if (v.productName.trim().length < 1 || v.productName.length > 100)
    e.productName = 'Informe o nome do produto (1 a 100 caracteres).';
  if (v.fromAddress.length < 3 || v.fromAddress.length > 254 || !v.fromAddress.includes('@'))
    e.fromAddress = 'Informe um remetente válido (3 a 254 caracteres).';
  if (v.logoUrl && (v.logoUrl.length > 2048 || !isUrl(v.logoUrl, ['https:', 'http:'])))
    e.logoUrl = 'Informe uma URL válida com até 2048 caracteres.';
  const products = parseProducts(v.products);
  if (products.length > 50) e.products = 'No máximo 50 produtos.';
  else if (products.some((p) => !ID_PATTERN.test(p))) e.products = 'Identificador de produto inválido.';
  else if (new Set(products).size !== products.length) e.products = 'Produtos repetidos.';
  if (v.clientAppId && v.clientAppId.length > 64) e.clientAppId = 'Até 64 caracteres.';
  return e;
}

/** Fields that differ from the loaded record, shaped for PATCH (cleared optionals become null). */
function diff(v: Values, r: ApplicationRecord): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  if (v.appUrl !== r.appUrl) patch.appUrl = v.appUrl;
  if (v.productName !== r.productName) patch.productName = v.productName;
  if (v.fromAddress !== r.fromAddress) patch.fromAddress = v.fromAddress;
  if (v.logoUrl !== (r.logoUrl ?? '')) patch.logoUrl = v.logoUrl || null;
  if (v.clientAppId !== (r.clientAppId ?? '')) patch.clientAppId = v.clientAppId || null;
  const products = parseProducts(v.products);
  if (products.join(',') !== r.products.join(',')) patch.products = products;
  return patch;
}

interface Preview {
  subject: string;
  html: string;
  text: string;
  link: string;
  fromAddress: string;
}

export function ApplicationForm() {
  const { id } = useParams();
  const creating = id === 'nova';
  const navigate = useNavigate();
  const { record, etag, error: loadError, version, reload, replace } = useRecord<ApplicationRecord>(
    creating ? null : `/auth/admin/applications/${encodeURIComponent(id ?? '')}`,
  );
  const [values, setValues] = useState<Values>(EMPTY);
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [history, setHistory] = useState<AuditEvent[] | null>(null);
  const [kind, setKind] = useState<'verify' | 'reset'>('verify');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);

  // Every (re)load replaces the form, discarding local edits. Done during render so the
  // form never shows stale or empty values for a frame.
  const [syncedVersion, setSyncedVersion] = useState(0);
  if (record && syncedVersion !== version) {
    setSyncedVersion(version);
    setValues(toValues(record));
    setErrors({});
    setFormError(null);
    setConflict(false);
    setPreview(null);
  }

  useEffect(() => {
    if (creating || !id) return;
    let cancelled = false;
    api<AuditEvent[]>('GET', `/auth/admin/applications/${encodeURIComponent(id)}/history`)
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

  async function onSubmit(ev: FormEvent) {
    ev.preventDefault();
    setSaved(false);
    setFormError(null);
    const errs = validate(values, creating);
    setErrors(errs);
    if (Object.keys(errs).length > 0) return;
    setSaving(true);
    try {
      if (creating) {
        const body: Record<string, unknown> = {
          applicationId: values.applicationId,
          appUrl: values.appUrl,
          productName: values.productName,
          fromAddress: values.fromAddress,
          products: parseProducts(values.products),
        };
        if (values.logoUrl) body.logoUrl = values.logoUrl;
        if (values.clientAppId) body.clientAppId = values.clientAppId;
        await api('POST', '/auth/admin/applications', { body });
        navigate(`/aplicacoes/${encodeURIComponent(values.applicationId)}`);
      } else if (record) {
        const patch = diff(values, record);
        if (Object.keys(patch).length === 0) {
          setFormError('Nenhuma alteração para salvar.');
          return;
        }
        const res = await api<ApplicationRecord>('PATCH', `/auth/admin/applications/${encodeURIComponent(record.applicationId)}`, {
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

  async function onPreview() {
    if (!record) return;
    setPreviewError(null);
    const errs = validate(values, false);
    setErrors(errs);
    if (Object.keys(errs).length > 0) return;
    try {
      const draft = diff(values, record);
      const body: Record<string, unknown> = { kind };
      if (Object.keys(draft).length > 0) body.draft = draft;
      const res = await api<Preview>('POST', `/auth/admin/applications/${encodeURIComponent(record.applicationId)}/email-preview`, { body });
      setPreview(res.data);
    } catch (e) {
      setPreview(null);
      if (!(e instanceof ApiError && e.code === 'SESSION_EXPIRED'))
        setPreviewError('Não foi possível gerar a pré-visualização.');
    }
  }

  if (!creating && loadError) return <p role="alert">{loadError}</p>;
  if (!creating && (!record || syncedVersion !== version)) return <p>Carregando…</p>;

  return (
    <>
      <h1>{creating ? 'Nova aplicação' : `Aplicação ${record!.applicationId}`}</h1>
      {conflict && <ConflictNotice onReload={reload} />}
      <form onSubmit={onSubmit} noValidate>
        {creating && (
          <Field id="applicationId" label="Identificador" error={errors.applicationId}>
            <input id="applicationId" value={values.applicationId} onChange={set('applicationId')} />
          </Field>
        )}
        <Field id="appUrl" label="URL da aplicação" error={errors.appUrl}>
          <input id="appUrl" value={values.appUrl} onChange={set('appUrl')} />
        </Field>
        <Field id="productName" label="Nome do produto" error={errors.productName}>
          <input id="productName" value={values.productName} onChange={set('productName')} />
        </Field>
        <Field id="fromAddress" label="Remetente dos e-mails" error={errors.fromAddress}>
          <input id="fromAddress" value={values.fromAddress} onChange={set('fromAddress')} />
        </Field>
        <Field id="logoUrl" label="URL do logotipo" error={errors.logoUrl}>
          <input id="logoUrl" value={values.logoUrl} onChange={set('logoUrl')} />
        </Field>
        <Field id="products" label="Produtos" hint="Identificadores separados por vírgula." error={errors.products}>
          <input id="products" value={values.products} onChange={set('products')} />
        </Field>
        <Field id="clientAppId" label="Cliente OAuth vinculado" error={errors.clientAppId}>
          <input id="clientAppId" value={values.clientAppId} onChange={set('clientAppId')} />
        </Field>
        {formError && <p role="alert">{formError}</p>}
        {saved && <p role="status">Alterações salvas.</p>}
        <button type="submit" disabled={saving}>
          {creating ? 'Criar' : 'Salvar'}
        </button>
      </form>

      {!creating && (
        <>
          <section aria-labelledby="preview-title">
            <h2 id="preview-title">Pré-visualização de e-mail</h2>
            <label htmlFor="preview-kind">Tipo de e-mail</label>
            <select id="preview-kind" value={kind} onChange={(e) => setKind(e.target.value as 'verify' | 'reset')}>
              <option value="verify">Verificação de conta</option>
              <option value="reset">Redefinição de senha</option>
            </select>
            <button type="button" onClick={() => void onPreview()}>
              Pré-visualizar
            </button>
            {previewError && <p role="alert">{previewError}</p>}
            {preview && (
              <div>
                <p>
                  Assunto: <strong>{preview.subject}</strong>
                </p>
                <p>
                  Link: <code>{preview.link}</code>
                </p>
                <iframe title="Pré-visualização do e-mail" sandbox="" srcDoc={preview.html} />
              </div>
            )}
          </section>
          <section aria-labelledby="history-title">
            <h2 id="history-title">Histórico</h2>
            {history === null ? <p>Carregando…</p> : <HistoryList events={history} />}
          </section>
        </>
      )}
    </>
  );
}
