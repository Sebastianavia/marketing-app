'use client';

import { useCallback, useEffect, useState } from 'react';
import { ExternalLink, FolderPlus, Loader2, RefreshCw, Sparkles, UploadCloud, X } from 'lucide-react';
import { FEEDBACK_EVENT, STATE_STYLE, feedbackApi, notifyFeedback, type FeedbackFolder, type FeedbackItem, type FeedbackSourceClient } from './feedback-api';

/** Qué significa cada estado para quien está en Lulo. */
function stateHint(e: FeedbackItem): string {
  switch (e.estado) {
    case 'por_revisar':
      return e.notas || e.general
        ? 'El equipo está dejando notas; cuando pulse «Enviar a Claude» podrás extraerlas.'
        : 'Esperando notas del equipo en la app de feedback.';
    case 'enviado':
      return `${e.decision?.por ? `${e.decision.por} envió` : 'El equipo envió'} las notas a Claude: listas para extraer.`;
    case 'en_proceso':
      return `${e.claude?.destino ?? 'Claude'} está ejecutando las correcciones.`;
    case 'respondido':
      return 'Claude ya hizo las correcciones: sube la versión nueva para que el equipo la revise.';
    case 'reemplazado':
      return 'Ya hay una versión más nueva en Feedback.';
  }
}

/** Una versión del video en Feedback: estado, notas, enlace y «Extraer notas y feedback». */
function VersionRow({ e, onExtract, busy }: { e: FeedbackItem; onExtract: (key: string) => void; busy: boolean }) {
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[12px] font-medium text-fg">{e.nombre}</span>
        <span className={`inline-flex h-5 items-center rounded-full px-2 text-[10.5px] font-medium ${STATE_STYLE[e.estado]}`}>{e.estadoTexto}</span>
        <span className="text-[11px] text-fg-subtle">
          {e.notas} {e.notas === 1 ? 'nota' : 'notas'}
          {e.general ? ' + general' : ''}
        </span>
        <a href={e.enlace} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[11px] text-fg-muted hover:text-fg" title={`${e.proyecto} / ${e.nombre}`}>
          Ver <ExternalLink className="h-3 w-3" />
        </a>
      </div>
      <p className="text-[11px] text-fg-muted">{stateHint(e)}</p>
      {e.estado === 'enviado' && (
        <button type="button" disabled={busy} onClick={() => onExtract(e.key)} className="btn-primary inline-flex h-8 items-center gap-1.5 px-3 text-[12px]" title="Claude descarga las notas de esta versión y ejecuta las correcciones">
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
          Extraer notas y feedback
        </button>
      )}
    </div>
  );
}

/**
 * Feedback de un video final o borrador de cualquier servicio:
 *  - «Subir a Feedback» sube esta versión al proyecto del video en la app de feedback.
 *  - Muestra esta versión y las anteriores con su estado; cuando el equipo envía sus notas a Claude,
 *    «Extraer notas y feedback» se las pasa al Claude que hizo el video para que las ejecute.
 * El estado se lee del bucket solo al mostrarse o con «Actualizar» (sin consultas periódicas).
 */
