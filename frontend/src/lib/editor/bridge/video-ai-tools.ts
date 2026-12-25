import fs from 'fs/promises';
import fsSync from 'fs';
import path from 'path';
import { z } from 'zod';
import { errorMessage } from '@/lib/errors';
import { apimartVideoCostUSD } from '@/config/seedance-pricing';
import { avatarPhotoFiles, avatarPhotoPath, getAvatar } from '@/lib/avatars/avatar-store';
import { cloudinaryStorageService } from '@/services/storage/cloudinary.service';
import { probeMedia, runFfmpeg } from '@/lib/video/ffmpeg';
import { ApiMartClient } from '@/lib/ai/apimart';
import { apimartVideoCostLive } from '@/lib/ai/apimart-pricing';
import { downloadToLibrary } from '@/lib/storage/generated-library';
import { recordUsage } from '@/lib/usage/usage-store';
import { SEEDANCE_MODELS, transformVideoSeedance, validateAndBuildSeedancePayload } from '@/services/faceswap.service';
import type { SeedanceModelId, SeedanceResolution, SeedanceSize, SeedanceTransformInput } from '@/types/faceswap.types';
import { getEdit, logActivity, updateEdit } from '../edit-store';
import type { EditProject } from '../types';
import {
  BridgeToolError,
  EDITOR_TOOL_ID,
  bridgeTool,
  chargeApproval,
  copyIntoClaude,
  photoForUpload,
  prepareVoiceAudioForUpload,
  resolveEditFile,
  sleep,
  verifyBeforeSpend,
  wrapPaidError,
  type EditorBridgeTool,
} from './shared';
import { BRIDGE_UPSCALE_TOOLS } from './upscale-tools';

