import fs from 'fs/promises';
import path from 'path';
import { randomUUID } from 'crypto';
import { z } from 'zod';
import { getDataDir, writeJsonAtomic } from '@/lib/data/data-dir';
import { errorMessage } from '@/lib/errors';
import { sttCost } from '@/config/cost-rates';
import { resolveMode } from '@/lib/ai/orchestrator';
import { cancelResume, getResume } from '@/lib/ai/claude-code/quota-store';
import { setMaterialFolder, setTaggedMaterialFolders, validateMaterialFolder, validateTaggedMaterialFolders } from '@/lib/material/material';
import { keepAwake, releaseAwake } from '@/lib/system/keep-awake';
import { createEdit, NewEditMetaSchema, VIDEO_EXTENSIONS } from '@/lib/editor/actions';
import { EditError, getEdit, logActivity, updateEdit } from '@/lib/editor/edit-store';
import { getProfile } from './profile-store';
import { probeVideo } from './media';
import { MAX_PARTS } from './parts';
import { approvalDecisionMessage, autoApprovePending } from './paid';
import { registerBatchApprovalHook } from './batch-hooks';
import { getEnvSettings } from './python-env';
import { isTurnActive, sendToClaude, startClaudeFirstPass } from '@/lib/editor/claude-agent';
import { defaultAppUrl } from '@/lib/ai/claude-code/agent-runner';

/**
 * Lotes nocturnos del editor: una instrucción general + una carpeta de videos → una edición por
 * video, trabajadas por Claude VARIAS A LA VEZ (espacios) y POR TURNOS (round robin).
 *
 *  - Ronda 1: todas las ediciones reciben su primer pase (cortes, plan, render, revisión).
 *  - Rondas 2…pasadasMax: solo las que no llegan a la nota objetivo, con las mejoras que más suben.
 *  - El siguiente turno es siempre el de la edición con menos pasadas y que más tiempo lleva
 *    esperando; cuando una termina su turno, vuelve al final de la cola.
 *  - Lo pesado (renders, HyperFrames, pista de persona, Whisper…) hace cola en heavy-queue.ts.
 *  - Sin cupo de Claude, el lote entero se pausa hasta que se libere (no lanza turnos que fallarían).
 *  - Mientras corre, el PC no se duerme (keep-awake.ts). Solo con la app abierta.
 *  - Los videos se van preparando (copiar + transcribir) un poco por delante de Claude, así no se
 *    paga la transcripción de videos a los que no se llegó antes de la hora límite.
 *
 * Archivos: `<datos>/lotes/<id>.json`. El planificador arranca en instrumentation.ts y retoma los
 * lotes al reiniciar.
 */

export type BatchState = 'activo' | 'pausado' | 'sin_cupo' | 'terminado' | 'cancelado';
export type BatchItemState = 'pendiente' | 'preparando' | 'esperando' | 'trabajando' | 'aprobacion' | 'listo' | 'sin_terminar' | 'error';

export interface BatchItem {
  id: string;
  /** Ruta completa del video original (no se toca: la edición trabaja sobre una copia). */
  ruta: string;
  nombre: string;
  duracion: number;
  /** Instrucción propia del video (archivo `<nombre>.txt` junto al video, o instrucciones.txt del proyecto). */
  instruccionPropia?: string;
  /** Modo por carpetas: la carpeta del proyecto (su material). */
  carpetaProyecto?: string;
  /** Unir varios videos de la carpeta en uno (rutas completas, en este orden; lib/editor/parts.ts). */
  partes?: string[];
  /** Estilo propio de este proyecto (si no, el del lote). */
  perfilId?: string;
  /** Marca propia: id, null = sin marca; sin indicar = la del lote. */
  marcaId?: string | null;
  editId?: string;
  estado: BatchItemState;
  /** Turnos de Claude terminados bien (1 = primer pase). */
  pasadas: number;
  nota?: number;
  /** El último turno se cortó por cupo: el siguiente turno es «continúa», no una pasada nueva. */
  continuar?: boolean;
  fallos: number;
  error?: string;
  ultimoTurno?: string;
  turnoDesde?: string;
  /** Con estado 'aprobacion': el gasto que Claude pidió y que la persona decide en la lista de lotes. */
  aprobacion?: { id: string; concepto: string; montoUSD: number; pedida: string };
  /** Decisión ya tomada que se le dirá a Claude en su próximo turno. */
  decision?: { texto: string; mostrar: string };
}

export interface Batch {
  id: string;
  titulo: string;
  creado: string;
  actualizado: string;
  instruccion: string;
  carpeta: string;
  perfilId: string;
  marcaId?: string;
  espacios: number;
  pasadasMax: number;
  notaObjetivo: number;
  /** ISO: a partir de aquí no empieza turnos nuevos. */
  horaLimite?: string;
  /** Costo estimado de la transcripción (informativo). */
  presupuestoUSD: number;
  transcriptor: 'elevenlabs' | 'whisper';
  /** videos = cada video suelto es un proyecto; carpetas = cada subcarpeta; proyecto = la carpeta entera (lotes antiguos: videos). */
  modo?: BatchMode;
  /** Carpetas de origen del lote (varias). */
  fuentes?: Array<{ carpeta: string; modo: BatchMode }>;
  /** Carpetas con etiqueta (uso condicional por tema) para todos los proyectos. */
  carpetasEtiquetadas?: Array<{ carpeta: string; etiqueta: string }>;
  /** Claude puede pedir gastos de IA; cada uno se aprueba solo si cabe en el presupuesto automático (Costos) o espera a la persona en la lista de lotes. */
  gastosIA?: boolean;
  /** false = los videos del lote se editan sin transcripción. */
  transcribir?: boolean;
  estado: BatchState;
  /** Con estado 'sin_cupo': cuándo se sigue. */
  pausaHasta?: string;
  items: BatchItem[];
  terminado?: string;
  registro: Array<{ t: string; msg: string }>;
}

export const BATCH_LIMITS = { maxVideos: 60, maxEspacios: 4, maxPasadas: 4 };
/** Fallos seguidos (que no son de cupo) antes de dar un video por perdido. */
const MAX_FALLOS = 2;
/** Videos preparados (transcritos) por delante de los espacios. */
const PREPARE_AHEAD = 2;
const TICK_MS = 10_000;

const dir = () => path.join(/*turbopackIgnore: true*/ getDataDir(), 'lotes');
const file = (id: string) => path.join(/*turbopackIgnore: true*/ dir(), `${id}.json`);

// ── Almacén con candado (el planificador y la pantalla escriben a la vez) ────────────────────

const g = globalThis as unknown as { __luloBatch?: { lock: Promise<unknown>; timer?: ReturnType<typeof setInterval>; busy?: boolean } };
const state = (g.__luloBatch ??= { lock: Promise.resolve() });

function withLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = state.lock.then(fn, fn);
  state.lock = run.catch(() => undefined);
  return run;
}

async function readBatch(id: string): Promise<Batch> {
  if (!/^[a-z0-9-]{6,40}$/.test(id)) throw new EditError('Lote no válido.', 400);
  try {
    return JSON.parse(await fs.readFile(file(id), 'utf8')) as Batch;
  } catch {
    throw new EditError('Lote no encontrado.', 404);
  }
}

async function saveBatch(b: Batch) {
  b.actualizado = new Date().toISOString();
  await fs.mkdir(dir(), { recursive: true });
  await writeJsonAtomic(file(b.id), b);
}

export async function updateBatch<T>(id: string, fn: (b: Batch) => T | Promise<T>): Promise<{ batch: Batch; result: T }> {
  return withLock(async () => {
    const b = await readBatch(id);
    const result = await fn(b);
    await saveBatch(b);
    return { batch: b, result };
  });
}

function log(b: Batch, msg: string) {
  b.registro.push({ t: new Date().toISOString(), msg });
  if (b.registro.length > 200) b.registro.splice(0, b.registro.length - 200);
}

export async function getBatch(id: string): Promise<Batch> {
  return readBatch(id);
}

export async function listBatches(): Promise<Batch[]> {
  const names = await fs.readdir(dir()).catch(() => [] as string[]);
  const list: Batch[] = [];
  for (const n of names) {
    if (!n.endsWith('.json')) continue;
    try {
      list.push(JSON.parse(await fs.readFile(path.join(/*turbopackIgnore: true*/ dir(), n), 'utf8')) as Batch);
    } catch {
      // archivo a medias o dañado: se ignora
    }
  }
  return list.sort((a, b) => b.creado.localeCompare(a.creado));
}

// ── Crear ─────────────────────────────────────────────────────────────────────

export const BatchInputSchema = z.object({
  titulo: z.string().trim().max(80).default(''),
  instruccion: z.string().trim().min(5, 'Escribe la instrucción para Claude.').max(30000),
  carpeta: z.string().min(2).max(1000).optional(),
  perfilId: z.string().min(6, 'Elige un estilo.'),
  marcaId: z.string().max(20).optional(),
  espacios: z.number().int().min(1).max(BATCH_LIMITS.maxEspacios).default(2),
  pasadasMax: z.number().int().min(1).max(BATCH_LIMITS.maxPasadas).default(2),
  notaObjetivo: z.number().int().min(0).max(100).default(75),
  /** "HH:MM" en la hora de este PC (la próxima vez que llegue esa hora). */
  horaLimite: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Hora límite no válida (HH:MM).')
    .optional(),
  /** Videos elegidos (nombres de archivo o de subcarpeta); vacío = todos. */
  archivos: z.array(z.string().max(260)).max(BATCH_LIMITS.maxVideos).optional(),
  /** videos = cada video suelto es un proyecto; carpetas = cada subcarpeta; proyecto = la carpeta entera. Sin indicar: se detecta. */
  modo: z.enum(['videos', 'carpetas', 'proyecto']).optional(),
  /** Varias carpetas en el mismo lote (si se envía, manda sobre carpeta/modo/archivos). */
  fuentes: z
    .array(
      z.object({
        carpeta: z.string().min(2).max(1000),
        modo: z.enum(['videos', 'carpetas', 'proyecto']).optional(),
        archivos: z.array(z.string().max(260)).max(BATCH_LIMITS.maxVideos).optional(),
        /** Carpetas/proyecto: unir TODOS los videos de cada proyecto (por nombre) en vez de usar solo el más largo. */
        unir: z.boolean().optional(),
      })
    )
    .min(1)
    .max(10)
    .optional(),
  /** Ajustes por proyecto (fuente = índice en fuentes; nombre = el de la vista previa). */
  porProyecto: z
    .array(
      z.object({
        fuente: z.number().int().min(0).max(9).default(0),
        nombre: z.string().max(260),
        instruccion: z.string().max(8000).optional(),
        perfilId: z.string().min(6).max(80).optional(),
        marcaId: z.string().max(20).nullable().optional(),
        /** Unir los videos de este proyecto (manda sobre el de la carpeta). */
        unir: z.boolean().optional(),
        /** Qué videos unir y en qué orden (rutas relativas a la carpeta del proyecto, como en `todos`). */
        partes: z.array(z.string().max(500)).max(MAX_PARTS).optional(),
      })
    )
    .max(BATCH_LIMITS.maxVideos)
    .optional(),
  /** Permitir que Claude pida gastos de IA (clips, imágenes, voces…): cada uno se aprueba en la lista de lotes. */
  gastosIA: z.boolean().default(false),
  /** Transcribir la voz de los videos (por defecto sí; los que no tienen audio se saltan solos). */
  transcribir: z.boolean().default(true),
  /** Carpetas con etiqueta (uso condicional por tema) que reciben TODOS los proyectos del lote. */
  carpetasEtiquetadas: z.array(z.object({ carpeta: z.string().min(2).max(1000), etiqueta: z.string().trim().min(1).max(80) })).max(12).optional(),
});
export type BatchInput = z.infer<typeof BatchInputSchema>;

export type BatchMode = 'videos' | 'carpetas' | 'proyecto';

export interface BatchPreview {
  carpeta: string;
  modo: BatchMode;
  /** Lo que hay en la carpeta, para ofrecer los otros modos. */
  detectado: { videosSueltos: number; subcarpetasConVideo: number };
  /**
   * Un proyecto por fila. En modo carpetas/proyecto, nombre = carpeta y video = el principal (el más
   * largo). `instruccionTexto` = lo que dicen sus .txt (la pantalla lo deja editar).
   */
  videos: Array<{
    nombre: string;
    ruta: string;
    carpetaProyecto?: string;
    video?: string;
    otros?: number;
    duracion: number;
    instruccionPropia: boolean;
    instruccionTexto?: string;
    problema?: string;
    /** Carpetas/proyecto: TODOS sus videos en orden de nombre (para unirlos). `sinAudio` no impide unirlo. */
    todos?: Array<{ archivo: string; duracion: number; sinAudio?: boolean; problema?: string }>;
  }>;
  segundos: number;
  transcriptor: 'elevenlabs' | 'whisper';
  costoUSD: number;
}

const round = (n: number) => Math.round(n * 10000) / 10000;

const isVideo = (n: string) => VIDEO_EXTENSIONS.includes(path.extname(n).toLowerCase()) && !n.startsWith('.');
/** Instrucciones del proyecto dentro de su carpeta. */
const INSTR_FILE = /^(instrucciones?|indicaciones|pedido|brief)\.(txt|md)$/i;

