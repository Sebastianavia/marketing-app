import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { assertAppUiRequest, ForbiddenError } from '@/lib/director/local-guard';
import { assertAppUiRead } from '@/lib/material/guard';
import { errorMessage } from '@/lib/errors';
import { changeLearnedSkill, LearnedSkillError, learnedSkillMarkdown, loadLearnedSkills, type LearnedSkillsDoc } from '@/lib/ai/claude-code/learned-skills';
import { getSettings } from '@/lib/data/settings';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function fail(err: unknown, fallback: string) {
  if (err instanceof ForbiddenError) return NextResponse.json({ error: err.message }, { status: 403 });
  if (err instanceof LearnedSkillError) return NextResponse.json({ error: err.message }, { status: err.status });
  return NextResponse.json({ error: errorMessage(err, fallback) }, { status: 500 });
}

const view = (d: LearnedSkillsDoc) =>
  Object.values(d.skills ?? {})
    .sort((a, b) => b.actualizada.localeCompare(a.actualizada))
    .map((s) => ({ ...s, markdown: learnedSkillMarkdown(s), historial: s.historial.map(({ version, fecha, quien, motivo }) => ({ version, fecha, quien, motivo })) }));

/** Skills aprendidas por los Claude de la app (compartidas en R2 o la copia de este PC). */
export async function GET(req: NextRequest) {
  try {
    assertAppUiRead(req);
    const r = await loadLearnedSkills(true);
    return NextResponse.json({ skills: view(r.data), compartido: r.compartido, aviso: r.aviso });
  } catch (err) {
    return fail(err, 'No se pudieron leer las skills.');
  }
}

const Body = z.object({
  accion: z.enum(['retirar', 'reactivar', 'restaurar']),
  nombre: z.string().max(60),
  version: z.number().int().positive().optional(),
});

/** Retirar, reactivar o volver a una versión anterior. Solo desde la ventana de la app. */
export async function PUT(req: NextRequest) {
  try {
    assertAppUiRequest(req);
    const parsed = Body.safeParse(await req.json().catch(() => null));
    if (!parsed.success) throw new LearnedSkillError('Datos no válidos.');
    const { accion, nombre, version } = parsed.data;
    const quien = (await getSettings().catch(() => null))?.personName || 'Persona';
    const d = await changeLearnedSkill(nombre, accion, quien, version);
    return NextResponse.json({ skills: view(d), compartido: true });
  } catch (err) {
    return fail(err, 'No se pudo cambiar la skill.');
  }
}
