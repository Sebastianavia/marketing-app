import fs from 'fs/promises';
import fsSync from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { z } from 'zod';
import { errorMessage } from '@/lib/errors';
import { formatSize } from '@/config/editor-looks';
import { apimartVideoCostUSD } from '@/config/seedance-pricing';
import { avatarPhotoFiles, avatarPhotoPath, getAvatar } from '@/lib/avatars/avatar-store';
import { cloudinaryStorageService } from '@/services/storage/cloudinary.service';
import { probeMedia, resolveFfmpegPath, runFfmpeg } from '@/lib/video/ffmpeg';
import { ApiMartClient } from '@/lib/ai/apimart';
import { apimartVideoCostLive } from '@/lib/ai/apimart-pricing';
import { downloadToLibrary } from '@/lib/storage/generated-library';
import { recordUsage } from '@/lib/usage/usage-store';
import { SEEDANCE_MODELS, transformVideoSeedance, validateAndBuildSeedancePayload } from '@/services/faceswap.service';
import type { SeedanceModelId, SeedanceResolution, SeedanceSize, SeedanceTransformInput } from '@/types/faceswap.types';
import { heavy } from '../heavy-queue';
import { probeVideo } from '../media';
import { findRealEsrgan, installRealEsrgan, realEsrganModels, testRealEsrgan } from '../realesrgan';
import { getEdit, logActivity, updateEdit } from '../edit-store';
import type { EditProject } from '../types';
import {
  BridgeToolError,
  EDITOR_TOOL_ID,
  bridgeTool,
  chargeApproval,
  copyIntoClaude,
  photoForUpload,
  resolveEditFile,
  sleep,
  verifyBeforeSpend,
  wrapPaidError,
  type EditorBridgeTool,
} from './shared';

const ClonInput = z.object({
  video: z.string().optional().describe('Video base de la edición o material (1,8–15 s): de él se copian movimiento, cámara y pose.'),
  avatarId: z.string().optional().describe('Avatar guardado cuya cara reemplaza al personaje (usa su portada).'),
  cara: z.string().optional().describe('O una foto de la edición/material con la cara nueva.'),
  objeto: z.string().optional().describe('Foto opcional de un producto/objeto que reemplaza al que sostiene.'),
  extras: z.array(z.string()).max(6).default([]).describe('Más fotos de referencia (ropa, lugar, estilo).'),
  audio: z.string().optional().describe('Audio opcional (≤ 15 s) con la voz nueva; sincroniza la boca.'),
  prompt: z.string().max(3000).optional().describe('Indicaciones extra en inglés (lo que debe cambiar o mantenerse).'),
  modelo: z.enum(['seedance-2.0', 'seedance-2.0-fast', 'seedance-2.0-mini']).default('seedance-2.0-fast'),
  formato: z.enum(['adaptive', '9:16', '16:9', '1:1', '4:3', '3:4', '21:9']).default('adaptive'),
  resolucion: z.enum(['480p', '720p', '1080p', '4k']).default('480p').describe('480p por defecto; luego escalar_video lo sube gratis en este PC.'),
  duracion: z.number().int().min(4).max(15).optional().describe('Segundos del resultado (4–15). Vacío = duración del video base (mín. 4).'),
  generarAudio: z.boolean().default(true),
});

