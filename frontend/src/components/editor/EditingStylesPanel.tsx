'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ScopeBadge, ScopePicker, type Ambito } from './ScopePicker';
import {
  AlertCircle,
  Check,
  Edit3,
  Eye,
  Film,
  Link2,
  Loader2,
  Music2,
  Palette,
  Scissors,
  Sparkles,
  Trash2,
  Type,
  UploadCloud,
  Video,
  Wand2,
  X,
} from 'lucide-react';
import type { EditingStyle } from '@/lib/editor/editing-styles';
import { editorApi } from './editor-api';

const VIDEO_ACCEPT = 'video/mp4,video/quicktime,video/webm,video/x-matroska,video/x-msvideo,.mp4,.mov,.m4v,.webm,.mkv,.avi';

interface BrandOption {
  id: string;
  nombre: string;
  estado: string;
}

interface Props {
  onStylesChanged?: (count: number) => void;
}

export function EditingStylesPanel({ onStylesChanged }: Props) {
  const [styles, setStyles] = useState<EditingStyle[]>([]);
  const [brands, setBrands] = useState<BrandOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [compartido, setCompartido] = useState(false);
  const [nubeDisponible, setNubeDisponible] = useState(false);
  /** Dónde guardar el estilo que se va a extraer (null = aún no elegido: nube si está, si no local). */
  const [scopeChoice, setScopeChoice] = useState<Ambito | null>(null);
  const scope: Ambito = scopeChoice ?? (nubeDisponible ? 'nube' : 'local');
  const [editScope, setEditScope] = useState<Ambito>('local');
  const [aviso, setAviso] = useState<string | null>(null);
  const [ytdlpDisponible, setYtdlpDisponible] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // Panel de extracción
  const [extractOpen, setExtractOpen] = useState(false);
  const [sourceTab, setSourceTab] = useState<'file' | 'url'>('file');
  const [file, setFile] = useState<File | null>(null);
  const [url, setUrl] = useState('');
  const [customName, setCustomName] = useState('');
  const [brandId, setBrandId] = useState('');
  const [dragging, setDragging] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  // Vista detalle y edición rápida
  const [inspectStyle, setInspectStyle] = useState<EditingStyle | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editBrandId, setEditBrandId] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [res, brandsRes] = await Promise.all([
        editorApi.editingStyles(),
        fetch('/api/editor/brands', { cache: 'no-store' })
          .then((r) => (r.ok ? r.json() : { marcas: [] }))
          .catch(() => ({ marcas: [] })),
      ]);
      setStyles(res.styles);
      setCompartido(res.compartido);
      setNubeDisponible(Boolean(res.nubeDisponible));
      setAviso(res.aviso);
      setYtdlpDisponible(res.ytdlpDisponible);
      setBrands((brandsRes.marcas ?? []).filter((m: BrandOption) => m.estado === 'activa'));
      onStylesChanged?.(res.styles.length);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudieron cargar los estilos de edición.');
    } finally {
      setLoading(false);
    }
  }, [onStylesChanged]);

  useEffect(() => {
    // Un tick después del montaje: la carga cambia estado y no debe hacerlo dentro del efecto
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load]);

  const brandName = (id?: string) => (id ? brands.find((b) => b.id === id)?.nombre : undefined);

  const runExtract = async () => {
    setError(null);
    setExtracting(true);
    try {
      const created =
        sourceTab === 'file'
          ? await editorApi.extractEditingStyleFromFile(file!, { name: customName, brandId, ambito: scope })
          : await editorApi.extractEditingStyleFromUrl(url, { name: customName, brandId, ambito: scope });
      const next = [created, ...styles.filter((s) => s.id !== created.id)];
      setStyles(next);
      onStylesChanged?.(next.length);
      setFile(null);
      setUrl('');
      setCustomName('');
      setBrandId('');
      setExtractOpen(false);
      setInspectStyle(created);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo extraer el estilo.');
    } finally {
      setExtracting(false);
    }
  };

  const startEdit = (s: EditingStyle) => {
    setEditingId(s.id);
    setEditName(s.name);
    setEditDesc(s.description);
    setEditBrandId(s.brandId ?? '');
    setEditScope(s.ambito ?? 'local');
    setConfirmDeleteId(null);
  };

  const saveEdit = async (id: string) => {
    if (!editName.trim()) return;
    setSavingEdit(true);
    setError(null);
    try {
      const updated = await editorApi.updateEditingStyle(id, {
        name: editName.trim(),
        description: editDesc.trim(),
        brandId: editBrandId || null,
        ambito: editScope,
      });
      setStyles((cur) => cur.map((x) => (x.id === id ? updated : x)));
      if (inspectStyle?.id === id) setInspectStyle(updated);
      setEditingId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo actualizar el estilo.');
    } finally {
      setSavingEdit(false);
    }
  };

  const remove = async (id: string) => {
    setDeletingId(id);
    setError(null);
    try {
      await editorApi.deleteEditingStyle(id);
      const next = styles.filter((x) => x.id !== id);
      setStyles(next);
      onStylesChanged?.(next.length);
      if (inspectStyle?.id === id) setInspectStyle(null);
      setConfirmDeleteId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo eliminar el estilo.');
    } finally {
      setDeletingId(null);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2 text-[13px] text-fg-muted">
        <Loader2 className="h-4 w-4 animate-spin" /> Cargando estilos de edición…
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Cabecera */}
      <div className="flex flex-wrap items-start justify-between gap-4 rounded-2xl border border-line bg-surface p-5">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <h2 className="text-[16px] font-semibold text-fg">Estilos de Edición</h2>
            <span className="rounded-full bg-surface-2 px-2 py-0.5 text-[11px] font-medium text-fg-muted">
              {nubeDisponible ? (compartido ? 'Local o nube, a elegir en cada estilo' : 'Sin conexión con la nube') : 'Guardado en este PC'}
            </span>
          </div>
          <p className="max-w-2xl text-[12.5px] text-fg-muted">
            Extrae <b className="font-medium text-fg">cómo se edita</b> cualquier video de referencia (animaciones, cambios de fondo, cutouts, B-roll, cortes, zooms, transiciones, SFX y hook) manteniendo siempre los <b className="font-medium text-fg">colores y fuentes de la marca/cliente</b>.
          </p>
          {aviso && <p className="text-[11.5px] text-fg-subtle">{aviso}</p>}
        </div>
        <button
          type="button"
          onClick={() => {
            setExtractOpen((v) => !v);
            setError(null);
          }}
          className="btn-primary inline-flex h-9 items-center gap-1.5 px-4 text-[13px]"
        >
          {extractOpen ? <X className="h-4 w-4" /> : <Sparkles className="h-4 w-4" />}
          {extractOpen ? 'Cerrar extractor' : 'Extraer estilo'}
        </button>
      </div>

      {/* Error global */}
      {error && (
        <div className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-[12.5px] text-rose-600 dark:text-rose-400">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Extractor de estilo (Archivo o Enlace) */}
      {extractOpen && (
        <section className="space-y-4 rounded-2xl border border-accent/40 bg-surface p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-[14px] font-semibold text-fg">Extraer estudio desde video de referencia</h3>
              <p className="text-[12px] text-fg-muted">
                FFmpeg analiza cortes, silencios, volumen, BPM y fotogramas clave (incluyendo los primeros 3 s), y la IA genera el perfil estructurado.
              </p>
            </div>
            <div className="inline-flex rounded-lg border border-line bg-surface-2 p-0.5">
              <button
                type="button"
                onClick={() => setSourceTab('file')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[12px] font-medium transition-colors cursor-pointer ${
                  sourceTab === 'file' ? 'bg-surface text-fg shadow-xs' : 'text-fg-muted hover:text-fg'
                }`}
              >
                <UploadCloud className="h-3.5 w-3.5" /> Subir archivo
              </button>
              <button
                type="button"
                onClick={() => setSourceTab('url')}
                className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-[12px] font-medium transition-colors cursor-pointer ${
                  sourceTab === 'url' ? 'bg-surface text-fg shadow-xs' : 'text-fg-muted hover:text-fg'
                }`}
              >
                <Link2 className="h-3.5 w-3.5" /> Pegar enlace
              </button>
            </div>
          </div>

          {sourceTab === 'file' ? (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                const f = e.dataTransfer.files?.[0];
                if (f) setFile(f);
              }}
              className={`flex flex-col items-center gap-2 rounded-xl border border-dashed p-6 text-center transition-colors ${
                dragging ? 'border-accent bg-surface-2' : 'border-line-strong'
              }`}
            >
              <UploadCloud className="h-6 w-6 text-fg-subtle" />
              {file ? (
                <div className="space-y-1">
                  <p className="text-[13px] font-medium text-fg">{file.name}</p>
                  <p className="text-[11.5px] text-fg-subtle">{(file.size / 1024 / 1024).toFixed(1)} MB · listo para estudiar</p>
                  <button type="button" onClick={() => setFile(null)} className="text-[11.5px] text-fg-muted underline hover:text-fg">
                    Cambiar archivo
                  </button>
                </div>
              ) : (
                <>
                  <p className="text-[13px] text-fg">Arrastra un video de referencia aquí (MP4, MOV, WEBM)</p>
                  <p className="text-[11.5px] text-fg-subtle">Máximo 250 MB · Se analiza temporalmente y no ocupa disco</p>
                  <button
                    type="button"
                    onClick={() => fileInput.current?.click()}
                    disabled={extracting}
                    className="btn-secondary mt-1 h-8 px-3 text-[12px]"
                  >
                    <Video className="h-3.5 w-3.5" /> Elegir video
                  </button>
                </>
              )}
              <input
                ref={fileInput}
                type="file"
                accept={VIDEO_ACCEPT}
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) setFile(f);
                  e.target.value = '';
                }}
              />
            </div>
          ) : (
            <div className="space-y-2">
              <label className="block space-y-1 text-[12px] text-fg-muted">
                <span>Enlace del video de referencia (Instagram Reel/Post, TikTok, YouTube Shorts o MP4 directo)</span>
                <input
                  type="url"
                  value={url}
                  disabled={extracting}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://www.instagram.com/reel/…"
                  className="input-clean h-9 w-full px-3 text-[13px]"
                />
              </label>
              <p className="text-[11.5px] text-fg-subtle">
                {ytdlpDisponible ? (
                  <span className="text-emerald-600 dark:text-emerald-400">
                    ✓ `yt-dlp` detectado en este PC: listo para descargar enlaces públicos de Instagram, TikTok y YouTube.
                  </span>
                ) : (
                  <span>
                    Nota: para enlaces de Instagram/TikTok/YouTube necesitas instalar <code className="rounded bg-surface-2 px-1">yt-dlp</code> (en PowerShell:{' '}
                    <code className="rounded bg-surface-2 px-1">winget install yt-dlp.yt-dlp</code>). Enlaces directos a <code className="rounded bg-surface-2 px-1">.mp4</code> funcionan sin instalar nada.
                  </span>
                )}
              </p>
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block space-y-1 text-[12px] text-fg-muted">
              <span>Nombre del estilo (opcional — si lo dejas vacío, la IA propone uno)</span>
              <input
                value={customName}
                maxLength={80}
                disabled={extracting}
                onChange={(e) => setCustomName(e.target.value)}
                placeholder="Ej.: Hormozi Dinámico, Editorial Minimal…"
                className="input-clean h-9 w-full px-3 text-[13px]"
              />
            </label>
            <label className="block space-y-1 text-[12px] text-fg-muted">
              <span>Asociar a marca (opcional)</span>
              <select
                value={brandId}
                disabled={extracting}
                onChange={(e) => setBrandId(e.target.value)}
                className="input-clean h-9 w-full px-3 text-[13px]"
              >
                <option value="">General (todas las marcas)</option>
                {brands.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.nombre}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="space-y-1 text-[12px] text-fg-muted">
            <span>Dónde guardarlo</span>
            <ScopePicker value={scope} onChange={setScopeChoice} nubeDisponible={nubeDisponible} disabled={extracting} que="el estilo" />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <span className="text-[11.5px] text-fg-subtle">
              {extracting ? 'Descargando/analizando cortes, audio y fotogramas con FFmpeg + IA… (puede tardar 15–45 s)' : 'El resultado se guarda en tu biblioteca y queda disponible al editar cualquier video.'}
            </span>
            <button
              type="button"
              disabled={extracting || (sourceTab === 'file' ? !file : !url.trim())}
              onClick={() => void runExtract()}
              className="btn-primary inline-flex h-9 items-center gap-1.5 px-4 text-[13px]"
            >
              {extracting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wand2 className="h-4 w-4" />}
              {extracting ? 'Extrayendo estudio…' : 'Analizar y guardar estilo'}
            </button>
          </div>
        </section>
      )}

      {/* Biblioteca de estilos guardados */}
      {styles.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-line-strong bg-surface/60 px-6 py-12 text-center">
          <Sparkles className="h-7 w-7 text-fg-subtle" />
          <div className="space-y-1">
            <h3 className="text-[14px] font-semibold text-fg">Aún no tienes estilos extraídos</h3>
            <p className="max-w-md text-[12.5px] text-fg-muted">
              Sube un reel que te encante o pega un enlace para generar tu primer perfil técnico de edición. Después podrás aplicarlo en modo Manual o Automático.
            </p>
          </div>
          {!extractOpen && (
            <button type="button" onClick={() => setExtractOpen(true)} className="btn-primary mt-1 inline-flex h-9 items-center gap-1.5 px-4 text-[12.5px]">
              <Sparkles className="h-3.5 w-3.5" /> Extraer primer estilo
            </button>
          )}
        </div>
      ) : (
        <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
          {styles.map((s) => {
            const isEditing = editingId === s.id;
            const bName = brandName(s.brandId);

            return (
              <article key={s.id} className="flex flex-col justify-between gap-3 rounded-2xl border border-line bg-surface p-4 transition-colors hover:border-line-strong">
                {isEditing ? (
                  <div className="space-y-2.5">
                    <input
                      value={editName}
                      maxLength={80}
                      onChange={(e) => setEditName(e.target.value)}
                      className="input-clean h-8 w-full px-2.5 text-[13px] font-medium"
                      placeholder="Nombre del estilo"
                    />
                    <textarea
                      value={editDesc}
                      maxLength={400}
                      rows={3}
                      onChange={(e) => setEditDesc(e.target.value)}
                      className="input-clean w-full resize-none px-2.5 py-1.5 text-[12px]"
                      placeholder="Descripción"
                    />
                    <select
                      value={editBrandId}
                      onChange={(e) => setEditBrandId(e.target.value)}
                      className="input-clean h-8 w-full px-2 text-[12px]"
                    >
                      <option value="">General (sin marca)</option>
                      {brands.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.nombre}
                        </option>
                      ))}
                    </select>
                    <ScopePicker value={editScope} onChange={setEditScope} nubeDisponible={nubeDisponible} disabled={savingEdit} que="el estilo" />
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={savingEdit || !editName.trim()}
                        onClick={() => void saveEdit(s.id)}
                        className="btn-primary inline-flex h-8 items-center gap-1 px-3 text-[12px]"
                      >
                        {savingEdit ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3.5 w-3.5" />} Guardar
                      </button>
                      <button type="button" onClick={() => setEditingId(null)} className="btn-secondary h-8 px-2.5 text-[12px]">
                        Cancelar
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="flex items-center gap-1.5 text-[14px] font-semibold text-fg" title={s.name}>
                            <span className="truncate">{s.name}</span> <ScopeBadge ambito={s.ambito} />
                          </h3>
                          <p className="mt-0.5 line-clamp-2 text-[12px] text-fg-muted">{s.description || s.study.pacing.summary}</p>
                        </div>
                      </div>

                      <div className="flex flex-wrap gap-1.5 text-[11px]">
                        <span className="rounded-md bg-surface-2 px-2 py-0.5 font-mono text-fg-muted">
                          ~{s.study.pacing.avgShotDurationSec}s/plano
                        </span>
                        <span className="rounded-md bg-surface-2 px-2 py-0.5 text-fg-muted">
                          {s.source.type === 'url' ? 'Enlace' : 'Archivo'} · {s.metrics.durationSec}s
                        </span>
                        {bName && (
                          <span className="rounded-md bg-accent/15 px-2 py-0.5 font-medium text-accent">
                            {bName}
                          </span>
                        )}
                        {(s.learnings?.length ?? 0) > 0 && (
                          <span className="rounded-md bg-emerald-500/15 px-2 py-0.5 font-medium text-emerald-600 dark:text-emerald-400">
                            ✦ {s.learnings!.length} {s.learnings!.length === 1 ? 'mejora aprendida' : 'mejoras aprendidas'}
                          </span>
                        )}
                      </div>

                      <div className="space-y-1 rounded-xl bg-surface-2/60 p-2.5 text-[11.5px] text-fg-muted">
                        <p className="line-clamp-2">
                          <b className="font-medium text-fg">Hook (0–3s):</b> {s.study.structure.hookFirst3s}
                        </p>
                        {s.study.animationsAndVisuals?.backgroundChanges && (
                          <p className="line-clamp-1">
                            <b className="font-medium text-fg">Fondos/Motion:</b> {s.study.animationsAndVisuals.backgroundChanges}
                          </p>
                        )}
                        <p className="line-clamp-1">
                          <b className="font-medium text-fg">Anim. subtítulos:</b> {s.study.typography.animationStyle} · {s.study.typography.position}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 border-t border-line pt-2.5">
                      <button
                        type="button"
                        onClick={() => setInspectStyle(s)}
                        className="btn-secondary inline-flex h-7 items-center gap-1.5 px-2.5 text-[11.5px]"
                      >
                        <Eye className="h-3.5 w-3.5" /> Ver estudio
                      </button>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => startEdit(s)}
                          className="rounded-md p-1.5 text-fg-subtle hover:bg-surface-2 hover:text-fg"
                          title="Renombrar / Editar"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                        </button>
                        {confirmDeleteId === s.id ? (
                          <button
                            type="button"
                            disabled={deletingId === s.id}
                            onClick={() => void remove(s.id)}
                            className="rounded-md bg-rose-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-rose-500"
                          >
                            {deletingId === s.id ? '…' : '¿Borrar?'}
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(s.id)}
                            className="rounded-md p-1.5 text-fg-subtle hover:bg-rose-500/15 hover:text-rose-500"
                            title="Eliminar estilo"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  </>
                )}
              </article>
            );
          })}
        </div>
      )}

      {/* Modal de detalle del Estudio de Estilo */}
      {inspectStyle && (
        <StyleStudyModal style={inspectStyle} brandName={brandName(inspectStyle.brandId)} onClose={() => setInspectStyle(null)} />
      )}
    </div>
  );
}

