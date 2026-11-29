import fs from 'fs/promises';
import fsSync from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { z } from 'zod';
import { getDataDir, writeJsonAtomic } from '@/lib/data/data-dir';
import { feedbackConfigured, getFile, getJsonTagged, listAll, putFile, putJsonIfUnchanged } from '@/lib/feedback/r2';
import { getSettings } from '@/lib/data/settings';
import { probeMedia } from '@/lib/video/ffmpeg';
import { detectBeats } from './beats';

/**
 * Biblioteca de audio del equipo (Fase 2 · sonido): efectos, música, ambientes y audios virales que
 * sube el equipo. Se admite CUALQUIER audio: la licencia es un dato opcional y la responsabilidad del
 * uso es del cliente (decisión del dueño, 2026-11-26). COMPARTIDA por los 4 en el bucket R2 de la app de feedback (como
 * el manual): catálogo `_lulo/audio/catalogo.json` (escrituras condicionales) y archivos en
 * `_lulo/audio/archivos/<id>.<ext>`. Caché local en `<datos>/audio-biblioteca/` (lo ya bajado no se
 * vuelve a bajar). Sin R2 configurado, la biblioteca es solo de este PC.
 *
 * Claude la ve en `biblioteca_audio` y la usa en el plan con `archivo: "biblioteca:<id>"`; al guardar
 * el plan la app copia el archivo a la carpeta de la edición.
 *
 * Cualquier audio que se suba al bucket por fuera de la app (Cloudflare, rclone, otra herramienta)
 * entra solo al catálogo (`syncBucket`): nombre sacado del archivo, tipo según la carpeta o la
 * duración y etiquetas de las carpetas. Si se borra del bucket, sale de la biblioteca.
 */

export const AUDIO_KINDS = ['efecto', 'musica', 'ambiente'] as const;
export type AudioKind = (typeof AUDIO_KINDS)[number];
export const LIBRARY_EXT: Record<string, string> = { '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.ogg': 'audio/ogg', '.flac': 'audio/flac' };

export interface LibraryItem {
  id: string;
  nombre: string;
  tipo: AudioKind;
  etiquetas: string[];
  /** Licencia u origen (opcional, solo informativo). */
  licencia: string;
  /** De dónde salió (URL o nombre del sitio). */
  fuente?: string;
  /** Para qué sirve / cuándo usarlo (lo lee Claude). */
  nota?: string;
  /** Marca antigua de «sonido en tendencia» (ya no bloquea nada; se conserva en los datos viejos). */
  soloEnApp?: boolean;
  /** Clave del archivo en el bucket si se subió por fuera de la app (si no, `_lulo/audio/archivos/<id><ext>`). */
  clave?: string;
  /** SHA-1 del contenido: el mismo audio no entra dos veces aunque tenga otro nombre. */
  huella?: string;
  /** Pack o carpeta de origen (importaciones). */
  pack?: string;
  /** Efectos: segundos del archivo donde hay un golpe (paquetes de varios golpes: elige uno con desde/duracion). */
  golpes?: number[];
  /** Efectos: silencio al inicio del archivo (s); el motor lo salta solo. */
  silencioInicial?: number;
  /** Música: segundo del tema donde entra la parte fuerte (para empezar ahí con inicioArchivo o hacer coincidir el drop). */
  entradaFuerte?: number;
  duracion: number;
  bpm?: number;
  ext: string;
  bytes: number;
  subidoPor: string;
  fecha: string;
  estado: 'activa' | 'retirada';
}

export interface AudioLibrary {
  version: number;
  actualizado: string;
  items: LibraryItem[];
}

export const LibraryInputSchema = z.object({
  nombre: z.string().trim().min(2).max(80),
  tipo: z.enum(AUDIO_KINDS),
  etiquetas: z.array(z.string().trim().min(1).max(30)).max(12).default([]),
  licencia: z.string().trim().max(200).default(''),
  fuente: z.string().trim().max(300).optional(),
  nota: z.string().trim().max(300).optional(),
  soloEnApp: z.boolean().default(false),
});
export type LibraryInput = z.infer<typeof LibraryInputSchema>;