async function clonPlan(p: EditProject, input: z.infer<typeof ClonInput>) {
  if (!input.avatarId && !input.cara && !input.video) throw new BridgeToolError('Indica al menos el `video` base y la cara (`avatarId` o `cara`).');
  let face: string | undefined;
  if (input.avatarId) {
    const a = await getAvatar(input.avatarId).catch(() => null);
    const file = a?.cover ?? a?.photos[0]?.file;
    if (!a || !file) throw new BridgeToolError('Ese avatar no existe o no tiene fotos (mira avatares_y_voces).', 404);
    face = await avatarPhotoPath(a.id, file);
  } else if (input.cara) face = await resolveEditFile(p, input.cara);
  const video = input.video ? await resolveEditFile(p, input.video) : undefined;
  const audio = input.audio ? await resolveEditFile(p, input.audio) : undefined;
  let videoSec: number | undefined;
  if (video) {
    videoSec = (await probeMedia(video)).duration ?? undefined;
    if (!videoSec) throw new BridgeToolError('No pude medir el video base.');
    if (videoSec < 1.8 || videoSec > 15.2) {
      throw new BridgeToolError(`El video base dura ${videoSec.toFixed(1)} s y Seedance acepta 1,8–15 s: recórtalo primero con FFmpeg en claude/.`);
    }
  }
  let audioSec: number | undefined;
  if (audio) {
    audioSec = (await probeMedia(audio)).duration ?? undefined;
    if (audioSec && audioSec > 15) throw new BridgeToolError(`El audio dura ${audioSec.toFixed(1)} s; Seedance acepta hasta 15 s.`);
  }
  const duration = input.duracion ?? Math.min(15, Math.max(4, Math.round(videoSec ?? 5)));
  const spec = SEEDANCE_MODELS.find((m) => m.id === input.modelo)!;
  if (!spec.resolutions.includes(input.resolucion)) throw new BridgeToolError(`${spec.name} solo admite ${spec.resolutions.join(', ')}.`);
  const totalUSD = await apimartVideoCostLive(spec.id, input.resolucion, duration, videoSec ?? 0);
  return { face, video, audio, videoSec, audioSec, duration, spec, totalUSD };
}

const clonacionCosto = bridgeTool({
  name: 'clonacion_costo',
  description: 'Clonación y reemplazo (Seedance 2.0): cuánto costaría reemplazar la persona (y opcionalmente objeto o voz) de un clip corto (1,8–15 s). No gasta. $0.',
  schema: ClonInput,
  run: async (editId, input) => {
    const plan = await clonPlan(await getEdit(editId), input);
    return { modelo: plan.spec.id, segundos: plan.duration, videoBaseSegundos: plan.videoSec, totalUSD: plan.totalUSD };
  },
});

