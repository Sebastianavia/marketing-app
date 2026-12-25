'use client';

import React, { createContext, memo, useContext, useRef, useState } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { AlertTriangle, AudioLines, CheckCircle2, Clapperboard, ExternalLink, FileText, ImageIcon, Loader2, Lock, Paperclip, Play, RefreshCw, SearchCheck, Sparkles, SlidersHorizontal, Volume2, VolumeX } from 'lucide-react';
import { VOICE_MODES, getBrollModel } from '@/config/broll-models';
import { getDirectorSkill } from '@/config/director-skills';
import { formatTime } from '@/lib/director-mode/durations';
import { sceneRefs, sceneTags, tagKindLabel, tagRefs } from '@/lib/director-mode/mentions';
import type { DirectorState } from '@/lib/director-mode/types';
import type { DirectorNode, DirectorNodeData, NodeTone } from './build-graph';
import { TYPE_LABEL } from '../ScriptSceneCard';
import { MentionText, RefThumb, TagChip } from '../refs/ref-common';
import { ClipPicker, sceneClipEstimate } from '../ClipPicker';

/** Acciones que los nodos pueden lanzar (el lienzo las recibe del estudio). */
export interface CanvasActions {
  onClip?: (body: {
    accion: 'ajustar_clip';
    escenaId: string;
    modelo?: string | null;
    resolucion?: string | null;
    imagenInicial?: boolean | null;
    modeloImagen?: string | null;
    continuarAnterior?: boolean | null;
  }) => void;
  /** Ejecutar individualmente una escena de pago aprobada desde el nodo del lienzo. */
  onRunPaidScene?: (paidSceneId: string) => void;
  /** Pedir rehacer individualmente una imagen o clip desde el nodo del lienzo. */
  onRedoPaidScene?: (paidSceneId: string) => void;
  /** Auditar un clip terminado contra los 9 síntomas de IA con Gemini Visión ($0). */
  onAuditPaidScene?: (paidSceneId: string) => Promise<{ ok: boolean; sintomas: string[]; resumen: string } | null>;
  busy?: boolean;
}
export const CanvasActionsContext = createContext<CanvasActions>({});

/** Un solo tipo de nodo ("director") que se dibuja según `data.kind`. Colores con los tokens de la app. */

const TONE: Record<NodeTone, { label: string; dot: string; text: string }> = {
  ok: { label: 'Aprobado', dot: 'bg-emerald-500', text: 'text-emerald-700 dark:text-emerald-400' },
  review: { label: 'Por revisar', dot: 'bg-accent', text: 'text-accent' },
  stale: { label: 'Desactualizado', dot: 'bg-amber-500', text: 'text-amber-700 dark:text-amber-300' },
  pending: { label: 'Pendiente', dot: 'bg-fg-subtle', text: 'text-fg-muted' },
  blocked: { label: 'Bloqueado', dot: 'bg-line-strong', text: 'text-fg-subtle' },
  error: { label: 'Error', dot: 'bg-red-500', text: 'text-red-700 dark:text-red-400' },
  future: { label: 'Próximamente', dot: 'bg-line-strong', text: 'text-fg-subtle' },
};

function Status({ tone, label }: { tone: NodeTone; label?: string }) {
  const t = TONE[tone];
  return (
    <span className={`inline-flex items-center gap-1 text-[10.5px] ${t.text}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${t.dot}`} aria-hidden />
      {label ?? t.label}
    </span>
  );
}

function Shell({
  selected,
  tone,
  width = 250,
  dashed,
  children,
}: {
  selected: boolean;
  tone: NodeTone;
  width?: number;
  dashed?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div
      style={{ width }}
      className={`rounded-xl border bg-surface p-3 text-left shadow-[var(--shadow-card)] transition-colors ${
        dashed ? 'border-dashed opacity-60' : ''
      } ${
        selected
          ? 'border-accent ring-2 ring-accent/30'
          : tone === 'stale'
          ? 'border-amber-500/50'
          : tone === 'error'
          ? 'border-red-500/50'
          : 'border-line hover:border-line-strong'
      }`}
    >
      <Handle type="target" position={Position.Left} className="!h-2 !w-2 !border-0 !bg-line-strong" />
      {children}
      <Handle type="source" position={Position.Right} className="!h-2 !w-2 !border-0 !bg-line-strong" />
    </div>
  );
}

