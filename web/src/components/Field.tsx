import type { ReactNode } from 'react';
import { ApiError } from '../api';

export function Field({
  id,
  label,
  error,
  hint,
  children,
}: {
  id: string;
  label: string;
  error?: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children}
      {hint && <small>{hint}</small>}
      {error && (
        <span className="field-error" id={`${id}-error`} role="alert">
          {error}
        </span>
      )}
    </div>
  );
}

export const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,79}$/;
export const ID_MESSAGE = 'Use letras minúsculas, números, ponto, hífen ou sublinhado (até 80 caracteres).';

/** Message for a failed save/create (412 is handled separately by the caller). */
export function saveErrorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 400) return 'Dados inválidos. Revise os campos e tente novamente.';
    if (e.status === 409) return 'Já existe um registro com este identificador.';
    if (e.status === 404) return 'Registro não encontrado.';
    if (e.status === 429) return 'Muitas tentativas. Aguarde e tente novamente.';
  }
  return 'Não foi possível salvar. Tente novamente.';
}
