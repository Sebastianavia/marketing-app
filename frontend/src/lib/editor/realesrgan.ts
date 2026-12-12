import { spawn } from 'child_process';
import fs from 'fs/promises';
import fsSync from 'fs';
import path from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { toolsRoot } from './claude-toolbox';

/**
 * Real-ESRGAN (ncnn + Vulkan): escalador de video/imagen con IA que corre en este PC, gratis.
 * Binarios oficiales de github.com/xinntao/Real-ESRGAN (release v0.2.5.0, licencia BSD-3) para
 * macOS, Windows y Linux. Se instala en `<herramientas de Claude>/bin/realesrgan/` (cada PC el suyo):
 * desde la pestaña Herramientas, con «Preparar herramientas de Claude» o solo la primera vez que
 * Claude usa `escalar_video` con método ia/auto.
 */

const RELEASE = 'https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0';
const ZIPS: Partial<Record<NodeJS.Platform, { file: string; mb: number }>> = {
  darwin: { file: 'realesrgan-ncnn-vulkan-20220424-macos.zip', mb: 52 },
  win32: { file: 'realesrgan-ncnn-vulkan-20220424-windows.zip', mb: 45 },
  linux: { file: 'realesrgan-ncnn-vulkan-20220424-ubuntu.zip', mb: 47 },
};
const BIN = process.platform === 'win32' ? 'realesrgan-ncnn-vulkan.exe' : 'realesrgan-ncnn-vulkan';

export function realEsrganDir(): string {
  return path.join(/*turbopackIgnore: true*/ toolsRoot(), 'bin', 'realesrgan');
}

/** Ruta del programa si está instalado: PATH, `<herramientas>/bin` o una subcarpeta suya. */
export function findRealEsrgan(): string | null {
  const bin = path.join(/*turbopackIgnore: true*/ toolsRoot(), 'bin');
  const dirs = [realEsrganDir(), ...(process.env.PATH ?? '').split(path.delimiter), bin];
  try {
    for (const e of fsSync.readdirSync(bin, { withFileTypes: true })) if (e.isDirectory()) dirs.push(path.join(/*turbopackIgnore: true*/ bin, e.name));
  } catch {
    // sin carpeta bin todavía
  }
  for (const d of dirs) {
    if (!d) continue;
    const full = path.join(/*turbopackIgnore: true*/ d, BIN);
    if (fsSync.existsSync(full)) return full;
  }
  return null;
}

/** Carpeta de modelos junto al programa (la release trae realesr-animevideov3 y realesrgan-x4plus). */
export function realEsrganModels(bin: string): string | null {
  const dir = path.join(/*turbopackIgnore: true*/ path.dirname(bin), 'models');
  return fsSync.existsSync(dir) ? dir : null;
}

function run(cmd: string, args: string[], timeoutMs = 10 * 60_000): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { windowsHide: true });
    let out = '';
    const add = (d: Buffer) => (out = (out + d.toString()).slice(-6000));
    child.stdout.on('data', add);
    child.stderr.on('data', add);
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: -1, out: String(e) });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out });
    });
  });
}