function Header({ icon, title, right }: { icon?: React.ReactNode; title: string; right?: React.ReactNode }) {
  return (
    <div className="flex items-center gap-1.5">
      {icon}
      <span className="text-[12px] font-semibold text-fg">{title}</span>
      <span className="ml-auto">{right}</span>
    </div>
  );
}

const clamp = 'overflow-hidden text-ellipsis [display:-webkit-box] [-webkit-box-orient:vertical]';

type KindData<K extends DirectorNodeData['kind']> = Extract<DirectorNodeData, { kind: K }>;

/** Idea de partida (plantilla, tipo de entrada y texto). */
function IdeaNode({ data, selected }: { data: KindData<'idea'>; selected: boolean }) {
    const e = data.d.entrada;
    const skill = getDirectorSkill(data.d.skill);
    return (
      <Shell selected={selected} tone={data.tone}>
        <Header icon={<FileText className="h-3.5 w-3.5 text-fg-subtle" />} title="Idea" right={<Status tone={data.tone} />} />
        <p className="mt-1 text-[10.5px] text-fg-subtle">
          {skill ? `${skill.icono} ${skill.nombre}` : 'Sin plantilla'} · {e.tipo === 'guion' ? 'Guion' : e.tipo === 'idea' ? 'Idea' : 'PDF'}
          {data.d.confidencial ? ' · confidencial' : ''}
        </p>
        {e.pdfNombre && <p className="mt-1 truncate text-[11px] text-fg-muted">📄 {e.pdfNombre}</p>}
        {e.texto && (
          <p className={`mt-1.5 text-[11.5px] leading-snug text-fg-muted ${clamp}`} style={{ WebkitLineClamp: 4 }}>
            {e.texto}
          </p>
        )}
      </Shell>
    );
}

/** Dirección: respuestas a las preguntas y ajustes. */
function DirectionNode({ data, selected }: { data: KindData<'direccion'>; selected: boolean }) {
    const d = data.d;
    const a = d.ajustes;
    const answered = d.preguntas.filter((q) => q.respuesta);
    return (
      <Shell selected={selected} tone={data.tone}>
        <Header icon={<SlidersHorizontal className="h-3.5 w-3.5 text-fg-subtle" />} title="Dirección" right={<Status tone={data.tone} />} />
        <ul className="mt-1.5 space-y-0.5 text-[11px] text-fg-muted">
          {answered.length ? (
            answered.map((q) => (
              <li key={q.id} className="truncate" title={`${q.pregunta} → ${q.respuesta}`}>
                · {q.respuesta}
              </li>
            ))
          ) : (
            <li className="text-fg-subtle">{d.preguntas.length ? 'Preguntas sin responder' : 'Sin preguntas todavía'}</li>
          )}
        </ul>
        <p className="mt-1.5 text-[10.5px] leading-snug text-fg-subtle">
          {a.formato} · {a.duracionSeg} s · {VOICE_MODES.find((v) => v.id === a.modoVoz)?.label} · {getBrollModel(a.modeloBroll).name}
          {a.avatarNombre ? ` · «${a.avatarNombre}»` : ''}
          {d.locucion?.usarComoVoz ? ' · voz: tu locución' : ''}
        </p>
      </Shell>
    );
}

