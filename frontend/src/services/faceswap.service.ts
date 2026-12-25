import { ApiMartClient, ApiMartError, type ApiMartSeedanceVideoPayload } from '@/lib/ai/apimart';
import { apimartVideoCostUSD } from '@/config/seedance-pricing';
import {
  FaceSwapJobRequest,
  FaceSwapJobResponse,
  FaceSwapStatusResponse,
  SeedanceModelId,
  SeedanceResolution,
  SeedanceSize,
  SeedanceTaskResult,
  SeedanceTransformInput,
} from '@/types/faceswap.types';

/**
 * Servicio y Orquestador de Clonación y Reemplazo ("Genjutsu"):
 * - Motor 1 (Activo): Seedance 2.0 Multimodal vía Apimart (`POST /v1/videos/generations` + `GET /v1/tasks/{task_id}`)
 * - Motor 2 (Preparado): Runway Inpainting / Edición por capas
 */

export const SEEDANCE_MODELS: Array<{
  id: SeedanceModelId;
  name: string;
  resolutions: SeedanceResolution[];
  costPerSecondUSD: number;
  badge: string;
  description: string;
}> = [
  {
    id: 'muse-video-2-ext',
    name: 'Muse Video 2.0 Ext',
    resolutions: ['720p'],
    costPerSecondUSD: 0.015, // lista oficial $0.015/s (~$0.012/s en Apimart)
    badge: 'Ultra Económico · 720p · 4–30s',
    description: 'Mucho más barato que Seedance 2.0 (~$0.015/s lista). 720p con audio opcional, 4–30 s, hasta 20 imágenes, 5 videos (≤120 s) y edición/extensión.',
  },
  {
    id: 'seedance-2-5-flash',
    name: 'Seedance 2.5 Flash',
    resolutions: ['480p', '720p'],
    costPerSecondUSD: 0.04398, // lista 480p con video ref (~$0.037/s con descuento; 480p → escalar gratis en local)
    badge: 'Nuevo · 480p → Escalar local · 4–30s',
    description: 'Seedance 2.5 Flash rápido (4–30 s, 480p por defecto para reescalar gratis en local con escalar_video). Hasta 10 imágenes, 5 videos (2–30 s) y 5 audios (2–30 s), edición y extensión.',
  },
  {
    id: 'seedance-2.0',
    name: 'Seedance 2.0 (Estándar)',
    resolutions: ['480p', '720p', '1080p', '4k'],
    costPerSecondUSD: 0.37, // lista 720p (ver config/seedance-pricing.ts)
    badge: 'Máxima Calidad · Hasta 4K',
    description: 'Soporte multimodal completo (video + rostro + objeto + voz) y resoluciones hasta 1080p/4K.',
  },
  {
    id: 'seedance-2.0-fast',
    name: 'Seedance 2.0 Fast',
    resolutions: ['480p', '720p'],
    costPerSecondUSD: 0.1, // lista 720p
    badge: 'Alta Velocidad',
    description: 'Mismas capacidades multimodales de clonación con menor tiempo de renderizado (480p/720p).',
  },
  {
    id: 'seedance-2.0-mini',
    name: 'Seedance 2.0 Mini',
    resolutions: ['480p', '720p'],
    costPerSecondUSD: 0.0694, // lista 720p
    badge: 'Ligero · Pruebas Rápidas',
    description: 'Ideal para iteraciones rápidas de transferencia de movimiento y pruebas de prompt (480p/720p).',
  },
];

export const SEEDANCE_SIZES: Array<{ value: SeedanceSize; label: string }> = [
  { value: '16:9', label: '16:9 (Horizontal · Predeterminado)' },
  { value: 'adaptive', label: 'adaptive (Adaptativo al video/imagen de entrada)' },
  { value: '9:16', label: '9:16 (Vertical · Reels/TikTok)' },
  { value: '1:1', label: '1:1 (Cuadrado)' },
  { value: '4:3', label: '4:3 (Tradicional H)' },
  { value: '3:4', label: '3:4 (Tradicional V)' },
  { value: '21:9', label: '21:9 (Ultra ancha / Cine)' },
];

