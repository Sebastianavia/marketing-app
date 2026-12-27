import { NextRequest } from 'next/server';
import { historyAudio } from '@/lib/voice/voicestudio';
import { vsError } from '../../http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Reproduce o descarga un audio del historial (?id=, &descargar=1). Solo archivos anotados en el historial. */
export async function GET(req: NextRequest) {
  try {
    const a = await historyAudio(req.nextUrl.searchParams.get('id') ?? '');
    const download = req.nextUrl.searchParams.get('descargar') === '1';
    return new Response(new Uint8Array(a.data), {
      headers: {
        'Content-Type': a.tipo,
        'Content-Length': String(a.data.length),
        'Cache-Control': 'private, max-age=3600',
        ...(download ? { 'Content-Disposition': `attachment; filename="${a.nombre.replace(/[^\w.-]/g, '_')}"` } : {}),
      },
    });
  } catch (err) {
    return vsError(err, 'No se pudo leer el audio.');
  }
}
