import { z } from 'zod';
import { saveGenerated, localMediaUrl } from '@/lib/storage/generated-library';
import { recordUsage, assertWithinDailyLimit } from '@/lib/usage/usage-store';
import { getSettings } from '@/lib/data/settings';
import {
  getImageModel,
  getModelAspectRatios,
  getModelPixelDimensions,
  isValidImageModelId,
  REALISM_SUFFIX,
} from '@/config/image-models';
import { autoSaveProject } from '@/lib/storage/auto-project';
import { avatarReferenceDataUrls } from '@/lib/avatars/avatar-store';
import { ApiMartClient, ApiMartError } from '@/lib/ai/apimart';
import { GenerationError, assertApimartKey, assertOpenRouterKey } from './errors';

/**
 * Generación de imágenes multi-proveedor:
 * - Apimart (POST /v1/images/generations + GET /v1/tasks/{task_id}): modelo GPT Image 2 (`gpt-image-2` / `gpt-image-2-ext`).
 * - OpenRouter Image API (POST /api/v1/images): Seedream 5.0 Flash, Nano Banana 2.1, Seedream 4.5.
 * Compartida por la ruta /api/images/generate (Creación de imágenes) y el Director.
 * Las referencias van como data URLs base64 o URLs públicas. Cada imagen se guarda en la
 * biblioteca y se registra en Costos con el costo real dinámico del proveedor.
 */

export const ImageRequestSchema = z.object({
  model: z.string().refine((m) => isValidImageModelId(m), 'Modelo no válido.'),
  prompt: z.string().trim().min(3, 'Escribe qué imagen quieres.').max(4000),
  references: z
    .array(z.string().max(42_000_000, 'Cada imagen debe pesar menos de 30 MB.'))
    .max(15, 'Se admiten hasta 15 imágenes de referencia.')
    .default([]),
  aspectRatio: z.string().max(20).optional(),
  resolution: z.string().max(5).default('2K'),
  count: z.number().int().min(1).max(4).default(1),
  realism: z.boolean().default(true),
  /** Avatar guardado: sus fotos van primero como referencias de identidad. */
  avatarId: z.string().max(120).optional(),
  /** Opciones adicionales de Apimart (GPT-Image-2 / Nano Banana Pro). */
  nsfwCheck: z.boolean().optional(),
  officialFallback: z.boolean().optional(),
});

export type ImageRequest = z.infer<typeof ImageRequestSchema>;

export interface GeneratedImage {
  url: string;
  path: string;
  costUSD: number;
  creditsCost?: number;
  estimated?: boolean;
  taskId?: string;
  actualTimeSec?: number;
  resolution?: string;
  aspectRatio?: string;
  pixelDimensions?: string | null;
}

export interface ImageResult {
  images: GeneratedImage[];
  errors: string[];
  sent: {
    avatar: string | null;
    avatarPhotos: number;
    extraRefs: number;
    provider: 'apimart' | 'openrouter';
    model: string;
    aspectRatio: string;
    resolution: string;
    pixelDimensions: string | null;
  };
}

export interface ImageOptions {
  /** Herramienta que aparece en Costos. */
  tool?: string;
  /** Crear la carpeta de Proyectos → Creación de imágenes (la ruta sí; el Director guarda en su producción). */
  saveProject?: boolean;
  productionId?: string;
}

/** Costo y créditos de catálogo por imagen para el modelo y la resolución pedidos. */
export function imageUnitPrice(modelId: string, resolution: string) {
  const spec = getImageModel(modelId);
  const upper = resolution.toUpperCase();
  const res = spec.resolutions.includes(upper) ? upper : spec.defaultResolution ?? spec.resolutions[0];
  const unit = spec.pricePerImage[res] ?? Object.values(spec.pricePerImage)[0];
  const credits = spec.creditsPerImage?.[res];
  return { spec, resolution: res, unit, credits };
}

type ImageSpec = ReturnType<typeof imageUnitPrice>['spec'];