async function probeProblem(file: string): Promise<{ duracion: number; problema?: string; sinAudio?: boolean }> {
  try {
    const info = await probeVideo(file);
    // Sin audio NO es un problema: se edita con lo visual (sin transcripción)
    const problema = !info.tieneVideo
      ? 'no tiene imagen'
      : info.duracion < 1
        ? 'demasiado corto'
        : info.duracion > 30 * 60
          ? 'dura más de 30 min'
          : undefined;
    return { duracion: Math.round(info.duracion * 10) / 10, ...(problema ? { problema } : {}), ...(info.tieneAudio ? {} : { sinAudio: true }) };
  } catch {
    return { duracion: 0, problema: 'no se pudo leer' };
  }
}

/** Videos de una subcarpeta-proyecto: los de su raíz o, si no hay, los de un nivel más abajo. */
async function projectVideos(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const top = entries.filter((e) => e.isFile() && isVideo(e.name)).map((e) => path.join(/*turbopackIgnore: true*/ dir, e.name));
  if (top.length) return top;
  const out: string[] = [];
  for (const e of entries.filter((x) => x.isDirectory() && !x.name.startsWith('.') && !x.name.startsWith('_'))) {
    const sub = await fs.readdir(path.join(/*turbopackIgnore: true*/ dir, e.name), { withFileTypes: true }).catch(() => []);
    for (const f of sub) if (f.isFile() && isVideo(f.name)) out.push(path.join(/*turbopackIgnore: true*/ dir, e.name, f.name));
  }
  return out;
}

/** Lo que dicen los .txt de un video o proyecto (`<video>.txt` e instrucciones/pedido/brief). */
async function instructionText(dir: string, videoFile: string, projectFiles: boolean): Promise<string | undefined> {
  const files = await fs.readdir(dir).catch(() => [] as string[]);
  const candidates = [`${path.parse(videoFile).name}.txt`, ...(projectFiles ? files.filter((f) => INSTR_FILE.test(f)) : [])].filter((f) => files.includes(f));
  const texts: string[] = [];
  for (const c of candidates) {
    const t = (await fs.readFile(path.join(/*turbopackIgnore: true*/ dir, c), 'utf8').catch(() => '')).trim();
    if (t) texts.push(t);
  }
  return texts.join('\n\n').slice(0, 8000) || undefined;
}

/** Una carpeta-proyecto: video principal (el más largo que sirva) y cuántos más hay de material. */
async function projectRow(dir: string, nombre: string, videosOf: string[]): Promise<BatchPreview['videos'][number]> {
  const probed = await Promise.all(videosOf.map(async (f) => ({ f, ...(await probeProblem(f)) })));
  const usable = probed.filter((x) => !x.problema).sort((a, b) => b.duracion - a.duracion);
  const main = usable[0] ?? [...probed].sort((a, b) => b.duracion - a.duracion)[0];
  const texto = await instructionText(dir, main.f, true);
  const todos = probed
    .map((x) => ({
      archivo: path.relative(dir, x.f),
      duracion: x.duracion,
      ...(x.sinAudio ? { sinAudio: true } : {}),
      ...(x.problema ? { problema: x.problema } : {}),
    }))
    .sort((a, b) => a.archivo.localeCompare(b.archivo, 'es', { numeric: true }));
  return {
    nombre,
    todos,
    ruta: main.f,
    carpetaProyecto: dir,
    video: path.relative(dir, main.f),
    otros: videosOf.length - 1,
    duracion: main.duracion,
    instruccionPropia: !!texto,
    ...(texto ? { instruccionTexto: texto } : {}),
    ...(usable.length ? {} : { problema: main.problema ?? 'ningún video sirve' }),
  };
}

/**
 * Mira una carpeta. Modos: «videos» (cada video suelto del primer nivel es un proyecto),
 * «carpetas» (cada subcarpeta con video es un proyecto: su video principal = el más largo, el resto de
 * la subcarpeta es su material, instrucciones.txt/pedido.txt/brief.txt = su instrucción propia) o
 * «proyecto» (la carpeta entera es UN proyecto, igual que una subcarpeta). Sin modo se detecta: con
 * subcarpetas con video y sin videos sueltos, «carpetas»; si no, «videos».
 */
export async function previewBatch(carpeta: string, archivos?: string[], modo?: BatchMode): Promise<BatchPreview> {
  const real = await validateMaterialFolder(carpeta);
  const entries = await fs.readdir(real, { withFileTypes: true });
  const sueltos = entries.filter((e) => e.isFile() && isVideo(e.name)).map((e) => e.name);
  const subdirs = entries.filter((e) => e.isDirectory() && !e.name.startsWith('.') && !e.name.startsWith('_')).map((e) => e.name);
  const conVideo: Array<{ nombre: string; videos: string[] }> = [];
  for (const d of subdirs) {
    const vids = await projectVideos(path.join(/*turbopackIgnore: true*/ real, d));
    if (vids.length) conVideo.push({ nombre: d, videos: vids });
  }
  const mode: BatchMode = modo ?? (conVideo.length && !sueltos.length ? 'carpetas' : 'videos');
  const detectado = { videosSueltos: sueltos.length, subcarpetasConVideo: conVideo.length };
  const byName = (a: string, b: string) => a.localeCompare(b, 'es', { numeric: true });
  const videos: BatchPreview['videos'] = [];

  if (mode === 'videos') {
    const names = sueltos.filter((n) => !archivos?.length || archivos.includes(n)).sort(byName);
    if (!names.length) throw new EditError(conVideo.length ? `No hay videos sueltos, pero sí ${conVideo.length} subcarpeta(s) con video: usa «una subcarpeta = un proyecto».` : 'No hay videos en esa carpeta (mp4, mov, m4v, webm, mkv, avi).', 400);
    if (names.length > BATCH_LIMITS.maxVideos) throw new EditError(`Hay ${names.length} videos: el máximo por lote es ${BATCH_LIMITS.maxVideos}.`, 400);
    for (const nombre of names) {
      const ruta = path.join(/*turbopackIgnore: true*/ real, nombre);
      const texto = await instructionText(real, ruta, false);
      videos.push({ nombre, ruta, ...(await probeProblem(ruta)), instruccionPropia: !!texto, ...(texto ? { instruccionTexto: texto } : {}) });
    }
  } else if (mode === 'proyecto') {
    const vids = await projectVideos(real);
    if (!vids.length) throw new EditError('Esa carpeta no tiene ningún video (ni en su raíz ni un nivel más abajo).', 400);
    videos.push(await projectRow(real, path.basename(real), vids));
  } else {
    const projects = conVideo.filter((c) => !archivos?.length || archivos.includes(c.nombre)).sort((a, b) => byName(a.nombre, b.nombre));
    if (!projects.length) throw new EditError('No hay subcarpetas con video en esa carpeta (cada subcarpeta debe tener al menos un video).', 400);
    if (projects.length > BATCH_LIMITS.maxVideos) throw new EditError(`Hay ${projects.length} proyectos: el máximo por lote es ${BATCH_LIMITS.maxVideos}.`, 400);
    for (const pr of projects) videos.push(await projectRow(path.join(/*turbopackIgnore: true*/ real, pr.nombre), pr.nombre, pr.videos));
  }
  const segundos = videos.filter((v) => !v.problema).reduce((s, v) => s + v.duracion, 0);
  const transcriptor = (await getEnvSettings()).transcriptor === 'whisper' ? 'whisper' : 'elevenlabs';
  return { carpeta: real, modo: mode, detectado, videos, segundos, transcriptor, costoUSD: transcriptor === 'whisper' ? 0 : round(sttCost(segundos)) };
}

