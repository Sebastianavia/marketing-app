import type { Edge, Node } from '@xyflow/react';
import { sceneTags } from '@/lib/director-mode/mentions';
import { promptIsStale } from '@/lib/director-mode/stages';
import type { DirectorScene, DirectorState, DirectorTag, StageStatus } from '@/lib/director-mode/types';

/**
 * produccion.json (campo director) → nodos y aristas del lienzo. Función pura:
 * no guarda nada; las posiciones movidas a mano viven en el navegador (DirectorCanvas).
 *
 *   [Etiquetas] ┄→ [Escena N que las usa]
 *   [Idea] → [Dirección] → [Escena N] → [Prompt N] ┄ [Imagen N] ┄ [Clip N] ┄ [Video final]
 */

export type NodeTone = 'ok' | 'review' | 'stale' | 'pending' | 'blocked' | 'error' | 'future';

export type DirectorNodeData =
  | { kind: 'idea'; tone: NodeTone; d: DirectorState }
  | { kind: 'direccion'; tone: NodeTone; d: DirectorState }
  | { kind: 'escena'; tone: NodeTone; d: DirectorState; scene: DirectorScene; pid?: string; thumbUrl?: string; videoUrl?: string }
  | { kind: 'prompt'; tone: NodeTone; d: DirectorState; scene: DirectorScene }
  | { kind: 'guion-pendiente'; tone: NodeTone; d: DirectorState }
  | { kind: 'etiqueta'; tone: NodeTone; d: DirectorState; tag: DirectorTag; pid: string }
  | { kind: 'sueltas'; tone: NodeTone; d: DirectorState; pid: string }
  | { kind: 'locucion'; tone: NodeTone; d: DirectorState; pid: string }
  | { kind: 'futuro'; tone: 'future'; titulo: string; fase: number; compacto?: boolean }
  /** Antes de preparar: imagen inicial y clip de una toma de apoyo, con su selector. */
  | { kind: 'imagen-config'; tone: NodeTone; d: DirectorState; scene: DirectorScene }
  | { kind: 'clip-config'; tone: NodeTone; d: DirectorState; scene: DirectorScene }
  /** Generación (escenas de pago y video final): estado real de la producción. */
  | {
      kind: 'produccion';
      tone: NodeTone;
      titulo: string;
      estado: string;
      detalle?: string;
      compacto?: boolean;
      /** Id de la escena de pago en Production.escenas (p. ej. 'e2') para acciones individuales en el nodo. */
      paidSceneId?: string;
      paidEstado?: PaidSceneLite['estado'];
      /** Miniatura (imagen inicial lista). */
      thumb?: string;
      /** Video reproducible en el nodo (clip o video final). */
      videoUrl?: string;
      /** Enlace para ver el archivo (clip o video final). */
      href?: string;
      aspectRatio?: '9:16' | '16:9' | '1:1';
    };

/** Lo mínimo de una escena de pago (Production.escenas) que el lienzo necesita. */
export interface PaidSceneLite {
  id: string;
  estado: 'pendiente' | 'aprobada' | 'generando' | 'lista' | 'fallida' | 'rechazada';
  estimadoUSD: number;
  gastoUSD: number;
  error?: string;
}

const PAID_STATE: Record<PaidSceneLite['estado'], { tone: NodeTone; label: string }> = {
  pendiente: { tone: 'pending', label: 'Espera tu aprobación' },
  aprobada: { tone: 'review', label: 'Aprobada · por generar' },
  generando: { tone: 'review', label: 'Generando…' },
  lista: { tone: 'ok', label: 'Lista' },
  fallida: { tone: 'error', label: 'Falló' },
  rechazada: { tone: 'blocked', label: 'Rechazada' },
};

const usd = (n: number) => `$${n.toFixed(n < 1 ? 3 : 2)}`;

export type DirectorNode = Node<DirectorNodeData, 'director'>;

/** Ids de nodo: los usa el chat para saber en qué está enfocado. */
export const nodeId = {
  idea: 'idea',
  direccion: 'direccion',
  guionPendiente: 'guion-pendiente',
  etiqueta: (id: string) => `etiqueta:${id}`,
  sueltas: 'sueltas',
  locucion: 'locucion',
  escena: (id: string) => `escena:${id}`,
  prompt: (id: string) => `prompt:${id}`,
  imagen: (id: string) => `imagen:${id}`,
  clip: (id: string) => `clip:${id}`,
  final: 'final',
};

export function parseNodeId(id: string | null): { kind: string; sceneId?: string } | null {
  if (!id) return null;
  const [kind, sceneId] = id.split(':');
  return { kind, sceneId };
}

