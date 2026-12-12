import fs from 'fs/promises';
import fsSync from 'fs';
import path from 'path';
import { z } from 'zod';
import { errorMessage } from '@/lib/errors';
import { isInside } from '@/lib/fs/inside';
import { getStorageBasePath } from '@/lib/storage/project-storage';
import { getMaterialFolder, getTaggedMaterialFolders } from '@/lib/material/material';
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
import { probeMedia, resolveFfmpegPath, runFfmpeg } from '@/lib/video/ffmpeg';
import { ApiMartClient } from '@/lib/ai/apimart';
import { apimartVideoCostLive } from '@/lib/ai/apimart-pricing';
import { apimartVideoCostUSD } from '@/config/seedance-pricing';
import { heavy } from './heavy-queue';
import { probeVideo } from './media';
import { findRealEsrgan, installRealEsrgan, realEsrganModels, testRealEsrgan } from './realesrgan';
import { formatSize } from '@/config/editor-looks';
import { spawn } from 'child_process';
import { SEEDANCE_MODELS, transformVideoSeedance, validateAndBuildSeedancePayload } from '@/services/faceswap.service';
import type { SeedanceModelId, SeedanceResolution, SeedanceSize, SeedanceTransformInput } from '@/types/faceswap.types';
import { downloadToLibrary } from '@/lib/storage/generated-library';
import { recordUsage } from '@/lib/usage/usage-store';
import { generateStoryboard, reviseScene } from '@/services/ugc-studio/orchestrator.service';
import { dispatchSceneRender, getSceneRenderStatus, planSceneRender } from '@/services/ugc-studio/scene-render.service';
import { assembleStoryboard } from '@/services/ugc-studio/assemble.service';
import { sanitizeSettings, type ReferenceRole, type Storyboard, type UgcReference } from '@/types/ugc-studio.types';
import { getEdit, logActivity, updateEdit } from './edit-store';
import { PaidError, assertDailyLimit, checkApprovalBalance, refundApproval, spendApproval } from './paid';
import type { EditProject } from './types';

/**
 * Puente entre Claude del Editor de video y las demás herramientas de generación de Lulo Studio:
 *  - Avatares guardados (fotos de referencia de cada persona) y voces de ElevenLabs
 *  - Creación de imágenes (GPT-Image-2, Seedream, Nano Banana)
 *  - Avatar Studio (HeyGen Avatar IV + ElevenLabs)
 *  - Voice Studio (ElevenLabs TTS)
 *  - De Guion a Video · Clips IA (Grok Imagine, Gemini Omni, Veo 3.1, Kling 3.0, Hailuo 3, Wan 3.0)
 *  - Clonación y reemplazo (Seedance 2.0 en Apimart)
 *  - Edición y generación sobre un video subido (Gemini Omni Flash preview o Seedance 2.0, Apimart)
 *  - UGC Studio (storyboard → render → montaje)
 *
 * Todo lo que cuesta dinero pasa por el mismo flujo de aprobación del editor:
 *   herramienta *_costo ($0) → pedir_aprobacion → tarjeta en la app → herramienta generadora con aprobacionId.
 * Todos los archivos generados se guardan en `<carpeta de la edición>/claude/` listos para usar en
 * `dirigir_edicion`, FFmpeg o HyperFrames.
 */

export interface EditorBridgeTool<S extends z.ZodType = z.ZodType> {
  name: string;
  description: string;
  schema: S;
  run: (editId: string, input: z.infer<S>) => Promise<unknown>;
}

const tool = <S extends z.ZodType>(t: EditorBridgeTool<S>) => t as unknown as EditorBridgeTool;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const AVATAR_MODEL = 'heygen/avatar-iv';
const CHARS_PER_SEC = 15;
const EDITOR_TOOL_ID = 'video-editor';

export class BridgeToolError extends Error {
  constructor(
    message: string,
    readonly status = 400
  ) {
    super(message);
  }
}

/**
 * Resuelve un archivo de entrada permitido para esta edición:
 *  - ruta relativa a la carpeta de la edición (p. ej. `claude/foto.png` o `voz.mp3`),
 *  - ruta absoluta dentro de la carpeta de la edición, la carpeta de material (o sus carpetas etiquetadas)
 *    o la carpeta de proyectos de Lulo.
 */
async function resolveEditFile(p: EditProject, file: string): Promise<string> {
  const raw = file.trim();
  if (!raw) throw new BridgeToolError('Indica la ruta de un archivo.');
  if (!path.isAbsolute(raw)) {
    const abs = path.resolve(/*turbopackIgnore: true*/ p.carpeta, raw);
    if (!isInside(p.carpeta, abs)) throw new BridgeToolError(`«${raw}» está fuera de la carpeta de la edición.`);
    if (!fsSync.existsSync(abs)) throw new BridgeToolError(`No existe «${raw}» en la carpeta de la edición.`, 404);
    return abs;
  }
  const abs = path.resolve(/*turbopackIgnore: true*/ raw);
  const key = `edit:${p.id}`;
  const allowed: string[] = [p.carpeta, await getStorageBasePath()];
  const mat = await getMaterialFolder(key).catch(() => null);
  if (mat) allowed.push(mat);
  for (const extra of await getTaggedMaterialFolders(key).catch(() => [])) allowed.push(extra.carpeta);
  if (!allowed.some((dir) => isInside(dir, abs))) {
    throw new BridgeToolError('Solo se pueden usar archivos de la carpeta de la edición, de la carpeta de material o de Proyectos.');
  }
  if (!fsSync.existsSync(abs)) throw new BridgeToolError(`No existe «${raw}».`, 404);
  return abs;
}