/**
 * Qué videos de una carpeta-proyecto se unen: los elegidos (en su orden) o todos los que sirven, por
 * nombre. Con uno solo no hay nada que unir (se usa como video principal).
 */
export function joinPlan(
  dir: string,
  todos: NonNullable<BatchPreview['videos'][number]['todos']>,
  elegidos?: string[]
): { partes?: string[]; duracion: number; problema?: string } {
  const byFile = new Map(todos.map((t) => [t.archivo, t]));
  const list = (elegidos?.length ? elegidos.map((a) => byFile.get(a)).filter((t): t is NonNullable<typeof t> => !!t) : todos).filter((t) => !t.problema);
  if (list.length < 2) return { duracion: list[0]?.duracion ?? 0 };
  if (list.length > MAX_PARTS) return { duracion: 0, problema: `tiene ${list.length} videos para unir (máx. ${MAX_PARTS}): elige cuáles en «Prompt, estilo y marca»` };
  const duracion = list.reduce((s2, t) => s2 + t.duracion, 0);
  if (duracion > 30 * 60) return { duracion, problema: `sus videos suman ${Math.round(duracion / 60)} min (máx. 30)` };
  return { partes: list.map((t) => path.join(/*turbopackIgnore: true*/ dir, t.archivo)), duracion: Math.round(duracion * 10) / 10 };
}

function nextLocalTime(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number);
  const d = new Date();
  d.setHours(h, m, 0, 0);
  if (d.getTime() <= Date.now() + 60_000) d.setDate(d.getDate() + 1);
  return d.toISOString();
}

/** Crea el lote (empezar el lote ya implica aceptar la transcripción; respeta el límite diario). */
export async function createBatch(input: BatchInput): Promise<Batch> {
  const mode = await resolveMode();
  if (mode !== 'claude-subscription' && mode !== 'claude-apikey') {
    throw new EditError('Los lotes los edita Claude: elige «Claude · mi suscripción» en el selector IA de la barra superior.', 400);
  }
  await getProfile(input.perfilId);
  const sources = input.fuentes ?? (input.carpeta ? [{ carpeta: input.carpeta, modo: input.modo, archivos: input.archivos }] : []);
  if (!sources.length) throw new EditError('Elige al menos una carpeta.', 400);
  const previews: BatchPreview[] = [];
  for (const src of sources) previews.push(await previewBatch(src.carpeta, src.archivos, src.modo));
  const tagged = input.carpetasEtiquetadas?.length ? await validateTaggedMaterialFolders(input.carpetasEtiquetadas) : [];
  // Ajustes por proyecto (instrucción, estilo, marca); los estilos se comprueban antes de crear nada
  const overrides = new Map((input.porProyecto ?? []).map((o) => [`${o.fuente}:${o.nombre}`, o]));
  for (const o of overrides.values()) if (o.perfilId) await getProfile(o.perfilId);
  const now = new Date().toISOString();
  const items: BatchItem[] = [];
  previews.forEach((pv, fi) => {
    for (const v of pv.videos) {
      const o = overrides.get(`${fi}:${v.nombre}`);
      const propia = (o?.instruccion !== undefined ? o.instruccion.trim() : v.instruccionTexto) || undefined;
      const join = (o?.unir ?? sources[fi]?.unir) && v.carpetaProyecto && v.todos ? joinPlan(v.carpetaProyecto, v.todos, o?.partes) : null;
      if (join?.problema) v.problema = join.problema;
      items.push({
        id: randomUUID().slice(0, 8),
        ruta: v.ruta,
        nombre: v.nombre,
        ...(v.carpetaProyecto ? { carpetaProyecto: v.carpetaProyecto } : {}),
        ...(join?.partes ? { partes: join.partes } : {}),
        duracion: join?.partes ? join.duracion : v.duracion,
        ...(propia ? { instruccionPropia: propia.slice(0, 8000) } : {}),
        ...(o?.perfilId ? { perfilId: o.perfilId } : {}),
        ...(o && o.marcaId !== undefined ? { marcaId: o.marcaId || null } : {}),
        estado: v.problema ? 'error' : 'pendiente',
        pasadas: 0,
        fallos: 0,
        ...(v.problema ? { error: `Se omite: ${v.problema}.` } : {}),
      });
    }
  });
  const ok = items.filter((it) => it.estado !== 'error');
  if (!ok.length) throw new EditError('Ninguno de los videos sirve (revisa los problemas de la lista).', 400);
  if (items.length > BATCH_LIMITS.maxVideos) throw new EditError(`Son ${items.length} proyectos: el máximo por lote es ${BATCH_LIMITS.maxVideos}.`, 400);
  const pv = previews[0];
  // Con videos unidos la transcripción es de todos ellos (no solo del principal)
  const costo = pv.transcriptor === 'whisper' || input.transcribir === false ? 0 : round(sttCost(ok.reduce((s2, it) => s2 + it.duracion, 0)));
  const b: Batch = {
    id: `lote-${Date.now().toString(36)}-${randomUUID().slice(0, 4)}`,
    titulo: input.titulo || `Lote ${previews.map((x) => path.basename(x.carpeta)).join(' + ').slice(0, 70)}`,
    creado: now,
    actualizado: now,
    instruccion: input.instruccion,
    carpeta: pv.carpeta,
    perfilId: input.perfilId,
    ...(input.marcaId ? { marcaId: input.marcaId } : {}),
    espacios: input.espacios,
    pasadasMax: input.pasadasMax,
    notaObjetivo: input.notaObjetivo,
    ...(input.horaLimite ? { horaLimite: nextLocalTime(input.horaLimite) } : {}),
    modo: pv.modo,
    fuentes: previews.map((x) => ({ carpeta: x.carpeta, modo: x.modo })),
    ...(tagged.length ? { carpetasEtiquetadas: tagged } : {}),
    ...(input.gastosIA ? { gastosIA: true } : {}),
    ...(input.transcribir === false ? { transcribir: false } : {}),
    presupuestoUSD: costo,
    transcriptor: pv.transcriptor,
    estado: 'activo',
    items,
    registro: [],
  };
  log(
    b,
    `Lote creado: ${ok.length} proyecto(s) de ${previews.length} carpeta(s), ${items.filter((it) => it.perfilId || it.marcaId !== undefined || it.instruccionPropia).length} con ajustes propios, ${b.espacios} a la vez, hasta ${b.pasadasMax} pasadas (nota objetivo ${b.notaObjetivo})${tagged.length ? `, con ${tagged.length} carpeta(s) con etiqueta: ${tagged.map((t) => `«${t.etiqueta}»`).join(', ')}` : ''}.`
  );
  await withLock(() => saveBatch(b));
  kickBatchRunner();
  return b;
}