export const SEEDANCE_PROMPT_TEMPLATE =
  'Using the motion, camera tracking, and pose from video 1, replace the main character with the person depicted in image 1. If image 2 is provided, replace the held object with the item shown in image 2. Synchronize mouth movements and timing with audio 1. Cinematic, coherent lighting, realistic physics.';

export const MUSE_PROMPT_TEMPLATE =
  'Using the motion, camera tracking, and pose from @Video1, replace the main character with the person depicted in @Image1. If @Image2 is provided, replace the held object with the item shown in @Image2. Synchronize mouth movements and timing with @Audio1. Cinematic, coherent lighting, realistic physics.';

export const SEEDANCE_25_PROMPT_TEMPLATE =
  'Using the motion, camera tracking, and pose from @视频1, replace the main character with the person depicted in @图片1. If @图片2 is provided, replace the held object with the item shown in @图片2. Synchronize mouth movements and timing with @音频1. Cinematic, coherent lighting, realistic physics.';

export class SeedanceValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SeedanceValidationError';
  }
}

function normalizeUrlArray(val?: string | string[]): string[] {
  if (!val) return [];
  const arr = Array.isArray(val) ? val : [val];
  return arr.map((u) => u.trim()).filter(Boolean);
}

function isValidMediaOrAssetUrl(url: string): boolean {
  return /^https?:\/\/.+/i.test(url) || /^asset:\/\/[a-zA-Z0-9_.-]+$/i.test(url);
}

/**
 * Construye el prompt multimodal combinando el template técnico de mapeo de referencias
 * con la descripción personalizada del usuario.
 */
export function buildSeedanceMultimodalPrompt(params: {
  userPrompt?: string;
  hasVideoRef?: boolean;
  hasFaceRef?: boolean;
  hasObjectRef?: boolean;
  hasAudioRef?: boolean;
  model?: SeedanceModelId;
}): string {
  const custom = params.userPrompt?.trim() || '';
  const isMuse = params.model === 'muse-video-2-ext';
  const is25Flash = params.model === 'seedance-2-5-flash';
  const tpl = isMuse ? MUSE_PROMPT_TEMPLATE : is25Flash ? SEEDANCE_25_PROMPT_TEMPLATE : SEEDANCE_PROMPT_TEMPLATE;
  if (custom.includes('Using the motion, camera tracking, and pose from')) {
    return custom;
  }
  return custom ? `${tpl} ${custom}` : tpl;
}

function validateSeedanceModelOptions(opts: NonNullable<SeedanceTransformInput['options']>) {
  const model: SeedanceModelId = opts.model ?? 'seedance-2.0';
  const isMuse = model === 'muse-video-2-ext';
  const is25Flash = model === 'seedance-2-5-flash';
  const modelSpec = SEEDANCE_MODELS.find((m) => m.id === model);
  if (!modelSpec) {
    throw new SeedanceValidationError(`Modelo no soportado: "${model}". Usa muse-video-2-ext, seedance-2-5-flash, seedance-2.0, seedance-2.0-fast o seedance-2.0-mini.`);
  }
  const size: SeedanceSize = opts.size ?? (is25Flash ? 'adaptive' : '16:9');
  if (!SEEDANCE_SIZES.some((s) => s.value === size)) {
    throw new SeedanceValidationError(`Proporción (size) no válida: "${size}".`);
  }
  const resolution: SeedanceResolution = opts.resolution ?? (is25Flash ? '480p' : '720p');
  if (!modelSpec.resolutions.includes(resolution)) {
    throw new SeedanceValidationError(
      `La resolución "${resolution}" no es compatible con ${modelSpec.name}. Admite: ${modelSpec.resolutions.join(', ')}.`
    );
  }
  const maxDur = isMuse || is25Flash ? 30 : 15;
  const isEdit25 = is25Flash && opts.omniReferenceTaskType === 'edit';
  const duration = isEdit25 ? -1 : opts.duration ?? (isMuse ? 10 : 5);
  if (!(is25Flash && duration === -1) && (!Number.isInteger(duration) || duration < 4 || duration > maxDur)) {
    throw new SeedanceValidationError(`La duración del video a generar debe ser un número entero entre 4 y ${maxDur} segundos.`);
  }
  return { model, isMuse, is25Flash, size, resolution, duration };
}

