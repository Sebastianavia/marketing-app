import { NextResponse } from 'next/server';
import { ForbiddenError } from '@/lib/director/local-guard';
import { errorMessage } from '@/lib/errors';
import { VoiceStudioError } from '@/lib/voice/voicestudio';

/** Respuesta de error común de las rutas de VoiceStudio. */
export function vsError(err: unknown, fallback: string) {
  if (err instanceof ForbiddenError) return NextResponse.json({ error: 'Solo desde la ventana de Lulo Studio.' }, { status: 403 });
  const status = err instanceof VoiceStudioError ? err.status : 500;
  return NextResponse.json({ error: errorMessage(err, fallback) }, { status });
}
