'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, Check, FolderInput, Loader2, Music2, Pause, Play, RotateCcw, Sparkles, Upload, X } from 'lucide-react';
import { FolderPickerModal } from '@/components/material/FolderPickerModal';
import { AudioOrganizer } from './AudioOrganizer';

/** Mismos datos que lib/editor/audio-library.ts (sin importar el módulo de servidor). */
type Kind = 'efecto' | 'musica' | 'ambiente';
const KINDS: Array<[Kind, string]> = [
  ['efecto', 'Efectos'],
  ['musica', 'Música'],
  ['ambiente', 'Ambientes'],
];
interface Item {
  id: string;
  nombre: string;
  tipo: Kind;
  etiquetas: string[];
  licencia: string;
  fuente?: string;
  nota?: string;
  soloEnApp?: boolean;
  duracion: number;
  bpm?: number;
  subidoPor: string;
  fecha: string;
  estado: 'activa' | 'retirada';
}
interface Library {
  version: number;
  items: Item[];
}
type Data = { biblioteca: Library; compartida: boolean; aviso?: string };

const API = '/api/editor/audio-library';

interface ImportJob {
  id: string;
  pack: string;
  estado: 'buscando' | 'importando' | 'terminado' | 'error' | 'cancelado';
  total: number;
  hechos: number;
  nuevos: number;
  duplicados: number;
  errores: Array<{ archivo: string; error: string }>;
  actual?: string;
  error?: string;
}

async function readJson(r: Response): Promise<Data> {
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'No se pudo usar la biblioteca.');
  return d as Data;
}

