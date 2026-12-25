import fs from 'fs/promises';
import fsSync from 'fs';
import path from 'path';
import { z } from 'zod';
import { ffmpeg, probeVideo } from './media';
import { orchestrateObject } from '@/lib/ai/orchestrator';
import { getGeminiKeyPool } from '@/lib/ai/gemini-pool';

/**
 * Hoja de contacto (Contact Sheet) y QA visual delegado.
 *
 * En lugar de que Claude lea 15–40 fotogramas sueltos (~30k–50k tokens pegados en `--resume`),
 * FFmpeg genera UNA sola imagen mosaico (p. ej. 4×3 = 12 momentos clave con timestamp) que cuesta
 * ~1,500 tokens y puede además delegarse a Gemini Flash ($0) / Haiku para devolver solo un JSON corto.
 */

export interface ContactSheetOptions {
  cols?: number;
  rows?: number;
  /** Ancho de cada celda en píxeles (default 256 → 4 columnas = 1024 px). */
  cellWidth?: number;
  /** Duración máxima a muestrear (segundos). */
  maxDurationSec?: number;
}

export interface ContactSheetResult {
  filePath: string;
  durationSec: number;
  cols: number;
  rows: number;
  totalFrames: number;
  timestamps: number[];
}

/** Genera una única imagen mosaico (Contact Sheet) del video con marcas de tiempo. */
export async function buildContactSheet(
  videoPath: string,
  outPath: string,
  opts: ContactSheetOptions = {}
): Promise<ContactSheetResult> {
  const cols = Math.max(2, Math.min(6, opts.cols ?? 4));
  const rows = Math.max(1, Math.min(5, opts.rows ?? 3));
  const totalFrames = cols * rows;
  const cellWidth = Math.max(160, Math.min(400, opts.cellWidth ?? 256));

  const info = await probeVideo(videoPath);
  const fullDur = Math.max(0.5, info.duracion || 1);
  const sampleDur = opts.maxDurationSec ? Math.min(fullDur, opts.maxDurationSec) : fullDur;
  const fps = Math.max(0.05, totalFrames / sampleDur);

  await fs.mkdir(path.dirname(outPath), { recursive: true });

  const baseScale = `fps=${fps.toFixed(4)},scale=${cellWidth}:-2:force_original_aspect_ratio=decrease`;
  const drawTs = `drawtext=text='%{pts\\:hms}':x=6:y=6:fontsize=16:fontcolor=white:box=1:boxcolor=black@0.65:boxborderw=4`;
  const withTextFilter = `${baseScale},${drawTs},tile=${cols}x${rows}:padding=4:margin=4:color=0x111111`;
  const plainFilter = `${baseScale},tile=${cols}x${rows}:padding=4:margin=4:color=0x111111`;

  const commonPrefix = ['-y', '-hide_banner', '-t', sampleDur.toFixed(2), '-i', videoPath];
  try {
    await ffmpeg({
      args: [...commonPrefix, '-vf', withTextFilter, '-frames:v', '1', '-q:v', '3', outPath],
      timeoutMs: 60_000,
    });
  } catch {
    // Fallback sin drawtext si fontconfig/freetype no encuentra fuente por defecto en el host
    await ffmpeg({
      args: [...commonPrefix, '-vf', plainFilter, '-frames:v', '1', '-q:v', '3', outPath],
      timeoutMs: 60_000,
    });
  }

  if (!fsSync.existsSync(outPath)) {
    throw new Error('FFmpeg no generó la hoja de contacto.');
  }

  const timestamps = Array.from({ length: totalFrames }, (_, i) =>
    Number(Math.min(sampleDur, ((i + 0.5) * sampleDur) / totalFrames).toFixed(1))
  );

  return { filePath: outPath, durationSec: fullDur, cols, rows, totalFrames, timestamps };
}

const VisualIssueSchema = z.object({
  t: z.number().describe('Segundo aproximado donde ocurre el problema'),
  severidad: z.enum(['alta', 'media', 'baja']),
  tipo: z.enum(['subtitulos', 'encuadre', 'graficos', 'ritmo', 'zona_segura', 'color', 'otro']),
  problema: z.string().describe('Qué falla exactamente en ese fotograma'),
  correccion: z.string().describe('Cómo corregirlo de forma concreta'),
});

const VisualQaSchema = z.object({
  puntajeVisual: z.number().min(0).max(100),
  resumen: z.string(),
  problemas: z.array(VisualIssueSchema).max(10),
  puntosFuertes: z.array(z.string()).max(4),
});

export type VisualQaReport = z.infer<typeof VisualQaSchema> & {
  contactSheetPath: string;
  timestamps: number[];
};

/**
 * QA visual delegado: genera 1 Contact Sheet 4×3 y lo evalúa con un modelo rápido/económico
 * (Gemini Flash $0 si hay claves disponibles, o Haiku) para devolver solo un JSON compacto.
 */
export async function reviewDraftVisually(
  videoPath: string,
  outDir: string,
  context: { titulo?: string; formato?: string; enfoque?: string } = {}
): Promise<VisualQaReport> {
  const sheetPath = path.join(/*turbopackIgnore: true*/ outDir, 'hoja-contacto-qa.jpg');
  const sheet = await buildContactSheet(videoPath, sheetPath, { cols: 4, rows: 3, cellWidth: 270 });
  const bytes = new Uint8Array(await fs.readFile(sheet.filePath));
  const preferredMode = getGeminiKeyPool().length > 0 ? 'free' : undefined;

  const { object } = await orchestrateObject({
    tool: 'video-editor-visual-qa',
    description: `QA visual (Contact Sheet) · ${context.titulo ?? path.basename(videoPath)}`,
    mode: preferredMode,
    taskTier: 'fast',
    temperature: 0.2,
    system:
      'Eres un director de control de calidad visual para Reels, TikTok y Shorts. Analiza la hoja de contacto (grilla 4x3 en orden cronológico izquierda→derecha, arriba→abajo) y detecta solo problemas reales y accionables: subtítulos tapando la cara o en zona de botones inferior/derecha, cabeza cortada, gráficos ilegibles/estáticos, texto demasiado pequeño, encuadre repetitivo o problemas de contraste. Sé conciso y directo.',
    prompt: [
      `Video: ${context.titulo ?? 'Borrador'} (${sheet.durationSec.toFixed(1)} s, formato ${context.formato ?? 'vertical 9:16'}).`,
      `Grilla ${sheet.cols}x${sheet.rows}. Segundos aproximados de cada celda en orden: ${sheet.timestamps.map((t, i) => `#${i + 1}=${t}s`).join(', ')}.`,
      context.enfoque ? `Enfoque especial pedido: ${context.enfoque}` : '',
      'Evalúa visualmente la hoja de contacto y devuelve el puntajeVisual (0-100), resumen breve, hasta 10 problemas concretos con segundo aproximado y puntosFuertes.',
    ]
      .filter(Boolean)
      .join('\n'),
    files: [{ data: bytes, mediaType: 'image/jpeg', filename: 'hoja-contacto-qa.jpg' }],
    schema: VisualQaSchema,
  });

  return {
    ...object,
    contactSheetPath: sheet.filePath,
    timestamps: sheet.timestamps,
  };
}