const clonacionVideo = bridgeTool({
  name: 'clonacion_video',
  description: 'Clonación y reemplazo (Seedance 2.0). DE PAGO: necesita aprobacionId aprobado (clonacion_costo → pedir_aprobacion). Guarda el MP4 en `claude/`.',
  schema: ClonInput.extend({ aprobacionId: z.string().min(3) }),
  run: async (editId, input) => {
    const p0 = await getEdit(editId);
    const plan = await clonPlan(p0, input);
    const p = await verifyBeforeSpend(editId, input.aprobacionId, plan.totalUSD);

    const uploaded: { publicId: string; type: 'image' | 'video' }[] = [];
    const upImg = async (file: string) => {
      const pic = await photoForUpload(file);
      const r = await cloudinaryStorageService.uploadImage(pic.buffer, pic.name, 'lulo-studio/portraits');
      uploaded.push({ publicId: r.publicId, type: 'image' });
      return r.publicUrl;
    };
    const cleanup = () => Promise.allSettled(uploaded.map((u) => cloudinaryStorageService.deleteAsset(u.publicId, u.type)));

    try {
      const faceUrl = plan.face ? await upImg(plan.face) : undefined;
      const objectUrl = input.objeto ? await upImg(await resolveEditFile(p, input.objeto)) : undefined;
      const extraUrls: string[] = [];
      for (const e of input.extras) extraUrls.push(await upImg(await resolveEditFile(p, e)));
      let videoUrl: string | undefined;
      if (plan.video) {
        const r = await cloudinaryStorageService.uploadVideo(await fs.readFile(plan.video), path.basename(plan.video), 'lulo-studio/deepswap');
        uploaded.push({ publicId: r.publicId, type: 'video' });
        videoUrl = r.publicUrl;
      }
      let audioUrl: string | undefined;
      if (plan.audio) {
        const r = await cloudinaryStorageService.uploadAudio(await fs.readFile(plan.audio), path.basename(plan.audio), 'lulo-studio/audio');
        uploaded.push({ publicId: r.publicId, type: 'video' });
        audioUrl = r.publicUrl;
      }

      const req: SeedanceTransformInput = {
        videoUrl,
        faceRefUrl: faceUrl,
        objectRefUrl: objectUrl,
        extraImageUrls: extraUrls,
        audioUrl,
        prompt: input.prompt,
        options: {
          model: input.modelo as SeedanceModelId,
          size: input.formato as SeedanceSize,
          resolution: input.resolucion as SeedanceResolution,
          duration: plan.duration,
          generateAudio: input.generarAudio,
          videoDurationSec: plan.videoSec,
          audioDurationSec: plan.audioSec,
          waitForCompletion: true,
          timeoutMs: 15 * 60_000,
          pollIntervalMs: 5_000,
        },
      };
      validateAndBuildSeedancePayload(req);
      const result = await transformVideoSeedance(req);
      if (result.status !== 'completed' || !result.videoUrl) throw new BridgeToolError(`Seedance no terminó: ${result.error ?? result.status}`, 502);

      const saved = await downloadToLibrary(result.videoUrl, 'video', 'mp4', result.taskId);
      const cost = Number((result.costUSD && result.costUSD > 0 ? result.costUSD : plan.totalUSD).toFixed(4));
      await recordUsage({
        tool: EDITOR_TOOL_ID,
        kind: 'video',
        provider: 'apimart',
        model: input.modelo,
        description: `Editor · clonación Seedance (${input.resolucion}, ${input.formato}, ${plan.duration}s) · ${p.titulo}`,
        units: plan.duration,
        unit: 'segundos',
        costUSD: cost,
        estimated: !(result.costUSD && result.costUSD > 0),
        filePath: saved.path,
        jobId: result.taskId,
      });
      await chargeApproval(editId, input.aprobacionId, cost);
      const rel = await copyIntoClaude(p, saved.path, `clonacion-${Date.now()}.mp4`);
      await updateEdit(editId, (q) => {
        logActivity(q, `Claude generó clonación con ${plan.spec.name} (${plan.duration} s, ~$${cost.toFixed(3)}).`);
      });
      return { video: rel, segundos: plan.duration, costoUSD: cost };
    } finally {
      void cleanup();
    }
  },
});

const OMNI_MODEL = 'gemini-omni-flash-preview';
const OMNI_MAX_VIDEO_SEC = 10;
const VIDEO_IA_MODELS = [OMNI_MODEL, 'seedance-2.0', 'seedance-2.0-fast', 'seedance-2.0-mini'] as const;

const VideoIaBase = z.object({
  modelo: z.enum(VIDEO_IA_MODELS).default('seedance-2.0-fast'),
  prompt: z.string().trim().min(3).max(4000),
  video: z.string().optional(),
  desde: z.number().min(0).optional(),
  hasta: z.number().min(0).optional(),
  imagenes: z.array(z.string()).max(16).default([]),
  avatarId: z.string().optional(),
  audio: z.string().optional(),
  duracion: z.number().int().min(4).max(15).optional(),
  formato: z.enum(['adaptive', '9:16', '16:9', '1:1', '4:3', '3:4', '21:9']).default('adaptive'),
  resolucion: z.enum(['480p', '720p', '1080p', '4k']).default('480p'),
  generarAudio: z.boolean().default(true),
  continuarTarea: z.string().optional(),
});
type VideoIaInput = z.infer<typeof VideoIaBase>;

