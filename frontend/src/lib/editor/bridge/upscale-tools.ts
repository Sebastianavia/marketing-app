import fs from 'fs/promises';
import path from 'path';
import { spawn } from 'child_process';
import { z } from 'zod';
import { errorMessage } from '@/lib/errors';
import { formatSize } from '@/config/editor-looks';
import { probeMedia, resolveFfmpegPath, runFfmpeg } from '@/lib/video/ffmpeg';
import { heavy } from '../heavy-queue';
import { probeVideo } from '../media';
import { findRealEsrgan, installRealEsrgan, realEsrganModels, testRealEsrgan } from '../realesrgan';
import { getEdit, logActivity, updateEdit } from '../edit-store';
import { BridgeToolError, bridgeTool, resolveEditFile, type EditorBridgeTool } from './shared';

function runBin(bin: string, args: string[], timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { windowsHide: true });
    let err = '';
    child.stderr.on('data', (d) => (err = (err + d.toString()).slice(-4000)));
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`${path.basename(bin)} falló (código ${code}): ${err.split('\n').filter(Boolean).slice(-3).join(' ')}`));
    });
  });
}

async function videoFps(file: string): Promise<number> {
  const stderr = await runFfmpeg(['-hide_banner', '-i', file, '-f', 'null', '-t', '0.01', '-']).catch((e) => String(e));
  const m = /(\d+(?:\.\d+)?)\s*fps/.exec(stderr);
  return m ? Number(m[1]) : 30;
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
type ScaleMethod = 'rapido' | 'ia' | 'ia_maxima';

async function scaleVideo(
  src: string,
  info: { ancho: number; alto: number; tieneAudio: boolean },
  W: number,
  H: number,
  metodo: ScaleMethod,
  out: string,
  workParent: string,
  esrgan: string | null
) {
  if (metodo === 'rapido') {
    await runFfmpeg(
      [
        '-y', '-i', src,
        '-vf', `hqdn3d=1.5:1.5:6:6,scale=${W}:${H}:flags=lanczos,unsharp=5:5:0.7:3:3:0.0,setsar=1`,
        '-c:v', 'libx264', '-preset', 'slow', '-crf', '17', '-pix_fmt', 'yuv420p',
        ...(info.tieneAudio ? ['-c:a', 'copy'] : []), '-movflags', '+faststart', out,
      ],
      30 * 60_000
    );
    return;
  }
  const work = await fs.mkdtemp(path.join(/*turbopackIgnore: true*/ workParent, '_escalar-'));
  try {
    const inDir = path.join(/*turbopackIgnore: true*/ work, 'in');
    const outDir = path.join(/*turbopackIgnore: true*/ work, 'out');
    await fs.mkdir(inDir);
    await fs.mkdir(outDir);
    const fps = await videoFps(src);
    await runFfmpeg(['-y', '-i', src, '-fps_mode', 'passthrough', path.join(/*turbopackIgnore: true*/ inDir, '%06d.png')], 30 * 60_000);
    const model = metodo === 'ia_maxima' ? 'realesrgan-x4plus' : 'realesr-animevideov3';
    const scale = metodo === 'ia_maxima' ? 4 : Math.min(4, Math.max(2, Math.ceil(H / info.alto)));
    const models = realEsrganModels(esrgan!);
    await runBin(esrgan!, ['-i', inDir, '-o', outDir, '-n', model, '-s', String(scale), '-f', 'png', ...(models ? ['-m', models] : [])], 180 * 60_000);
    await runFfmpeg(
      [
        '-y', '-framerate', String(fps), '-i', path.join(/*turbopackIgnore: true*/ outDir, '%06d.png'), '-i', src,
        '-map', '0:v:0', ...(info.tieneAudio ? ['-map', '1:a:0?', '-c:a', 'copy'] : []),
        '-vf', `scale=${W}:${H}:flags=lanczos,setsar=1`,
        '-c:v', 'libx264', '-preset', 'slow', '-crf', '17', '-pix_fmt', 'yuv420p', '-shortest', '-movflags', '+faststart', out,
      ],
      30 * 60_000
    );
  } finally {
    await fs.rm(work, { recursive: true, force: true }).catch(() => {});
  }
}

async function blurScore(file: string, W: number, H: number, at: number): Promise<number | null> {
  const stderr = await runFfmpeg(['-hide_banner', '-ss', at.toFixed(2), '-i', file, '-t', '1', '-vf', `scale=${W}:${H},blurdetect`, '-f', 'null', '-']).catch(() => '');
  const m = /blur mean:\s*([\d.]+)/i.exec(stderr);
  return m ? Number(Number(m[1]).toFixed(3)) : null;
}

const escalarVideo = bridgeTool({
  name: 'escalar_video',
  description: 'Sube la resolución de un video EN ESTE PC, gratis (FFmpeg rápido o Real-ESRGAN). Conserva el audio. $0.',
  schema: z.object({
    video: z.string(),
    alto: z.number().int().min(480).max(3840).optional(),
    metodo: z.enum(['auto', 'rapido', 'ia', 'ia_maxima']).default('auto'),
    comparar: z.boolean().default(false),
  }),
  run: async (editId, input) => {
    const p = await getEdit(editId);
    const src = await resolveEditFile(p, input.video);
    const info = await probeVideo(src);
    if (!info.ancho || !info.alto) throw new BridgeToolError('No pude leer el tamaño del video.');
    const finalH = formatSize(p.perfil.formato).height;
    const H = even(input.alto ?? finalH);
    const W = even((info.ancho / info.alto) * H);
    const claudeDir = path.join(/*turbopackIgnore: true*/ p.carpeta, 'claude');
    await fs.mkdir(claudeDir, { recursive: true });

    let esrgan = findRealEsrgan();
    let aviso: string | undefined;
    if (!esrgan && (input.metodo === 'ia' || input.metodo === 'ia_maxima' || input.comparar)) {
      try {
        esrgan = await installRealEsrgan();
        const fallo = await testRealEsrgan(esrgan, claudeDir, resolveFfmpegPath());
        if (fallo) {
          aviso = `Real-ESRGAN no funciona en este PC (${fallo}); se usó FFmpeg.`;
          esrgan = null;
        }
      } catch (err) {
        aviso = `No se pudo instalar Real-ESRGAN (${errorMessage(err)}); se usó FFmpeg.`;
        esrgan = null;
      }
    }
    if ((input.metodo === 'ia' || input.metodo === 'ia_maxima') && !esrgan) throw new BridgeToolError(aviso ?? 'Real-ESRGAN no está disponible: usa metodo "rapido".');
    const base = path.parse(src).name.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 50);
    const t0 = Date.now();

    if (!input.comparar) {
      const metodo: ScaleMethod = input.metodo === 'auto' ? 'rapido' : input.metodo;
      const name = `${base}-escalado-${metodo}-${H}p.mp4`;
      await heavy(`escalar video ${p.titulo}`, () => scaleVideo(src, info, W, H, metodo, path.join(/*turbopackIgnore: true*/ claudeDir, name), claudeDir, esrgan));
      const nombre = metodo === 'ia_maxima' ? 'Real-ESRGAN fotos' : metodo === 'ia' ? 'Real-ESRGAN animación' : 'FFmpeg';
      await updateEdit(editId, (q) => logActivity(q, `Claude escaló ${path.basename(src)} a ${W}×${H} (${nombre}).`));
      return {
        video: `claude/${name}`,
        metodo: nombre,
        de: `${info.ancho}×${info.alto}`,
        a: `${W}×${H}`,
        segundos: Number(((Date.now() - t0) / 1000).toFixed(1)),
        ...(aviso ? { aviso } : {}),
      };
    }

    const H720 = even(Math.min(H, 1280));
    const W720 = even((info.ancho / info.alto) * H720);
    const candidates: Array<{ etiqueta: string; metodo: ScaleMethod; W: number; H: number; file: string }> = [
      { etiqueta: `rápido ${W720}×${H720}`, metodo: 'rapido', W: W720, H: H720, file: `${base}-escalado-rapido-${H720}p.mp4` },
    ];
    if (H !== H720) candidates.push({ etiqueta: `rápido ${W}×${H}`, metodo: 'rapido', W, H, file: `${base}-escalado-rapido-${H}p.mp4` });
    if (esrgan) candidates.push({ etiqueta: `IA animación ${W}×${H}`, metodo: 'ia', W, H, file: `${base}-escalado-ia-${H}p.mp4` });
    const dur = (await probeMedia(src)).duration ?? 1;
    const at = Math.max(0, dur / 2);
    const results: Array<{ etiqueta: string; video: string; desenfoque: number | null; segundos: number }> = [];
    const sheet = `comparacion-escalado-${Date.now()}.jpg`;
    await heavy(`comparar escalado ${p.titulo}`, async () => {
      for (const c of candidates) {
        const t = Date.now();
        await scaleVideo(src, info, c.W, c.H, c.metodo, path.join(/*turbopackIgnore: true*/ claudeDir, c.file), claudeDir, esrgan);
        results.push({ etiqueta: c.etiqueta, video: `claude/${c.file}`, desenfoque: await blurScore(path.join(/*turbopackIgnore: true*/ claudeDir, c.file), W, H, at), segundos: Number(((Date.now() - t) / 1000).toFixed(1)) });
      }
      const cw = even(W * 0.5);
      const cx = even(W * 0.25);
      const cy = even(H * 0.18);
      const args: string[] = ['-y'];
      for (const c of candidates) args.push('-ss', at.toFixed(2), '-i', path.join(/*turbopackIgnore: true*/ claudeDir, c.file));
      const parts = candidates.map((_, k) => `[${k}:v]scale=${W}:${H}:flags=lanczos,crop=${cw}:${cw}:${cx}:${cy}[c${k}]`);
      const stack = candidates.length > 1 ? `${candidates.map((_, k) => `[c${k}]`).join('')}hstack=inputs=${candidates.length}[o]` : '[c0]null[o]';
      args.push('-filter_complex', [...parts, stack].join(';'), '-map', '[o]', '-frames:v', '1', '-q:v', '3', path.join(/*turbopackIgnore: true*/ claudeDir, sheet));
      await runFfmpeg(args);
    });
    await updateEdit(editId, (q) => logActivity(q, `Claude comparó ${candidates.length} escalados de ${path.basename(src)}.`));
    return {
      de: `${info.ancho}×${info.alto}`,
      versiones: results,
      hoja: `claude/${sheet}`,
      orden: candidates.map((c) => c.etiqueta).join(' | '),
      como: 'Mira la hoja con Read (izquierda → derecha en ese orden) y elige; desenfoque más bajo = más nítido, pero manda lo que se ve (piel natural, sin artefactos).',
      ...(aviso ? { aviso } : {}),
    };
  },
});

export const BRIDGE_UPSCALE_TOOLS: EditorBridgeTool[] = [escalarVideo];
