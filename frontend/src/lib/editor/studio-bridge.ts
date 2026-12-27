import fs from 'fs/promises';
import fsSync from 'fs';
import path from 'path';
import { z } from 'zod';
import { errorMessage } from '@/lib/errors';
import { probeMedia } from '@/lib/video/ffmpeg';
import type { EditProject } from './types';
import { avatarPhotoFiles, avatarPhotoPath, getAvatar, listAvatars } from '@/lib/avatars/avatar-store';
import { getStoredVoices } from '@/lib/storage/voice-storage';
import { getConfiguredVoiceId } from '@/services/elevenlabs/elevenlabs.service';
import { synthesizeSpeech } from '@/lib/generation/voice';
import { generateImages, imageUnitPrice } from '@/lib/generation/image';
import { DEFAULT_IMAGE_MODEL, IMAGE_MODELS, getImageModel, isValidImageModelId } from '@/config/image-models';
import { DEFAULT_ELEVEN_MODEL, ELEVEN_MODELS, isKnownElevenModel } from '@/config/elevenlabs-models';
import {
  BROLL_MODELS,
  DEFAULT_BROLL_MODEL,
  brollResolution,
  clipChoiceProblem,
  clipCostUSD,
  getBrollModel,
  isBrollModel,
  pickBrollDuration,
  type ClipAspect,
} from '@/config/broll-models';
import { ttsCost, videoRate } from '@/config/cost-rates';
import { cloudinaryStorageService } from '@/services/storage/cloudinary.service';
import { createRenderJob } from '@/lib/jobs/create-job';
import { getJob } from '@/lib/jobs/job-store';
import { getEdit, logActivity, updateEdit } from './edit-store';
import { refundApproval } from './paid';
import {
  AVATAR_MODEL,
  BridgeToolError,
  CHARS_PER_SEC,
  EDITOR_TOOL_ID,
  bridgeTool as tool,
  chargeApproval,
  copyIntoClaude,
  fileToDataUrl,
  photoForUpload,
  prepareVoiceAudioForUpload,
  resolveEditFile,
  sleep,
  verifyBeforeSpend,
  type EditorBridgeTool,
} from './bridge/shared';
import { BRIDGE_VIDEO_AI_TOOLS } from './bridge/video-ai-tools';
import { BRIDGE_UGC_TOOLS } from './bridge/ugc-tools';
import { BRIDGE_LOCAL_VOICE_TOOLS } from './bridge/local-voice-tools';

export { BridgeToolError, type EditorBridgeTool };

/**
 * Puente modular entre Claude del Editor de video y las herramientas IA de Lulo Studio.
 *  - `bridge/shared.ts`: resolución de archivos, aprobaciones y helpers de pago
 *  - `bridge/video-ai-tools.ts`: Clonación Seedance, Video IA (Omni/Seedance) y Escalar Video
 *  - `bridge/ugc-tools.ts`: UGC Studio (storyboard → render → montaje)
 *  - `bridge/local-voice-tools.ts`: voz local gratis con VoiceStudio (clonar y generar)
 *  - Este archivo: Avatares/Voces, Imágenes IA, Voz TTS, Avatar Studio y Clips IA
 */

// ── 1. Avatares (fotos de referencia) y Voces ────────────────────────────────

const avataresYVoces = tool({
  name: 'avatares_y_voces',
  description: 'Lista avatares guardados y voces de ElevenLabs (clonadas y de catálogo). Úsala antes de generar imagen, avatar, clip, clonación o voz. $0.',
  schema: z.object({}),
  run: async () => {
    const avatars = await listAvatars().catch(() => []);
    const voces = await getStoredVoices().catch(() => []);
    return {
      avatares: avatars.map((a) => ({
        id: a.id,
        nombre: a.name,
        descripcion: a.description,
        fotos: a.photos.length,
        tienePortada: Boolean(a.cover ?? a.photos[0]),
      })),
      voces: voces.map((v) => ({
        id: v.id,
        nombre: v.name,
        tipo: v.category === 'cloned' ? 'clonada' : 'de catálogo',
        descripcion: v.description,
      })),
      vozPredeterminada: getConfiguredVoiceId(),
    };
  },
});