export function stageTone(estado: StageStatus): NodeTone {
  switch (estado) {
    case 'aprobada':
      return 'ok';
    case 'por_revisar':
      return 'review';
    case 'desactualizada':
      return 'stale';
    case 'pendiente':
      return 'pending';
    case 'bloqueada':
      return 'blocked';
    case 'error':
      return 'error';
  }
}

const RANK: NodeTone[] = ['error', 'stale', 'review', 'pending', 'blocked', 'ok'];
/** El estado "peor" de varios (para Dirección = Preguntas + Ajustes). */
function worst(...tones: NodeTone[]): NodeTone {
  return RANK.find((t) => tones.includes(t)) ?? 'ok';
}

// Columnas (x) y alto de fila (y)
const X = { ref: -330, idea: 0, direccion: 300, escena: 620, prompt: 980, imagen: 1340, clip: 1540, final: 1760 };
const ROW = 190;
const REF_ROW = 150;

/** Nodos y aristas que se van añadiendo. */
class GraphBuilder {
  readonly nodes: DirectorNode[] = [];
  readonly edges: Edge[] = [];

  add(id: string, x: number, y: number, data: DirectorNodeData) {
    this.nodes.push({
      id,
      type: 'director',
      position: { x, y },
      data,
      // Los nodos futuros, de producción y de selector no se eligen (no enfocan el chat)
      ...(data.kind === 'futuro' || data.kind === 'produccion' || data.kind === 'imagen-config' || data.kind === 'clip-config'
        ? { selectable: false, focusable: false }
        : {}),
    });
  }

  link(source: string, target: string, future = false, cls?: string, animated = false) {
    this.edges.push({
      id: `${source}->${target}`,
      source,
      target,
      type: 'smoothstep',
      className: cls ?? (future ? 'lulo-edge-future' : 'lulo-edge'),
      animated,
    });
  }
}

/** Columna de referencias: locución, una etiqueta por nodo y «Sin etiqueta» si hay archivos sueltos. */
function addReferenceColumn(g: GraphBuilder, d: DirectorState, pid: string, midY: number) {
  const tags = d.etiquetas ?? [];
  const loose = (d.referencias ?? []).filter((r) => !r.etiquetaId && !r.escenaId && r.id !== d.locucion?.refId);
  const refCount = (d.locucion ? 1 : 0) + tags.length + (loose.length ? 1 : 0);
  const refTop = midY - ((refCount - 1) * REF_ROW) / 2;
  let refRow = 0;
  if (d.locucion) {
    g.add(nodeId.locucion, X.ref, refTop + refRow++ * REF_ROW, { kind: 'locucion', tone: d.locucion.transcripcion ? 'ok' : 'pending', d, pid });
    g.link(nodeId.locucion, nodeId.direccion, false, 'lulo-edge-ref');
  }
  tags.forEach((t) => g.add(nodeId.etiqueta(t.id), X.ref, refTop + refRow++ * REF_ROW, { kind: 'etiqueta', tone: t.confirmada ? 'ok' : 'review', d, tag: t, pid }));
  if (loose.length) {
    g.add(nodeId.sueltas, X.ref, refTop + refRow * REF_ROW, { kind: 'sueltas', tone: 'pending', d, pid });
    g.link(nodeId.sueltas, nodeId.idea, false, 'lulo-edge-ref');
  }
}

const TAG_EDGE: Partial<Record<DirectorTag['tipo'], string>> = {
  personaje: 'lulo-edge-personaje',
  lugar: 'lulo-edge-lugar',
  producto: 'lulo-edge-producto',
  estilo: 'lulo-edge-estilo',
};

/** Sin prompt: bloqueado o pendiente (en ámbar si los demás ya existen). Con prompt viejo: desactualizado. */
function promptToneFor(d: DirectorState, s: DirectorScene, promptsStarted: boolean): NodeTone {
  if (!s.prompt) {
    if (d.etapas.prompts.estado === 'bloqueada') return 'blocked';
    return promptsStarted ? 'stale' : 'pending';
  }
  return promptIsStale(s, d) ? 'stale' : stageTone(d.etapas.prompts.estado);
}

const paidDetail = (x: PaidSceneLite) => (x.estado === 'fallida' && x.error ? x.error.slice(0, 80) : x.gastoUSD > 0 ? `${usd(x.gastoUSD)} gastado` : `≈ ${usd(x.estimadoUSD)}`);
const generatingEdge = (estado: PaidSceneLite['estado']) => [estado !== 'lista' && estado !== 'generando', estado === 'generando' ? 'lulo-edge-generating' : undefined, estado === 'generando'] as const;

type GenMap = NonNullable<DirectorState['produccion']>['mapa'][number];