function validateUrlList(urls: string[], max: number, label: string, maxMsg: string): void {
  if (urls.length > max) throw new SeedanceValidationError(maxMsg);
  for (const url of urls) {
    if (!isValidMediaOrAssetUrl(url)) {
      throw new SeedanceValidationError(`URL de ${label} no válida ("${url}"). Usa https:// o asset://.`);
    }
  }
}

function collectSeedanceImages(input: SeedanceTransformInput): string[] {
  const imageUrls: string[] = [];
  if (input.faceRefUrl?.trim()) imageUrls.push(input.faceRefUrl.trim());
  if (input.objectRefUrl?.trim()) imageUrls.push(input.objectRefUrl.trim());
  if (Array.isArray(input.extraImageUrls)) {
    for (const extra of input.extraImageUrls) {
      if (extra?.trim()) imageUrls.push(extra.trim());
    }
  }
  return imageUrls;
}

/**
 * Valida estrictamente las entradas multimodales según las reglas de Seedance 2.0 en Apimart
 * y construye el payload listo para POST /v1/videos/generations.
 */
export function validateAndBuildSeedancePayload(input: SeedanceTransformInput): {
  payload: ApiMartSeedanceVideoPayload;
  estimatedCostUSD: number;
} {
  const opts = input.options ?? {};
  const { model, isMuse, is25Flash, size, resolution, duration } = validateSeedanceModelOptions(opts);
  const modelLabel = isMuse ? 'Muse Video 2.0 Ext' : is25Flash ? 'Seedance 2.5 Flash' : 'Seedance 2.0';

  const videoUrls = normalizeUrlArray(input.videoUrl);
  const maxVideos = isMuse || is25Flash ? 5 : 3;
  validateUrlList(videoUrls, maxVideos, 'video', `${modelLabel} admite como máximo ${maxVideos} videos de referencia en video_urls.`);
  if (typeof opts.videoDurationSec === 'number' && videoUrls.length > 0) {
    if (isMuse) {
      if (opts.videoDurationSec > 120) {
        throw new SeedanceValidationError(`El video base (${opts.videoDurationSec.toFixed(1)}s) supera el máximo de 120s de Muse Video 2.0 Ext.`);
      }
    } else if (is25Flash) {
      const minV = opts.omniReferenceTaskType === 'edit' ? 4 : 2;
      if (opts.videoDurationSec < minV || opts.videoDurationSec > 30.2) {
        throw new SeedanceValidationError(
          `El video base (${opts.videoDurationSec.toFixed(1)}s) debe durar entre ${minV}s y 30s para Seedance 2.5 Flash.`
        );
      }
    } else if (opts.videoDurationSec < 1.8 || opts.videoDurationSec > 15.2) {
      throw new SeedanceValidationError(
        `La duración acumulada del video base (${opts.videoDurationSec.toFixed(1)}s) debe estar entre 1.8s y 15.2s.`
      );
    }
  }

  const imageUrls = collectSeedanceImages(input);
  const imageWithRoles = opts.imageWithRoles ?? [];
  const maxImages = isMuse ? 20 : is25Flash ? 10 : 9;
  validateUrlList(imageUrls, maxImages, 'imagen de referencia', `${modelLabel} admite como máximo ${maxImages} imágenes de referencia en image_urls.`);
  if (!is25Flash && imageUrls.length > 0 && imageWithRoles.length > 0) {
    throw new SeedanceValidationError('No se puede combinar image_urls con image_with_roles simultáneamente.');
  }
  if (is25Flash && imageUrls.length + imageWithRoles.length > maxImages) {
    throw new SeedanceValidationError(`Seedance 2.5 Flash admite como máximo ${maxImages} imágenes combinadas entre image_urls e image_with_roles.`);
  }

  const audioUrls = normalizeUrlArray(input.audioUrl);
  const maxAudios = isMuse || is25Flash ? 5 : 3;
  validateUrlList(audioUrls, maxAudios, 'audio de referencia', `${modelLabel} admite como máximo ${maxAudios} archivos de audio de referencia en audio_urls.`);
  if (!isMuse && typeof opts.audioDurationSec === 'number' && audioUrls.length > 0) {
    const maxAudio = is25Flash ? 30 : 15;
    if (opts.audioDurationSec > maxAudio || (is25Flash && opts.audioDurationSec < 2)) {
      throw new SeedanceValidationError(
        `La duración acumulada del audio de referencia (${opts.audioDurationSec.toFixed(1)}s) debe estar dentro de ${is25Flash ? '2s–30s' : '≤15s'}.`
      );
    }
  }
  if (!isMuse && !is25Flash && audioUrls.length > 0 && videoUrls.length === 0 && imageUrls.length === 0) {
    throw new SeedanceValidationError(
      'Regla multimodal Seedance: El audio de referencia (audio_urls) solo puede enviarse junto con un video (video_urls) o imagen de referencia (image_urls).'
    );
  }
  if (!isMuse && !is25Flash && imageWithRoles.some((r) => r.role === 'first_frame' || r.role === 'last_frame') && (videoUrls.length > 0 || audioUrls.length > 0)) {
    throw new SeedanceValidationError(
      'Regla multimodal Seedance: Al usar first_frame / last_frame en image_with_roles, no están disponibles video_urls ni audio_urls.'
    );
  }

  const finalPrompt = buildSeedanceMultimodalPrompt({
    userPrompt: input.prompt,
    hasVideoRef: videoUrls.length > 0,
    hasFaceRef: Boolean(input.faceRefUrl?.trim()),
    hasObjectRef: Boolean(input.objectRefUrl?.trim()),
    hasAudioRef: audioUrls.length > 0,
    model,
  });
  if (model !== 'seedance-2.0-mini' && !isMuse && !is25Flash && finalPrompt.length > 4000) {
    throw new SeedanceValidationError(`El prompt supera el límite de 4000 caracteres para ${model} (${finalPrompt.length} caracteres).`);
  }

  const effectiveSize: SeedanceSize =
    is25Flash && (opts.omniReferenceTaskType === 'edit' || opts.omniReferenceTaskType === 'extend' || imageWithRoles.some((r) => r.role === 'first_frame' || r.role === 'last_frame'))
      ? 'adaptive'
      : size;

  const payload: ApiMartSeedanceVideoPayload = {
    model,
    prompt: finalPrompt,
    size: effectiveSize,
    resolution,
    duration,
    generate_audio: opts.generateAudio ?? true,
    nsfw_check: opts.nsfwCheck ?? false,
    ...(is25Flash && opts.omniReferenceTaskType ? { omni_reference_task_type: opts.omniReferenceTaskType } : {}),
    ...(is25Flash && opts.outputFormat ? { output_format: opts.outputFormat } : {}),
    ...(is25Flash ? { watermark: opts.watermark ?? false } : {}),
    ...(!isMuse && typeof opts.returnLastFrame === 'boolean' ? { return_last_frame: opts.returnLastFrame } : {}),
    ...(!isMuse && typeof opts.seed === 'number' ? { seed: opts.seed } : {}),
    ...(videoUrls.length > 0 ? { video_urls: videoUrls } : {}),
    ...(imageUrls.length > 0 ? { image_urls: imageUrls } : {}),
    ...(imageWithRoles.length > 0 ? { image_with_roles: imageWithRoles } : {}),
    ...(audioUrls.length > 0 ? { audio_urls: audioUrls } : {}),
  };

  const estOutSec = duration === -1 ? Math.max(4, Math.min(30, Math.round(opts.videoDurationSec ?? 10))) : duration;
  const inputSec = !isMuse && videoUrls.length > 0 ? (typeof opts.videoDurationSec === 'number' ? opts.videoDurationSec : estOutSec) : 0;
  return { payload, estimatedCostUSD: apimartVideoCostUSD(model, resolution, estOutSec, inputSec) };
}