async function videoIaPlan(p: EditProject, input: VideoIaInput) {
  const omni = input.modelo === OMNI_MODEL;
  if (!input.video && !input.imagenes.length && !input.avatarId && !input.continuarTarea && !omni) {
    throw new BridgeToolError('Seedance necesita un `video` o fotos de referencia (`imagenes`/`avatarId`).');
  }
  if (input.continuarTarea && !omni) throw new BridgeToolError('`continuarTarea` solo existe en gemini-omni-flash-preview.');
  if (input.continuarTarea && input.video) throw new BridgeToolError('Omni no acepta `video` y `continuarTarea` a la vez: elige uno.');
  if (omni && input.audio) throw new BridgeToolError('Omni no acepta audio de referencia: usa Seedance o mezcla el audio después con FFmpeg.');

  const video = input.video ? await resolveEditFile(p, input.video) : undefined;
  let videoSec: number | undefined;
  let tramo: { desde: number; hasta: number } | undefined;
  if (video) {
    const total = (await probeMedia(video)).duration ?? 0;
    if (!total) throw new BridgeToolError('No pude medir el video base.');
    const a = Math.max(0, input.desde ?? 0);
    const b = Math.min(total, input.hasta ?? total);
    if (b - a < 1) throw new BridgeToolError(`El tramo ${a.toFixed(2)}–${b.toFixed(2)} s es demasiado corto (mínimo 1 s).`);
    videoSec = b - a;
    if (a > 0.01 || b < total - 0.01) tramo = { desde: a, hasta: b };
    const max = omni ? OMNI_MAX_VIDEO_SEC : 15.2;
    const min = omni ? 1 : 1.8;
    if (videoSec > max || videoSec < min) {
      throw new BridgeToolError(
        `El tramo dura ${videoSec.toFixed(1)} s y ${omni ? 'Omni Flash' : 'Seedance'} acepta ${min}–${max} s: indica \`desde\`/\`hasta\`${omni ? ' (mejor ≤ 3 s)' : ''}.`
      );
    }
  }
  const audio = input.audio ? await resolveEditFile(p, input.audio) : undefined;
  let audioSec: number | undefined;
  if (audio) {
    audioSec = (await probeMedia(audio)).duration ?? undefined;
    if (audioSec && audioSec > 15) throw new BridgeToolError(`El audio dura ${audioSec.toFixed(1)} s; Seedance acepta hasta 15 s.`);
  }
  const maxImgs = omni ? 16 : 9;
  if (input.imagenes.length > maxImgs) throw new BridgeToolError(`${omni ? 'Omni' : 'Seedance'} acepta hasta ${maxImgs} imágenes.`);

  if (omni) {
    const seconds = 10;
    const totalUSD = await apimartVideoCostLive(OMNI_MODEL, '720p', seconds, videoSec ?? 0);
    return { omni, video, videoSec, tramo, audio, audioSec, duration: seconds, resolution: '720p', totalUSD, maxImgs, spec: null };
  }
  const spec = SEEDANCE_MODELS.find((m) => m.id === input.modelo)!;
  if (!spec.resolutions.includes(input.resolucion)) throw new BridgeToolError(`${spec.name} solo admite ${spec.resolutions.join(', ')}.`);
  const duration = input.duracion ?? Math.min(15, Math.max(4, Math.round(videoSec ?? 5)));
  const totalUSD = await apimartVideoCostLive(spec.id, input.resolucion, duration, videoSec ?? 0);
  return { omni, video, videoSec, tramo, audio, audioSec, duration, resolution: input.resolucion as string, totalUSD, maxImgs, spec };
}

