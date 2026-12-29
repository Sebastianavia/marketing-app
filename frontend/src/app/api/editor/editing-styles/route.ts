import { NextResponse } from 'next/server';
import { listEditingStyles } from '@/lib/editor/editing-styles';
import { resolveYtDlp } from '@/lib/editor/style-extractor';
import { editorError } from '@/lib/editor/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Lista todos los estilos de edición extraídos y si `yt-dlp` está disponible para enlaces sociales. */
export async function GET() {
  try {
    const [{ styles, compartido, aviso, nubeDisponible }, ytdlp] = await Promise.all([listEditingStyles(), resolveYtDlp()]);
    return NextResponse.json({
      styles,
      compartido,
      nubeDisponible,
      aviso: aviso ?? null,
      ytdlpDisponible: Boolean(ytdlp),
    });
  } catch (err) {
    return editorError(err, 'No se pudieron cargar los estilos de edición.');
  }
}
