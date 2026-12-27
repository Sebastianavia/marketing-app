import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { assertAppUiRequest } from '@/lib/director/local-guard';
import { EFFECT_PRESETS, localVoiceDefaults, setLocalVoiceDefaults, VoiceStudioError } from '@/lib/voice/voicestudio';
import { vsError } from '../http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Motor y acabado predeterminados de la voz local (los usa Voice Studio y Claude del editor). */
export async function GET() {
  try {
    return NextResponse.json(await localVoiceDefaults());
  } catch (err) {
    return vsError(err, 'No se pudieron leer los predeterminados.');
  }
}

const Body = z.object({ motor: z.string().min(2).max(40), efecto: z.enum(EFFECT_PRESETS) });

/** Guarda el predeterminado. Solo desde la ventana de Lulo. */
export async function PUT(req: NextRequest) {
  try {
    assertAppUiRequest(req);
    const parsed = Body.safeParse(await req.json().catch(() => null));
    if (!parsed.success) throw new VoiceStudioError('Motor o acabado no válido.', 400);
    return NextResponse.json(await setLocalVoiceDefaults(parsed.data));
  } catch (err) {
    return vsError(err, 'No se pudo guardar el predeterminado.');
  }
}