/** Reduce fotos grandes (> 8 MB) antes de subir a Cloudinary / enviar como data URL. */
async function photoForUpload(file: string): Promise<{ buffer: Buffer; name: string }> {
  const raw = await fs.readFile(file);
  if (raw.length <= 8 * 1024 * 1024) return { buffer: raw, name: path.basename(file) };
  try {
    type SharpFn = (b: Buffer) => { rotate: () => { resize: (o: object) => { jpeg: (o: object) => { toBuffer: () => Promise<Buffer> } } } };
    const sharp = ((await import('sharp')) as unknown as { default: SharpFn }).default;
    const out = await sharp(raw).rotate().resize({ width: 2048, height: 2048, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 88 }).toBuffer();
    return { buffer: out, name: `${path.parse(file).name}.jpg` };
  } catch {
    return { buffer: raw, name: path.basename(file) };
  }
}

async function fileToDataUrl(file: string): Promise<string> {
  const ext = path.extname(file).toLowerCase();
  if (!['.jpg', '.jpeg', '.png', '.webp'].includes(ext)) {
    throw new BridgeToolError(`${path.basename(file)}: usa JPG, PNG o WEBP como referencia.`);
  }
  const pic = await photoForUpload(file);
  const mime = pic.name.toLowerCase().endsWith('.png') ? 'png' : pic.name.toLowerCase().endsWith('.webp') ? 'webp' : 'jpeg';
  return `data:image/${mime};base64,${pic.buffer.toString('base64')}`;
}

async function copyIntoClaude(p: EditProject, src: string, filename: string): Promise<string> {
  const rel = path.join('claude', filename);
  const dest = path.join(/*turbopackIgnore: true*/ p.carpeta, rel);
  await fs.mkdir(path.dirname(dest), { recursive: true });
  await fs.copyFile(src, dest);
  return rel.replace(/\\/g, '/');
}

function wrapPaidError(err: unknown): never {
  if (err instanceof PaidError) throw new BridgeToolError(err.message, err.status);
  if (err instanceof BridgeToolError) throw err;
  throw new BridgeToolError(errorMessage(err, 'No se pudo completar la generación.'), 502);
}

/** Comprueba aprobación + límite diario antes de gastar; devuelve el check para ejecutar y ajustar al final. */
async function verifyBeforeSpend(editId: string, aprobacionId: string, estimatedUSD: number) {
  const p = await getEdit(editId);
  try {
    checkApprovalBalance(p, aprobacionId, estimatedUSD);
    await assertDailyLimit(estimatedUSD);
  } catch (err) {
    wrapPaidError(err);
  }
  return p;
}

async function chargeApproval(editId: string, aprobacionId: string, costUSD: number) {
  if (costUSD <= 0) return;
  try {
    await spendApproval(editId, aprobacionId, costUSD);
  } catch (err) {
    // Si el costo real superó ligeramente el margen de 10 % después de haberse generado, registrar igual en la edición
    await updateEdit(editId, (p) => {
      const a = (p.aprobaciones ?? []).find((x) => x.id === aprobacionId);
      if (a) a.usadoUSD = Number((a.usadoUSD + costUSD).toFixed(4));
      p.costoUSD = Number(((p.costoUSD ?? 0) + costUSD).toFixed(4));
    });
    if (!(err instanceof PaidError)) throw err;
  }
}

// ── 1. Avatares (fotos de referencia) y Voces ────────────────────────────────

