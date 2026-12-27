import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { NextRequest, NextResponse } from 'next/server';
import { assertAppUiRequest } from '@/lib/director/local-guard';
import { cloneVoice, deleteVoice, listEngines, listVoices, VoiceStudioError } from '@/lib/voice/voicestudio';
import { vsError } from '../http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const MAX_BYTES = 200 * 1024 * 1024;

/** Voces de VoiceStudio (las mismas que en el programa) y motores instalados. */
export async function GET() {
  try {
    const [voces, motores] = await Promise.all([listVoices(), listEngines(true)]);
    return NextResponse.json({ voces, motores });
  } catch (err) {
    return vsError(err, 'No se pudieron leer las voces de VoiceStudio.');
  }
}

/** Clona una voz (multipart: nombre, idioma, transcripcion opcional, archivo de audio o video). Solo desde la app. */
export async function POST(req: NextRequest) {
  let tmpDir: string | null = null;
  try {
    assertAppUiRequest(req);
    const form = await req.formData();
    const file = form.get('archivo');
    if (!(file instanceof File) || file.size === 0) throw new VoiceStudioError('Sube un audio con la voz (5–20 s).', 400);
    if (file.size > MAX_BYTES) throw new VoiceStudioError('El archivo pesa más de 200 MB.', 400);
    tmpDir = await fs.mkdtemp(path.join(/*turbopackIgnore: true*/ os.tmpdir(), 'lulo-vs-up-'));
    const ext = path.extname(file.name).replace(/[^.\w]/g, '').slice(0, 8) || '.bin';
    const src = path.join(/*turbopackIgnore: true*/ tmpDir, `muestra${ext}`);
    await fs.writeFile(src, Buffer.from(await file.arrayBuffer()));
    const num = (k: string) => {
      const v = Number(form.get(k));
      return Number.isFinite(v) && form.get(k) !== null && form.get(k) !== '' ? v : undefined;
    };
    const voz = await cloneVoice({
      nombre: String(form.get('nombre') ?? ''),
      idioma: String(form.get('idioma') ?? '') || undefined,
      transcripcion: String(form.get('transcripcion') ?? '') || undefined,
      audioPath: src,
      desde: num('desde'),
      hasta: num('hasta'),
    });
    return NextResponse.json({ voz });
  } catch (err) {
    return vsError(err, 'No se pudo clonar la voz.');
  } finally {
    if (tmpDir) await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Borra una voz de VoiceStudio (?id=). Solo desde la app. */
export async function DELETE(req: NextRequest) {
  try {
    assertAppUiRequest(req);
    await deleteVoice(req.nextUrl.searchParams.get('id') ?? '');
    return NextResponse.json({ ok: true });
  } catch (err) {
    return vsError(err, 'No se pudo borrar la voz.');
  }
}
