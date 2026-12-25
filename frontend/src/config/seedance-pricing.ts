/**
 * Precios de Seedance 2.0 y Gemini Omni Flash en Apimart (USD por segundo, precio de LISTA).
 * Fuente: GET https://api.apimart.ai/api/pricing/model?model=<id> → `resolution_prices` (12 dic 2026).
 * Apimart cobra el resultado por segundo según la resolución y, si se sube un video, ADEMÁS los segundos
 * de ese video (claves «-input»). Con estos números, 7 s de Seedance 2.0 a 720p sobre ~4,5 s de video
 * = 7 × 0,37 + 4,5 × 0,0929 ≈ $3,02, lo que cobró Apimart de verdad (la tabla antigua decía $0,066/s).
 * Archivo puro (cliente y servidor). El servidor puede refrescarlo con `lib/ai/apimart-pricing.ts`.
 */

export type VideoPriceTable = Record<string, number>;

export const APIMART_VIDEO_PRICES: Record<string, VideoPriceTable> = {
  'muse-video-2-ext': { '720p': 0.015, '720p-input': 0 },
  'muse-video-ext': { '720p': 0.015, '720p-input': 0 },
  'seedance-2-5-flash': { '480p': 0.07227, '720p': 0.16249, '480p-input': 0.04398, '720p-input': 0.09887 },
  'doubao-seedance-2-5-flash': { '480p': 0.07227, '720p': 0.16249, '480p-input': 0.04398, '720p-input': 0.09887 },
  'seedance-2.0': { '480p': 0.17, '720p': 0.37, '1080p': 0.37, '4k': 0.78, '480p-input': 0.0432, '720p-input': 0.0929, '1080p-input': 0.2284, '4k-input': 0.4666 },
  'seedance-2.0-fast': { '480p': 0.0562, '720p': 0.1, '480p-input': 0.0331, '720p-input': 0.0713 },
  'seedance-2.0-mini': { '480p': 0.022689, '720p': 0.0694, '480p-input': 0.01381, '720p-input': 0.0297 },
  // Omni no publica precio por video de entrada: se presupuesta igual que la salida (prudente)
  'gemini-omni-flash-preview': { '720p': 0.1, '720p-input': 0.1 },
};

/** Costo estimado: segundos del resultado × precio de la resolución + segundos del video subido × precio «-input». */
export function apimartVideoCostUSD(
  model: string,
  resolution: string,
  outSec: number,
  inputVideoSec = 0,
  table: Record<string, VideoPriceTable> = APIMART_VIDEO_PRICES
): number {
  const prices = table[model] ?? APIMART_VIDEO_PRICES[model];
  if (!prices) return 0;
  const res = resolution.toLowerCase();
  const out = prices[res] ?? Math.max(...Object.entries(prices).filter(([k]) => !k.endsWith('-input')).map(([, v]) => v));
  const inp = inputVideoSec > 0 ? (prices[`${res}-input`] ?? out) : 0;
  return Math.round((outSec * out + inputVideoSec * inp) * 10000) / 10000;
}

/** Precio por segundo del resultado (para mostrar). */
export function apimartPerSecond(model: string, resolution: string): number {
  return APIMART_VIDEO_PRICES[model]?.[resolution.toLowerCase()] ?? 0;
}
