import { createHash } from 'crypto';
import { z } from 'zod';
import { sharedDoc } from '@/lib/editor/shared-doc';

/**
 * Skills aprendidas: skills (SKILL.md) que escriben y mejoran los propios Claude de la app cuando
 * aprenden una técnica nueva (una receta que funcionó: pasos, herramientas, prompts, ajustes,
 * costos). Pedido del dueño (2026-12-12): «que Claude pueda editar la skill cada que aprende algo».
 *
 * Las skills del plugin de video (hyperframes, media-use…) vienen del repo y se recopian en cada
 * actualización: no se tocan. Estas otras viven en un documento COMPARTIDO por el equipo (R2, como
 * el manual; sin R2, solo en este PC), con historial para volver atrás, y `video-skills.ts` las mete
 * en el mismo plugin, así que cualquier Claude (editor, director, Estudio) las carga en su
 * siguiente turno. El manual sigue para reglas cortas de criterio; las skills, para recetas.
 */

export const LEARNED_SKILL_NAME = /^[a-z0-9][a-z0-9-]{2,49}$/;
const MAX_HISTORY = 15;
const CACHE_MS = 60_000;

export interface LearnedSkillVersion {
  version: number;
  descripcion: string;
  contenido: string;
  fecha: string;
  quien: string;
  motivo?: string;
}

export interface LearnedSkill {
  nombre: string;
  descripcion: string;
  contenido: string;
  estado: 'activa' | 'retirada';
  version: number;
  creada: string;
  actualizada: string;
  quien: string;
  /** Qué cambió en la versión actual. */
  motivo?: string;
  /** Versiones anteriores (la más reciente al final). */
  historial: LearnedSkillVersion[];
}

export interface LearnedSkillsDoc {
  version?: number;
  skills: Record<string, LearnedSkill>;
}

export class LearnedSkillError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const doc = sharedDoc<LearnedSkillsDoc>('_lulo/skills-aprendidas.json', 'skills-aprendidas.json', () => ({ version: 0, skills: {} }));

const g = globalThis as unknown as { __luloLearnedSkills?: { at: number; data: LearnedSkillsDoc; compartido: boolean; aviso?: string } };

export async function loadLearnedSkills(fresh = false): Promise<{ data: LearnedSkillsDoc; compartido: boolean; aviso?: string }> {
  const hit = g.__luloLearnedSkills;
  if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return hit;
  const r = await doc.load();
  if (!r.data.skills) r.data.skills = {};
  g.__luloLearnedSkills = { at: Date.now(), ...r };
  return r;
}

/** Huella de las skills activas (para saber cuándo rehacer el plugin). */
export function learnedFingerprint(d: LearnedSkillsDoc): string {
  const h = createHash('sha256');
  for (const s of Object.values(d.skills).filter((x) => x.estado === 'activa').sort((a, b) => a.nombre.localeCompare(b.nombre))) {
    h.update(`${s.nombre}:${s.version}:${s.descripcion}\n${s.contenido}\n`);
  }
  return h.digest('hex');
}

/** SKILL.md con su cabecera (lo que carga Claude Code). */
export function learnedSkillMarkdown(s: LearnedSkill): string {
  const desc = s.descripcion.replace(/\s+/g, ' ').trim();
  return [
    '---',
    `name: ${s.nombre}`,
    `description: ${JSON.stringify(desc)}`,
    '---',
    '',
    `<!-- Skill aprendida de Lulo Studio · v${s.version} · ${s.actualizada.slice(0, 10)} · ${s.quien}. Se cambia con la herramienta guardar_skill, no editando este archivo. -->`,
    '',
    s.contenido.trim(),
    '',
  ].join('\n');
}

const snapshot = (s: LearnedSkill): LearnedSkillVersion => ({
  version: s.version,
  descripcion: s.descripcion,
  contenido: s.contenido,
  fecha: s.actualizada,
  quien: s.quien,
  motivo: s.motivo,
});

export const SaveSkillSchema = z.object({
  nombre: z
    .string()
    .trim()
    .regex(LEARNED_SKILL_NAME, 'nombre en minúsculas con guiones (3–50), p. ej. "video-ia-escenarios"')
    .describe('Nombre de la skill en minúsculas con guiones (p. ej. "video-ia-escenarios"). Si ya existe, se actualiza.'),
  descripcion: z
    .string()
    .trim()
    .min(20)
    .max(600)
    .describe('Cuándo usarla (es lo que Claude ve para decidir si cargarla): «Úsala cuando…» con las palabras que diría la persona.'),
  contenido: z
    .string()
    .min(80)
    .max(40_000)
    .describe('La skill COMPLETA en Markdown, sin cabecera (reemplaza a la anterior: parte de la versión actual de skills_aprendidas y conserva lo que sigue valiendo). Pasos concretos, herramientas, prompts y ajustes que funcionaron, costos, errores a evitar y por qué.'),
  motivo: z.string().trim().min(5).max(400).describe('Qué aprendiste o cambiaste en esta versión y de dónde salió (video, pedido o feedback).'),
});
export type SaveSkillInput = z.infer<typeof SaveSkillSchema>;

/**
 * Crea o actualiza una skill aprendida. `reserved` = nombres de las skills del repo (no se pueden
 * pisar). Si el contenido nuevo es mucho más corto que el anterior se rechaza salvo `recortar`.
 */
