import crypto from 'crypto';
import { heavy } from '@/lib/editor/heavy-queue';
import fs from 'fs/promises';
import fsSync from 'fs';
import { formatSize, networkInfo, safeZone, type EditProfile } from '@/config/editor-looks';
import { errorMessage } from '@/lib/errors';
import { buildFinalAudio, measureLoudness, musicDir, type SfxEvent } from './audio';
import { applyStructure, counterEvents, progressBarFilter } from './structure';
import { cameraAt, cameraFilter, colorFilter, describeDirection, directedProfile, elementsFilter, faceCenter, resolveDirection, toScreen, type ResolvedDirection } from './direction';
import { PersonUnavailable, chinSeries, ensurePersonTrack, faceSeries, fitSeries, personFaces, valueAt, lightStats, matchLightFilter, personEffectsGraph, seriesExpr, stabilizePlate, targetSeries, type PersonTrack } from './person';
import { buildAss, buildBehindAss, defaultSubMargin } from './ass';
import { cardStyle, faceWindow, graphicsEvents, placeGraphics } from './graphics';
import { audioStartOffset, ffmpeg, filterScriptArgs, hasSubtitlesFilter, stageFonts } from './media';
import { FPS, editIntervals, ensureEnvelope, snapToFrames, type CutReport } from './cuts';
import { envStatus } from './python-env';
import { AdvancedUnavailable, runFaces, runMatte, type FaceTrack } from './advanced';
import { CUT_ZONE_SEC, formatClock, mapClamped, subtitleWords, totalDuration, type KeptInterval, type SubWord } from './timeline';
import { editFile } from './edit-store';
import type { EditProject, QualityCheck } from './types';

/**
 * Render del reel en etapas (cada una deja un archivo; las caras se reutilizan si no cambian los cortes):
 *  A. BASE: el original a 30 fps, partido en los tramos conservados (cortes exactos a fotograma), encuadrado
 *     al formato (llenando, sin franjas) + la voz limpia con fundidos de 12 ms → plate-<clave>.mp4 / voz-<clave>.wav
 *  B. RECORTE (opcional): mate de la persona con RobustVideoMatting → matte-<clave>.mp4
 *  C. COMPOSICIÓN: capa detrás (palabras gigantes) + persona encima, zoom por plano (alterno y/o suave),
 *     gráficos y subtítulos ASS → video-sin-audio.mp4
 *  D. SONIDO: efectos, música con ducking y máster a −14 LUFS → borrador-vN.mp4 + portada + control de calidad.
 */

// La rejilla de fotogramas y los cortes afinados con el sonido viven en cuts.ts
export { snapToFrames } from './cuts';

const fill = (W: number, H: number) => `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}`;

export interface RenderResult {
  archivo: string;
  duracion: number;
  portada?: string;
  calidad: QualityCheck[];
  notas: string[];
}

/**
 * A. Video base: tramos conservados, encuadrados al formato, más la voz limpia. Se reutiliza si los
 * cortes, el formato y la limpieza de voz no cambian (plate-<clave>.mp4 / voz-<clave>.wav).
 */
export async function buildPlate(
  p: EditProject,
  perfil: EditProfile,
  intervals: KeptInterval[],
  onProgress?: (pct: number, etapa?: RenderStage, detalle?: string) => void
): Promise<{ key: string; plate: string; voz: string; total: number }> {
  const total = totalDuration(intervals);
  const { width: W, height: H } = formatSize(perfil.formato);
  const f = (name: string) => editFile(p, name);
  // ── A. Base (se reutiliza si los cortes, el formato y la limpieza de voz no cambian) ──
  const key = crypto
    .createHash('sha1')
    .update(JSON.stringify([intervals, perfil.formato, perfil.sonido.limpiarVoz, p.original.archivo, 'cortes-v2']))
    .digest('hex')
    .slice(0, 10);
  const plate = `plate-${key}.mp4`;
  const voz = `voz-${key}.wav`;
  if (!fsSync.existsSync(f(plate)) || !fsSync.existsSync(f(voz))) {
    onProgress?.(1, 'base', 'Cortando y encuadrando');
    const n = intervals.length;
    const g: string[] = [];
    // La transcripción y la envolvente cuentan desde la primera muestra de audio. Si el audio empieza
    // después que el archivo, el video se recorta con ese desfase.
    const off = p.original.tieneAudio ? await audioStartOffset(p.original.archivo, p.carpeta) : 0;
    g.push(n > 1 ? `[0:v]fps=${FPS},split=${n}${intervals.map((_, i) => `[vs${i}]`).join('')}` : `[0:v]fps=${FPS}[vs0]`);
    intervals.forEach((iv, i) => {
      g.push(`[vs${i}]trim=start=${(iv.s + off).toFixed(4)}:end=${(iv.e + off).toFixed(4)},setpts=PTS-STARTPTS,${fill(W, H)},setsar=1,format=yuv420p[v${i}]`);
    });
    if (p.original.tieneAudio) {
      // asetpts=N/SR/TB: el audio se recorta por MUESTRAS, no por sus marcas de tiempo. Algunos
      // teléfonos/apps (todos los videos de Santi) guardan AAC a 44,1 kHz con marcas en base 48 kHz
      // redondeadas (1115 en vez de 1114,56 por paquete): el audio «duraba» un 0,04 % más y los cortes
      // se desplazaban ~24 ms por minuto respecto a las palabras.
      g.push(`[0:a]asetpts=N/SR/TB,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo${n > 1 ? `,asplit=${n}${intervals.map((_, i) => `[as${i}]`).join('')}` : '[as0]'}`);
      // Fundido cruzado de igual potencia en cada unión (sin bajar a silencio): cada tramo toma un
      // poco de audio a cada lado (lo que permita el silencio vecino, hl/hr) y se solapan.
      const dur = p.original.duracion;
      const xf = intervals.map((iv, i) => {
        if (i === n - 1) return 0;
        const next = intervals[i + 1];
        const room = Math.min(iv.hr ?? 0.002, next.hl ?? 0.002, dur - iv.e, next.s);
        return Math.max(0.004, 2 * Math.max(0, room));
      });
      intervals.forEach((iv, i) => {
        const left = i > 0 ? xf[i - 1] / 2 : 0;
        const right = i < n - 1 ? xf[i] / 2 : 0;
        const a = Math.max(0, iv.s - left);
        const b = iv.e + right;
        const edge = i === 0 ? ',afade=t=in:d=0.008' : '';
        const tail = i === n - 1 ? `,afade=t=out:st=${Math.max(0, b - a - 0.008).toFixed(4)}:d=0.008` : '';
        g.push(`[as${i}]atrim=start=${a.toFixed(5)}:end=${b.toFixed(5)},asetpts=PTS-STARTPTS${edge}${tail}[a${i}]`);
      });
      let cur = '[a0]';
      for (let i = 1; i < n; i++) {
        const label = i === n - 1 ? '[ac]' : `[x${i}]`;
        g.push(`${cur}[a${i}]acrossfade=d=${xf[i - 1].toFixed(5)}:c1=qsin:c2=qsin${label}`);
        cur = label;
      }
      if (n === 1) g.push('[a0]anull[ac]');
    } else {
      intervals.forEach((iv, i) => {
        g.push(`anullsrc=r=48000:cl=stereo,atrim=0:${(iv.e - iv.s).toFixed(4)},aformat=sample_fmts=fltp:channel_layouts=stereo[a${i}]`);
      });
      g.push(`${intervals.map((_, i) => `[a${i}]`).join('')}concat=n=${n}:v=0:a=1[ac]`);
    }
    g.push(`${intervals.map((_, i) => `[v${i}]`).join('')}concat=n=${n}:v=1:a=0[vc]`);
    const outFormat = 'aresample=48000,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo';
    // Voz limpia: graves fuera, menos ruido de fondo y un compresor suave (el volumen final lo pone el máster)
    const voiceChain = 'highpass=f=80,afftdn=nf=-30:nr=8,acompressor=threshold=-20dB:ratio=2.5:attack=8:release=140:makeup=2';
    g.push(perfil.sonido.limpiarVoz && p.original.tieneAudio ? `[ac]${voiceChain},${outFormat}[aout]` : `[ac]${outFormat}[aout]`);
    // El grafo va en un archivo: con muchos cortes la línea de comandos de Windows se quedaría corta
    await fs.writeFile(f('filtros-base.txt'), g.join(';\n'), 'utf-8');
    await ffmpeg({
      cwd: p.carpeta,
      args: [
        '-y', '-hide_banner', '-i', p.original.archivo,
        ...(await filterScriptArgs('filtros-base.txt')),
        '-map', '[vc]', '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '14', '-r', String(FPS), plate,
        '-map', '[aout]', '-c:a', 'pcm_s16le', '-ar', '48000', voz,
      ],
      totalSeconds: total,
      onProgress: (pct) => onProgress?.(Math.round(pct * 0.3), 'base', 'Cortando y encuadrando'),
    });
  }
  return { key, plate, voz, total };
}