/** Proporción que se pide al proveedor: la elegida si el modelo la admite (o tamaño en píxeles en Apimart); si no, la de por defecto. */
function resolveAspect(spec: ImageSpec, requested: string | undefined): string {
  const allowedAspects = getModelAspectRatios(spec);
  const requestedAspect = requested?.trim() || spec.defaultAspectRatio || '9:16';
  const isCustomPixelSize = spec.provider === 'apimart' && /^\d{3,4}x\d{3,4}$/i.test(requestedAspect);
  return allowedAspects.includes(requestedAspect) || isCustomPixelSize ? requestedAspect : spec.defaultAspectRatio || allowedAspects[0] || '9:16';
}

/** Avatar: sus fotos ocupan los primeros huecos (portada primero) y el resto queda para las referencias extra. */
async function withAvatar(body: ImageRequest, spec: ImageSpec): Promise<{ references: string[]; identity: string; avatarLabel: string }> {
  if (!body.avatarId) return { references: body.references, identity: '', avatarLabel: '' };
  const free = spec.maxRefs - body.references.length;
  if (free < 1) {
    throw new GenerationError(`Con un avatar quedan ${spec.maxRefs - 1} huecos para referencias extra; quita alguna.`);
  }
  const { avatar, urls } = await avatarReferenceDataUrls(body.avatarId, free);
  if (!urls.length) throw new GenerationError(`El avatar "${avatar.name}" no tiene fotos todavía.`);
  const n = urls.length;
  const identity =
    `${n === 1 ? 'La imagen de referencia 1 es una foto' : `Las imágenes de referencia 1 a ${n} son fotos`} de la misma persona, a quien llamamos ${avatar.name}` +
    `${avatar.description ? ` (${avatar.description})` : ''}. ` +
    'La persona de la imagen generada debe ser exactamente ella: mismo rostro y rasgos, tono de piel, color y forma del cabello, edad y complexión. ' +
    'No la cambies, no la embellezcas ni la conviertas en otra persona; no copies el fondo ni la ropa de esas fotos salvo que se pida.' +
    (body.references.length
      ? ` Las imágenes ${n + 1} a ${n + body.references.length} son referencias adicionales (producto, ropa, lugar o estilo).`
      : '') +
    '\n\nEscena: ';
  return { references: [...urls, ...body.references], identity, avatarLabel: ` · avatar ${avatar.name}` };
}

/** Todo lo que necesita una tanda de imágenes, ya resuelto. */
interface ImageJob {
  body: ImageRequest;
  opts: ImageOptions;
  tool: string;
  spec: ImageSpec;
  resolution: string;
  unit: number;
  estimatedCredits: number | undefined;
  aspectRatio: string;
  pixelDimensions: string | null;
  references: string[];
  avatarLabel: string;
  prompt: string;
  key: string;
  out: GeneratedImage[];
  errors: string[];
}

/** Descripción de una imagen en Costos. */
function usageDescription(job: ImageJob, extra = ''): string {
  const { body } = job;
  return `Imagen ${job.resolution} ${job.aspectRatio}${extra}${job.avatarLabel}${body.references.length ? ` · ${body.references.length} ref.` : ''} · "${body.prompt.slice(0, 60)}${body.prompt.length > 60 ? '…' : ''}"`;
}

/** Intento fallido (sin cobro) en Costos. */
function recordFailedImage(job: ImageJob, provider: 'apimart' | 'openrouter', msg: string) {
  return recordUsage({
    tool: job.tool,
    kind: 'image',
    provider,
    model: job.spec.id,
    description: `Imagen falló: ${String(msg).slice(0, 80)}`,
    units: 0,
    unit: 'imágenes',
    costUSD: 0,
    estimated: false,
    status: 'failed',
    productionId: job.opts.productionId,
  });
}

