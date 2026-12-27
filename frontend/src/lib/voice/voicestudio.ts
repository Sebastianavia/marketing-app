import { spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs/promises';
import fsSync from 'fs';
import http from 'http';
import net from 'net';
import os from 'os';
import path from 'path';
import { ensureDataDir } from '@/lib/data/data-dir';
import { getSettings, updateSettings } from '@/lib/data/settings';
import { saveGenerated } from '@/lib/storage/generated-library';
import { recordUsage } from '@/lib/usage/usage-store';
import { ffmpeg } from '@/lib/editor/media';
import { probeMedia } from '@/lib/video/ffmpeg';
import { appendLocalHistory, groupHistory, readLocalHistory, type HistoryGroup, type VsHistoryRow } from './voice-history';

/**
 * Voz local con VoiceStudio (github.com/debpalash/VoiceStudio, AGPL-3.0) — gratis, en este PC.
 *
 * Lulo NO copia su código: habla con su servidor local (FastAPI) por HTTP, así clona y genera
 * exactamente como el programa, con sus motores y modelos (OmniVoice por defecto), y se actualiza con él.
 *  - Si la app de VoiceStudio está abierta, su servidor responde en 127.0.0.1:3900 y se usa ese.
 *  - Si no, Lulo arranca el mismo servidor SIN ventana con el entorno de VoiceStudio en el 3910
 *    (otro puerto para no chocar si luego se abre la app). Las voces son las mismas (misma carpeta de datos).
 * Plan y análisis: docs/plan-voicestudio-local.md.
 */

export const VS_APP_PORT = 3900;
export const VS_LULO_PORT = 3910;
// Primer arranque lento con antivirus/Windows o PCs modestos (VoiceStudio también duplica su margen)
const START_TIMEOUT_MS = 5 * 60_000;
const GENERATE_TIMEOUT_MS = 20 * 60_000;

export class VoiceStudioError extends Error {
  readonly status: number;
  constructor(message: string, status = 503) {
    super(message);
    this.status = status;
  }
}

export interface VoiceStudioInstall {
  /** Carpeta `runtime/project` (backend + .venv) que prepara la app de VoiceStudio. */
  proyecto: string;
  python: string;
  /** Carpeta Resources de la app (binarios GGUF/ASR y uv), si se encontró. */
  recursos: string | null;
  /** Variables de la ubicación elegida en la instalación (datos/modelos junto al entorno). */
  env: Record<string, string>;
}

export interface VoiceStudioStatus {
  instalado: boolean;
  /** El entorno de VoiceStudio existe pero nunca se preparó (hay que abrir la app una vez). */
  sinPreparar: boolean;
  activo: boolean;
  puerto: number | null;
  version: string | null;
  dispositivo: string | null;
  arrancando: boolean;
  mensaje: string;
}

export interface VoiceStudioVoice {
  id: string;
  nombre: string;
  idioma: string;
  tipo: string;
  transcripcion: string;
}

// ── Dónde está instalado ────────────────────────────────────────────────────
//
// Copia la lógica de la app de VoiceStudio 0.6.3 (electron/src/main/backend.ts y storage-scope.ts):
//  - userData = carpeta de Electron: macOS ~/Library/Application Support/VoiceStudio, Windows %APPDATA%\VoiceStudio,
//    Linux ~/.config/VoiceStudio.
//  - Entorno por defecto: <userData>/runtime/project (con .venv: bin/python o Scripts\python.exe).
//  - Si en la instalación se eligió otra carpeta (p. ej. D:\VoiceStudio en Windows), queda en
//    <userData>/runtime-location.json → { root, scoped }: el entorno es <root>/project y, con scoped, los datos,
//    modelos y temporales viven al lado (<root>/data, <root>/models, <root>/tmp). Hay que pasarlos al servidor
//    o vería otras voces y volvería a descargar los modelos.
//  - Programa (binarios GGUF/ASR y uv): macOS /Applications/VoiceStudio.app/Contents/Resources;
//    Windows (instalación por usuario) %LOCALAPPDATA%\Programs\VoiceStudio\resources.

export interface VoiceStudioLayout {
  userData: string;
  /** Carpetas `project` posibles, en orden. */
  proyectos: { proyecto: string; env: Record<string, string> }[];
  recursos: string[];
  python: (proyecto: string) => string;
}

/** Rutas de VoiceStudio para un sistema (pura, para poder probar Windows desde cualquier PC). */
export function voiceStudioLayout(o: {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  home: string;
  readText?: (file: string) => string | null;
}): VoiceStudioLayout {
  const win = o.platform === 'win32';
  const P = win ? path.win32 : path.posix;
  const userData =
    o.platform === 'darwin'
      ? P.join(o.home, 'Library', 'Application Support', 'VoiceStudio')
      : win
        ? P.join(o.env.APPDATA || P.join(o.home, 'AppData', 'Roaming'), 'VoiceStudio')
        : P.join(o.env.XDG_CONFIG_HOME || P.join(o.home, '.config'), 'VoiceStudio');
  const proyectos: VoiceStudioLayout['proyectos'] = [];
  const override = o.env.VOICESTUDIO_RUNTIME_DIR?.trim();
  if (override) proyectos.push({ proyecto: override, env: {} });
  const raw = o.readText?.(P.join(userData, 'runtime-location.json'));
  if (raw) {
    try {
      const loc = JSON.parse(raw) as { root?: unknown; scoped?: unknown };
      if (typeof loc.root === 'string' && loc.root.trim() && P.isAbsolute(loc.root)) {
        const root = loc.root.trim();
        const isDefault = P.resolve(root).toLowerCase() === P.resolve(P.join(userData, 'runtime')).toLowerCase();
        const env: Record<string, string> = {};
        if (loc.scoped === true && !isDefault) {
          env.OMNIVOICE_DATA_DIR = P.join(root, 'data');
          env.OMNIVOICE_CACHE_DIR = P.join(root, 'models');
          for (const k of ['TEMP', 'TMP', 'TMPDIR']) env[k] = P.join(root, 'tmp');
        }
        proyectos.push({ proyecto: P.join(root, 'project'), env });
      }
    } catch {
      // runtime-location.json dañado: se sigue con la carpeta por defecto
    }
  }
  proyectos.push({ proyecto: P.join(userData, 'runtime', 'project'), env: {} });
  const recursos =
    o.platform === 'darwin'
      ? ['/Applications/VoiceStudio.app/Contents/Resources', P.join(o.home, 'Applications', 'VoiceStudio.app', 'Contents', 'Resources')]
      : win
        ? [
            P.join(o.env.LOCALAPPDATA || P.join(o.home, 'AppData', 'Local'), 'Programs', 'VoiceStudio', 'resources'),
            P.join(o.env.ProgramFiles || 'C:\\Program Files', 'VoiceStudio', 'resources'),
          ]
        : [];
  if (o.env.VOICESTUDIO_APP_RESOURCES?.trim()) recursos.unshift(o.env.VOICESTUDIO_APP_RESOURCES.trim());
  return {
    userData,
    proyectos,
    recursos,
    python: (proyecto) => (win ? P.join(proyecto, '.venv', 'Scripts', 'python.exe') : P.join(proyecto, '.venv', 'bin', 'python')),
  };
}

const readText = (file: string) => {
  try {
    return fsSync.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};

/** Busca la instalación de VoiceStudio en este PC. */
export function findVoiceStudio(): { install: VoiceStudioInstall | null; sinPreparar: boolean } {
  const layout = voiceStudioLayout({ platform: process.platform, env: process.env, home: os.homedir(), readText });
  const recursos = layout.recursos.find((r) => fsSync.existsSync(r)) ?? null;
  for (const c of layout.proyectos) {
    const python = layout.python(c.proyecto);
    if (fsSync.existsSync(path.join(/*turbopackIgnore: true*/ c.proyecto, 'backend', 'main.py')) && fsSync.existsSync(python)) {
      return { install: { proyecto: c.proyecto, python, recursos, env: c.env }, sinPreparar: false };
    }
  }
  // Programa instalado (o su carpeta de datos existe) pero sin entorno preparado
  return { install: null, sinPreparar: Boolean(recursos) || fsSync.existsSync(layout.userData) };
}

// ── Servidor ────────────────────────────────────────────────────────────────

type Health = { status: string; version?: string; device?: string; engine?: string | null };

async function health(port: number, timeoutMs = 2500): Promise<Health | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(timeoutMs), cache: 'no-store' });
    if (!res.ok) return null;
    const j = (await res.json()) as Health;
    return j?.status === 'ok' ? j : null;
  } catch {
    return null;
  }
}