export class LibraryError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const CATALOG_KEY = '_lulo/audio/catalogo.json';
export const fileKey = (it: Pick<LibraryItem, 'id' | 'ext' | 'clave'>) => it.clave ?? `_lulo/audio/archivos/${it.id}${it.ext}`;
export const localDir = () => path.join(/*turbopackIgnore: true*/ getDataDir(), 'audio-biblioteca');
const localCatalog = () => path.join(localDir(), 'catalogo.json');
export const localItemPath = (it: Pick<LibraryItem, 'id' | 'ext'>) => path.join(localDir(), `${it.id}${it.ext}`);

const empty = (): AudioLibrary => ({ version: 0, actualizado: new Date().toISOString(), items: [] });

async function readLocal(): Promise<AudioLibrary | null> {
  try {
    return JSON.parse(await fs.readFile(localCatalog(), 'utf8')) as AudioLibrary;
  } catch {
    return null;
  }
}
async function saveLocal(l: AudioLibrary) {
  await fs.mkdir(localDir(), { recursive: true });
  await writeJsonAtomic(localCatalog(), l).catch(() => undefined);
}

export async function loadLibrary(): Promise<{ biblioteca: AudioLibrary; compartida: boolean; aviso?: string }> {
  if (feedbackConfigured()) {
    // Lo que se haya subido al bucket por fuera de la app entra al catálogo (como mucho una vez por minuto)
    await syncBucket().catch((err) => console.warn('[audio] No se pudo revisar el bucket:', err instanceof Error ? err.message : err));
    try {
      const { data } = await getJsonTagged<AudioLibrary>(CATALOG_KEY);
      const lib = data ?? empty();
      await saveLocal(lib);
      return { biblioteca: lib, compartida: true };
    } catch (err) {
      return { biblioteca: (await readLocal()) ?? empty(), compartida: false, aviso: `Sin conexión con la biblioteca compartida (${err instanceof Error ? err.message : 'error'}): se muestra la copia de este PC.` };
    }
  }
  return { biblioteca: (await readLocal()) ?? empty(), compartida: false, aviso: 'La biblioteca es solo de este PC: configura la app de feedback (FEEDBACK_R2_*) para compartirla con el equipo.' };
}

export async function updateLibrary<T>(fn: (l: AudioLibrary) => T): Promise<{ biblioteca: AudioLibrary; result: T }> {
  const apply = (l: AudioLibrary) => {
    const copy: AudioLibrary = JSON.parse(JSON.stringify(l));
    const result = fn(copy);
    copy.version = (l.version ?? 0) + 1;
    copy.actualizado = new Date().toISOString();
    return { copy, result };
  };
  if (feedbackConfigured()) {
    for (let i = 0; i < 6; i++) {
      const { data, etag } = await getJsonTagged<AudioLibrary>(CATALOG_KEY);
      const { copy, result } = apply(data ?? empty());
      if (await putJsonIfUnchanged(CATALOG_KEY, copy, data ? etag : null)) {
        await saveLocal(copy);
        return { biblioteca: copy, result };
      }
      await new Promise((r) => setTimeout(r, 150 + Math.random() * 350));
    }
    throw new LibraryError('Otra persona está cambiando la biblioteca a la vez: vuelve a intentarlo.', 409);
  }
  const { copy, result } = apply((await readLocal()) ?? empty());
  await saveLocal(copy);
  return { biblioteca: copy, result };
}

/** Añade un audio (ya en disco, en `tmpFile`) a la biblioteca. */
export async function addToLibrary(tmpFile: string, originalName: string, input: LibraryInput): Promise<LibraryItem> {
  const ext = path.extname(originalName).toLowerCase();
  if (!LIBRARY_EXT[ext]) throw new LibraryError(`Formato no admitido (${Object.keys(LIBRARY_EXT).join(', ')}).`);
  const info = await probeMedia(tmpFile).catch(() => null);
  const duracion = Math.round((info?.duration ?? 0) * 100) / 100;
  if (!duracion) throw new LibraryError('No se pudo leer el audio (¿archivo dañado?).');
  const settings = await getSettings().catch(() => null);
  const item: LibraryItem = {
    id: `a${randomUUID().replace(/-/g, '').slice(0, 10)}`,
    ...input,
    duracion,
    ext,
    bytes: fsSync.statSync(tmpFile).size,
    subidoPor: (settings as { personName?: string } | null)?.personName?.trim() || 'Equipo',
    fecha: new Date().toISOString(),
    estado: 'activa',
  };
  if (input.tipo === 'musica') {
    const g = await detectBeats(tmpFile, 0, Math.min(90, duracion)).catch(() => null);
    if (g && (g.confianza ?? 0) >= 0.3) item.bpm = Math.round(g.bpm);
  }
  await fs.mkdir(localDir(), { recursive: true });
  await fs.copyFile(tmpFile, localItemPath(item));
  if (feedbackConfigured()) await putFile(fileKey(item), tmpFile, LIBRARY_EXT[ext], { nombre: encodeURIComponent(item.nombre) });
  await updateLibrary((l) => l.items.push(item));
  return item;
}

