'use client';

import React, { useEffect, useState } from 'react';
import { Sliders, Sparkles, Wand2 } from 'lucide-react';
import type { EditingStyle, EditingStyleMode } from '@/lib/editor/editing-styles';
import { editorApi } from './editor-api';

interface Props {
  mode: EditingStyleMode;
  selectedStyleId: string;
  onModeChange: (mode: EditingStyleMode) => void;
  onSelectedStyleChange: (id: string) => void;
  onManageStyles?: () => void;
}

const OPTIONS: Array<{
  id: EditingStyleMode;
  label: string;
  shortDesc: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    id: 'manual',
    label: 'Manual',
    shortDesc: 'Eliges un estilo exacto de tu biblioteca',
    icon: Sliders,
  },
  {
    id: 'auto',
    label: 'Automático (Claude elige)',
    shortDesc: 'Claude evalúa el video y escoge el mejor estilo',
    icon: Sparkles,
  },
  {
    id: 'none',
    label: 'Libre',
    shortDesc: 'Sin estilo predefinido · Claude decide todo',
    icon: Wand2,
  },
];

/**
 * Selector de 3 opciones para "Estilo de edición" (Manual / Automático / Libre)
 * dentro del formulario de nueva edición. En modo "Libre" mantiene 100% el comportamiento por defecto.
 */
export function EditingStyleSelector({ mode, selectedStyleId, onModeChange, onSelectedStyleChange, onManageStyles }: Props) {
  const [styles, setStyles] = useState<EditingStyle[]>([]);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let alive = true;
    editorApi
      .editingStyles()
      .then((r) => {
        if (!alive) return;
        setStyles(r.styles);
        setLoaded(true);
      })
      .catch(() => {
        if (alive) setLoaded(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  const selected = styles.find((s) => s.id === selectedStyleId) ?? null;

  return (
    <div className="space-y-2.5 rounded-xl border border-line bg-surface-2/40 p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <span className="block text-[12.5px] font-semibold text-fg">Estilo de edición (técnica, animaciones y cambios de fondo)</span>
          <span className="text-[11px] text-fg-subtle">Replica el cómo se edita manteniendo siempre los colores y letras de tu marca/cliente.</span>
        </div>
        {onManageStyles && (
          <button
            type="button"
            onClick={onManageStyles}
            className="text-[11.5px] text-fg-muted underline-offset-2 hover:text-fg hover:underline cursor-pointer"
          >
            Extraer / gestionar estilos ({styles.length}) →
          </button>
        )}
      </div>

      <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Estilo de edición">
        {OPTIONS.map((opt) => {
          const Icon = opt.icon;
          const active = mode === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => {
                onModeChange(opt.id);
                if (opt.id === 'manual' && !selectedStyleId && styles[0]) {
                  onSelectedStyleChange(styles[0].id);
                }
              }}
              className={`space-y-1 rounded-xl border p-2.5 text-left transition-colors cursor-pointer ${
                active ? 'border-accent bg-surface' : 'border-line bg-surface/40 hover:border-fg-subtle'
              }`}
            >
              <div className="flex items-center gap-1.5 text-[12px] font-medium text-fg">
                <Icon className={`h-3.5 w-3.5 ${active ? 'text-accent' : 'text-fg-subtle'}`} />
                <span>{opt.label}</span>
              </div>
              <p className="text-[11px] leading-snug text-fg-subtle">{opt.shortDesc}</p>
            </button>
          );
        })}
      </div>

      {mode === 'manual' && (
        <div className="space-y-1.5 pt-1">
          {styles.length > 0 ? (
            <>
              <select
                value={selectedStyleId}
                onChange={(e) => onSelectedStyleChange(e.target.value)}
                aria-label="Seleccionar estilo de edición"
                className="input-clean h-8 w-full px-2.5 text-[12px]"
              >
                <option value="">Elige un estilo guardado…</option>
                {styles.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} (~{s.study.pacing.avgShotDurationSec}s/plano)
                  </option>
                ))}
              </select>
              {selected && (
                <p className="text-[11.5px] text-fg-muted">
                  <b className="font-medium text-fg">{selected.name}:</b> {selected.description || selected.study.pacing.summary}
                </p>
              )}
            </>
          ) : loaded ? (
            <p className="text-[11.5px] text-amber-600 dark:text-amber-400">
              Todavía no tienes estilos extraídos en la biblioteca. Ve a «Estilos de edición» para extraer uno desde un video o enlace.
            </p>
          ) : null}
        </div>
      )}

      {mode === 'auto' && (
        <p className="text-[11.5px] text-fg-muted">
          {styles.length > 0
            ? `Claude evaluará tu video y elegirá automáticamente entre los ${styles.length} estilo${styles.length === 1 ? '' : 's'} de tu biblioteca, explicando cuál escogió y por qué.`
            : 'No hay estilos guardados todavía: si continúas así, Claude editará con su criterio habitual.'}
        </p>
      )}
    </div>
  );
}