async function unzip(zip: string, dest: string) {
  if (process.platform === 'win32') {
    const r = await run('powershell.exe', ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${zip.replace(/'/g, "''")}' -DestinationPath '${dest.replace(/'/g, "''")}' -Force`]);
    if (r.code !== 0) throw new Error(`No se pudo descomprimir: ${r.out.slice(-300)}`);
    return;
  }
  const tool = process.platform === 'darwin' ? await run('ditto', ['-x', '-k', zip, dest]) : await run('unzip', ['-o', '-q', zip, '-d', dest]);
  if (tool.code !== 0) throw new Error(`No se pudo descomprimir: ${tool.out.slice(-300)}`);
}

/** Si el zip trae todo dentro de una carpeta, sube su contenido un nivel. */
async function flatten(dest: string) {
  if (fsSync.existsSync(path.join(/*turbopackIgnore: true*/ dest, BIN))) return;
  for (const e of await fs.readdir(dest, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const inner = path.join(/*turbopackIgnore: true*/ dest, e.name);
    if (!fsSync.existsSync(path.join(/*turbopackIgnore: true*/ inner, BIN))) continue;
    for (const f of await fs.readdir(inner)) await fs.rename(path.join(/*turbopackIgnore: true*/ inner, f), path.join(/*turbopackIgnore: true*/ dest, f));
    await fs.rm(inner, { recursive: true, force: true });
    return;
  }
}

/** Prueba real: escala una imagen de 32×32. Devuelve null si funciona o el motivo si no (p. ej. sin Vulkan). */
export async function testRealEsrgan(bin: string, workDir: string, ffmpegBin: string): Promise<string | null> {
  const a = path.join(/*turbopackIgnore: true*/ workDir, 'prueba-in.png');
  const b = path.join(/*turbopackIgnore: true*/ workDir, 'prueba-out.png');
  try {
    await run(ffmpegBin, ['-y', '-f', 'lavfi', '-i', 'testsrc=size=32x32:rate=1', '-frames:v', '1', a]);
    const models = realEsrganModels(bin);
    const r = await run(bin, ['-i', a, '-o', b, '-n', 'realesr-animevideov3', '-s', '2', ...(models ? ['-m', models] : [])], 120_000);
    if (!fsSync.existsSync(b)) return r.out.split('\n').filter(Boolean).slice(-3).join(' ') || `código ${r.code}`;
    return null;
  } finally {
    await fs.rm(a, { force: true }).catch(() => {});
    await fs.rm(b, { force: true }).catch(() => {});
  }
}

let installing: Promise<string> | null = null;

/** Descarga e instala la release oficial (una sola vez a la vez). Devuelve la ruta del programa. */
export function installRealEsrgan(onLog: (line: string) => void = () => {}): Promise<string> {
  installing ??= (async () => {
    // Siempre asíncrono: así el `finally` limpia la marca DESPUÉS de guardarla
    await Promise.resolve();
    try {
      const have = findRealEsrgan();
      if (have) {
        onLog(`Real-ESRGAN ya está instalado: ${have}`);
        return have;
      }
      const zip = ZIPS[process.platform];
      if (!zip) throw new Error(`No hay Real-ESRGAN para ${process.platform}.`);
      const dest = realEsrganDir();
      await fs.mkdir(dest, { recursive: true });
      const tmp = path.join(/*turbopackIgnore: true*/ dest, `${zip.file}.${process.pid}.tmp`);
      onLog(`Descargando ${zip.file} (~${zip.mb} MB, BSD-3) desde GitHub…`);
      const res = await fetch(`${RELEASE}/${zip.file}`, { redirect: 'follow', signal: AbortSignal.timeout(20 * 60_000) });
      if (!res.ok || !res.body) throw new Error(`GitHub respondió ${res.status}.`);
      await pipeline(Readable.fromWeb(res.body as unknown as import('stream/web').ReadableStream), fsSync.createWriteStream(tmp));
      const size = (await fs.stat(tmp)).size;
      if (size < 10_000_000) {
        await fs.rm(tmp, { force: true });
        throw new Error('La descarga quedó incompleta.');
      }
      onLog('Descomprimiendo…');
      await unzip(tmp, dest);
      await fs.rm(tmp, { force: true });
      await flatten(dest);
      const bin = path.join(/*turbopackIgnore: true*/ dest, BIN);
      if (!fsSync.existsSync(bin)) throw new Error('El zip no traía el programa esperado.');
      // Fuera los archivos de demostración del zip
      for (const f of await fs.readdir(dest)) {
        if (/^(input\d*\.(jpg|png)|onepiece_demo\.mp4)$/i.test(f)) await fs.rm(path.join(/*turbopackIgnore: true*/ dest, f), { force: true });
      }
      if (process.platform !== 'win32') {
        await fs.chmod(bin, 0o755);
        if (process.platform === 'darwin') await run('xattr', ['-dr', 'com.apple.quarantine', dest]);
      }
      onLog(`Instalado en ${bin}`);
      return bin;
    } finally {
      installing = null;
    }
  })();
  return installing;
}