export async function setItemState(id: string, estado: LibraryItem['estado']): Promise<LibraryItem> {
  const { result } = await updateLibrary((l) => {
    const it = l.items.find((x) => x.id === id);
    if (!it) throw new LibraryError('Ese audio no está en la biblioteca.', 404);
    it.estado = estado;
    return it;
  });
  return result;
}

export async function editItem(id: string, patch: Partial<LibraryInput>): Promise<LibraryItem> {
  const clean = LibraryInputSchema.partial().parse(patch);
  const { result } = await updateLibrary((l) => {
    const it = l.items.find((x) => x.id === id);
    if (!it) throw new LibraryError('Ese audio no está en la biblioteca.', 404);
    Object.assign(it, clean);
    return it;
  });
  return result;
}

/** Ruta local del audio (lo baja de R2 si este PC aún no lo tiene). */
export async function ensureLocal(it: LibraryItem): Promise<string> {
  const p = localItemPath(it);
  if (fsSync.existsSync(p)) return p;
  if (!feedbackConfigured()) throw new LibraryError(`«${it.nombre}» no está en este PC.`, 404);
  await fs.mkdir(localDir(), { recursive: true });
  await getFile(fileKey(it), p);
  return p;
}

export async function findItem(id: string): Promise<LibraryItem> {
  const { biblioteca } = await loadLibrary();
  const it = biblioteca.items.find((x) => x.id === id);
  if (!it) throw new LibraryError(`biblioteca:${id} no existe (mira biblioteca_audio).`, 404);
  return it;
}

/** Búsqueda de Claude en la biblioteca (`biblioteca_audio`). */
export const LibrarySearchSchema = z.object({
  tipo: z.enum(AUDIO_KINDS).optional(),
  /** Palabras sueltas: deben aparecer todas (nombre, etiquetas o nota); sin tildes ni mayúsculas. */
  texto: z.string().max(80).optional(),
  /** Etiquetas que debe tener (todas): ánimos, colecciones, categorías… («epico», «energia para hooks»). */
  etiquetas: z.array(z.string().max(40)).max(6).optional(),
  bpmMin: z.number().min(40).max(220).optional(),
  bpmMax: z.number().min(40).max(220).optional(),
  duracionMin: z.number().min(0).max(1800).optional(),
  duracionMax: z.number().min(0).max(1800).optional(),
  orden: z.enum(['relevancia', 'bpm', 'duracion', 'recientes', 'nombre']).default('relevancia'),
  /** Para ver más resultados: el «siguiente» que devolvió la búsqueda anterior. */
  desde: z.number().int().min(0).default(0),
  limite: z.number().int().min(1).max(60).default(40),
});
export type LibrarySearch = z.infer<typeof LibrarySearchSchema>;

const normText = (t: string) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/**
 * Lo que ve Claude: solo lo activo, filtrado y ordenado, por páginas. Sin filtros de texto ni
 * etiquetas devuelve además el VOCABULARIO de la biblioteca (cuántos hay por tipo y las etiquetas
 * más usadas con su número) para que sepa qué pedir.
 */