/** Hueco del guion mientras la IA no lo escribe. */
function PendingScriptNode({ data, selected }: { data: KindData<'guion-pendiente'>; selected: boolean }) {
    return (
      <Shell selected={selected} tone={data.tone}>
        <Header icon={<Sparkles className="h-3.5 w-3.5 text-fg-subtle" />} title="Guion por escenas" right={<Status tone={data.tone} />} />
        <p className="mt-1.5 text-[11.5px] text-fg-muted">Las escenas aparecerán aquí cuando la IA escriba el guion.</p>
      </Shell>
    );
}

/** Escena del guion (miniatura o clip, qué se ve, diálogo, audio y referencias). */
function SceneNode({ data, selected }: { data: KindData<'escena'>; selected: boolean }) {
    const s = data.scene;
    return (
      <Shell selected={selected} tone={data.tone} width={260}>
        {(data.videoUrl || data.thumbUrl) && (
          <div className="relative -mx-1 -mt-1 mb-2 overflow-hidden rounded-lg border border-line bg-black">
            {data.videoUrl ? (
              <video
                src={data.videoUrl}
                muted
                loop
                playsInline
                preload="metadata"
                onMouseEnter={(ev) => void ev.currentTarget.play().catch(() => undefined)}
                onMouseLeave={(ev) => ev.currentTarget.pause()}
                className="h-24 w-full object-cover"
              />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={data.thumbUrl} alt={`Escena ${s.orden}`} className="h-24 w-full object-cover" />
            )}
            <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/80 via-black/35 to-transparent px-2 py-1 text-[10px] text-white">
              <span className="font-semibold">TOMA {String(s.orden).padStart(2, '0')}</span>
              <span className="font-mono">{formatTime(s.inicio)}–{formatTime(s.fin)}</span>
            </div>
          </div>
        )}
        <Header
          title={`Escena ${s.orden}`}
          right={<span className="font-mono text-[10.5px] text-fg-subtle">[{formatTime(s.inicio)}–{formatTime(s.fin)}]</span>}
        />
        <div className="mt-1 flex items-center gap-2">
          <span className="rounded bg-surface-2 px-1.5 py-px text-[10px] text-fg-muted">{TYPE_LABEL[s.tipo]}</span>
          <Status tone={data.tone} />
        </div>
        <p className={`mt-1.5 text-[11px] leading-snug text-fg-muted ${clamp}`} style={{ WebkitLineClamp: 2 }}>
          {s.queSeVe ? <MentionText text={s.queSeVe} tags={data.d.etiquetas} /> : '—'}
        </p>
        {s.dialogo && (
          <p className={`mt-1 text-[11.5px] leading-snug text-fg ${clamp}`} style={{ WebkitLineClamp: 2 }}>
            «{s.dialogo}»
          </p>
        )}
        {s.duracionPedidaSeg !== undefined && (
          <p className="mt-1 text-[10px] text-amber-700 dark:text-amber-300">
            Pediste {s.duracionPedidaSeg} s → {s.duracionSeg} s por el modelo
          </p>
        )}
        {s.audio && (
          <p className="mt-1 text-[10px] text-fg-subtle" title="Inicio, fin y diálogo los manda tu locución">
            🎙️ Sigue tu audio · clip de {s.clipSeg} s{s.clipSeg && s.clipSeg > s.duracionSeg + 0.05 ? `, se recorta a ${s.duracionSeg.toFixed(1)} s` : ''}
          </p>
        )}
        <SceneRefsLine d={data.d} sceneId={s.id} />
      </Shell>
    );
}

/** Prompt de video de una escena. */
function PromptNode({ data, selected }: { data: KindData<'prompt'>; selected: boolean }) {
    const s = data.scene;
    const label = !s.prompt ? (data.tone === 'blocked' ? 'Bloqueado' : 'Sin prompt') : undefined;
    return (
      <Shell selected={selected} tone={data.tone}>
        <Header title={`Prompt ${s.orden}`} right={<Status tone={data.tone} label={label} />} />
        {s.prompt ? (
          <>
            <p className={`mt-1.5 font-mono text-[10.5px] leading-snug text-fg-muted ${clamp}`} style={{ WebkitLineClamp: 4 }}>
              {s.prompt.texto}
            </p>
            <p className="mt-1 text-[10px] text-fg-subtle">
              {s.prompt.modelo === 'manual' ? 'Editado a mano' : s.prompt.modelo} · $0
            </p>
          </>
        ) : (
          <p className="mt-1.5 text-[11px] text-fg-subtle">Todavía no hay prompt para esta escena.</p>
        )}
      </Shell>
    );
}