const fmtDur = (s: number) => (s >= 60 ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}` : `${s.toFixed(1)} s`);

interface Draft {
  file: File | null;
  nombre: string;
  tipo: Kind;
  etiquetas: string;
  licencia: string;
  fuente: string;
  nota: string;
}
const emptyDraft = (): Draft => ({ file: null, nombre: '', tipo: 'efecto', etiquetas: '', licencia: '', fuente: '', nota: '' });

const JOB_STATUS_LABEL: Record<ImportJob['estado'], string> = {
  buscando: 'Buscando audios',
  importando: 'Importando',
  cancelado: 'Importación detenida',
  error: 'Error al importar',
  terminado: 'Importación terminada',
};

const isJobRunning = (job: ImportJob | null): boolean => !!job && (job.estado === 'buscando' || job.estado === 'importando');

function AudioImportJobCard({ job, onCancel, onDismiss }: { job: ImportJob; onCancel: () => void; onDismiss: () => void }) {
  const running = isJobRunning(job);
  const pct = job.total ? Math.round((job.hechos / job.total) * 100) : 0;
  return (
    <div className="space-y-2 rounded-xl border border-line bg-surface p-4 text-[12px]">
      <div className="flex flex-wrap items-center gap-2">
        {running ? <Loader2 className="h-4 w-4 animate-spin text-accent" /> : <Check className="h-4 w-4 text-accent" />}
        <span className="font-medium text-fg">
          {JOB_STATUS_LABEL[job.estado]} · «{job.pack}»
        </span>
        <span className="text-fg-subtle">
          {job.hechos}/{job.total} · {job.nuevos} nuevos · {job.duplicados} repetidos{job.errores.length ? ` · ${job.errores.length} con error` : ''}
        </span>
        <span className="ml-auto flex gap-2">
          {running ? (
            <button type="button" onClick={onCancel} className="btn-secondary h-7 px-2.5 text-[11px]">
              Detener
            </button>
          ) : (
            <button type="button" onClick={onDismiss} className="btn-secondary h-7 px-2.5 text-[11px]">
              Cerrar
            </button>
          )}
        </span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-surface-2">
        <div className="h-full bg-accent transition-all" style={{ width: `${pct}%` }} />
      </div>
      {job.actual && <p className="truncate text-fg-subtle">{job.actual}</p>}
      {job.error && <p className="text-fg-muted">{job.error}</p>}
      {job.errores.length > 0 && !running && (
        <details className="text-fg-subtle">
          <summary className="cursor-pointer">Ver los que no se pudieron importar</summary>
          <ul className="mt-1 space-y-0.5">
            {job.errores.slice(0, 50).map((e) => (
              <li key={e.archivo} className="truncate">
                {e.archivo}: {e.error}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function AudioUploadForm({
  draft,
  busy,
  onChange,
  onCancel,
  onUpload,
}: {
  draft: Draft;
  busy: boolean;
  onChange: React.Dispatch<React.SetStateAction<Draft | null>>;
  onCancel: () => void;
  onUpload: () => void;
}) {
  const canUpload = !!draft.file && draft.nombre.trim().length >= 2;
  return (
    <div className="space-y-3 rounded-xl border border-accent/40 bg-surface p-4">
      <label className="flex cursor-pointer items-center gap-3 rounded-lg border border-dashed border-line px-3 py-3 text-[12px] text-fg-muted hover:border-accent/60">
        <Upload className="h-4 w-4" />
        <span className="min-w-0 flex-1 truncate">{draft.file ? draft.file.name : 'Elige un archivo (.mp3, .wav, .m4a, .aac, .ogg, .flac · máx. 60 MB)'}</span>
        <input
          type="file"
          accept=".mp3,.wav,.m4a,.aac,.ogg,.flac,audio/*"
          className="sr-only"
          onChange={(e) => {
            const f = e.target.files?.[0] ?? null;
            onChange((d) => d && { ...d, file: f, nombre: d.nombre || (f ? f.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ') : '') });
          }}
        />
      </label>
      <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
        <input value={draft.nombre} onChange={(e) => onChange({ ...draft, nombre: e.target.value })} maxLength={80} placeholder="Nombre (p. ej. «Whoosh largo cinematográfico»)" className="input-clean h-9 px-3 text-[13px]" />
        <div className="flex rounded-lg border border-line p-0.5 text-[12px]" role="radiogroup" aria-label="Tipo de audio">
          {KINDS.map(([k, label]) => (
            <button key={k} type="button" role="radio" aria-checked={draft.tipo === k} onClick={() => onChange({ ...draft, tipo: k })} className={`rounded-md px-3 py-1.5 ${draft.tipo === k ? 'bg-surface-2 font-medium text-fg' : 'text-fg-muted hover:text-fg'}`}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <input value={draft.licencia} onChange={(e) => onChange({ ...draft, licencia: e.target.value })} maxLength={200} placeholder="Origen o licencia (opcional)" className="input-clean h-9 w-full px-3 text-[12px]" />
      <div className="grid gap-2 sm:grid-cols-2">
        <input value={draft.etiquetas} onChange={(e) => onChange({ ...draft, etiquetas: e.target.value })} placeholder="Etiquetas separadas por comas: transición, épico, gym" className="input-clean h-9 px-3 text-[12px]" />
        <input value={draft.fuente} onChange={(e) => onChange({ ...draft, fuente: e.target.value })} maxLength={300} placeholder="Fuente (URL o sitio, opcional)" className="input-clean h-9 px-3 text-[12px]" />
      </div>
      <input value={draft.nota} onChange={(e) => onChange({ ...draft, nota: e.target.value })} maxLength={300} placeholder="Cuándo usarlo (lo lee Claude): «para revelar una cifra», «intro de tutoriales»…" className="input-clean h-9 w-full px-3 text-[12px]" />
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} className="btn-secondary h-8 px-3 text-[12px]">
          Cancelar
        </button>
        <button type="button" onClick={onUpload} disabled={!canUpload || busy} className="btn-primary h-8 px-3 text-[12px]">
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />} Subir
        </button>
      </div>
    </div>
  );
}

function AudioLibraryItemRow({
  item,
  isPlaying,
  isBusy,
  onTogglePlay,
  onChangeState,
}: {
  item: Item;
  isPlaying: boolean;
  isBusy: boolean;
  onTogglePlay: () => void;
  onChangeState: (accion: 'retirar' | 'reactivar') => void;
}) {
  const kindLabel = KINDS.find(([k]) => k === item.tipo)![1].replace(/s$/, '');
  return (
    <li className={`flex items-start gap-3 rounded-lg border border-line bg-surface px-3 py-2.5 ${item.estado === 'retirada' ? 'opacity-60' : ''}`}>
      <button type="button" onClick={onTogglePlay} className="mt-0.5 rounded-full border border-line p-1.5 text-fg-muted hover:text-fg" aria-label={isPlaying ? `Pausar ${item.nombre}` : `Escuchar ${item.nombre}`}>
        {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
      </button>
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="flex flex-wrap items-center gap-x-2 text-[13px] text-fg">
          <span className="font-medium">{item.nombre}</span>
          <span className="text-[11px] text-fg-subtle">
            {kindLabel} · {fmtDur(item.duracion)}
            {item.bpm ? ` · ${item.bpm} BPM` : ''}
          </span>
        </p>
        {item.nota && <p className="text-[12px] text-fg-muted">{item.nota}</p>}
        <p className="text-[11px] text-fg-subtle">
          {item.etiquetas.length ? `${item.etiquetas.join(', ')} · ` : ''}
          {item.licencia ? `Origen: ${item.licencia} · ` : ''}
          {item.fuente ? `${item.fuente} · ` : ''}
          {item.subidoPor}, {new Date(item.fecha).toLocaleDateString('es')}
        </p>
      </div>
      {item.estado === 'activa' ? (
        <button type="button" disabled={isBusy} onClick={() => onChangeState('retirar')} className="rounded p-1 text-fg-subtle hover:bg-surface-2 hover:text-fg" aria-label={`Retirar ${item.nombre}`} title="Retirar (Claude dejará de usarlo)">
          {isBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <X className="h-3.5 w-3.5" />}
        </button>
      ) : (
        <button type="button" disabled={isBusy} onClick={() => onChangeState('reactivar')} className="rounded p-1 text-fg-subtle hover:bg-surface-2 hover:text-fg" aria-label={`Reactivar ${item.nombre}`}>
          <RotateCcw className="h-3.5 w-3.5" />
        </button>
      )}
    </li>
  );
}

/**
 * Biblioteca de audio del equipo: efectos, música, ambientes y audios virales que Claude puede usar
 * en sus ediciones. Cualquier audio vale (el uso es responsabilidad del cliente). Compartida en R2;
 * lo que se suba directo al bucket aparece solo.
 */
export function AudioLibraryPanel() {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Kind | 'todo'>('todo');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const [showRetired, setShowRetired] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await readJson(await fetch(API, { cache: 'no-store' })));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo leer la biblioteca.');
    }
  }, []);
  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load]);

  const [picking, setPicking] = useState(false);
  const [organizing, setOrganizing] = useState(false);
  const [job, setJob] = useState<ImportJob | null>(null);
  // Seguir la importación en curso; al terminar, recargar el catálogo
  useEffect(() => {
    if (!job || !['buscando', 'importando'].includes(job.estado)) return;
    const t = setInterval(async () => {
      try {
        const r = await fetch(`${API}/import?id=${job.id}`, { cache: 'no-store' });
        const d = await r.json();
        if (!r.ok) throw new Error(d.error || 'No se pudo seguir la importación.');
        setJob(d.importacion);
        if (!['buscando', 'importando'].includes(d.importacion.estado)) void load();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'No se pudo seguir la importación.');
        setJob(null);
      }
    }, 1500);
    return () => clearInterval(t);
  }, [job, load]);
  // Al abrir la pestaña: retomar una importación que siga en marcha
  useEffect(() => {
    fetch(`${API}/import`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : { importaciones: [] }))
      .then((d) => {
        const running = (d.importaciones as ImportJob[]).find((j) => ['buscando', 'importando'].includes(j.estado));
        if (running) setJob(running);
      })
      .catch(() => undefined);
  }, []);
  const importFolder = async (carpeta: string) => {
    setPicking(false);
    try {
      const r = await fetch(`${API}/import`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accion: 'importar', carpeta }) });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'No se pudo importar la carpeta.');
      setJob(d.importacion);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo importar la carpeta.');
    }
  };
  const cancelJob = async () => {
    if (!job) return;
    await fetch(`${API}/import`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accion: 'cancelar', id: job.id }) }).catch(() => undefined);
  };

  // Un solo <audio> montado mientras algo suena: pausar = desmontarlo
  const toggle = (id: string) => setPlaying((cur) => (cur === id ? null : id));

  const upload = async () => {
    if (!draft?.file) return;
    setBusy('subir');
    setError(null);
    try {
      const fd = new FormData();
      fd.append('archivo', draft.file);
      fd.append(
        'datos',
        JSON.stringify({
          nombre: draft.nombre.trim(),
          tipo: draft.tipo,
          etiquetas: draft.etiquetas.split(',').map((t) => t.trim()).filter(Boolean),
          licencia: draft.licencia.trim(),
          fuente: draft.fuente.trim() || undefined,
          nota: draft.nota.trim() || undefined,
        })
      );
      setData(await readJson(await fetch(API, { method: 'POST', body: fd })));
      setDraft(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo subir.');
    } finally {
      setBusy(null);
    }
  };

  const setState = async (id: string, accion: 'retirar' | 'reactivar') => {
    setBusy(id);
    setError(null);
    try {
      setData(await readJson(await fetch(API, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accion, id }) })));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar.');
    } finally {
      setBusy(null);
    }
  };

  if (!data && !error) {
    return (
      <div className="flex items-center gap-2 text-[13px] text-fg-muted">
        <Loader2 className="h-4 w-4 animate-spin" /> Cargando la biblioteca…
      </div>
    );
  }
  const items = data?.biblioteca.items ?? [];
  const visible = items.filter((it) => (showRetired ? it.estado === 'retirada' : it.estado === 'activa')).filter((it) => filter === 'todo' || it.tipo === filter);
  const count = (k: Kind) => items.filter((it) => it.estado === 'activa' && it.tipo === k).length;
  const syncNow = async () => {
    setBusy('sync');
    try {
      setData(await readJson(await fetch(`${API}?sync=1`, { cache: 'no-store' })));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo revisar el bucket.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="space-y-5">
      {playing && <audio key={playing} src={`${API}?id=${encodeURIComponent(playing)}`} autoPlay onEnded={() => setPlaying(null)} onError={() => setPlaying(null)} className="hidden" />}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-[75ch] space-y-1">
          <h2 className="flex items-center gap-2 text-[15px] font-semibold text-fg">
            <Music2 className="h-4 w-4 text-accent" /> Biblioteca de audio
          </h2>
          <p className="text-[12px] text-fg-muted">
            Efectos, música, ambientes y audios virales que Claude puede usar en las ediciones, además de los que genera la app. Vale cualquier audio. También puedes subir audios
            directamente al bucket (en cualquier carpeta): aparecen aquí solos, con el nombre del archivo y las carpetas como etiquetas.
            {data?.compartida ? ' Compartida por todo el equipo.' : ''}
          </p>
        </div>
        {!draft && (
          <div className="flex gap-2">
            {data?.compartida && (
              <button type="button" onClick={() => void syncNow()} disabled={busy === 'sync'} className="btn-secondary h-9 px-3 text-[12px]" title="Busca audios nuevos subidos directamente al bucket">
                {busy === 'sync' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Music2 className="h-3.5 w-3.5" />} Revisar bucket
              </button>
            )}
            <button type="button" onClick={() => setOrganizing(true)} className="btn-secondary h-9 px-3 text-[12px]" title="Ordenar etiquetas y que Claude proponga nombres, etiquetas y notas de uso">
              <Sparkles className="h-3.5 w-3.5" /> Organizar
            </button>
            <button
              type="button"
              onClick={() => setPicking(true)}
              disabled={!!job && ['buscando', 'importando'].includes(job.estado)}
              className="btn-secondary h-9 px-3 text-[12px]"
              title="Importa todos los audios de una carpeta y sus subcarpetas (packs, cursos…)"
            >
              <FolderInput className="h-3.5 w-3.5" /> Importar carpeta
            </button>
            <button type="button" onClick={() => setDraft(emptyDraft())} className="btn-primary h-9 px-3 text-[12px]">
              <Upload className="h-3.5 w-3.5" /> Subir audio
            </button>
          </div>
        )}
      </div>

      {data?.aviso && <p className="rounded-lg border border-line bg-surface px-3 py-2 text-[12px] text-fg-muted">{data.aviso}</p>}
      {error && (
        <p className="flex items-center gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-[12px] text-red-600 dark:text-red-300">
          <AlertCircle className="h-4 w-4 shrink-0" /> {error}
        </p>
      )}

      {job && <AudioImportJobCard job={job} onCancel={() => void cancelJob()} onDismiss={() => setJob(null)} />}

      {organizing && <AudioOrganizer onClose={() => setOrganizing(false)} onSaved={() => void load()} />}

      <FolderPickerModal
        open={picking}
        title="Importar carpeta de audios"
        hint="Elige la carpeta del pack o del curso: se importan todos los audios de esa carpeta y de sus subcarpetas. Los nombres de las carpetas sirven de etiquetas y para saber si es efecto, música o ambiente."
        onClose={() => setPicking(false)}
        onPick={(ruta) => void importFolder(ruta)}
      />

      {draft && (
        <AudioUploadForm
          draft={draft}
          busy={busy === 'subir'}
          onChange={setDraft}
          onCancel={() => setDraft(null)}
          onUpload={() => void upload()}
        />
      )}

      <div className="flex flex-wrap items-center gap-2 text-[12px]">
        {(['todo', ...KINDS.map(([k]) => k)] as Array<Kind | 'todo'>).map((k) => (
          <button key={k} type="button" onClick={() => setFilter(k)} className={`rounded-md border px-2.5 py-1 ${filter === k ? 'border-accent/50 bg-surface-2 text-fg' : 'border-line text-fg-muted hover:text-fg'}`}>
            {k === 'todo' ? 'Todo' : `${KINDS.find(([x]) => x === k)![1]} · ${count(k)}`}
          </button>
        ))}
        <button type="button" onClick={() => setShowRetired((v) => !v)} className="ml-auto text-fg-subtle hover:text-fg-muted">
          {showRetired ? 'Ver activos' : `Ver retirados (${items.filter((it) => it.estado === 'retirada').length})`}
        </button>
      </div>

      {visible.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line px-4 py-8 text-center text-[12px] text-fg-muted">
          {showRetired ? 'No hay audios retirados.' : 'Todavía no hay audios aquí. Mientras tanto Claude usa los efectos y la música que genera la app.'}
        </p>
      ) : (
        <ul className="space-y-2">
          {visible.map((it) => (
            <AudioLibraryItemRow
              key={it.id}
              item={it}
              isPlaying={playing === it.id}
              isBusy={busy === it.id}
              onTogglePlay={() => toggle(it.id)}
              onChangeState={(accion) => void setState(it.id, accion)}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