const avataresYVoces = tool({
  name: 'avatares_y_voces',
  description:
    'Lista todos los avatares guardados en Lulo Studio (personas con sus fotos de referencia) y las voces de ElevenLabs (clonadas y predeterminada). Úsala antes de imagen_crear, avatar_video, clip_ia_generar, clonacion_video o voz_generar. $0.',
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
  description:
    'Copia las fotos de referencia de un avatar guardado (portada primero) dentro de `claude/avatares/<avatarId>/` en la carpeta de tu edición para que puedas verlas con Read o usarlas en FFmpeg, HyperFrames o en pantalla dividida. $0.',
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
    .describe(
      `Vacío = ${DEFAULT_IMAGE_MODEL}. ` +
        IMAGE_MODELS.map((m) => `${m.id} (${m.name}; hasta ${m.maxRefs} referencias; resoluciones ${m.resolutions.join('/')}; ≈$${Object.values(m.pricePerImage)[0]}/imagen)`).join(' · ')
    ),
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
    'Creación de imágenes: genera imágenes realistas con un prompt, opcionalmente usando un avatar guardado (`avatarId`: envía automáticamente sus fotos de referencia para mantener su cara) y fotos extra de tu edición o carpeta de material (`referencias`). DE PAGO: necesita aprobacionId aprobado (imagen_costo → pedir_aprobacion). Guarda las imágenes en `claude/` listas para usar en dirigir_edicion, avatar_video o clip_ia_generar.',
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
  description:
    'Voice Studio: genera un audio MP3 con ElevenLabs (voz clonada o predeterminada) y lo guarda en `claude/`. DE PAGO: necesita aprobacionId aprobado (voz_costo → pedir_aprobacion). Sirve para avatar_video, clonacion_video o narración.',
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
    'Avatar Studio: genera un video de una persona (avatar guardado o foto) hablando un texto o un audio propio (p. ej. el audio limpio cortado del crudo), con labios sincronizados (HeyGen Avatar IV). DE PAGO: necesita aprobacionId aprobado (avatar_costo → pedir_aprobacion). Espera a que termine (unos minutos) y deja el MP4 en `claude/`.',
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
    .describe(
      `Vacío = ${DEFAULT_BROLL_MODEL}. Opciones: ` +
        BROLL_MODELS.map((m) => `${m.id} (${m.name}; ${m.durations[0]}–${m.durations[m.durations.length - 1]}s; ${m.resolutions.join('/')}; ${m.audio ? 'con/sin audio' : 'sin audio'}; hasta ${m.maxImages} imgs; ${m.note})`).join(' · ')
    ),
  duracionSeg: z.number().min(2).max(30).default(6),
  formato: z.enum(['9:16', '16:9', '1:1']).default('9:16'),
  resolucion: z.string().max(12).optional().describe('p. ej. 480p, 720p, 1080p según modelo'),
  conAudio: z.boolean().default(false).describe('true solo en modelos con audio si quieres diálogo/sonido generado por el modelo'),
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
  description:
    'De Guion a Video (clips de video IA): lista los modelos disponibles (Grok Imagine 1.5, Gemini Omni 1.1 Flash, Veo 3.1 Lite, Hailuo 3 Max, Kling 3.0, Wan 3.0) y calcula el costo exacto de un clip según modelo, duración, resolución y audio. No gasta. $0.',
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
    'De Guion a Video (clips de video IA): genera una toma o escena en video con IA (texto→video o imagen→video con `imagenInicial` y/o fotos de referencia de un `avatarId` + `referencias`). Consejo: para mantener una cara exacta, primero crea el primer fotograma con `imagen_crear` (usando `avatarId`) y pásalo aquí como `imagenInicial`. DE PAGO: necesita aprobacionId aprobado (clip_ia_costo → pedir_aprobacion). Espera el render y guarda el MP4 en `claude/`.',
  schema: ClipIaBase.extend({
    prompt: z.string().trim().min(5).max(4000).describe('Descripción cinematográfica de la escena y movimiento (preferiblemente en inglés para mejor resultado).'),
    imagenInicial: z.string().optional().describe('Foto de tu edición/material para usar como primer fotograma (p. ej. una imagen recién creada con imagen_crear).'),
    avatarId: z.string().optional().describe('Avatar guardado: si no das imagenInicial usa su portada; en modelos multi-imagen (Apimart) además envía sus fotos como referencia.'),
    referencias: z.array(z.string()).max(6).default([]).describe('Fotos extra de referencia (solo en modelos Apimart que admiten varias imágenes).'),
    aprobacionId: z.string().min(3),
  }),
  run: async (editId, input) => {
    const plan = planClipIa(input);
    const p = await verifyBeforeSpend(editId, input.aprobacionId, plan.totalUSD);

    const uploaded: { publicId: string; type: 'image' }[] = [];
    const upImg = async (file: string) => {
      const pic = await photoForUpload(file);
      const r = await cloudinaryStorageService.uploadImage(pic.buffer, pic.name, 'lulo-studio/editor-clips');
      uploaded.push({ publicId: r.publicId, type: 'image' });
      return r.publicUrl;
    };
    const cleanup = () => Promise.allSettled(uploaded.map((u) => cloudinaryStorageService.deleteAsset(u.publicId, u.type)));

    try {
      let framePath: string | undefined;
      if (input.imagenInicial) framePath = await resolveEditFile(p, input.imagenInicial);
      else if (input.avatarId) {
        const a = await getAvatar(input.avatarId).catch(() => null);
        const file = a?.cover ?? a?.photos[0]?.file;
        if (!a || !file) throw new BridgeToolError('Ese avatar no existe o no tiene fotos (mira avatares_y_voces).', 404);
        framePath = await avatarPhotoPath(a.id, file);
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
          ...(input.conAudio ? { generateAudio: true } : {}),
          ...(referenceImageUrls.length ? { referenceImageUrls } : {}),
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
      return { video: rel, modelo: plan.model.id, duracionSeg: plan.duration, resolucion: plan.resolution, costoUSD: cost };
    } finally {
      void cleanup();
    }
  },
});

// ── 6. Clonación y reemplazo (Seedance 2.0 en Apimart) ───────────────────────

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
  resolucion: z.enum(['480p', '720p', '1080p', '4k']).default('480p').describe('480p por defecto (mucho más barato); luego escalar_video lo sube gratis en este PC.'),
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
  // Apimart cobra el resultado por segundo según resolución + los segundos del video subido
  const totalUSD = await apimartVideoCostLive(spec.id, input.resolucion, duration, videoSec ?? 0);
  return { face, video, audio, videoSec, audioSec, duration, spec, totalUSD };
}