/**
 * Controlador / Orquestador principal para Clonación y Reemplazo por Seedance 2.0.
 * Valida las referencias multimodales, construye el prompt técnico, envía la solicitud a Apimart
 * y (si waitForCompletion !== false) ejecuta el polling asíncrono hasta obtener el video final.
 */
export async function transformVideoSeedance(
  input: SeedanceTransformInput,
  apiKey?: string
): Promise<SeedanceTaskResult> {
  const { payload, estimatedCostUSD } = validateAndBuildSeedancePayload(input);
  const client = new ApiMartClient(apiKey);

  if (!client.isConfigured) {
    throw new ApiMartError('Falta APIMART_API_KEY en frontend/.env.local.', 400, 'missing_api_key');
  }

  const waitForCompletion = input.options?.waitForCompletion ?? true;
  if (!waitForCompletion) {
    const created = await client.createSeedanceVideoTask(payload);
    return {
      taskId: created.taskId,
      status: created.status,
      estimatedCostUSD,
      promptUsed: payload.prompt,
    };
  }

  const completed = await client.generateAndWaitSeedanceVideo(payload, {
    timeoutMs: input.options?.timeoutMs ?? 300_000,
    pollIntervalMs: input.options?.pollIntervalMs ?? 4_000,
  });

  return {
    taskId: completed.taskId,
    status: completed.status,
    progress: completed.progress ?? 100,
    videoUrl: completed.videoUrl,
    lastFrameUrl: completed.lastFrameUrl,
    costUSD: completed.costUSD ?? estimatedCostUSD,
    creditsCost: completed.creditsCost,
    estimatedCostUSD,
    actualTimeSec: completed.actualTime,
    promptUsed: payload.prompt,
  };
}