export function libraryForClaude(l: AudioLibrary, raw: Partial<LibrarySearch> = {}) {
  const f = LibrarySearchSchema.parse(raw);
  const active = l.items.filter((it) => it.estado === 'activa');
  const words = f.texto ? normText(f.texto).split(/[^a-z0-9]+/).filter((w) => w.length > 1) : [];
  const tags = (f.etiquetas ?? []).map(normText).filter(Boolean);
  const scored = active
    .filter((it) => !f.tipo || it.tipo === f.tipo)
    .filter((it) => !tags.length || tags.every((t) => it.etiquetas.some((e) => normText(e).includes(t))))
    .filter((it) => f.bpmMin == null || (it.bpm != null && it.bpm >= f.bpmMin))
    .filter((it) => f.bpmMax == null || (it.bpm != null && it.bpm <= f.bpmMax))
    .filter((it) => f.duracionMin == null || it.duracion >= f.duracionMin)
    .filter((it) => f.duracionMax == null || it.duracion <= f.duracionMax)
    .map((it) => {
      if (!words.length) return { it, score: 0 };
      const name = normText(it.nombre);
      const tg = normText(it.etiquetas.join(' '));
      const nota = normText(it.nota ?? '');
      let score = 0;
      for (const w of words) {
        const hit = (tg.includes(w) ? 3 : 0) + (name.includes(w) ? 2 : 0) + (nota.includes(w) ? 1 : 0);
        if (!hit) return null;
        score += hit;
      }
      return { it, score };
    })
    .filter((x): x is { it: LibraryItem; score: number } => !!x);
  const sorters: Record<LibrarySearch['orden'], (a: { it: LibraryItem; score: number }, b: { it: LibraryItem; score: number }) => number> = {
    relevancia: (a, b) => b.score - a.score || a.it.nombre.localeCompare(b.it.nombre, 'es'),
    bpm: (a, b) => (a.it.bpm ?? 999) - (b.it.bpm ?? 999),
    duracion: (a, b) => a.it.duracion - b.it.duracion,
    recientes: (a, b) => b.it.fecha.localeCompare(a.it.fecha),
    nombre: (a, b) => a.it.nombre.localeCompare(b.it.nombre, 'es'),
  };
  scored.sort(sorters[f.orden]);
  const page = scored.slice(f.desde, f.desde + f.limite);
  const vocab = () => {
    const count = new Map<string, number>();
    for (const it of active.filter((x) => !f.tipo || x.tipo === f.tipo)) for (const e of it.etiquetas) count.set(e, (count.get(e) ?? 0) + 1);
    return {
      porTipo: Object.fromEntries(AUDIO_KINDS.map((k) => [k, active.filter((it) => it.tipo === k).length])),
      etiquetas: [...count.entries()].sort((a, b) => b[1] - a[1]).slice(0, 60).map(([e, n]) => `${e} (${n})`),
    };
  };
  return {
    total: scored.length,
    desde: f.desde,
    mostrados: page.length,
    siguiente: f.desde + page.length < scored.length ? f.desde + page.length : null,
    items: page.map(({ it }) => ({
      ref: `biblioteca:${it.id}`,
      nombre: it.nombre,
      tipo: it.tipo,
      etiquetas: it.etiquetas,
      duracion: Math.round(it.duracion * 10) / 10,
      ...(it.bpm ? { bpm: it.bpm } : {}),
      ...(it.entradaFuerte ? { entradaFuerte: it.entradaFuerte } : {}),
      ...(it.golpes && (it.golpes.length > 1 || (it.golpes[0] ?? 0) > 0.05) ? { golpes: it.golpes } : {}),
      ...(it.silencioInicial && it.silencioInicial > 0.05 ? { silencioInicial: it.silencioInicial } : {}),
      ...(it.nota ? { nota: it.nota } : {}),
    })),
    ...(!words.length && !tags.length ? { vocabulario: vocab() } : {}),
  };
}

const REF = /^biblioteca:([a-z0-9]+)$/i;

/**
 * Copia a la carpeta de la edición (`biblioteca/`) todo audio del plan que venga como
 * «biblioteca:<id>» y cambia la referencia por la ruta relativa. Muta `plan`. Devuelve los problemas.
 */
export async function materializeLibraryRefs(carpeta: string, plan: { sonidos?: Array<{ tipo: string; archivo?: string }>; musica?: { modo: string; archivo?: string }; ambientes?: Array<{ tipo: string; archivo?: string }> }): Promise<string[]> {
  const problems: string[] = [];
  const refs: Array<{ obj: { archivo?: string }; what: string }> = [];
  plan.sonidos?.forEach((s, i) => s.archivo && REF.test(s.archivo) && refs.push({ obj: s, what: `sonidos[${i}]` }));
  if (plan.musica?.archivo && REF.test(plan.musica.archivo)) refs.push({ obj: plan.musica, what: 'musica' });
  plan.ambientes?.forEach((a, i) => a.archivo && REF.test(a.archivo) && refs.push({ obj: a, what: `ambientes[${i}]` }));
  if (!refs.length) return problems;
  const { biblioteca } = await loadLibrary();
  const dest = path.join(/*turbopackIgnore: true*/ carpeta, 'biblioteca');
  await fs.mkdir(dest, { recursive: true });
  const done = new Map<string, string>();
  for (const r of refs) {
    const id = REF.exec(r.obj.archivo!)![1];
    const it = biblioteca.items.find((x) => x.id === id);
    if (!it) {
      problems.push(`${r.what}: biblioteca:${id} no existe (mira biblioteca_audio).`);
      continue;
    }
    if (!done.has(id)) {
      try {
        const src = await ensureLocal(it);
        const rel = `biblioteca/${it.id}${it.ext}`;
        if (!fsSync.existsSync(path.join(/*turbopackIgnore: true*/ carpeta, rel))) await fs.copyFile(src, path.join(/*turbopackIgnore: true*/ carpeta, rel));
        done.set(id, rel);
      } catch (err) {
        problems.push(`${r.what}: no se pudo traer «${it.nombre}» (${err instanceof Error ? err.message : 'error'}).`);
        continue;
      }
    }
    r.obj.archivo = done.get(id);
    // Música de la biblioteca: siempre como archivo
    if (r.what === 'musica' && 'modo' in r.obj) (r.obj as { modo: string }).modo = 'archivo';
  }
  return problems;
}