// ── Acciones de la persona ──────────────────────────────────────────────────

export async function batchAction(id: string, accion: 'pausar' | 'seguir' | 'cancelar' | 'reintentar'): Promise<Batch> {
  const { batch } = await updateBatch(id, (b) => {
    if (accion === 'pausar') {
      if (b.estado !== 'activo' && b.estado !== 'sin_cupo') throw new EditError('El lote no está en marcha.', 409);
      b.estado = 'pausado';
      log(b, 'Pausado: los turnos en curso terminan y no empiezan otros.');
    } else if (accion === 'seguir') {
      if (b.estado !== 'pausado' && b.estado !== 'terminado') throw new EditError('El lote no está pausado.', 409);
      b.estado = 'activo';
      b.terminado = undefined;
      // Seguir un lote terminado por la hora límite: lo que quedó sin terminar vuelve a la cola
      for (const it of b.items) if (it.estado === 'sin_terminar') it.estado = it.editId ? 'esperando' : 'pendiente';
      if (b.horaLimite && Date.parse(b.horaLimite) <= Date.now()) b.horaLimite = undefined;
      log(b, 'Sigue.');
    } else if (accion === 'cancelar') {
      if (b.estado === 'cancelado') return;
      b.estado = 'cancelado';
      b.terminado = new Date().toISOString();
      for (const it of b.items) if (['pendiente', 'esperando', 'aprobacion'].includes(it.estado)) it.estado = 'sin_terminar';
      log(b, 'Cancelado: los turnos en curso terminan solos; no empiezan otros.');
    } else {
      let n = 0;
      for (const it of b.items) {
        if (it.estado === 'error' && !it.error?.startsWith('Se omite')) {
          it.estado = it.editId ? 'esperando' : 'pendiente';
          it.fallos = 0;
          it.error = undefined;
          n++;
        }
      }
      if (!n) throw new EditError('No hay videos con error para reintentar.', 409);
      if (b.estado === 'terminado') {
        b.estado = 'activo';
        b.terminado = undefined;
      }
      log(b, `Reintentar ${n} video(s) con error.`);
    }
  });
  kickBatchRunner();
  return batch;
}

// ── Mensajes para Claude ────────────────────────────────────────────────────

const UNATTENDED_FREE = `MODO LOTE (sin nadie mirando, probablemente de noche):
- No hagas preguntas ni esperes respuesta: decide tú con criterio y anota en tu respuesta final lo que habrías preguntado.
- No pidas aprobaciones de gasto (pedir_aprobacion): este lote no admite gastos. Usa solo lo que es gratis.
- Termina el pedido completo en este turno: render, revisión y correcciones.
- Sé eficiente: el cupo de Claude se comparte con otros videos del lote.`;

const UNATTENDED_PAID = `MODO LOTE (la persona revisa la lista de lotes de vez en cuando):
- No hagas preguntas ni esperes respuesta: decide tú con criterio y anota en tu respuesta final lo que habrías preguntado.
- Este lote SÍ admite gastos de IA (clips, imágenes, avatar, voces, edición con IA…), siempre con aprobación: si el pedido o el video lo necesitan, calcula el costo TOTAL de todo lo que vas a generar con las herramientas *_costo, pídelo UNA vez con pedir_aprobacion (concepto claro y monto total). Si vuelve aprobada (aprobación automática por presupuesto diario), sigue en este mismo turno con ese aprobacionId. Si vuelve pendiente, TERMINA tu turno explicando en pocas líneas qué vas a generar y para qué: la persona lo aprueba o rechaza en la lista de lotes y entonces recibirás el aprobacionId (o la negativa) y seguirás con la edición completa.
- Si no hace falta gastar, no pidas nada: haz la edición con lo gratis.
- Cuando tengas lo aprobado, termina el pedido completo en ese turno: genera, integra, renderiza, revisa y corrige.
- Sé eficiente: el cupo de Claude se comparte con otros videos del lote.`;

const unattended = (b: Batch) => (b.gastosIA ? UNATTENDED_PAID : UNATTENDED_FREE);

