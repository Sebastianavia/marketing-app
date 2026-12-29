import { randomUUID } from 'crypto';
import { z } from 'zod';
import { getSettings } from '@/lib/data/settings';
import { assertScope, cloudReady, scopedDocs, type Ambito } from './shared-doc';
import type { EditProject } from './types';

/**
 * Módulo "Estilos de Edición":
 * Perfiles de dirección/edición extraídos de videos de referencia (archivo local o enlace).
 * Cada estilo vive donde la persona elige (`ambito`): «nube» = compartido en R2 (`_lulo/estilos-edicion.json`,
 * copia en `<datos>/editing-styles.json`) o «local» = solo este PC (`<datos>/editing-styles-locales.json`).
 * Sin R2 configurado todo es local (en `editing-styles.json`, como antes).
 */

export const EDITING_STYLE_MODES = ['manual', 'auto', 'none'] as const;
export type EditingStyleMode = (typeof EDITING_STYLE_MODES)[number];

export const EditingStyleStudySchema = z.object({
  pacing: z.object({
    avgShotDurationSec: z.number().min(0.2).max(120),
    cutFrequency: z.string().trim().max(160),
    jumpCuts: z.string().trim().max(240),
    jLCuts: z.string().trim().max(240),
    summary: z.string().trim().max(400),
  }),
  camera: z.object({
    zooms: z.string().trim().max(240),
    pans: z.string().trim().max(240),
    stability: z.string().trim().max(160),
    predominantFraming: z.string().trim().max(240),
    summary: z.string().trim().max(400),
  }),
  transitions: z.object({
    types: z.array(z.string().trim().max(80)).max(12),
    avgDurationMs: z.number().min(0).max(5000),
    pattern: z.string().trim().max(280),
    summary: z.string().trim().max(400),
  }),
  animationsAndVisuals: z
    .object({
      motionGraphics: z.string().trim().max(320),
      backgroundChanges: z.string().trim().max(320),
      bRollAndOverlays: z.string().trim().max(320),
      summary: z.string().trim().max(400),
    })
    .optional(),
  typography: z.object({
    position: z.string().trim().max(120),
    size: z.string().trim().max(120),
    animationStyle: z.string().trim().max(240),
    colors: z
      .object({
        primary: z.string().trim().max(40),
        highlight: z.string().trim().max(40),
        stroke: z.string().trim().max(40),
        background: z.string().trim().max(60),
      })
      .optional(),
    bordersAndShadows: z.string().trim().max(240),
    fontFeel: z.string().trim().max(200),
    summary: z.string().trim().max(400),
  }),
  color: z.object({
    temperature: z.string().trim().max(120),
    contrast: z.string().trim().max(120),
    saturation: z.string().trim().max(120),
    mood: z.string().trim().max(180),
    approximateLut: z.string().trim().max(180),
    summary: z.string().trim().max(400),
  }),
  audio: z.object({
    sfxUsed: z.array(z.string().trim().max(80)).max(15),
    voiceMusicBalance: z.string().trim().max(240),
    dramaticSilences: z.string().trim().max(240),
    musicStyle: z.string().trim().max(200),
    summary: z.string().trim().max(400),
  }),
  structure: z.object({
    hookFirst3s: z.string().trim().max(360),
    developmentRhythm: z.string().trim().max(360),
    closingStyle: z.string().trim().max(320),
    summary: z.string().trim().max(400),
  }),
  keyRules: z.array(z.string().trim().min(2).max(260)).max(16),
});

export type EditingStyleStudy = z.infer<typeof EditingStyleStudySchema>;

export interface EditingStyleTechnicalMetrics {
  durationSec: number;
  width: number;
  height: number;
  cutCount: number;
  avgCutSec: number;
  avgLoudnessLufs?: number | null;
  silenceCount?: number;
  beatBpm?: number | null;
  framesAnalyzed: number;
}

export interface EditingStyleLearning {
  id: string;
  fecha: string;
  video: string;
  tecnica: string;
  queFunciono: string;
  queEvitar?: string;
  quien: string;
}

export interface EditingStyle {
  id: string;
  name: string;
  description: string;
  brandId?: string;
  source: {
    type: 'file' | 'url';
    reference: string;
  };
  study: EditingStyleStudy;
  metrics: EditingStyleTechnicalMetrics;
  /** Cuántas veces Claude aplicó/refinó este estilo. */
  usesCount?: number;
  /** Lecciones concretas que Claude aprende en cada edición/feedback para mejorar el estilo. */
  learnings?: EditingStyleLearning[];
  createdAt: string;
  updatedAt: string;
  createdBy?: string;
  /** Dónde vive (se calcula al leer, no se guarda). */
  ambito?: Ambito;
}

