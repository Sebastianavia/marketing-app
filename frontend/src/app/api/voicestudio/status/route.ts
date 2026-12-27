import { NextRequest, NextResponse } from 'next/server';
import { assertAppUiRequest } from '@/lib/director/local-guard';
import { ensureVoiceStudio, voiceStudioStatus } from '@/lib/voice/voicestudio';
import { vsError } from '../http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 240;

/** Estado de VoiceStudio (voz local gratis): instalado, activo, versión y dispositivo. */
export async function GET() {
  try {
    return NextResponse.json(await voiceStudioStatus());
  } catch (err) {
    return vsError(err, 'No se pudo comprobar VoiceStudio.');
  }
}

/** Arranca el servidor de VoiceStudio sin ventana (si no está ya). Solo desde la app. */
export async function POST(req: NextRequest) {
  try {
    assertAppUiRequest(req);
    await ensureVoiceStudio();
    return NextResponse.json(await voiceStudioStatus());
  } catch (err) {
    return vsError(err, 'No se pudo arrancar VoiceStudio.');
  }
}