/** Etiqueta de referencias (@mención) con sus archivos. */
function TagNode({ data, selected }: { data: KindData<'etiqueta'>; selected: boolean }) {
    const t = data.tag;
    const own = tagRefs(data.d, t.id);
    const k = tagKindLabel(t.tipo);
    return (
      <Shell selected={selected} tone={data.tone} width={230} dashed={!t.confirmada && !selected}>
        <Header title={`${k.icono} ${k.label}`} right={<Status tone={data.tone} label={t.confirmada ? 'Confirmada' : 'Propuesta'} />} />
        <div className="mt-1.5">
          <TagChip tag={t} />
          {t.nombre !== t.mencion && <span className="ml-1.5 text-[11px] text-fg-muted">{t.nombre}</span>}
        </div>
        {own.length > 0 && (
          <div className="mt-1.5 flex gap-1">
            {own.slice(0, 4).map((r) => (
              <RefThumb key={r.id} productionId={data.pid} r={r} size={34} />
            ))}
            {own.length > 4 && <span className="self-center text-[10px] text-fg-subtle">+{own.length - 4}</span>}
          </div>
        )}
        {t.avatarNombre && <p className="mt-1 truncate text-[10.5px] text-fg-subtle">Avatar «{t.avatarNombre}»</p>}
        {!own.length && !t.avatarNombre && <p className="mt-1 text-[10.5px] text-fg-subtle">Sin archivos</p>}
      </Shell>
    );
}

/** Locución propia. */
function VoiceoverNode({ data, selected }: { data: KindData<'locucion'>; selected: boolean }) {
    const loc = data.d.locucion!;
    const t = loc.transcripcion;
    return (
      <Shell selected={selected} tone={data.tone} width={230}>
        <Header icon={<AudioLines className="h-3.5 w-3.5 text-fg-subtle" />} title="Tu locución" right={<Status tone={data.tone} label={t ? 'Transcrita' : 'Sin transcribir'} />} />
        <p className="mt-1.5 text-[11px] text-fg-muted">
          {Math.round(loc.duracionSeg)} s{t ? ` · ${t.frases.length} frases · ${t.motor === 'gemini' ? 'Gemini (aprox.)' : 'ElevenLabs'}` : ''}
        </p>
        <p className="mt-1 text-[10.5px] text-fg-subtle">{loc.usarComoVoz ? 'Es la voz del video ($0 en ElevenLabs)' : 'Solo como referencia'}</p>
      </Shell>
    );
}

/** Referencias sin etiqueta. */
function LooseRefsNode({ data, selected }: { data: KindData<'sueltas'>; selected: boolean }) {
    const loose = (data.d.referencias ?? []).filter((r) => !r.etiquetaId && !r.escenaId && r.id !== data.d.locucion?.refId);
    return (
      <Shell selected={selected} tone={data.tone} width={230}>
        <Header icon={<Paperclip className="h-3.5 w-3.5 text-fg-subtle" />} title="Sin etiqueta" right={<span className="text-[10.5px] text-fg-subtle">{loose.length}</span>} />
        <div className="mt-1.5 flex flex-wrap gap-1">
          {loose.slice(0, 6).map((r) => (
            <RefThumb key={r.id} productionId={data.pid} r={r} size={30} />
          ))}
        </div>
        <p className="mt-1 text-[10.5px] text-fg-subtle">Toca para etiquetarlas</p>
      </Shell>
    );
}