interface EditingStylesBook {
  version: number;
  updatedAt: string;
  styles: EditingStyle[];
}

export class EditingStyleError extends Error {
  constructor(
    message: string,
    readonly status = 400
  ) {
    super(message);
  }
}

export const EditingStylePatchSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  description: z.string().trim().max(400).optional(),
  brandId: z.string().trim().max(80).nullable().optional(),
  study: EditingStyleStudySchema.optional(),
  /** Moverlo a «local» (solo este PC) o a la «nube» (compartido). */
  ambito: z.enum(['local', 'nube']).optional(),
});

const docs = scopedDocs<EditingStylesBook>('_lulo/estilos-edicion.json', 'editing-styles.json', 'editing-styles-locales.json', () => ({
  version: 0,
  updatedAt: new Date().toISOString(),
  styles: [],
}));

const strip = (s: EditingStyle): EditingStyle => {
  const { ambito: _a, ...rest } = s;
  void _a;
  return rest;
};

export async function listEditingStyles(): Promise<{ styles: EditingStyle[]; compartido: boolean; aviso?: string; nubeDisponible: boolean }> {
  const out: EditingStyle[] = [];
  let compartido = false;
  let aviso: string | undefined;
  for (const { ambito, doc } of docs.all()) {
    const r = await doc.load();
    if (ambito === 'nube') {
      compartido = r.compartido;
      aviso = r.aviso;
    } else if (!cloudReady()) aviso = r.aviso;
    for (const st of r.data.styles ?? []) if (!out.some((x) => x.id === st.id)) out.push({ ...st, ambito });
  }
  out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return { styles: out, compartido, aviso, nubeDisponible: cloudReady() };
}

/** Ámbito donde está guardado un estilo (o null). */
async function scopeOf(id: string): Promise<Ambito | null> {
  return (await listEditingStyles()).styles.find((s) => s.id === id)?.ambito ?? null;
}

export async function getEditingStyle(id: string): Promise<EditingStyle | null> {
  const { styles } = await listEditingStyles();
  return styles.find((s) => s.id === id) ?? null;
}