const avatarFotos = tool({
  name: 'avatar_fotos',
  description: 'Copia fotos de referencia de un avatar en `claude/avatares/<avatarId>/` (portada primero) para Read, FFmpeg o HyperFrames. $0.',
  schema: z.object({
    avatarId: z.string().min(1),
    max: z.number().int().min(1).max(14).default(6),
  }),
  run: async (editId, { avatarId, max }) => {
    const p = await getEdit(editId);
    const { avatar, files } = await avatarPhotoFiles(avatarId, max).catch((err) => {
      throw new BridgeToolError(errorMessage(err, 'No se encontró ese avatar (mira avatares_y_voces).'), 404);
    });
    const outDir = path.join(/*turbopackIgnore: true*/ p.carpeta, 'claude', 'avatares', avatar.id);
    await fs.mkdir(outDir, { recursive: true });
    const fotos: string[] = [];
    for (const f of files) {
      const name = path.basename(f);
      const dest = path.join(outDir, name);
      if (!fsSync.existsSync(dest)) await fs.copyFile(f, dest);
      fotos.push(`claude/avatares/${avatar.id}/${name}`);
    }
    return { avatar: { id: avatar.id, nombre: avatar.name, descripcion: avatar.description }, fotos };
  },
});

// ── 2. Creación de Imágenes (GPT-Image-2, Seedream, Nano Banana) ────────────

const ImagenBase = z.object({
  modelo: z
    .string()
    .optional()
    .describe(`Default: ${DEFAULT_IMAGE_MODEL}. IDs: ${IMAGE_MODELS.map((m) => m.id).join(', ')}. Precios en imagen_costo.`),
  resolucion: z.enum(['1K', '1.5K', '2K', '4K']).default('2K'),
  cantidad: z.number().int().min(1).max(4).default(1),
});

function imagenModel(m?: string) {
  if (m && !isValidImageModelId(m)) throw new BridgeToolError(`Modelo de imagen desconocido: "${m}".`);
  return m || DEFAULT_IMAGE_MODEL;
}

function imagenEstimate(input: z.infer<typeof ImagenBase>) {
  const modelo = imagenModel(input.modelo);
  const { spec, resolution, unit } = imageUnitPrice(modelo, input.resolucion);
  return { modelo: spec.id, nombre: spec.name, resolucion: resolution, cantidad: input.cantidad, porImagenUSD: unit, totalUSD: Number((unit * input.cantidad).toFixed(4)) };
}

const imagenCosto = tool({
  name: 'imagen_costo',
  description: 'Creación de imágenes: cuánto costarían N imágenes con un modelo y resolución (GPT-Image-2, Seedream, Nano Banana). No gasta. $0.',
  schema: ImagenBase,
  run: async (_editId, input) => imagenEstimate(input),
});