const g = globalThis as unknown as { __luloVoiceStudio?: { starting?: Promise<number>; port?: number; queue: Promise<unknown> } };
const state = (g.__luloVoiceStudio ??= { queue: Promise.resolve() });

/** ¿Hay algo escuchando en el puerto? (un VoiceStudio ocupado puede tardar en contestar /health) */
function portOpen(port: number, timeoutMs = 1500): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = net.connect({ host: '127.0.0.1', port });
    const done = (v: boolean) => {
      sock.destroy();
      resolve(v);
    };
    sock.setTimeout(timeoutMs, () => done(false));
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
  });
}

/** Puerto de un servidor que ya responde (la app primero, luego el de Lulo), o null. */
async function runningPort(): Promise<{ port: number; h: Health } | null> {
  for (const port of [VS_APP_PORT, VS_LULO_PORT]) {
    const h = await health(port);
    if (h) return { port, h };
  }
  return null;
}

export async function voiceStudioStatus(): Promise<VoiceStudioStatus> {
  const { install, sinPreparar } = findVoiceStudio();
  const run = await runningPort();
  const base = {
    instalado: Boolean(install),
    sinPreparar,
    activo: Boolean(run),
    puerto: run?.port ?? null,
    version: run?.h.version ?? null,
    dispositivo: run?.h.device && run.h.device !== 'unknown' ? run.h.device : null,
    arrancando: Boolean(state.starting),
  };
  const mensaje = run
    ? `VoiceStudio ${run.h.version ?? ''} listo${run.port === VS_APP_PORT ? ' (app abierta)' : ' (en segundo plano)'}.`
    : state.starting
      ? 'Arrancando VoiceStudio en segundo plano…'
      : install
        ? 'VoiceStudio está instalado; se arranca solo al usarlo.'
        : sinPreparar
          ? 'VoiceStudio está instalado pero nunca se abrió: ábrelo una vez para que prepare su entorno.'
          : 'VoiceStudio no está instalado en este PC (github.com/debpalash/VoiceStudio).';
  return { ...base, mensaje };
}

