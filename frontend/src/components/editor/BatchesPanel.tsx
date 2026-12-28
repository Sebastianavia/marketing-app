'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useVisibilityInterval } from '@/hooks/useVisibilityInterval';
import { AlertCircle, ArrowDown, ArrowUp, CheckCircle2, Coffee, FolderOpen, Layers, Loader2, Moon, Pause, Pencil, Play, RotateCcw, Square, Cpu, X } from 'lucide-react';
import type { EditProfile } from '@/config/editor-looks';
import type { Batch, BatchItemState, BatchPreview } from '@/lib/editor/batch';
import { FolderPickerModal } from '@/components/material/FolderPickerModal';
import { MaterialFolderField } from '@/components/material/MaterialFolderBar';
import type { TaggedFolderInput } from '@/components/material/material-api';
import { DEFAULT_EDIT_PEDIDO } from './default-pedido';

/**
 * Lotes nocturnos: una instrucción + una carpeta de videos → Claude edita varios a la vez y por
 * turnos (round robin) mientras nadie mira. Lo pesado hace cola en el PC.
 */

interface HeavyStatus {
  capacidad: number;
  enCurso: Array<{ trabajo: string; seg: number }>;
  enEspera: Array<{ trabajo: string; seg: number }>;
}

async function call<T>(url: string, body?: unknown): Promise<T> {
  const r = await fetch(url, {
    cache: 'no-store',
    ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'Algo salió mal.');
  return d as T;
}

const ITEM_LABEL: Record<BatchItemState, string> = {
  pendiente: 'En cola',
  preparando: 'Preparando (copia y transcripción)',
  esperando: 'Esperando turno',
  trabajando: 'Claude trabajando',
  aprobacion: 'Espera tu aprobación',
  listo: 'Listo',
  sin_terminar: 'Sin terminar',
  error: 'Error',
};

const STATE_LABEL: Record<Batch['estado'], string> = {
  activo: 'En marcha',
  pausado: 'Pausado',
  sin_cupo: 'Esperando cupo de Claude',
  terminado: 'Terminado',
  cancelado: 'Cancelado',
};

const hhmm = (iso?: string) => (iso ? new Date(iso).toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' }) : '—');
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

export function BatchesPanel({ perfiles, onOpenEdit }: { perfiles: EditProfile[]; onOpenEdit: (id: string) => void }) {
  const [lotes, setLotes] = useState<Batch[] | null>(null);
  const [pesado, setPesado] = useState<HeavyStatus | null>(null);
  const [despierto, setDespierto] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const d = await call<{ lotes: Batch[]; pesado: HeavyStatus; despierto: boolean }>('/api/editor/batches');
      setLotes(d.lotes);
      setPesado(d.pesado);
      setDespierto(d.despierto);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudieron leer los lotes.');
    }
  }, []);

  useEffect(() => {
    const first = setTimeout(() => void refresh(), 0);
    return () => clearTimeout(first);
  }, [refresh]);
  useVisibilityInterval(() => void refresh(), 5000);

  const act = async (id: string, accion: string) => {
    if (accion === 'cancelar' && !window.confirm('¿Cancelar el lote? Los turnos en curso terminan y no empiezan otros.')) return;
    try {
      await call(`/api/editor/batches/${id}`, { accion });
      void refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo.');
    }
  };

  if (!lotes) {
    return (
      <div className="flex items-center gap-2 text-[13px] text-fg-muted">
        <Loader2 className="h-4 w-4 animate-spin" /> Cargando…
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-2xl space-y-1">
          <h2 className="flex items-center gap-2 text-[15px] font-semibold text-fg">
            <Moon className="h-4 w-4 text-accent" /> Lotes nocturnos
          </h2>
          <p className="text-[12px] text-fg-subtle">
            Una instrucción y una carpeta de videos: Claude edita varios a la vez y por turnos. Primero da una versión a todos y luego mejora las que no llegan a la nota.
            Los renders y lo pesado hacen cola para no ahogar el PC. Deja la app abierta y el equipo enchufado: no se dormirá mientras haya un lote en marcha.
          </p>
        </div>
        {!creating && (
          <button type="button" onClick={() => setCreating(true)} className="btn-primary h-9 px-3 text-[13px]">
            <Layers className="h-4 w-4" /> Nuevo lote
          </button>
        )}
      </div>

      {error && (
        <p className="flex items-center gap-2 rounded-lg border border-rose-500/30 px-3 py-2 text-[12px] text-rose-600 dark:text-rose-400">
          <AlertCircle className="h-4 w-4 shrink-0" /> {error}
          <button type="button" className="ml-auto text-fg-subtle hover:text-fg" onClick={() => setError(null)}>
            Cerrar
          </button>
        </p>
      )}

      {pesado && (pesado.enCurso.length > 0 || pesado.enEspera.length > 0 || despierto) && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-line bg-surface px-3 py-2 text-[12px] text-fg-muted">
          <span className="flex items-center gap-1.5">
            <Cpu className="h-3.5 w-3.5" /> Trabajo pesado:{' '}
            {pesado.enCurso.length ? pesado.enCurso.map((r) => `${r.trabajo} (${mmss(r.seg)})`).join(', ') : 'nada ahora'}
            {pesado.enEspera.length ? ` · ${pesado.enEspera.length} en cola` : ''}
          </span>
          {despierto && (
            <span className="flex items-center gap-1.5">
              <Coffee className="h-3.5 w-3.5" /> El PC se mantiene despierto
            </span>
          )}
        </div>
      )}

      {creating && (
        <NewBatch
          perfiles={perfiles}
          onCancel={() => setCreating(false)}
          onCreated={() => {
            setCreating(false);
            void refresh();
          }}
        />
      )}

      {lotes.length === 0 && !creating && <p className="text-[13px] text-fg-subtle">Todavía no hay lotes.</p>}

      {lotes.map((b) => (
        <BatchCard key={b.id} b={b} onAction={(a) => void act(b.id, a)} onOpenEdit={onOpenEdit} onDecided={() => void refresh()} />
      ))}
    </div>
  );
}