export async function saveEditingStyle(input: {
  name: string;
  description: string;
  brandId?: string;
  source: EditingStyle['source'];
  study: EditingStyleStudy;
  metrics: EditingStyleTechnicalMetrics;
  /** Dónde guardarlo. Vacío = nube si está configurada (como antes), si no local. */
  ambito?: Ambito;
}): Promise<EditingStyle> {
  const ambito: Ambito = input.ambito ?? (cloudReady() ? 'nube' : 'local');
  assertScope(ambito);
  const cleanName = input.name.trim().slice(0, 80);
  if (!cleanName) throw new EditingStyleError('El nombre del estilo es obligatorio.');
  const who = (await getSettings().catch(() => ({ personName: '' }))).personName?.trim() || '';
  const now = new Date().toISOString();
  const created: EditingStyle = {
    id: `est_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
    name: cleanName,
    description: input.description.trim().slice(0, 400),
    ...(input.brandId?.trim() ? { brandId: input.brandId.trim() } : {}),
    source: input.source,
    study: input.study,
    metrics: input.metrics,
    createdAt: now,
    updatedAt: now,
    ...(who ? { createdBy: who } : {}),
  };
  await docs.of(ambito).update((d) => {
    d.styles = [created, ...(d.styles ?? [])];
    d.updatedAt = now;
  });
  return { ...created, ambito };
}

export async function updateEditingStyle(id: string, patch: z.infer<typeof EditingStylePatchSchema>): Promise<EditingStyle> {
  const valid = EditingStylePatchSchema.safeParse(patch);
  if (!valid.success) throw new EditingStyleError('Datos del estilo no válidos.');
  const p = valid.data;
  const now = new Date().toISOString();
  const from = await scopeOf(id);
  if (!from) throw new EditingStyleError('No existe ese estilo de edición.', 404);
  if (p.ambito && p.ambito !== from) await moveStyle(id, from, p.ambito);
  const where = p.ambito ?? from;
  const { result } = await docs.of(where).update((d) => {
    const idx = (d.styles ?? []).findIndex((x) => x.id === id);
    if (idx === -1) return null;
    const cur = d.styles[idx];
    const next: EditingStyle = {
      ...cur,
      ...(p.name !== undefined ? { name: p.name } : {}),
      ...(p.description !== undefined ? { description: p.description } : {}),
      ...(p.study !== undefined ? { study: p.study } : {}),
      updatedAt: now,
    };
    if (p.brandId === null || p.brandId === '') delete next.brandId;
    else if (p.brandId !== undefined) next.brandId = p.brandId;
    d.styles[idx] = next;
    d.updatedAt = now;
    return next;
  });
  if (!result) throw new EditingStyleError('No existe ese estilo de edición.', 404);
  return { ...result, ambito: where };
}

/** Pasa un estilo de un ámbito al otro (primero lo copia, luego lo quita del origen). */
async function moveStyle(id: string, from: Ambito, to: Ambito) {
  assertScope(to);
  const { data } = await docs.of(from).load();
  const st = (data.styles ?? []).find((x) => x.id === id);
  if (!st) throw new EditingStyleError('No existe ese estilo de edición.', 404);
  await docs.of(to).update((d) => {
    d.styles = [strip(st), ...(d.styles ?? []).filter((x) => x.id !== id)];
    d.updatedAt = new Date().toISOString();
  });
  await docs.of(from).update((d) => {
    d.styles = (d.styles ?? []).filter((x) => x.id !== id);
    d.updatedAt = new Date().toISOString();
  });
}

export async function deleteEditingStyle(id: string): Promise<void> {
  const now = new Date().toISOString();
  const where = await scopeOf(id);
  if (!where) throw new EditingStyleError('No existe ese estilo de edición.', 404);
  const { result } = await docs.of(where).update((d) => {
    const before = (d.styles ?? []).length;
    d.styles = (d.styles ?? []).filter((x) => x.id !== id);
    d.updatedAt = now;
    return d.styles.length < before;
  });
  if (!result) throw new EditingStyleError('No existe ese estilo de edición.', 404);
}

/**
 * Aprendizaje continuo: Claude registra qué técnica (animación, cambio de fondo, ritmo, transición, SFX)
 * funcionó al aplicar este estilo y opcionalmente añade una regla refinada para futuros videos.
 */
export async function recordStyleLearning(
  id: string,
  input: {
    video: string;
    tecnica: string;
    queFunciono: string;
    queEvitar?: string;
    nuevaRegla?: string;
    quien?: string;
  }
): Promise<EditingStyle> {
  const tecnica = input.tecnica.trim().slice(0, 160);
  const queFunciono = input.queFunciono.trim().slice(0, 400);
  if (!tecnica || !queFunciono) throw new EditingStyleError('Indica qué técnica aplicaste y qué funcionó.');
  const now = new Date().toISOString();
  const entry: EditingStyleLearning = {
    id: `lrn_${randomUUID().replace(/-/g, '').slice(0, 10)}`,
    fecha: now,
    video: input.video.trim().slice(0, 100) || 'Edición',
    tecnica,
    queFunciono,
    ...(input.queEvitar?.trim() ? { queEvitar: input.queEvitar.trim().slice(0, 300) } : {}),
    quien: input.quien?.trim().slice(0, 60) || 'Claude',
  };

  const where = await scopeOf(id);
  if (!where) throw new EditingStyleError('No existe ese estilo de edición.', 404);
  const { result } = await docs.of(where).update((d) => {
    const idx = (d.styles ?? []).findIndex((x) => x.id === id);
    if (idx === -1) return null;
    const cur = d.styles[idx];
    const learnings = [entry, ...(cur.learnings ?? [])].slice(0, 25);
    const rules = [...(cur.study.keyRules ?? [])];
    const cleanRule = input.nuevaRegla?.trim().slice(0, 260);
    if (cleanRule && !rules.some((r) => r.toLowerCase() === cleanRule.toLowerCase())) {
      rules.push(cleanRule);
    }
    const next: EditingStyle = {
      ...cur,
      usesCount: (cur.usesCount ?? 0) + 1,
      learnings,
      study: { ...cur.study, keyRules: rules.slice(0, 20) },
      updatedAt: now,
    };
    d.styles[idx] = next;
    d.updatedAt = now;
    return next;
  });

  if (!result) throw new EditingStyleError('No existe ese estilo de edición.', 404);
  return result;
}

// ── Contexto y Prompts para Claude ───────────────────────────────────────────

function formatStyleCompact(s: EditingStyle): string {
  const st = s.study;
  return [
    `• [${s.id}] ${s.name}${s.description ? ` — ${s.description}` : ''}`,
    `  Ritmo y cortes: plano promedio ~${st.pacing.avgShotDurationSec}s (${st.pacing.cutFrequency}); jump cuts: ${st.pacing.jumpCuts}; J/L-cuts: ${st.pacing.jLCuts}. ${st.pacing.summary}`,
    `  Cámara: zooms ${st.camera.zooms}; paneos ${st.camera.pans}; encuadres ${st.camera.predominantFraming}; estabilidad ${st.camera.stability}.`,
    `  Transiciones: ${st.transitions.types.join(', ') || 'corte seco'} (~${st.transitions.avgDurationMs}ms). ${st.transitions.pattern}`,
    ...(st.animationsAndVisuals
      ? [
          `  Animaciones y cambios de fondo: motion graphics: ${st.animationsAndVisuals.motionGraphics}; cambios de fondo/cutouts: ${st.animationsAndVisuals.backgroundChanges}; B-roll/overlays: ${st.animationsAndVisuals.bRollAndOverlays}. ${st.animationsAndVisuals.summary}`,
        ]
      : []),
    `  Comportamiento de subtítulos (respetar SIEMPRE fuente y colores del cliente/marca): posición ${st.typography.position}, tamaño ${st.typography.size}, animación ${st.typography.animationStyle}, jerarquía/peso ${st.typography.fontFeel}, bordes/sombras: ${st.typography.bordersAndShadows}.`,
    `  Tratamiento de imagen/mood (sin pisar la paleta de marca): temperatura ${st.color.temperature}, contraste ${st.color.contrast}, saturación ${st.color.saturation}, mood ${st.color.mood}.`,
    `  Audio/SFX: SFX [${st.audio.sfxUsed.join(', ') || 'sutiles'}]; balance voz/música: ${st.audio.voiceMusicBalance}; silencios: ${st.audio.dramaticSilences}; música: ${st.audio.musicStyle}.`,
    `  Estructura/Hook: primeros 3s: ${st.structure.hookFirst3s} | desarrollo: ${st.structure.developmentRhythm} | cierre: ${st.structure.closingStyle}.`,
    ...(st.keyRules.length ? [`  Reglas clave:\n${st.keyRules.map((r) => `    - ${r}`).join('\n')}`] : []),
    ...(s.learnings?.length
      ? [
          `  Mejoras aprendidas en ediciones anteriores (aplícalas para hacerlo aún mejor):\n${s.learnings
            .slice(0, 6)
            .map((l) => `    - [${l.tecnica}] Funcionó: ${l.queFunciono}${l.queEvitar ? ` | Evitar: ${l.queEvitar}` : ''}`)
            .join('\n')}`,
        ]
      : []),
  ].join('\n');
}

/**
 * Payload estructurado para Claude (`ver_edicion` y contexto de edición):
 * - `editing_style_mode`: "manual" | "auto" | "none"
 * - `selected_style_id` + `selected_style`: solo cuando el modo es "manual"
 * - `available_styles`: solo cuando el modo es "auto"
 */
export async function buildClaudeEditingStyleContext(p: EditProject): Promise<{
  editing_style_mode: EditingStyleMode;
  selected_style_id?: string;
  selected_style?: EditingStyle | null;
  available_styles?: EditingStyle[];
}> {
  const mode: EditingStyleMode = p.editing_style_mode ?? 'none';
  if (mode === 'manual' && p.selected_style_id) {
    const selected = await getEditingStyle(p.selected_style_id).catch(() => null);
    return {
      editing_style_mode: 'manual',
      selected_style_id: p.selected_style_id,
      selected_style: selected,
    };
  }
  if (mode === 'auto') {
    const { styles } = await listEditingStyles().catch(() => ({ styles: [] as EditingStyle[] }));
    return {
      editing_style_mode: 'auto',
      available_styles: styles,
    };
  }
  return { editing_style_mode: 'none' };
}

/**
 * Bloque de instrucciones de estilo para el system prompt de Claude.
 * En modo "none" (Libre / por defecto) devuelve cadena vacía para preservar 100% el comportamiento actual.
 */
export async function editingStylePrompt(p: EditProject): Promise<string> {
  const ctx = await buildClaudeEditingStyleContext(p);
  if (ctx.editing_style_mode === 'none') return '';

  if (ctx.editing_style_mode === 'manual') {
    if (!ctx.selected_style) {
      return `\n════ ESTILO DE EDICIÓN (MODO MANUAL) ════\nLa persona pidió el estilo id "${ctx.selected_style_id}", pero ya no está en la biblioteca. Avísalo brevemente y edita con tu criterio habitual.\n════ FIN ESTILO ════`;
    }
    return `
════ ESTILO DE EDICIÓN SELECCIONADO (MODO MANUAL — OBLIGATORIO) ════
editing_style_mode: "manual"
selected_style_id: "${ctx.selected_style.id}"

REGLA DE ORO — TÉCNICA SÍ, IDENTIDAD DEL CLIENTE INTACTA:
La persona eligió replicar el CÓMO se edita de este estilo: su ritmo y cortes, movimientos de cámara/zooms, transiciones, animaciones de subtítulos y gráficos, cambios de fondo/cutouts/B-roll, diseño sonoro (SFX/silencios) y estructura del hook.
PERO NUNCA copies los colores ni las fuentes/letras de la referencia: conserva SIEMPRE los COLORES, TIPOGRAFÍAS (fuentes), logo y estándar de la Marca / Perfil del cliente de esta edición. Traduce cada animación, resaltado o tarjeta de este estilo usando la paleta y tipografía del cliente.

${formatStyleCompact(ctx.selected_style)}

APRENDIZAJE CONTINUO: después de verificar tu borrador (o tras aplicar feedback del equipo), si descubriste una mejora concreta de ejecución para este estilo (una animación mejor, un cambio de fondo más limpio, un timing de corte/zoom o SFX que elevó el resultado), guárdala con lulo: mejorar_estilo_edicion (styleId: "${ctx.selected_style.id}") para que la próxima vez salga aún mejor (siempre sin fijar colores ni fuentes de la referencia).
════ FIN DEL ESTILO DE EDICIÓN ════`;
  }

  // Modo automático: Claude evalúa y escoge el mejor estilo disponible
  const list = ctx.available_styles ?? [];
  if (!list.length) {
    return `\n════ ESTILO DE EDICIÓN (MODO AUTOMÁTICO) ════\nediting_style_mode: "auto"\nNo hay estilos guardados en la biblioteca todavía. Edita con tu criterio creativo habitual e indícalo brevemente.\n════ FIN ESTILO ════`;
  }

  return `
════ ESTILO DE EDICIÓN (MODO AUTOMÁTICO — TÚ ELIGES EL MEJOR) ════
editing_style_mode: "auto"
available_styles (${list.length} estilos disponibles en biblioteca):

Evalúa el video actual, el guion/tema, el tono del hablante y la intención del contenido. Compara todos los estilos de abajo y SELECCIONA AUTOMÁTICAMENTE el que mejor encaje con este video.
REGLA DE ORO — TÉCNICA SÍ, IDENTIDAD DEL CLIENTE INTACTA: replica el CÓMO se edita del estilo que escojas (animaciones, cortes, cambios de fondo/cutouts/B-roll, zooms, transiciones, SFX y estructura), pero mantén SIEMPRE los COLORES, FUENTES/LETRAS y estándar de la Marca / Perfil del cliente de esta edición.
Al responder a la persona, INDICA BREVEMENTE qué estilo elegiste (nombre) y por qué encaja mejor con este video. Y si al ejecutarlo o recibir feedback descubres una mejora técnica concreta, guárdala con lulo: mejorar_estilo_edicion sobre ese estilo para mejorar en los siguientes videos.

${list.map(formatStyleCompact).join('\n\n')}
════ FIN DE ESTILOS DISPONIBLES ════`;
}

/** Recordatorio corto por mensaje para sesiones reanudadas (--resume). */
export async function editingStyleMessagePrefix(p: EditProject): Promise<string> {
  const ctx = await buildClaudeEditingStyleContext(p);
  if (ctx.editing_style_mode === 'manual' && ctx.selected_style) {
    return `[Estilo de edición (manual): replica la técnica, animaciones, cambios de fondo y ritmo de «${ctx.selected_style.name}» (id: ${ctx.selected_style.id}, en ver_edicion), manteniendo SIEMPRE los colores y fuentes/letras de la marca y perfil del cliente.]\n\n`;
  }
  if (ctx.editing_style_mode === 'auto' && ctx.available_styles?.length) {
    return `[Estilo de edición (automático): revisa available_styles en ver_edicion, elige el mejor estilo de técnica/animación para este video manteniendo SIEMPRE los colores y fuentes/letras del cliente, y explica brevemente cuál elegiste y por qué.]\n\n`;
  }
  return '';
}
