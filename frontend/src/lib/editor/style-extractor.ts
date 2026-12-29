import fs from 'fs/promises';
import { assertScope, type Ambito } from './shared-doc';
import fsSync from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { z } from 'zod';
import { orchestrateObject } from '@/lib/ai/orchestrator';
import { getGeminiKeyPool } from '@/lib/ai/gemini-pool';
import { makeTempDir } from '@/lib/video/ffmpeg';
import { ffmpeg, probeVideo } from './media';
import { measureLoudness } from './audio-metrics';
import { buildContactSheet } from './contact-sheet';
import { detectBeats } from './beats';
import {
  EditingStyleError,
  EditingStyleStudySchema,
  saveEditingStyle,
  type EditingStyle,
  type EditingStyleTechnicalMetrics,
} from './editing-styles';

/**
 * Extractor de Estilos de Edición:
 * 1. Recibe un archivo local subido (MP4/MOV/WEBM...) o un enlace (Instagram, TikTok, YouTube Shorts, MP4 directo).
 * 2. Analiza técnicamente el video con FFmpeg: duración, resolución, cortes de escena, silencios, volumen (LUFS), BPM y 8 fotogramas clave (incluyendo los primeros 3 s del hook).
 * 3. Envía los fotogramas + telemetría real a la IA (`orchestrateObject`) para producir un estudio estructurado JSON.
 * 4. Guarda el estilo en la biblioteca reutilizable y borra todos los archivos temporales.
 */

const MAX_UPLOAD_BYTES = 250 * 1024 * 1024;
const ALLOWED_EXT = new Set(['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.avi']);

const ExtractedStyleSchema = z.object({
  name: z.string().describe('Nombre corto y memorable del estilo (2 a 4 palabras, en español)'),
  description: z.string().describe('Resumen claro de 1-2 frases que capture la esencia visual y narrativa del estilo'),
  study: EditingStyleStudySchema,
});

function runCommand(bin: string, args: string[], timeoutMs = 120_000): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { windowsHide: true });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`El comando "${bin}" tardó demasiado.`));
    }, timeoutMs);
    child.stdout.on('data', (d: Buffer) => {
      stdout = (stdout + d.toString()).slice(-16000);
    });
    child.stderr.on('data', (d: Buffer) => {
      stderr = (stderr + d.toString()).slice(-16000);
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

let cachedYtDlp: { checkedAt: number; cmd: { bin: string; prefix: string[] } | null } | null = null;

/** Detecta si `yt-dlp` está disponible en PATH o como módulo Python (`python -m yt_dlp`). */
export async function resolveYtDlp(): Promise<{ bin: string; prefix: string[] } | null> {
  if (cachedYtDlp && Date.now() - cachedYtDlp.checkedAt < 60_000) return cachedYtDlp.cmd;
  const candidates: Array<{ bin: string; prefix: string[] }> = [
    { bin: 'yt-dlp', prefix: [] },
    { bin: 'yt-dlp.exe', prefix: [] },
    { bin: 'python', prefix: ['-m', 'yt_dlp'] },
    { bin: 'python3', prefix: ['-m', 'yt_dlp'] },
  ];
  for (const c of candidates) {
    try {
      const r = await runCommand(c.bin, [...c.prefix, '--version'], 8_000);
      if (r.code === 0 && r.stdout.trim()) {
        cachedYtDlp = { checkedAt: Date.now(), cmd: c };
        return c;
      }
    } catch {
      /* probar siguiente */
    }
  }
  cachedYtDlp = { checkedAt: Date.now(), cmd: null };
  return null;
}

/** Valida URL segura (solo http/https públicos, sin hosts locales/privados para prevenir SSRF). */
function validatePublicUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new EditingStyleError('El enlace no tiene un formato de URL válido.');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new EditingStyleError('Solo se admiten enlaces http:// o https://.');
  }
  const host = u.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '::1' ||
    host.endsWith('.local') ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
  ) {
    throw new EditingStyleError('No se permiten enlaces a direcciones locales o privadas.');
  }
  return u;
}