/** Semilla estable por edición (la música generada no cambia entre versiones). */
function seedFrom(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return h >>> 0;
}

export type RenderStage = 'base' | 'recorte' | 'composicion' | 'sonido';

type RenderProgress = (pct: number, etapa?: RenderStage, detalle?: string) => void;

/** Lo que comparten las etapas de un render: proyecto, perfil efectivo, tamaño, duración y dónde anotar. */
interface RenderCtx {
  p: EditProject;
  perfil: EditProfile;
  f: (name: string) => string;
  W: number;
  H: number;
  total: number;
  notas: string[];
  calidad: QualityCheck[];
  onProgress?: RenderProgress;
}

/** Fase 9 · aire al final: el último tramo sigue con el plano real hasta colaFinal s después de la última palabra. */
function withTailAir(p: EditProject, intervals: KeptInterval[]): { intervals: KeptInterval[]; colaFalta: number } {
  const cola = p.direccion?.colaFinal ?? 0;
  if (cola <= 0) return { intervals, colaFalta: 0 };
  const lastWord = Math.max(...p.frases.filter((x) => !x.cortar).flatMap((x) => x.palabras.filter((w) => !w.cortar).map((w) => w.e)));
  const last = intervals[intervals.length - 1];
  const want = lastWord + cola;
  if (want <= last.e) return { intervals, colaFalta: 0 };
  const e = Math.min(p.original.duracion - 0.02, want);
  const colaCorta = e < want - 0.05;
  return { intervals: snapToFrames([...intervals.slice(0, -1), { ...last, e }]), colaFalta: colaCorta ? want - e : 0 };
}

/** Cortes por palabra en habla seguida: no hay silencio donde cortar y se oye el empalme. */
function cutsOverVoiceCheck(cutReport: CutReport, intervals: KeptInterval[]): QualityCheck | null {
  if (!cutReport.sobreVoz.length) return null;
  const at = [...new Set(cutReport.sobreVoz.map((t) => mapClamped(t, intervals)).filter((t): t is number => t !== null).map((t) => formatClock(t)))];
  return {
    ok: false,
    texto: `${cutReport.sobreVoz.length} corte(s) caen sobre voz sin silencio${at.length ? ` (${at.slice(0, 6).join(', ')})` : ''}: se oye el empalme. Mejor cortar la frase entera o donde haya una pausa.`,
  };
}

/** Estabilización (plan de Claude): la base estabilizada pasa a ser la base de todo lo demás. */
async function stabilizeStage(ctx: RenderCtx, baseKey: string, basePlate: string): Promise<{ key: string; plate: string }> {
  const { f, W, H, notas, calidad, onProgress, p } = ctx;
  const est = `plate-${baseKey}e.mp4`;
  try {
    if (!fsSync.existsSync(f(est))) {
      onProgress?.(30, 'base', 'Estabilizando la toma');
      const how = await stabilizePlate(p.carpeta, basePlate, est, W, H);
      notas.push(how === 'vidstab' ? 'Toma estabilizada (vidstab, dos pasadas).' : 'Toma estabilizada (deshake; para más calidad instala FFmpeg «full» con vidstab).');
    }
    return { key: `${baseKey}e`, plate: est };
  } catch (err) {
    await fs.rm(f(est), { force: true }).catch(() => undefined);
    calidad.push({ ok: false, texto: `No se pudo estabilizar (${errorMessage(err)}): va la toma original` });
    return { key: baseKey, plate: basePlate };
  }
}