function spawnServer(install: VoiceStudioInstall, logFile: string): { exited: () => number | null } {
  // Igual que la app de VoiceStudio: sin PYTHONHOME/PYTHONPATH heredados (romperían su .venv)
  const { PYTHONHOME: _h, PYTHONPATH: _p, ...base } = process.env;
  void _h;
  void _p;
  const env: NodeJS.ProcessEnv = {
    ...base,
    ...install.env,
    OMNIVOICE_PORT: String(VS_LULO_PORT),
    PYTHONUNBUFFERED: '1',
    PYTHONUTF8: '1',
    ORT_DISABLE_TELEMETRY: '1',
  };
  if (install.env.TEMP) fsSync.mkdirSync(install.env.TEMP, { recursive: true });
  if (install.recursos) {
    env.OMNIVOICE_GGUF_BIN_DIR = path.join(/*turbopackIgnore: true*/ install.recursos, 'bin');
    env.OMNIVOICE_ASR_BIN_DIR = path.join(/*turbopackIgnore: true*/ install.recursos, 'tools', 'asr');
    const uv = path.join(/*turbopackIgnore: true*/ install.recursos, 'tools', process.platform === 'win32' ? 'uv.exe' : 'uv');
    if (fsSync.existsSync(uv)) env.OMNIVOICE_BUNDLED_UV = uv;
  }
  const out = fsSync.openSync(logFile, 'a');
  const child = spawn(install.python, ['-m', 'uvicorn', 'main:app', '--app-dir', 'backend', '--host', '127.0.0.1', '--port', String(VS_LULO_PORT)], {
    cwd: install.proyecto,
    env,
    detached: true,
    windowsHide: true,
    stdio: ['ignore', out, out],
  });
  let code: number | null = null;
  child.once('exit', (c) => (code = c ?? -1));
  child.once('error', () => (code = -1));
  child.unref();
  fsSync.closeSync(out);
  return { exited: () => code };
}

function logTail(file: string) {
  try {
    return fsSync.readFileSync(file, 'utf8').trim().split(/\r?\n/).slice(-4).join(' · ').slice(-400);
  } catch {
    return '';
  }
}

/** Devuelve el puerto de un servidor de VoiceStudio listo; lo arranca sin ventana si hace falta. */
export async function ensureVoiceStudio(): Promise<number> {
  const run = await runningPort();
  if (run) return run.port;
  if (state.starting) return state.starting;
  // Ocupado generando: el puerto está abierto aunque /health tarde. No se lanza un segundo servidor.
  for (const port of [VS_APP_PORT, VS_LULO_PORT]) {
    if ((await portOpen(port)) && (await health(port, 15_000))) return port;
  }
  const { install, sinPreparar } = findVoiceStudio();
  if (!install) {
    throw new VoiceStudioError(
      sinPreparar
        ? 'VoiceStudio está instalado pero nunca se abrió: ábrelo una vez para que prepare su entorno y vuelve a intentarlo.'
        : 'VoiceStudio no está instalado en este PC. Instálalo desde github.com/debpalash/VoiceStudio/releases.',
      sinPreparar ? 409 : 404
    );
  }
  state.starting = (async () => {
    const logFile = path.join(/*turbopackIgnore: true*/ await ensureDataDir(), 'voicestudio-server.log');
    const child = spawnServer(install, logFile);
    const until = Date.now() + START_TIMEOUT_MS;
    while (Date.now() < until) {
      await new Promise((r) => setTimeout(r, 1500));
      if (await health(VS_LULO_PORT)) return VS_LULO_PORT;
      const code = child.exited();
      if (code !== null) throw new VoiceStudioError(`El servidor de VoiceStudio se cerró al arrancar (código ${code}). ${logTail(logFile)}`, 502);
    }
    throw new VoiceStudioError(`VoiceStudio no arrancó en 5 min. Mira el registro: ${logFile}`);
  })().finally(() => {
    state.starting = undefined;
  });
  return state.starting;
}