/** Descarga un video desde un enlace directo o vía `yt-dlp` (Instagram, TikTok, YouTube Shorts…). */
async function downloadVideoFromUrl(rawUrl: string, dir: string): Promise<string> {
  const url = validatePublicUrl(rawUrl);
  const outMp4 = path.join(/*turbopackIgnore: true*/ dir, 'ref.mp4');

  // 1) Si parece enlace directo a archivo de video, descargar directo con fetch (sin depender de yt-dlp)
  const looksDirect = /\.(mp4|mov|m4v|webm)(\?|$)/i.test(url.pathname);
  if (looksDirect) {
    const res = await fetch(url.toString(), { redirect: 'follow', signal: AbortSignal.timeout(45_000) });
    if (res.ok && (res.headers.get('content-type') ?? '').startsWith('video/')) {
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > MAX_UPLOAD_BYTES) throw new EditingStyleError('El video supera el límite de 250 MB.');
      if (buf.length > 10_000) {
        await fs.writeFile(outMp4, buf);
        return outMp4;
      }
    }
  }

  // 2) Plataformas sociales (Instagram Reel/Post, TikTok, YouTube Shorts…) con yt-dlp
  const ytdlp = await resolveYtDlp();
  if (!ytdlp) {
    throw new EditingStyleError(
      'Para descargar enlaces de Instagram, TikTok o YouTube hace falta instalar `yt-dlp` en este PC (en PowerShell: `winget install yt-dlp.yt-dlp` o `pip install yt-dlp`). Mientras tanto puedes descargar el MP4 y subirlo desde la pestaña «Subir video».',
      422
    );
  }

  const template = path.join(/*turbopackIgnore: true*/ dir, 'ref.%(ext)s');
  const args = [
    ...ytdlp.prefix,
    '--no-playlist',
    '--no-warnings',
    '--socket-timeout',
    '25',
    '--max-filesize',
    '200M',
    '-f',
    'bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/b',
    '--merge-output-format',
    'mp4',
    '-o',
    template,
    url.toString(),
  ];

  const r = await runCommand(ytdlp.bin, args, 120_000);
  if (r.code !== 0) {
    const hint = r.stderr.split('\n').filter(Boolean).slice(-3).join(' ').trim();
    throw new EditingStyleError(
      `No se pudo descargar el video desde ese enlace (${hint || 'verifica que sea público'}). Si la publicación requiere inicio de sesión, descárgala y súbela como archivo.`,
      422
    );
  }

  const files = await fs.readdir(dir);
  const downloaded = files.find((f) => f.startsWith('ref.') && ALLOWED_EXT.has(path.extname(f).toLowerCase()));
  if (!downloaded) throw new EditingStyleError('yt-dlp terminó pero no generó un archivo de video legible.', 422);
  return path.join(/*turbopackIgnore: true*/ dir, downloaded);
}

/** Detecta cortes de escena con FFmpeg sobre los primeros 90 s (rápido y sin bloquear). */
async function detectSceneCuts(videoPath: string, durationSec: number): Promise<number[]> {
  const sampleDur = Math.min(90, Math.max(1, durationSec));
  try {
    const stderr = await ffmpeg({
      args: [
        '-hide_banner',
        '-t',
        String(sampleDur),
        '-i',
        videoPath,
        '-vf',
        "scale='min(320,iw)':-2,select='gt(scene,0.28)',showinfo",
        '-f',
        'null',
        '-',
      ],
      timeoutMs: 60_000,
    });
    const times: number[] = [];
    const re = /pts_time:(\d+(?:\.\d+)?)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(stderr))) {
      const t = Number(m[1]);
      if (Number.isFinite(t) && (times.length === 0 || t - times[times.length - 1] >= 0.35)) {
        times.push(Number(t.toFixed(2)));
      }
    }
    return times;
  } catch {
    return [];
  }
}

/** Cuenta silencios/pausas dramáticas en el audio. */
async function detectSilences(videoPath: string, durationSec: number): Promise<number> {
  const sampleDur = Math.min(90, Math.max(1, durationSec));
  try {
    const stderr = await ffmpeg({
      args: ['-hide_banner', '-t', String(sampleDur), '-i', videoPath, '-af', 'silencedetect=noise=-32dB:d=0.35', '-f', 'null', '-'],
      timeoutMs: 45_000,
    });
    return (stderr.match(/silence_end:/g) ?? []).length;
  } catch {
    return 0;
  }
}

/** Extrae hasta 8 fotogramas clave (priorizando los primeros 3 s para estudiar el hook + desarrollo + cierre). */
async function extractKeyFrames(
  videoPath: string,
  durationSec: number,
  dir: string
): Promise<Array<{ timeSec: number; data: Uint8Array; mediaType: string; filename: string }>> {
  const d = Math.max(1, durationSec);
  const rawTargets =
    d <= 6
      ? [0.2, d * 0.25, d * 0.5, d * 0.75, Math.max(0.4, d - 0.3)]
      : [0.3, 1.4, 2.8, d * 0.22, d * 0.42, d * 0.62, d * 0.8, Math.max(0.5, d - 0.7)];
  const uniqueTimes = [...new Set(rawTargets.map((t) => Math.max(0, Math.min(d - 0.1, Number(t.toFixed(2))))))].slice(0, 8);

  const frames: Array<{ timeSec: number; data: Uint8Array; mediaType: string; filename: string }> = [];
  for (const [idx, t] of uniqueTimes.entries()) {
    const out = path.join(/*turbopackIgnore: true*/ dir, `frame-${idx + 1}.jpg`);
    try {
      await ffmpeg({
        args: ['-y', '-hide_banner', '-ss', String(t), '-i', videoPath, '-frames:v', '1', '-vf', "scale='min(640,iw)':-2", '-q:v', '4', out],
        timeoutMs: 25_000,
      });
      if (fsSync.existsSync(out)) {
        frames.push({
          timeSec: t,
          data: new Uint8Array(await fs.readFile(out)),
          mediaType: 'image/jpeg',
          filename: `frame-${idx + 1}-${t.toFixed(1)}s.jpg`,
        });
      }
    } catch {
      /* omitir fotograma fallido */
    }
  }
  return frames;
}