const videoIaCosto = bridgeTool({
  name: 'video_ia_costo',
  description: 'Edición y generación con IA sobre un video subido (Gemini Omni Flash preview o Seedance 2.0): calcula costo sin gastar. $0.',
  schema: VideoIaBase,
  run: async (editId, input) => {
    const plan = await videoIaPlan(await getEdit(editId), input);
    return {
      modelo: input.modelo,
      tramoSegundos: plan.videoSec ? Number(plan.videoSec.toFixed(2)) : null,
      segundosPresupuestados: plan.duration,
      totalUSD: plan.totalUSD,
      nota: plan.omni
        ? 'Omni decide la duración (3–10 s) y solo hace 720p: se presupuesta el peor caso (10 s + el video subido) y se cobra el costo real que da Apimart.'
        : `Seedance a ${input.resolucion}: resultado (${plan.duration} s) + video subido (${(plan.videoSec ?? 0).toFixed(1)} s). ${input.resolucion === '480p' ? 'Después súbelo con escalar_video (gratis).' : 'A 480p costaría bastante menos y escalar_video lo sube gratis.'}`,
    };
  },
});

const videoIaFile = (taskId: string) => `video-ia-${taskId.replace(/[^A-Za-z0-9_-]/g, '')}.mp4`;

async function finishVideoIa(
  editId: string,
  p: EditProject,
  aprobacionId: string,
  modelo: string,
  taskId: string,
  st: { videoUrl?: string; costUSD?: number },
  fallback: { resolution: string; outSec?: number; inputSec: number },
  fromVideo: boolean
) {
  const rel = `claude/${videoIaFile(taskId)}`;
  if (fsSync.existsSync(path.join(/*turbopackIgnore: true*/ p.carpeta, rel))) {
    return { video: rel, taskId, modelo, yaDescargado: true };
  }
  const omni = modelo === OMNI_MODEL;
  const spec = omni ? null : SEEDANCE_MODELS.find((m) => m.id === modelo);
  const modelName = omni ? 'Gemini Omni Flash' : spec?.name ?? modelo;
  const saved = await downloadToLibrary(st.videoUrl!, 'video', 'mp4', taskId);
  const realSec = (await probeMedia(saved.path).catch(() => null))?.duration ?? fallback.outSec ?? 10;
  const hasReal = Boolean(st.costUSD && st.costUSD > 0);
  const outSec = omni || !fallback.outSec ? Math.ceil(realSec) : fallback.outSec;
  const cost = Number((hasReal ? st.costUSD! : apimartVideoCostUSD(modelo, fallback.resolution, outSec, fallback.inputSec)).toFixed(4));
  await recordUsage({
    tool: EDITOR_TOOL_ID,
    kind: 'video',
    provider: 'apimart',
    model: modelo,
    description: `Editor · video IA ${fromVideo ? 'sobre video subido' : 'con referencias'} (${modelName}, ${realSec.toFixed(1)}s) · ${p.titulo}`,
    units: Number(realSec.toFixed(2)),
    unit: 'segundos',
    costUSD: cost,
    estimated: !hasReal,
    filePath: saved.path,
    jobId: taskId,
  });
  await chargeApproval(editId, aprobacionId, cost);
  await copyIntoClaude(p, saved.path, videoIaFile(taskId));
  await updateEdit(editId, (q) => {
    logActivity(q, `Claude editó/generó video con ${modelName} (${realSec.toFixed(1)} s, ~$${cost.toFixed(3)}).`);
  });
  return { video: rel, taskId, modelo, segundos: Number(realSec.toFixed(2)), costoUSD: cost, costoEstimado: !hasReal };
}