const ClonInput = z.object({
  video: z.string().optional().describe('Video base de la edición o material (1,8–15 s): de él se copian movimiento, cámara y pose.'),
  avatarId: z.string().optional().describe('Avatar guardado cuya cara reemplaza al personaje (usa su portada).'),
  cara: z.string().optional().describe('O una foto de la edición/material con la cara nueva.'),
  objeto: z.string().optional().describe('Foto opcional de un producto/objeto que reemplaza al que sostiene.'),
  extras: z.array(z.string()).max(6).default([]).describe('Más fotos de referencia (ropa, lugar, estilo).'),
  audio: z.string().optional().describe('Audio (MP3/WAV/M4A o video del que extraer la voz) para sincronizar labios y voz (2–30 s en seedance-2-5-flash, ≤15 s en Seedance 2.0).'),
  audioDesde: z.number().min(0).optional().describe('Segundo inicial opcional para recortar `audio`.'),
  audioHasta: z.number().min(0).optional().describe('Segundo final opcional para recortar `audio`.'),
  prompt: z.string().max(3000).optional().describe('Indicaciones extra en inglés (lo que debe cambiar o mantenerse).'),
  modelo: z.enum(['muse-video-2-ext', 'seedance-2-5-flash', 'seedance-2.0', 'seedance-2.0-fast', 'seedance-2.0-mini']).default('muse-video-2-ext'),
  formato: z.enum(['adaptive', '9:16', '16:9', '1:1', '4:3', '3:4', '21:9']).default('adaptive'),
  resolucion: z.enum(['480p', '720p', '1080p', '4k']).optional().describe('Muse usa 720p (~$0,015/s). En seedance-2-5-flash y Seedance usa 480p (default) y reescala gratis en local con escalar_video.'),
  duracion: z.number().int().min(4).max(30).optional().describe('Segundos del resultado (4–30 en Muse y Seedance 2.5 Flash, 4–15 en Seedance 2.0).'),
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
  const isMuse = input.modelo === 'muse-video-2-ext';
  const is25Flash = input.modelo === 'seedance-2-5-flash';
  let videoSec: number | undefined;
  if (video) {
    videoSec = (await probeMedia(video)).duration ?? undefined;
    if (!videoSec) throw new BridgeToolError('No pude medir el video base.');
    if (isMuse) {
      if (videoSec > 120) throw new BridgeToolError(`El video base dura ${videoSec.toFixed(1)} s y Muse Video 2.0 Ext acepta hasta 120 s.`);
    } else if (is25Flash) {
      if (videoSec < 2 || videoSec > 30.2) {
        throw new BridgeToolError(`El video base dura ${videoSec.toFixed(1)} s y Seedance 2.5 Flash acepta 2–30 s: recórtalo primero con FFmpeg en claude/.`);
      }
    } else if (videoSec < 1.8 || videoSec > 15.2) {
      throw new BridgeToolError(`El video base dura ${videoSec.toFixed(1)} s y Seedance acepta 1,8–15 s: recórtalo primero con FFmpeg en claude/.`);
    }
  }
  let audioSec: number | undefined;
  if (audio) {
    const totalAud = (await probeMedia(audio)).duration ?? undefined;
    if (totalAud !== undefined) {
      const a0 = Math.max(0, input.audioDesde ?? 0);
      const a1 = input.audioHasta !== undefined ? Math.min(totalAud, input.audioHasta) : totalAud;
      audioSec = Math.max(0, a1 - a0);
    }
    if (is25Flash && audioSec && (audioSec < 2 || audioSec > 30)) throw new BridgeToolError(`El audio dura ${audioSec.toFixed(1)} s; Seedance 2.5 Flash acepta 2–30 s (usa audioDesde/audioHasta).`);
    if (!isMuse && !is25Flash && audioSec && audioSec > 15) throw new BridgeToolError(`El audio dura ${audioSec.toFixed(1)} s; Seedance acepta hasta 15 s.`);
  }
  const maxDur = isMuse || is25Flash ? 30 : 15;
  const duration = input.duracion ? Math.min(maxDur, Math.max(4, input.duracion)) : Math.min(maxDur, Math.max(4, Math.round(videoSec ?? (isMuse ? 6 : 5))));
  const spec = SEEDANCE_MODELS.find((m) => m.id === input.modelo)!;
  const resolution = isMuse ? '720p' : input.resolucion ?? '480p';
  if (!spec.resolutions.includes(resolution as SeedanceResolution)) throw new BridgeToolError(`${spec.name} solo admite ${spec.resolutions.join(', ')}.`);
  const totalUSD = await apimartVideoCostLive(spec.id, resolution, duration, isMuse ? 0 : videoSec ?? 0);
  return { face, video, audio, videoSec, audioSec, duration, resolution, spec, totalUSD };
}

const clonacionCosto = bridgeTool({
  name: 'clonacion_costo',
  description: 'Calcula costo de reemplazar persona/objeto/voz en un clip (Muse Video 2.0 Ext, Seedance 2.5 Flash a 480p o Seedance 2.0). No gasta. $0.',
  schema: ClonInput,
  run: async (editId, input) => {
    const plan = await clonPlan(await getEdit(editId), input);
    return {
      modelo: plan.spec.id,
      resolucion: plan.resolution,
      segundos: plan.duration,
      videoBaseSegundos: plan.videoSec,
      totalUSD: plan.totalUSD,
      ...(plan.resolution === '480p' ? { nota: 'Presupuestado a 480p para reescalarlo gratis en local con escalar_video.' } : {}),
    };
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
    const tmpFiles: string[] = [];
    const upImg = async (file: string) => {
      const pic = await photoForUpload(file);
      const r = await cloudinaryStorageService.uploadImage(pic.buffer, pic.name, 'lulo-studio/portraits');
      uploaded.push({ publicId: r.publicId, type: 'image' });
      return r.publicUrl;
    };
    const cleanup = () =>
      Promise.allSettled([
        ...uploaded.map((u) => cloudinaryStorageService.deleteAsset(u.publicId, u.type)),
        ...tmpFiles.map((f) => fs.rm(f, { force: true })),
      ]);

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
      let preparedAudioSec = plan.audioSec;
      if (plan.audio) {
        const is25 = input.modelo === SEEDANCE_25_FLASH;
        const isMuse = input.modelo === MUSE_MODEL;
        const prep = await prepareVoiceAudioForUpload(p, plan.audio, {
          desde: input.audioDesde,
          hasta: input.audioHasta,
          minSec: is25 ? 2 : 0.5,
          maxSec: isMuse ? 120 : is25 ? 30 : 15,
        });
        if (prep.temp) tmpFiles.push(prep.path);
        preparedAudioSec = prep.durationSec;
        const r = await cloudinaryStorageService.uploadAudio(await fs.readFile(prep.path), path.basename(prep.path), 'lulo-studio/audio');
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
          resolution: plan.resolution as SeedanceResolution,
          duration: plan.duration,
          generateAudio: audioUrl ? true : input.generarAudio,
          videoDurationSec: plan.videoSec,
          audioDurationSec: preparedAudioSec,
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
        logActivity(q, `Claude generó clonación con ${plan.spec.name} (${plan.resolution}, ${plan.duration} s, ~$${cost.toFixed(3)}).`);
      });
      return {
        video: rel,
        resolucion: plan.resolution,
        segundos: plan.duration,
        costoUSD: cost,
        ...(plan.resolution === '480p' ? { siguiente: 'Generado en 480p: reescálalo gratis en local con escalar_video antes de montarlo.' } : {}),
      };
    } finally {
      void cleanup();
    }
  },
});