/** Con la producción preparada, imagen y clip muestran su estado real. */
function addPaidMedia(
  g: GraphBuilder,
  d: DirectorState,
  s: DirectorScene,
  y: number,
  o: { m: GenMap; clip: PaidSceneLite; img?: PaidSceneLite; voz?: PaidSceneLite; sceneThumb?: string; sceneVideo?: string }
) {
  const { m, clip, img, voz } = o;
  const st = PAID_STATE[clip.estado];
  if (m.imagen && img) {
    g.add(nodeId.imagen(s.id), X.imagen, y + 40, {
      kind: 'produccion',
      tone: PAID_STATE[img.estado].tone,
      titulo: 'Imagen inicial',
      estado: PAID_STATE[img.estado].label,
      detalle: paidDetail(img),
      compacto: true,
      paidSceneId: img.id,
      paidEstado: img.estado,
      aspectRatio: d.ajustes.formato,
      ...(img.estado === 'lista' ? { thumb: o.sceneThumb } : {}),
    });
    g.link(nodeId.prompt(s.id), nodeId.imagen(s.id), ...generatingEdge(img.estado));
  }
  g.add(nodeId.clip(s.id), m.imagen ? X.clip + 40 : X.imagen + 60, y + 40, {
    kind: 'produccion',
    tone: voz && voz.estado !== 'lista' && clip.estado === 'lista' ? PAID_STATE[voz.estado].tone : st.tone,
    titulo: 'Clip',
    estado: st.label,
    detalle: paidDetail(clip),
    compacto: true,
    paidSceneId: clip.id,
    paidEstado: clip.estado,
    aspectRatio: d.ajustes.formato,
    ...(o.sceneVideo ? { videoUrl: o.sceneVideo, href: o.sceneVideo } : {}),
  });
  g.link(m.imagen ? nodeId.imagen(s.id) : nodeId.prompt(s.id), nodeId.clip(s.id), ...generatingEdge(clip.estado));
}

/** Antes de preparar: selectores de imagen inicial y clip (tomas de apoyo) o el aviso de HeyGen (avatar). */
function addPendingMedia(g: GraphBuilder, d: DirectorState, s: DirectorScene, y: number) {
  if (s.tipo === 'broll') {
    g.add(nodeId.imagen(s.id), X.imagen, y + 40, { kind: 'imagen-config', tone: 'pending', d, scene: s });
    g.add(nodeId.clip(s.id), X.clip + 40, y + 40, { kind: 'clip-config', tone: 'pending', d, scene: s });
    g.link(nodeId.prompt(s.id), nodeId.imagen(s.id), true);
    g.link(nodeId.imagen(s.id), nodeId.clip(s.id), true);
    return;
  }
  g.add(nodeId.clip(s.id), X.imagen + 60, y + 40, {
    kind: 'produccion',
    tone: 'pending',
    titulo: 'Clip',
    estado: 'HeyGen Avatar IV',
    detalle: 'Tu foto con labios sincronizados. Se presupuesta al preparar.',
    compacto: true,
  });
  g.link(nodeId.prompt(s.id), nodeId.clip(s.id), true);
}

/** Fila de una escena: escena → prompt → imagen/clip → video final. */
function addSceneRow(g: GraphBuilder, d: DirectorState, s: DirectorScene, i: number, o: { pid: string; paidById: Map<string, PaidSceneLite>; promptsStarted: boolean }) {
  const { pid, paidById } = o;
  const gen = d.produccion;
  const y = i * ROW;
  const m = gen?.mapa.find((x) => x.escenaId === s.id);
  const clip = m && paidById.get(m.clip);
  const img = m?.imagen ? paidById.get(m.imagen) : undefined;
  const media = (paidId: string, rol: 'imagen' | 'clip', v: number) => `/api/director-mode/${pid}/produccion?escena=${paidId}&rol=${rol}&v=${v}`;
  const sceneThumb = img?.estado === 'lista' && m?.imagen ? media(img.id, 'imagen', Math.round(img.gastoUSD * 1e4)) : undefined;
  const sceneVideo = clip?.estado === 'lista' && m ? media(clip.id, 'clip', Math.round(clip.gastoUSD * 1e4)) : undefined;

  g.add(nodeId.escena(s.id), X.escena, y, { kind: 'escena', tone: stageTone(d.etapas.guion.estado), d, scene: s, pid, thumbUrl: sceneThumb, videoUrl: sceneVideo });
  g.link(nodeId.direccion, nodeId.escena(s.id));
  for (const t of sceneTags(d, s)) g.link(nodeId.etiqueta(t.id), nodeId.escena(s.id), false, TAG_EDGE[t.tipo] ?? 'lulo-edge-ref');

  g.add(nodeId.prompt(s.id), X.prompt, y, { kind: 'prompt', tone: promptToneFor(d, s, o.promptsStarted), d, scene: s });
  g.link(nodeId.escena(s.id), nodeId.prompt(s.id));

  if (gen && m && clip) addPaidMedia(g, d, s, y, { m, clip, img, voz: m.voz ? paidById.get(m.voz) : undefined, sceneThumb, sceneVideo });
  else addPendingMedia(g, d, s, y);
  g.link(nodeId.clip(s.id), nodeId.final, !gen?.final);
}