const imagenCrear = tool({
  name: 'imagen_crear',
  description:
    'Genera imágenes IA con prompt, `avatarId` opcional (mantiene la cara) y `referencias` extra; guarda en `claude/`. DE PAGO: requiere aprobacionId (imagen_costo → pedir_aprobacion).',
  schema: ImagenBase.extend({
    prompt: z.string().trim().min(3).max(4000).describe('Qué se ve: persona, ropa, acción, lugar, luz, encuadre. Concreto.'),
    avatarId: z.string().optional().describe('Avatar guardado (avatares_y_voces): mantiene la cara de esa persona.'),
    referencias: z.array(z.string()).max(10).default([]).describe('Fotos extra de la edición o carpeta de material (producto, cartel, ropa, lugar).'),
    formato: z.string().max(12).default('9:16').describe('9:16, 16:9, 1:1, 4:5 o 3:4'),
    realismo: z.boolean().default(true).describe('Añade el bloque de realismo (piel real, luz natural, sin look de IA).'),
    aprobacionId: z.string().min(3),
  }),
  run: async (editId, input) => {
    const est = imagenEstimate(input);
    const p = await verifyBeforeSpend(editId, input.aprobacionId, est.totalUSD);
    const spec = getImageModel(est.modelo);
    if (input.referencias.length > spec.maxRefs - (input.avatarId ? 1 : 0)) {
      throw new BridgeToolError(`${spec.name} acepta hasta ${spec.maxRefs} referencias en total${input.avatarId ? ' (contando al menos 1 foto del avatar)' : ''}.`);
    }
    if (input.avatarId) {
      await getAvatar(input.avatarId).catch(() => {
        throw new BridgeToolError('Ese avatar no existe (mira avatares_y_voces).', 404);
      });
    }
    const references: string[] = [];
    for (const r of input.referencias) references.push(await fileToDataUrl(await resolveEditFile(p, r)));

    const res = await generateImages(
      {
        model: est.modelo,
        prompt: input.prompt,
        references,
        aspectRatio: input.formato,
        resolution: est.resolucion,
        count: input.cantidad,
        realism: input.realismo,
        avatarId: input.avatarId,
      },
      { tool: EDITOR_TOOL_ID, saveProject: false }
    );
    const cost = Number(res.images.reduce((s, i) => s + (i.costUSD ?? 0), 0).toFixed(4));
    if (cost > 0) await chargeApproval(editId, input.aprobacionId, cost);
    if (!res.images.length) throw new BridgeToolError(`No salió ninguna imagen: ${res.errors.join(' · ') || 'sin detalle'}`, 502);

    const imagenes: string[] = [];
    const stamp = Date.now();
    for (const [i, img] of res.images.entries()) {
      const rel = await copyIntoClaude(p, img.path, `imagen-${stamp}-${i + 1}${path.extname(img.path) || '.png'}`);
      imagenes.push(rel);
    }
    await updateEdit(editId, (q) => {
      logActivity(q, `Claude generó ${imagenes.length} imagen(es) con ${spec.name} (~$${cost.toFixed(3)}).`);
    });
    return {
      imagenes,
      enviado: { modelo: res.sent.model, formato: res.sent.aspectRatio, resolucion: res.sent.resolution, avatar: res.sent.avatar, fotosAvatar: res.sent.avatarPhotos, referenciasExtra: res.sent.extraRefs },
      errores: res.errors,
      costoUSD: cost,
      nota: 'Míralas con Read antes de montarlas en dirigir_edicion o animarlas con clip_ia_generar / avatar_video.',
    };
  },
});

// ── 3. Voice Studio (ElevenLabs TTS) ─────────────────────────────────────────

const VozInput = z.object({
  texto: z.string().trim().min(1).max(5000).describe('Lo que se dice. Puede llevar etiquetas de emoción en ElevenLabs v3/v4 como [laughs] o [whispers].'),
  vozId: z.string().optional().describe('Voz de ElevenLabs (avatares_y_voces). Vacío = la configurada por defecto.'),
  modelo: z
    .string()
    .optional()
    .describe(`Modelo de ElevenLabs. Vacío = ${DEFAULT_ELEVEN_MODEL}. Opciones: ${ELEVEN_MODELS.map((m) => m.id).join(', ')}`),
});

function vozModel(m?: string) {
  if (m && !isKnownElevenModel(m)) throw new BridgeToolError(`Modelo de voz desconocido: "${m}". Usa uno de: ${ELEVEN_MODELS.map((x) => x.id).join(', ')}.`);
  return m || DEFAULT_ELEVEN_MODEL;
}

function vozEstimate(input: z.infer<typeof VozInput>) {
  const modelo = vozModel(input.modelo);
  const chars = input.texto.length;
  return { modelo, caracteres: chars, segundosAprox: Number(Math.max(1, chars / CHARS_PER_SEC).toFixed(1)), totalUSD: Number(ttsCost(modelo, chars).toFixed(4)) };
}

const vozCosto = tool({
  name: 'voz_costo',
  description: 'Voice Studio: cuánto costaría generar una locución MP3 con ElevenLabs. No gasta. $0.',
  schema: VozInput,
  run: async (_editId, input) => vozEstimate(input),
});

