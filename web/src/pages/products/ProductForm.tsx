import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ApiError, api } from '../../api';
import { ConflictNotice } from '../../components/ConflictNotice';
import { Field, ID_MESSAGE, ID_PATTERN, saveErrorMessage } from '../../components/Field';
import { HistoryList, type AuditEvent } from '../../components/HistoryList';
import { useRecord } from '../../components/useRecord';

interface ProductRecord {
  productId: string;
  audience: string;
  name: string;
  termsVersion: string | null;
  version: number;
}

interface Values {
  productId: string;
  audience: string;
  name: string;
  termsVersion: string;
}
type Errors = Partial<Record<keyof Values, string>>;

const EMPTY: Values = { productId: '', audience: '', name: '', termsVersion: '' };
const TRIMMED = /^\S(?:[\s\S]*\S)?$/;
const TERMS = /^[A-Za-z0-9._-]{1,20}$/;

export function validate(v: Values, creating: boolean): Errors {
  const e: Errors = {};
  if (creating && !ID_PATTERN.test(v.productId)) e.productId = ID_MESSAGE;
  if (v.audience.length < 1 || v.audience.length > 255 || !TRIMMED.test(v.audience))
    e.audience = 'Informe a audiência (1 a 255 caracteres, sem espaços nas pontas).';
  if (v.name.length < 1 || v.name.length > 100 || !TRIMMED.test(v.name))
    e.name = 'Informe o nome (1 a 100 caracteres, sem espaços nas pontas).';
  if (v.termsVersion && !TERMS.test(v.termsVersion))
    e.termsVersion = 'Use até 20 caracteres: letras, números, ponto, hífen ou sublinhado.';
  return e;
}

export function ProductForm() {
  const { id } = useParams();
  const creating = id === 'novo';
  const navigate = useNavigate();
  const { record, etag, error: loadError, version, reload, replace } = useRecord<ProductRecord>(
    creating ? null : `/auth/admin/products/${encodeURIComponent(id ?? '')}`,
  );
  const [values, setValues] = useState<Values>(EMPTY);
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [history, setHistory] = useState<AuditEvent[] | null>(null);

  // Every (re)load replaces the form, discarding local edits (done during render, no empty frame).
  const [syncedVersion, setSyncedVersion] = useState(0);
  if (record && syncedVersion !== version) {
    setSyncedVersion(version);
    setValues({
      productId: record.productId,
      audience: record.audience,
      name: record.name,
      termsVersion: record.termsVersion ?? '',
    });
    setErrors({});
    setFormError(null);
    setConflict(false);
  }

  useEffect(() => {
    if (creating || !id) return;
    let cancelled = false;
    api<AuditEvent[]>('GET', `/auth/admin/products/${encodeURIComponent(id)}/history`)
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
          productId: values.productId,
          audience: values.audience,
          name: values.name,
        };
        if (values.termsVersion) body.termsVersion = values.termsVersion;
        await api('POST', '/auth/admin/products', { body });
        navigate(`/produtos/${encodeURIComponent(values.productId)}`);
      } else if (record) {
        const patch: Record<string, unknown> = {};
        if (values.audience !== record.audience) patch.audience = values.audience;
        if (values.name !== record.name) patch.name = values.name;
        if (values.termsVersion !== (record.termsVersion ?? '')) patch.termsVersion = values.termsVersion || null;
        if (Object.keys(patch).length === 0) {
          setFormError('Nenhuma alteração para salvar.');
          return;
        }
        const res = await api<ProductRecord>('PATCH', `/auth/admin/products/${encodeURIComponent(record.productId)}`, {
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

  if (!creating && loadError) return <p role="alert">{loadError}</p>;
  if (!creating && (!record || syncedVersion !== version)) return <p>Carregando…</p>;

  return (
    <>
      <h1>{creating ? 'Novo produto' : `Produto ${record!.productId}`}</h1>
      {conflict && <ConflictNotice onReload={reload} />}
      <form onSubmit={onSubmit} noValidate>
        {creating && (
          <Field id="productId" label="Identificador" error={errors.productId}>
            <input id="productId" value={values.productId} onChange={set('productId')} />
          </Field>
        )}
        <Field id="name" label="Nome" error={errors.name}>
          <input id="name" value={values.name} onChange={set('name')} />
        </Field>
        <Field id="audience" label="Audiência" error={errors.audience}>
          <input id="audience" value={values.audience} onChange={set('audience')} />
        </Field>
        <Field id="termsVersion" label="Versão dos termos" error={errors.termsVersion}>
          <input id="termsVersion" value={values.termsVersion} onChange={set('termsVersion')} />
        </Field>
        {formError && <p role="alert">{formError}</p>}
        {saved && <p role="status">Alterações salvas.</p>}
        <button type="submit" disabled={saving}>
          {creating ? 'Criar' : 'Salvar'}
        </button>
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