/** Etapa que aún no existe. */
function FutureNode({ data }: { data: KindData<'futuro'> }) {
    return (
      <Shell selected={false} tone="future" width={data.compacto ? 150 : 200} dashed>
        <Header icon={<Lock className="h-3 w-3 text-fg-subtle" />} title={data.titulo} />
        <p className="mt-1 text-[10px] text-fg-subtle">Próximamente · Fase {data.fase}</p>
      </Shell>
    );
}

function DirectorNodeView({ data, selected }: NodeProps<DirectorNode>) {
  switch (data.kind) {
    case 'idea':
      return <IdeaNode data={data} selected={selected} />;
    case 'direccion':
      return <DirectionNode data={data} selected={selected} />;
    case 'guion-pendiente':
      return <PendingScriptNode data={data} selected={selected} />;
    case 'escena':
      return <SceneNode data={data} selected={selected} />;
    case 'prompt':
      return <PromptNode data={data} selected={selected} />;
    case 'etiqueta':
      return <TagNode data={data} selected={selected} />;
    case 'locucion':
      return <VoiceoverNode data={data} selected={selected} />;
    case 'sueltas':
      return <LooseRefsNode data={data} selected={selected} />;
    case 'produccion':
      return <ProductionNodeView data={data} />;
    case 'imagen-config':
      return <ImageConfigNode d={data.d} sceneId={data.scene.id} />;
    case 'clip-config':
      return <ClipConfigNode d={data.d} sceneId={data.scene.id} />;
    case 'futuro':
      return <FutureNode data={data} />;
  }
}