const vozGenerar = tool({
  name: 'voz_generar',
  description: 'Genera audio MP3 con ElevenLabs en `claude/`. DE PAGO: requiere aprobacionId (voz_costo → pedir_aprobacion).',
  schema: VozInput.extend({ aprobacionId: z.string().min(3) }),
  run: async (editId, input) => {
    const est = vozEstimate(input);
    const p = await verifyBeforeSpend(editId, input.aprobacionId, est.totalUSD);
    const voice = await synthesizeSpeech({ text: input.texto, voiceId: input.vozId || undefined, modelId: est.modelo, tool: EDITOR_TOOL_ID });
    const rel = path.join('claude', `voz-${Date.now()}.mp3`);
    const dest = path.join(/*turbopackIgnore: true*/ p.carpeta, rel);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    if (voice.filePath && fsSync.existsSync(voice.filePath)) await fs.copyFile(voice.filePath, dest);
    else await fs.writeFile(dest, Buffer.from(voice.result.buffer));
    const cost = Number(voice.costUSD.toFixed(4));
    await chargeApproval(editId, input.aprobacionId, cost);
    const seconds = (await probeMedia(dest).catch(() => null))?.duration;
    await updateEdit(editId, (q) => {
      logActivity(q, `Claude generó locución con ElevenLabs (${seconds ? `${seconds.toFixed(1)} s` : `${est.segundosAprox} s`}, ~$${cost.toFixed(3)}).`);
    });
    return {
      audio: rel.replace(/\\/g, '/'),
      modelo: voice.effectiveModel ?? est.modelo,
      segundos: seconds ? Number(seconds.toFixed(1)) : est.segundosAprox,
      costoUSD: cost,
    };
  },
});

// ── 4. Avatar Studio (HeyGen Avatar IV + ElevenLabs) ─────────────────────────

const AvatarInput = z.object({
  avatarId: z.string().optional().describe('Avatar guardado (avatares_y_voces). Se usa su foto de portada.'),
  foto: z.string().optional().describe('O una foto de la edición o carpeta de material (p. ej. claude/retrato.png) con la persona de frente.'),
  texto: z.string().max(3000).optional().describe('Lo que dice: se genera la voz con ElevenLabs.'),
  audio: z.string().optional().describe('O un audio de tu edición/material (p. ej. claude/voz-limpia.wav) en vez de texto.'),
  vozId: z.string().optional().describe('Voz de ElevenLabs (avatares_y_voces). Vacío = la configurada por defecto.'),
  formato: z.enum(['9:16', '16:9', '1:1']).default('9:16'),
  movimiento: z.string().max(400).optional().describe('Gestos y expresiones en inglés, p. ej. "smiles, natural hand gestures, winks at the end"'),
  expresividad: z.enum(['low', 'medium', 'high']).default('medium'),
});

async function avatarEstimate(p: EditProject, input: z.infer<typeof AvatarInput>) {
  if (!input.texto?.trim() && !input.audio) throw new BridgeToolError('Indica `texto` (se genera la voz) o `audio`.');
  let seconds: number;
  let vozUSD = 0;
  if (input.audio) {
    seconds = (await probeMedia(await resolveEditFile(p, input.audio))).duration ?? 0;
    if (!seconds) throw new BridgeToolError('No pude medir ese audio.');
  } else {
    const chars = input.texto!.trim().length;
    seconds = Math.max(2, chars / CHARS_PER_SEC);
    vozUSD = ttsCost(DEFAULT_ELEVEN_MODEL, chars);
  }
  const videoUSD = seconds * videoRate(AVATAR_MODEL);
  return {
    segundos: Number(seconds.toFixed(1)),
    vozUSD: Number(vozUSD.toFixed(4)),
    videoUSD: Number(videoUSD.toFixed(4)),
    totalUSD: Number((vozUSD + videoUSD).toFixed(4)),
  };
}

