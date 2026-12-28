'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, ArrowDown, ArrowUp, Clapperboard, FileVideo, FolderOpen, Loader2, Plus, Send, UploadCloud, X } from 'lucide-react';
import type { EditProfile } from '@/config/editor-looks';
import type { EditProject } from '@/lib/editor/types';
import { editorApi, uploadEdit, uploadPart, type SystemStatus } from './editor-api';
import { MaterialFolderField } from '@/components/material/MaterialFolderBar';
import { materialApi, type TaggedFolderInput } from '@/components/material/material-api';
import { LookDots, LookPreview } from './LookPreview';
import { EditingStyleSelector } from './EditingStyleSelector';
import type { EditingStyleMode } from '@/lib/editor/editing-styles';
import { DEFAULT_EDIT_PEDIDO } from './default-pedido';

/**
 * 1. Tu pedido (texto + uno o varios videos)  2. Elige tu estilo  → "Editar video".
 * El video se sube a la carpeta de la edición y el análisis arranca solo. Con varios videos, cada
 * uno se sube por separado y el servidor los une en el orden de la lista (lib/editor/parts.ts).
 */

const MAX_VIDEOS = 20;

type LocalVideo = SystemStatus['videos'][number];
interface VideoItem {
  key: string;
  file?: File;
  local?: LocalVideo;
  seconds: number;
}