/** B. Recorte de la persona (solo si hay palabras detrás y está instalado). */
async function matteStage(ctx: RenderCtx, plate: string, key: string): Promise<string | null> {
  const { f, W, H, total, notas, calidad, onProgress } = ctx;
  const status = await envStatus();
  const prueba = process.env.LULO_MATTE_PRUEBA === '1';
  if (!status.recorteListo && !prueba) {
    calidad.push({ ok: null, texto: 'Palabras gigantes DELANTE de ti: para ponerlas detrás instala el recorte en Edición → Herramientas' });
    return null;
  }
  const m = `matte-${key}.mp4`;
  try {
    if (!fsSync.existsSync(f(m))) {
      const frames = Math.round(total * FPS);
      onProgress?.(31, 'recorte', 'Recortando tu silueta');
      const r = await runMatte({
        src: f(plate),
        out: f(m),
        w: W,
        h: H,
        frames,
        prueba,
        onProgress: (done, tot, fps) => {
          const left = fps > 0 ? Math.max(0, (tot - done) / fps) : 0;
          onProgress?.(31 + Math.round((done / Math.max(1, tot)) * 34), 'recorte', `Recortando tu silueta · ${done}/${tot} · quedan ~${Math.ceil(left / 60)} min`);
        },
      });
      notas.push(`Recorte con ${r.dispositivo}.`);
    }
    return m;
  } catch (err) {
    await fs.rm(f(m), { force: true }).catch(() => undefined);
    const msg = err instanceof AdvancedUnavailable ? err.message : `El recorte falló (${errorMessage(err)})`;
    calidad.push({ ok: false, texto: `${msg}. Las palabras gigantes van delante.` });
    return null;
  }
}

/** Dónde está la cara (para que gráficos y subtítulos no la tapen). */
async function facesStage(ctx: RenderCtx, plate: string, key: string, hasGraphics: boolean): Promise<FaceTrack | null> {
  const { f, W, H, calidad, onProgress } = ctx;
  const cf = `caras-${key}.json`;
  try {
    let faces: FaceTrack | null;
    if (fsSync.existsSync(f(cf))) faces = JSON.parse(await fs.readFile(f(cf), 'utf-8')) as FaceTrack;
    else {
      onProgress?.(65, 'composicion', 'Buscando tu cara');
      faces = await runFaces({ src: f(plate), out: f(cf), w: W, h: H });
    }
    if (!faces && hasGraphics) {
      calidad.push({ ok: null, texto: 'Instala el detector de caras en Edición → Herramientas para que los gráficos se coloquen siempre debajo de tu barbilla' });
    }
    return faces;
  } catch (err) {
    calidad.push({ ok: null, texto: `No se pudo detectar tu cara (${errorMessage(err)}): los gráficos van en su posición normal` });
    return null;
  }
}

const zoomedShot = (c: { zoom: number; zoomFinal?: number }) => c.zoom > 1.02 || (c.zoomFinal ?? 1) > 1.02;

/** La pista de persona solo hace falta con efectos de persona, elementos que la siguen o cámara que sigue la cara con zoom. */
function needsPersonTrack(dir: ResolvedDirection | null): dir is ResolvedDirection {
  if (!dir) return false;
  if (dir.persona.length > 0) return true;
  if (dir.elementos.some((e) => e.seguir || e.detrasDePersona)) return true;
  return !!dir.camaraSigueCara && dir.camara.some(zoomedShot);
}

/** Pista de persona (MediaPipe): reencuadre, seguimiento, fondo, clon y persona delante. */
async function personStage(ctx: RenderCtx, dir: ResolvedDirection, plate: string, key: string): Promise<{ person: PersonTrack | null; personMask: string | null }> {
  const { p, W, H, total, notas, calidad, onProgress } = ctx;
  try {
    onProgress?.(66, 'composicion', 'Siguiendo a la persona');
    const r = await ensurePersonTrack({
      carpeta: p.carpeta,
      plate,
      key,
      W,
      H,
      frames: Math.round(total * FPS),
      onProgress: (done, tot) => onProgress?.(66, 'composicion', `Siguiendo a la persona · ${done}/${tot}`),
    });
    if (r.nueva) notas.push('Pista de persona calculada (cara, manos, pose y máscara).');
    return { person: r.track, personMask: r.mask };
  } catch (err) {
    const msg = err instanceof PersonUnavailable ? err.message : errorMessage(err);
    const lost = [dir.persona.length ? 'efectos de fondo y clon' : '', dir.elementos.some((e) => e.seguir) ? 'elementos que siguen' : '', dir.elementos.some((e) => e.detrasDePersona) ? 'persona delante de elementos' : ''].filter(Boolean);
    calidad.push({ ok: lost.length ? false : null, texto: `Sin pista de persona (${msg})${lost.length ? `: sin ${lost.join(', ')}` : ''}. Instala el kit de herramientas de Claude en Edición → Herramientas.` });
    return { person: null, personMask: null };
  }
}

/** Zoom del modo automático (alterno en cortes / acercamiento suave) y zoom máximo que se verá. */
function zoomParams(perfil: EditProfile, dir: ResolvedDirection | null) {
  const r = perfil.ritmo;
  const factor = 1 + Math.max(0, Math.min(25, r.zoomPct)) / 100;
  const smoothAmount = Math.min(0.06, (r.zoomPct / 100) * 0.5);
  const zoomMax = dir
    ? Math.max(1, ...dir.camara.map((c) => Math.max(c.zoom, c.zoomFinal ?? 1)))
    : (r.zoomEnCortes ? factor : 1) * (r.zoomSuave ? 1 + smoothAmount : 1);
  return { factor, smoothAmount, zoomMax };
}

/** Subtítulos abajo: si la barbilla (con el zoom) llega a la línea de subtítulos, bajan hasta el límite de la zona segura. */
function subtitleMarginFor(ctx: RenderCtx, faces: FaceTrack | null, zoomMax: number): number | undefined {
  const { perfil, H, total, calidad } = ctx;
  const whole = faceWindow(faces, 0, total);
  if (!whole || !perfil.subtitulos.activo || perfil.subtitulos.posicion !== 'abajo') return undefined;
  const chin = (whole.chin * H) * zoomMax - H * (zoomMax - 1) * 0.35;
  const lineTop = H - defaultSubMargin(perfil) - perfil.subtitulos.tamano * 1.3;
  if (chin <= lineTop - 10) return undefined;
  calidad.push({ ok: null, texto: 'Estás cerca de la cámara: los subtítulos bajaron para no tapar tu barbilla' });
  return safeZone(perfil.red, perfil.formato).bottom + 30;
}

/** Segundo idioma: cada frase conservada (mismo índice que subtitleWords) con su primera y última palabra. */
function translationLines(p: EditProject, words: SubWord[]) {
  const t = p.direccion?.segundoIdioma;
  if (!t?.frases.length) return undefined;
  const kept = p.frases.filter((x) => !x.cortar && x.palabras.length);
  const byId = new Map(t.frases.map((x) => [x.id, x.texto.trim()]));
  const lineas: Array<{ s: number; e: number; texto: string }> = [];
  kept.forEach((fr, i) => {
    const texto = byId.get(fr.id);
    const ws = words.filter((w) => w.frase === i);
    if (texto && ws.length) lineas.push({ s: ws[0].s, e: ws[ws.length - 1].e, texto });
  });
  return { lineas, escala: t.escala, color: t.color };
}

