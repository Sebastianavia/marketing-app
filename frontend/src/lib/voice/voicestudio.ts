import { spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs/promises';
import fsSync from 'fs';
import os from 'os';
import path from 'path';
import { ensureDataDir } from '@/lib/data/data-dir';
import { saveGenerated } from '@/lib/storage/generated-library';
import { recordUsage } from '@/lib/usage/usage-store';
import { ffmpeg } from '@/lib/editor/media';
import { probeMedia } from '@/lib/video/ffmpeg';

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

function spawnServer(install: VoiceStudioInstall, logFile: string) {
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
  child.unref();
  fsSync.closeSync(out);
}

/** Devuelve el puerto de un servidor de VoiceStudio listo; lo arranca sin ventana si hace falta. */
export async function ensureVoiceStudio(): Promise<number> {
  const run = await runningPort();
  if (run) return run.port;
  if (state.starting) return state.starting;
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
    spawnServer(install, logFile);
    const until = Date.now() + START_TIMEOUT_MS;
    while (Date.now() < until) {
      await new Promise((r) => setTimeout(r, 1500));
      if (await health(VS_LULO_PORT)) return VS_LULO_PORT;
    }
    throw new VoiceStudioError(`VoiceStudio no arrancó en 5 min. Mira el registro: ${logFile}`);
  })().finally(() => {
    state.starting = undefined;
  });
  return state.starting;
}

async function vsFetch(pathname: string, init: RequestInit & { timeoutMs?: number } = {}) {
  const port = await ensureVoiceStudio();
  const res = await fetch(`http://127.0.0.1:${port}${pathname}`, { ...init, signal: AbortSignal.timeout(init.timeoutMs ?? 60_000), cache: 'no-store' });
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

export interface LocalSpeechRequest {
  texto: string;
  vozId?: string;
  idioma?: string;
  /** 0,5–2 (1 = normal). */
  velocidad?: number;
  semilla?: number;
  /** Herramienta que aparece en Costos. */
  tool?: string;
  /** Si se da, el MP3 se escribe aquí; si no, en la biblioteca de Lulo. */
  destino?: string;
}

export interface LocalSpeechResult {
  archivo: string;
  segundos: number;
  segundosCalculo: number | null;
  semilla: number | null;
}

/** Locución con VoiceStudio en este PC ($0). Devuelve un MP3 (biblioteca o `destino`). */
export function generateLocalSpeech(req: LocalSpeechRequest): Promise<LocalSpeechResult> {
  const texto = req.texto.trim();
  if (!texto) return Promise.reject(new VoiceStudioError('El texto está vacío.', 400));
  if (texto.length > 8000) return Promise.reject(new VoiceStudioError('El texto es muy largo (máx. 8000 caracteres por audio).', 400));
  return serialized(async () => {
    // VoiceStudio no falla con un profile_id desconocido: generaría con otra voz sin avisar
    if (req.vozId && !(await listVoices()).some((v) => v.id === req.vozId)) {
      throw new VoiceStudioError(`No existe la voz «${req.vozId}» en VoiceStudio. Mira las voces disponibles (voz_local_voces) o clónala primero.`, 404);
    }
    const form = new FormData();
    form.set('text', texto);
    form.set('language', vsLanguage(req.idioma));
    if (req.vozId) form.set('profile_id', req.vozId);
    if (req.velocidad) form.set('speed', String(Math.min(2, Math.max(0.5, req.velocidad))));
    if (req.semilla !== undefined) form.set('seed', String(Math.trunc(req.semilla)));
    const res = await vsFetch('/generate', { method: 'POST', body: form, timeoutMs: GENERATE_TIMEOUT_MS });
    const wav = Buffer.from(await res.arrayBuffer());
    if (wav.length < 1000) throw new VoiceStudioError('VoiceStudio devolvió un audio vacío.', 502);
    const tmpDir = await fs.mkdtemp(path.join(/*turbopackIgnore: true*/ os.tmpdir(), 'lulo-vs-'));
    try {
      const wavPath = path.join(/*turbopackIgnore: true*/ tmpDir, 'voz.wav');
      const mp3Path = path.join(/*turbopackIgnore: true*/ tmpDir, 'voz.mp3');
      await fs.writeFile(wavPath, wav);
      await ffmpeg({ args: ['-y', '-i', wavPath, '-c:a', 'libmp3lame', '-b:a', '192k', mp3Path] });
      const mp3 = await fs.readFile(mp3Path);
      let archivo: string;
      if (req.destino) {
        await fs.mkdir(path.dirname(req.destino), { recursive: true });
        await fs.writeFile(req.destino, mp3);
        archivo = req.destino;
      } else {
        archivo = await saveGenerated('audio', mp3, 'mp3', crypto.randomUUID());
      }
      const segundos = Number(res.headers.get('x-audio-duration')) || (await probeMedia(archivo).catch(() => null))?.duration || 0;
      await recordUsage({
        tool: req.tool ?? 'voice-studio', kind: 'audio', provider: 'voicestudio', model: 'omnivoice',
        description: `Locución local (gratis) · "${texto.slice(0, 60)}${texto.length > 60 ? '…' : ''}"`,
        units: texto.length, unit: 'caracteres', costUSD: 0, estimated: false, filePath: archivo,
      }).catch(() => null);
      return {
        archivo,
        segundos: Number(segundos.toFixed(2)),
        segundosCalculo: Number(res.headers.get('x-gen-time')) || null,
        semilla: Number(res.headers.get('x-seed')) || null,
      };
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });
}