function firstPassPedido(b: Batch, it: BatchItem, estilo: string): string {
  return [
    unattended(b),
    `ESTILO ELEGIDO para este proyecto: «${estilo}». En este lote la persona lo eligió a propósito: úsalo como BASE OBLIGATORIA del video — fuentes, colores y diseño de subtítulos del perfil (no inventes otra paleta ni otra tipografía), además de su formato, red y firma. Tu creatividad va en el ritmo, la cámara, los gráficos, el sonido y la estructura. Solo cámbialo si la instrucción lo pide.${it.marcaId !== null && (it.marcaId ?? b.marcaId) ? ' Si el estándar de la marca dice otra cosa, manda la marca.' : ''}`,
    `Instrucción general del lote «${b.titulo}»:\n${b.instruccion}`,
    it.instruccionPropia ? `Instrucción propia de este video (${it.nombre}), manda sobre la general si chocan:\n${it.instruccionPropia}` : '',
    it.partes?.length && it.carpetaProyecto
      ? `Este proyecto es la carpeta ${it.carpetaProyecto}: la app UNIÓ ${it.partes.length} de sus videos en este orden (${it.partes.map((r) => `«${path.relative(it.carpetaProyecto!, r)}»`).join(', ')}) y son el video a editar (mira la lista de partes con ver_edicion). Lo demás de la carpeta (otros videos, fotos, logos, guiones, documentos) es tu material. Revísalo con Glob/Read antes de decidir.`
      : it.carpetaProyecto
      ? `Este proyecto es la carpeta ${it.carpetaProyecto}: el video principal es «${path.basename(it.ruta)}» y TODO lo demás de esa carpeta (otros videos, fotos, logos, guiones, documentos) es tu material para este video. Revísalo con Glob/Read antes de decidir.`
      : `La carpeta del lote (${b.carpeta}) es tu carpeta de material: puede tener tomas de apoyo, logos o textos útiles.`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

async function improveMessage(b: Batch, it: BatchItem): Promise<string> {
  const p = await getEdit(it.editId!);
  const nota = p.borrador?.nota;
  return `${unattended(b)}

Pasada ${it.pasadas + 1} de ${b.pasadasMax} del lote. El borrador actual tiene nota ${nota?.total ?? '—'}/100 y el objetivo es ${b.notaObjetivo}.
${nota?.mejoras?.length ? `Lo que más sube la nota:\n${nota.mejoras.map((m) => `- ${m}`).join('\n')}` : 'Revisa el borrador con ojo crítico (mira y escucha) y mejora lo que más afecte a la retención.'}
Aplica las mejoras, vuelve a renderizar, publica el borrador nuevo y comprueba la nota con puntuar_borrador. No cambies lo que ya funciona ni contradigas la instrucción del lote:
${b.instruccion.slice(0, 2000)}`;
}

const continueMessage = (b: Batch) => `${unattended(b)}

Tu turno anterior se cortó porque se agotó el cupo de Claude; ya volvió. Continúa exactamente donde ibas: revisa qué quedó hecho (ver_edicion; si hay un gasto «aprobada» en aprobaciones, úsalo con su aprobacionId) y termina sin repetir lo que ya está.`;

// ── Planificador ───────────────────────────────────────────────────────────

const FINAL: BatchItemState[] = ['listo', 'sin_terminar', 'error'];

/** Resultado del último turno de Claude de una edición. */
async function lastTurnOutcome(editId: string): Promise<{
  ok: boolean;
  cupo: boolean;
  interrumpido: boolean;
  error?: string;
  nota?: number;
  tieneBorrador: boolean;
  resumeEn?: string;
  aprobacion?: BatchItem['aprobacion'];
}> {
  const p = await getEdit(editId);
  const msgs = p.claude?.mensajes ?? [];
  const last = [...msgs].reverse().find((m) => m.rol === 'claude');
  const resume = await getResume(`edit:${editId}`);
  // Respaldo: el aviso de cupo en el chat aunque la reanudación no se haya podido apuntar
  const cupoTexto = Boolean(last?.error && /Se agotó el cupo/i.test(last.texto));
  const resumeEn = resume?.en ?? (cupoTexto ? new Date(Date.now() + 30 * 60_000).toISOString() : undefined);
  return {
    // La app se cerró a mitad del turno: el último mensaje es el pedido, sin respuesta de Claude
    interrumpido: msgs.length > 0 && msgs[msgs.length - 1].rol === 'usuario',
    ok: Boolean(last && !last.error),
    cupo: Boolean(resume) || cupoTexto,
    resumeEn,
    error: last?.error ? last.texto.split('⚠️').pop()?.trim().slice(0, 300) : undefined,
    nota: p.borrador?.nota?.total,
    tieneBorrador: Boolean(p.borrador),
    aprobacion: pendingApproval(p),
  };
}

/** El gasto que Claude dejó pidiendo (el más reciente sin decidir). */
function pendingApproval(p: Awaited<ReturnType<typeof getEdit>>): BatchItem['aprobacion'] {
  const a = [...(p.aprobaciones ?? [])].reverse().find((x) => x.estado === 'pendiente');
  return a ? { id: a.id, concepto: a.concepto, montoUSD: a.montoUSD, pedida: a.pedida } : undefined;
}

/**
 * ¿El lote se encarga de seguir tras una decisión de gasto? (si está terminado o cancelado, no: la
 * pantalla de la edición le avisa a Claude directamente).
 */
export async function batchHandlesApproval(loteId: string): Promise<boolean> {
  const b = await readBatch(loteId).catch(() => null);
  return Boolean(b && ['activo', 'pausado', 'sin_cupo'].includes(b.estado));
}

async function prepareItem(b: Batch, it: BatchItem) {
  const meta = NewEditMetaSchema.parse({
    titulo: (it.carpetaProyecto ? it.nombre : path.parse(it.nombre).name).slice(0, 80),
    pedido: firstPassPedido(b, it, (await getProfile(it.perfilId ?? b.perfilId).catch(() => null))?.nombre ?? 'el del lote').slice(0, 30000),
    perfilId: it.perfilId ?? b.perfilId,
    revisarAntes: false,
    ...(b.transcribir === false ? { transcribir: false } : {}),
    ...(it.partes && it.partes.length >= 2
      ? { partes: it.partes.map((r) => ({ nombre: it.carpetaProyecto ? path.relative(it.carpetaProyecto, r) : path.basename(r), rutaLocal: r })) }
      : { rutaLocal: it.ruta }),
    ...((it.marcaId === undefined ? b.marcaId : it.marcaId) ? { marcaId: (it.marcaId === undefined ? b.marcaId : it.marcaId) as string } : {}),
  });
  const edit = await createEdit(meta, null, { fueraDeProyectos: true, loteId: b.id });
  await setMaterialFolder(`edit:${edit.id}`, it.carpetaProyecto ?? b.carpeta).catch(() => null);
  if (b.carpetasEtiquetadas?.length) await setTaggedMaterialFolders(`edit:${edit.id}`, b.carpetasEtiquetadas).catch(() => null);
  return edit.id;
}

type BatchAction = { kind: 'prepare' | 'first' | 'improve' | 'continue' | 'decision'; item: BatchItem };
type EditSnapshot = Awaited<ReturnType<typeof getEdit>>;

/** Se acabó la espera por cupo: el lote vuelve a estar activo. */
function resumeIfQuotaBack(b: Batch) {
  if (b.estado === 'sin_cupo' && b.pausaHasta && Date.parse(b.pausaHasta) <= Date.now()) {
    b.estado = 'activo';
    b.pausaHasta = undefined;
    log(b, 'Volvió el cupo de Claude: sigue el lote.');
  }
}

/** Video copiándose y transcribiéndose: pasa a esperar turno cuando la edición está lista. */
function syncPreparing(b: Batch, it: BatchItem, p: EditSnapshot) {
  if (p.estado === 'error') {
    it.estado = 'error';
    it.error = p.error?.mensaje ?? 'No se pudo preparar el video.';
    log(b, `${it.nombre}: ${it.error}`);
  } else if ((p.transcripcion || p.sinTranscripcion) && !p.tarea) {
    it.estado = 'esperando';
  }
}

/** ¿Ya decidió la persona el gasto? (en la lista de lotes o en la pantalla de la edición) */
function syncApproval(b: Batch, it: BatchItem, p: EditSnapshot) {
  const ap = (p.aprobaciones ?? []).find((x) => x.id === it.aprobacion?.id);
  if (ap && ap.estado !== 'pendiente') {
    it.decision = approvalDecisionMessage(ap);
    it.aprobacion = undefined;
    it.estado = 'esperando';
    log(b, `${it.nombre}: gasto de $${ap.montoUSD.toFixed(2)} ${ap.estado === 'aprobada' ? (ap.automatica ? 'aprobado automáticamente (presupuesto diario)' : 'aprobado') : 'rechazado'}; sigue en su próximo turno.`);
  } else if (!ap) {
    const pend = pendingApproval(p);
    if (pend) it.aprobacion = pend;
    else {
      it.aprobacion = undefined;
      it.estado = 'esperando';
    }
  }
}

type TurnOutcome = Awaited<ReturnType<typeof lastTurnOutcome>>;

/** Turno bueno: cuenta la pasada y decide si el video está listo. */
function onTurnDone(b: Batch, it: BatchItem, r: TurnOutcome) {
  it.continuar = false;
  it.fallos = 0;
  it.pasadas++;
  it.nota = r.nota;
  const done = (r.nota ?? 0) >= b.notaObjetivo || it.pasadas >= b.pasadasMax;
  if (!r.tieneBorrador && it.pasadas >= b.pasadasMax) {
    it.estado = 'error';
    it.error = 'Claude terminó sin dejar un borrador.';
  } else {
    it.estado = done && r.tieneBorrador ? 'listo' : 'esperando';
  }
  log(b, `${it.nombre}: pasada ${it.pasadas} terminada${r.nota != null ? ` (nota ${r.nota})` : ''}${it.estado === 'listo' ? ' → listo' : ''}.`);
}

/** Turno fallido: se reintenta hasta MAX_FALLOS. */
function onTurnFailed(b: Batch, it: BatchItem, r: TurnOutcome) {
  it.fallos++;
  if (it.fallos >= MAX_FALLOS) {
    it.estado = 'error';
    it.error = r.error ?? 'Claude no pudo terminar.';
    log(b, `${it.nombre}: se deja (${it.error}).`);
  } else {
    it.continuar = true;
    it.estado = 'esperando';
    log(b, `${it.nombre}: el turno falló (${r.error ?? 'sin detalle'}); se reintenta más tarde.`);
  }
}

/** Sin cupo: el lote entero espera y se encarga de seguir (se quita la reanudación suelta de la edición). */
async function onTurnOutOfQuota(b: Batch, it: BatchItem, r: TurnOutcome) {
  await cancelResume(`edit:${it.editId}`);
  it.continuar = true;
  it.estado = 'esperando';
  if (b.estado === 'activo') {
    b.estado = 'sin_cupo';
    b.pausaHasta = r.resumeEn;
    log(b, `Sin cupo de Claude: el lote sigue solo hacia las ${r.resumeEn ? new Date(r.resumeEn).toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' }) : '—'}.`);
  }
}

/** El turno de Claude de este video terminó: qué pasó y qué sigue. */
async function syncFinishedTurn(b: Batch, it: BatchItem) {
  const r = await lastTurnOutcome(it.editId!);
  it.ultimoTurno = new Date().toISOString();
  it.turnoDesde = undefined;
  if (b.gastosIA && r.aprobacion && r.ok && !r.cupo) {
    // Claude pidió un gasto y terminó su turno: el video espera a la persona (no cuenta como pasada)
    it.estado = 'aprobacion';
    it.aprobacion = r.aprobacion;
    it.fallos = 0;
    it.continuar = false;
    log(b, `${it.nombre}: Claude pide aprobar $${r.aprobacion.montoUSD.toFixed(2)} (${r.aprobacion.concepto}). Apruébalo o recházalo en la lista de lotes.`);
  } else if (r.interrumpido && !r.cupo) {
    it.continuar = true;
    it.estado = 'esperando';
    log(b, `${it.nombre}: el turno quedó a medias (¿se cerró la app?); sigue donde iba.`);
  } else if (r.cupo) {
    await onTurnOutOfQuota(b, it, r);
  } else if (r.ok) {
    onTurnDone(b, it, r);
  } else {
    onTurnFailed(b, it, r);
  }
}

/** 1. Sincronizar un video con su edición. */
async function syncItem(b: Batch, it: BatchItem, now: number) {
  if (!it.editId || FINAL.includes(it.estado)) return;
  let p: EditSnapshot;
  try {
    p = await getEdit(it.editId);
  } catch {
    it.estado = 'error';
    it.error = 'La edición se borró.';
    return;
  }
  if (it.estado === 'preparando') syncPreparing(b, it, p);
  else if (it.estado === 'aprobacion') {
    // Si ahora hay presupuesto automático (o se subió), el gasto que esperaba se aprueba solo
    if (it.aprobacion && (await autoApprovePending(it.editId, it.aprobacion.id).catch(() => false))) p = await getEdit(it.editId);
    syncApproval(b, it, p);
  }
  else if (it.estado === 'trabajando' && !isTurnActive(it.editId)) await syncFinishedTurn(b, it);
  else if (it.estado === 'trabajando' && it.turnoDesde && now - Date.parse(it.turnoDesde) > 3 * 3600_000) {
    // Turno colgado (no debería pasar: el agente tiene sus propios límites)
    log(b, `${it.nombre}: el turno lleva más de 3 h.`);
  }
}

/** 2. Hora límite: lo que no empezó queda sin terminar y el lote cierra cuando acaba lo que está en marcha. */
function applyDeadline(b: Batch, working: number, preparing: number) {
  for (const it of b.items) if (['pendiente', 'esperando'].includes(it.estado)) it.estado = 'sin_terminar';
  if (!working && !preparing) {
    b.estado = 'terminado';
    b.terminado = new Date().toISOString();
    log(b, 'Llegó la hora límite: lote terminado.');
  }
}

/** 3. Turnos de Claude en round robin: menos pasadas primero, luego el que más espera. */
function scheduleTurns(b: Batch, working: number, actions: BatchAction[]) {
  const free = b.espacios - working;
  const ready = b.items
    .filter((it) => it.estado === 'esperando')
    // Los que tienen un gasto ya decidido van primero: la persona está esperando ese resultado
    .sort((a, c) => Number(!!c.decision) - Number(!!a.decision) || a.pasadas - c.pasadas || (a.ultimoTurno ?? '').localeCompare(c.ultimoTurno ?? ''));
  for (const it of ready.slice(0, Math.max(0, free))) {
    it.estado = 'trabajando';
    it.turnoDesde = new Date().toISOString();
    actions.push({ kind: it.decision ? 'decision' : it.continuar ? 'continue' : it.pasadas === 0 ? 'first' : 'improve', item: { ...it } });
    it.decision = undefined;
  }
}

/** 4. Preparar videos por delante (copiar + transcribir, de uno en uno en el runner del editor). */
function schedulePrepares(b: Batch, preparing: number, actions: BatchAction[]) {
  const queued = b.items.filter((it) => it.estado === 'esperando').length;
  const want = b.espacios + PREPARE_AHEAD - queued - preparing;
  for (const it of b.items.filter((x) => x.estado === 'pendiente').slice(0, Math.max(0, Math.min(want, 2)))) {
    it.estado = 'preparando';
    actions.push({ kind: 'prepare', item: { ...it } });
  }
}

/** 5. ¿Terminado? */
function finishIfDone(b: Batch) {
  if (!b.items.every((it) => FINAL.includes(it.estado))) return;
  b.estado = 'terminado';
  b.terminado = new Date().toISOString();
  const listos = b.items.filter((it) => it.estado === 'listo');
  const validos = b.items.filter((it) => !it.error?.startsWith('Se omite')).length;
  const notas = listos.map((it) => it.nota).filter((n): n is number => n != null);
  log(b, `Lote terminado: ${listos.length}/${validos} listos${notas.length ? `, nota media ${Math.round(notas.reduce((s, n) => s + n, 0) / notas.length)}` : ''}.`);
}

/** Lanza una acción decidida por el planificador (fuera del candado del lote). */
async function runBatchAction(id: string, b: Batch, a: BatchAction) {
  if (a.kind === 'prepare') {
    const editId = await prepareItem(b, a.item);
    await updateBatch(id, (x) => {
      const it = x.items.find((i) => i.id === a.item.id);
      if (it) it.editId = editId;
    });
    return;
  }
  if (a.kind === 'first') {
    await startClaudeFirstPass(a.item.editId!);
  } else if (a.kind === 'decision') {
    await sendToClaude(a.item.editId!, `${a.item.decision!.texto}\n\n${unattended(b)}`, defaultAppUrl(), { mostrar: a.item.decision!.mostrar });
  } else {
    const msg = a.kind === 'continue' ? continueMessage(b) : await improveMessage(b, a.item);
    await sendToClaude(a.item.editId!, msg, defaultAppUrl(), {
      mostrar: a.kind === 'continue' ? '↻ Lote: continúa donde iba.' : `↻ Lote: pasada ${a.item.pasadas + 1} — mejorar la nota.`,
    });
  }
  if (a.item.editId) {
    await updateEdit(a.item.editId, (x) => logActivity(x, `Lote «${b.titulo}»: turno de Claude (${a.kind === 'first' ? 'primer pase' : a.kind === 'continue' ? 'continúa' : `pasada ${a.item.pasadas + 1}`}).`)).catch(() => undefined);
  }
}

/** La acción falló: se anota en el video (y en el registro del lote). */
async function onBatchActionError(id: string, a: BatchAction, err: unknown) {
  const msg = errorMessage(err);
  const conflict = err instanceof EditError && err.status === 409;
  await updateBatch(id, (x) => {
    const it = x.items.find((i) => i.id === a.item.id);
    if (!it) return;
    if (a.kind === 'prepare') {
      it.estado = 'error';
      it.error = msg;
    } else if (conflict) {
      // Ya había un turno (la persona escribió en el chat): se espera a que termine
      it.estado = 'trabajando';
      return;
    } else {
      it.fallos++;
      it.estado = it.fallos >= MAX_FALLOS ? 'error' : 'esperando';
      it.error = it.estado === 'error' ? msg : undefined;
    }
    log(x, `${a.item.nombre}: ${msg}`);
  }).catch(() => undefined);
}

async function stepBatch(id: string) {
  // Lo que toca hacer se decide con el candado; los turnos y las ediciones se lanzan fuera
  const todo = await updateBatch(id, async (b) => {
    const actions: BatchAction[] = [];
    resumeIfQuotaBack(b);
    const now = Date.now();
    const pastLimit = Boolean(b.horaLimite && Date.parse(b.horaLimite) <= now);
    for (const it of b.items) await syncItem(b, it, now);

    const working = b.items.filter((it) => it.estado === 'trabajando').length;
    const preparing = b.items.filter((it) => it.estado === 'preparando').length;
    // Hora límite, pausa o cancelado: no se empieza nada nuevo
    if (pastLimit && b.estado === 'activo') {
      applyDeadline(b, working, preparing);
      return actions;
    }
    if (b.estado !== 'activo') return actions;
    scheduleTurns(b, working, actions);
    schedulePrepares(b, preparing, actions);
    finishIfDone(b);
    return actions;
  });

  for (const a of todo.result) {
    try {
      await runBatchAction(id, todo.batch, a);
    } catch (err) {
      await onBatchActionError(id, a, err);
    }
  }
}

async function tick() {
  if (state.busy) return;
  state.busy = true;
  try {
    const batches = await listBatches();
    let running = false;
    for (const b of batches) {
      if (b.estado === 'terminado' || b.estado === 'cancelado') {
        // Un lote cancelado puede tener turnos que aún terminan: se siguen sincronizando
        if (b.estado === 'cancelado' && b.items.some((it) => it.estado === 'trabajando')) await stepCancelled(b.id);
        continue;
      }
      running = true;
      await stepBatch(b.id).catch((err) => console.error(`[lote] ${b.id}:`, errorMessage(err)));
    }
    if (running) keepAwake('lotes');
    else releaseAwake('lotes');
  } catch (err) {
    console.error('[lote]', errorMessage(err));
  } finally {
    state.busy = false;
  }
}

async function stepCancelled(id: string) {
  await updateBatch(id, async (b) => {
    for (const it of b.items) {
      if (it.estado !== 'trabajando' || !it.editId || isTurnActive(it.editId)) continue;
      const r = await lastTurnOutcome(it.editId);
      if (r.cupo) await cancelResume(`edit:${it.editId}`);
      it.estado = r.ok && r.tieneBorrador ? 'listo' : 'sin_terminar';
      if (r.ok) it.pasadas++;
      it.nota = r.nota;
    }
  });
}

/**
 * Al arrancar: un video que se estaba copiando cuando se cerró la app (sin edición apuntada)
 * vuelve a la cola; si no, se quedaría «preparando» para siempre.
 */
async function recoverBatches() {
  for (const b of await listBatches()) {
    if (!b.items.some((it) => it.estado === 'preparando' && !it.editId)) continue;
    await updateBatch(b.id, (x) => {
      for (const it of x.items) if (it.estado === 'preparando' && !it.editId) it.estado = 'pendiente';
    }).catch(() => undefined);
  }
}

export function startBatchRunner() {
  if (state.timer) return;
  state.timer = setInterval(() => void tick(), TICK_MS);
  setTimeout(() => void recoverBatches().finally(() => void tick()), 3000);
}

export function kickBatchRunner() {
  if (!state.timer) startBatchRunner();
  setTimeout(() => void tick(), 200);
}

registerBatchApprovalHook({
  handlesApproval: batchHandlesApproval,
  kick: kickBatchRunner,
});