/** Base de la composición: la toma, con las palabras gigantes detrás de la persona si hay recorte. */
function baseCompositionGraph(behindOn: boolean, W: number, H: number, total: number, fontsOpt: string): string[] {
  if (!behindOn) return [`[0:v]format=yuv420p[comp]`];
  return [
    `color=c=black@0.0:s=${W}x${H}:r=${FPS}:d=${total.toFixed(3)},format=rgba,subtitles=detras.ass${fontsOpt}:alpha=1[beh]`,
    `[0:v]split[p1][p2]`,
    `[p1][beh]overlay=format=auto:shortest=1[pb]`,
    `[1:v]format=gray,scale=${W}:${H}[m]`,
    `[p2][m]alphamerge[fg]`,
    `[pb][fg]overlay=format=auto,format=yuv420p[comp]`,
  ];
}

/** Elemento que sigue a la persona: su posición pasa a ser una expresión con la serie del objetivo. */
function followElement(ctx: RenderCtx, person: PersonTrack, e: ResolvedDirection['elementos'][number]): ResolvedDirection['elementos'][number] {
  const { W, H, calidad } = ctx;
  if (!e.seguir) return e;
  const s = targetSeries(person, e.seguir);
  if (!s) {
    calidad.push({ ok: null, texto: `No se ve ${e.seguir.replace('_', ' ')} en ${e.desde.toFixed(1)}–${e.hasta.toFixed(1)} s: el elemento queda fijo` });
    return e;
  }
  const ex = seriesExpr(fitSeries(s.x, e.desde, e.hasta, 40), 't');
  const ey = seriesExpr(fitSeries(s.y, e.desde, e.hasta, 40), 't');
  const dx = e.seguirDx ?? 0;
  const dy = e.seguirDy ?? (e.seguir === 'cara' ? -0.17 : -0.07);
  if (e.modo === 'capa') {
    // La capa es de pantalla completa: su punto «ancla» se pega al objetivo (+ desplazamiento)
    const an = e.seguirAncla ?? { x: 0.5, y: 0.5 };
    return { ...e, pos: { x: `${W}*(${ex}+${dx.toFixed(4)}-${an.x.toFixed(4)})`, y: `${H}*(${ey}+${dy.toFixed(4)}-${an.y.toFixed(4)})` } };
  }
  return { ...e, pos: { x: `${W}*(${ex}+${dx.toFixed(4)})-overlay_w/2`, y: `${H}*(${ey}+${dy.toFixed(4)})-overlay_h/2` } };
}

interface DirectedScene {
  dir: ResolvedDirection;
  intervals: KeptInterval[];
  plate: string;
  faces: FaceTrack | null;
  person: PersonTrack | null;
  personMask: string | null;
  firstInput: number;
}

/**
 * Plan de Claude: luz → persona (fondo, clon) → elementos «en la escena» → cámara → color →
 * imágenes/videos → transiciones (todo con sus tiempos). Termina en la etiqueta [zc].
 */
async function directedGraph(ctx: RenderCtx, s: DirectedScene): Promise<{ graph: string[]; inputs: string[] }> {
  const { p, perfil, W, H, total, notas } = ctx;
  const { dir, intervals, plate, faces, person, personMask } = s;
  const c: string[] = [];
  const inputs: string[] = [];
  let nextInput = s.firstInput;
  let scene = 'comp';
  if (dir.igualarLuz) {
    const tramos = intervals.map((iv) => [iv.out, iv.out + (iv.e - iv.s)] as [number, number]);
    const lm = matchLightFilter(await lightStats(p.carpeta, plate, tramos).catch(() => []));
    if (lm.filtro) {
      c.push(`[${scene}]${lm.filtro}[lit]`);
      scene = 'lit';
      notas.push(`Luz y color igualados en ${lm.ajustados} tramo${lm.ajustados === 1 ? '' : 's'}.`);
    } else notas.push('Luz pareja: no hizo falta igualar.');
  }
  // Elementos que siguen a la persona o quedan detrás de ella: van ANTES de la cámara (son parte de la escena)
  const inScene = (e: (typeof dir.elementos)[number]) => !!person && (!!e.seguir || !!e.detrasDePersona);
  const preEls = person ? dir.elementos.filter(inScene).map((e) => followElement(ctx, person, e)) : [];
  const postEls = dir.elementos.filter((e) => !inScene(e));
  if (person && personMask) {
    const pfx = personEffectsGraph({ W, H, fps: FPS, total, plateIdx: nextInput, maskIdx: nextInput + 1, firstExtraInput: nextInput + 2, efectos: dir.persona });
    inputs.push('-i', plate, '-i', personMask, ...pfx.inputs);
    nextInput += 2 + pfx.inputs.filter((x) => x === '-i').length;
    c.push(...pfx.build(scene, 'pfx'));
    if (dir.persona.length) notas.push(`${dir.persona.length} efecto${dir.persona.length === 1 ? '' : 's'} con la persona (${[...new Set(dir.persona.map((x) => x.efecto.replace('_', ' ')))].join(', ')}).`);
    const pre = elementsFilter(preEls, nextInput, 'pfx', 'pre', perfil, FPS, faceCenter(faces).y);
    c.push(...pre.graph);
    inputs.push(...pre.inputs);
    nextInput += pre.inputs.filter((x) => x === '-i').length;
    c.push(...pfx.front('pre', 'scn', preEls.filter((e) => e.detrasDePersona).map((e) => [e.desde, e.hasta] as [number, number])));
    scene = 'scn';
    if (preEls.some((e) => e.seguir)) notas.push(`${preEls.filter((e) => e.seguir).length} elemento(s) siguen a la persona.`);
  }
  // Reencuadre: la cámara sigue la cara en cada momento (suavizado); solo importa donde hay zoom
  const fs1 = dir.camaraSigueCara ? faceSeries(person, faces) : null;
  const zoomed = dir.camara.filter(zoomedShot);
  const za = zoomed.length ? Math.min(...zoomed.map((x) => x.desde)) : 0;
  const zb = zoomed.length ? Math.max(...zoomed.map((x) => x.hasta)) : 0;
  const follow = fs1 && zoomed.length ? { x: seriesExpr(fitSeries(fs1.x, za, zb, 60), `(on/${FPS})`), y: seriesExpr(fitSeries(fs1.y, za, zb, 60), `(on/${FPS})`) } : null;
  const cam = cameraFilter(dir.camara, W, H, FPS, faceCenter(faces), follow, headTopOf(faces));
  if (follow && cam) notas.push('La cámara sigue tu cara.');
  const col = colorFilter(dir.color, dir.transiciones);
  // El color es de la toma (las capturas y fotos quedan con su color); los destellos y glitch, de todo
  c.push(`[${scene}]${[cam, col.grade].filter(Boolean).join(',') || 'null'}[cam]`);
  const els = elementsFilter(postEls, nextInput, 'cam', 'elx', perfil, FPS, faceCenter(faces).y);
  c.push(...els.graph);
  c.push(`[elx]${col.fx ?? 'null'}[zc]`);
  inputs.push(...els.inputs);
  return { graph: c, inputs };
}