/** Descarga, guarda y registra las imágenes de una tarea de Apimart. */
async function saveApimartImages(job: ImageJob, taskResult: Awaited<ReturnType<ApiMartClient['generateAndWaitImages']>>) {
  const perImageRealCost =
    typeof taskResult.costUSD === 'number' && taskResult.costUSD >= 0 ? taskResult.costUSD / Math.max(1, taskResult.imageUrls.length) : null;
  const perImageCredits =
    typeof taskResult.creditsCost === 'number' && taskResult.creditsCost >= 0 ? taskResult.creditsCost / Math.max(1, taskResult.imageUrls.length) : job.estimatedCredits;
  for (const imgUrl of taskResult.imageUrls) {
    const imgRes = await fetch(imgUrl);
    if (!imgRes.ok) {
      throw new ApiMartError(`No se pudo descargar la imagen generada desde Apimart (HTTP ${imgRes.status}).`, 502);
    }
    const contentType = imgRes.headers.get('content-type') || 'image/png';
    const ext = contentType.includes('jpeg') || imgUrl.toLowerCase().endsWith('.jpg') ? 'jpg' : 'png';
    const buffer = Buffer.from(await imgRes.arrayBuffer());
    const savedPath = await saveGenerated('image', buffer, ext, crypto.randomUUID());
    const costUSD = perImageRealCost ?? job.unit;
    const creditNote = typeof perImageCredits === 'number' ? ` · ${perImageCredits.toFixed(4)} créd.` : '';
    await recordUsage({
      tool: job.tool,
      kind: 'image',
      provider: 'apimart',
      model: job.spec.id,
      description: usageDescription(job, creditNote),
      units: 1,
      unit: 'imagen',
      costUSD,
      estimated: perImageRealCost === null,
      filePath: savedPath,
      productionId: job.opts.productionId,
    });
    job.out.push({
      url: localMediaUrl(savedPath),
      path: savedPath,
      costUSD,
      creditsCost: perImageCredits,
      estimated: perImageRealCost === null,
      taskId: taskResult.taskId,
      actualTimeSec: taskResult.actualTime,
      resolution: job.resolution,
      aspectRatio: job.aspectRatio,
      pixelDimensions: job.pixelDimensions,
    });
  }
}

/** Apimart: una tarea por imagen, en paralelo. Clave inválida, sin saldo o petición mala cortan la tanda. */
async function runApimartImages(job: ImageJob) {
  const { body, spec } = job;
  const client = new ApiMartClient(job.key);
  const modelForApi = spec.aliases?.includes(body.model) ? body.model : spec.id;
  const formattedResolution = spec.resolutionCase === 'upper' ? job.resolution.toUpperCase() : job.resolution.toLowerCase();
  const tasks = Array.from({ length: body.count }, async () => {
    try {
      const taskResult = await client.generateAndWaitImages({
        model: modelForApi,
        prompt: job.prompt,
        n: 1,
        size: job.aspectRatio,
        resolution: formattedResolution,
        imageUrls: job.references.length ? job.references : undefined,
        nsfwCheck: body.nsfwCheck,
        officialFallback: body.officialFallback,
      });
      await saveApimartImages(job, taskResult);
    } catch (err) {
      if (err instanceof ApiMartError && (err.status === 401 || err.status === 402 || err.status === 400)) {
        throw new GenerationError(err.message, err.status, err.errorType);
      }
      const msg = err instanceof Error ? err.message : 'Error generando imagen en Apimart.';
      job.errors.push(msg);
      await recordFailedImage(job, 'apimart', msg);
    }
  });
  await Promise.all(tasks);
}

