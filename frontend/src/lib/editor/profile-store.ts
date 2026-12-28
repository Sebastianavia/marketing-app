import crypto from 'crypto';
import fs from 'fs/promises';
import fsSync from 'fs';
import path from 'path';
import { ensureDataDir, readJson, writeJsonAtomic } from '@/lib/data/data-dir';
import { assertScope, cloudReady, sharedDoc, type Ambito } from './shared-doc';
import { DEFAULT_GRAPHICS, DEFAULT_PROFILES, DEFAULT_SIGNATURE, DEFAULT_SOUND, ProfileInputSchema, type EditProfile, type ProfileInput } from '@/config/editor-looks';

/**
 * Biblioteca de perfiles de edición («Estilos» del editor). Cada perfil vive donde la persona elige:
 *  - «local» (por defecto): <datos>/edit-profiles/<id>.json, solo este PC. Borrar = mover a edit-profiles/_papelera.
 *  - «nube»: compartido con el equipo en R2 `_lulo/perfiles-edicion.json` (copia en <datos>/perfiles-edicion-nube.json).
 * La primera vez se crean los perfiles de ejemplo (locales); después son de la persona.
 */

interface CloudProfiles {
  version: number;
  perfiles: EditProfile[];
}
const cloud = sharedDoc<CloudProfiles>('_lulo/perfiles-edicion.json', 'perfiles-edicion-nube.json', () => ({ version: 0, perfiles: [] }));

async function cloudProfiles(): Promise<EditProfile[]> {
  if (!cloudReady()) return [];
  return (await cloud.load()).data.perfiles ?? [];
}

const untag = (p: EditProfile): EditProfile => {
  const { ambito: _a, ...rest } = p;
  void _a;
  return rest;
};

export class ProfileError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

async function dir(): Promise<string> {
  const d = path.join(/*turbopackIgnore: true*/ await ensureDataDir(), 'edit-profiles');
  await fs.mkdir(d, { recursive: true });
  return d;
}

const SEEDED_FLAG = '.ejemplos-creados';

function safeId(id: string): string {
  if (!/^[a-z0-9-]{6,40}$/.test(id)) throw new ProfileError('Perfil no válido.', 404);
  return id;
}

function now() {
  return new Date().toISOString();
}

async function seedIfNeeded(d: string) {
  const flag = path.join(/*turbopackIgnore: true*/ d, SEEDED_FLAG);
  if (fsSync.existsSync(flag)) return;
  for (const input of DEFAULT_PROFILES) {
    const p: EditProfile = { ...JSON.parse(JSON.stringify(input)), id: crypto.randomUUID(), creado: now(), actualizado: now() };
    await writeJsonAtomic(path.join(/*turbopackIgnore: true*/ d, `${p.id}.json`), p);
  }
  await fs.writeFile(flag, now(), 'utf-8');
}

/** Completa campos que falten (perfiles guardados con una versión anterior). */
function normalize(p: EditProfile): EditProfile {
  const base = DEFAULT_PROFILES[0];
  return {
    ...p,
    descripcion: p.descripcion ?? '',
    sobreTi: p.sobreTi ?? '',
    instrucciones: p.instrucciones ?? '',
    formato: p.formato ?? base.formato,
    red: p.red ?? 'instagram',
    subtitulos: { ...base.subtitulos, ...p.subtitulos },
    gancho: { ...base.gancho, ...p.gancho },
    ritmo: { ...base.ritmo, ...p.ritmo },
    sonido: { ...DEFAULT_SOUND, ...p.sonido },
    graficos: { ...DEFAULT_GRAPHICS, ...p.graficos },
    firma: { ...DEFAULT_SIGNATURE, ...p.firma },
  };
}

let seeding: Promise<void> | null = null;