/** Cadena de zoom de un plano del modo automático. */
function shotZoomChain(len: number, base: number, smooth: boolean, smoothAmount: number, W: number, H: number): string {
  const frames = Math.max(1, Math.round(len * FPS));
  if (smooth && len >= 1.2) {
    // Se escala al doble antes de zoompan: así el acercamiento lento no tiembla
    return (
      `scale=${W * 2}:${H * 2},zoompan=z='${base.toFixed(4)}+${smoothAmount.toFixed(4)}*on/${frames}':` +
      `x='(iw-iw/zoom)/2':y='(ih-ih/zoom)*0.35':d=1:s=${W}x${H}:fps=${FPS},setsar=1`
    );
  }
  if (base > 1.001) {
    const zw = Math.round((W * base) / 2) * 2;
    const zh = Math.round((H * base) / 2) * 2;
    // Con zoom se recorta un poco más arriba del centro: la cara suele estar en el tercio superior
    return `scale=${zw}:${zh},crop=${W}:${H}:(iw-${W})/2:(ih-${H})*0.35,setsar=1`;
  }
  return 'null';
}

/** Modo automático: zoom alterno en los cortes y/o acercamiento suave continuo (con whoosh en los cambios). Termina en [zc]. */
function cutZoomGraph(ctx: RenderCtx, intervals: KeptInterval[], zoom: { factor: number; smoothAmount: number }): { graph: string[]; eventos: SfxEvent[] } {
  const { perfil, W, H } = ctx;
  const r = perfil.ritmo;
  const sfx = perfil.sonido;
  const n = intervals.length;
  const c: string[] = [n > 1 ? `[comp]split=${n}${intervals.map((_, i) => `[c${i}]`).join('')}` : `[comp]null[c0]`];
  const eventos: SfxEvent[] = [];
  let zoomed = false;
  let lastWhoosh = -10;
  intervals.forEach((iv, i) => {
    const len = iv.e - iv.s;
    if (r.zoomEnCortes && i > 0 && len >= 0.6) {
      zoomed = !zoomed;
      // Whoosh 30 ms antes del cambio de plano, como mucho uno cada 2,5 s
      if (sfx.efectosCortes !== false && iv.out - lastWhoosh >= 2.5 && iv.out > 1) {
        eventos.push({ tipo: 'whoosh', t: Math.max(0, iv.out - 0.03) });
        lastWhoosh = iv.out;
      }
    }
    const base = r.zoomEnCortes && zoomed ? zoom.factor : 1;
    const chain = shotZoomChain(len, base, r.zoomSuave, zoom.smoothAmount, W, H);
    c.push(`[c${i}]trim=start=${iv.out.toFixed(4)}:end=${(iv.out + len).toFixed(4)},setpts=PTS-STARTPTS,${chain}[z${i}]`);
  });
  c.push(`${intervals.map((_, i) => `[z${i}]`).join('')}concat=n=${n}:v=1:a=0[zc]`);
  return { graph: c, eventos };
}

/** Barra de progreso (listas) y subtítulos quemados al final de la cadena: [zc] → [vout]. */
function finishGraph(bar: string | null, burn: boolean, fontsOpt: string): string[] {
  const subs = (from: string) => (burn ? `[${from}]subtitles=subtitulos.ass${fontsOpt}[vout]` : `[${from}]null[vout]`);
  return bar ? [`[zc]${bar}[zb]`, subs('zb')] : [subs('zc')];
}

/** E. Estructura de retención: silencios dramáticos, arranque en frío y bucle (sobre el video montado). Devuelve la duración final. */
async function structureStage(ctx: RenderCtx, dir: ResolvedDirection | null, out: string): Promise<number> {
  const { p, f, W, H, total, notas, calidad, onProgress } = ctx;
  if (!dir || !(dir.pausas.length || dir.arranque || dir.bucle)) return total;
  onProgress?.(97, 'sonido', 'Estructura: avance, pausas y bucle');
  const st = await applyStructure({ carpeta: p.carpeta, file: f(out), dir, total, W, H, fps: FPS });
  notas.push(...st.notas);
  if (st.bucleParecido !== undefined) {
    calidad.push({
      ok: st.bucleParecido >= 0.55,
      texto: `Bucle: el último plano se parece al primero en un ${Math.round(st.bucleParecido * 100)} %${st.bucleParecido >= 0.55 ? '' : ' (iguala encuadre y zoom del final con los del inicio)'}`,
    });
  }
  return st.duracion;
}

/** Fase 9 · si el original no tenía plano suficiente para el aire final, el último fotograma se queda quieto. */
async function freezeTail(ctx: RenderCtx, out: string, version: number, colaFalta: number): Promise<void> {
  const { p, f, notas } = ctx;
  const tmp = f(`cola-${version}.mp4`);
  await ffmpeg({
    cwd: p.carpeta,
    args: ['-y', '-hide_banner', '-i', out, '-vf', `tpad=stop_mode=clone:stop_duration=${colaFalta.toFixed(3)}`, '-af', `apad=pad_dur=${colaFalta.toFixed(3)}`, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '320k', '-movflags', '+faststart', tmp],
    timeoutMs: 10 * 60 * 1000,
  });
  await fs.rename(tmp, f(out));
  notas.push(`Aire final: el original acababa justo tras la última palabra; el último fotograma se queda quieto ${colaFalta.toFixed(1)} s.`);
}

/** Portada: un fotograma con el gancho en pantalla (o el primer segundo). */
async function coverFrame(ctx: RenderCtx, out: string, version: number, hookOn: boolean): Promise<string | undefined> {
  const { p, perfil, total } = ctx;
  const portada = `portada-v${version}.jpg`;
  const at = hookOn ? Math.min(perfil.gancho.duracionSeg * 0.6, Math.max(0.1, total - 0.1)) : Math.min(1, total / 2);
  try {
    await ffmpeg({ cwd: p.carpeta, args: ['-y', '-hide_banner', '-ss', at.toFixed(2), '-i', out, '-frames:v', '1', '-q:v', '3', portada], timeoutMs: 60_000 });
    return portada;
  } catch {
    return undefined;
  }
}