function ProductionNodeView({ data }: { data: Extract<DirectorNode['data'], { kind: 'produccion' }> }) {
  const { onRunPaidScene, onRedoPaidScene, onAuditPaidScene, busy } = useContext(CanvasActionsContext);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [muted, setMuted] = useState(true);
  const [auditing, setAuditing] = useState(false);
  const [qaResult, setQaResult] = useState<{ ok: boolean; sintomas: string[]; resumen: string } | null>(null);
  const canRunSingle = Boolean(
    data.paidSceneId &&
      onRunPaidScene &&
      (data.paidEstado === 'aprobada' || data.paidEstado === 'fallida')
  );
  const canRedoSingle = Boolean(
    data.paidSceneId &&
      onRedoPaidScene &&
      (data.paidEstado === 'lista' || data.paidEstado === 'fallida')
  );
  const canAuditClip = Boolean(
    data.paidSceneId &&
      onAuditPaidScene &&
      data.titulo === 'Clip' &&
      data.paidEstado === 'lista'
  );
  const isVertical = data.aspectRatio === '9:16';

  return (
    <Shell selected={false} tone={data.tone} width={data.compacto ? 185 : 230}>
      <Header
        icon={data.titulo === 'Imagen inicial' ? <ImageIcon className="h-3 w-3 text-fg-subtle" /> : <Clapperboard className="h-3 w-3 text-fg-subtle" />}
        title={data.titulo}
      />

      {data.thumb && (
        <div className="nodrag nopan group relative mt-1.5 overflow-hidden rounded-md border border-line bg-surface-2">
          <a href={data.thumb} target="_blank" rel="noreferrer" className="block" title="Abrir imagen en tamaño completo">
            {/* eslint-disable-next-line @next/next/no-img-element -- archivo local servido por la app */}
            <img
              src={data.thumb}
              alt="Imagen inicial"
              className={`w-full object-cover transition-transform duration-200 group-hover:scale-[1.02] ${isVertical ? 'max-h-40' : 'max-h-28'}`}
            />
          </a>
        </div>
      )}

      {data.videoUrl && (
        <div
          className="nodrag nopan group relative mt-1.5 overflow-hidden rounded-md border border-line bg-black"
          onMouseEnter={() => {
            void videoRef.current?.play().catch(() => undefined);
          }}
          onMouseLeave={() => {
            if (videoRef.current && muted) {
              videoRef.current.pause();
            }
          }}
        >
          <video
            ref={videoRef}
            src={data.videoUrl}
            muted={muted}
            loop
            playsInline
            preload="metadata"
            className={`w-full object-cover ${isVertical ? 'max-h-40' : 'max-h-28'}`}
          />
          <button
            type="button"
            onClick={(ev) => {
              ev.stopPropagation();
              const nextMuted = !muted;
              setMuted(nextMuted);
              if (videoRef.current) {
                videoRef.current.muted = nextMuted;
                if (!nextMuted) void videoRef.current.play().catch(() => undefined);
              }
            }}
            className="absolute bottom-1.5 right-1.5 rounded-full bg-black/65 p-1 text-white hover:bg-black/85 cursor-pointer"
            title={muted ? 'Activar sonido del clip' : 'Silenciar clip'}
          >
            {muted ? <VolumeX className="h-3 w-3" /> : <Volume2 className="h-3 w-3" />}
          </button>
          <span className="pointer-events-none absolute left-1.5 top-1.5 rounded bg-black/60 px-1 py-0.5 text-[9.5px] text-white opacity-80 group-hover:opacity-0">
            Hover para reproducir
          </span>
        </div>
      )}

      <div className="mt-1.5 flex items-center justify-between gap-1">
        <Status tone={data.tone} label={data.estado} />
        {data.href && (
          <a
            href={data.href}
            target="_blank"
            rel="noreferrer"
            className="nodrag inline-flex items-center gap-0.5 text-[10px] text-accent hover:underline"
            title="Abrir en pestaña nueva"
          >
            <ExternalLink className="h-2.5 w-2.5" /> Abrir
          </a>
        )}
      </div>

      {data.detalle && <p className="mt-1 text-[10px] leading-snug text-fg-subtle">{data.detalle}</p>}

      {qaResult && (
        <div
          className={`mt-1.5 rounded-md border p-1.5 text-[10px] leading-snug ${
            qaResult.ok
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
              : 'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-200'
          }`}
        >
          <div className="flex items-center gap-1 font-medium">
            {qaResult.ok ? <CheckCircle2 className="h-3 w-3 shrink-0" /> : <AlertTriangle className="h-3 w-3 shrink-0" />}
            <span>{qaResult.ok ? 'Realismo OK (9/9)' : `${qaResult.sintomas.length} síntoma(s) IA`}</span>
          </div>
          {qaResult.sintomas.length > 0 && (
            <p className="mt-0.5 text-[9.5px] opacity-90">{qaResult.sintomas.join(' · ')}</p>
          )}
          {qaResult.resumen && <p className="mt-0.5 text-[9.5px] opacity-80">{qaResult.resumen}</p>}
        </div>
      )}

      {(canRunSingle || canRedoSingle || canAuditClip) && (
        <div className="nodrag nopan mt-1.5 flex flex-wrap items-center gap-1 border-t border-line pt-1.5" onClick={(ev) => ev.stopPropagation()}>
          {canRunSingle && (
            <button
              type="button"
              disabled={busy}
              onClick={() => data.paidSceneId && onRunPaidScene?.(data.paidSceneId)}
              className="btn-primary h-6 flex-1 px-2 text-[10.5px]"
              title="Generar únicamente este elemento ahora"
            >
              <Play className="h-2.5 w-2.5" /> Generar esta
            </button>
          )}
          {canRedoSingle && (
            <button
              type="button"
              disabled={busy}
              onClick={() => data.paidSceneId && onRedoPaidScene?.(data.paidSceneId)}
              className="btn-secondary h-6 flex-1 px-2 text-[10.5px]"
              title="Archivar versión actual y pedir nueva aprobación para rehacer solo este nodo"
            >
              <RefreshCw className="h-2.5 w-2.5" /> Rehacer
            </button>
          )}
          {canAuditClip && (
            <button
              type="button"
              disabled={busy || auditing}
              onClick={async () => {
                if (!data.paidSceneId || !onAuditPaidScene) return;
                setAuditing(true);
                try {
                  const res = await onAuditPaidScene(data.paidSceneId);
                  if (res) setQaResult(res);
                } finally {
                  setAuditing(false);
                }
              }}
              className="btn-secondary h-6 px-1.5 text-[10px]"
              title="Revisar el clip con Gemini Visión ($0) contra los 9 síntomas de IA de Buzzy"
            >
              {auditing ? <Loader2 className="h-2.5 w-2.5 animate-spin" /> : <SearchCheck className="h-2.5 w-2.5" />} QA
            </button>
          )}
        </div>
      )}
    </Shell>
  );
}