/**
 * Petición al servidor de VoiceStudio con node:http. No se usa `fetch` aquí: su cliente (undici) corta a los
 * 5 min sin cabeceras (headersTimeout) aunque se pida más, y una generación larga o la primera de un motor
 * (descarga su modelo) tarda más que eso. Devuelve un Response normal.
 */
async function vsFetch(pathname: string, init: { method?: string; body?: FormData; timeoutMs?: number } = {}): Promise<Response> {
  const port = await ensureVoiceStudio();
  let payload: Buffer | undefined;
  const headers: Record<string, string> = {};
  if (init.body) {
    const req = new Request('http://127.0.0.1/', { method: 'POST', body: init.body });
    payload = Buffer.from(await req.arrayBuffer());
    headers['content-type'] = req.headers.get('content-type') ?? 'application/octet-stream';
    headers['content-length'] = String(payload.length);
  }
  const timeoutMs = init.timeoutMs ?? 60_000;
  const res = await new Promise<Response>((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: pathname, method: init.method ?? 'GET', headers }, (incoming) => {
      const chunks: Buffer[] = [];
      incoming.on('data', (c: Buffer) => chunks.push(c));
      incoming.on('end', () => {
        const h = new Headers();
        for (const [k, v] of Object.entries(incoming.headers)) if (v !== undefined) h.set(k, Array.isArray(v) ? v.join(', ') : v);
        const status = incoming.statusCode ?? 502;
        resolve(new Response(status === 204 || status === 304 ? null : new Uint8Array(Buffer.concat(chunks)), { status, headers: h }));
      });
      incoming.on('error', reject);
    });
    r.setTimeout(timeoutMs, () => r.destroy(new VoiceStudioError(`VoiceStudio no respondió en ${Math.round(timeoutMs / 60_000)} min.`, 504)));
    r.on('error', reject);
    r.end(payload);
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    let detail = body.slice(0, 300);
    try {
      const j = JSON.parse(body);
      detail = typeof j.detail === 'string' ? j.detail : JSON.stringify(j.detail ?? j).slice(0, 300);
    } catch {}
    throw new VoiceStudioError(`VoiceStudio respondió ${res.status}: ${detail}`, res.status >= 500 ? 502 : res.status);
  }
  return res;
}

/** Una operación pesada a la vez (VoiceStudio genera de a una; así no se pisan los turnos de un lote). */
function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const run = state.queue.then(fn, fn);
  state.queue = run.catch(() => undefined);
  return run;
}

// ── Voces ───────────────────────────────────────────────────────────────────

type RawProfile = { id: string; name: string; language?: string; kind?: string; ref_text?: string; is_demo?: number };

const toVoice = (p: RawProfile): VoiceStudioVoice => ({
  id: p.id,
  nombre: p.name,
  idioma: p.language || 'Auto',
  tipo: p.kind === 'design' ? 'diseñada' : 'clonada',
  transcripcion: (p.ref_text ?? '').slice(0, 200),
});

export async function listVoices(): Promise<VoiceStudioVoice[]> {
  const res = await vsFetch('/profiles');
  const j = (await res.json()) as RawProfile[] | { profiles?: RawProfile[] };
  const list = Array.isArray(j) ? j : (j.profiles ?? []);
  return list.filter((p) => p?.id && p?.name).map(toVoice);
}

/** Idiomas que entiende VoiceStudio (nombre en inglés, como su selector). */
const LANG_NAMES: Record<string, string> = {
  es: 'Spanish', en: 'English', pt: 'Portuguese', fr: 'French', it: 'Italian', de: 'German', ja: 'Japanese', zh: 'Chinese', ko: 'Korean',
};
export function vsLanguage(lang?: string): string {
  if (!lang) return 'Auto';
  const k = lang.trim().toLowerCase().slice(0, 2);
  return LANG_NAMES[k] ?? (lang.length > 2 ? lang : 'Auto');
}

/**
 * Clona una voz igual que VoiceStudio: sube la referencia (WAV recortado a ≤20 s) y él la transcribe
 * sola si no se da el texto. `audioPath` puede ser cualquier audio o video: se convierte con FFmpeg.
 */