/** OpenRouter Image API: una imagen por llamada, una tras otra. */
async function runOpenRouterImages(job: ImageJob) {
  const { spec } = job;
  for (let i = 0; i < job.body.count; i++) {
    const res = await fetch('https://openrouter.ai/api/v1/images', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${job.key}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000',
        'X-Title': 'Lulo Studio Desktop - Imágenes',
      },
      body: JSON.stringify({
        model: spec.id,
        prompt: job.prompt,
        resolution: job.resolution,
        aspect_ratio: job.aspectRatio,
        ...(job.references.length ? { input_references: job.references.map((url) => ({ type: 'image_url', image_url: { url } })) } : {}),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = data?.error?.message || data?.message || `OpenRouter respondió ${res.status}`;
      if (res.status === 401 || res.status === 403) {
        throw new GenerationError(`La clave de OpenRouter no es válida o expiró (${msg}). Cámbiala en OPENROUTER_API_KEY y reinicia la app.`, 401);
      }
      job.errors.push(
        /exceeded your current quota|resource has been exhausted|rate.?limit/i.test(String(msg))
          ? `${spec.name} está saturado en este momento (el proveedor se quedó sin cupo; no se te cobró). Prueba en unos minutos o usa otro modelo.`
          : msg
      );
      await recordFailedImage(job, 'openrouter', msg);
      continue;
    }
    const item = Array.isArray(data?.data) ? data.data[0] : null;
    if (!item?.b64_json) {
      job.errors.push('El proveedor no devolvió la imagen.');
      continue;
    }
    const ext = String(item.media_type || 'image/png').includes('jpeg') ? 'jpg' : 'png';
    const path = await saveGenerated('image', Buffer.from(item.b64_json, 'base64'), ext, crypto.randomUUID());
    const realCost = typeof data?.usage?.cost === 'number' ? data.usage.cost : null;
    const costUSD = realCost ?? job.unit;
    await recordUsage({
      tool: job.tool,
      kind: 'image',
      provider: 'openrouter',
      model: spec.id,
      description: usageDescription(job),
      units: 1,
      unit: 'imagen',
      costUSD,
      estimated: realCost === null,
      filePath: path,
      productionId: job.opts.productionId,
    });
    job.out.push({ url: localMediaUrl(path), path, costUSD, estimated: realCost === null, resolution: job.resolution, aspectRatio: job.aspectRatio, pixelDimensions: job.pixelDimensions });
  }
}

/** Proyectos → Creación de imágenes: una carpeta por tanda, con las imágenes y el prompt dentro. */
async function saveImageProject(job: ImageJob) {
  const { body } = job;
  await autoSaveProject(
    'Imagenes',
    body.prompt.split(/[.,\n]/)[0].slice(0, 40) || 'Imagen',
    {
      title: body.prompt.slice(0, 80),
      prompt: body.prompt,
      ratio: job.aspectRatio,
      avatarName: job.avatarLabel ? job.avatarLabel.replace(' · avatar ', '') : undefined,
      modelUsed: job.spec.id,
      finalCostUSD: Math.round(job.out.reduce((t, x) => t + x.costUSD, 0) * 10000) / 10000,
      audioMode: 'local',
    },
    { imagePaths: job.out.map((x) => x.path) }
  );
}

export async function generateImages(body: ImageRequest, opts: ImageOptions = {}): Promise<ImageResult> {
  const { spec, resolution, unit, credits: estimatedCredits } = imageUnitPrice(body.model, body.resolution);
  const aspectRatio = resolveAspect(spec, body.aspectRatio);
  const pixelDimensions = getModelPixelDimensions(spec, aspectRatio, resolution);

  if (body.references.length > spec.maxRefs) {
    throw new GenerationError(`${spec.name} acepta hasta ${spec.maxRefs} imágenes de referencia.`);
  }
  // Validar clave según el proveedor del modelo seleccionado
  const key = spec.provider === 'openrouter' ? assertOpenRouterKey() : assertApimartKey();

  const settings = await getSettings();
  await assertWithinDailyLimit(unit * body.count, settings.dailyLimitUSD);

  const { references, identity, avatarLabel } = await withAvatar(body, spec);
  const scene = `${identity}${body.prompt}`;
  const job: ImageJob = {
    body,
    opts,
    tool: opts.tool ?? 'image-studio',
    spec,
    resolution,
    unit,
    estimatedCredits,
    aspectRatio,
    pixelDimensions,
    references,
    avatarLabel,
    prompt: body.realism ? `${scene}\n\n${REALISM_SUFFIX}` : scene,
    key,
    out: [],
    errors: [],
  };

  if (spec.provider === 'apimart') await runApimartImages(job);
  else await runOpenRouterImages(job);

  const { out, errors } = job;
  if (out.length && opts.saveProject !== false) await saveImageProject(job);
  if (!out.length) {
    throw new GenerationError(errors[0] || 'No se pudo generar la imagen.', 502);
  }
  return {
    images: out,
    errors,
    sent: {
      avatar: avatarLabel ? avatarLabel.replace(' · avatar ', '') : null,
      avatarPhotos: references.length - body.references.length,
      extraRefs: body.references.length,
      provider: spec.provider,
      model: spec.id,
      aspectRatio,
      resolution,
      pixelDimensions,
    },
  };
}