const avatarCosto = tool({
  name: 'avatar_costo',
  description: 'Avatar Studio: cuánto costaría un video de un avatar hablando con labios sincronizados (HeyGen Avatar IV ≈ $0,05/s + voz ElevenLabs si das texto). No gasta. $0.',
  schema: AvatarInput,
  run: async (editId, input) => avatarEstimate(await getEdit(editId), input),
});

const avatarVideo = tool({
  name: 'avatar_video',
  description:
    'Genera video de avatar/foto hablando con labios sincronizados (HeyGen Avatar IV, texto o audio) en `claude/`. DE PAGO: requiere aprobacionId (avatar_costo → pedir_aprobacion).',
  schema: AvatarInput.extend({ aprobacionId: z.string().min(3) }),
  run: async (editId, input) => {
    const p0 = await getEdit(editId);
    const est = await avatarEstimate(p0, input);
    const p = await verifyBeforeSpend(editId, input.aprobacionId, est.totalUSD);

    let photo: string;
    if (input.avatarId) {
      const a = await getAvatar(input.avatarId).catch(() => null);
      const file = a?.cover ?? a?.photos[0]?.file;
      if (!a || !file) throw new BridgeToolError('Ese avatar no existe o no tiene fotos (mira avatares_y_voces).', 404);
      photo = await avatarPhotoPath(a.id, file);
    } else if (input.foto) {
      photo = await resolveEditFile(p, input.foto);
    } else {
      throw new BridgeToolError('Indica `avatarId` o `foto`.');
    }

    let audioPath: string;
    let vozUSD = 0;
    if (input.audio) {
      audioPath = await resolveEditFile(p, input.audio);
    } else {
      const voice = await synthesizeSpeech({ text: input.texto!.trim(), voiceId: input.vozId || undefined, modelId: DEFAULT_ELEVEN_MODEL, tool: EDITOR_TOOL_ID });
      vozUSD = voice.costUSD;
      if (voice.filePath && fsSync.existsSync(voice.filePath)) audioPath = voice.filePath;
      else {
        audioPath = path.join(/*turbopackIgnore: true*/ p.carpeta, 'claude', `voz-avatar-${Date.now()}.mp3`);
        await fs.mkdir(path.dirname(audioPath), { recursive: true });
        await fs.writeFile(audioPath, Buffer.from(voice.result.buffer));
      }
      if (vozUSD > 0) await chargeApproval(editId, input.aprobacionId, vozUSD);
    }

    const seconds = (await probeMedia(audioPath)).duration ?? est.segundos;
    const videoUSD = Number((seconds * videoRate(AVATAR_MODEL)).toFixed(4));
    await verifyBeforeSpend(editId, input.aprobacionId, videoUSD);

    const pic = await photoForUpload(photo);
    const [img, aud] = await Promise.all([
      cloudinaryStorageService.uploadImage(pic.buffer, pic.name, 'lulo-studio/portraits'),
      cloudinaryStorageService.uploadAudio(await fs.readFile(audioPath), path.basename(audioPath), 'lulo-studio/audio'),
    ]);
    const cleanup = () =>
      Promise.all([cloudinaryStorageService.deleteAsset(img.publicId, 'image'), cloudinaryStorageService.deleteAsset(aud.publicId, 'video')]).catch(() => undefined);

    const job = await createRenderJob({
      tool: EDITOR_TOOL_ID,
      title: `Editor · avatar · ${p.titulo}`,
      model: AVATAR_MODEL,
      kind: 'avatar',
      input: {
        imageUrl: img.publicUrl,
        audioUrl: aud.publicUrl,
        aspectRatio: input.formato,
        ...(input.movimiento ? { motionPrompt: input.movimiento } : {}),
        expressiveness: input.expresividad,
      },
      estimatedCostUSD: videoUSD,
    });

    let done = await getJob(job.id);
    for (let i = 0; i < 240 && done && done.status !== 'completed' && done.status !== 'failed'; i++) {
      await sleep(5000);
      done = await getJob(job.id);
    }
    if (!done || done.status === 'completed' || done.status === 'failed') void cleanup();
    if (!done || done.status === 'failed') throw new BridgeToolError(`El render del avatar falló: ${done?.error ?? 'sin detalle'}`, 502);
    if (done.status !== 'completed' || !done.outputPath) throw new BridgeToolError(`El avatar sigue renderizándose (trabajo ${job.id}); vuelve a mirar más tarde.`, 504);

    const realVideoUSD = Number((done.costUSD ?? videoUSD).toFixed(4));
    await chargeApproval(editId, input.aprobacionId, realVideoUSD);
    const rel = await copyIntoClaude(p, done.outputPath, `avatar-${Date.now()}.mp4`);
    const totalCost = Number((vozUSD + realVideoUSD).toFixed(4));
    await updateEdit(editId, (q) => {
      logActivity(q, `Claude generó video de avatar (${seconds.toFixed(1)} s, ~$${totalCost.toFixed(3)}).`);
    });
    return { video: rel, segundos: Number(seconds.toFixed(1)), costoUSD: totalCost };
  },
});