const OMNI_MODEL = 'gemini-omni-flash-preview';
const MUSE_MODEL = 'muse-video-2-ext';
const SEEDANCE_25_FLASH = 'seedance-2-5-flash';
const OMNI_MAX_VIDEO_SEC = 10;
const VIDEO_IA_MODELS = [MUSE_MODEL, SEEDANCE_25_FLASH, OMNI_MODEL, 'seedance-2.0', 'seedance-2.0-fast', 'seedance-2.0-mini'] as const;

const VideoIaBase = z.object({
  modelo: z
    .enum(VIDEO_IA_MODELS)
    .default(MUSE_MODEL)
    .describe('muse-video-2-ext (~$0,015/s 720p), seedance-2-5-flash (480p por defecto para reescalar gratis en local con escalar_video, 4–30s, editar/extender), gemini-omni-flash-preview o seedance-2.0.'),
  prompt: z.string().trim().min(3).max(4000),
  negativePrompt: z.string().max(1000).optional().describe('Solo Muse: elementos a evitar en el video.'),
  modo: z.enum(['auto', 'edit', 'extend', 'video_to_video', 'reference', 'text_to_video', 'image_to_video']).optional().describe('Muse (generation_type) o Seedance 2.5 Flash (omni_reference_task_type: auto/reference/edit/extend).'),
  video: z.string().optional(),
  desde: z.number().min(0).optional(),
  hasta: z.number().min(0).optional(),
  imagenes: z.array(z.string()).max(20).default([]),
  avatarId: z.string().optional(),
  audio: z.string().optional().describe('Audio (MP3/WAV/M4A o video del que extraer voz) para lip-sync/voz real (@音频1 en seedance-2-5-flash, @Audio1 en Muse).'),
  audioDesde: z.number().min(0).optional().describe('Segundo inicial opcional para recortar `audio`.'),
  audioHasta: z.number().min(0).optional().describe('Segundo final opcional para recortar `audio`.'),
  usarVozDelTramo: z.boolean().default(false).describe('true: extrae la voz del tramo `desde..hasta` de `video` y la sube como audio_urls para sincronizar labios con la voz original.'),
  duracion: z.number().int().min(4).max(30).optional(),
  formato: z.enum(['adaptive', '9:16', '16:9', '1:1', '4:3', '3:4', '21:9']).default('adaptive'),
  resolucion: z.enum(['480p', '720p', '1080p', '4k']).optional().describe('Vacío = 480p en seedance-2-5-flash/Seedance (escalar luego gratis en local) o 720p en Muse/Omni.'),
  generarAudio: z.boolean().default(true),
  continuarTarea: z.string().optional().describe('taskId previo para extender/editar en Muse Video 2.0 Ext o Gemini Omni Flash.'),
});
type VideoIaInput = z.infer<typeof VideoIaBase>;