export function FeedbackButton({ fuente, className = '' }: { fuente: FeedbackSourceClient | null; className?: string }) {
  const sig = fuente ? JSON.stringify(fuente) : '';
  const [entrada, setEntrada] = useState<FeedbackItem | null>(null);
  const [versiones, setVersiones] = useState<FeedbackItem[]>([]);
  const [sugerido, setSugerido] = useState<{ proyecto: string; nombre: string } | null>(null);
  const [disponible, setDisponible] = useState(false);
  const [form, setForm] = useState<{
    folder_id: string;
    proyecto: string;
    nombre: string;
    code: string;
    raw_assets_url: string;
    status: 'en_edicion' | 'editado' | 'necesita_correcciones' | 'aprobado' | 'publicado';
    showExtra?: boolean;
  } | null>(null);
  const [carpetas, setCarpetas] = useState<FeedbackFolder[]>([]);
  const [loadingCarpetas, setLoadingCarpetas] = useState(false);
  const [nuevaCarpeta, setNuevaCarpeta] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);

  const loadCarpetas = useCallback(async () => {
    setLoadingCarpetas(true);
    try {
      const r = await feedbackApi.carpetas();
      const list = r.carpetas ?? [];
      setCarpetas(list);
      // Si el formulario está abierto sin carpeta elegida y coincide el nombre del proyecto, preseleccionarla
      setForm((prev) => {
        if (!prev || prev.folder_id) return prev;
        const match = list.find((c) => c.name.trim().toLowerCase() === prev.proyecto.trim().toLowerCase());
        return match ? { ...prev, folder_id: match.id, proyecto: match.name } : prev;
      });
    } catch {
      /* si no responde la app de feedback, el usuario igual puede escribir el proyecto manualmente */
    } finally {
      setLoadingCarpetas(false);
    }
  }, []);

  // Al abrir el formulario o volver a esta ventana tras crear una carpeta en Lulo Feedback, refresca la lista
  const formOpen = Boolean(form);
  useEffect(() => {
    if (!formOpen) return;
    // Un tick después de abrir: la carga cambia estado y no debe hacerlo dentro del efecto
    const t = setTimeout(() => void loadCarpetas(), 0);
    const onFocus = () => void loadCarpetas();
    window.addEventListener('focus', onFocus);
    return () => {
      clearTimeout(t);
      window.removeEventListener('focus', onFocus);
    };
  }, [formOpen, loadCarpetas]);

  const refresh = useCallback(async () => {
    if (!sig) return;
    try {
      const r = await feedbackApi.estado(JSON.parse(sig));
      setEntrada(r.entrada);
      setVersiones(r.versiones ?? []);
      setSugerido(r.sugerido);
      setDisponible(r.disponible);
    } catch {
      setDisponible(false);
    }
  }, [sig]);

  // Al cambiar de video, quien lo usa cambia la `key` y el componente empieza de cero.
  useEffect(() => {
    const onEvt = () => void refresh();
    const first = setTimeout(onEvt, 0);
    window.addEventListener(FEEDBACK_EVENT, onEvt);
    return () => {
      clearTimeout(first);
      window.removeEventListener(FEEDBACK_EVENT, onEvt);
    };
  }, [refresh]);

  if (!fuente || !disponible) return null;

  const upload = async () => {
    if (!form) return;
    setBusy('subir');
    setError(null);
    try {
      const r = await feedbackApi.subir(fuente, form.proyecto, form.nombre, {
        ...(form.folder_id ? { folder_id: form.folder_id } : {}),
        ...(form.code.trim() ? { code: form.code.trim() } : {}),
        ...(form.raw_assets_url.trim() ? { raw_assets_url: form.raw_assets_url.trim() } : {}),
        status: form.status,
      });
      setEntrada(r.entrada);
      setForm(null);
      setNuevaCarpeta(null);
      notifyFeedback();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo subir.');
    } finally {
      setBusy(null);
    }
  };

  const createFolder = async () => {
    const name = nuevaCarpeta?.trim();
    if (!name) return;
    setBusy('carpeta');
    setError(null);
    try {
      const { carpeta } = await feedbackApi.crearCarpeta(name);
      setCarpetas((prev) => [...prev.filter((c) => c.id !== carpeta.id), carpeta].sort((a, b) => a.name.localeCompare(b.name, 'es', { numeric: true })));
      setForm((prev) => (prev ? { ...prev, folder_id: carpeta.id, proyecto: carpeta.name } : prev));
      setNuevaCarpeta(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo crear la carpeta.');
    } finally {
      setBusy(null);
    }
  };

  const extract = async (key: string) => {
    setBusy(key);
    setError(null);
    setAviso(null);
    try {
      const r = await feedbackApi.claude(key);
      setAviso(`Notas extraídas: ${r.destino} está ejecutando las correcciones.`);
      notifyFeedback();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudieron extraer las notas.');
    } finally {
      setBusy(null);
    }
  };

  const recheck = async () => {
    setBusy('estado');
    await refresh();
    setBusy(null);
  };

  const hasVersions = Boolean(entrada) || versiones.length > 0;

  return (
    <div className={`space-y-2 ${className}`}>
      {hasVersions && (
        <div className="space-y-2.5 rounded-lg border border-line bg-surface-2/40 p-2.5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] font-medium uppercase tracking-wide text-fg-subtle">
              Feedback{(entrada ?? versiones[0]) ? ` · ${(entrada ?? versiones[0])!.proyecto}` : ''}
            </p>
            <button type="button" onClick={recheck} disabled={!!busy} className="rounded p-0.5 text-fg-subtle hover:text-fg" title="Actualizar">
              <RefreshCw className={`h-3 w-3 ${busy === 'estado' ? 'animate-spin' : ''}`} />
            </button>
          </div>
          {entrada && <VersionRow e={entrada} onExtract={extract} busy={busy === entrada.key} />}
          {versiones.map((v) => (
            <div key={v.key} className={entrada ? 'border-t border-line pt-2' : ''}>
              <VersionRow e={v} onExtract={extract} busy={busy === v.key} />
            </div>
          ))}
        </div>
      )}

      {!entrada && !form && (
        <button
          type="button"
          onClick={() =>
            setForm({
              folder_id: '',
              ...(sugerido ?? { proyecto: 'Lulo Studio', nombre: 'video.mp4' }),
              code: '',
              raw_assets_url: '',
              status: 'editado',
              showExtra: false,
            })
          }
          className="btn-secondary inline-flex h-8 items-center gap-1.5 px-3 text-[12px]"
          title="Sube esta versión a la app de feedback para que el equipo deje sus notas"
        >
          <UploadCloud className="h-3.5 w-3.5" /> {versiones.length ? 'Subir esta versión a Feedback' : 'Subir a Feedback'}
        </button>
      )}

      {!entrada && form && (
        <div className="space-y-2 rounded-lg border border-line bg-surface-2/60 p-2.5">
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="space-y-0.5 text-[11px] text-fg-muted">
              <div className="flex items-center justify-between gap-1">
                <span>Carpeta / Marca en Feedback</span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => void loadCarpetas()}
                    disabled={loadingCarpetas}
                    className="rounded p-0.5 text-fg-subtle hover:text-fg"
                    title="Actualizar carpetas desde Lulo Feedback"
                  >
                    <RefreshCw className={`h-3 w-3 ${loadingCarpetas ? 'animate-spin' : ''}`} />
                  </button>
                  <button
                    type="button"
                    onClick={() => setNuevaCarpeta((v) => (v === null ? '' : null))}
                    className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[10.5px] text-fg-subtle hover:bg-surface-2 hover:text-fg"
                    title="Crear una carpeta nueva en Lulo Feedback"
                  >
                    <FolderPlus className="h-3 w-3" /> Nueva
                  </button>
                </div>
              </div>
              <select
                value={form.folder_id}
                onChange={(e) => {
                  const id = e.target.value;
                  const picked = carpetas.find((c) => c.id === id);
                  setForm({
                    ...form,
                    folder_id: id,
                    proyecto: picked ? picked.name : sugerido?.proyecto ?? 'Lulo Studio',
                  });
                }}
                className="input-clean h-8 w-full px-2 text-[12px]"
              >
                <option value="">Sin clasificar (Inbox)</option>
                {carpetas.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <label className="block space-y-0.5 text-[11px] text-fg-muted">
              <span>Nombre de la versión</span>
              <input value={form.nombre} maxLength={120} onChange={(e) => setForm({ ...form, nombre: e.target.value })} className="input-clean h-8 w-full px-2 text-[12px]" />
            </label>
          </div>
          {nuevaCarpeta !== null && (
            <div className="flex items-center gap-1.5">
              <input
                value={nuevaCarpeta}
                maxLength={80}
                placeholder="Nombre de la nueva carpeta (ej. Santiago Ruiz)"
                onChange={(e) => setNuevaCarpeta(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void createFolder();
                  }
                }}
                className="input-clean h-8 flex-1 px-2 text-[12px]"
              />
              <button
                type="button"
                disabled={busy === 'carpeta' || !nuevaCarpeta.trim()}
                onClick={() => void createFolder()}
                className="btn-primary inline-flex h-8 items-center gap-1 px-2.5 text-[11.5px]"
              >
                {busy === 'carpeta' ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
                Crear
              </button>
              <button
                type="button"
                onClick={() => setNuevaCarpeta(null)}
                className="btn-secondary inline-flex h-8 items-center px-2 text-[11.5px]"
                title="Cancelar"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
          <button
            type="button"
            onClick={() => setForm({ ...form, showExtra: !form.showExtra })}
            className="text-[11px] font-medium text-fg-subtle hover:text-fg"
          >
            {form.showExtra ? '▾ Ocultar ficha (proyecto, código, Drive, estado)' : '▸ Ficha opcional (código, crudos Drive, estado)'}
          </button>
          {form.showExtra && (
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="block space-y-0.5 text-[11px] text-fg-muted">
                <span>Nombre de proyecto en R2</span>
                <input value={form.proyecto} maxLength={120} onChange={(e) => setForm({ ...form, proyecto: e.target.value })} className="input-clean h-8 w-full px-2 text-[12px]" />
              </label>
              <label className="block space-y-0.5 text-[11px] text-fg-muted">
                <span>Código (ej. R1)</span>
                <input value={form.code} maxLength={32} placeholder="R1" onChange={(e) => setForm({ ...form, code: e.target.value })} className="input-clean h-8 w-full px-2 text-[12px]" />
              </label>
              <label className="block space-y-0.5 text-[11px] text-fg-muted">
                <span>Estado inicial</span>
                <select
                  value={form.status}
                  onChange={(e) => setForm({ ...form, status: e.target.value as typeof form.status })}
                  className="input-clean h-8 w-full px-2 text-[12px]"
                >
                  <option value="editado">Editado (revisión)</option>
                  <option value="en_edicion">En edición</option>
                  <option value="necesita_correcciones">Necesita correcciones</option>
                  <option value="aprobado">Aprobado</option>
                  <option value="publicado">Publicado</option>
                </select>
              </label>
              <label className="block space-y-0.5 text-[11px] text-fg-muted">
                <span>Crudos (Google Drive)</span>
                <input value={form.raw_assets_url} type="url" placeholder="https://drive.google.com/…" onChange={(e) => setForm({ ...form, raw_assets_url: e.target.value })} className="input-clean h-8 w-full px-2 text-[12px]" />
              </label>
            </div>
          )}
          <div className="flex items-center gap-2">
            <button type="button" disabled={busy === 'subir' || !form.proyecto.trim() || !form.nombre.trim()} onClick={upload} className="btn-primary inline-flex h-8 items-center gap-1.5 px-3 text-[12px]">
              {busy === 'subir' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UploadCloud className="h-3.5 w-3.5" />}
              {busy === 'subir' ? 'Subiendo…' : 'Subir'}
            </button>
            {busy !== 'subir' && (
              <button type="button" onClick={() => setForm(null)} className="btn-secondary inline-flex h-8 items-center gap-1 px-2.5 text-[12px]">
                <X className="h-3.5 w-3.5" /> Cancelar
              </button>
            )}
          </div>
        </div>
      )}

      {aviso && <p className="text-[11px] text-fg-muted">{aviso}</p>}
      {error && <p className="text-[11px] text-red-500">{error}</p>}
    </div>
  );
}
