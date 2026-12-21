import { ffmpeg } from './media';

/** Volumen integrado (LUFS) y pico real (dBTP) de un archivo. */
export async function measureLoudness(file: string, maxSeconds?: number): Promise<{ lufs: number; tp: number }> {
  const out = await ffmpeg({
    args: ['-hide_banner', '-nostats', ...(maxSeconds ? ['-t', String(maxSeconds)] : []), '-i', file, '-af', 'ebur128=peak=true', '-f', 'null', '-'],
    timeoutMs: 5 * 60 * 1000,
  });
  const summary = out.slice(out.lastIndexOf('Summary:'));
  const i = /I:\s+(-?[\d.]+|-inf) LUFS/.exec(summary);
  const tp = /Peak:\s+(-?[\d.]+|-inf) dBFS/.exec(summary);
  const num = (m: RegExpExecArray | null) => (m && m[1] !== '-inf' ? Number(m[1]) : -70);
  return { lufs: num(i), tp: num(tp) };
}

/**
 * Volumen final por red (LUFS integrados). Instagram y YouTube normalizan a ≈ −14: más fuerte no
 * suena más alto, solo se aplasta. TikTok normaliza menos: −13 sin perder dinámica.
 */
export const LOUDNESS_BY_NETWORK: Record<string, number> = { instagram: -14, shorts: -14, tiktok: -13 };