// ── 5. Clips de Video IA · De Guion a Video (Veo / Kling / Hailuo / Grok / Gemini Omni) ──

const ClipIaBase = z.object({
  modelo: z
    .string()
    .optional()
    .describe(`Default: ${DEFAULT_BROLL_MODEL}. IDs: ${BROLL_MODELS.map((m) => m.id).join(', ')}. Detalles/costos en clip_ia_costo.`),
  duracionSeg: z.number().min(2).max(30).default(6),
  formato: z.enum(['9:16', '16:9', '1:1']).default('9:16'),
  resolucion: z.string().max(12).optional().describe('Ej. 480p, 720p, 1080p'),
  conAudio: z.boolean().default(false).describe('true para audio generado en modelos compatibles'),
});

function planClipIa(input: z.infer<typeof ClipIaBase>) {
  if (input.modelo && !isBrollModel(input.modelo)) {
    throw new BridgeToolError(`Modelo de video desconocido: "${input.modelo}". Disponibles: ${BROLL_MODELS.map((m) => m.id).join(', ')}.`);
  }
  const model = getBrollModel(input.modelo || DEFAULT_BROLL_MODEL);
  const resolution = brollResolution(model, input.resolucion);
  const duration = pickBrollDuration(model, Math.ceil(input.duracionSeg));
  const problem = clipChoiceProblem(model, { formato: input.formato as ClipAspect, resolucion: resolution, conAudio: input.conAudio, duracionSeg: duration });
  if (problem) throw new BridgeToolError(problem);
  const totalUSD = Number(clipCostUSD(model, duration, { withAudio: input.conAudio, resolution }).toFixed(4));
  return { model, resolution, duration, totalUSD };
}

const clipIaCosto = tool({
  name: 'clip_ia_costo',
  description: 'Lista modelos de clips IA (Muse Video 2.0 Ext, Seedance 2.5 Flash a 480p → escalar local, Grok, Omni, Veo, Hailuo, Kling, Wan) y calcula costo exacto. No gasta. $0.',
  schema: ClipIaBase,
  run: async (_editId, input) => {
    const plan = planClipIa(input);
    return {
      modelo: plan.model.id,
      nombre: plan.model.name,
      proveedor: plan.model.provider,
      duracionSeg: plan.duration,
      resolucion: plan.resolution,
      conAudio: input.conAudio,
      maxImagenes: plan.model.maxImages,
      totalUSD: plan.totalUSD,
      modelosDisponibles: BROLL_MODELS.map((m) => ({
        id: m.id,
        nombre: m.name,
        duraciones: m.durations,
        resoluciones: m.resolutions,
        audio: m.audio,
        maxImagenes: m.maxImages,
        nota: m.note,
      })),
    };
  },
});