export class FaceSwapService {
  /**
   * Ejecuta el flujo de Clonación y Reemplazo multimodal con Seedance 2.0 vía Apimart.
   */
  async transformVideoSeedance(input: SeedanceTransformInput, apiKey?: string): Promise<SeedanceTaskResult> {
    return transformVideoSeedance(input, apiKey);
  }

  /**
   * Inicia el proceso legacy de Face Swap.
   */
  async startFaceSwap(request: FaceSwapJobRequest): Promise<FaceSwapJobResponse> {
    if (!request.baseVideoUrl && !request.baseVideoFile) {
      throw new Error('Se requiere un video base (URL o archivo).');
    }
    if (!request.targetFaceImageUrl && !request.targetFaceImageFile) {
      throw new Error('Se requiere una imagen del rostro objetivo (URL o archivo).');
    }

    return {
      jobId: `swap_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      status: 'queued',
      provider: request.provider || 'seedance',
      createdAt: new Date().toISOString(),
      estimatedSeconds: 45,
    };
  }

  async getJobStatus(jobId: string): Promise<FaceSwapStatusResponse> {
    const client = new ApiMartClient();
    if (client.isConfigured) {
      const status = await client.getVideoTaskStatus(jobId);
      return {
        jobId,
        status: status.status === 'completed' ? 'succeeded' : status.status,
        progressPercent: status.progress ?? (status.status === 'completed' ? 100 : 50),
        resultVideoUrl: status.videoUrl,
        error: status.errorMessage,
      };
    }
    return {
      jobId,
      status: 'processing',
      progressPercent: 65,
    };
  }
}

export const faceSwapService = new FaceSwapService();