async function videoIaPlan(p: EditProject, input: VideoIaInput) {
  const omni = input.modelo === OMNI_MODEL;
  const muse = input.modelo === MUSE_MODEL;
  const flash25 = input.modelo === SEEDANCE_25_FLASH;
  if (!input.video && !input.imagenes.length && !input.avatarId && !input.audio && !input.continuarTarea && !omni && !muse && !flash25) {
    throw new BridgeToolError('Seedance 2.0 necesita un `video` o fotos de referencia (`imagenes`/`avatarId`).');
  }
  if (input.continuarTarea && !omni && !muse) throw new BridgeToolError('`continuarTarea` solo existe en muse-video-2-ext y gemini-omni-flash-preview.');
  if (input.continuarTarea && input.video) throw new BridgeToolError('No se acepta `video` y `continuarTarea` a la vez: elige uno.');
  if (omni && input.audio) throw new BridgeToolError('Omni no acepta audio de referencia: usa Muse Video 2.0 Ext o Seedance 2.5 Flash.');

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
    const max = muse ? 120 : flash25 ? 30.2 : omni ? OMNI_MAX_VIDEO_SEC : 15.2;
    const min = muse || omni ? 1 : flash25 ? (input.modo === 'edit' ? 4 : 2) : 1.8;
    const label = muse ? 'Muse Video 2.0 Ext' : flash25 ? 'Seedance 2.5 Flash' : omni ? 'Omni Flash' : 'Seedance';
    if (videoSec > max || videoSec < min) {
      throw new BridgeToolError(`El tramo dura ${videoSec.toFixed(1)} s y ${label} acepta ${min}–${max} s: indica \`desde\`/\`hasta\`.`);
    }
  }
  const audio = input.audio ? await resolveEditFile(p, input.audio) : input.usarVozDelTramo && video ? video : undefined;
  const audioTramo = input.audio
    ? { desde: input.audioDesde, hasta: input.audioHasta }
    : input.usarVozDelTramo && video
      ? { desde: input.desde, hasta: input.hasta }
      : undefined;
  let audioSec: number | undefined;
  if (audio) {
    const totalAud = (await probeMedia(audio)).duration ?? undefined;
    if (totalAud !== undefined) {
      const a0 = Math.max(0, audioTramo?.desde ?? 0);
      const a1 = audioTramo?.hasta !== undefined ? Math.min(totalAud, audioTramo.hasta) : totalAud;
      audioSec = Math.max(0, a1 - a0);
    }
    if (flash25 && audioSec && (audioSec < 2 || audioSec > 30)) {
      throw new BridgeToolError(`El audio dura ${audioSec.toFixed(1)} s; Seedance 2.5 Flash acepta 2–30 s (usa audioDesde/audioHasta).`);
    }
    if (!muse && !flash25 && audioSec && audioSec > 15) throw new BridgeToolError(`El audio dura ${audioSec.toFixed(1)} s; Seedance acepta hasta 15 s.`);
  }
  const maxImgs = muse ? 20 : omni ? 16 : flash25 ? 10 : 9;
  if (input.imagenes.length > maxImgs) throw new BridgeToolError(`Este modelo acepta hasta ${maxImgs} imágenes.`);

  if (muse) {
    const duration = input.duracion ? Math.min(30, Math.max(4, input.duracion)) : Math.min(30, Math.max(4, Math.round(videoSec ?? audioSec ?? 8)));
    const totalUSD = await apimartVideoCostLive(MUSE_MODEL, '720p', duration, 0);
    return { muse, omni, flash25, video, videoSec, tramo, audio, audioTramo, audioSec, duration, resolution: '720p', totalUSD, maxImgs, spec: null };
  }
  if (omni) {
    const seconds = 10;
    const totalUSD = await apimartVideoCostLive(OMNI_MODEL, '720p', seconds, videoSec ?? 0);
    return { muse, omni, flash25, video, videoSec, tramo, audio, audioTramo, audioSec, duration: seconds, resolution: '720p', totalUSD, maxImgs, spec: null };
  }
  const spec = SEEDANCE_MODELS.find((m) => m.id === input.modelo)!;
  const resolution = input.resolucion ?? '480p';
  if (!spec.resolutions.includes(resolution)) throw new BridgeToolError(`${spec.name} solo admite ${spec.resolutions.join(', ')}.`);
  const maxDur = flash25 ? 30 : 15;
  const duration = input.duracion ? Math.min(maxDur, Math.max(4, input.duracion)) : Math.min(maxDur, Math.max(4, Math.round(videoSec ?? audioSec ?? 5)));
  const totalUSD = await apimartVideoCostLive(spec.id, resolution, duration, videoSec ?? 0);
  return { muse, omni, flash25, video, videoSec, tramo, audio, audioTramo, audioSec, duration, resolution: resolution as string, totalUSD, maxImgs, spec };
}