/** Control de calidad del borrador terminado. */
async function qualityChecks(
  ctx: RenderCtx,
  out: string,
  o: { subs: { lineas: number; cortas: number }; hookOn: boolean; placed: number; faces: boolean; behindOn: boolean; finalDur: number }
): Promise<void> {
  const { perfil, f, calidad } = ctx;
  const loud = await measureLoudness(f(out));
  if (perfil.ritmo.normalizarAudio) {
    calidad.unshift(
      { ok: Math.abs(loud.lufs + 14) <= 1, texto: `Volumen ${loud.lufs.toFixed(1)} LUFS (objetivo −14)` },
      { ok: loud.tp <= -1, texto: `Pico real ${loud.tp.toFixed(1)} dB (debe quedar por debajo de −1)` }
    );
  } else {
    calidad.unshift({ ok: null, texto: `Volumen ${loud.lufs.toFixed(1)} LUFS (sin igualar: lo tienes apagado en el perfil)` });
  }
  const { subs } = o;
  if (perfil.subtitulos.activo && subs.lineas > 0) {
    calidad.push({
      ok: subs.cortas === 0,
      texto:
        subs.cortas === 0
          ? `${subs.lineas} líneas de subtítulo, todas de 0,4 s o más`
          : `${subs.cortas} de ${subs.lineas} subtítulos duran menos de 0,4 s (hablas muy rápido en esos tramos)`,
    });
  }
  const red = networkInfo(perfil.red);
  const sz = safeZone(perfil.red, perfil.formato);
  if (perfil.subtitulos.activo || o.hookOn || o.placed) {
    calidad.push({ ok: true, texto: `Textos y gráficos fuera de la zona de botones de ${red.label} (${sz.top} px arriba, ${sz.bottom} px abajo, ${sz.right} px a la derecha)` });
  }
  if (o.placed) {
    calidad.push({ ok: true, texto: `${o.placed} gráfico${o.placed === 1 ? '' : 's'}, cada uno en su palabra${o.faces ? ', colocados según dónde está tu cara' : ''}${o.behindOn ? ' · palabras gigantes detrás de ti' : ''}` });
  }
  calidad.push({ ok: o.finalDur <= red.maxSeg, texto: `Duración ${o.finalDur.toFixed(1)} s (${red.label} admite hasta ${Math.round(red.maxSeg / 60)} min)` });
  calidad.push({ ok: null, texto: 'Míralo en el móvil con y sin sonido, y comprueba que nada te tape la cara (también con el zoom)' });
}

/** Limpieza: intermedios de esta versión y bases de cortes anteriores (la actual se guarda para volver a renderizar rápido). */
async function cleanupRender(ctx: RenderCtx, videoOnly: string, baseKey: string, conservarBases: boolean): Promise<void> {
  const { p, f } = ctx;
  for (const tmp of [videoOnly, 'mezcla.wav', 'master.wav']) await fs.rm(f(tmp), { force: true }).catch(() => undefined);
  if (conservarBases) return;
  try {
    for (const name of await fs.readdir(p.carpeta)) {
      // Se guardan la base actual (y su versión estabilizada) y la pista de persona de la base en uso
      if (/^(plate|voz|matte|caras|persona|persona-mask)-[0-9a-f]{10}e?\.(mp4|wav|json)$/.test(name) && !name.includes(baseKey)) await fs.rm(f(name), { force: true });
    }
  } catch {
    // no pasa nada si no se puede limpiar
  }
}

type PlacedGraphics = ReturnType<typeof placeGraphics>;

/** C1. Subtítulos, gancho, gráficos y contador en ASS (y la capa de detrás si hay recorte). */
async function subtitlesStage(
  ctx: RenderCtx,
  o: { dir: ResolvedDirection | null; placed: PlacedGraphics; matte: string | null; faces: FaceTrack | null; person: PersonTrack | null; zoomMax: number; hookOn: boolean; ganchoTexto: string; intervals: KeptInterval[] }
) {
  const { p, perfil, f, W, H, total, calidad } = ctx;
  const { dir, placed, matte, faces, person, hookOn } = o;
  const gfx = graphicsEvents(perfil, placed, !!matte, {
    track: faces,
    zoomMax: o.zoomMax,
    hook: hookOn ? [0, perfil.gancho.duracionSeg] : undefined,
  });
  for (const a of gfx.avisos) calidad.push({ ok: a.includes('no cabían') ? false : null, texto: a });
  const subMargin = subtitleMarginFor(ctx, faces, o.zoomMax);
  const style = cardStyle(perfil);
  // Progreso de una lista (barra y contador), con el acento de la paleta
  const progressColor = dir?.progreso?.color ?? perfil.subtitulos.colorResaltado;
  const sz0 = safeZone(perfil.red, perfil.formato);
  const progressCounter = dir?.progreso ? counterEvents(dir.progreso, total, W, sz0.top, sz0.right, progressColor) : [];
  const words = subtitleWords(p.frases, o.intervals);
  // Fase 9: subtítulos anclados a la cara (posición «Bajo el mentón»)
  const posicionar = perfil.subtitulos.posicion === 'cara' ? subtitleAnchor({ perfil, dir, faces, person, W, H }) : undefined;
  if (perfil.subtitulos.posicion === 'cara' && perfil.subtitulos.activo && !posicionar) calidad.push({ ok: false, texto: 'Subtítulos «bajo el mentón» sin detección de cara: van abajo. Instala el kit de herramientas de Claude (MediaPipe) en Edición → Herramientas.' });
  const result = buildAss({
    posicionar,
    perfil,
    words,
    gancho: o.ganchoTexto,
    resaltar: p.resaltar,
    claves: dir?.palabrasClave,
    centrar: dir?.divididas,
    sombra: dir?.sombra,
    duracionFinal: total,
    graficos: [...gfx.front, ...progressCounter],
    // Elementos que piden esconder los subtítulos (texto kinético, capítulos)
    ocultar: [...gfx.hide, ...(dir?.elementos.filter((e) => e.ocultarSubtitulos).map((e) => [e.desde, e.hasta] as [number, number]) ?? [])],
    cardStyle: style,
    marginV: subMargin,
    traduccion: translationLines(p, words),
  });
  await fs.writeFile(f('subtitulos.ass'), result.ass, 'utf-8');
  const burn = (perfil.subtitulos.activo && words.length > 0) || hookOn || gfx.front.length > 0 || progressCounter.length > 0 || Boolean(perfil.firma?.activo && perfil.firma.texto.trim());
  const behindOn = !!matte && gfx.behind.length > 0;
  if (behindOn) await fs.writeFile(f('detras.ass'), buildBehindAss(perfil, style, gfx.behind), 'utf-8');
  if ((burn || behindOn) && !(await hasSubtitlesFilter())) {
    throw new Error('Tu FFmpeg no trae el filtro de subtítulos (libass). Instala la versión "full" de FFmpeg (gyan.dev) y reinicia la app.');
  }
  const fonts = burn || behindOn ? await stageFonts(p.carpeta) : null;
  const fontsOpt = fonts ? `:fontsdir=${fonts}` : '';
  const bar = dir?.progreso ? progressBarFilter(dir.progreso, total, W, sz0.top, progressColor) : null;
  return { result, words, burn, behindOn, fontsOpt, bar };
}

