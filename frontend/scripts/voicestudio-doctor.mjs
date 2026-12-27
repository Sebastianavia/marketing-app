#!/usr/bin/env node
/**
 * Diagnóstico de la voz local (VoiceStudio) para Lulo Studio. Solo lee: no instala, no descarga, no cambia nada.
 *
 *   cd frontend && node scripts/voicestudio-doctor.mjs
 *
 * Revisa, en este orden:
 *  1. Instalación de VoiceStudio (programa y entorno Python preparado), con las mismas rutas que usa
 *     src/lib/voice/voicestudio.ts (incluida una carpeta elegida en la instalación, runtime-location.json).
 *  2. Servidor: 127.0.0.1:3900 (app abierta) o 3910 (el que arranca Lulo sin ventana).
 *  3. Motores de clonación instalados (VoxCPM2 / OmniVoice) y voces clonadas.
 *  4. Lulo: app en http://localhost:3000, predeterminado de voz (settings.json) y que /api/voicestudio responda.
 * Termina con código 0 si lo esencial está bien, 1 si falta algo, y dice el siguiente paso.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ok = (m) => console.log(`  ✅ ${m}`);
const warn = (m) => console.log(`  ⚠️  ${m}`);
const bad = (m) => console.log(`  ❌ ${m}`);
const steps = [];
let essentialFail = false;

const win = process.platform === 'win32';
const home = os.homedir();
const P = win ? path.win32 : path.posix;

function userDataDir() {
  if (process.platform === 'darwin') return P.join(home, 'Library', 'Application Support', 'VoiceStudio');
  if (win) return P.join(process.env.APPDATA || P.join(home, 'AppData', 'Roaming'), 'VoiceStudio');
  return P.join(process.env.XDG_CONFIG_HOME || P.join(home, '.config'), 'VoiceStudio');
}

function luloDataDir() {
  if (process.env.LULO_DATA_DIR?.trim()) return process.env.LULO_DATA_DIR.trim();
  if (win && process.env.APPDATA) return P.join(process.env.APPDATA, 'LuloStudio');
  return P.join(home, '.lulo-studio');
}

async function getJson(url, timeoutMs = 4000) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) return { error: `HTTP ${r.status}` };
    return await r.json();
  } catch (e) {
    return { error: e.cause?.code || e.name || String(e) };
  }
}

console.log(`\nVoiceStudio · diagnóstico para Lulo (${process.platform})\n`);

// 1. Instalación
console.log('1. Instalación de VoiceStudio');
const ud = userDataDir();
const projects = [];
const locFile = P.join(ud, 'runtime-location.json');
if (fs.existsSync(locFile)) {
  try {
    const loc = JSON.parse(fs.readFileSync(locFile, 'utf8'));
    if (loc.root) {
      projects.push(P.join(loc.root, 'project'));
      ok(`Carpeta elegida en la instalación: ${loc.root}${loc.scoped ? ' (datos y modelos junto al entorno)' : ''}`);
    }
  } catch {
    warn(`runtime-location.json dañado: ${locFile}`);
  }
}
projects.push(P.join(ud, 'runtime', 'project'));
const py = (proj) => (win ? P.join(proj, '.venv', 'Scripts', 'python.exe') : P.join(proj, '.venv', 'bin', 'python'));
const ready = projects.find((p) => fs.existsSync(P.join(p, 'backend', 'main.py')) && fs.existsSync(py(p)));
const appDirs = process.platform === 'darwin'
  ? ['/Applications/VoiceStudio.app']
  : win
    ? [P.join(process.env.LOCALAPPDATA || P.join(home, 'AppData', 'Local'), 'Programs', 'VoiceStudio'), P.join(process.env.ProgramFiles || 'C:\\Program Files', 'VoiceStudio')]
    : [];
const appDir = appDirs.find((d) => fs.existsSync(d));
if (appDir) ok(`Programa: ${appDir}`);
else warn(`No encontré el programa en ${appDirs.join(' ni ') || '(ruta estándar)'} (puede estar en otra carpeta; no es imprescindible).`);
if (ready) {
  ok(`Entorno de Python preparado: ${ready}`);
  try {
    const v = fs.readFileSync(P.join(ready, 'pyproject.toml'), 'utf8').match(/^version\s*=\s*"([^"]+)"/m)?.[1];
    if (v) (v.startsWith('0.6') ? ok : warn)(`Versión del entorno: ${v}${v.startsWith('0.6') ? '' : ' (se probó con 0.6.3: actualiza VoiceStudio)'}`);
  } catch {}
} else {
  bad('El entorno de Python de VoiceStudio no está preparado.');
  steps.push(appDir || fs.existsSync(ud)
    ? 'Abre VoiceStudio una vez y pulsa «Install local runtime» (descarga varios GB). Luego ciérralo.'
    : 'Instala VoiceStudio 0.6.3 desde https://github.com/debpalash/VoiceStudio/releases/tag/v0.6.3 (ver docs/setup-voicestudio.md).');
  essentialFail = true;
}

// 2. Servidor
console.log('\n2. Servidor de VoiceStudio');
let port = null;
for (const p of [3900, 3910]) {
  const h = await getJson(`http://127.0.0.1:${p}/health`, 3000);
  if (h?.status === 'ok') {
    port = p;
    ok(`Responde en 127.0.0.1:${p} (${p === 3900 ? 'app abierta' : 'arrancado por Lulo'}) · versión ${h.version} · ${h.device}`);
    break;
  }
}
if (!port) warn('Ningún servidor responde ahora. Es normal: Lulo lo arranca solo (puerto 3910) al usar la voz local.');

// 3. Motores y voces
if (port) {
  console.log('\n3. Motores y voces');
  const eng = await getJson(`http://127.0.0.1:${port}/engines/tts`, 8000);
  const avail = (eng.backends || []).filter((b) => b.available && b.supports_cloning).map((b) => b.id);
  if (avail.includes('omnivoice')) ok('OmniVoice instalado (etiquetas [laughter], [sigh]…; pesos CC-BY-NC: uso no comercial).');
  else warn('OmniVoice no aparece disponible.');
  if (avail.includes('voxcpm2')) ok('VoxCPM2 instalado (48 kHz, emoción por descripción, Apache-2.0).');
  else {
    warn('VoxCPM2 no está instalado (emociones por descripción).');
    steps.push('Instala VoxCPM2 (pide permiso a la persona: ~10 GB de paquetes + 12 GB de modelo): con Lulo abierto y VoiceStudio respondiendo, POST http://127.0.0.1:<puerto>/engines/sidecar/voxcpm2/install y sigue GET …/install/status (ver docs/setup-voicestudio.md §4).');
  }
  const voices = await getJson(`http://127.0.0.1:${port}/profiles`, 8000);
  if (Array.isArray(voices)) (voices.length ? ok : warn)(`${voices.length} voces clonadas${voices.length ? ': ' + voices.map((v) => v.name).join(', ') : ' (clona una desde Lulo → Voice Studio)'}`);
}

// 4. Lulo
console.log('\n4. Lulo Studio');
const lulo = await getJson('http://localhost:3000/api/voicestudio/status', 6000);
if (lulo.error) {
  warn(`Lulo no responde en http://localhost:3000 (${lulo.error}). Arráncalo: cd frontend && npm run dev`);
} else {
  ok(`Lulo ve VoiceStudio: ${lulo.mensaje}`);
  if (!lulo.instalado && !lulo.activo) essentialFail = true;
  const d = await getJson('http://localhost:3000/api/voicestudio/defaults', 6000);
  if (d.motor) ok(`Predeterminado: ${d.motor} + ${d.efecto}`);
  else {
    warn('Sin predeterminado guardado (Claude usará el mejor motor instalado + broadcast).');
    steps.push('Guarda el predeterminado: Lulo → Voice Studio → «Local · gratis» → elige Motor «OmniVoice» y Acabado «Broadcast» → «Guardar como predeterminado».');
  }
}
const settings = P.join(luloDataDir(), 'settings.json');
if (fs.existsSync(settings)) {
  try {
    const s = JSON.parse(fs.readFileSync(settings, 'utf8'));
    if (s.voiceStudioMotor) ok(`settings.json → voiceStudioMotor=${s.voiceStudioMotor}, voiceStudioEfecto=${s.voiceStudioEfecto ?? 'broadcast'}`);
  } catch {}
}
const log = P.join(luloDataDir(), 'voicestudio-server.log');
if (fs.existsSync(log)) console.log(`  ℹ️  Registro del servidor que arranca Lulo: ${log}`);

console.log(`\n${essentialFail ? '❌ Falta algo esencial.' : '✅ Lo esencial está listo.'}`);
if (steps.length) {
  console.log('\nSiguientes pasos:');
  steps.forEach((s, i) => console.log(`  ${i + 1}. ${s}`));
}
console.log('');
process.exit(essentialFail ? 1 : 0);
