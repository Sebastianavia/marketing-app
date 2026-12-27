import fs from 'fs/promises';
import fsSync from 'fs';
import path from 'path';
import { ensureDataDir } from '@/lib/data/data-dir';

/**
 * Historial de audios hechos con voz local, agrupado por el dueño de la voz clonada.
 *  - Lulo: cada generación (Voice Studio o Claude del editor) se anota en `<dataDir>/voz-local-historial.jsonl`
 *    con su MP3. VoiceStudio solo guarda sus últimas 50, así que este es el registro completo.
 *  - App de VoiceStudio: lo generado directamente en el programa se suma desde su `/history`.
 * Sin dependencias de voicestudio.ts (este módulo lo importa él) para no crear ciclos.
 */

export type HistoryOrigin = 'voice-studio' | 'editor' | 'voicestudio-app';

export interface LocalHistoryEntry {
  /** id del audio en VoiceStudio (x-audio-id) o generado. */
  id: string;
  fecha: string;
  vozId: string | null;
  /** Nombre de la voz al generar (por si VoiceStudio está apagado o la voz se borró). */
  vozNombre?: string;
  texto: string;
  /** MP3 guardado por Lulo (null en lo hecho en la app de VoiceStudio). */
  archivo: string | null;
  motor: string;
  segundos: number;
  origen: HistoryOrigin;
  /** Edición del editor, si la generó Claude. */
  editId?: string;
  idioma?: string;
}

const MAX_ENTRIES = 5000;

async function historyFile() {
  return path.join(/*turbopackIgnore: true*/ await ensureDataDir(), 'voz-local-historial.jsonl');
}

const g = globalThis as unknown as { __luloVoiceHistory?: { queue: Promise<unknown> } };
const state = (g.__luloVoiceHistory ??= { queue: Promise.resolve() });

/** Anota una generación (nunca lanza: el historial no debe romper la generación). */
export function appendLocalHistory(e: LocalHistoryEntry): Promise<void> {
  const run = state.queue.then(async () => {
    try {
      await fs.appendFile(await historyFile(), `${JSON.stringify(e)}\n`, 'utf8');
    } catch {
      // sin historial no se pierde el audio
    }
  });
  state.queue = run;
  return run;
}

export async function readLocalHistory(): Promise<LocalHistoryEntry[]> {
  let raw = '';
  try {
    raw = await fs.readFile(await historyFile(), 'utf8');
  } catch {
    return [];
  }
  const out: LocalHistoryEntry[] = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line) as LocalHistoryEntry;
      if (e?.id && e.fecha) out.push(e);
    } catch {
      // línea dañada: se salta
    }
  }
  return out.slice(-MAX_ENTRIES);
}

/** Fila de `/history` de VoiceStudio. */
export interface VsHistoryRow {
  id: string;
  text?: string;
  mode?: string;
  language?: string;
  profile_id?: string | null;
  duration_seconds?: number;
  created_at?: number;
  engine?: string;
}

export interface HistoryGroup {
  vozId: string | null;
  /** Nombre de la voz (su dueño). */
  dueno: string;
  existe: boolean;
  total: number;
  segundos: number;
  ultimo: string;
  audios: (LocalHistoryEntry & { disponible: boolean })[];
}

/** Une lo de Lulo y lo de la app (sin repetir), y agrupa por voz; grupos y audios del más reciente al más antiguo. */
export function groupHistory(lulo: LocalHistoryEntry[], app: VsHistoryRow[], voices: { id: string; nombre: string }[]): HistoryGroup[] {
  const seen = new Set(lulo.map((e) => e.id));
  const fromApp: LocalHistoryEntry[] = app
    .filter((r) => r.id && !seen.has(r.id) && (r.mode ?? 'clone') !== 'music')
    .map((r) => ({
      id: r.id,
      fecha: new Date((r.created_at ?? 0) * 1000).toISOString(),
      vozId: r.profile_id ?? null,
      texto: r.text ?? '',
      archivo: null,
      motor: r.engine ?? 'voicestudio',
      segundos: Number((r.duration_seconds ?? 0).toFixed(2)),
      origen: 'voicestudio-app',
      idioma: r.language,
    }));
  const names = new Map(voices.map((v) => [v.id, v.nombre]));
  const groups = new Map<string, HistoryGroup>();
  for (const e of [...lulo, ...fromApp]) {
    const key = e.vozId ?? '_sin_voz';
    let gr = groups.get(key);
    if (!gr) {
      const nombre = e.vozId ? names.get(e.vozId) : undefined;
      // Con VoiceStudio apagado no hay lista de voces: se usa el nombre guardado y no se da por borrada
      const sinLista = names.size === 0;
      const guardado = e.vozNombre ?? [...lulo].reverse().find((x) => x.vozId === e.vozId && x.vozNombre)?.vozNombre;
      gr = {
        vozId: e.vozId,
        dueno: nombre ?? (e.vozId ? (guardado ? `${guardado}${sinLista ? '' : ' (borrada)'}` : sinLista ? `Voz ${e.vozId}` : 'Voz borrada') : 'Sin voz clonada'),
        existe: Boolean(nombre) || (sinLista && Boolean(e.vozId)),
        total: 0,
        segundos: 0,
        ultimo: e.fecha,
        audios: [],
      };
      groups.set(key, gr);
    }
    gr.audios.push({ ...e, disponible: e.archivo ? fsSync.existsSync(e.archivo) : e.origen === 'voicestudio-app' });
    gr.total += 1;
    gr.segundos += e.segundos || 0;
    if (e.fecha > gr.ultimo) gr.ultimo = e.fecha;
  }
  const list = [...groups.values()];
  for (const gr of list) {
    gr.audios.sort((a, b) => (a.fecha < b.fecha ? 1 : -1));
    gr.segundos = Number(gr.segundos.toFixed(1));
  }
  return list.sort((a, b) => (a.ultimo < b.ultimo ? 1 : -1));
}
