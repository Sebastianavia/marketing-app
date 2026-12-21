import path from 'path';
import { z } from 'zod';
import { isInside } from '@/lib/fs/inside';
import { getEdit } from '../edit-store';
import { ACTIVE_STATUSES, type EditProject } from '../types';
import { outputBusy } from '../outputs';
import { normalizeProfile } from '../profile-store';
import { directedProfile, directionInFinal, resolveDirection } from '../direction';
import { editIntervals } from '../cuts';
import { totalDuration } from '../timeline';
import { musicDir } from '../audio';
import { beatAlignment, detectBeats, generatedBeats, nearestBeat, type BeatGrid } from '../beats';
import { buildPlate } from '../render';

export class AgentToolError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

export interface AgentTool<S extends z.ZodType = z.ZodType> {
  name: string;
  description: string;
  schema: S;
  run: (editId: string, input: z.infer<S>) => Promise<unknown>;
}

export const tool = <S extends z.ZodType>(t: AgentTool<S>) => t as unknown as AgentTool;

export function planInFinal(p: EditProject) {
  const intervals = editIntervals(p, normalizeProfile(p.perfil).ritmo);
  return directionInFinal(p.direccion!, intervals, totalDuration(intervals));
}

export async function planBeats(p: EditProject): Promise<{ grid: BeatGrid; musica: string } | null> {
  if (!p.direccion?.musica || p.direccion.musica.modo === 'ninguna') return null;
  const intervals = editIntervals(p, normalizeProfile(p.perfil).ritmo);
  const total = totalDuration(intervals);
  const m = resolveDirection(p, p.direccion, intervals, total, await musicDir()).musica;
  if (!m) return null;
  if (m.modo === 'generada' && m.estilo) return { grid: generatedBeats(m.estilo, total, m.secciones), musica: `generada ${m.estilo}` };
  if (m.modo === 'archivo' && m.abs) return { grid: await detectBeats(m.abs, m.inicioArchivo, total), musica: path.basename(m.abs) };
  return null;
}

export function beatReport(plan: ReturnType<typeof directionInFinal>, grid: BeatGrid) {
  const cuts = [
    ...(plan.camara ?? []).map((c) => c.desde).filter((t) => t > 0.2),
    ...(plan.transiciones ?? []).map((t) => t.t),
    ...(plan.elementos ?? []).map((e) => e.desde),
  ].sort((a, b) => a - b);
  const al = beatAlignment(cuts, grid.beats, 0.08);
  const clear = grid.fuente === 'generada' || (grid.confianza ?? 0) >= 0.35;
  const avisos: string[] = [];
  if (clear && cuts.length >= 4 && al.fraccion < 0.5) {
    const ej = al.fuera.slice(0, 5).map((t) => `${t}→${nearestBeat(t, grid.beats)}`).join(', ');
    avisos.push(
      `Solo ${al.alineados} de ${al.total} cortes visuales caen en el beat de la música (${grid.bpm} BPM). Donde la voz lo permita, mueve cortes de cámara, transiciones y entradas al beat más cercano (ej.: ${ej}); los cambios grandes, al inicio de compás.`
    );
  }
  return { bpm: grid.bpm, confianza: grid.confianza, cortesEnElBeat: `${al.alineados}/${al.total}`, avisos };
}

export function assertIdle(p: EditProject) {
  if (outputBusy(p.id)) throw new AgentToolError('Se está renderizando una variante o exportación de esta edición: espera a que termine.', 409);
  if (ACTIVE_STATUSES.includes(p.estado) || p.tarea) {
    throw new AgentToolError('La edición se está procesando (análisis o render). Usa esperar_render o espera un momento.', 409);
  }
}

export function deepMerge(base: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    const cur = out[k];
    out[k] =
      v && typeof v === 'object' && !Array.isArray(v) && cur && typeof cur === 'object' && !Array.isArray(cur)
        ? deepMerge(cur as Record<string, unknown>, v as Record<string, unknown>)
        : v;
  }
  return out;
}

export async function waitForRender(editId: string, timeoutMs: number) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const p = await getEdit(editId);
    const busy = ACTIVE_STATUSES.includes(p.estado) || !!p.tarea;
    if (!busy) {
      if (p.estado === 'error') return { listo: false, error: p.error?.mensaje ?? 'Error sin detalle.' };
      return { listo: true, estado: p.estado, borrador: p.borrador };
    }
    if (Date.now() > until) return { listo: false, sigueTrabajando: true, progreso: p.progreso, detalle: p.progresoTexto };
    await new Promise((r) => setTimeout(r, 2000));
  }
}

export function insideFolder(p: EditProject, rel: string): string {
  const abs = path.resolve(/*turbopackIgnore: true*/ p.carpeta, rel);
  if (!isInside(p.carpeta, abs) || abs === path.resolve(/*turbopackIgnore: true*/ p.carpeta)) {
    throw new AgentToolError('El archivo tiene que estar dentro de la carpeta de la edición.');
  }
  return abs;
}

export async function editPlate(p: EditProject) {
  const perfil = p.direccion ? directedProfile(p.perfil, p.direccion) : p.perfil;
  const intervals = editIntervals(p, perfil.ritmo);
  const r = await buildPlate(p, perfil, intervals);
  return { ...r, intervals, perfil };
}
