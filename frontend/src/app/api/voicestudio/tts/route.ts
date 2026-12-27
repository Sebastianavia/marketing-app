import fs from 'fs/promises';
import { NextRequest } from 'next/server';
import { z } from 'zod';
import { assertAppUiRequest } from '@/lib/director/local-guard';
import { EFFECT_PRESETS, generateLocalSpeech, VoiceStudioError } from '@/lib/voice/voicestudio';
import { vsError } from '../http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 1200;

const Body = z.object({
  texto: z.string().trim().min(1).max(8000),
  vozId: z.string().max(64).optional(),
  idioma: z.string().max(40).optional(),
  velocidad: z.number().min(0.5).max(2).optional(),
  motor: z.string().max(40).optional(),
  estilo: z.string().max(300).optional(),
  efecto: z.enum(EFFECT_PRESETS).optional(),
  calidad: z.enum(['maxima', 'rapida']).optional(),
});

/** Locución gratis con VoiceStudio en este PC. Devuelve el MP3 (también queda en la biblioteca). Solo desde la app. */
export async function POST(req: NextRequest) {
  try {
    assertAppUiRequest(req);
    const parsed = Body.safeParse(await req.json().catch(() => null));
    if (!parsed.success) throw new VoiceStudioError('Datos no válidos: falta el texto o algún valor está fuera de rango.', 400);
    const r = await generateLocalSpeech({ ...parsed.data, tool: 'voice-studio' });
    const mp3 = await fs.readFile(r.archivo);
    return new Response(new Uint8Array(mp3), {
      status: 200,
      headers: {
        'Content-Type': 'audio/mpeg',
        'Content-Length': String(mp3.length),
        'X-Duration-Seconds': String(r.segundos),
        'X-Saved-Path': encodeURIComponent(r.archivo),
        ...(r.segundosCalculo ? { 'X-Gen-Seconds': String(r.segundosCalculo) } : {}),
        'X-Engine': r.motor,
        ...(r.textoPerdido ? { 'X-Dropped-Text': encodeURIComponent(r.textoPerdido) } : {}),
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    return vsError(err, 'No se pudo generar el audio con VoiceStudio.');
  }
}