const clipIaGenerar = tool({
  name: 'clip_ia_generar',
  description:
    'Genera un clip de video IA (texto→video, imagen→video o con voz sincronizada/lip-sync pasando `audio` en seedance-2-5-flash a 480p o muse-video-2-ext) en `claude/`. Para cara exacta crea primero el fotograma con `imagen_crear`. DE PAGO: requiere aprobacionId (clip_ia_costo → pedir_aprobacion).',
  schema: ClipIaBase.extend({
    prompt: z.string().trim().min(5).max(4000).describe('Descripción cinematográfica de la escena y movimiento (preferiblemente en inglés; con `audio` en seedance-2-5-flash referencia @音频1).'),
    imagenInicial: z.string().optional().describe('Foto de tu edición/material para usar como primer fotograma (p. ej. una imagen recién creada con imagen_crear).'),
    avatarId: z.string().optional().describe('Avatar guardado: si no das imagenInicial usa su portada; en modelos multi-imagen (Apimart) además envía sus fotos como referencia.'),
    referencias: z.array(z.string()).max(6).default([]).describe('Fotos extra de referencia (solo en modelos Apimart que admiten varias imágenes).'),
    audio: z.string().optional().describe('Audio (MP3/WAV/M4A o video del que extraer la voz) para lip-sync/voz real en seedance-2-5-flash (2–30 s) o muse-video-2-ext.'),
    audioDesde: z.number().min(0).optional().describe('Segundo inicial opcional para recortar `audio` (p. ej. una frase del crudo).'),
    audioHasta: z.number().min(0).optional().describe('Segundo final opcional para recortar `audio`.'),
    aprobacionId: z.string().min(3),
  }),
  run: async (editId, input) => {
    const p0 = await getEdit(editId);
    const audioModels = new Set(['seedance-2-5-flash', 'muse-video-2-ext']);
    const targetModelId = input.modelo || DEFAULT_BROLL_MODEL;
    if (input.audio && !audioModels.has(targetModelId)) {
      throw new BridgeToolError(`\`audio\` para lip-sync solo se admite en seedance-2-5-flash (480p → escalar local) o muse-video-2-ext, no en ${targetModelId}.`);
    }

    const uploaded: { publicId: string; type: 'image' | 'video' }[] = [];
    const tmpFiles: string[] = [];
    const upImg = async (file: string) => {
      const pic = await photoForUpload(file);
      const r = await cloudinaryStorageService.uploadImage(pic.buffer, pic.name, 'lulo-studio/editor-clips');
      uploaded.push({ publicId: r.publicId, type: 'image' });
      return r.publicUrl;
    };
    const cleanup = () =>
      Promise.allSettled([
        ...uploaded.map((u) => cloudinaryStorageService.deleteAsset(u.publicId, u.type)),
        ...tmpFiles.map((f) => fs.rm(f, { force: true })),
      ]);

    try {
      let preparedAudio: { path: string; durationSec: number; temp: boolean } | undefined;
      if (input.audio) {
        const audioSrc = await resolveEditFile(p0, input.audio);
        const is25 = targetModelId === 'seedance-2-5-flash';
        preparedAudio = await prepareVoiceAudioForUpload(p0, audioSrc, {
          desde: input.audioDesde,
          hasta: input.audioHasta,
          minSec: is25 ? 2 : 0.5,
          maxSec: is25 ? 30 : 120,
        });
        if (preparedAudio.temp) tmpFiles.push(preparedAudio.path);
      }

      const effectiveDur = preparedAudio ? Math.max(input.duracionSeg, Math.min(30, Math.ceil(preparedAudio.durationSec))) : input.duracionSeg;
      const effectiveAudio = Boolean(preparedAudio) || input.conAudio;
      const plan = planClipIa({ ...input, duracionSeg: effectiveDur, conAudio: effectiveAudio });
      const p = await verifyBeforeSpend(editId, input.aprobacionId, plan.totalUSD);

      let framePath: string | undefined;
      if (input.imagenInicial) framePath = await resolveEditFile(p, input.imagenInicial);
      else if (input.avatarId) {
        const a = await getAvatar(input.avatarId).catch(() => null);
        const file = a?.cover ?? a?.photos[0]?.file;
        if (!a || !file) throw new BridgeToolError('Ese avatar no existe o no tiene fotos (mira avatares_y_voces).', 404);
        framePath = await avatarPhotoPath(a.id, file);
      }

      let audioUrls: string[] | undefined;
      if (preparedAudio) {
        const r = await cloudinaryStorageService.uploadAudio(await fs.readFile(preparedAudio.path), path.basename(preparedAudio.path), 'lulo-studio/audio');
        uploaded.push({ publicId: r.publicId, type: 'video' });
        audioUrls = [r.publicUrl];
      }

      const imageUrl = framePath ? await upImg(framePath) : '';
      const referenceImageUrls: string[] = [];
      const frameOnly = plan.model.id === 'gemini-omni-1.1-flash-ext' && Boolean(imageUrl);
      const slots = plan.model.provider === 'apimart' && !frameOnly ? Math.max(0, plan.model.maxImages - (imageUrl ? 1 : 0)) : 0;

      for (const r of input.referencias) {
        if (referenceImageUrls.length >= slots) break;
        referenceImageUrls.push(await upImg(await resolveEditFile(p, r)));
      }
      if (input.avatarId && referenceImageUrls.length < slots) {
        const { files } = await avatarPhotoFiles(input.avatarId, slots - referenceImageUrls.length).catch(() => ({ files: [] as string[] }));
        for (const f of files) {
          if (f === framePath) continue;
          if (referenceImageUrls.length >= slots) break;
          referenceImageUrls.push(await upImg(f));
        }
      }

      const job = await createRenderJob({
        tool: EDITOR_TOOL_ID,
        title: `Editor · clip IA (${plan.model.name}) · ${p.titulo}`,
        model: plan.model.id,
        kind: 'broll',
        input: {
          imageUrl,
          aspectRatio: input.formato,
          prompt: input.prompt,
          durationSec: plan.duration,
          resolution: plan.resolution,
          ...(effectiveAudio ? { generateAudio: true } : {}),
          ...(referenceImageUrls.length ? { referenceImageUrls } : {}),
          ...(audioUrls?.length ? { audioUrls } : {}),
        },
        estimatedCostUSD: plan.totalUSD,
      });

      let done = await getJob(job.id);
      for (let i = 0; i < 240 && done && done.status !== 'completed' && done.status !== 'failed'; i++) {
        await sleep(5000);
        done = await getJob(job.id);
      }
      if (!done || done.status === 'failed') throw new BridgeToolError(`El clip IA falló: ${done?.error ?? 'sin detalle'}`, 502);
      if (done.status !== 'completed' || !done.outputPath) throw new BridgeToolError(`El clip IA sigue renderizándose (trabajo ${job.id}); vuelve a mirar más tarde.`, 504);

      const cost = Number((done.costUSD ?? plan.totalUSD).toFixed(4));
      await chargeApproval(editId, input.aprobacionId, cost);
      const rel = await copyIntoClaude(p, done.outputPath, `clip-ia-${Date.now()}.mp4`);
      await updateEdit(editId, (q) => {
        logActivity(q, `Claude generó clip IA con ${plan.model.name} (${plan.duration} s, ~$${cost.toFixed(3)}).`);
      });
      return {
        video: rel,
        modelo: plan.model.id,
        duracionSeg: plan.duration,
        resolucion: plan.resolution,
        costoUSD: cost,
        ...(plan.resolution === '480p' ? { siguiente: 'Clip generado en 480p: reescálalo gratis en local con escalar_video antes de montarlo.' } : {}),
      };
    } finally {
      void cleanup();
    }
  },
});

export const EDITOR_STUDIO_BRIDGE_TOOLS: EditorBridgeTool[] = [
  avataresYVoces,
  avatarFotos,
  imagenCosto,
  imagenCrear,
  vozCosto,
  vozGenerar,
  avatarCosto,
  avatarVideo,
  clipIaCosto,
  clipIaGenerar,
  ...BRIDGE_VIDEO_AI_TOOLS,
  ...BRIDGE_UGC_TOOLS,
  ...BRIDGE_LOCAL_VOICE_TOOLS,
].filter(Boolean);

export { refundApproval };