function BatchCard({ b, onAction, onOpenEdit, onDecided }: { b: Batch; onAction: (a: string) => void; onOpenEdit: (id: string) => void; onDecided: () => void }) {
  const [verRegistro, setVerRegistro] = useState(false);
  const porAprobar = b.items.filter((it) => it.estado === 'aprobacion' && it.aprobacion);
  const totalPorAprobar = porAprobar.reduce((s, it) => s + (it.aprobacion?.montoUSD ?? 0), 0);
  const listos = b.items.filter((it) => it.estado === 'listo').length;
  const validos = b.items.filter((it) => !it.error?.startsWith('Se omite')).length;
  const notas = b.items.map((it) => it.nota).filter((n): n is number => n != null);
  const media = notas.length ? Math.round(notas.reduce((s, n) => s + n, 0) / notas.length) : null;
  const running = b.estado === 'activo' || b.estado === 'sin_cupo';
  const errores = b.items.filter((it) => it.estado === 'error' && !it.error?.startsWith('Se omite')).length;

  return (
    <section className="space-y-3 rounded-xl border border-line bg-surface p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-[14px] font-semibold text-fg">{b.titulo}</h3>
        <span
          className={`rounded-full border px-2 py-0.5 text-[11px] ${
            b.estado === 'sin_cupo' ? 'border-amber-500/40 text-amber-700 dark:text-amber-300' : running ? 'border-accent/40 text-accent' : 'border-line text-fg-muted'
          }`}
        >
          {STATE_LABEL[b.estado]}
          {b.estado === 'sin_cupo' && b.pausaHasta ? ` · sigue hacia las ${hhmm(b.pausaHasta)}` : ''}
        </span>
        {porAprobar.length > 0 && (
          <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
            {porAprobar.length} gasto{porAprobar.length > 1 ? 's' : ''} por aprobar · ${totalPorAprobar.toFixed(2)}
          </span>
        )}
        {b.gastosIA && !porAprobar.length && <span className="text-[11px] text-fg-subtle">· con gastos de IA (tu aprobación o presupuesto diario)</span>}
        <span className="text-[12px] text-fg-subtle">
          {listos}/{validos} listos{media != null ? ` · nota media ${media}` : ''} · {b.espacios} a la vez · hasta {b.pasadasMax} pasadas · objetivo {b.notaObjetivo}
          {b.horaLimite ? ` · hasta las ${hhmm(b.horaLimite)}` : ''}
        </span>
        <div className="ml-auto flex gap-1.5">
          {running && (
            <button type="button" onClick={() => onAction('pausar')} className="btn-secondary h-7 px-2.5 text-[11px]">
              <Pause className="h-3 w-3" /> Pausar
            </button>
          )}
          {(b.estado === 'pausado' || (b.estado === 'terminado' && b.items.some((it) => it.estado === 'sin_terminar'))) && (
            <button type="button" onClick={() => onAction('seguir')} className="btn-secondary h-7 px-2.5 text-[11px]">
              <Play className="h-3 w-3" /> Seguir
            </button>
          )}
          {errores > 0 && b.estado !== 'cancelado' && (
            <button type="button" onClick={() => onAction('reintentar')} className="btn-secondary h-7 px-2.5 text-[11px]">
              <RotateCcw className="h-3 w-3" /> Reintentar errores
            </button>
          )}
          {(running || b.estado === 'pausado') && (
            <button type="button" onClick={() => onAction('cancelar')} className="btn-secondary h-7 px-2.5 text-[11px]">
              <Square className="h-3 w-3" /> Cancelar
            </button>
          )}
        </div>
      </div>

      <p className="line-clamp-2 text-[12px] text-fg-muted" title={b.instruccion}>
        {b.instruccion}
      </p>

      <div className="divide-y divide-line rounded-lg border border-line">
        {b.items.map((it) => (
          <div key={it.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-[12px]">
            <span className="min-w-0 flex-1 truncate text-fg" title={it.ruta}>
              {it.nombre}
            </span>
            <span className="tabular-nums text-fg-subtle">{mmss(it.duracion)}</span>
            <span
              className={`flex items-center gap-1 ${
                it.estado === 'listo' ? 'text-emerald-600 dark:text-emerald-400' : it.estado === 'error' ? 'text-rose-600 dark:text-rose-400' : 'text-fg-muted'
              }`}
              title={it.error}
            >
              {it.estado === 'trabajando' || it.estado === 'preparando' ? <Loader2 className="h-3 w-3 animate-spin" /> : it.estado === 'listo' ? <CheckCircle2 className="h-3 w-3" /> : null}
              {ITEM_LABEL[it.estado]}
              {it.error ? `: ${it.error}` : ''}
            </span>
            <span className="tabular-nums text-fg-subtle">
              {it.pasadas ? `${it.pasadas} pasada${it.pasadas > 1 ? 's' : ''}` : ''}
              {it.nota != null ? ` · nota ${it.nota}` : ''}
            </span>
            {it.editId && (
              <button type="button" onClick={() => onOpenEdit(it.editId!)} className="text-fg-muted underline-offset-2 hover:text-fg hover:underline">
                Abrir edición
              </button>
            )}
            {it.estado === 'aprobacion' && it.aprobacion && it.editId && <ApprovalRow editId={it.editId} ap={it.aprobacion} onDecided={onDecided} />}
          </div>
        ))}
      </div>

      <button type="button" onClick={() => setVerRegistro((v) => !v)} className="text-[11px] text-fg-subtle hover:text-fg">
        {verRegistro ? 'Ocultar registro' : `Ver registro (${b.registro.length})`}
      </button>
      {verRegistro && (
        <ol className="desktop-scroll max-h-56 space-y-0.5 overflow-y-auto font-mono text-[11px] text-fg-subtle">
          {[...b.registro].reverse().map((r, i) => (
            <li key={i}>
              {hhmm(r.t)} · {r.msg}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

type Mode = 'videos' | 'carpetas' | 'proyecto';
interface Ajuste {
  abierto: boolean;
  /** undefined = la del .txt (o ninguna). */
  instruccion?: string;
  /** '' = el del lote. */
  perfilId: string;
  /** '' = la del lote; '-' = sin marca. */
  marcaId: string;
  /** undefined = como diga la carpeta. */
  unir?: boolean;
  /** Videos a unir, en orden (rutas relativas de `todos`); undefined = todos los que sirven. */
  partes?: string[];
}
interface Fuente {
  vista: BatchPreview;
  elegidos: Set<string>;
  ajustes: Record<string, Ajuste>;
  /** Unir todos los videos de cada proyecto en vez de usar solo el más largo. */
  unir: boolean;
}

type Row = BatchPreview['videos'][number];
/** Videos de un proyecto que se pueden unir (los «sin audio» también: llevan silencio). */
const joinable = (v: Row) => (v.todos ?? []).filter((t) => !t.problema);
/** Lo que se unirá en este proyecto (null = solo el video principal). */
function joinList(f: Fuente, v: Row, a: Ajuste): NonNullable<Row['todos']> | null {
  const unir = a.unir ?? f.unir;
  const ok = joinable(v);
  if (!unir || ok.length < 2) return null;
  const list = a.partes ? a.partes.map((p) => ok.find((t) => t.archivo === p)).filter((t): t is (typeof ok)[number] => !!t) : ok;
  return list.length >= 2 ? list : null;
}

const MODE_LABEL: Record<Mode, string> = { videos: 'cada video suelto', carpetas: 'cada subcarpeta', proyecto: 'la carpeta entera (1 proyecto)' };

function BatchSelectControls({
  selected,
  total,
  onSelectAll,
  onClearAll,
}: {
  selected: number;
  total: number;
  onSelectAll: () => void;
  onClearAll: () => void;
}) {
  if (total <= 1) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-[11px]">
      <span className="tabular-nums text-fg-muted">
        {selected} de {total} seleccionados
      </span>
      <button
        type="button"
        disabled={selected === total}
        onClick={onSelectAll}
        className="rounded-md border border-line px-2 py-0.5 text-fg-muted hover:border-fg-subtle hover:text-fg disabled:cursor-not-allowed disabled:opacity-40"
      >
        Marcar todos
      </button>
      <button
        type="button"
        disabled={selected === 0}
        onClick={onClearAll}
        className="rounded-md border border-line px-2 py-0.5 text-fg-muted hover:border-fg-subtle hover:text-fg disabled:cursor-not-allowed disabled:opacity-40"
      >
        Desmarcar todos
      </button>
    </div>
  );
}

function NewBatch({ perfiles, onCancel, onCreated }: { perfiles: EditProfile[]; onCancel: () => void; onCreated: () => void }) {
  const [picking, setPicking] = useState(false);
  const [fuentes, setFuentes] = useState<Fuente[]>([]);
  const [titulo, setTitulo] = useState('');
  const [instruccion, setInstruccion] = useState(DEFAULT_EDIT_PEDIDO);
  const [perfilId, setPerfilId] = useState(perfiles[0]?.id ?? '');
  const [marcas, setMarcas] = useState<Array<{ id: string; nombre: string; perfilId?: string; estado: string }>>([]);
  const [marcaId, setMarcaId] = useState('');
  const [espacios, setEspacios] = useState(2);
  const [pasadas, setPasadas] = useState(2);
  const [nota, setNota] = useState(75);
  const [limite, setLimite] = useState('');
  const [etiquetadas, setEtiquetadas] = useState<TaggedFolderInput[]>([]);
  const [gastosIA, setGastosIA] = useState(true);
  const [transcribir, setTranscribir] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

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

  /** Lee una carpeta (o la vuelve a leer en otro modo) y la pone en la posición idx (o al final). */
  const load = async (ruta: string, modo?: Mode, idx?: number, unir = false) => {
    setBusy(true);
    setError(null);
    try {
      const d = await call<{ vista: BatchPreview }>('/api/editor/batches', { accion: 'previsualizar', carpeta: ruta, ...(modo ? { modo } : {}) });
      const f: Fuente = { vista: d.vista, elegidos: new Set(d.vista.videos.filter((v) => !v.problema).map((v) => v.nombre)), ajustes: {}, unir };
      if (idx === undefined && fuentes.some((x) => x.vista.carpeta === d.vista.carpeta)) {
        setError('Esa carpeta ya está en el lote.');
        return;
      }
      setFuentes((prev) => {
        if (idx === undefined) return prev.some((x) => x.vista.carpeta === d.vista.carpeta) ? prev : [...prev, f];
        const next = [...prev];
        next[idx] = f;
        return next;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo leer la carpeta.');
    } finally {
      setBusy(false);
    }
  };

  const update = (fi: number, fn: (f: Fuente) => Fuente) => setFuentes((prev) => prev.map((f, i) => (i === fi ? fn(f) : f)));
  const toggle = (fi: number, n: string) =>
    update(fi, (f) => {
      const e = new Set(f.elegidos);
      if (e.has(n)) e.delete(n);
      else e.add(n);
      return { ...f, elegidos: e };
    });
  const setAll = (fi: number, selectAll: boolean) =>
    update(fi, (f) => ({
      ...f,
      elegidos: selectAll ? new Set(f.vista.videos.filter((v) => !v.problema).map((v) => v.nombre)) : new Set(),
    }));
  const ajuste = (f: Fuente, n: string): Ajuste => f.ajustes[n] ?? { abierto: false, perfilId: '', marcaId: '' };
  const setAjuste = (fi: number, n: string, patch: Partial<Ajuste>) => update(fi, (f) => ({ ...f, ajustes: { ...f.ajustes, [n]: { ...ajuste(f, n), ...patch } } }));
  const total = fuentes.reduce((s2, f) => s2 + f.elegidos.size, 0);

  const create = async () => {
    if (!total) return;
    setBusy(true);
    setError(null);
    try {
      const porProyecto: Array<{ fuente: number; nombre: string; instruccion?: string; perfilId?: string; marcaId?: string | null; unir?: boolean; partes?: string[] }> = [];
      fuentes.forEach((f, fi) => {
        for (const v of f.vista.videos) {
          if (!f.elegidos.has(v.nombre)) continue;
          const a = f.ajustes[v.nombre];
          if (!a) continue;
          const o: (typeof porProyecto)[number] = { fuente: fi, nombre: v.nombre };
          if (a.instruccion !== undefined) o.instruccion = a.instruccion;
          if (a.perfilId) o.perfilId = a.perfilId;
          if (a.marcaId) o.marcaId = a.marcaId === '-' ? null : a.marcaId;
          if (a.unir !== undefined) o.unir = a.unir;
          if (a.partes) o.partes = a.partes;
          if (Object.keys(o).length > 2) porProyecto.push(o);
        }
      });
      await call('/api/editor/batches', {
        accion: 'crear',
        titulo: titulo.trim(),
        instruccion: instruccion.trim(),
        perfilId,
        ...(marcaId ? { marcaId } : {}),
        espacios,
        pasadasMax: pasadas,
        notaObjetivo: nota,
        ...(limite ? { horaLimite: limite } : {}),
        fuentes: fuentes.map((f) => ({ carpeta: f.vista.carpeta, modo: f.vista.modo, archivos: [...f.elegidos], ...(f.unir ? { unir: true } : {}) })),
        ...(porProyecto.length ? { porProyecto } : {}),
        ...(etiquetadas.length ? { carpetasEtiquetadas: etiquetadas } : {}),
        gastosIA,
        ...(transcribir ? {} : { transcribir: false }),
      });
      onCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo crear el lote.');
    } finally {
      setBusy(false);
    }
  };

  const field = 'input-clean h-9 px-2.5 text-[13px]';
  const small = 'input-clean h-8 px-2 text-[12px]';
  return (
    <section className="space-y-4 rounded-xl border border-line bg-surface p-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-3">
          <label className="block space-y-1">
            <span className="text-[12px] font-medium text-fg">Instrucción para Claude (vale para todos; cada proyecto puede añadir la suya)</span>
            <textarea
              value={instruccion}
              onChange={(e) => setInstruccion(e.target.value)}
              rows={6}
              placeholder="Ej.: Reels de 30–45 s para Instagram, gancho fuerte en los 2 primeros segundos, subtítulos bajo el mentón y música suave. Quita repeticiones."
              className="input-clean w-full resize-y px-3 py-2 text-[13px]"
            />
            <span className="text-[11px] text-fg-subtle">
              La instrucción propia de cada proyecto se escribe abajo, en «Ajustar», o con un .txt: «video-3.txt» junto al video, o «instrucciones.txt» / «pedido.txt» / «brief.txt» dentro de la carpeta del proyecto.
            </span>
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => setPicking(true)} disabled={busy} className="btn-secondary h-9 px-3 text-[13px]">
              <FolderOpen className="h-4 w-4" /> {fuentes.length ? 'Añadir otra carpeta' : 'Elegir carpeta'}
            </button>
            {fuentes.length > 0 && <span className="text-[12px] text-fg-muted">{fuentes.length} carpeta(s) · {total} proyecto(s)</span>}
          </div>
          <input value={titulo} onChange={(e) => setTitulo(e.target.value)} maxLength={80} placeholder="Nombre del lote (opcional)" className={`${field} w-full`} />
        </div>

        <div className="grid grid-cols-2 gap-3 text-[12px]">
          <label className="col-span-2 space-y-1">
            <span className="text-fg-muted">Estilo del lote (por defecto)</span>
            <select value={perfilId} onChange={(e) => setPerfilId(e.target.value)} className={`${field} w-full`}>
              {perfiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.nombre}
                </option>
              ))}
            </select>
          </label>
          {marcas.length > 0 && (
            <label className="col-span-2 space-y-1">
              <span className="text-fg-muted">Marca del lote (por defecto)</span>
              <select
                value={marcaId}
                onChange={(e) => {
                  setMarcaId(e.target.value);
                  const m = marcas.find((x) => x.id === e.target.value);
                  if (m?.perfilId && perfiles.some((x) => x.id === m.perfilId)) setPerfilId(m.perfilId);
                }}
                className={`${field} w-full`}
              >
                <option value="">Sin marca</option>
                {marcas.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.nombre}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="space-y-1" title="Cuántos videos edita Claude al mismo tiempo. Más espacios = más cupo de Claude a la vez; los renders igual hacen cola.">
            <span className="text-fg-muted">Videos a la vez</span>
            <select value={espacios} onChange={(e) => setEspacios(Number(e.target.value))} className={`${field} w-full`}>
              {[1, 2, 3, 4].map((n) => (
                <option key={n} value={n}>
                  {n}
                  {n === 2 ? ' (recomendado)' : ''}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1" title="Pasada 1 = primera versión de cada video. Las siguientes solo para los que no llegan a la nota.">
            <span className="text-fg-muted">Pasadas máximas</span>
            <select value={pasadas} onChange={(e) => setPasadas(Number(e.target.value))} className={`${field} w-full`}>
              {[1, 2, 3, 4].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-fg-muted">Nota objetivo</span>
            <input type="number" min={0} max={100} value={nota} onChange={(e) => setNota(Math.max(0, Math.min(100, Number(e.target.value) || 0)))} className={`${field} w-full`} />
          </label>
          <label className="space-y-1" title="A partir de esta hora no empieza turnos nuevos (los que están en curso terminan).">
            <span className="text-fg-muted">Terminar antes de (opcional)</span>
            <input type="time" value={limite} onChange={(e) => setLimite(e.target.value)} className={`${field} w-full`} />
          </label>
          <label className="col-span-2 flex cursor-pointer items-start gap-2 rounded-lg border border-line p-2.5">
            <input type="checkbox" checked={transcribir} onChange={(e) => setTranscribir(e.target.checked)} className="mt-0.5 h-4 w-4 accent-[var(--accent)]" />
            <span className="space-y-0.5">
              <span className="block font-medium text-fg">Transcribir la voz</span>
              <span className="block text-[11px] text-fg-subtle">Para subtítulos y para que Claude entienda lo que se dice. Desmárcalo si los videos no tienen voz: se editan con lo visual. Los videos sin audio se saltan la transcripción solos.</span>
            </span>
          </label>
          <label className="col-span-2 flex cursor-pointer items-start gap-2 rounded-lg border border-line p-2.5">
            <input type="checkbox" checked={gastosIA} onChange={(e) => setGastosIA(e.target.checked)} className="mt-0.5 h-4 w-4 accent-[var(--accent)]" />
            <span className="space-y-0.5">
              <span className="block font-medium text-fg">Permitir generación con IA (con tu aprobación o tu presupuesto diario)</span>
              <span className="block text-[11px] text-fg-subtle">
                Si un video necesita clips, imágenes, avatar o voces de pago, Claude calcula el costo y lo pide. Si cabe en la aprobación automática de Costos, se aprueba solo y sigue; si no, el video queda «esperando tu aprobación» en la lista de lotes mientras siguen los demás (y se aprueba solo en cuanto haya presupuesto). Sin marcar, Claude usa solo lo gratis.
              </span>
            </span>
          </label>
        </div>
      </div>

      {fuentes.map((f, fi) => {
        const v0 = f.vista;
        const modes: Mode[] = (['videos', 'carpetas', 'proyecto'] as Mode[]).filter((m) => (m === 'videos' ? v0.detectado.videosSueltos > 0 : m === 'carpetas' ? v0.detectado.subcarpetasConVideo > 0 : true));
        return (
          <div key={v0.carpeta} className="space-y-2 rounded-lg border border-line p-3">
            <div className="flex flex-wrap items-center gap-2 text-[12px]">
              <FolderOpen className="h-4 w-4 text-accent" />
              <span className="min-w-0 flex-1 truncate font-medium text-fg" title={v0.carpeta}>
                {v0.carpeta}
              </span>
              <button type="button" onClick={() => setFuentes((prev) => prev.filter((_, i) => i !== fi))} className="text-fg-subtle hover:text-fg" aria-label="Quitar carpeta del lote">
                <X className="h-4 w-4" />
              </button>
            </div>
            {modes.length > 1 && (
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-fg-muted">
                <span>Un proyecto por:</span>
                {modes.map((m) => (
                  <button
                    key={m}
                    type="button"
                    disabled={busy}
                    onClick={() => void load(v0.carpeta, m, fi)}
                    className={`rounded-full border px-2.5 py-1 ${v0.modo === m ? 'border-accent bg-surface-2 font-medium text-fg' : 'border-line hover:text-fg'}`}
                  >
                    {MODE_LABEL[m]}
                  </button>
                ))}
              </div>
            )}
            {v0.modo === 'videos' && v0.videos.filter((v) => !v.problema).length > 1 && (
              <p className="text-[11px] text-fg-muted">
                ¿Son partes o tomas de un mismo video?{' '}
                <button type="button" disabled={busy} onClick={() => void load(v0.carpeta, 'proyecto', fi, true)} className="text-accent underline-offset-2 hover:underline">
                  Unirlos todos en un solo proyecto
                </button>
              </p>
            )}
            {v0.modo !== 'videos' && v0.videos.some((v) => joinable(v).length > 1) && (
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-fg-muted">
                <span>Si un proyecto tiene varios videos:</span>
                {[
                  { unir: false, label: 'usar el más largo (el resto es material)' },
                  { unir: true, label: 'unirlos todos y editarlos como uno' },
                ].map((o) => (
                  <button
                    key={String(o.unir)}
                    type="button"
                    onClick={() => update(fi, (x) => ({ ...x, unir: o.unir }))}
                    className={`rounded-full border px-2.5 py-1 ${f.unir === o.unir ? 'border-accent bg-surface-2 font-medium text-fg' : 'border-line hover:text-fg'}`}
                  >
                    {o.label}
                  </button>
                ))}
                {f.unir && <span className="text-fg-subtle">Se unen por orden de nombre (ponles 01, 02…); en «Prompt, estilo y marca» eliges cuáles y el orden.</span>}
              </div>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[11px] text-fg-subtle">Para darle a un proyecto su propio prompt, estilo o marca, pulsa «Prompt, estilo y marca» en su fila.</p>
              <BatchSelectControls
                selected={f.elegidos.size}
                total={v0.videos.filter((v) => !v.problema).length}
                onSelectAll={() => setAll(fi, true)}
                onClearAll={() => setAll(fi, false)}
              />
            </div>
            <div className="desktop-scroll max-h-80 divide-y divide-line overflow-y-auto rounded-lg border border-line">
              {v0.videos.map((v) => {
                const a = ajuste(f, v.nombre);
                const custom = a.instruccion !== undefined || a.perfilId || a.marcaId || a.unir !== undefined || a.partes;
                const uni = joinList(f, v, a);
                return (
                  <div key={v.nombre} className={`px-3 py-1.5 text-[12px] ${v.problema ? 'opacity-60' : ''}`}>
                    <div className="flex items-center gap-3">
                      <input type="checkbox" disabled={!!v.problema} checked={f.elegidos.has(v.nombre)} onChange={() => toggle(fi, v.nombre)} aria-label={`Incluir ${v.nombre}`} />
                      <span className="min-w-0 flex-1 truncate text-fg">
                        {v.nombre}
                        {uni ? (
                          <span className="ml-2 text-[11px] text-fg-subtle" title={uni.map((t) => t.archivo).join(' → ')}>
                            ▸ {uni.length} videos unidos ({uni.map((t) => t.archivo).join(', ')})
                          </span>
                        ) : (
                          v.video && (
                            <span className="ml-2 text-[11px] text-fg-subtle">
                              ▸ {v.video}
                              {v.otros ? ` + ${v.otros} video(s) de material` : ''}
                            </span>
                          )
                        )}
                      </span>
                      {(v.instruccionPropia || custom) && <span className="text-[11px] text-accent">{custom ? 'ajustes propios' : '+ instrucción propia'}</span>}
                      <span className="tabular-nums text-fg-subtle">{mmss(uni ? uni.reduce((s2, t) => s2 + t.duracion, 0) : v.duracion)}</span>
                      {v.problema ? (
                        <span className="text-rose-600 dark:text-rose-400">{v.problema}</span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setAjuste(fi, v.nombre, { abierto: !a.abierto })}
                          className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] ${a.abierto ? 'border-accent bg-surface-2 text-fg' : 'border-line text-fg-muted hover:border-fg-subtle hover:text-fg'}`}
                          title="Instrucción propia, estilo y marca de este proyecto"
                        >
                          <Pencil className="h-3 w-3" /> {a.abierto ? 'Cerrar' : 'Prompt, estilo y marca'}
                        </button>
                      )}
                    </div>
                    {a.abierto && (
                      <div className="mt-2 grid gap-2 pb-1 pl-7 sm:grid-cols-2">
                        {joinable(v).length > 1 && <JoinPicker f={f} v={v} a={a} onChange={(patch) => setAjuste(fi, v.nombre, patch)} />}
                        <span className="text-[11px] font-medium text-fg sm:col-span-2">Prompt de este proyecto (se suma al del lote y manda si chocan)</span>
                        <textarea
                          value={a.instruccion ?? v.instruccionTexto ?? ''}
                          onChange={(e) => setAjuste(fi, v.nombre, { instruccion: e.target.value })}
                          rows={3}
                          maxLength={8000}
                          placeholder="Instrucción propia de este proyecto (se suma a la del lote y manda si chocan)"
                          className="input-clean resize-y px-2 py-1.5 text-[12px] sm:col-span-2"
                        />
                        <select value={a.perfilId} onChange={(e) => setAjuste(fi, v.nombre, { perfilId: e.target.value })} className={small} aria-label="Estilo de este proyecto">
                          <option value="">Estilo: el del lote</option>
                          {perfiles.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.nombre}
                            </option>
                          ))}
                        </select>
                        <select
                          value={a.marcaId}
                          onChange={(e) => {
                            const m = marcas.find((x) => x.id === e.target.value);
                            setAjuste(fi, v.nombre, { marcaId: e.target.value, ...(m?.perfilId && perfiles.some((x) => x.id === m.perfilId) && !a.perfilId ? { perfilId: m.perfilId } : {}) });
                          }}
                          className={small}
                          aria-label="Marca de este proyecto"
                        >
                          <option value="">Marca: la del lote</option>
                          <option value="-">Sin marca</option>
                          {marcas.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.nombre}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}

      {fuentes.length > 0 && (
        <div className="space-y-1 text-[11px] text-fg-subtle">
          <div className="flex flex-wrap items-center gap-2">
            <MaterialFolderField value={null} onChange={() => undefined} taggedFolders={etiquetadas} onTaggedFoldersChange={setEtiquetadas} soloEtiquetadas />
          </div>
          <p>Carpetas con etiqueta para TODOS los proyectos del lote (ej. «Testimonios», «Resultados de clientes»): Claude solo las usa en la parte donde el video, las instrucciones o el material hablan de ese tema.</p>
          <p className="text-[12px] text-fg-muted">Las ediciones quedan como borrador: las apruebas tú.</p>
        </div>
      )}

      {error && (
        <p className="flex items-center gap-2 text-[12px] text-rose-600 dark:text-rose-400">
          <AlertCircle className="h-4 w-4 shrink-0" /> {error}
        </p>
      )}

      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} className="btn-secondary h-9 px-3 text-[13px]">
          Cancelar
        </button>
        <button type="button" disabled={busy || !total || instruccion.trim().length < 5 || !perfilId} onClick={() => void create()} className="btn-primary h-9 px-3 text-[13px]">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Moon className="h-4 w-4" />} Empezar lote ({total})
        </button>
      </div>

      <FolderPickerModal
        open={picking}
        initial={fuentes[fuentes.length - 1]?.vista.carpeta ?? null}
        title="Carpeta para el lote"
        hint="Elige una carpeta: con videos sueltos (cada video = un proyecto), con una subcarpeta por proyecto, o la carpeta de un solo proyecto. Puedes añadir varias. Los originales no se tocan: cada edición trabaja sobre una copia."
        onClose={() => setPicking(false)}
        onPick={async (ruta) => {
          setPicking(false);
          await load(ruta);
        }}
      />
    </section>
  );
}

/** Ajuste por proyecto: unir sus videos o no, cuáles y en qué orden. */
function JoinPicker({ f, v, a, onChange }: { f: Fuente; v: Row; a: Ajuste; onChange: (patch: Partial<Ajuste>) => void }) {
  const ok = joinable(v);
  const unir = a.unir ?? f.unir;
  // Orden actual: los elegidos en su orden y luego el resto (sin marcar)
  const chosen = a.partes ?? ok.map((t) => t.archivo);
  const order = [...chosen, ...ok.map((t) => t.archivo).filter((x) => !chosen.includes(x))];
  const setChosen = (next: string[]) => onChange({ partes: next });
  const move = (name: string, dir: -1 | 1) => {
    const i = chosen.indexOf(name);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= chosen.length) return;
    const next = chosen.slice();
    [next[i], next[j]] = [next[j], next[i]];
    setChosen(next);
  };
  return (
    <div className="space-y-1.5 rounded-lg border border-line p-2 sm:col-span-2">
      <label className="inline-flex cursor-pointer items-center gap-2 text-[11px] font-medium text-fg">
        <input type="checkbox" checked={unir} onChange={(e) => onChange({ unir: e.target.checked })} />
        Unir los {ok.length} videos de esta carpeta y editarlos como uno solo
      </label>
      {unir && (
        <ol className="space-y-0.5">
          {order.map((name) => {
            const t = ok.find((x) => x.archivo === name)!;
            const i = chosen.indexOf(name);
            const on = i >= 0;
            return (
              <li key={name} className={`flex items-center gap-2 text-[11px] ${on ? 'text-fg' : 'text-fg-subtle'}`}>
                <input
                  type="checkbox"
                  checked={on}
                  onChange={() => setChosen(on ? chosen.filter((x) => x !== name) : [...chosen, name])}
                  aria-label={`Unir ${name}`}
                />
                <span className="w-4 text-right tabular-nums">{on ? i + 1 : ''}</span>
                <span className="min-w-0 flex-1 truncate">{name}</span>
                {t.sinAudio && <span className="text-fg-subtle">sin audio</span>}
                <span className="tabular-nums text-fg-subtle">{mmss(t.duracion)}</span>
                <button type="button" disabled={!on || i === 0} onClick={() => move(name, -1)} className="rounded p-0.5 hover:text-fg disabled:opacity-30" aria-label={`Subir ${name}`}>
                  <ArrowUp className="h-3 w-3" />
                </button>
                <button type="button" disabled={!on || i === chosen.length - 1} onClick={() => move(name, 1)} className="rounded p-0.5 hover:text-fg disabled:opacity-30" aria-label={`Bajar ${name}`}>
                  <ArrowDown className="h-3 w-3" />
                </button>
              </li>
            );
          })}
        </ol>
      )}
      {unir && chosen.length < 2 && <p className="text-[11px] text-rose-600 dark:text-rose-400">Elige al menos 2 videos para unir (con uno solo se usa como video principal).</p>}
    </div>
  );
}

/** Gasto pedido por Claude en un video del lote: se aprueba o rechaza aquí, con el monto que se ve. */
function ApprovalRow({ editId, ap, onDecided }: { editId: string; ap: NonNullable<Batch['items'][number]['aprobacion']>; onDecided: () => void }) {
  const [busy, setBusy] = useState<'aprobar' | 'rechazar' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const decide = async (decision: 'aprobar' | 'rechazar') => {
    setBusy(decision);
    setError(null);
    try {
      await call(`/api/editor/projects/${editId}`, { accion: 'decidir_gasto', aprobacion: ap.id, decision, montoUSD: ap.montoUSD });
      onDecided();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar la decisión.');
      onDecided();
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="flex w-full flex-wrap items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2">
      <span className="min-w-0 flex-1 text-[12px] text-fg">
        Claude pide <b className="font-semibold">${ap.montoUSD.toFixed(2)}</b> para: {ap.concepto}
        <span className="ml-1 text-[11px] text-fg-subtle">· pedido a las {hhmm(ap.pedida)}</span>
      </span>
      <button type="button" disabled={!!busy} onClick={() => void decide('rechazar')} className="btn-secondary h-7 px-2.5 text-[11px]">
        {busy === 'rechazar' ? <Loader2 className="h-3 w-3 animate-spin" /> : <X className="h-3 w-3" />} Rechazar
      </button>
      <button type="button" disabled={!!busy} onClick={() => void decide('aprobar')} className="btn-primary h-7 px-2.5 text-[11px]">
        {busy === 'aprobar' ? <Loader2 className="h-3 w-3 animate-spin" /> : <CheckCircle2 className="h-3 w-3" />} Aprobar ${ap.montoUSD.toFixed(2)}
      </button>
      {error && <span className="w-full text-[11px] text-rose-600 dark:text-rose-400">{error}</span>}
    </div>
  );
}
