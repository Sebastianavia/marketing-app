'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { ChevronDown, Download, History, Loader2, RefreshCw, User } from 'lucide-react';
import { errorMessage } from '@/lib/errors';

/** Historial de audios de voz local, agrupado por el dueño de la voz clonada (lib/voice/voice-history.ts). */

interface Audio {
  id: string;
  fecha: string;
  texto: string;
  motor: string;
  segundos: number;
  origen: 'voice-studio' | 'editor' | 'voicestudio-app';
  editId?: string;
  disponible: boolean;
}

interface Group {
  vozId: string | null;
  dueno: string;
  existe: boolean;
  total: number;
  segundos: number;
  ultimo: string;
  audios: Audio[];
}

const ORIGIN: Record<Audio['origen'], string> = {
  'voice-studio': 'Voice Studio',
  editor: 'Claude · editor',
  'voicestudio-app': 'App VoiceStudio',
};

const fmtDate = (iso: string) =>
  new Date(iso).toLocaleString('es', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
const fmtDur = (s: number) => (s >= 60 ? `${Math.floor(s / 60)} min ${Math.round(s % 60)} s` : `${s.toFixed(1)} s`);
const PAGE = 20;

/** `version` cambia tras cada audio nuevo para recargar. */
export function VoiceHistory({ version }: { version: number }) {
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [shown, setShown] = useState(PAGE);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/voicestudio/history', { cache: 'no-store' });
      const j = (await res.json()) as { grupos?: Group[]; error?: string };
      if (!res.ok) throw new Error(j.error || 'No se pudo leer el historial.');
      setGroups(j.grupos ?? []);
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load, version]);

  const key = (g: Group) => g.vozId ?? '_sin_voz';

  return (
    <section className="surface-card space-y-3 p-4" aria-label="Historial por voz">
      <div className="flex items-center gap-2">
        <History className="h-4 w-4 text-accent" />
        <h3 className="flex-1 text-sm font-medium text-fg">Historial por voz</h3>
        <button type="button" onClick={() => void load()} className="btn-secondary h-7 px-2 text-[11.5px]" aria-label="Actualizar historial">
          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
        </button>
      </div>
      {error && <p className="text-[12px] text-rose-600 dark:text-rose-400">{error}</p>}
      {groups && !groups.length && <p className="text-[12px] text-fg-muted">Aún no hay audios generados con voz local.</p>}
      <ul className="space-y-2">
        {groups?.map((g) => {
          const k = key(g);
          const isOpen = open === k;
          return (
            <li key={k} className="rounded-lg border border-line">
              <button
                type="button"
                onClick={() => {
                  setOpen(isOpen ? null : k);
                  setShown(PAGE);
                }}
                aria-expanded={isOpen}
                className="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-surface-2"
              >
                <User className={`h-4 w-4 shrink-0 ${g.existe ? 'text-emerald-500' : 'text-fg-subtle'}`} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium text-fg">{g.dueno}</span>
                  <span className="block text-[11.5px] tabular-nums text-fg-subtle">
                    {g.total} {g.total === 1 ? 'audio' : 'audios'} · {fmtDur(g.segundos)} · último {fmtDate(g.ultimo)}
                  </span>
                </span>
                <ChevronDown className={`h-4 w-4 shrink-0 text-fg-subtle transition-transform ${isOpen ? 'rotate-180' : ''}`} />
              </button>
              {isOpen && (
                <ul className="space-y-2 border-t border-line p-3">
                  {g.audios.slice(0, shown).map((a) => (
                    <li key={a.id} className="space-y-1.5 rounded-md bg-surface-2 p-2.5">
                      <p className="text-[12.5px] leading-snug text-fg">{a.texto || <span className="text-fg-subtle">(sin texto)</span>}</p>
                      <p className="text-[11px] tabular-nums text-fg-subtle">
                        {fmtDate(a.fecha)} · {fmtDur(a.segundos)} · {a.motor} · {ORIGIN[a.origen]}
                      </p>
                      {a.disponible ? (
                        <div className="flex items-center gap-2">
                          <audio controls preload="none" src={`/api/voicestudio/history/audio?id=${encodeURIComponent(a.id)}`} className="h-8 min-w-0 flex-1" />
                          <a href={`/api/voicestudio/history/audio?id=${encodeURIComponent(a.id)}&descargar=1`} className="btn-secondary h-8 w-8 shrink-0" aria-label="Descargar audio">
                            <Download className="h-3.5 w-3.5" />
                          </a>
                        </div>
                      ) : (
                        <p className="text-[11px] text-fg-subtle">El archivo ya no existe.</p>
                      )}
                    </li>
                  ))}
                  {g.audios.length > shown && (
                    <button type="button" onClick={() => setShown((n) => n + PAGE)} className="w-full text-center text-[12px] text-accent hover:underline">
                      Ver {Math.min(PAGE, g.audios.length - shown)} más
                    </button>
                  )}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
