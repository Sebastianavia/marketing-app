import fs from 'fs/promises';
import path from 'path';
import { getDataDir, writeJsonAtomic } from '@/lib/data/data-dir';
import { feedbackConfigured, getJsonTagged, putJsonIfUnchanged } from '@/lib/feedback/r2';

/**
 * Documento JSON compartido por el equipo en el bucket R2 de feedback (como el manual, la
 * biblioteca de audio y las marcas): lectura con copia local, escritura condicional (If-Match) con
 * reintentos. Sin R2 configurado, el documento vive solo en este PC.
 */
export interface SharedDoc<T> {
  load(): Promise<{ data: T; compartido: boolean; aviso?: string }>;
  update<R>(fn: (d: T) => R): Promise<{ data: T; result: R }>;
}

export function sharedDoc<T extends { version?: number }>(key: string, localName: string, empty: () => T): SharedDoc<T> {
  const local = () => path.join(/*turbopackIgnore: true*/ getDataDir(), localName);
  const readLocal = async (): Promise<T | null> => {
    try {
      return JSON.parse(await fs.readFile(local(), 'utf8')) as T;
    } catch {
      return null;
    }
  };
  const saveLocal = async (d: T) => {
    await fs.mkdir(path.dirname(local()), { recursive: true });
    await writeJsonAtomic(local(), d).catch(() => undefined);
  };
  return {
    async load() {
      if (feedbackConfigured()) {
        try {
          const { data } = await getJsonTagged<T>(key);
          const d = data ?? (await readLocal()) ?? empty();
          await saveLocal(d);
          return { data: d, compartido: true };
        } catch (err) {
          return { data: (await readLocal()) ?? empty(), compartido: false, aviso: `Sin conexión con los datos compartidos (${err instanceof Error ? err.message : 'error'}): se usa la copia de este PC.` };
        }
      }
      return { data: (await readLocal()) ?? empty(), compartido: false, aviso: 'Solo en este PC: configura la app de feedback (FEEDBACK_R2_*) para compartirlo con el equipo.' };
    },
    async update(fn) {
      const apply = (d: T) => {
        const copy = JSON.parse(JSON.stringify(d)) as T;
        const result = fn(copy);
        copy.version = (d.version ?? 0) + 1;
        return { copy, result };
      };
      if (feedbackConfigured()) {
        for (let i = 0; i < 6; i++) {
          const { data, etag } = await getJsonTagged<T>(key);
          const { copy, result } = apply(data ?? (await readLocal()) ?? empty());
          if (await putJsonIfUnchanged(key, copy, data ? etag : null)) {
            await saveLocal(copy);
            return { data: copy, result };
          }
          await new Promise((r) => setTimeout(r, 150 + Math.random() * 350));
        }
        throw new Error('Otra persona está cambiando estos datos a la vez: vuelve a intentarlo.');
      }
      const { copy, result } = apply((await readLocal()) ?? empty());
      await saveLocal(copy);
      return { data: copy, result };
    },
  };
}

/** Dónde vive un elemento (marca, estilo, perfil): solo en este PC o compartido en la nube (R2). */
export type Ambito = 'local' | 'nube';
export const AMBITOS = ['local', 'nube'] as const;

/** ¿Se puede guardar en la nube? (bucket R2 de feedback configurado) */
export function cloudReady(): boolean {
  return feedbackConfigured();
}

export class ScopeError extends Error {
  readonly status = 400;
}

/** Lanza si se pide la nube sin R2 configurado. */
export function assertScope(ambito: Ambito) {
  if (ambito === 'nube' && !cloudReady()) {
    throw new ScopeError('La nube no está configurada en este PC (FEEDBACK_R2_* de la app de feedback): guárdalo en «Local».');
  }
}

/** Documento JSON SOLO de este PC (mismo contrato que sharedDoc, nunca toca R2). */
export function localDoc<T extends { version?: number }>(localName: string, empty: () => T): SharedDoc<T> {
  const local = () => path.join(/*turbopackIgnore: true*/ getDataDir(), localName);
  const read = async (): Promise<T> => {
    try {
      return JSON.parse(await fs.readFile(local(), 'utf8')) as T;
    } catch {
      return empty();
    }
  };
  let queue: Promise<unknown> = Promise.resolve();
  return {
    async load() {
      return { data: await read(), compartido: false };
    },
    update(fn) {
      const run = queue.then(async () => {
        const d = await read();
        const copy = JSON.parse(JSON.stringify(d)) as T;
        const result = fn(copy);
        copy.version = (d.version ?? 0) + 1;
        await fs.mkdir(path.dirname(local()), { recursive: true });
        await writeJsonAtomic(local(), copy);
        return { data: copy, result };
      });
      queue = run.catch(() => undefined);
      return run;
    },
  };
}

/**
 * Par de documentos «nube» + «local» de una biblioteca. Sin R2, la nube no existe y el documento
 * compartido de siempre ya vive en este PC: ese pasa a ser el «local» (los datos de antes no se pierden).
 */
export function scopedDocs<T extends { version?: number }>(key: string, sharedLocalName: string, localOnlyName: string, empty: () => T) {
  const shared = sharedDoc<T>(key, sharedLocalName, empty);
  const onlyLocal = localDoc<T>(localOnlyName, empty);
  return {
    nube: shared,
    local: (): SharedDoc<T> => (cloudReady() ? onlyLocal : shared),
    /** Documentos a leer, cada uno con su ámbito. */
    all: (): { ambito: Ambito; doc: SharedDoc<T> }[] => (cloudReady() ? [{ ambito: 'nube', doc: shared }, { ambito: 'local', doc: onlyLocal }] : [{ ambito: 'local', doc: shared }]),
    of: (ambito: Ambito): SharedDoc<T> => (ambito === 'nube' ? shared : cloudReady() ? onlyLocal : shared),
  };
}