export async function listProfiles(): Promise<EditProfile[]> {
  const d = await dir();
  if (!seeding) seeding = seedIfNeeded(d).catch((err) => {
    seeding = null;
    throw err;
  });
  await seeding;
  const files = (await fs.readdir(d)).filter((f) => f.endsWith('.json'));
  const out: EditProfile[] = [];
  for (const f of files) {
    const p = await readJson<EditProfile | null>(path.join(/*turbopackIgnore: true*/ d, f), null);
    if (p?.id && p.nombre) out.push({ ...normalize(p), ambito: 'local' });
  }
  for (const p of await cloudProfiles().catch(() => [])) {
    if (p?.id && p.nombre && !out.some((x) => x.id === p.id)) out.push({ ...normalize(p), ambito: 'nube' });
  }
  return out.sort((a, b) => a.creado.localeCompare(b.creado));
}

/** Para ediciones creadas antes de que existieran algunos campos del perfil. */
export function normalizeProfile(p: EditProfile): EditProfile {
  return normalize(p);
}

export async function getProfile(id: string): Promise<EditProfile> {
  const d = await dir();
  const p = await readJson<EditProfile | null>(path.join(/*turbopackIgnore: true*/ d, `${safeId(id)}.json`), null);
  if (p) return { ...normalize(p), ambito: 'local' };
  const c = (await cloudProfiles().catch(() => [])).find((x) => x.id === id);
  if (!c) throw new ProfileError('Ese perfil ya no existe.', 404);
  return { ...normalize(c), ambito: 'nube' };
}

/** Lee `ambito` del cuerpo de la petición (va aparte del perfil). */
export function scopeFromBody(raw: unknown): Ambito | undefined {
  const a = (raw as { ambito?: unknown } | null)?.ambito;
  return a === 'local' || a === 'nube' ? a : undefined;
}

async function writeTo(p: EditProfile, ambito: Ambito) {
  const clean = untag(p);
  if (ambito === 'local') {
    await writeJsonAtomic(path.join(/*turbopackIgnore: true*/ await dir(), `${clean.id}.json`), clean);
    return;
  }
  await cloud.update((d) => {
    d.perfiles = [...(d.perfiles ?? []).filter((x) => x.id !== clean.id), clean];
  });
}

async function removeFrom(id: string, ambito: Ambito) {
  if (ambito === 'nube') {
    await cloud.update((d) => {
      d.perfiles = (d.perfiles ?? []).filter((x) => x.id !== id);
    });
    return;
  }
  const d = await dir();
  const file = path.join(/*turbopackIgnore: true*/ d, `${safeId(id)}.json`);
  if (!fsSync.existsSync(file)) return;
  const trash = path.join(/*turbopackIgnore: true*/ d, '_papelera');
  await fs.mkdir(trash, { recursive: true });
  await fs.rename(file, path.join(/*turbopackIgnore: true*/ trash, `${id}-${Date.now()}.json`));
}

export function parseProfileInput(raw: unknown): ProfileInput {
  const r = ProfileInputSchema.safeParse(raw);
  if (!r.success) {
    const first = r.error.issues[0];
    throw new ProfileError(`${first?.path.join(' › ') || 'Perfil'}: ${first?.message ?? 'datos no válidos'}`);
  }
  return r.data;
}

/** Crea un perfil. `ambito` vacío = local (como antes). */
export async function createProfile(raw: unknown, ambito: Ambito = scopeFromBody(raw) ?? 'local'): Promise<EditProfile> {
  const input = parseProfileInput(raw);
  assertScope(ambito);
  const p: EditProfile = { ...input, id: crypto.randomUUID(), creado: now(), actualizado: now() };
  await writeTo(p, ambito);
  return { ...p, ambito };
}

/** Actualiza un perfil; si `ambito` cambia, lo mueve (lo escribe en el nuevo y lo quita del anterior). */
export async function updateProfile(id: string, raw: unknown): Promise<EditProfile> {
  const current = await getProfile(id);
  const input = parseProfileInput(raw);
  const from = current.ambito ?? 'local';
  const to = scopeFromBody(raw) ?? from;
  assertScope(to);
  const p: EditProfile = { ...input, id: current.id, creado: current.creado, actualizado: now() };
  await writeTo(p, to);
  if (to !== from) await removeFrom(id, from);
  return { ...p, ambito: to };
}

export async function deleteProfile(id: string): Promise<void> {
  const current = await getProfile(id);
  await removeFrom(id, current.ambito ?? 'local');
}