export async function cloneVoice(o: { nombre: string; audioPath: string; idioma?: string; transcripcion?: string; desde?: number; hasta?: number }): Promise<VoiceStudioVoice> {
  const nombre = o.nombre.trim().slice(0, 80);
  if (!nombre) throw new VoiceStudioError('La voz necesita un nombre.', 400);
  const tmpDir = await fs.mkdtemp(path.join(/*turbopackIgnore: true*/ os.tmpdir(), 'lulo-vs-'));
  try {
    const ref = path.join(/*turbopackIgnore: true*/ tmpDir, 'referencia.wav');
    const desde = Math.max(0, o.desde ?? 0);
    const dur = Math.min(20, (o.hasta ?? desde + 20) - desde);
    if (dur < 3) throw new VoiceStudioError('La muestra debe durar al menos 3 s (lo ideal: 8–20 s de la persona hablando sola).', 400);
    await ffmpeg({ args: ['-y', '-ss', desde.toFixed(2), '-t', dur.toFixed(2), '-i', o.audioPath, '-vn', '-ac', '1', '-ar', '24000', '-c:a', 'pcm_s16le', ref] });
    const real = (await probeMedia(ref).catch(() => null))?.duration ?? 0;
    if (real < 3) throw new VoiceStudioError('La muestra quedó con menos de 3 s de audio. Usa un tramo más largo.', 400);
    const form = new FormData();
    form.set('name', nombre);
    form.set('kind', 'clone');
    form.set('language', vsLanguage(o.idioma));
    if (o.transcripcion?.trim()) form.set('ref_text', o.transcripcion.trim());
    form.set('ref_audio', new Blob([await fs.readFile(ref)], { type: 'audio/wav' }), 'referencia.wav');
    const res = await serialized(() => vsFetch('/profiles', { method: 'POST', body: form, timeoutMs: 5 * 60_000 }));
    const voice = toVoice((await res.json()) as RawProfile);
    await recordUsage({
      tool: 'voice-studio', kind: 'voice_clone', provider: 'voicestudio', model: 'omnivoice', description: `Voz clonada en local · ${nombre}`,
      units: Number(real.toFixed(1)), unit: 'segundos', costUSD: 0, estimated: false,
    }).catch(() => null);
    return voice;
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function deleteVoice(id: string) {
  if (!/^[\w-]{1,64}$/.test(id)) throw new VoiceStudioError('Voz no válida.', 400);
  await vsFetch(`/profiles/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

// ── Generar ─────────────────────────────────────────────────────────────────

// ── Motores (todos viven dentro de VoiceStudio) ─────────────────────────────

/**
 * Lo que Lulo sabe de cada motor de VoiceStudio que clona voces. Los motores, modelos y entornos los instala
 * y guarda VoiceStudio en su carpeta de datos; Lulo solo elige cuál usar.
 *  - pasos: «pasos de cálculo» con la mejor calidad (más = mejor y más lento). OmniVoice usa 32, el preset de
 *    calidad de VoiceStudio para audiolibros (por defecto 16); VoxCPM2 usa 25 (por defecto 10, máx. 64).
 *  - comercial: licencia de los pesos según el registro de licencias de VoiceStudio 0.6.3.
 */
const ENGINE_INFO: Record<string, { pasos: number; rapido: number; hz: number; comercial: boolean; nota: string }> = {
  voxcpm2: { pasos: 25, rapido: 10, hz: 48000, comercial: true, nota: 'Calidad de estudio 48 kHz; emoción y estilo por descripción (Apache-2.0).' },
  omnivoice: { pasos: 32, rapido: 16, hz: 24000, comercial: false, nota: 'Rápido, 600+ idiomas, etiquetas de expresión. Pesos CC-BY-NC: uso NO comercial.' },
  'omnivoice-mlx': { pasos: 32, rapido: 16, hz: 24000, comercial: false, nota: 'OmniVoice optimizado para Apple Silicon (CC-BY-NC: uso NO comercial).' },
  'omnivoice-gguf': { pasos: 32, rapido: 16, hz: 24000, comercial: false, nota: 'OmniVoice cuantizado (CC-BY-NC: uso NO comercial).' },
  cosyvoice: { pasos: 0, rapido: 0, hz: 24000, comercial: true, nota: 'CosyVoice 3: estilo por descripción (Apache-2.0).' },
  indextts2: { pasos: 0, rapido: 0, hz: 24000, comercial: false, nota: 'IndexTTS 2.5: emociones graduadas (licencia propia, revisar).' },
};
/** Orden de preferencia para «mejor calidad»: primero los de uso comercial y mayor calidad. */
const ENGINE_PREFERENCE = ['voxcpm2', 'cosyvoice', 'omnivoice', 'omnivoice-mlx', 'omnivoice-gguf', 'indextts2'];

export interface VoiceStudioEngine {
  id: string;
  nombre: string;
  /** Etiquetas que entiende dentro del texto, p. ej. [laughter]. */
  etiquetas: string[];
  /** Acepta emoción/estilo por descripción libre (campo `estilo`). */
  estilo: boolean;
  /** Emociones graduadas (IndexTTS). */
  emociones: boolean;
  hz: number;
  usoComercial: boolean;
  nota: string;
  /** Motor predeterminado guardado en Lulo (Voice Studio → «Guardar como predeterminado»). */
  predeterminado?: boolean;
}

type RawEngine = {
  id: string;
  display_name?: string;
  available?: boolean;
  supports_cloning?: boolean;
  supports_emotion?: boolean;
  instruct_vocabulary?: string;
  expression_caps?: { emotion?: string; tags?: string[] };
};

let enginesCache: { at: number; list: VoiceStudioEngine[] } | null = null;

/** Motores instalados en VoiceStudio que clonan voces, ordenados del mejor al más básico. */
export async function listEngines(force = false): Promise<VoiceStudioEngine[]> {
  if (!force && enginesCache && Date.now() - enginesCache.at < 60_000) return markDefault(enginesCache.list, (await localVoiceDefaults()).motor);
  const res = await vsFetch('/engines/tts');
  const j = (await res.json()) as { backends?: RawEngine[] };
  const rank = (id: string) => (ENGINE_PREFERENCE.indexOf(id) + 1 || 99);
  const list = (j.backends ?? [])
    .filter((b) => b.available && b.supports_cloning && b.id in ENGINE_INFO)
    .sort((a, b) => rank(a.id) - rank(b.id))
    .map((b) => {
      const info = ENGINE_INFO[b.id];
      const emo = b.expression_caps?.emotion ?? 'none';
      return {
        id: b.id,
        nombre: b.display_name ?? b.id,
        etiquetas: b.expression_caps?.tags ?? [],
        estilo: b.instruct_vocabulary === 'freeform' && (emo === 'direction' || emo === 'graded'),
        emociones: Boolean(b.supports_emotion),
        hz: info.hz,
        usoComercial: info.comercial,
        nota: info.nota,
      };
    });
  enginesCache = { at: Date.now(), list };
  return markDefault(list, (await localVoiceDefaults()).motor);
}

/** El predeterminado va primero y marcado; si no está instalado, manda el orden de calidad. */
function markDefault(list: VoiceStudioEngine[], motor: string | null): VoiceStudioEngine[] {
  const def = list.find((e) => e.id === motor) ?? list[0];
  return def ? [{ ...def, predeterminado: true }, ...list.filter((e) => e !== def).map((e) => ({ ...e, predeterminado: false }))] : list;
}

/** Motor y acabado predeterminados (Lulo · settings.json). */
export async function localVoiceDefaults(): Promise<{ motor: string | null; efecto: EffectPreset }> {
  const s = await getSettings().catch(() => ({}) as Awaited<ReturnType<typeof getSettings>>);
  const efecto = (EFFECT_PRESETS as readonly string[]).includes(s.voiceStudioEfecto ?? '') ? (s.voiceStudioEfecto as EffectPreset) : 'broadcast';
  return { motor: s.voiceStudioMotor?.trim() || null, efecto };
}

export async function setLocalVoiceDefaults(o: { motor: string; efecto: EffectPreset }) {
  if (!(o.motor in ENGINE_INFO)) throw new VoiceStudioError('Motor no válido.', 400);
  if (!(EFFECT_PRESETS as readonly string[]).includes(o.efecto)) throw new VoiceStudioError('Acabado no válido.', 400);
  await updateSettings({ voiceStudioMotor: o.motor, voiceStudioEfecto: o.efecto });
  return localVoiceDefaults();
}

// ── Generar ─────────────────────────────────────────────────────────────────

export const EFFECT_PRESETS = ['broadcast', 'raw', 'podcast', 'cinematic', 'warm', 'bright'] as const;
export type EffectPreset = (typeof EFFECT_PRESETS)[number];

export interface LocalSpeechRequest {
  texto: string;
  vozId?: string;
  idioma?: string;
  /** 0,5–2 (1 = normal). */
  velocidad?: number;
  semilla?: number;
  /** Motor de VoiceStudio (listEngines). Vacío = el predeterminado (o el mejor instalado). */
  motor?: string;
  /** Emoción/estilo por descripción ("alegre y enérgico", "susurrando") — solo motores con `estilo`. */
  estilo?: string;
  /** Acabado de audio de VoiceStudio. Vacío = el predeterminado (broadcast si no se guardó otro). */
  efecto?: EffectPreset;
  /** maxima (por defecto) o rapida. */
  calidad?: 'maxima' | 'rapida';
  /** Herramienta que aparece en Costos. */
  tool?: string;
  /** Si se da, el MP3 se escribe aquí; si no, en la biblioteca de Lulo. */
  destino?: string;
  /** Edición del editor que lo pidió (historial). */
  editId?: string;
}

export interface LocalSpeechResult {
  archivo: string;
  segundos: number;
  segundosCalculo: number | null;
  semilla: number | null;
  motor: string;
  /** Texto que el motor se saltó (VoiceStudio lo revisa con transcripción); vacío = completo. */
  textoPerdido: string | null;
}

/** Elige el motor y arma el formulario de /generate con la mejor calidad. */
async function generationForm(req: LocalSpeechRequest, texto: string): Promise<{ form: FormData; motor: string }> {
  const engines = await listEngines();
  if (!engines.length) throw new VoiceStudioError('VoiceStudio no tiene ningún motor de clonación listo.', 503);
  // Sin motor pedido: el predeterminado; pero si se pide una emoción por descripción y el predeterminado no la
  // entiende, el mejor motor que sí (en vez de fallar)
  const wantsStyle = Boolean(req.estilo?.trim());
  const engine = req.motor
    ? engines.find((e) => e.id === req.motor)
    : wantsStyle && !engines[0].estilo
      ? (engines.find((e) => e.estilo) ?? engines[0])
      : engines[0];
  if (!engine) throw new VoiceStudioError(`El motor «${req.motor}» no está instalado en VoiceStudio. Instalados: ${engines.map((e) => e.id).join(', ')}.`, 404);
  if (req.estilo?.trim() && !engine.estilo) {
    throw new VoiceStudioError(`El motor ${engine.id} no entiende emociones por descripción: usa sus etiquetas (${engine.etiquetas.join(' ') || 'ninguna'}) o un motor con estilo.`, 400);
  }
  const info = ENGINE_INFO[engine.id];
  const form = new FormData();
  form.set('text', stripUnsupportedTags(texto, engine, engines));
  form.set('engine', engine.id);
  form.set('language', vsLanguage(req.idioma));
  if (req.vozId) form.set('profile_id', req.vozId);
  if (req.velocidad) form.set('speed', String(Math.min(2, Math.max(0.5, req.velocidad))));
  if (req.semilla !== undefined) form.set('seed', String(Math.trunc(req.semilla)));
  const pasos = req.calidad === 'rapida' ? info.rapido : info.pasos;
  if (pasos > 0) form.set('num_step', String(pasos));
  form.set('guidance_scale', '2.0');
  form.set('denoise', 'true');
  form.set('wav_bits', '24');
  form.set('effect_preset', req.efecto ?? (await localVoiceDefaults()).efecto);
  form.set('verify_speech', 'true');
  if (req.estilo?.trim()) form.set('instruct', req.estilo.trim().slice(0, 300));
  return { form, motor: engine.id };
}

/**
 * Quita las etiquetas de expresión ([laughter]…) que el motor elegido no entiende: si no, las leería en voz
 * alta. Solo toca etiquetas conocidas de algún motor; cualquier otro corchete del texto se deja igual.
 */
export function stripUnsupportedTags(texto: string, engine: Pick<VoiceStudioEngine, 'etiquetas'>, all: Pick<VoiceStudioEngine, 'etiquetas'>[]): string {
  const known = new Set(all.flatMap((e) => e.etiquetas.map((t) => t.toLowerCase())));
  const ok = new Set(engine.etiquetas.map((t) => t.toLowerCase()));
  const out = texto.replace(/\s*\[[^\]\n]{1,40}\]/g, (m) => {
    const tag = m.trim().toLowerCase();
    return known.has(tag) && !ok.has(tag) ? '' : m;
  });
  return out.replace(/ {2,}/g, ' ').trim() || texto;
}

function droppedText(res: Response): string | null {
  const raw = res.headers.get('x-omnivoice-dropped-text');
  if (!raw) return Number(res.headers.get('x-omnivoice-dropped-chunks')) > 0 ? '(parte del texto)' : null;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** WAV de VoiceStudio → MP3 320 kbps (misma frecuencia del motor) en `destino` o la biblioteca. */
async function saveAsMp3(wav: Buffer, destino?: string): Promise<string> {
  const tmpDir = await fs.mkdtemp(path.join(/*turbopackIgnore: true*/ os.tmpdir(), 'lulo-vs-'));
  try {
    const wavPath = path.join(/*turbopackIgnore: true*/ tmpDir, 'voz.wav');
    const mp3Path = path.join(/*turbopackIgnore: true*/ tmpDir, 'voz.mp3');
    await fs.writeFile(wavPath, wav);
    await ffmpeg({ args: ['-y', '-i', wavPath, '-c:a', 'libmp3lame', '-b:a', '320k', mp3Path] });
    const mp3 = await fs.readFile(mp3Path);
    if (!destino) return saveGenerated('audio', mp3, 'mp3', crypto.randomUUID());
    await fs.mkdir(path.dirname(destino), { recursive: true });
    await fs.writeFile(destino, mp3);
    return destino;
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Locución con VoiceStudio en este PC ($0), con la mejor calidad configurada. Devuelve un MP3. */
export function generateLocalSpeech(req: LocalSpeechRequest): Promise<LocalSpeechResult> {
  const texto = req.texto.trim();
  if (!texto) return Promise.reject(new VoiceStudioError('El texto está vacío.', 400));
  if (texto.length > 8000) return Promise.reject(new VoiceStudioError('El texto es muy largo (máx. 8000 caracteres por audio).', 400));
  return serialized(async () => {
    // VoiceStudio no falla con un profile_id desconocido: generaría con otra voz sin avisar
    const voz = req.vozId ? (await listVoices()).find((v) => v.id === req.vozId) : undefined;
    if (req.vozId && !voz) {
      throw new VoiceStudioError(`No existe la voz «${req.vozId}» en VoiceStudio. Mira las voces disponibles (voz_local_voces) o clónala primero.`, 404);
    }
    const { form, motor } = await generationForm(req, texto);
    const res = await vsFetch('/generate', { method: 'POST', body: form, timeoutMs: GENERATE_TIMEOUT_MS });
    const wav = Buffer.from(await res.arrayBuffer());
    if (wav.length < 1000) throw new VoiceStudioError('VoiceStudio devolvió un audio vacío.', 502);
    const archivo = await saveAsMp3(wav, req.destino);
    const segundos = Number(res.headers.get('x-audio-duration')) || (await probeMedia(archivo).catch(() => null))?.duration || 0;
    await recordUsage({
      tool: req.tool ?? 'voice-studio', kind: 'audio', provider: 'voicestudio', model: motor,
      description: `Locución local (gratis) · ${motor} · "${texto.slice(0, 60)}${texto.length > 60 ? '…' : ''}"`,
      units: texto.length, unit: 'caracteres', costUSD: 0, estimated: false, filePath: archivo,
    }).catch(() => null);
    await appendLocalHistory({
      id: res.headers.get('x-audio-id') || crypto.randomUUID().slice(0, 8),
      fecha: new Date().toISOString(),
      vozId: req.vozId ?? null,
      ...(voz ? { vozNombre: voz.nombre } : {}),
      texto,
      archivo,
      motor,
      segundos: Number(segundos.toFixed(2)),
      origen: req.editId ? 'editor' : 'voice-studio',
      ...(req.editId ? { editId: req.editId } : {}),
      idioma: req.idioma,
    });
    return {
      archivo,
      segundos: Number(segundos.toFixed(2)),
      segundosCalculo: Number(res.headers.get('x-gen-time')) || null,
      semilla: Number(res.headers.get('x-seed')) || null,
      motor,
      textoPerdido: droppedText(res),
    };
  });
}

// ── Historial ───────────────────────────────────────────────────────────────

/** Historial agrupado por el dueño de la voz: lo de Lulo y lo hecho en la app de VoiceStudio (si responde). */
export async function localVoiceHistory(): Promise<HistoryGroup[]> {
  const lulo = await readLocalHistory();
  let app: VsHistoryRow[] = [];
  let voices: VoiceStudioVoice[] = [];
  if (await runningPort()) {
    [app, voices] = await Promise.all([
      vsFetch('/history?text_limit=2000').then((r) => r.json() as Promise<VsHistoryRow[]>).catch(() => []),
      listVoices().catch(() => []),
    ]);
  }
  return groupHistory(lulo, Array.isArray(app) ? app : [], voices);
}

/**
 * Audio de un elemento del historial: el MP3 de Lulo (solo si ese archivo está anotado en el historial, nunca
 * una ruta cualquiera) o el de la app de VoiceStudio (Ogg).
 */
export async function historyAudio(id: string): Promise<{ data: Buffer; tipo: string; nombre: string }> {
  if (!/^[\w-]{4,64}$/.test(id)) throw new VoiceStudioError('Audio no válido.', 400);
  const entry = (await readLocalHistory()).reverse().find((e) => e.id === id && e.archivo);
  if (entry?.archivo) {
    try {
      return { data: await fs.readFile(entry.archivo), tipo: 'audio/mpeg', nombre: path.basename(entry.archivo) };
    } catch {
      throw new VoiceStudioError('El archivo de ese audio ya no existe.', 404);
    }
  }
  if (!/^[0-9a-f]{8}$/.test(id)) throw new VoiceStudioError('Audio no encontrado.', 404);
  const res = await vsFetch(`/audio/${id}.ogg`);
  return { data: Buffer.from(await res.arrayBuffer()), tipo: 'audio/ogg', nombre: `voicestudio-${id}.ogg` };
}