/** C2. Grafo de video completo ([0:v] → [vout]) y efectos de sonido del modo automático. */
async function videoGraph(
  ctx: RenderCtx,
  o: {
    dir: ResolvedDirection | null;
    intervals: KeptInterval[];
    plate: string;
    faces: FaceTrack | null;
    person: PersonTrack | null;
    personMask: string | null;
    matte: string | null;
    zoom: { factor: number; smoothAmount: number };
    hookOn: boolean;
    placed: PlacedGraphics;
    subs: Awaited<ReturnType<typeof subtitlesStage>>;
  }
) {
  const { perfil, W, H, total } = ctx;
  const { dir, subs } = o;
  const c = baseCompositionGraph(subs.behindOn, W, H, total, subs.fontsOpt);
  // Efectos de sonido: cada tipo se puede apagar en el perfil (Sonido)
  const sfx = perfil.sonido;
  const eventos: SfxEvent[] = o.hookOn && sfx.efectosGancho !== false ? [{ tipo: 'impacto', t: 0 }] : [];
  const elementInputs: string[] = [];
  if (dir) {
    const d = await directedGraph(ctx, { dir, intervals: o.intervals, plate: o.plate, faces: o.faces, person: o.person, personMask: o.personMask, firstInput: o.matte ? 2 : 1 });
    c.push(...d.graph);
    elementInputs.push(...d.inputs);
  } else if (perfil.ritmo.zoomEnCortes || perfil.ritmo.zoomSuave) {
    const z = cutZoomGraph(ctx, o.intervals, o.zoom);
    c.push(...z.graph);
    eventos.push(...z.eventos);
  } else {
    c.push(`[comp]null[zc]`);
  }
  // Barra de progreso (listas) antes de los subtítulos
  c.push(...finishGraph(subs.bar, subs.burn, subs.fontsOpt));
  // Efectos en los gráficos: whoosh al entrar una tarjeta, golpe en las palabras gigantes
  if (sfx.efectosGraficos !== false) for (const x of o.placed) eventos.push({ tipo: x.g.tipo === 'detras' ? 'impacto' : 'whoosh', t: Math.max(0, x.start - 0.03) });
  eventos.sort((a, b) => a.t - b.t);
  const spaced = eventos.filter((e, i) => i === 0 || e.t - eventos[i - 1].t >= 0.8);
  return { c, elementInputs, spaced };
}

async function renderEditInner(
  p: EditProject,
  version: number,
  onProgress?: RenderProgress,
  /** conservarBases: no borra las bases de otros cortes (variantes que comparten carpeta). */
  opts: { conservarBases?: boolean } = {}
): Promise<RenderResult> {
  // Con plan de dirección de Claude, el perfil efectivo es el del plan y no hay reglas mecánicas
  const perfil = p.direccion ? directedProfile(p.perfil, p.direccion) : p.perfil;
  // Cortes afinados con el sonido (envolvente del original; se crea la primera vez)
  await ensureEnvelope(p);
  const cutReport: CutReport = { sobreVoz: [] };
  const edited = editIntervals(p, perfil.ritmo, cutReport);
  if (!edited.length) throw new Error('Con los cortes elegidos no queda nada del video. Vuelve a marcar alguna frase para conservar.');
  const { intervals, colaFalta } = withTailAir(p, edited);
  const total = totalDuration(intervals);
  const { width: W, height: H } = formatSize(perfil.formato);
  const ctx: RenderCtx = { p, perfil, f: (name) => editFile(p, name), W, H, total, notas: [], calidad: [], onProgress };
  const { f, notas, calidad } = ctx;
  const overVoice = cutsOverVoiceCheck(cutReport, intervals);
  if (overVoice) calidad.push(overVoice);
  const dir = p.direccion ? resolveDirection(p, p.direccion, intervals, total, await musicDir()) : null;
  if (p.direccion) notas.push(`Dirigido por Claude: ${describeDirection(p.direccion, p.graficos?.filter((g) => g.activo).length)}.`);
  // dirigir_edicion copia el texto del gancho a p.gancho: así, si la persona lo cambia en la app, manda su cambio
  const ganchoTexto = p.gancho;

  // Gráficos y subtítulos
  const placed = placeGraphics(p, intervals, total);
  const wantsBehind = perfil.graficos.textoDetras && placed.some((x) => x.g.tipo === 'detras');

  // ── A. Base (y estabilizada si el plan lo pide) ──
  const { key: baseKey, plate: basePlate, voz } = await buildPlate(p, perfil, intervals, onProgress);
  onProgress?.(30, 'base');
  const { key, plate } = dir?.estabilizar ? await stabilizeStage(ctx, baseKey, basePlate) : { key: baseKey, plate: basePlate };

  // ── B. Recorte, cara y pista de persona ──
  const matte = wantsBehind ? await matteStage(ctx, plate, key) : null;
  const zoom = zoomParams(perfil, dir);
  const hookOn = perfil.gancho.activo && ganchoTexto.trim().length > 0;
  let faces = placed.length || perfil.subtitulos.activo || (dir && dir.camara.length) ? await facesStage(ctx, plate, key, placed.length > 0) : null;
  const { person, personMask } = needsPersonTrack(dir) ? await personStage(ctx, dir, plate, key) : { person: null, personMask: null };
  // Sin detector de caras (OpenCV) pero con pista de persona: las caras salen de ella
  if (!faces && person) faces = personFaces(person);
  onProgress?.(66, 'composicion', 'Gráficos, zoom y subtítulos');

  // ── C. Composición ──
  const subs = await subtitlesStage(ctx, { dir, placed, matte, faces, person, zoomMax: zoom.zoomMax, hookOn, ganchoTexto, intervals });
  const { c, elementInputs, spaced } = await videoGraph(ctx, { dir, intervals, plate, faces, person, personMask, matte, zoom, hookOn, placed, subs });

  const videoOnly = 'video-sin-audio.mp4';
  await fs.writeFile(f('filtros.txt'), c.join(';\n'), 'utf-8');
  await ffmpeg({
    cwd: p.carpeta,
    args: [
      '-y', '-hide_banner', '-i', plate,
      ...(matte ? ['-i', matte] : []),
      ...elementInputs,
      ...(await filterScriptArgs('filtros.txt')),
      '-map', '[vout]', '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-r', String(FPS), '-pix_fmt', 'yuv420p', videoOnly,
    ],
    totalSeconds: total,
    onProgress: (pct) => onProgress?.(65 + Math.round(pct * 0.25), 'composicion', 'Gráficos, zoom y subtítulos'),
  });

  // ── D. Sonido ──
  onProgress?.(91, 'sonido', 'Efectos, música y volumen');
  const audio = await buildFinalAudio({ carpeta: p.carpeta, voz: f(voz), duracion: total, perfil, eventos: dir ? [] : spaced, seed: seedFrom(p.id), direccion: dir, words: subs.words, silenciar: shortBackgroundZones(p, intervals) });
  notas.push(...audio.notas);
  const out = `borrador-v${version}.mp4`;
  await ffmpeg({
    cwd: p.carpeta,
    args: ['-y', '-hide_banner', '-i', videoOnly, '-i', audio.master, '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '320k', '-shortest', '-movflags', '+faststart', out],
    timeoutMs: 10 * 60 * 1000,
  });

  // ── E. Estructura, aire final, portada, calidad y limpieza ──
  let finalDur = await structureStage(ctx, dir, out);
  if (colaFalta > 0.05) {
    await freezeTail(ctx, out, version, colaFalta);
    finalDur += colaFalta;
  }
  const portada = await coverFrame(ctx, out, version, hookOn);
  await qualityChecks(ctx, out, { subs: subs.result, hookOn, placed: placed.length, faces: !!faces, behindOn: subs.behindOn, finalDur });
  await cleanupRender(ctx, videoOnly, baseKey, !!opts.conservarBases);

  return { archivo: out, duracion: finalDur, portada, calidad, notas };
}

/** Fase 8: zonas de voz ajena cortas (no se cortan) que caen dentro de lo conservado, en tiempos del video. */
function shortBackgroundZones(p: EditProject, intervals: KeptInterval[]): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const h of p.frases.flatMap((f) => f.huecos ?? [])) {
    if (h.e - h.s >= CUT_ZONE_SEC) continue;
    for (const iv of intervals) {
      const a = Math.max(h.s, iv.s);
      const b = Math.min(h.e, iv.e);
      if (b > a + 0.02) out.push([iv.out + (a - iv.s), iv.out + (b - iv.s)]);
    }
  }
  return out;
}