/**
 * Ejecuta el estudio completo de un video de referencia (archivo o URL) y guarda el estilo en la biblioteca.
 */
export async function extractEditingStyle(input: {
  file?: { name: string; bytes: Buffer };
  url?: string;
  customName?: string;
  brandId?: string;
  /** Dónde guardarlo: solo este PC o compartido en la nube. */
  ambito?: Ambito;
}): Promise<EditingStyle> {
  // Antes de gastar tiempo extrayendo: la nube debe estar disponible si se pidió
  if (input.ambito) assertScope(input.ambito);
  if (!input.file && !input.url?.trim()) {
    throw new EditingStyleError('Proporciona un archivo de video o pega un enlace para extraer el estilo.');
  }

  const dir = await makeTempDir('lulo-style-');
  try {
    let videoPath: string;
    let source: EditingStyle['source'];

    if (input.file) {
      if (!input.file.bytes.length) throw new EditingStyleError('El archivo de video está vacío.');
      if (input.file.bytes.length > MAX_UPLOAD_BYTES) throw new EditingStyleError('El video supera el tamaño máximo permitido (250 MB).');
      const ext = path.extname(input.file.name).toLowerCase() || '.mp4';
      if (!ALLOWED_EXT.has(ext)) {
        throw new EditingStyleError(`Formato no admitido (${ext}). Usa MP4, MOV, WEBM o MKV.`);
      }
      videoPath = path.join(/*turbopackIgnore: true*/ dir, `upload${ext}`);
      await fs.writeFile(videoPath, input.file.bytes);
      source = { type: 'file', reference: input.file.name.slice(0, 140) };
    } else {
      const cleanUrl = input.url!.trim();
      videoPath = await downloadVideoFromUrl(cleanUrl, dir);
      source = { type: 'url', reference: cleanUrl.slice(0, 400) };
    }

    const info = await probeVideo(videoPath);
    if (!info.tieneVideo || info.duracion < 0.5) {
      throw new EditingStyleError('No se pudo leer el video de referencia (sin pista de imagen o demasiado corto).');
    }

    // Análisis técnico en paralelo con FFmpeg (cortes, silencios, hoja de contacto 4×2, audio)
    const sheetPath = path.join(/*turbopackIgnore: true*/ dir, 'style-contact-sheet.jpg');
    const [cutTimes, silenceCount, sheetResult, loudness, beats] = await Promise.all([
      detectSceneCuts(videoPath, info.duracion),
      info.tieneAudio ? detectSilences(videoPath, info.duracion) : Promise.resolve(0),
      buildContactSheet(videoPath, sheetPath, { cols: 4, rows: 2, cellWidth: 280, maxDurationSec: Math.min(90, info.duracion) }).catch(() => null),
      info.tieneAudio ? measureLoudness(videoPath, 90).catch(() => null) : Promise.resolve(null),
      info.tieneAudio ? detectBeats(videoPath, 0, Math.min(45, info.duracion)).catch(() => null) : Promise.resolve(null),
    ]);

    let filesToSend: Array<{ data: Uint8Array; mediaType: string; filename: string }>;
    let framesSummary: string;
    let framesAnalyzed: number;

    if (sheetResult && fsSync.existsSync(sheetResult.filePath)) {
      filesToSend = [
        {
          data: new Uint8Array(await fs.readFile(sheetResult.filePath)),
          mediaType: 'image/jpeg',
          filename: 'style-contact-sheet-4x2.jpg',
        },
      ];
      framesAnalyzed = sheetResult.totalFrames;
      framesSummary = `Hoja de contacto 4×2 (${sheetResult.totalFrames} momentos en 1 imagen, orden izquierda→derecha, arriba→abajo) en segundos aproximados: ${sheetResult.timestamps.map((t) => `${t}s`).join(', ')}`;
    } else {
      const frames = await extractKeyFrames(videoPath, info.duracion, dir);
      if (!frames.length) {
        throw new EditingStyleError('FFmpeg no pudo extraer fotogramas del video de referencia.');
      }
      filesToSend = frames.map((f) => ({ data: f.data, mediaType: f.mediaType, filename: f.filename }));
      framesAnalyzed = frames.length;
      framesSummary = `Fotogramas adjuntos (${frames.length}) en segundos: ${frames.map((f) => `${f.timeSec}s`).join(', ')}`;
    }

    const analyzedSec = Math.min(90, info.duracion);
    const cutCount = cutTimes.length;
    const avgCutSec = Number((analyzedSec / Math.max(1, cutCount + 1)).toFixed(2));
    const avgLoudnessLufs = loudness?.lufs != null && Number.isFinite(loudness.lufs) ? Number(loudness.lufs.toFixed(1)) : null;
    const beatBpm = beats?.bpm && Number.isFinite(beats.bpm) ? Math.round(beats.bpm) : null;

    const metrics: EditingStyleTechnicalMetrics = {
      durationSec: Number(info.duracion.toFixed(1)),
      width: info.ancho,
      height: info.alto,
      cutCount,
      avgCutSec,
      avgLoudnessLufs,
      silenceCount,
      beatBpm,
      framesAnalyzed,
    };

    const telemetryText = [
      `Fuente: ${source.type === 'url' ? `Enlace (${source.reference})` : `Archivo (${source.reference})`}`,
      `Resolución: ${info.ancho}x${info.alto} · Duración total: ${metrics.durationSec}s · Audio: ${info.tieneAudio ? 'sí' : 'no'}`,
      `Cortes detectados en los primeros ${analyzedSec.toFixed(0)}s: ${cutCount} cortes → duración media de plano: ~${avgCutSec}s`,
      cutTimes.length ? `Tiempos de corte (s): ${cutTimes.slice(0, 25).join(', ')}` : 'Pocas o ninguna transición brusca detectada (plano continuo o cortes sutiles).',
      `Silencios/pausas detectadas (>0.35s): ${silenceCount}`,
      avgLoudnessLufs !== null ? `Volumen medio medido: ${avgLoudnessLufs} LUFS` : 'Volumen no medido',
      beatBpm !== null ? `Pulso/BPM estimado del audio: ~${beatBpm} BPM` : 'Sin pulso musical fuerte detectado',
      framesSummary,
    ].join('\n');

    const preferredMode = getGeminiKeyPool().length > 0 ? 'free' : undefined;
    const { object } = await orchestrateObject({
      tool: 'video-editor',
      description: 'Edición · extraer estilo de video de referencia',
      mode: preferredMode,
      taskTier: 'fast',
      system:
        'Eres director creativo y editor senior de videos cortos verticales (Reels, TikTok, Shorts). Analizas una hoja de contacto (grilla cronológica) + telemetría real de FFmpeg (cortes, duración media de plano, silencios, volumen LUFS, BPM) de un video de referencia y produces un ESTUDIO TÉCNICO DE CÓMO SE EDITA para replicar su lenguaje en videos de OTROS CLIENTES sin perder la identidad de marca de cada cliente. Enfócate con máximo detalle en: ritmo y cortes, movimientos de cámara/zooms, transiciones, ANIMACIONES y MOTION GRAPHICS (tarjetas, pop-ups, texto detrás de la persona, iconos, subtítulos animados), CAMBIOS DE FONDO (recortes/cutouts, pantalla dividida, cambios de escenario, B-roll/overlays), diseño sonoro (SFX, silencios, música) y estructura del hook en los primeros 3 s. IMPORTANTE: describe la tipografía y el color en términos funcionales/adaptables a la marca del cliente (ej. "texto en color base de la marca con palabra clave en color de acento", "tipografía bold del cliente con sombra suave") y NO impongas la fuente ni los colores propios del video de referencia como obligatorios. Responde siempre en español.',
      prompt: `Analiza CÓMO está editado este video de referencia usando la imagen adjunta y los datos técnicos medidos con FFmpeg:\n\n${telemetryText}\n\nGenera el perfil estructurado completo del estilo enfocado en la técnica de edición (ritmo y cortes, cámara y movimiento, transiciones, animaciones/motion graphics y cambios de fondo/cutouts/B-roll, comportamiento y animación de subtítulos respetando siempre las fuentes y colores del cliente, tratamiento/mood visual, audio/SFX, estructura del hook de los primeros 3 s y 5 a 10 reglas clave accionables sin atar colores ni fuentes de la referencia).`,
      files: filesToSend,
      schema: ExtractedStyleSchema,
      temperature: 0.25,
    });

    return await saveEditingStyle({
      name: input.customName?.trim() || object.name,
      description: object.description,
      brandId: input.brandId,
      ambito: input.ambito,
      source,
      study: object.study,
      metrics,
    });
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
