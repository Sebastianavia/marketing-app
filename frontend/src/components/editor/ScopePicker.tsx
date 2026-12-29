'use client';

import React from 'react';
import { Cloud, HardDrive } from 'lucide-react';

/** Dónde guardar una marca, un estilo o un estilo de edición: solo este PC o compartido en la nube. */

export type Ambito = 'local' | 'nube';

interface PickerProps {
  value: Ambito;
  onChange: (v: Ambito) => void;
  /** false = la nube no está configurada en este PC (FEEDBACK_R2_*). */
  nubeDisponible: boolean;
  disabled?: boolean;
  /** Qué se guarda, para el texto de ayuda: «la marca», «el estilo»… */
  que?: string;
}

export function ScopePicker({ value, onChange, nubeDisponible, disabled, que = 'esto' }: PickerProps) {
  const opt = (v: Ambito, label: string, Icon: typeof Cloud, off: boolean) => (
    <button
      type="button"
      disabled={disabled || off}
      onClick={() => onChange(v)}
      aria-pressed={value === v}
      className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px] font-medium transition-all disabled:cursor-not-allowed disabled:opacity-50 ${
        value === v ? 'border border-line bg-surface text-fg shadow-sm' : 'text-fg-muted hover:text-fg'
      }`}
    >
      <Icon className="h-3.5 w-3.5" /> {label}
    </button>
  );
  return (
    <div className="space-y-1">
      <div className="inline-flex rounded-lg border border-line bg-surface-2/60 p-0.5" role="group" aria-label="Dónde guardar">
        {opt('local', 'Local', HardDrive, false)}
        {opt('nube', 'Nube', Cloud, !nubeDisponible)}
      </div>
      <p className="text-[11px] text-fg-subtle">
        {value === 'nube'
          ? `Se comparte con el equipo: todos ven ${que}.`
          : `Solo en este PC: nadie más ve ${que}.`}
        {!nubeDisponible && ' La nube no está configurada en este PC.'}
      </p>
    </div>
  );
}

/** Etiqueta pequeña «Local» / «Nube» para las listas. */
export function ScopeBadge({ ambito }: { ambito?: Ambito }) {
  if (!ambito) return null;
  const Icon = ambito === 'nube' ? Cloud : HardDrive;
  return (
    <span
      title={ambito === 'nube' ? 'Compartido con el equipo (nube)' : 'Solo en este PC'}
      className="inline-flex shrink-0 items-center gap-1 rounded border border-line px-1.5 py-px text-[10px] font-medium text-fg-muted"
    >
      <Icon className="h-3 w-3" /> {ambito === 'nube' ? 'Nube' : 'Local'}
    </span>
  );
}