const videoIaEstado = bridgeTool({
  name: 'video_ia_estado',
  description: 'Recupera una tarea de video_ia_editar en Apimart por taskId y descarga el MP4 a `claude/`. $0.',
  schema: z.object({
    taskId: z.string().min(3),
    aprobacionId: z.string().min(3),
    modelo: z.enum(VIDEO_IA_MODELS),
    resolucion: z.enum(['480p', '720p', '1080p', '4k']).default('480p'),
    segundosVideoSubido: z.number().min(0).optional(),
  }),
  run: async (editId, input) => {
    const p = await getEdit(editId);
    const client = new ApiMartClient();
    if (!client.isConfigured) throw new BridgeToolError('Falta APIMART_API_KEY en frontend/.env.local.', 400);
    const st = await client.getVideoTaskStatus(input.taskId).catch((err) => {
      throw new BridgeToolError(errorMessage(err, 'No pude consultar la tarea en Apimart.'), 502);
    });
    if (st.status === 'failed') return { estado: 'fallido', error: st.errorMessage ?? 'sin detalle', costoUSD: st.costUSD ?? 0 };
    if (st.status !== 'completed' || !st.videoUrl) return { estado: 'trabajando', progreso: st.progress ?? null };
    try {
      return {
        estado: 'listo',
        ...(await finishVideoIa(
          editId,
          p,
          input.aprobacionId,
          input.modelo,
          input.taskId,
          st,
          { resolution: input.modelo === OMNI_MODEL ? '720p' : input.resolucion, inputSec: input.segundosVideoSubido ?? 0 },
          true
        )),
      };
    } catch (err) {
      wrapPaidError(err);
    }
  },
});

async function trimForUpload(p: EditProject, src: string, tramo: { desde: number; hasta: number }): Promise<string> {
  const out = path.join(/*turbopackIgnore: true*/ p.carpeta, 'claude', `tramo-ia-${Date.now()}.mp4`);
  await fs.mkdir(path.dirname(out), { recursive: true });
  await runFfmpeg([
    '-y', '-ss', tramo.desde.toFixed(3), '-i', src, '-t', (tramo.hasta - tramo.desde).toFixed(3),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', out,
  ]);
  return out;
}