function StyleStudyModal({ style, brandName, onClose }: { style: EditingStyle; brandName?: string; onClose: () => void }) {
  const st = style.study;
  const m = style.metrics;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="max-h-[88vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-line-strong bg-surface p-5 shadow-2xl sm:p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 border-b border-line pb-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-[17px] font-semibold text-fg">{style.name}</h3>
              {brandName && <span className="rounded-full bg-accent/15 px-2.5 py-0.5 text-[11px] font-medium text-accent">{brandName}</span>}
            </div>
            <p className="text-[13px] text-fg-muted">{style.description}</p>
            <div className="flex flex-wrap gap-2 pt-1 font-mono text-[11px] text-fg-subtle">
              <span>Ref: {style.source.reference}</span>
              <span>· {m.width}×{m.height}</span>
              <span>· {m.durationSec}s</span>
              <span>· {m.cutCount} cortes (~{m.avgCutSec}s/plano)</span>
              {m.avgLoudnessLufs != null && <span>· {m.avgLoudnessLufs} LUFS</span>}
              {m.beatBpm != null && <span>· ~{m.beatBpm} BPM</span>}
            </div>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-fg-muted hover:bg-surface-2 hover:text-fg" title="Cerrar">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <StudyBlock icon={Scissors} title="Ritmo y cortes (Pacing)">
            <Row label="Plano promedio" value={`${st.pacing.avgShotDurationSec} s · ${st.pacing.cutFrequency}`} />
            <Row label="Jump cuts" value={st.pacing.jumpCuts} />
            <Row label="J-cuts / L-cuts" value={st.pacing.jLCuts} />
            <p className="pt-1 text-fg-muted">{st.pacing.summary}</p>
          </StudyBlock>

          <StudyBlock icon={Film} title="Cámara y movimiento">
            <Row label="Zooms" value={st.camera.zooms} />
            <Row label="Paneos" value={st.camera.pans} />
            <Row label="Encuadres" value={st.camera.predominantFraming} />
            <Row label="Estabilidad" value={st.camera.stability} />
            <p className="pt-1 text-fg-muted">{st.camera.summary}</p>
          </StudyBlock>

          <StudyBlock icon={Wand2} title="Transiciones">
            <Row label="Tipos" value={st.transitions.types.join(', ') || 'Corte seco'} />
            <Row label="Duración media" value={`${st.transitions.avgDurationMs} ms`} />
            <Row label="Patrón" value={st.transitions.pattern} />
            <p className="pt-1 text-fg-muted">{st.transitions.summary}</p>
          </StudyBlock>

          {st.animationsAndVisuals && (
            <StudyBlock icon={Sparkles} title="Animaciones y cambios de fondo">
              <Row label="Motion graphics" value={st.animationsAndVisuals.motionGraphics} />
              <Row label="Cambios de fondo / cutouts" value={st.animationsAndVisuals.backgroundChanges} />
              <Row label="B-roll y overlays" value={st.animationsAndVisuals.bRollAndOverlays} />
              <p className="pt-1 text-fg-muted">{st.animationsAndVisuals.summary}</p>
            </StudyBlock>
          )}

          <StudyBlock icon={Type} title="Animación y diseño de subtítulos (usa fuente/colores del cliente)">
            <Row label="Posición y tamaño" value={`${st.typography.position} · ${st.typography.size}`} />
            <Row label="Animación" value={st.typography.animationStyle} />
            <Row label="Jerarquía / peso" value={st.typography.fontFeel} />
            <Row label="Bordes y sombras" value={st.typography.bordersAndShadows} />
            <p className="pt-1 text-fg-muted">{st.typography.summary}</p>
          </StudyBlock>

          <StudyBlock icon={Palette} title="Color y estética">
            <Row label="Temperatura" value={st.color.temperature} />
            <Row label="Contraste / Sat." value={`${st.color.contrast} · ${st.color.saturation}`} />
            <Row label="Mood / LUT" value={`${st.color.mood} (${st.color.approximateLut})`} />
            <p className="pt-1 text-fg-muted">{st.color.summary}</p>
          </StudyBlock>

          <StudyBlock icon={Music2} title="Audio y diseño sonoro">
            <Row label="SFX" value={st.audio.sfxUsed.join(', ') || 'Mínimos'} />
            <Row label="Voz / Música" value={st.audio.voiceMusicBalance} />
            <Row label="Silencios" value={st.audio.dramaticSilences} />
            <Row label="Música" value={st.audio.musicStyle} />
          </StudyBlock>
        </div>

        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <StudyBlock icon={Sparkles} title="Estructura y Hook">
            <Row label="Primeros 3 s" value={st.structure.hookFirst3s} />
            <Row label="Desarrollo" value={st.structure.developmentRhythm} />
            <Row label="Cierre" value={st.structure.closingStyle} />
          </StudyBlock>

          <StudyBlock icon={Check} title="Reglas clave para Claude">
            <ul className="list-disc space-y-1 pl-4 text-fg-muted">
              {st.keyRules.map((r, i) => (
                <li key={i}>{r}</li>
              ))}
            </ul>
          </StudyBlock>
        </div>

        {(style.learnings?.length ?? 0) > 0 && (
          <div className="mt-3">
            <StudyBlock icon={Sparkles} title={`Aprendizaje continuo de Claude (${style.learnings!.length} ${style.learnings!.length === 1 ? 'mejora' : 'mejoras'}${style.usesCount ? ` · usado ${style.usesCount}×` : ''})`}>
              <div className="space-y-2">
                {style.learnings!.map((l) => (
                  <div key={l.id} className="rounded-lg border border-line bg-surface p-2.5 text-[11.5px]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-fg">{l.tecnica}</span>
                      <span className="font-mono text-[10.5px] text-fg-subtle">
                        {l.video} · {new Date(l.fecha).toLocaleDateString('es', { day: 'numeric', month: 'short' })}
                      </span>
                    </div>
                    <p className="mt-1 text-fg-muted">
                      <b className="font-medium text-emerald-600 dark:text-emerald-400">Funcionó:</b> {l.queFunciono}
                    </p>
                    {l.queEvitar && (
                      <p className="mt-0.5 text-fg-muted">
                        <b className="font-medium text-amber-600 dark:text-amber-400">Evitar:</b> {l.queEvitar}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </StudyBlock>
          </div>
        )}
      </div>
    </div>
  );
}

function StudyBlock({
  icon: Icon,
  title,
  children,
}: {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1.5 rounded-xl border border-line bg-surface-2/50 p-3.5 text-[12px]">
      <h4 className="flex items-center gap-1.5 text-[12.5px] font-semibold text-fg">
        <Icon className="h-3.5 w-3.5 text-accent" /> {title}
      </h4>
      <div className="space-y-1">{children}</div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <p className="text-fg-muted">
      <b className="font-medium text-fg">{label}:</b> {value}
    </p>
  );
}