const videoIaCosto = bridgeTool({
  name: 'video_ia_costo',
  description: 'Calcula costo de editar/generar/extender video con IA (Muse Video 2.0 Ext, Seedance 2.5 Flash a 480p, Omni Flash o Seedance 2.0). No gasta. $0.',
  schema: VideoIaBase,
  run: async (editId, input) => {
    const plan = await videoIaPlan(await getEdit(editId), input);
    return {
      modelo: input.modelo,
      resolucion: plan.resolution,
      tramoSegundos: plan.videoSec ? Number(plan.videoSec.toFixed(2)) : null,
      segundosPresupuestados: plan.duration,
      totalUSD: plan.totalUSD,
      nota: plan.muse
        ? `Muse Video 2.0 Ext a 720p (~$0,015/s lista · ~$0,012/s Apimart): ${plan.duration} s con audio=${input.generarAudio}.`
        : plan.omni
          ? 'Omni decide la duración (3–10 s) y solo hace 720p: se presupuesta el peor caso (10 s + el video subido) y se cobra el costo real que da Apimart.'
          : `${plan.spec?.name ?? 'Seedance'} a ${plan.resolution}: resultado (${plan.duration} s) + video subido (${(plan.videoSec ?? 0).toFixed(1)} s). ${plan.resolution === '480p' ? 'Después súbelo gratis en local con escalar_video.' : 'En 480p cuesta bastante menos y escalar_video lo sube gratis en local.'}`,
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
  const muse = modelo === MUSE_MODEL;
  const spec = omni || muse ? null : SEEDANCE_MODELS.find((m) => m.id === modelo);
  const modelName = muse ? 'Muse Video 2.0 Ext' : omni ? 'Gemini Omni Flash' : spec?.name ?? modelo;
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
  return {
    video: rel,
    taskId,
    modelo,
    resolucion: fallback.resolution,
    segundos: Number(realSec.toFixed(2)),
    costoUSD: cost,
    costoEstimado: !hasReal,
    ...(fallback.resolution === '480p' ? { siguiente: 'Generado en 480p: reescálalo gratis en local con escalar_video antes de montarlo en el borrador.' } : {}),
  };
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
  description: 'Edita, genera o extiende video con IA (Muse Video 2.0 Ext, Omni Flash o Seedance). DE PAGO: requiere aprobacionId aprobado.',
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
        const prep = await prepareVoiceAudioForUpload(p, plan.audio, {
          desde: plan.audioTramo?.desde,
          hasta: plan.audioTramo?.hasta,
          minSec: plan.flash25 ? 2 : 0.5,
          maxSec: plan.muse ? 120 : plan.flash25 ? 30 : 15,
        });
        if (prep.temp) tmpFiles.push(prep.path);
        const r = await cloudinaryStorageService.uploadAudio(await fs.readFile(prep.path), path.basename(prep.path), 'lulo-studio/audio');
        uploaded.push({ publicId: r.publicId, type: 'video' });
        audioUrl = r.publicUrl;
      }

      let taskId: string;
      if (plan.muse) {
        const aspectRatio = input.formato === 'adaptive' ? 'auto' : input.formato;
        const musePrompt =
          audioUrl && !/@audio1|@音频1|lip[- ]?sync|sincroniz/i.test(input.prompt)
            ? `${input.prompt} The speaker speaks using the exact voice, cadence, and words from @Audio1, with natural accurate lip-sync matching @Audio1.`
            : input.prompt;
        const body: Record<string, unknown> = {
          model: MUSE_MODEL,
          prompt: musePrompt,
          resolution: '720p',
          aspect_ratio: aspectRatio,
          duration: plan.duration,
          output_format: 'mp4',
          generate_audio: audioUrl ? true : input.generarAudio,
          nsfw_check: false,
          ...(input.negativePrompt?.trim() ? { negative_prompt: input.negativePrompt.trim() } : {}),
          ...(input.modo && input.modo !== 'auto' ? { generation_type: input.modo } : {}),
          ...(imageUrls.length ? { image_urls: imageUrls } : {}),
          ...(videoUrl ? { video_urls: [videoUrl] } : {}),
          ...(audioUrl ? { audio_urls: [audioUrl] } : {}),
          ...(input.continuarTarea ? { extend_from_task_id: input.continuarTarea } : {}),
        };
        ({ taskId } = await client.createVideoTask(body));
      } else if (plan.omni) {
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
        const flash25TaskType =
          plan.flash25 && input.modo && ['auto', 'reference', 'edit', 'extend'].includes(input.modo)
            ? (input.modo as 'auto' | 'reference' | 'edit' | 'extend')
            : undefined;
        ({ taskId } = await client.createSeedanceVideoTask({
          model: input.modelo as SeedanceModelId,
          prompt: input.prompt,
          size: input.formato as SeedanceSize,
          resolution: plan.resolution as SeedanceResolution,
          duration: flash25TaskType === 'edit' ? -1 : plan.duration,
          generate_audio: audioUrl ? true : input.generarAudio,
          ...(flash25TaskType ? { omni_reference_task_type: flash25TaskType } : {}),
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
      const modelName = plan.muse ? 'Muse Video 2.0 Ext' : plan.omni ? 'Gemini Omni Flash' : plan.spec!.name;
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

export const BRIDGE_VIDEO_AI_TOOLS: EditorBridgeTool[] = [
  clonacionCosto,
  clonacionVideo,
  videoIaCosto,
  videoIaEditar,
  videoIaEstado,
  ...BRIDGE_UPSCALE_TOOLS,
];