function ImageConfigNode({ d, sceneId }: { d: DirectorState; sceneId: string }) {
  const s = d.guion?.escenas.find((x) => x.id === sceneId);
  if (!s) return null;
  const e = sceneClipEstimate(s, d);
  return (
    <Shell selected={false} tone="pending" width={170} dashed={!e.imagenInicial && !e.continuarAnterior}>
      <Header icon={<ImageIcon className="h-3 w-3 text-fg-subtle" />} title={e.continuarAnterior ? 'Continuidad' : 'Imagen inicial'} />
      <p className="mt-1 text-[10.5px] text-fg-muted">
        {e.continuarAnterior
          ? '🔗 Último fotograma anterior · $0'
          : e.imagenInicial
            ? `${e.imageModel.name.replace(/\s*\(.*\)$/, '')} · ≈ $${e.imagenUSD.toFixed(3)}`
            : 'Desactivada: el clip parte solo del texto'}
      </p>
      <p className="mt-0.5 text-[10px] text-fg-subtle">
        {e.continuarAnterior
          ? 'Extrae el cierre del clip anterior para transición continua.'
          : e.imagenInicial
            ? 'Primer fotograma con tu avatar y tus referencias.'
            : 'Actívala en el clip.'}
      </p>
    </Shell>
  );
}

function ClipConfigNode({ d, sceneId }: { d: DirectorState; sceneId: string }) {
  const { onClip, busy } = useContext(CanvasActionsContext);
  const s = d.guion?.escenas.find((x) => x.id === sceneId);
  if (!s) return null;
  return (
    <Shell selected={false} tone="pending" width={200}>
      <Header icon={<Clapperboard className="h-3 w-3 text-fg-subtle" />} title="Clip" right={<span className="text-[10px] text-fg-subtle">{s.clipSeg ?? s.duracionSeg} s</span>} />
      <div className="mt-1.5">
        {onClip ? (
          <ClipPicker scene={s} d={d} compact disabled={busy} onChange={onClip} />
        ) : (
          <p className="text-[10.5px] text-fg-muted">{sceneClipEstimate(s, d).model.name}</p>
        )}
      </div>
    </Shell>
  );
}

/** Etiquetas que usa la escena y cuántas referencias son solo suyas. */
function SceneRefsLine({ d, sceneId }: { d: DirectorState; sceneId: string }) {
  const s = d.guion?.escenas.find((x) => x.id === sceneId);
  if (!s) return null;
  const tags = sceneTags(d, s);
  const own = sceneRefs(d, sceneId).length;
  if (!tags.length && !own) return null;
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1">
      {tags.slice(0, 4).map((t) => (
        <TagChip key={t.id} tag={t} />
      ))}
      {tags.length > 4 && <span className="text-[10px] text-fg-subtle">+{tags.length - 4}</span>}
      {own > 0 && (
        <span className="inline-flex items-center gap-0.5 text-[10.5px] text-fg-subtle" title="Referencias solo para esta escena">
          <Paperclip className="h-3 w-3" />
          {own}
        </span>
      )}
    </div>
  );
}

export const nodeTypes = { director: memo(DirectorNodeView) };
