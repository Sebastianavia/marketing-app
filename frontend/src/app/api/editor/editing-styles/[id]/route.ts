import { NextRequest, NextResponse } from 'next/server';
import { assertAppUiRequest } from '@/lib/director/local-guard';
import {
  EditingStyleError,
  EditingStylePatchSchema,
  deleteEditingStyle,
  getEditingStyle,
  updateEditingStyle,
} from '@/lib/editor/editing-styles';
import { editorError } from '@/lib/editor/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    const style = await getEditingStyle(id);
    if (!style) return NextResponse.json({ error: 'No existe ese estilo de edición.' }, { status: 404 });
    return NextResponse.json({ style });
  } catch (err) {
    return editorError(err, 'No se pudo cargar el estilo.');
  }
}

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    assertAppUiRequest(req);
    const { id } = await ctx.params;
    const raw = await req.json().catch(() => null);
    const parsed = EditingStylePatchSchema.safeParse(raw);
    if (!parsed.success) throw new EditingStyleError('Datos no válidos para actualizar el estilo.');
    const style = await updateEditingStyle(id, parsed.data);
    return NextResponse.json({ style });
  } catch (err) {
    if (err instanceof EditingStyleError) return NextResponse.json({ error: err.message }, { status: err.status });
    return editorError(err, 'No se pudo actualizar el estilo.');
  }
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  try {
    assertAppUiRequest(req);
    const { id } = await ctx.params;
    await deleteEditingStyle(id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof EditingStyleError) return NextResponse.json({ error: err.message }, { status: err.status });
    return editorError(err, 'No se pudo eliminar el estilo.');
  }
}