// ── Audios subidos directamente al bucket ────────────────────────────────────

const g = globalThis as unknown as { __luloAudioSync?: { at: number; running: Promise<void> | null } };
const syncState = (g.__luloAudioSync ??= { at: 0, running: null });
/** Como mucho una revisión del bucket por minuto (la llaman la pestaña Audio y Claude). */
const SYNC_EVERY_MS = 60_000;
/** Audios nuevos que se dan de alta por revisión (cada uno se baja para medirlo). */
const SYNC_BATCH = 40;

/** Palabras de carpeta que dicen el tipo (en cualquier parte del nombre: «01 Pack SFX», «02 Música sin copy»). */
export const KIND_BY_FOLDER: Array<[RegExp, AudioKind]> = [
  [/(^|\/)[^/]*\b(efectos?|sfx|fx|sonidos?|sounds?|whoosh(es)?|swoosh|transici(on|ones)|transitions?|impactos?|hits?|risers?|foley|ui|clicks?|pops?|memes?)\b[^/]*\//i, 'efecto'],
  [/(^|\/)[^/]*\b(ambientes?|ambience|ambient|atmosferas?|atmospheres?|room ?tone|paisajes? sonoros?)\b[^/]*\//i, 'ambiente'],
  [/(^|\/)[^/]*\b(musica|music|canciones?|songs?|beats?|tracks?|pistas?|virales?|trends?|tendencias?|bgm|instrumentales?)\b[^/]*\//i, 'musica'],
];

/** Nombre legible a partir del archivo: «sfx_whoosh-rapido_01.wav» → «Sfx whoosh rapido 01». */
export function nameFromKey(key: string): string {
  const base = path.posix.basename(key).replace(/\.[^.]+$/, '');
  const clean = base.replace(/[_\-.]+/g, ' ').replace(/\s+/g, ' ').trim();
  return (clean.charAt(0).toUpperCase() + clean.slice(1)).slice(0, 80) || 'Audio';
}

/** Etiquetas sacadas de las carpetas del bucket (sin las de sistema). */
export function tagsFromKey(key: string): string[] {
  return path.posix
    .dirname(key)
    .split('/')
    .filter((x) => x && !['_lulo', 'audio', 'archivos', '.'].includes(x.toLowerCase()))
    // Sin la numeración de los cursos («01 Pack SFX» → «pack sfx»)
    .map((x) => x.replace(/[_-]+/g, ' ').replace(/^\s*\d+[\s.)-]*/, '').trim().toLowerCase().slice(0, 30))
    .filter(Boolean)
    .slice(0, 6);
}

/**
 * Da de alta los audios del bucket que no están en el catálogo y retira los que ya no existen.
 * Vale cualquier audio en cualquier carpeta (los videos de la app de feedback no son audio).
 */
export async function syncBucket(force = false): Promise<{ nuevos: number; retirados: number }> {
  if (!feedbackConfigured()) return { nuevos: 0, retirados: 0 };
  if (syncState.running) {
    await syncState.running;
    return { nuevos: 0, retirados: 0 };
  }
  if (!force && Date.now() - syncState.at < SYNC_EVERY_MS) return { nuevos: 0, retirados: 0 };
  let res = { nuevos: 0, retirados: 0 };
  syncState.running = (async () => {
    const objects = (await listAll()).filter((o) => o.Key && LIBRARY_EXT[path.posix.extname(o.Key).toLowerCase()]);
    const present = new Set(objects.map((o) => o.Key!));
    const { data } = await getJsonTagged<AudioLibrary>(CATALOG_KEY);
    const lib = data ?? empty();
    const known = new Set(lib.items.map((it) => fileKey(it)));
    const fresh = objects.filter((o) => !known.has(o.Key!)).slice(0, SYNC_BATCH);
    const gone = lib.items.filter((it) => it.estado === 'activa' && !present.has(fileKey(it)));

    // Medir los nuevos (se bajan a la caché local: quedan listos para usarse)
    const added: LibraryItem[] = [];
    await fs.mkdir(localDir(), { recursive: true });
    for (const o of fresh) {
      const key = o.Key!;
      const ext = path.posix.extname(key).toLowerCase();
      const id = `a${randomUUID().replace(/-/g, '').slice(0, 10)}`;
      const local = path.join(localDir(), `${id}${ext}`);
      try {
        await getFile(key, local);
        const info = await probeMedia(local).catch(() => null);
        const duracion = Math.round((info?.duration ?? 0) * 100) / 100;
        if (!duracion) {
          await fs.rm(local, { force: true }).catch(() => undefined);
          continue;
        }
        const tipo = guessKind(key, duracion);
        const item: LibraryItem = {
          id,
          nombre: nameFromKey(key),
          tipo,
          etiquetas: mergeTags(tagsFromKey(key)),
          licencia: '',
          clave: key,
          duracion,
          ext,
          bytes: o.Size ?? fsSync.statSync(local).size,
          huella: await fileHash(local),
          subidoPor: 'Bucket',
          fecha: (o.LastModified ?? new Date()).toISOString(),
          estado: 'activa',
        };
        if (tipo === 'musica') {
          const b = await detectBeats(local, 0, Math.min(90, duracion)).catch(() => null);
          if (b && (b.confianza ?? 0) >= 0.3) item.bpm = Math.round(b.bpm);
        }
        Object.assign(item, await analyzeAudio(local, tipo).catch(() => ({})));
        added.push(item);
      } catch (err) {
        console.warn(`[audio] No se pudo leer ${key}:`, err instanceof Error ? err.message : err);
      }
    }
    if (added.length || gone.length) {
      const goneIds = new Set(gone.map((it) => it.id));
      await updateLibrary((l) => {
        const have = new Set(l.items.map((it) => fileKey(it)));
        for (const it of added) if (!have.has(fileKey(it))) l.items.push(it);
        for (const it of l.items) if (goneIds.has(it.id)) it.estado = 'retirada';
      });
    }
    res = { nuevos: added.length, retirados: gone.length };
  })();
  try {
    await syncState.running;
    syncState.at = Date.now();
  } finally {
    syncState.running = null;
  }
  return res;
}

/**
 * Tipo por la carpeta (sonidos/musica/ambientes…) o, si no lo dice, por la duración. Manda la
 * carpeta MÁS ALTA que diga algo: «musica/ambientes-y-moods/x.mp3» es música, no ambiente.
 */
export function guessKind(relPath: string, duracion: number): AudioKind {
  return kindFromFolders(relPath) ?? (duracion <= 20 ? 'efecto' : 'musica');
}

/** El tipo que dicen las carpetas (la más alta que diga algo), o null si ninguna lo dice. */
export function kindFromFolders(relPath: string): AudioKind | null {
  // Sin tildes («Música» = «musica»); solo cuentan las carpetas, no el nombre del archivo
  const dirs = relPath.replace(/\\/g, '/').normalize('NFD').replace(/[̀-ͯ]/g, '').split('/').slice(0, -1);
  for (const seg of dirs) {
    const hit = KIND_BY_FOLDER.find(([re]) => re.test(`${seg}/`));
    if (hit) return hit[1];
  }
  return null;
}

/** Etiquetas que no aportan (el tipo ya lo dice). */
const GENERIC_TAGS = new Set(['musica', 'music', 'efectos', 'efecto', 'sfx', 'fx', 'sonidos', 'sounds', 'ambientes', 'ambiente', 'audio', 'audios']);
const tagKey = (t: string) =>
  t
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' y ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/**
 * Une listas de etiquetas sin repetir la misma con o sin tilde («epico» = «épico», «phonk y
 * cinematico» = «phonk & cinemático»): queda la primera que aparezca (pon primero las mejores).
 */
export function mergeTags(...lists: string[][]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of lists) {
    for (const raw of list) {
      const t = raw.trim().toLowerCase().slice(0, 30);
      const k = tagKey(t);
      if (!k || GENERIC_TAGS.has(k) || seen.has(k)) continue;
      seen.add(k);
      out.push(t);
    }
  }
  return out;
}

/** SHA-1 del archivo (sin cargarlo entero en memoria). */
export async function fileHash(file: string): Promise<string> {
  const { createHash } = await import('crypto');
  const h = createHash('sha1');
  await new Promise<void>((resolve, reject) => {
    fsSync.createReadStream(file).on('data', (c) => h.update(c)).on('end', () => resolve()).on('error', reject);
  });
  return h.digest('hex');
}

// ── Medidas del sonido (para que Claude coloque bien lo que no puede oír) ─────────

/**
 * Efectos: golpes (picos a ≥ 0,15 s entre sí con un valle de 6 dB, a menos de 20 dB del máximo) y
 * silencio inicial. Música: dónde entra la parte fuerte (la media de 1 s llega cerca del nivel
 * alto del tema y se mantiene 2 s).
 */
export async function analyzeAudio(file: string, tipo: AudioKind): Promise<Pick<LibraryItem, 'golpes' | 'silencioInicial' | 'entradaFuerte'>> {
  const { computeEnvelope } = await import('./cuts');
  const env = await computeEnvelope(file);
  const db = env.db;
  const W = 0.005;
  if (!db.length) return {};
  let max = -Infinity;
  for (const v of db) if (v > max) max = v;
  if (tipo === 'musica') {
    const win = 200; // 1 s
    const avg: number[] = [];
    let acc = 0;
    for (let i = 0; i < db.length; i++) {
      acc += db[i];
      if (i >= win) acc -= db[i - win];
      if (i >= win - 1) avg.push(acc / win);
    }
    if (!avg.length) return {};
    const sorted = [...avg].sort((a, b) => a - b);
    const loud = sorted[Math.floor(sorted.length * 0.8)];
    for (let i = 0; i < avg.length; i++) {
      if (avg[i] < loud - 2) continue;
      let ok = true;
      for (let k = i; k < Math.min(avg.length, i + 400); k += 20) if (avg[k] < loud - 4) ok = false;
      if (ok) return { entradaFuerte: Math.round(i * W * 10) / 10 };
    }
    return {};
  }
  const thr = max - 20;
  let silencio = 0;
  while (silencio < db.length && db[silencio] < max - 30) silencio++;
  const golpes: number[] = [];
  let lastPeak = -1;
  let valley = Infinity;
  for (let i = 1; i < db.length - 1; i++) {
    valley = Math.min(valley, db[i]);
    const isPeak = db[i] >= thr && db[i] >= db[i - 1] && db[i] >= db[i + 1];
    if (!isPeak) continue;
    if (lastPeak < 0 || ((i - lastPeak) * W >= 0.15 && db[i] - valley >= 6)) {
      golpes.push(Math.round(i * W * 100) / 100);
      lastPeak = i;
      valley = Infinity;
      if (golpes.length >= 8) break;
    } else if (db[i] > db[lastPeak]) {
      lastPeak = i;
      golpes[golpes.length - 1] = Math.round(i * W * 100) / 100;
    }
  }
  return { golpes, silencioInicial: Math.round(silencio * W * 100) / 100 };
}

// ── Audios que Claude baja de internet o crea ────────────────────────────────

export type ClaudeAudioOrigin = 'descargado' | 'creado';
const CLAUDE_FOLDER: Record<ClaudeAudioOrigin, { key: string; pack: string }> = {
  descargado: { key: 'audio/agregados-por-claude', pack: 'Agregados por Claude' },
  creado: { key: 'audio/creados-por-claude', pack: 'Creados por Claude' },
};

/**
 * Añade a la biblioteca un audio que Claude bajó de internet («agregados por claude») o creó
 * («creados por claude»). Sin duplicados (huella); se saltan los recortes de audios que ya están
 * en la biblioteca (Claude los nombra con el id del original). Devuelve el audio o null si se saltó.
 */
export async function addClaudeAudio(
  file: string,
  o: { origen: ClaudeAudioOrigin; nombre?: string; tipo?: AudioKind; etiquetas?: string[]; nota?: string; fuente?: string }
): Promise<LibraryItem | null> {
  const ext = path.extname(file).toLowerCase();
  if (!LIBRARY_EXT[ext] || !fsSync.existsSync(file)) return null;
  const { biblioteca } = await loadLibrary();
  const base = path.basename(file, ext);
  if (biblioteca.items.some((it) => it.id === base)) return null; // recorte de un audio de la biblioteca
  const huella = await fileHash(file);
  if (biblioteca.items.some((it) => it.huella === huella && it.estado === 'activa')) return null;
  const info = await probeMedia(file).catch(() => null);
  const duracion = Math.round((info?.duration ?? 0) * 100) / 100;
  if (!duracion) return null;
  const tipo = o.tipo ?? (duracion <= 20 ? 'efecto' : 'musica');
  const folder = CLAUDE_FOLDER[o.origen];
  const id = `a${randomUUID().replace(/-/g, '').slice(0, 10)}`;
  const safe = base.replace(/[^\p{L}\p{N} ._-]+/gu, '-').slice(0, 80) || id;
  const key = `${folder.key}/${safe}-${id.slice(1, 5)}${ext}`;
  const item: LibraryItem = {
    id,
    nombre: (o.nombre?.trim() || nameFromKey(base)).slice(0, 80),
    tipo,
    etiquetas: mergeTags(o.etiquetas ?? [], [folder.pack.toLowerCase()]).slice(0, 12),
    licencia: o.origen === 'descargado' ? (o.fuente ? `Descargado por Claude de ${o.fuente}` : 'Descargado por Claude') : 'Creado por Claude',
    ...(o.fuente ? { fuente: o.fuente } : {}),
    ...(o.nota ? { nota: o.nota.slice(0, 300) } : {}),
    pack: folder.pack,
    ...(feedbackConfigured() ? { clave: key } : {}),
    huella,
    duracion,
    ext,
    bytes: fsSync.statSync(file).size,
    subidoPor: 'Claude',
    fecha: new Date().toISOString(),
    estado: 'activa',
  };
  if (tipo === 'musica') {
    const b = await detectBeats(file, 0, Math.min(90, duracion)).catch(() => null);
    if (b && (b.confianza ?? 0) >= 0.3) item.bpm = Math.round(b.bpm);
  }
  Object.assign(item, await analyzeAudio(file, tipo).catch(() => ({})));
  await fs.mkdir(localDir(), { recursive: true });
  await fs.copyFile(file, localItemPath(item));
  if (feedbackConfigured()) await putFile(key, file, LIBRARY_EXT[ext], { nombre: encodeURIComponent(item.nombre) });
  await updateLibrary((l) => {
    if (!l.items.some((x) => x.huella === huella && x.estado === 'activa')) l.items.push(item);
  });
  return item;
}

/**
 * Red de seguridad al guardar el plan de Claude: cada audio PROPIO de la edición que use (sonidos,
 * música o ambientes con un archivo de su carpeta, no de la biblioteca) se suma a la biblioteca.
 * Rutas con «descarg/download/internet/web» = descargado; si no, creado. En segundo plano.
 */
export function captureClaudeAudio(carpeta: string, plan: { sonidos?: Array<{ tipo: string; archivo?: string }>; musica?: { modo: string; archivo?: string }; ambientes?: Array<{ tipo: string; archivo?: string }> }) {
  const refs = new Set<string>();
  for (const s of plan.sonidos ?? []) if (s.tipo === 'archivo' && s.archivo) refs.add(s.archivo);
  if (plan.musica?.modo === 'archivo' && plan.musica.archivo) refs.add(plan.musica.archivo);
  for (const a of plan.ambientes ?? []) if (a.archivo) refs.add(a.archivo);
  const files = [...refs]
    // Los de la biblioteca ya están dentro (biblioteca:<id> o su copia en biblioteca/)
    .filter((r) => !REF.test(r) && !r.replace(/\\/g, '/').startsWith('biblioteca/'))
    .map((r) => path.resolve(/*turbopackIgnore: true*/ carpeta, r))
    .filter((abs) => abs.startsWith(path.resolve(/*turbopackIgnore: true*/ carpeta) + path.sep));
  if (!files.length) return;
  void (async () => {
    for (const abs of files) {
      const origen: ClaudeAudioOrigin = /descarg|download|internet|web/i.test(path.relative(carpeta, abs)) ? 'descargado' : 'creado';
      await addClaudeAudio(abs, { origen }).catch((err) => console.warn('[audio] No se pudo guardar en la biblioteca:', err instanceof Error ? err.message : err));
    }
  })();
}
