import fs from 'fs/promises';
import fsSync from 'fs';
import path from 'path';
import crypto from 'crypto';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { getStorageBasePath } from '@/lib/storage/project-storage';
import { EditError, editFile } from './edit-store';
import { ffmpeg, filterScriptArgs, probeVideo, type VideoInfo } from './media';
import type { EditPart, EditProject } from './types';

/**
 * Varios videos en una misma edición (pedido del dueño 2026-12-18: «si hay muchos videos que hay
 * que unir»). Cada video se sube por separado a una carpeta temporal (`_subidas`), y al crear la
 * edición se mueven a `<edición>/partes/`. Antes de transcribir, el runner los une EN ORDEN en un
 * solo `original.mp4` (mismo encuadre, 30 fps, audio 48 kHz estéreo): así todo lo demás
 * (transcripción, cortes, render, Claude) trabaja igual que con un solo video, y `p.partes` dice
 * dónde empieza y termina cada parte dentro del original.
 */

export const MAX_PARTS = 20;
const UPLOAD_ID = /^[a-f0-9]{24}$/;
const STALE_MS = 24 * 60 * 60 * 1000;

async function uploadsDir(): Promise<string> {
  const dir = path.join(/*turbopackIgnore: true*/ await getStorageBasePath(), 'Generados', 'Ediciones', '_subidas');
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

export interface UploadedPart extends VideoInfo {
  id: string;
  nombre: string;
}

/** Guarda un video subido (flujo) a la espera de crear la edición. Borra las subidas de hace más de un día. */
export async function saveUploadedPart(nombre: string, ext: string, body: ReadableStream<Uint8Array>): Promise<UploadedPart> {
  const dir = await uploadsDir();
  void cleanupStale(dir);
  const id = crypto.randomBytes(12).toString('hex');
  const dest = path.join(/*turbopackIgnore: true*/ dir, `${id}${ext}`);
  try {
    await pipeline(Readable.fromWeb(body as unknown as import('stream/web').ReadableStream), fsSync.createWriteStream(dest));
    const info = await probeVideo(dest);
    if (!info.tieneVideo) throw new EditError(`«${nombre}» no parece un video válido (no tiene imagen).`);
    if (info.duracion < 0.5) throw new EditError(`«${nombre}» es demasiado corto o está dañado.`);
    return { id, nombre, ...info };
  } catch (err) {
    await fs.rm(dest, { force: true }).catch(() => undefined);
    throw err;
  }
}

/** Ruta de una subida pendiente (o null si ya no existe). */
export async function uploadedPartPath(id: string): Promise<string | null> {
  if (!UPLOAD_ID.test(id)) return null;
  const dir = await uploadsDir();
  const hit = (await fs.readdir(dir).catch(() => [] as string[])).find((f) => f.startsWith(`${id}.`));
  return hit ? path.join(/*turbopackIgnore: true*/ dir, hit) : null;
}

export async function deleteUploadedPart(id: string): Promise<void> {
  const file = await uploadedPartPath(id);
  if (file) await fs.rm(file, { force: true }).catch(() => undefined);
}

async function cleanupStale(dir: string) {
  try {
    for (const f of await fs.readdir(dir)) {
      const full = path.join(/*turbopackIgnore: true*/ dir, f);
      const st = await fs.stat(full).catch(() => null);
      if (st && Date.now() - st.mtimeMs > STALE_MS) await fs.rm(full, { force: true }).catch(() => undefined);
    }
  } catch {
    // limpieza opcional
  }
}

/** Archivo de una parte dentro de `<edición>/partes/`. */
export function partFile(p: Pick<EditProject, 'carpeta'>, archivo: string): string {
  return path.join(/*turbopackIgnore: true*/ p.carpeta, 'partes', path.basename(archivo));
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/**
 * Encuadre común: el del primer video (la persona elige el orden), con el lado largo como mucho a
 * 1920 px si las partes tienen tamaños distintos (no se reescala si todas son iguales).
 */
export function canvasFor(parts: Array<{ ancho: number; alto: number }>): { ancho: number; alto: number } {
  const first = parts[0];
  const same = parts.every((x) => x.ancho === first.ancho && x.alto === first.alto);
  let { ancho, alto } = first;
  const long = Math.max(ancho, alto);
  if (!same && long > 1920) {
    const k = 1920 / long;
    ancho *= k;
    alto *= k;
  }
  return { ancho: even(ancho), alto: even(alto) };
}

/** Tiempos de cada parte dentro del original unido. */
export function placeParts<T extends { duracion: number }>(parts: T[]): Array<T & { inicio: number; fin: number }> {
  let t = 0;
  return parts.map((x) => {
    const r = { ...x, inicio: Number(t.toFixed(3)), fin: Number((t + x.duracion).toFixed(3)) };
    t += x.duracion;
    return r;
  });
}

/**
 * Une las partes en `original.mp4`. Cada video se encuadra llenando el lienzo (como hace el render
 * con el formato final), a 30 fps; las partes sin audio llevan silencio.
 */
export async function joinParts(p: EditProject, onProgress?: (pct: number) => void): Promise<{ duracion: number; partes: EditPart[] }> {
  const parts = p.partes ?? [];
  if (parts.length < 2) throw new Error('No hay varias partes que unir.');
  const { ancho: W, alto: H } = p.original;
  const args: string[] = ['-y', '-hide_banner'];
  const chains: string[] = [];
  let inputs = 0;
  const pieces: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const d = part.duracion.toFixed(3);
    args.push('-i', partFile(p, part.archivo));
    const vi = inputs++;
    chains.push(
      `[${vi}:v:0]trim=0:${d},setpts=PTS-STARTPTS,scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,fps=30,format=yuv420p[v${i}]`
    );
    if (part.tieneAudio) {
      chains.push(`[${vi}:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=0:${d},asetpts=PTS-STARTPTS,apad=whole_dur=${d}[a${i}]`);
    } else {
      chains.push(`anullsrc=r=48000:cl=stereo,atrim=0:${d},aformat=sample_fmts=fltp:channel_layouts=stereo[a${i}]`);
    }
    pieces.push(`[v${i}][a${i}]`);
  }
  chains.push(`${pieces.join('')}concat=n=${parts.length}:v=1:a=1[vout][aout]`);
  const script = editFile(p, 'unir-partes.txt');
  await fs.writeFile(script, chains.join(';\n'));
  const out = editFile(p, 'original.mp4');
  const tmp = editFile(p, 'original-uniendo.mp4');
  const total = parts.reduce((s, x) => s + x.duracion, 0);
  try {
    await ffmpeg({
      args: [
        ...args,
        ...(await filterScriptArgs(script)),
        '-map', '[vout]', '-map', '[aout]',
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '256k', '-ar', '48000',
        '-movflags', '+faststart',
        tmp,
      ],
      cwd: p.carpeta,
      totalSeconds: total,
      onProgress,
      timeoutMs: 90 * 60 * 1000,
    });
    await fs.rename(tmp, out);
  } finally {
    await fs.rm(tmp, { force: true }).catch(() => undefined);
    await fs.rm(script, { force: true }).catch(() => undefined);
  }
  // Duración real de cada parte tal como quedó (trim a 30 fps puede mover algún milisegundo)
  const info = await probeVideo(out);
  const k = total > 0 && info.duracion > 0 ? info.duracion / total : 1;
  const partes = placeParts(parts.map((x) => ({ ...x, duracion: Number((x.duracion * k).toFixed(3)) })));
  return { duracion: info.duracion, partes };
}

/** Línea para Claude y para el análisis: qué parte es cada tramo del original. */
export function partsSummary(p: Pick<EditProject, 'partes'>): string {
  if (!p.partes?.length) return '';
  const clock = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
  return p.partes.map((x, i) => `${i + 1}. «${x.nombre}» ${clock(x.inicio)}–${clock(x.fin)} (${x.duracion.toFixed(1)} s${x.tieneAudio ? '' : ', sin audio'})`).join('\n');
}

/** Segundos del original donde empieza cada parte (menos la primera). */
export function partBoundaries(p: Pick<EditProject, 'partes'>): number[] {
  return (p.partes ?? []).slice(1).map((x) => x.inicio);
}
