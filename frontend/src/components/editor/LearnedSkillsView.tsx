'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, Download, Loader2, RotateCcw, Sparkles, X } from 'lucide-react';

/** Mismos datos que GET /api/editor/skills (lib/ai/claude-code/learned-skills.ts). */
interface Skill {
  nombre: string;
  descripcion: string;
  contenido: string;
  markdown: string;
  estado: 'activa' | 'retirada';
  version: number;
  actualizada: string;
  quien: string;
  motivo?: string;
  historial: Array<{ version: number; fecha: string; quien: string; motivo?: string }>;
}
interface Data {
  skills: Skill[];
  compartido: boolean;
  aviso?: string;
}

async function call(method: 'GET' | 'PUT', body?: unknown): Promise<Data> {
  const r = await fetch('/api/editor/skills', {
    method,
    cache: 'no-store',
    ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'No se pudieron usar las skills.');
  return d as Data;
}

const fecha = (iso: string) => new Date(iso).toLocaleDateString('es', { day: 'numeric', month: 'short', year: 'numeric' });

/**
 * Skills que escriben y mejoran los propios Claude de la app (recetas aprendidas, compartidas por el
 * equipo). Aquí se leen, se retiran o se vuelve a una versión anterior; las escribe Claude.
 */
export function LearnedSkillsView() {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await call('GET'));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudieron leer las skills.');
    }
  }, []);
  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load]);

  const act = async (key: string, body: { accion: 'retirar' | 'reactivar' | 'restaurar'; nombre: string; version?: number }) => {
    setBusy(key);
    setError(null);
    try {
      const d = await call('PUT', body);
      setData((cur) => ({ ...(cur ?? d), skills: d.skills }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar.');
    } finally {
      setBusy(null);
    }
  };

  if (!data && !error) {
    return (
      <div className="flex items-center gap-2 text-[13px] text-fg-muted">
        <Loader2 className="h-4 w-4 animate-spin" /> Cargando las skills…
      </div>
    );
  }
  const skills = data?.skills ?? [];

  return (
    <div className="space-y-3">
      <p className="max-w-[75ch] text-[12px] text-fg-muted">
        Recetas que escriben los propios Claude cuando aprenden algo que funcionó (pasos, herramientas, prompts, costos). Pídele en el chat «actualiza la
        skill con lo que hicimos» y la crea o la mejora; todos los Claude de Lulo la cargan desde su siguiente turno.{' '}
        {data?.compartido ? 'Compartidas por todo el equipo.' : ''}
      </p>
      {(error || data?.aviso) && (
        <p className="flex items-center gap-2 rounded-lg border border-rose-500/30 px-3 py-2 text-[12px] text-rose-600 dark:text-rose-400">
          <AlertCircle className="h-4 w-4 shrink-0" /> {error ?? data?.aviso}
        </p>
      )}
      {!skills.length && <p className="rounded-xl border border-line bg-surface px-4 py-6 text-center text-[13px] text-fg-muted">Todavía no hay skills aprendidas.</p>}
      <ul className="space-y-2">
        {skills.map((s) => (
          <li key={s.nombre} className={`space-y-2 rounded-xl border border-line bg-surface px-4 py-3 ${s.estado === 'retirada' ? 'opacity-60' : ''}`}>
            <div className="flex flex-wrap items-start gap-2">
              <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
              <div className="min-w-0 flex-1 space-y-0.5">
                <p className="font-mono text-[13px] font-medium text-fg">{s.nombre}</p>
                <p className="text-[12px] text-fg-muted">{s.descripcion}</p>
                <p className="text-[11px] text-fg-subtle">
                  v{s.version} · {fecha(s.actualizada)} · {s.quien}
                  {s.estado === 'retirada' ? ' · retirada' : ''}
                  {s.motivo ? ` — ${s.motivo}` : ''}
                </p>
              </div>
              <button type="button" onClick={() => setOpen(open === s.nombre ? null : s.nombre)} className="btn-secondary h-8 px-3 text-[12px]">
                {open === s.nombre ? 'Ocultar' : 'Ver'}
              </button>
              {s.estado === 'activa' ? (
                <button type="button" disabled={busy === s.nombre} onClick={() => void act(s.nombre, { accion: 'retirar', nombre: s.nombre })} className="rounded p-2 text-fg-subtle hover:bg-surface-2 hover:text-fg" aria-label="Retirar skill" title="Retirar (los Claude dejan de cargarla)">
                  {busy === s.nombre ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <X className="h-3.5 w-3.5" />}
                </button>
              ) : (
                <button type="button" disabled={busy === s.nombre} onClick={() => void act(s.nombre, { accion: 'reactivar', nombre: s.nombre })} className="rounded p-2 text-fg-subtle hover:bg-surface-2 hover:text-fg" aria-label="Reactivar skill" title="Reactivar">
                  <RotateCcw className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            {open === s.nombre && (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  {s.historial.length > 0 ? (
                    <details className="text-[11px] text-fg-muted">
                      <summary className="cursor-pointer hover:text-fg">Versiones anteriores ({s.historial.length})</summary>
                      <ul className="mt-1 space-y-1">
                        {s.historial
                          .slice()
                          .reverse()
                          .map((h) => (
                            <li key={h.version} className="flex flex-wrap items-center gap-2">
                              <span>
                                v{h.version} · {fecha(h.fecha)} · {h.quien}
                                {h.motivo ? ` — ${h.motivo}` : ''}
                              </span>
                              <button
                                type="button"
                                disabled={busy === `${s.nombre}:${h.version}`}
                                onClick={() => void act(`${s.nombre}:${h.version}`, { accion: 'restaurar', nombre: s.nombre, version: h.version })}
                                className="rounded border border-line px-2 py-0.5 hover:bg-surface-2 hover:text-fg"
                              >
                                Volver a esta
                              </button>
                            </li>
                          ))}
                      </ul>
                    </details>
                  ) : (
                    <span />
                  )}
                  <a href={`data:text/markdown;charset=utf-8,${encodeURIComponent(s.markdown)}`} download={`${s.nombre}.SKILL.md`} className="btn-secondary h-8 px-3 text-[12px]">
                    <Download className="h-3.5 w-3.5" /> Descargar
                  </a>
                </div>
                <pre className="desktop-scroll max-h-[60vh] overflow-auto whitespace-pre-wrap rounded-lg border border-line bg-background p-3 font-mono text-[12px] leading-relaxed text-fg">{s.contenido}</pre>
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
