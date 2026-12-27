'use client';

import React from 'react';

/** Motor, emoción/estilo, acabado y etiquetas de expresión de VoiceStudio (Voice Studio · local). */

export interface Engine {
  id: string;
  nombre: string;
  etiquetas: string[];
  estilo: boolean;
  emociones: boolean;
  hz: number;
  usoComercial: boolean;
  nota: string;
  predeterminado?: boolean;
}

export const EFFECTS = [
  { id: 'broadcast', label: 'Broadcast · parejo y claro (redes)' },
  { id: 'podcast', label: 'Podcast · íntimo' },
  { id: 'cinematic', label: 'Cinemático · con aire' },
  { id: 'warm', label: 'Cálido' },
  { id: 'bright', label: 'Brillante' },
  { id: 'raw', label: 'Sin procesar' },
];

const STYLE_IDEAS = ['alegre y enérgico', 'cercano y tranquilo', 'serio y seguro', 'emocionado', 'susurrando con suspenso'];

interface Props {
  engines: Engine[];
  motor: string;
  setMotor: (v: string) => void;
  estilo: string;
  setEstilo: (v: string) => void;
  efecto: string;
  setEfecto: (v: string) => void;
  onTag: (tag: string) => void;
  field: string;
  /** Motor y acabado guardados como predeterminados (los usa Claude del editor). */
  saved: { motor: string; efecto: string } | null;
  onSaveDefault: () => void;
}

export function ExpressionControls({ engines, motor, setMotor, estilo, setEstilo, efecto, setEfecto, onTag, field, saved, onSaveDefault }: Props) {
  const engine = engines.find((e) => e.id === motor) ?? engines[0];
  if (!engine) return null;
  return (
    <div className="space-y-3 rounded-lg border border-line p-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-[12px] text-fg-muted">
          Motor
          <select value={engine.id} onChange={(e) => setMotor(e.target.value)} className={field}>
            {engines.map((e) => (
              <option key={e.id} value={e.id}>
                {e.nombre}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-[12px] text-fg-muted">
          Acabado
          <select value={efecto} onChange={(e) => setEfecto(e.target.value)} className={field}>
            {EFFECTS.map((x) => (
              <option key={x.id} value={x.id}>
                {x.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <p className={`min-w-0 flex-1 text-[11px] ${engine.usoComercial ? 'text-fg-subtle' : 'text-amber-600 dark:text-amber-400'}`}>
          {engine.nota} · {Math.round(engine.hz / 1000)} kHz
        </p>
        {saved && saved.motor === engine.id && saved.efecto === efecto ? (
          <span className="text-[11px] text-emerald-600 dark:text-emerald-400">✓ Predeterminado (lo usa Claude)</span>
        ) : (
          <button type="button" onClick={onSaveDefault} className="rounded-md border border-line px-2 py-0.5 text-[11px] text-fg-muted hover:bg-surface-2 hover:text-fg">
            Guardar como predeterminado
          </button>
        )}
      </div>
      {engine.estilo && (
        <div className="space-y-1.5">
          <input value={estilo} onChange={(e) => setEstilo(e.target.value)} maxLength={300} placeholder="Emoción o estilo (opcional): p. ej. alegre y enérgico" className={field} aria-label="Emoción o estilo" />
          <div className="flex flex-wrap gap-1">
            {STYLE_IDEAS.map((s) => (
              <button key={s} type="button" onClick={() => setEstilo(s)} className="rounded-full border border-line px-2 py-0.5 text-[11px] text-fg-muted hover:bg-surface-2 hover:text-fg">
                {s}
              </button>
            ))}
          </div>
        </div>
      )}
      {engine.etiquetas.length > 0 && (
        <div className="space-y-1">
          <p className="text-[11px] text-fg-subtle">Etiquetas de expresión: se insertan donde está el cursor.</p>
          <div className="flex flex-wrap gap-1">
            {engine.etiquetas.map((t) => (
              <button key={t} type="button" onClick={() => onTag(t)} className="rounded-md border border-line px-1.5 py-0.5 font-mono text-[11px] text-fg-muted hover:bg-surface-2 hover:text-fg">
                {t}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