/** Video final: estado real de la producción (o «futuro» si aún no se preparó). */
function addFinalNode(g: GraphBuilder, d: DirectorState, pid: string, paidById: Map<string, PaidSceneLite>, midY: number) {
  const gen = d.produccion;
  if (!gen) {
    g.add(nodeId.final, X.final + 40, midY + 30, { kind: 'futuro', tone: 'future', titulo: 'Video final', fase: 4 });
    return;
  }
  const mine = gen.mapa.flatMap((m) => [m.clip, ...(m.voz ? [m.voz] : []), ...(m.imagen ? [m.imagen] : [])]).concat(gen.vozGeneral ? [gen.vozGeneral] : []);
  const all = mine.map((id) => paidById.get(id)).filter((x): x is PaidSceneLite => Boolean(x));
  const ready = all.length > 0 && all.every((x) => x.estado === 'lista');
  const spent = all.reduce((t, x) => t + x.gastoUSD, 0);
  const vozGeneral = gen.vozGeneral ? paidById.get(gen.vozGeneral) : undefined;
  const finalUrl = gen.final ? `/api/director-mode/${pid}/produccion?final=1&v=${gen.final.version}` : undefined;
  const failed = all.some((x) => x.estado === 'fallida');
  const waiting = all.some((x) => x.estado === 'pendiente');
  g.add(nodeId.final, X.final + 40, midY + 30, {
    kind: 'produccion',
    tone: gen.final ? 'ok' : ready ? 'review' : failed ? 'error' : 'pending',
    titulo: 'Video final',
    estado: gen.final ? `Montado · v${gen.final.version}` : ready ? 'Listo para montar' : waiting ? 'Espera tu aprobación' : 'En producción',
    detalle: [
      gen.final ? `${gen.final.duracionSeg.toFixed(1)} s · ${gen.final.archivo}` : '',
      vozGeneral ? `Locución: ${PAID_STATE[vozGeneral.estado].label.toLowerCase()}` : '',
      spent > 0 ? `${usd(spent)} gastado` : '',
    ]
      .filter(Boolean)
      .join(' · '),
    aspectRatio: d.ajustes.formato,
    ...(finalUrl ? { videoUrl: finalUrl, href: finalUrl } : {}),
  });
}

/** `pid` = id de la producción (para las miniaturas de las referencias). */
export function buildGraph(d: DirectorState, pid = '', paid: PaidSceneLite[] = []): { nodes: DirectorNode[]; edges: Edge[] } {
  const paidById = new Map(paid.map((p) => [p.id, p]));
  const scenes = d.guion?.escenas ?? [];
  const midY = ((Math.max(1, scenes.length) - 1) * ROW) / 2;
  const g = new GraphBuilder();

  addReferenceColumn(g, d, pid, midY);
  g.add(nodeId.idea, X.idea, midY, { kind: 'idea', tone: stageTone(d.etapas.idea.estado), d });
  g.add(nodeId.direccion, X.direccion, midY, {
    kind: 'direccion',
    tone: worst(stageTone(d.etapas.preguntas.estado), stageTone(d.etapas.ajustes.estado)),
    d,
  });
  g.link(nodeId.idea, nodeId.direccion);

  if (!scenes.length) {
    for (const t of d.etiquetas ?? []) g.link(nodeId.etiqueta(t.id), nodeId.idea, false, 'lulo-edge-ref');
    g.add(nodeId.guionPendiente, X.escena, midY, { kind: 'guion-pendiente', tone: stageTone(d.etapas.guion.estado), d });
    g.link(nodeId.direccion, nodeId.guionPendiente);
    g.add(nodeId.final, X.final, midY, { kind: 'futuro', tone: 'future', titulo: 'Video final', fase: 4 });
    g.link(nodeId.guionPendiente, nodeId.final, true);
    return { nodes: g.nodes, edges: g.edges };
  }

  const promptsStarted = scenes.some((s) => s.prompt);
  scenes.forEach((s, i) => addSceneRow(g, d, s, i, { pid, paidById, promptsStarted }));
  addFinalNode(g, d, pid, paidById, midY);
  return { nodes: g.nodes, edges: g.edges };
}
