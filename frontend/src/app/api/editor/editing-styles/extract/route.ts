import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { assertAppUiRequest } from '@/lib/director/local-guard';
import { FreeQuotaError } from '@/lib/ai/orchestrator';
import { EditingStyleError } from '@/lib/editor/editing-styles';
import { extractEditingStyle } from '@/lib/editor/style-extractor';
import { editorError } from '@/lib/editor/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const UrlBodySchema = z.object({
  url: z.string().trim().min(5).max(1500),
  name: z.string().trim().max(80).optional(),
  brandId: z.string().trim().max(80).optional(),
  ambito: z.enum(['local', 'nube']).optional(),
});

/**
 * Extrae un Estilo de Edición desde:
 *  - `multipart/form-data`: campo `video` (archivo MP4/MOV/WEBM...) + opcional `name`, `brandId`, `ambito` (local|nube)
 *  - `application/json`: `{ url, name?, brandId? }` (Instagram, TikTok, YouTube Shorts, enlace directo)
 */
export async function POST(req: NextRequest) {
  try {
    assertAppUiRequest(req);
    const ct = req.headers.get('content-type') ?? '';

    if (ct.includes('multipart/form-data')) {
      const form = await req.formData();
      const entry = form.get('video');
      if (!(entry instanceof File) || entry.size === 0) {
        throw new EditingStyleError('Sube un archivo de video (MP4, MOV o WEBM).');
      }
      const name = String(form.get('name') ?? '').trim() || undefined;
      const brandId = String(form.get('brandId') ?? '').trim() || undefined;
      const amb = String(form.get('ambito') ?? '');
      const ambito = amb === 'local' || amb === 'nube' ? amb : undefined;
      const bytes = Buffer.from(await entry.arrayBuffer());
      const style = await extractEditingStyle({
        file: { name: entry.name || 'referencia.mp4', bytes },
        customName: name,
        brandId,
        ambito,
      });
      return NextResponse.json({ style }, { status: 201 });
    }

    const raw = await req.json().catch(() => null);
    const parsed = UrlBodySchema.safeParse(raw);
    if (!parsed.success) throw new EditingStyleError('Pega un enlace de video válido (http:// o https://).');
    const style = await extractEditingStyle({
      url: parsed.data.url,
      customName: parsed.data.name,
      brandId: parsed.data.brandId,
      ambito: parsed.data.ambito,
    });
    return NextResponse.json({ style }, { status: 201 });
  } catch (err) {
    if (err instanceof FreeQuotaError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: 429 });
    }
    if (err instanceof EditingStyleError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return editorError(err, 'No se pudo extraer el estilo del video.');
  }
}