const videoIaEditar = bridgeTool({
  name: 'video_ia_editar',
  description: 'Edición y generación con IA sobre un video subido (Gemini Omni Flash preview o Seedance 2.0). DE PAGO: requiere aprobacionId aprobado.',
  schema: VideoIaBase.extend({ aprobacionId: z.string().min(3) }),
  run: async (editId, input) => {
    const p0 = await getEdit(editId);
    const plan = await videoIaPlan(p0, input);
    const p = await verifyBeforeSpend(editId, input.aprobacionId, plan.totalUSD);
    const client = new ApiMartClient();
    if (!client.isConfigured) throw new BridgeToolError('Falta APIMART_API_KEY en frontend/.env.local.', 400);

    const uploaded: { publicId: string; type: 'image' | 'video' }[] = [];
    const tmpFiles: string[] = [];
    let keepInputs = false;
    const cleanup = () =>
      Promise.allSettled([
        ...(keepInputs ? [] : uploaded.map((u) => cloudinaryStorageService.deleteAsset(u.publicId, u.type))),
        ...tmpFiles.map((f) => fs.rm(f, { force: true })),
      ]);
    const upImg = async (file: string) => {
      const pic = await photoForUpload(file);
      const r = await cloudinaryStorageService.uploadImage(pic.buffer, pic.name, 'lulo-studio/editor-video-ia');
      uploaded.push({ publicId: r.publicId, type: 'image' });
      return r.publicUrl;
    };

    try {
      const imageUrls: string[] = [];
      for (const f of input.imagenes) {
        if (imageUrls.length >= plan.maxImgs) break;
        imageUrls.push(await upImg(await resolveEditFile(p, f)));
      }
      if (input.avatarId && imageUrls.length < plan.maxImgs) {
        const { files } = await avatarPhotoFiles(input.avatarId, Math.min(4, plan.maxImgs - imageUrls.length)).catch(() => {
          throw new BridgeToolError('Ese avatar no existe o no tiene fotos (mira avatares_y_voces).', 404);
        });
        for (const f of files) imageUrls.push(await upImg(f));
      }
      let videoUrl: string | undefined;
      if (plan.video) {
        let file = plan.video;
        if (plan.tramo) {
          file = await trimForUpload(p, plan.video, plan.tramo);
          tmpFiles.push(file);
        }
        const r = await cloudinaryStorageService.uploadVideo(await fs.readFile(file), path.basename(file), 'lulo-studio/editor-video-ia');
        uploaded.push({ publicId: r.publicId, type: 'video' });
        videoUrl = r.publicUrl;
      }
      let audioUrl: string | undefined;
      if (plan.audio) {
        const r = await cloudinaryStorageService.uploadAudio(await fs.readFile(plan.audio), path.basename(plan.audio), 'lulo-studio/audio');
        uploaded.push({ publicId: r.publicId, type: 'video' });
        audioUrl = r.publicUrl;
      }

      let taskId: string;
      if (plan.omni) {
        const body: Record<string, unknown> = {
          model: OMNI_MODEL,
          prompt: input.prompt,
          resolution: '720p',
          aspect_ratio: input.formato === '16:9' ? '16:9' : '9:16',
          ...(imageUrls.length ? { image_urls: imageUrls } : {}),
          ...(videoUrl ? { video_urls: [videoUrl] } : {}),
          ...(input.continuarTarea ? { extend_from_task_id: input.continuarTarea } : {}),
        };
        ({ taskId } = await client.createVideoTask(body));
      } else {
        ({ taskId } = await client.createSeedanceVideoTask({
          model: input.modelo as SeedanceModelId,
          prompt: input.prompt,
          size: input.formato as SeedanceSize,
          resolution: input.resolucion as SeedanceResolution,
          duration: plan.duration,
          generate_audio: input.generarAudio,
          ...(imageUrls.length ? { image_urls: imageUrls } : {}),
          ...(videoUrl ? { video_urls: [videoUrl] } : {}),
          ...(audioUrl ? { audio_urls: [audioUrl] } : {}),
        }));
      }

      let st = await client.getVideoTaskStatus(taskId);
      for (let i = 0; i < 240 && st.status !== 'completed' && st.status !== 'failed'; i++) {
        await sleep(5000);
        st = await client.getVideoTaskStatus(taskId).catch(() => st);
      }
      const modelName = plan.omni ? 'Gemini Omni Flash' : plan.spec!.name;
      if (st.status === 'failed' || (st.status === 'completed' && !st.videoUrl)) {
        if (st.costUSD && st.costUSD > 0) {
          await recordUsage({
            tool: EDITOR_TOOL_ID,
            kind: 'video',
            provider: 'apimart',
            model: input.modelo,
            description: `Editor · video IA fallido (${modelName}) · ${p.titulo}`,
            units: plan.duration,
            unit: 'segundos',
            costUSD: st.costUSD,
            estimated: false,
            jobId: taskId,
          });
          await chargeApproval(editId, input.aprobacionId, st.costUSD);
        }
        throw new BridgeToolError(`${modelName} no pudo generar el video: ${st.errorMessage || 'sin detalle'} (tarea ${taskId}).`, 502);
      }
      if (st.status !== 'completed') {
        keepInputs = true;
        await updateEdit(editId, (q) => logActivity(q, `Video IA (${modelName}) sigue en Apimart: tarea ${taskId}.`));
        throw new BridgeToolError(`${modelName} sigue trabajando (tarea ${taskId}). Recupéralo con video_ia_estado.`, 504);
      }

      return await finishVideoIa(
        editId,
        p,
        input.aprobacionId,
        input.modelo,
        taskId,
        st,
        { resolution: plan.resolution, outSec: plan.omni ? undefined : plan.duration, inputSec: plan.videoSec ?? 0 },
        Boolean(plan.video)
      );
    } catch (err) {
      wrapPaidError(err);
    } finally {
      void cleanup();
    }
  },
});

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

export const BRIDGE_VIDEO_AI_TOOLS: EditorBridgeTool[] = [
  clonacionCosto,
  clonacionVideo,
  videoIaCosto,
  videoIaEditar,
  videoIaEstado,
  escalarVideo,
];