const itemName = (x: VideoItem) => x.file?.name ?? x.local?.titulo ?? 'video';
const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, '0')}`;
/** Orden natural por nombre («clip 2» antes que «clip 10»). */
const byName = (a: File, b: File) => a.name.localeCompare(b.name, 'es', { numeric: true, sensitivity: 'base' });

const VIDEO_ACCEPT = 'video/mp4,video/quicktime,video/webm,video/x-matroska,video/x-msvideo,.mp4,.mov,.m4v,.webm,.mkv,.avi';

interface Props {
  perfiles: EditProfile[];
  system: SystemStatus | null;
  onCreated: (edit: EditProject) => void;
  onEditProfiles: (id?: string) => void;
  onManageEditingStyles?: () => void;
}

function duration(file: File): Promise<number> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement('video');
    v.preload = 'metadata';
    v.onloadedmetadata = () => {
      resolve(Number.isFinite(v.duration) ? v.duration : 0);
      URL.revokeObjectURL(url);
    };
    v.onerror = () => {
      resolve(0);
      URL.revokeObjectURL(url);
    };
    v.src = url;
  });
}

export function NewEdit({ perfiles, system, onCreated, onEditProfiles, onManageEditingStyles }: Props) {
  const [pedido, setPedido] = useState(DEFAULT_EDIT_PEDIDO);
  const [titulo, setTitulo] = useState('');
  const [items, setItems] = useState<VideoItem[]>([]);
  const [picking, setPicking] = useState(false);
  const [perfilId, setPerfilId] = useState<string>(perfiles[0]?.id ?? '');
  const [editingStyleMode, setEditingStyleMode] = useState<EditingStyleMode>('none');
  const [selectedStyleId, setSelectedStyleId] = useState<string>('');
  const [revisarAntes, setRevisarAntes] = useState(true);
  const [transcribir, setTranscribir] = useState(true);
  const [material, setMaterial] = useState<string | null>(null);
  const [carpetasEtiquetadas, setCarpetasEtiquetadas] = useState<TaggedFolderInput[]>([]);
  // Marca del video: si tiene estándar de edición del cliente, Claude lo sigue por encima del manual
  const [marcas, setMarcas] = useState<Array<{ id: string; nombre: string; estandar?: string; perfilId?: string; estado: string }>>([]);
  const [marcaId, setMarcaId] = useState('');
  useEffect(() => {
    let alive = true;
    fetch('/api/editor/brands', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : { marcas: [] }))
      .then((d) => alive && setMarcas((d.marcas ?? []).filter((m: { estado: string }) => m.estado === 'activa')))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const perfil = perfiles.find((p) => p.id === perfilId) ?? perfiles[0];
  const blockers = useMemo(() => {
    const list: string[] = [];
    if (system && !system.ffmpeg) list.push('No se encontró FFmpeg en este PC.');
    if (system && system.ffmpeg && !system.subtitulos) list.push('Tu FFmpeg no puede poner subtítulos (falta libass).');
    if (system && !system.elevenlabs) list.push('Falta ELEVENLABS_API_KEY para transcribir.');
    return list;
  }, [system]);

  const addFiles = async (list: File[]) => {
    setError(null);
    const files = list.filter((f) => f.type.startsWith('video/') || /\.(mp4|mov|m4v|webm|mkv|avi)$/i.test(f.name)).sort(byName);
    if (!files.length) return;
    const room = MAX_VIDEOS - items.length;
    if (files.length > room) setError(`Máximo ${MAX_VIDEOS} videos por edición: se añadieron los primeros ${Math.max(0, room)}.`);
    const added = await Promise.all(
      files.slice(0, Math.max(0, room)).map(async (file) => ({ key: `${file.name}-${file.size}-${Math.random().toString(36).slice(2, 8)}`, file, seconds: await duration(file) }))
    );
    setItems((cur) => [...cur, ...added].slice(0, MAX_VIDEOS));
    if (!titulo && added[0]) setTitulo(added[0].file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').slice(0, 60));
  };
  const addLocal = (v: LocalVideo) => {
    setError(null);
    if (items.length >= MAX_VIDEOS) return setError(`Máximo ${MAX_VIDEOS} videos por edición.`);
    setItems((cur) => [...cur, { key: `local-${v.ruta}-${Math.random().toString(36).slice(2, 8)}`, local: v, seconds: 0 }]);
    setPicking(false);
    if (!titulo) setTitulo(v.titulo.slice(0, 60));
  };
  const removeItem = (key: string) => setItems((cur) => cur.filter((x) => x.key !== key));
  const moveItem = (i: number, dir: -1 | 1) =>
    setItems((cur) => {
      const j = i + dir;
      if (j < 0 || j >= cur.length) return cur;
      const next = cur.slice();
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });

  const totalSeconds = items.reduce((s, x) => s + x.seconds, 0);
  const cost = totalSeconds && system ? (totalSeconds / 60) * system.costoMinuto : null;
  const hasVideo = items.length > 0;
  const canSend = hasVideo && !!perfil && !busy && blockers.length === 0 && (editingStyleMode !== 'manual' || Boolean(selectedStyleId));

  const send = async () => {
    if (!perfil || !hasVideo) return;
    if (editingStyleMode === 'manual' && !selectedStyleId) {
      setError('Elige un estilo de edición de tu biblioteca o cambia a Automático / Libre.');
      return;
    }
    setBusy(true);
    setError(null);
    const meta = {
      titulo: titulo.trim(),
      pedido: pedido.trim(),
      perfilId: perfil.id,
      revisarAntes: revisarAntes && transcribir,
      ...(transcribir ? {} : { transcribir: false }),
      ...(material ? { carpetaMaterial: material } : {}),
      ...(carpetasEtiquetadas.length ? { carpetasEtiquetadas } : {}),
      ...(marcaId ? { marcaId } : {}),
      editing_style_mode: editingStyleMode,
      ...(editingStyleMode === 'manual' && selectedStyleId ? { selected_style_id: selectedStyleId } : {}),
    };
    try {
      // Antes de subir el video: si alguna carpeta ya no vale, el error llega claro y sin esperar la subida
      if (material) {
        const b = await materialApi.browse(material);
        if (!b.usable) throw new Error(`Carpeta de material: ${b.problema ?? 'no se puede usar'}`);
      }
      for (const ex of carpetasEtiquetadas) {
        const b = await materialApi.browse(ex.carpeta);
        if (!b.usable) throw new Error(`Carpeta «${ex.etiqueta}»: ${b.problema ?? 'no se puede usar'}`);
      }
      let edit: EditProject;
      if (items.length === 1) {
        const only = items[0];
        edit = only.local ? await editorApi.fromProjects({ ...meta, rutaLocal: only.local.ruta }) : await uploadEdit(only.file!, meta, (pct) => setProgress(pct));
      } else {
        // Varios: se sube cada archivo (los de Proyectos no se suben) y luego se crea la edición con la lista en orden
        const totalBytes = items.reduce((s, x) => s + (x.file?.size ?? 0), 0) || 1;
        let done = 0;
        const subidas: string[] = [];
        try {
          const partes: Array<{ nombre: string; subida?: string; rutaLocal?: string }> = [];
          for (const x of items) {
            if (x.local) {
              partes.push({ nombre: x.local.titulo, rutaLocal: x.local.ruta });
              continue;
            }
            const up = await uploadPart(x.file!, (loaded) => setProgress(Math.min(99, Math.round(((done + loaded) / totalBytes) * 100))));
            done += x.file!.size;
            subidas.push(up.id);
            partes.push({ nombre: x.file!.name, subida: up.id });
          }
          setProgress(100);
          edit = await editorApi.fromParts({ ...meta, partes });
        } catch (err) {
          // Lo ya subido no se queda ocupando espacio
          await Promise.all(subidas.map((id) => editorApi.removeUpload(id)));
          throw err;
        }
      }
      setItems([]);
      setTitulo('');
      setMaterial(null);
      setCarpetasEtiquetadas([]);
      setProgress(null);
      onCreated(edit);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo crear la edición.');
      setProgress(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="overflow-hidden rounded-2xl border border-line bg-surface">
      <div className="grid lg:grid-cols-2">
        {/* 1. Pedido */}
        <section className="space-y-4 border-b border-line p-5 sm:p-6 lg:border-b-0 lg:border-r">
          <h2 className="flex items-baseline gap-2 text-[15px] font-semibold text-fg">
            <span className="font-display text-[20px] text-fg-subtle">1</span> Tu pedido
          </h2>
          <label className="block space-y-1 text-[12px] text-fg-muted">
            <span className="block">Describe lo que quieres, como se lo dirías a un editor</span>
            <textarea value={pedido} onChange={(e) => setPedido(e.target.value)} maxLength={30000} rows={8} className="input-clean w-full resize-y px-3 py-2 text-[13px]" />
          </label>
          <div className="space-y-1.5 text-[11px] text-fg-subtle">
            <div className="flex flex-wrap items-center gap-2">
              <MaterialFolderField
                value={material}
                onChange={setMaterial}
                taggedFolders={carpetasEtiquetadas}
                onTaggedFoldersChange={setCarpetasEtiquetadas}
              />
            </div>
            <p>
              Opcional: tomas de apoyo, logos, música o el guion en «Carpeta de material». Con «+ Otra carpeta con etiqueta» puedes añadir carpetas temáticas (ej. resultados de estudiantes o clientes) que Claude solo usará si las instrucciones, el guion o el material lo indican.
            </p>
          </div>
          {marcas.length > 0 && (
            <label className="flex flex-wrap items-center gap-2 text-[12px] text-fg-muted">
              <span className="font-medium text-fg">Marca</span>
              <select
                value={marcaId}
                onChange={(e) => {
                  setMarcaId(e.target.value);
                  // El estilo por defecto de la marca se elige solo
                  const m = marcas.find((x) => x.id === e.target.value);
                  if (m?.perfilId && perfiles.some((x) => x.id === m.perfilId)) setPerfilId(m.perfilId);
                }}
                className="input-clean h-8 px-2 text-[12px]"
                aria-label="Marca del video"
              >
                <option value="">Sin marca (manual general)</option>
                {marcas.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.nombre}
                    {m.estandar?.trim() ? ' · con estándar de edición' : ''}
                  </option>
                ))}
              </select>
              <span className="text-[11px] text-fg-subtle">Elige también su estilo por defecto. Si la marca tiene estándar de edición, Claude lo sigue por encima del manual.</span>
            </label>
          )}

          {hasVideo && (
            <VideoList items={items} busy={busy} onMove={moveItem} onRemove={removeItem} totalSeconds={totalSeconds} />
          )}
          {items.length < MAX_VIDEOS && (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                void addFiles(Array.from(e.dataTransfer.files ?? []));
              }}
              className={`flex flex-col items-center gap-2 rounded-xl border border-dashed text-center transition-colors ${hasVideo ? 'p-3' : 'p-6'} ${
                dragging ? 'border-accent bg-surface-2' : 'border-line-strong'
              }`}
            >
              {!hasVideo && (
                <>
                  <UploadCloud className="h-6 w-6 text-fg-subtle" />
                  <p className="text-[13px] text-fg">Arrastra tu video en bruto aquí (o varios)</p>
                  <p className="text-[11px] text-fg-subtle">
                    Hablando a cámara, con errores y todo · MP4, MOV, WEBM · hasta 30 min en total. Con varios videos se unen en el orden de la lista y Claude los edita como uno solo.
                  </p>
                </>
              )}
              <div className="mt-1 flex flex-wrap justify-center gap-2">
                <button type="button" onClick={() => input.current?.click()} disabled={busy} className="btn-secondary h-8 px-3 text-[12px]">
                  {hasVideo ? <Plus className="h-3.5 w-3.5" /> : <FileVideo className="h-3.5 w-3.5" />} {hasVideo ? 'Añadir más videos' : 'Elegir archivos'}
                </button>
                <button type="button" onClick={() => setPicking((v) => !v)} className="btn-secondary h-8 px-3 text-[12px]" disabled={busy || !system?.videos.length}>
                  <FolderOpen className="h-3.5 w-3.5" /> De mis proyectos {system ? `(${system.videos.length})` : ''}
                </button>
              </div>
              <input
                ref={input}
                type="file"
                multiple
                accept={VIDEO_ACCEPT}
                className="hidden"
                onChange={(e) => {
                  void addFiles(Array.from(e.target.files ?? []));
                  e.target.value = '';
                }}
              />
            </div>
          )}
          {picking && items.length < MAX_VIDEOS && system && (
            <div className="max-h-56 space-y-1 overflow-y-auto rounded-xl border border-line p-1.5 desktop-scroll">
              {system.videos.map((v) => (
                <button
                  key={v.ruta}
                  type="button"
                  onClick={() => addLocal(v)}
                  className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left text-[12px] hover:bg-surface-2 cursor-pointer"
                >
                  <span className="truncate text-fg">{v.titulo}</span>
                  <span className="shrink-0 text-fg-subtle">{v.categoria}</span>
                </button>
              ))}
            </div>
          )}

          <label className="block space-y-1 text-[12px] text-fg-muted">
            <span className="block">Nombre de la edición</span>
            <input value={titulo} onChange={(e) => setTitulo(e.target.value)} maxLength={80} placeholder="Ej.: Reel lanzamiento" className="input-clean h-9 w-full px-3 text-[13px]" />
          </label>

          <div className="space-y-2">
            <label className="flex cursor-pointer items-start gap-2 text-[12px] text-fg">
              <input type="checkbox" checked={transcribir} onChange={(e) => setTranscribir(e.target.checked)} className="mt-0.5 h-4 w-4 accent-[var(--accent)]" />
              <span>
                Transcribir la voz
                <span className="block text-[11px] text-fg-subtle">
                  Para subtítulos y para que Claude entienda lo que se dice. Desmárcalo si el video no tiene voz (música, B-roll, producto): se edita con lo visual. Si el video no tiene audio, se salta solo.
                </span>
              </span>
            </label>
            <label className={`inline-flex items-center gap-2 text-[12px] ${transcribir ? 'cursor-pointer text-fg' : 'text-fg-subtle'}`}>
              <input type="checkbox" checked={revisarAntes && transcribir} disabled={!transcribir} onChange={(e) => setRevisarAntes(e.target.checked)} className="h-4 w-4 accent-[var(--accent)]" />
              Enséñame el guion antes de crear el video
            </label>
          </div>
        </section>

        {/* 2. Perfil */}
        <section className="space-y-4 p-5 sm:p-6">
          <div className="flex items-center justify-between gap-3">
            <h2 className="flex items-baseline gap-2 text-[15px] font-semibold text-fg">
              <span className="font-display text-[20px] text-fg-subtle">2</span> Elige el estilo
            </h2>
            <button type="button" onClick={() => onEditProfiles(perfil?.id)} className="text-[12px] text-fg-muted underline-offset-2 hover:text-fg hover:underline cursor-pointer">
              Editar estilos →
            </button>
          </div>
          <div className="flex flex-col gap-4 sm:flex-row">
            {perfil && (
              <div className="shrink-0 space-y-1.5">
                <LookPreview look={perfil} width={150} />
                <p className="max-w-[150px] text-[11px] text-fg-subtle">Vista previa aproximada</p>
              </div>
            )}
            <div className="grid flex-1 content-start gap-2 sm:grid-cols-2">
              {perfiles.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setPerfilId(p.id)}
                  aria-pressed={perfil?.id === p.id}
                  className={`space-y-1.5 rounded-xl border p-3 text-left transition-colors cursor-pointer ${
                    perfil?.id === p.id ? 'border-accent bg-surface-2' : 'border-line hover:border-fg-subtle'
                  }`}
                >
                  <LookDots look={p} />
                  <span className="block text-[13px] font-medium text-fg">{p.nombre}</span>
                  <span className="line-clamp-2 block text-[11px] text-fg-subtle">{p.descripcion || 'Sin descripción'}</span>
                </button>
              ))}
              {perfiles.length === 0 && (
                <button type="button" onClick={() => onEditProfiles()} className="rounded-xl border border-dashed border-line p-4 text-[12px] text-fg-subtle hover:text-fg">
                  Crea tu primer estilo
                </button>
              )}
            </div>
          </div>

          <EditingStyleSelector
            mode={editingStyleMode}
            selectedStyleId={selectedStyleId}
            onModeChange={setEditingStyleMode}
            onSelectedStyleChange={setSelectedStyleId}
            onManageStyles={onManageEditingStyles}
          />
        </section>
      </div>

      {/* Barra inferior */}
      <div className="flex flex-col gap-3 border-t border-line bg-surface-2/40 px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <div className="flex flex-wrap gap-x-5 gap-y-1 text-[12px] text-fg-muted">
          <span>
            Estilo <b className="font-medium text-fg">{perfil?.nombre ?? '—'}</b>
          </span>
          <span>
            Formato <b className="font-medium text-fg">{perfil?.formato ?? '—'}</b>
          </span>
          {cost !== null && (
            <span>
              Transcripción aprox. <b className="font-medium text-fg">${cost < 0.01 ? cost.toFixed(4) : cost.toFixed(2)}</b>
            </span>
          )}
        </div>
        <div className="flex items-center gap-3">
          {progress !== null && <span className="tabular-nums text-[12px] text-fg-muted">Subiendo {progress}%</span>}
          <button type="button" onClick={send} disabled={!canSend} className="btn-primary h-10 px-5 text-[13px]">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />} Editar video
          </button>
        </div>
      </div>

      {(error || blockers.length > 0) && (
        <div className="space-y-1 border-t border-line px-5 py-3 sm:px-6">
          {[...(error ? [error] : []), ...blockers].map((m) => (
            <p key={m} className="flex items-start gap-2 text-[12px] text-rose-600 dark:text-rose-400">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {m}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

/** Lista de videos de la edición, en el orden en que se unirán. */
function VideoList({
  items,
  busy,
  totalSeconds,
  onMove,
  onRemove,
}: {
  items: VideoItem[];
  busy: boolean;
  totalSeconds: number;
  onMove: (i: number, dir: -1 | 1) => void;
  onRemove: (key: string) => void;
}) {
  const many = items.length > 1;
  return (
    <div className="space-y-1.5">
      {many && (
        <p className="text-[11px] text-fg-subtle">
          {items.length} videos{totalSeconds ? ` · ${clock(totalSeconds)} en total` : ''} · se unen en este orden (usa las flechas para cambiarlo)
        </p>
      )}
      <ol className="space-y-1.5">
        {items.map((x, i) => (
          <li key={x.key} className="flex items-center gap-3 rounded-xl border border-line bg-surface-2/50 p-2.5">
            <div className="flex h-10 w-8 shrink-0 items-center justify-center rounded-md bg-[#111] text-white/70">
              {many ? <span className="font-mono text-[12px]">{i + 1}</span> : <Clapperboard className="h-4 w-4" />}
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] font-medium text-fg">{itemName(x)}</p>
              <p className="text-[11px] text-fg-subtle">
                {x.file ? `${x.seconds ? `${clock(x.seconds)} · ` : ''}${(x.file.size / 1024 / 1024).toFixed(1)} MB` : `De Proyectos · ${x.local?.categoria}`}
              </p>
            </div>
            {many && (
              <>
                <button type="button" onClick={() => onMove(i, -1)} disabled={busy || i === 0} className="rounded-md p-1.5 text-fg-subtle hover:bg-surface-2 hover:text-fg disabled:opacity-30" aria-label="Subir en el orden">
                  <ArrowUp className="h-3.5 w-3.5" />
                </button>
                <button type="button" onClick={() => onMove(i, 1)} disabled={busy || i === items.length - 1} className="rounded-md p-1.5 text-fg-subtle hover:bg-surface-2 hover:text-fg disabled:opacity-30" aria-label="Bajar en el orden">
                  <ArrowDown className="h-3.5 w-3.5" />
                </button>
              </>
            )}
            <button type="button" onClick={() => onRemove(x.key)} disabled={busy} className="rounded-md p-1.5 text-fg-subtle hover:bg-surface-2 hover:text-fg" aria-label={`Quitar ${itemName(x)}`}>
              <X className="h-4 w-4" />
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}