const clonacionCosto = tool({
  name: 'clonacion_costo',
  description:
    'Clonación y reemplazo (Seedance 2.0): cuánto costaría reemplazar la persona (y opcionalmente objeto o voz) de un clip corto (1,8–15 s). Precio de Apimart = segundos del resultado × tarifa de la resolución + segundos del video subido. A 480p: Mini ≈ $0,023/s, Fast ≈ $0,056/s, Estándar ≈ $0,17/s (720p cuesta 2–3 veces más). No gasta. $0.',
  schema: ClonInput,
  run: async (editId, input) => {
    const plan = await clonPlan(await getEdit(editId), input);
    return { modelo: plan.spec.id, segundos: plan.duration, videoBaseSegundos: plan.videoSec, totalUSD: plan.totalUSD };
  },
});

const clonacionVideo = tool({
  name: 'clonacion_video',
  description:
    'Clonación y reemplazo (Seedance 2.0): copia movimiento, cámara y pose de un clip base (1,8–15 s) y pone la cara de un avatar o foto (y opcionalmente objeto o voz nueva). DE PAGO: necesita aprobacionId aprobado (clonacion_costo → pedir_aprobacion). Guarda el MP4 en `claude/`.',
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

// ── 6b. Edición / generación sobre un video subido (Gemini Omni Flash preview · Seedance 2.0) ──

const OMNI_MODEL = 'gemini-omni-flash-preview';
/** Gemini Omni Flash (preview): $0,10/s solo a 720p; el modelo decide entre 3 y 10 s → se presupuesta lo peor. */
const OMNI_MAX_VIDEO_SEC = 10;
const VIDEO_IA_MODELS = [OMNI_MODEL, 'seedance-2.0', 'seedance-2.0-fast', 'seedance-2.0-mini'] as const;

const VideoIaBase = z.object({
  modelo: z
    .enum(VIDEO_IA_MODELS)
    .default('seedance-2.0-fast')
    .describe(
      'gemini-omni-flash-preview = Gemini Omni Flash (edición conversacional de video: cambia objetos, ropa, fondo, estilo, añade cosas; solo 720p con audio; dura 3–10 s, lo decide el modelo; ≈ $0,10/s del resultado + el video subido; acepta 1 video de 1–10 s, mejor ≤ 3 s, y hasta 16 imágenes; puede continuar un resultado anterior con `continuarTarea`). ' +
        'seedance-2.0 / -fast / -mini = Seedance 2.0 multimodal (video de referencia para copiar movimiento y cámara o editarlo, hasta 9 imágenes y 1 audio; 4–15 s elegidos con `duracion`). Precio = segundos del resultado × tarifa + segundos del video subido × tarifa de entrada. A 480p: mini ≈ $0,023/s (+$0,014/s de entrada), fast ≈ $0,056/s (+$0,033), estándar ≈ $0,17/s (+$0,043); a 720p cuesta 2–3 veces más (estándar $0,37/s). AHORRO: genera a 480p con mini o fast y sube la calidad gratis con `escalar_video`; usa 720p+ o el estándar solo si la persona lo pide o el 480p escalado no alcanza.'
    ),
  prompt: z
    .string()
    .trim()
    .min(3)
    .max(4000)
    .describe('Qué cambiar o generar, en inglés y concreto (p. ej. "replace the coffee cup in his hand with a red energy drink can, keep everything else identical").'),
  video: z.string().optional().describe('Video base: archivo de la edición (p. ej. el original, un borrador o un recorte en claude/), del material o de Proyectos.'),
  desde: z.number().min(0).optional().describe('Segundo de inicio del tramo del video base (se recorta solo antes de subir).'),
  hasta: z.number().min(0).optional().describe('Segundo final del tramo del video base.'),
  imagenes: z.array(z.string()).max(16).default([]).describe('Fotos de referencia (producto, persona, lugar, estilo). Omni hasta 16, Seedance hasta 9.'),
  avatarId: z.string().optional().describe('Avatar guardado: añade sus fotos como referencias (cara exacta).'),
  audio: z.string().optional().describe('Solo Seedance: audio de referencia ≤ 15 s (voz o música a la que sincronizar).'),
  duracion: z.number().int().min(4).max(15).optional().describe('Solo Seedance: segundos del resultado (4–15). Vacío = lo que dura el tramo (mín. 4).'),
  formato: z.enum(['adaptive', '9:16', '16:9', '1:1', '4:3', '3:4', '21:9']).default('adaptive').describe('Seedance: adaptive = el del video base. Omni: solo 9:16/16:9 y se ignora si hay video.'),
  resolucion: z.enum(['480p', '720p', '1080p', '4k']).default('480p').describe('Solo Seedance (Omni siempre 720p). 480p por defecto: luego escalar_video lo sube gratis en este PC.'),
  generarAudio: z.boolean().default(true).describe('Solo Seedance: generar audio. Para conservar la voz original, mézclala después con FFmpeg.'),
  continuarTarea: z.string().optional().describe('Solo Omni: taskId de un resultado anterior para seguir editándolo o alargarlo (no se combina con `video`).'),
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
    // El modelo decide la duración (3–10 s): se presupuesta lo peor y se cobra lo real (data.cost)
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

const videoIaCosto = tool({
  name: 'video_ia_costo',
  description:
    'Edición y generación con IA sobre un video subido (Gemini Omni Flash preview o Seedance 2.0): cuánto costaría cambiar cosas dentro de un tramo del video (objetos, ropa, fondo, estilo, añadir elementos) o generar un clip nuevo guiado por él. No gasta. $0. Después: pedir_aprobacion con ese monto → video_ia_editar.',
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

/** Descarga, registra en Costos y descuenta de la aprobación una tarea terminada (una sola vez por taskId). */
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
  // Sin costo real de Apimart: tarifa de la tabla (Omni = lo que dura; Seedance = la duración pedida o la medida)
  const outSec = omni || !fallback.outSec ? Math.ceil(realSec) : fallback.outSec;
  const cost = Number((hasReal ? st.costUSD! : apimartVideoCostUSD(modelo, fallback.resolution, outSec, fallback.inputSec)).toFixed(4));
  await recordUsage({
    tool: EDITOR_TOOL_ID, kind: 'video', provider: 'apimart', model: modelo,
    description: `Editor · video IA ${fromVideo ? 'sobre video subido' : 'con referencias'} (${modelName}, ${realSec.toFixed(1)}s) · ${p.titulo}`,
    units: Number(realSec.toFixed(2)), unit: 'segundos', costUSD: cost, estimated: !hasReal, filePath: saved.path, jobId: taskId,
  });
  await chargeApproval(editId, aprobacionId, cost);
  await copyIntoClaude(p, saved.path, videoIaFile(taskId));
  await updateEdit(editId, (q) => {
    logActivity(q, `Claude editó/generó video con ${modelName} (${realSec.toFixed(1)} s, ~$${cost.toFixed(3)}).`);
  });
  return { video: rel, taskId, modelo, segundos: Number(realSec.toFixed(2)), costoUSD: cost, costoEstimado: !hasReal };
}

const videoIaEstado = tool({
  name: 'video_ia_estado',
  description:
    'Recupera una tarea de video_ia_editar que tardó demasiado (te dio su taskId): mira si ya terminó en Apimart y, si sí, descarga el MP4 a `claude/` y descuenta el costo real de la misma aprobación (una sola vez). $0 por consultar.',
  schema: z.object({
    taskId: z.string().min(3),
    aprobacionId: z.string().min(3),
    modelo: z.enum(VIDEO_IA_MODELS),
    resolucion: z.enum(['480p', '720p', '1080p', '4k']).default('480p').describe('La que se pidió en video_ia_editar.'),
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
      return { estado: 'listo', ...(await finishVideoIa(editId, p, input.aprobacionId, input.modelo, input.taskId, st, { resolution: input.modelo === OMNI_MODEL ? '720p' : input.resolucion, inputSec: input.segundosVideoSubido ?? 0 }, true)) };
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

const videoIaEditar = tool({
  name: 'video_ia_editar',
  description:
    'Edición y generación con IA sobre un video subido: Gemini Omni Flash preview (cambia cosas dentro del video manteniendo el resto, añade elementos, cambia estilo; puede seguir editando un resultado con `continuarTarea`) o Seedance 2.0 (genera 4–15 s guiado por el movimiento y la cámara del video, con fotos y audio de referencia). Recorta solo el tramo `desde`/`hasta`, lo sube, espera el resultado y guarda el MP4 en `claude/` (con su `taskId`). El resultado trae audio generado: si necesitas la voz original, mézclala con FFmpeg. DE PAGO: necesita aprobacionId aprobado (video_ia_costo → pedir_aprobacion).',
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
      // Referencias: fotos indicadas + fotos del avatar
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

      // Espera el resultado (hasta 20 min)
      let st = await client.getVideoTaskStatus(taskId);
      for (let i = 0; i < 240 && st.status !== 'completed' && st.status !== 'failed'; i++) {
        await sleep(5000);
        st = await client.getVideoTaskStatus(taskId).catch(() => st);
      }
      const modelName = plan.omni ? 'Gemini Omni Flash' : plan.spec!.name;
      if (st.status === 'failed' || (st.status === 'completed' && !st.videoUrl)) {
        // Si Apimart cobró aunque falló, se registra igual
        if (st.costUSD && st.costUSD > 0) {
          await recordUsage({
            tool: EDITOR_TOOL_ID, kind: 'video', provider: 'apimart', model: input.modelo,
            description: `Editor · video IA fallido (${modelName}) · ${p.titulo}`,
            units: plan.duration, unit: 'segundos', costUSD: st.costUSD, estimated: false, jobId: taskId,
          });
          await chargeApproval(editId, input.aprobacionId, st.costUSD);
        }
        throw new BridgeToolError(`${modelName} no pudo generar el video: ${st.errorMessage || 'sin detalle'} (tarea ${taskId}).`, 502);
      }
      if (st.status !== 'completed') {
        keepInputs = true; // Apimart puede seguir leyendo el video subido
        await updateEdit(editId, (q) => logActivity(q, `Video IA (${modelName}) sigue en Apimart: tarea ${taskId}.`));
        throw new BridgeToolError(`${modelName} sigue trabajando (tarea ${taskId}). Recupéralo más tarde con video_ia_estado {taskId: "${taskId}", aprobacionId, modelo, resolucion, segundosVideoSubido}: así se descarga y se cobra una sola vez.`, 504);
      }

      return await finishVideoIa(editId, p, input.aprobacionId, input.modelo, taskId, st, { resolution: plan.resolution, outSec: plan.omni ? undefined : plan.duration, inputSec: plan.videoSec ?? 0 }, Boolean(plan.video));
    } catch (err) {
      wrapPaidError(err);
    } finally {
      void cleanup();
    }
  },
});

// ── 6c. Escalar video en este PC (gratis): FFmpeg o Real-ESRGAN ───────────────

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

/** Escala un video a W×H con FFmpeg (rápido) o Real-ESRGAN (ia) y conserva el audio. */
type ScaleMethod = 'rapido' | 'ia' | 'ia_maxima';

async function scaleVideo(src: string, info: { ancho: number; alto: number; tieneAudio: boolean }, W: number, H: number, metodo: ScaleMethod, out: string, workParent: string, esrgan: string | null) {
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
  // Real-ESRGAN: fotogramas → ×2–4 → de vuelta a video con el audio original
  const work = await fs.mkdtemp(path.join(/*turbopackIgnore: true*/ workParent, '_escalar-'));
  try {
    const inDir = path.join(/*turbopackIgnore: true*/ work, 'in');
    const outDir = path.join(/*turbopackIgnore: true*/ work, 'out');
    await fs.mkdir(inDir);
    await fs.mkdir(outDir);
    const fps = await videoFps(src);
    await runFfmpeg(['-y', '-i', src, '-fps_mode', 'passthrough', path.join(/*turbopackIgnore: true*/ inDir, '%06d.png')], 30 * 60_000);
    // ia = modelo de animación (rápido, ×2–4); ia_maxima = modelo de fotos realesrgan-x4plus (solo ×4, muy lento)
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

/** Desenfoque medio (filtro blurdetect de FFmpeg, mismo tamaño para todos): más bajo = más nítido. null si no hay filtro. */
async function blurScore(file: string, W: number, H: number, at: number): Promise<number | null> {
  const stderr = await runFfmpeg(['-hide_banner', '-ss', at.toFixed(2), '-i', file, '-t', '1', '-vf', `scale=${W}:${H},blurdetect`, '-f', 'null', '-']).catch(() => '');
  const m = /blur mean:\s*([\d.]+)/i.exec(stderr);
  return m ? Number(Number(m[1]).toFixed(3)) : null;
}

const escalarVideo = tool({
  name: 'escalar_video',
  description:
    'Sube la resolución de un video EN ESTE PC, gratis (p. ej. un clip de Seedance hecho a 480p para ahorrar). metodo: rapido = FFmpeg (lanczos + limpieza + nitidez suave; segundos; lo más natural en PERSONAS REALES, probado), ia = Real-ESRGAN con modelo de animación (~8 s por segundo de video; muy nítido pero deja la piel plástica/pintada en personas reales: úsalo en animación, ilustración, gráficos, productos o texto), ia_maxima = Real-ESRGAN con modelo de fotos realesrgan-x4plus (detalle real en caras, pero MUY lento: varios minutos por segundo de video; solo tomas de 1–2 s donde la cara importa mucho y hay tiempo), auto = rapido. Real-ESRGAN se instala solo la primera vez (~50 MB). alto vacío = alto final de la edición (1920 en 9:16): el render lleva el clip a ese tamaño de todas formas, así que con rapido 720p o 1080p dan lo mismo. Si dudas usa comparar: true → crea rápido 720p, rápido final e IA final, una hoja `claude/comparacion-escalado-*.jpg` con el mismo recorte lado a lado (en ese orden) y el desenfoque de cada una (más bajo = más nítido); MIRA la hoja con Read y elige por lo que se ve (piel natural, sin aspecto pintado), no solo por el número. Conserva el audio. $0.',
  schema: z.object({
    video: z.string().describe('Video a escalar (de la edición, normalmente en claude/).'),
    alto: z.number().int().min(480).max(3840).optional().describe('Alto final en px (el ancho sigue la proporción). Vacío = alto final de la edición.'),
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

    // Real-ESRGAN: se instala solo la primera vez que hace falta; si no funciona en este PC, queda FFmpeg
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

    // Comparar: rápido 720p, rápido tamaño final e IA tamaño final, con hoja lado a lado y nitidez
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
      // Mismo recorte (zona de la cara, al tamaño final) de cada versión, lado a lado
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
      como: 'Mira la hoja con Read (izquierda → derecha en ese orden) y elige; desenfoque más bajo = más nítido, pero manda lo que se ve (piel natural, sin artefactos). Borra las versiones que no uses.',
      ...(aviso ? { aviso } : {}),
    };
  },
});

// ── 7. UGC Studio (storyboard → render → montaje) ───────────────────────────

interface EditUgcState {
  storyboard: Storyboard;
  references: UgcReference[];
  settings: ReturnType<typeof sanitizeSettings>;
  finalRel?: string;
}

const ugcStateFile = (p: EditProject) => path.join(/*turbopackIgnore: true*/ p.carpeta, 'claude', 'ugc-state.json');

async function loadUgcState(p: EditProject): Promise<EditUgcState | null> {
  try {
    return JSON.parse(await fs.readFile(ugcStateFile(p), 'utf8')) as EditUgcState;
  } catch {
    return null;
  }
}

async function saveUgcState(p: EditProject, state: EditUgcState) {
  const file = ugcStateFile(p);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(state, null, 2), 'utf8');
}

function ugcSummary(sb: Storyboard) {
  return {
    titulo: sb.title,
    gancho: sb.hook,
    cta: sb.cta,
    revisionClaude: sb.claudeReview?.resumen,
    escenas: sb.scenes.map((s) => ({
      escena: s.index,
      segundos: s.durationSeconds,
      dialogo: s.dialogue.map((d) => `${d.speaker}: ${d.line}`).join(' / '),
      transicion: s.transition.type,
      renderizada: Boolean(s.render?.videoUrl),
    })),
  };
}

async function estimateUgc(ugc: EditUgcState) {
  const escenas = [];
  for (const s of ugc.storyboard.scenes) {
    if (s.render?.videoUrl) continue;
    const plan = await planSceneRender(ugc.storyboard, s, ugc.references, ugc.settings, { estimateOnly: true });
    escenas.push({ escena: s.index, segundos: s.durationSeconds, costoUSD: plan.estimatedCostUSD });
  }
  return { escenas, totalUSD: Number(escenas.reduce((t, e) => t + e.costoUSD, 0).toFixed(4)), resolucion: ugc.settings.resolution };
}

const ugcStoryboard = tool({
  name: 'ugc_storyboard',
  description:
    'UGC Studio: arma un storyboard de varias escenas con el equipo de agentes (Gemini + revisión Claude). $0. Tarda 2–4 min. `referencias`: fotos de la edición/material o un `avatarId` como personaje.',
  schema: z.object({
    brief: z.string().min(10).max(4000),
    avatarId: z.string().optional().describe('Avatar guardado: su portada se añade automáticamente como referencia de personaje.'),
    referencias: z
      .array(z.object({ archivo: z.string(), rol: z.enum(['personaje', 'producto', 'locacion', 'estilo', 'otro']), etiqueta: z.string().max(120) }))
      .max(6)
      .default([]),
    ajustes: z
      .object({
        segundosTotales: z.number().int().min(5).max(60).optional(),
        escenasMax: z.number().int().min(1).max(6).optional(),
        resolucion: z.enum(['480p', '768p']).optional(),
        formato: z.enum(['9:16', '16:9', '1:1']).optional(),
        idioma: z.enum(['es', 'en', 'pt']).optional(),
      })
      .default({}),
  }),
  run: async (editId, { brief, avatarId, referencias, ajustes }) => {
    const p = await getEdit(editId);
    const references: UgcReference[] = [];
    if (avatarId) {
      const a = await getAvatar(avatarId).catch(() => null);
      const file = a?.cover ?? a?.photos[0]?.file;
      if (!a || !file) throw new BridgeToolError('Ese avatar no existe o no tiene fotos (mira avatares_y_voces).', 404);
      const pic = await photoForUpload(await avatarPhotoPath(a.id, file));
      const up = await cloudinaryStorageService.uploadImage(pic.buffer, pic.name, 'lulo-studio/ugc-studio/references');
      references.push({ id: `ref${references.length + 1}`, url: up.publicUrl, role: 'personaje', label: a.name });
    }
    for (const r of referencias) {
      const pic = await photoForUpload(await resolveEditFile(p, r.archivo));
      const up = await cloudinaryStorageService.uploadImage(pic.buffer, pic.name, 'lulo-studio/ugc-studio/references');
      references.push({ id: `ref${references.length + 1}`, url: up.publicUrl, role: r.rol as ReferenceRole, label: r.etiqueta });
    }
    const settings = sanitizeSettings({
      ...(ajustes.segundosTotales ? { maxTotalSeconds: ajustes.segundosTotales } : {}),
      ...(ajustes.escenasMax ? { maxScenes: ajustes.escenasMax } : {}),
      ...(ajustes.resolucion ? { resolution: ajustes.resolucion } : {}),
      ...(ajustes.formato ? { aspectRatio: ajustes.formato } : {}),
      ...(ajustes.idioma ? { language: ajustes.idioma } : {}),
    });
    const storyboard = await generateStoryboard({ brief, references, settings }, () => {});
    storyboard.scenes = storyboard.scenes.map((s) => ({ ...s, status: 'approved' }));
    await saveUgcState(p, { storyboard, references, settings });
    return ugcSummary(storyboard);
  },
});

const ugcCambiarEscena = tool({
  name: 'ugc_cambiar_escena',
  description: 'UGC Studio: rehace una escena del storyboard con tus instrucciones. $0.',
  schema: z.object({ escena: z.number().int().min(1), instrucciones: z.string().min(5).max(1500) }),
  run: async (editId, { escena, instrucciones }) => {
    const p = await getEdit(editId);
    const ugc = await loadUgcState(p);
    if (!ugc) throw new BridgeToolError('Primero crea el storyboard con ugc_storyboard.', 409);
    const scene = ugc.storyboard.scenes.find((s) => s.index === escena);
    if (!scene) throw new BridgeToolError(`No existe la escena ${escena}.`, 404);
    const sb = await reviseScene({ storyboard: ugc.storyboard, references: ugc.references, settings: ugc.settings, sceneId: scene.id, feedback: instrucciones }, () => {});
    const stale = new Set<number>([escena]);
    for (const s of [...sb.scenes].sort((a, b) => a.index - b.index)) {
      if (s.index > escena && s.transition.type === 'continua' && stale.has(s.index - 1)) stale.add(s.index);
    }
    sb.scenes = sb.scenes.map((s) => (stale.has(s.index) ? { ...s, status: 'approved', render: undefined } : s));
    await saveUgcState(p, { ...ugc, storyboard: sb, finalRel: undefined });
    return { ...ugcSummary(sb), aRenderizarDeNuevo: [...stale].sort((x, y) => x - y) };
  },
});

const ugcCosto = tool({
  name: 'ugc_costo',
  description: 'UGC Studio: costo de renderizar las escenas pendientes del storyboard. No gasta. $0.',
  schema: z.object({}),
  run: async (editId) => {
    const p = await getEdit(editId);
    const ugc = await loadUgcState(p);
    if (!ugc) throw new BridgeToolError('Primero crea el storyboard con ugc_storyboard.', 409);
    return estimateUgc(ugc);
  },
});

const ugcRenderizar = tool({
  name: 'ugc_renderizar',
  description: 'UGC Studio: renderiza las escenas pendientes del storyboard. DE PAGO: necesita aprobacionId aprobado (ugc_costo → pedir_aprobacion). Tarda unos minutos por escena.',
  schema: z.object({ aprobacionId: z.string().min(3) }),
  run: async (editId, { aprobacionId }) => {
    const p = await getEdit(editId);
    const ugc = await loadUgcState(p);
    if (!ugc) throw new BridgeToolError('Primero crea el storyboard con ugc_storyboard.', 409);
    const est = await estimateUgc(ugc);
    await verifyBeforeSpend(editId, aprobacionId, est.totalUSD);

    const hechas: Array<{ escena: number; costoUSD: number }> = [];
    for (const s0 of [...ugc.storyboard.scenes].sort((a, b) => a.index - b.index)) {
      const s = ugc.storyboard.scenes.find((x) => x.id === s0.id)!;
      if (s.render?.videoUrl) continue;
      const plan = await planSceneRender(ugc.storyboard, s, ugc.references, ugc.settings);
      await verifyBeforeSpend(editId, aprobacionId, plan.estimatedCostUSD);
      const taskId = await dispatchSceneRender(ugc.storyboard, s, plan, ugc.settings);
      let done: Awaited<ReturnType<typeof getSceneRenderStatus>> | null = null;
      for (let i = 0; i < 150 && !done; i++) {
        await sleep(6000);
        const st = await getSceneRenderStatus(taskId).catch(() => null);
        if (st?.status === 'completed') done = st;
        else if (st?.status === 'failed') throw new BridgeToolError(`La escena ${s.index} falló: ${st.error ?? 'sin detalle'}`, 502);
      }
      if (!done) throw new BridgeToolError(`La escena ${s.index} tardó demasiado (taskId ${taskId}).`, 504);
      const cost = Number((done.costUSD ?? plan.estimatedCostUSD).toFixed(4));
      s.status = 'rendered';
      s.render = { taskId, videoUrl: done.videoUrl, lastFrameUrl: done.lastFrameUrl, costUSD: cost, resolution: ugc.settings.resolution, aspectRatio: ugc.settings.aspectRatio };
      ugc.finalRel = undefined;
      await saveUgcState(p, ugc);
      await chargeApproval(editId, aprobacionId, cost);
      hechas.push({ escena: s.index, costoUSD: cost });
    }
    const totalUSD = Number(hechas.reduce((t, h) => t + h.costoUSD, 0).toFixed(4));
    await updateEdit(editId, (q) => {
      logActivity(q, `Claude renderizó ${hechas.length} escena(s) UGC (~$${totalUSD.toFixed(3)}).`);
    });
    return { renderizadas: hechas, totalUSD };
  },
});

const ugcMontar = tool({
  name: 'ugc_montar',
  description: 'UGC Studio: une las escenas renderizadas en un MP4 ($0) y guarda copia en `claude/` lista para editar o montar en tu video.',
  schema: z.object({ nombre: z.string().max(80).optional() }),
  run: async (editId, { nombre }) => {
    const p = await getEdit(editId);
    const ugc = await loadUgcState(p);
    if (!ugc) throw new BridgeToolError('Primero crea el storyboard con ugc_storyboard.', 409);
    const r = await assembleStoryboard({ storyboard: ugc.storyboard, references: ugc.references, settings: ugc.settings, projectName: nombre || p.titulo });
    const rel = await copyIntoClaude(p, r.videoPath, `ugc-${Date.now()}.mp4`);
    ugc.finalRel = rel;
    await saveUgcState(p, ugc);
    return { video: rel, guardadoEnProyectos: r.videoPath };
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
  clonacionCosto,
  clonacionVideo,
  videoIaCosto,
  videoIaEditar,
  videoIaEstado,
  escalarVideo,
  ugcStoryboard,
  ugcCambiarEscena,
  ugcCosto,
  ugcRenderizar,
  ugcMontar,
];

// Exportamos refundApproval por si hace falta revertir desde pruebas o futuras herramientas
export { refundApproval };
