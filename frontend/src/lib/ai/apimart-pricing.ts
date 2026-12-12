import { APIMART_VIDEO_PRICES, apimartVideoCostUSD, type VideoPriceTable } from '@/config/seedance-pricing';

/**
 * Precios vivos de Apimart (lista pública, sin clave): GET https://api.apimart.ai/api/pricing/model?model=<id>.
 * Se cachean 1 h; si falla la red se usa la tabla de `config/seedance-pricing.ts`.
 */

const TTL = 60 * 60_000;
const g = globalThis as unknown as { __luloApimartPrices?: Map<string, { at: number; prices: VideoPriceTable }> };
const cache = (g.__luloApimartPrices ??= new Map());

async function livePrices(model: string): Promise<VideoPriceTable | null> {
  const hit = cache.get(model);
  if (hit && Date.now() - hit.at < TTL) return hit.prices;
  try {
    const r = await fetch(`https://api.apimart.ai/api/pricing/model?model=${encodeURIComponent(model)}`, { signal: AbortSignal.timeout(6000) });
    const data = (await r.json()) as { data?: { resolution_prices?: Record<string, number> } };
    const raw = data?.data?.resolution_prices;
    if (!raw || typeof raw !== 'object') return null;
    const prices: VideoPriceTable = {};
    for (const [k, v] of Object.entries(raw)) if (typeof v === 'number' && v > 0) prices[k.toLowerCase()] = v;
    if (!Object.keys(prices).length) return null;
    // Omni no publica precio de entrada: se mantiene el prudente de la tabla
    for (const [k, v] of Object.entries(APIMART_VIDEO_PRICES[model] ?? {})) if (!(k in prices)) prices[k] = v;
    cache.set(model, { at: Date.now(), prices });
    return prices;
  } catch {
    return null;
  }
}

/** Costo estimado con precios vivos (o los de la tabla si no hay red). */
export async function apimartVideoCostLive(model: string, resolution: string, outSec: number, inputVideoSec = 0): Promise<number> {
  const live = await livePrices(model);
  return apimartVideoCostUSD(model, resolution, outSec, inputVideoSec, live ? { ...APIMART_VIDEO_PRICES, [model]: live } : APIMART_VIDEO_PRICES);
}