export async function saveLearnedSkill(
  input: SaveSkillInput,
  quien: string,
  opts: { reserved?: readonly string[]; recortar?: boolean } = {}
): Promise<{ skill: LearnedSkill; creada: boolean }> {
  if (opts.reserved?.includes(input.nombre)) {
    throw new LearnedSkillError(`«${input.nombre}» es una skill del repo (solo lectura). Usa otro nombre, p. ej. «lulo-${input.nombre}», y explica en ella qué añade.`);
  }
  const { data, result } = await doc.update((d) => {
    d.skills ??= {};
    const now = new Date().toISOString();
    const prev = d.skills[input.nombre];
    if (prev) {
      if (!opts.recortar && input.contenido.trim().length < prev.contenido.trim().length * 0.5) {
        throw new LearnedSkillError(
          `El contenido nuevo es menos de la mitad del actual (${input.contenido.length} vs ${prev.contenido.length} caracteres): guardar_skill REEMPLAZA la skill entera. Lee la versión actual con skills_aprendidas y envía la skill completa con lo nuevo añadido.`
        );
      }
      prev.historial = [...(prev.historial ?? []), snapshot(prev)].slice(-MAX_HISTORY);
      Object.assign(prev, { descripcion: input.descripcion, contenido: input.contenido, version: prev.version + 1, actualizada: now, quien, estado: 'activa', motivo: input.motivo });
      return false;
    }
    d.skills[input.nombre] = {
      nombre: input.nombre,
      descripcion: input.descripcion,
      contenido: input.contenido,
      estado: 'activa',
      version: 1,
      creada: now,
      actualizada: now,
      quien,
      motivo: input.motivo,
      historial: [],
    };
    return true;
  });
  g.__luloLearnedSkills = undefined;
  return { skill: data.skills[input.nombre], creada: result };
}

/** Retirar / reactivar / volver a una versión anterior (desde la pestaña Manual). */
export async function changeLearnedSkill(nombre: string, accion: 'retirar' | 'reactivar' | 'restaurar', quien: string, version?: number): Promise<LearnedSkillsDoc> {
  const { data } = await doc.update((d) => {
    const s = d.skills?.[nombre];
    if (!s) throw new LearnedSkillError('Esa skill ya no existe.', 404);
    const now = new Date().toISOString();
    if (accion === 'retirar') s.estado = 'retirada';
    else if (accion === 'reactivar') s.estado = 'activa';
    else {
      const old = s.historial.find((h) => h.version === version);
      if (!old) throw new LearnedSkillError('Esa versión ya no está en el historial.', 404);
      s.historial = [...s.historial, snapshot(s)].slice(-MAX_HISTORY);
      s.descripcion = old.descripcion;
      s.contenido = old.contenido;
      s.version += 1;
      s.estado = 'activa';
      s.motivo = `Vuelta a la v${old.version}`;
    }
    s.actualizada = now;
    s.quien = quien;
  });
  g.__luloLearnedSkills = undefined;
  return data;
}

// ── Herramientas para los agentes (editor, Estudio, Director) ────────────────

export const LEARNED_LIST_DESCRIPTION =
  'Las SKILLS APRENDIDAS del equipo (compartidas por los 4): recetas que escribieron los Claude de Lulo con lo que funcionó (pasos, herramientas, prompts, ajustes, costos). Sin `nombre`: la lista con descripción y versión. Con `nombre`: la skill completa (léela antes de actualizarla con guardar_skill). Las activas ya están cargadas como skills en tu sesión (plugin lulo-video). $0.';

export const LEARNED_SAVE_DESCRIPTION =
  'Crea o MEJORA una skill aprendida (SKILL.md compartido por el equipo; la cargan todos los Claude de Lulo desde su siguiente turno). Úsala cuando la persona pida «actualiza/guarda la skill» o cuando descubras una técnica que valga para otros videos: una receta concreta (pasos, herramientas de Lulo, prompts que funcionaron, ajustes, costos reales, errores a evitar). REEMPLAZA la skill entera: para actualizar, lee antes la actual con skills_aprendidas y envíala completa con lo nuevo integrado (no borres lo que sigue valiendo). Una skill por tema; mejor ampliar una existente que crear otra parecida. Las reglas cortas de criterio van al manual de edición; los pasos y recetas, aquí. Las skills del repo (hyperframes, media-use…) no se pueden cambiar. Queda historial para volver atrás. $0.';

export const LearnedListSchema = z.object({ nombre: z.string().trim().max(60).optional() });

export async function listLearnedForAgent(nombre: string | undefined, readOnly: readonly string[]) {
  const { data, compartido, aviso } = await loadLearnedSkills(true);
  const all = Object.values(data.skills);
  if (nombre) {
    const s = data.skills[nombre];
    if (!s) throw new LearnedSkillError(`No hay una skill aprendida «${nombre}». Existen: ${all.map((x) => x.nombre).join(', ') || 'ninguna'}.`, 404);
    return { nombre: s.nombre, descripcion: s.descripcion, version: s.version, estado: s.estado, actualizada: s.actualizada, quien: s.quien, motivo: s.motivo, contenido: s.contenido };
  }
  return {
    compartido,
    aviso,
    skills: all.map((s) => ({ nombre: s.nombre, descripcion: s.descripcion, version: s.version, estado: s.estado, actualizada: s.actualizada.slice(0, 10), quien: s.quien })),
    soloLectura: [...readOnly],
  };
}
