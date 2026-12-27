import { NextResponse } from 'next/server';
import { localVoiceHistory } from '@/lib/voice/voicestudio';
import { vsError } from '../http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Historial de audios de voz local agrupado por el dueño de la voz clonada. */
export async function GET() {
  try {
    return NextResponse.json({ grupos: await localVoiceHistory() });
  } catch (err) {
    return vsError(err, 'No se pudo leer el historial.');
  }
}