/**
 * Fase 9 · subtítulos anclados a la cara: centro superior de la línea justo bajo el mentón en
 * pantalla (con el zoom y el encuadre de la cámara en ese instante). En pantalla dividida, en la
 * mitad de la persona; si la persona no está en cuadro (o tapada a pantalla completa), al 68 %.
 */
function subtitleAnchor(o: { perfil: EditProfile; dir: ResolvedDirection | null; faces: FaceTrack | null; person: PersonTrack | null; W: number; H: number }) {
  const { perfil, dir, faces, person, W, H } = o;
  const chin = chinSeries(person, faces);
  if (!chin) return undefined;
  const face = faceCenter(faces);
  const zoomed = (dir?.camara ?? []).some((c) => c.zoom > 1.02 || (c.zoomFinal ?? 1) > 1.02);
  const fs = dir?.camaraSigueCara && zoomed ? faceSeries(person, faces) : null;
  const followAt = fs ? (t: number) => ({ x: valueAt(fs.x, t), y: valueAt(fs.y, t) }) : undefined;
  const safe = safeZone(perfil.red, perfil.formato);
  const lineH = perfil.subtitulos.tamano * 1.25;
  // ¿Se ve la cara en t? (la detección más cercana, ±0,4 s)
  const seen = person
    ? (t: number) => person.frames.some((f) => f.cara && Math.abs(f.t - t) <= 0.4)
    : faces
      ? (t: number) => faces.frames.some((b, i) => b && Math.abs(i / faces.fps - t) <= 0.4)
      : () => true;
  return (t: number) => {
    const els = dir?.elementos ?? [];
    const away = { x: W / 2, y: Math.round(H * 0.68) };
    if (els.some((e) => e.modo === 'pantalla_completa' && t >= e.desde && t < e.hasta) || !seen(t)) return away;
    const cam = dir ? cameraAt(dir.camara, t, face, followAt, headTopOf(faces)) : { z: 1, cx: 0.5, cy: 0.5 };
    const p = toScreen({ x: valueAt(chin.x, t), y: valueAt(chin.y, t) }, cam);
    let x = p.x * W;
    let y = p.y * H + H * 0.022;
    const split = els.find((e) => e.modo === 'pantalla_dividida' && t >= e.desde && t < e.hasta);
    if (split) {
      // Misma cuenta que elementsFilter: la persona se desplaza con empuje vertical sincronizado hacia su mitad
      const hh = Math.round(H / 4) * 2;
      const assetTop = split.posicion.startsWith('arriba');
      const y0 = Math.round(Math.min(H - hh, Math.max(0, face.y * H - hh * 0.42)));
      const dPush = Math.min(0.22, Math.max(0.05, (split.hasta - split.desde) / 4));
      const pIn = Math.min(1, Math.max(0, (t - split.desde) / dPush));
      const pOut = Math.min(1, Math.max(0, (split.hasta - t) / dPush));
      const pSplit = 1 - Math.pow(1 - Math.min(pIn, pOut), 3);
      y += ((assetTop ? H - hh : 0) - y0) * pSplit;
    }
    x = Math.min(W * 0.72, Math.max(W * 0.28, x));
    y = Math.min(H - safe.bottom - lineH, Math.max(safe.top + 40, y));
    return { x, y };
  };
}

/** Parte de arriba de la cabeza (0–1, mediana): caja de la cara − 45 % de su alto (pelo). */
function headTopOf(faces: FaceTrack | null): number | undefined {
  const tops = (faces?.frames ?? []).filter((b): b is NonNullable<typeof b> => !!b).map((b) => b.y - b.h * 0.45).sort((a, b) => a - b);
  return tops.length ? Math.max(0, tops[Math.floor(tops.length / 2)]) : undefined;
}

// Trabajo pesado: pasa por la cola (lib/editor/heavy-queue.ts)
export const renderEdit = (...a: Parameters<typeof renderEditInner>) => heavy('render del video', () => renderEditInner(...a));
