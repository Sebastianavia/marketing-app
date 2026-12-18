import path from 'path';
import { NextRequest, NextResponse } from 'next/server';
import { assertAppUiRequest } from '@/lib/director/local-guard';
import { EditError } from '@/lib/editor/edit-store';
import { editorError } from '@/lib/editor/http';
import { VIDEO_EXTENSIONS } from '@/lib/editor/actions';
import { deleteUploadedPart, saveUploadedPart } from '@/lib/editor/parts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 900;

/**
 * Subida de UNO de los videos de una edición con varios. El cuerpo es el video y el nombre va en
 * la cabecera `X-Archivo` (codificado). Devuelve el id que luego se manda en `partes` al crear.
 */
export async function POST(req: NextRequest) {
  try {
    assertAppUiRequest(req);
    let nombre = '';
    try {
      nombre = decodeURIComponent(req.headers.get('x-archivo') ?? '').slice(0, 200);
    } catch {
      nombre = '';
    }
    const ext = path.extname(nombre).toLowerCase();
    if (!nombre || !VIDEO_EXTENSIONS.includes(ext)) throw new EditError(`Formato no admitido (${ext || 'sin extensión'}). Usa ${VIDEO_EXTENSIONS.join(', ')}.`);
    if (!req.body) throw new EditError('No llegó ningún video.');
    const subida = await saveUploadedPart(nombre, ext, req.body);
    return NextResponse.json({ subida });
  } catch (err) {
    return editorError(err, 'No se pudo subir el video.');
  }
}

/** Quita una subida que la persona descartó antes de crear la edición. */
export async function DELETE(req: NextRequest) {
  try {
    assertAppUiRequest(req);
    await deleteUploadedPart(req.nextUrl.searchParams.get('id') ?? '');
    return NextResponse.json({ ok: true });
  } catch (err) {
    return editorError(err, 'No se pudo quitar el video.');
  }
}
