import fs from 'fs/promises';
import fsSync from 'fs';
import path from 'path';
import { z } from 'zod';
import { ProfileInputSchema } from '@/config/editor-looks';
import { errorMessage } from '@/lib/errors';
import {
  CODE_CHECK_DESCRIPTION,
  CODE_VIDEO_BATCH_DESCRIPTION,
  CodeCheckSchema,
  CodeVideoBatchSchema,
  CodeVideoError,
  checkCodeVideo,
  renderCodeVideos,
} from '@/lib/ai/claude-code/code-video';
import { listProfiles, normalizeProfile } from './profile-store';
import { runAction } from './actions';
import { EditError, getEdit, logActivity, updateEdit } from './edit-store';
import { ffmpeg, probeVideo } from './media';
import { phraseText, subtitleWords, totalDuration } from './timeline';
import { placeGraphics } from './graphics';
import { editIntervals, ensureEnvelope } from './cuts';
import {
  DirectionError,
  DirectionInputSchema,
  analyzeRhythm,
  describeDirection,
  directedProfile,
  prepareDirection,
} from './direction';
import { musicDir } from './audio';
import { captureClaudeAudio, materializeLibraryRefs } from './audio-library';
import { buildClaudeEditingStyleContext } from './editing-styles';
import { BridgeToolError, EDITOR_STUDIO_BRIDGE_TOOLS } from './studio-bridge';
import type { EditProject } from './types';
import {
  AgentToolError,
  assertIdle,
  beatReport,
  deepMerge,
  insideFolder,
  planBeats,
  planInFinal,
  tool,
  waitForRender,
  type AgentTool,
} from './tools/shared';
import { LEARNING_AND_FEEDBACK_TOOLS } from './tools/learning-tools';
import { MEDIA_AND_KIT_TOOLS } from './tools/media-kit-tools';
import { PAID_BRAND_AND_OUTPUT_TOOLS } from './tools/paid-brand-tools';
import { hojaContactoBorradorTool, revisarBorradorVisualTool } from './tools/visual-qa';

export { AgentToolError };

/**
 * Coordinador modular de herramientas MCP de Claude sobre UNA edición (`LULO_TOOLSET=editor`).
 * Las herramientas están organizadas por dominio bajo `lib/editor/tools/`:
 *  - `tools/shared.ts`: helpers comunes, validación y métricas de ritmo/beats
 *  - `tools/visual-qa.ts`: hoja de contacto 4×3 y QA visual delegado
 *  - `tools/learning-tools.ts`: feedback, manual, skills, estilos de edición, métricas y referencias
 *  - `tools/media-kit-tools.ts`: catálogo, biblioteca de audio, beats, kit gráfico, portada, persona, fuentes
 *  - `tools/paid-brand-tools.ts`: aprobaciones, voz/doblaje, marcas, variantes, exportación y score
 *  - `studio-bridge.ts` + `bridge/*`: puente hacia Imagen, Avatar, Clips IA, Clonación, Video IA y UGC
 */

/** Lo que Claude necesita ver de la edición, sin las palabras sueltas (pesan mucho). */
function snapshot(p: EditProject) {
  return {
    titulo: p.titulo,
    estado: p.estado,
    carpeta: p.carpeta,
    pedidoOriginal: p.pedido,
    original: p.original,
    ...(p.partes?.length
      ? {
          partes: p.partes.map((x, i) => ({
            n: i + 1,
            nombre: x.nombre,
            archivo: `partes/${x.archivo}`,
            desde: x.inicio,
            hasta: x.fin,
            tieneAudio: x.tieneAudio,
            tamano: `${x.ancho}x${x.alto}`,
          })),
          nota_partes: 'El original son estos videos unidos en orden; desde/hasta = segundos del original.',
        }
      : {}),
    perfil: p.perfil,
    gancho: p.gancho,
    resaltar: p.resaltar,
    resumenIA: p.resumenIA,
    ...(p.marcaId ? { marcaId: p.marcaId, nota_marca: 'Esta edición tiene marca: mira estandar_marca.' } : {}),
    frases: p.frases.map((f) => ({
      id: f.id,
      desde: Number(f.s.toFixed(2)),
      hasta: Number(f.e.toFixed(2)),
      texto: f.textoEditado ?? phraseText(f),
      cortar: f.cortar,
      motivo: f.motivo,
      ...(f.voz === 'fondo' ? { vozDeFondo: true } : {}),
      ...(f.palabras.some((w) => w.cortar) ? { palabrasQuitadas: f.palabras.filter((w) => w.cortar).map((w) => w.t).join(' ') } : {}),
      ...(f.huecos?.length ? { vozAjenaCerca: f.huecos } : {}),
    })),
    graficos: p.graficos ?? [],
    ...(p.aprobaciones?.length
      ? {
          aprobaciones: p.aprobaciones.map((a) => ({
            aprobacionId: a.id,
            concepto: a.concepto,
            montoUSD: a.montoUSD,
            usadoUSD: a.usadoUSD,
            estado: a.estado,
          })),
          nota_aprobaciones:
            'Gastos pedidos con pedir_aprobacion: con estado «aprobada» y saldo, usa su aprobacionId en las herramientas de pago; «pendiente» = la persona aún no decide.',
        }
      : {}),
    direccion: p.direccion ? planInFinal(p) : null,
    borrador: p.borrador,
    error: p.error?.mensaje,
    ultimaActividad: p.actividad.slice(-8),
  };
}

function structureNote(p: EditProject) {
  if (!p.direccion?.arranque && !p.direccion?.pausas?.length) return {};
  const plan = planInFinal(p);
  const avance = plan.arranque ? Number((plan.arranque.hasta - plan.arranque.desde).toFixed(2)) : 0;
  const pausas = (plan.pausas ?? []).map((x) => ({ enPrincipal: x.t, duracion: x.duracion }));
  return {
    estructura: {
      avanceAlInicioSeg: avance,
      pausas,
      comoConvertir:
        'Estos tiempos (y los del plan) son de la línea PRINCIPAL. En el borrador final: tiempo = principal + avanceAlInicioSeg + la suma de las pausas que caen antes. Para una nota del equipo en [mm:ss] del borrador, haz la cuenta al revés.',
    },
  };
}

const verEdicion = tool({
  name: 'ver_edicion',
  description:
    'Estado completo de la edición: perfil de estilo (subtítulos, gancho, ritmo, sonido, gráficos, formato), frases con tiempos del video ORIGINAL y si se cortan, partes, gráficos, borrador actual y carpeta de trabajo. Úsala siempre antes de cambiar algo.',
  schema: z.object({}),
  run: async (editId) => {
    const p = await getEdit(editId);
    const [perfilesList, editingStyleCtx] = await Promise.all([listProfiles(), buildClaudeEditingStyleContext(p)]);
    const perfiles = perfilesList.map((x) => ({ id: x.id, nombre: x.nombre, descripcion: x.descripcion }));
    return { ...snapshot(p), ...editingStyleCtx, perfilesDisponibles: perfiles };
  },
});

const cambiarPerfil = tool({
  name: 'cambiar_perfil',
  description:
    'Cambia el estilo SOLO de esta edición (no toca la biblioteca de perfiles). Recibe un cambio parcial con la misma forma que `perfil` de ver_edicion. Después hay que renderizar.',
  schema: z.object({ cambios: z.record(z.string(), z.unknown()) }),
  run: async (editId, { cambios }) => {
    const { edit } = await updateEdit(editId, (p) => {
      assertIdle(p);
      const base = normalizeProfile(p.perfil);
      const merged = deepMerge(base as unknown as Record<string, unknown>, cambios);
      const parsed = ProfileInputSchema.safeParse(merged);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        throw new AgentToolError(`${issue?.path.join(' › ') || 'perfil'}: ${issue?.message ?? 'valor no válido'}`);
      }
      p.perfil = { ...base, ...parsed.data, id: base.id, creado: base.creado, actualizado: new Date().toISOString() };
      logActivity(p, 'Claude cambió el estilo de esta edición.');
    });
    return { ok: true, perfil: edit.perfil };
  },
});

function byIdChanged(prev: EditProject, f: { id: string; cortar: boolean; textoEditado?: string }) {
  const x = prev.frases.find((y) => y.id === f.id);
  return !!x && (x.cortar !== f.cortar || (x.textoEditado ?? '') !== (f.textoEditado ?? ''));
}

const cambiarGuion = tool({
  name: 'cambiar_guion',
  description:
    'Cambia qué frases se cortan, el texto de los subtítulos, el gancho, las palabras resaltadas, los gráficos o el perfil base. Después hay que renderizar.',
  schema: z.object({
    frases: z.array(z.object({ id: z.string(), cortar: z.boolean(), textoEditado: z.string().max(600).optional() })).optional(),
    gancho: z.string().max(120).optional(),
    resaltar: z.array(z.string().max(40)).max(20).optional(),
    graficos: z.array(z.record(z.string(), z.unknown())).max(20).optional(),
    perfilId: z.string().optional(),
  }),
  run: async (editId, input) => {
    const current = await getEdit(editId);
    if (input.frases) {
      const byId = new Map(input.frases.map((f) => [f.id, f]));
      const unknownIds = input.frases.filter((f) => !current.frases.some((x) => x.id === f.id)).map((f) => f.id);
      if (unknownIds.length) throw new AgentToolError(`Frases que no existen: ${unknownIds.join(', ')}. Mira los id en ver_edicion.`);
      input.frases = current.frases.map((f) => {
        const c = byId.get(f.id);
        return c ?? { id: f.id, cortar: f.cortar, ...(f.textoEditado ? { textoEditado: f.textoEditado } : {}) };
      });
    }
    const edit = await runAction(editId, { accion: 'guardar_revision', ...input }).catch((err) => {
      throw new AgentToolError(errorMessage(err), err instanceof EditError ? err.status : 400);
    });
    await updateEdit(editId, (p) => logActivity(p, 'Claude ajustó el guion de la edición.'));
    const intervals = editIntervals(edit, normalizeProfile(edit.perfil).ritmo);
    return {
      ok: true,
      frases: {
        total: edit.frases.length,
        conservadas: edit.frases.filter((f) => !f.cortar).length,
        cambiadasAhora: input.frases ? input.frases.filter((f) => byIdChanged(current, f)).length : 0,
      },
      duracionBorradorSeg: Number(totalDuration(intervals).toFixed(2)),
      gancho: edit.gancho,
      graficosActivos: (edit.graficos ?? []).filter((g) => g.activo).length,
      perfil: edit.perfil.nombre,
      siguiente: 'Los tiempos del borrador cambiaron: si tienes un plan de dirección, vuelve a mirar palabras_borrador antes de ajustar tiempos. Después, renderizar.',
    };
  },
});

const r2 = (n: number) => Math.round(n * 100) / 100;

const palabrasBorrador = tool({
  name: 'palabras_borrador',
  description:
    'Cada palabra que se dice con su inicio y fin EN EL VIDEO DEL BORRADOR (ya con los cortes del motor), y el texto de cada frase. Úsala para sincronizar textos, capturas, zooms o efectos con lo que se va diciendo.',
  schema: z.object({}),
  run: async (editId) => {
    const p = await getEdit(editId);
    const intervals = editIntervals(p, normalizeProfile(p.perfil).ritmo);
    const palabras = subtitleWords(p.frases, intervals);
    const kept = p.frases.filter((f) => !f.cortar);
    return {
      nota: 'Tiempos del borrador que hace el motor (renderizar). Si tu versión cambia la duración o el orden, recalcula a partir de estos.',
      ...structureNote(p),
      formato: 'Cada frase: [n, desde, hasta, texto] y sus palabras como "palabra inicio-fin" (segundos del borrador, 2 decimales).',
      frases: kept.map((f, i) => {
        const ws = palabras.filter((w) => w.frase === i);
        return {
          f: [i, ws[0] ? r2(ws[0].s) : null, ws.length ? r2(ws[ws.length - 1].e) : null, f.textoEditado ?? phraseText(f)],
          p: ws.map((w) => `${w.t} ${r2(w.s)}-${r2(w.e)}`).join(' | '),
        };
      }),
    };
  },
});

async function listen(file: string) {
  const out = await ffmpeg({
    args: ['-hide_banner', '-nostats', '-i', file, '-filter_complex', '[0:a]asplit[a][b];[a]ebur128=peak=true[x];[b]silencedetect=noise=-38dB:d=0.3[y]', '-map', '[x]', '-map', '[y]', '-f', 'null', '-'],
    timeoutMs: 120_000,
  }).catch((err) => {
    throw new AgentToolError(`No se pudo analizar el audio: ${errorMessage(err)}`);
  });
  const momentary: Array<{ t: number; lufs: number }> = [];
  let next = 0;
  for (const m of out.matchAll(/t:\s*([\d.]+)\s+TARGET.*?M:\s*(-?[\d.]+|-inf)/g)) {
    const t = Number(m[1]);
    if (t + 1e-6 < next) continue;
    next = t + 0.5;
    momentary.push({ t: Math.round(t * 10) / 10, lufs: m[2] === '-inf' ? -70 : Number(m[2]) });
  }
  const integrated = /I:\s*(-?[\d.]+) LUFS/.exec(out.slice(out.lastIndexOf('Summary')));
  const truePeak = /Peak:\s*(-?[\d.]+) dBFS/.exec(out.slice(out.lastIndexOf('Summary')));
  const silences: Array<{ desde: number; hasta: number }> = [];
  for (const m of out.matchAll(/silence_start:\s*([\d.]+)[\s\S]*?silence_end:\s*([\d.]+)/g)) {
    silences.push({ desde: Number(Number(m[1]).toFixed(2)), hasta: Number(Number(m[2]).toFixed(2)) });
  }
  const picos = momentary.filter((x, i) => i > 0 && x.lufs - momentary[i - 1].lufs >= 6).map((x) => ({ t: x.t, lufs: x.lufs }));
  return {
    integradoLUFS: integrated ? Number(integrated[1]) : null,
    picoVerdaderoDBFS: truePeak ? Number(truePeak[1]) : null,
    volumenCadaMedioSegundo: momentary,
    picos,
    silencios: silences,
    comoLeerlo:
      'Voz clara en redes: integrado cerca de −14 LUFS y pico ≤ −1 dBFS. Un efecto se nota como pico breve; si la voz baja mucho donde hay efectos o música, están demasiado fuertes. Silencios largos en mitad del video = algo falta.',
  };
}

const escucharAudio = tool({
  name: 'escuchar_audio',
  description:
    'Escucha el audio de un video o audio de la carpeta (por defecto el borrador actual) y devuelve volumen cada medio segundo, integrado LUFS, picos y silencios.',
  schema: z.object({ archivo: z.string().max(260).optional().describe('Ruta relativa dentro de la carpeta; vacío = borrador actual') }),
  run: async (editId, { archivo }) => {
    const p = await getEdit(editId);
    const rel = archivo || p.borrador?.archivo;
    if (!rel) throw new AgentToolError('Todavía no hay borrador: indica el archivo.');
    const file = insideFolder(p, rel);
    if (!fsSync.existsSync(file)) throw new AgentToolError(`No existe ${rel}.`, 404);
    return { archivo: rel, ...(await listen(file)) };
  },
});

const planearGraficos = tool({
  name: 'planear_graficos',
  description: 'Propuesta AUTOMÁTICA de gráficos según guion y perfil. Mejor escríbelos tú en dirigir_edicion (campo graficos).',
  schema: z.object({}),
  run: async (editId) => {
    const edit = await runAction(editId, { accion: 'proponer_graficos' }).catch((err) => {
      throw new AgentToolError(errorMessage(err), err instanceof EditError ? err.status : 400);
    });
    return { ok: true, graficos: edit.graficos ?? [] };
  },
});

const renderizar = tool({
  name: 'renderizar',
  description: 'Arma el video con el motor de la app usando el perfil, guion y plan actuales, y espera hasta 15 min.',
  schema: z.object({}),
  run: async (editId) => {
    await runAction(editId, { accion: 'renderizar' }).catch((err) => {
      throw new AgentToolError(errorMessage(err), err instanceof EditError ? err.status : 400);
    });
    return waitForRender(editId, 15 * 60_000);
  },
});

const esperarRender = tool({
  name: 'esperar_render',
  description: 'Espera (hasta 10 min) a que termine el análisis o render en curso y devuelve el resultado.',
  schema: z.object({}),
  run: (editId) => waitForRender(editId, 10 * 60_000),
});

const publicarBorrador = tool({
  name: 'publicar_borrador',
  description: 'Muestra en la app un video MP4 (H.264 + AAC) que hiciste tú como nueva versión del borrador.',
  schema: z.object({ archivo: z.string().min(1).max(260), nota: z.string().min(3).max(300) }),
  run: async (editId, { archivo, nota }) => {
    const p = await getEdit(editId);
    assertIdle(p);
    const src = insideFolder(p, archivo);
    if (!fsSync.existsSync(src)) throw new AgentToolError(`No existe ${archivo} en la carpeta de la edición.`, 404);
    if (path.extname(src).toLowerCase() !== '.mp4') throw new AgentToolError('El borrador tiene que ser .mp4 (H.264 + AAC).');
    if (path.basename(src) === p.original.archivo) throw new AgentToolError('Ese es el video original, no un borrador.');
    if (/^borrador-v\d+\.mp4$/i.test(path.basename(src)) && path.dirname(src) === path.resolve(p.carpeta)) {
      throw new AgentToolError('Ese borrador ya está en la app (lo dejó renderizar). publicar_borrador es solo para videos que hiciste tú.');
    }
    const info = await probeVideo(src);
    if (!info.tieneVideo || info.duracion <= 0) throw new AgentToolError('Ese archivo no tiene una pista de video válida.');

    const version = (p.borrador?.version ?? 0) + 1;
    const nombre = `borrador-v${version}.mp4`;
    const portada = `portada-v${version}.jpg`;
    const dest = path.join(/*turbopackIgnore: true*/ p.carpeta, nombre);
    if (path.resolve(src) !== path.resolve(dest)) await fs.copyFile(src, dest);
    const thumbAt = Math.min(1, info.duracion / 3).toFixed(2);
    await ffmpeg({
      args: ['-y', '-hide_banner', '-ss', thumbAt, '-i', dest, '-frames:v', '1', '-q:v', '3', path.join(/*turbopackIgnore: true*/ p.carpeta, portada)],
      timeoutMs: 60_000,
    }).catch(() => undefined);
    const hasThumb = fsSync.existsSync(path.join(/*turbopackIgnore: true*/ p.carpeta, portada));

    const { edit } = await updateEdit(editId, (x) => {
      x.borrador = {
        archivo: nombre,
        duracion: info.duracion,
        creado: new Date().toISOString(),
        version,
        portada: hasThumb ? portada : undefined,
        calidad: [{ ok: null, texto: `Hecho por Claude fuera del motor de la app: ${nota}` }],
        notas: [nota],
      };
      x.estado = 'borrador';
      x.error = undefined;
      logActivity(x, `Claude publicó la versión ${version}: ${nota}`);
    });
    return { ok: true, borrador: edit.borrador };
  },
});

const revisarHtmlVideo = tool({
  name: 'revisar_html_video',
  description: CODE_CHECK_DESCRIPTION,
  schema: CodeCheckSchema,
  run: async (editId, input) => {
    const p = await getEdit(editId);
    return checkCodeVideo(p.carpeta, input).catch((err) => {
      throw err instanceof CodeVideoError ? new AgentToolError(err.message, err.status) : err;
    });
  },
});

const renderizarHtmlVideo = tool({
  name: 'renderizar_html_video',
  description: CODE_VIDEO_BATCH_DESCRIPTION,
  schema: CodeVideoBatchSchema,
  run: async (editId, input) => {
    const p = await getEdit(editId);
    return renderCodeVideos(p.carpeta, input).catch((err) => {
      throw err instanceof CodeVideoError ? new AgentToolError(err.message, err.status) : err;
    });
  },
});

const dirigirEdicion = tool({
  name: 'dirigir_edicion',
  description:
    'Guarda TU plan de dirección y el motor lo ejecuta tal cual al renderizar: camara, transiciones, color, subtitulos, palabrasClave, gancho, graficos, estiloGraficos, elementos, sonidos, musica, voz, ambientes y volumenFinal. TIEMPOS EN SEGUNDOS DEL VIDEO FINAL (palabras_borrador). `borrar: true` quita el plan entero. Después, renderizar.',
  schema: DirectionInputSchema.extend({ borrar: z.boolean().optional() }),
  run: async (editId, input) => {
    const { borrar, ...plan } = input;
    let resumen = '';
    let avisos: string[] = [];
    const lib = await musicDir();
    if (!borrar) {
      const carpeta = (await getEdit(editId)).carpeta;
      const probs = await materializeLibraryRefs(carpeta, plan);
      if (probs.length) throw new AgentToolError(`El plan tiene problemas, corrígelos y vuelve a mandarlo:\n${probs.join('\n')}`);
      captureClaudeAudio(carpeta, plan);
    }
    const { edit } = await updateEdit(editId, (p) => {
      assertIdle(p);
      if (borrar) {
        p.direccion = undefined;
        logActivity(p, 'Claude quitó su plan de dirección.');
        return;
      }
      const intervals = editIntervals(p, normalizeProfile(p.perfil).ritmo);
      try {
        const r = prepareDirection(p, plan, intervals, totalDuration(intervals), p.direccion, lib);
        p.direccion = r.direccion;
        if (r.graficos) p.graficos = r.graficos;
        if (plan.gancho?.texto !== undefined) p.gancho = plan.gancho.texto;
        avisos = r.avisos;
        resumen = describeDirection(r.direccion, (p.graficos ?? []).filter((g) => g.activo).length);
        logActivity(p, `Claude dirigió la edición: ${resumen}.`);
      } catch (err) {
        if (err instanceof DirectionError) throw new AgentToolError(`El plan tiene problemas, corrígelos y vuelve a mandarlo:\n${err.message}`);
        throw err;
      }
    });
    if (borrar) return { ok: true, plan: null };
    const finalPlan = planInFinal(edit);
    const intervals = editIntervals(edit, normalizeProfile(edit.perfil).ritmo);
    const total = totalDuration(intervals);
    const graphicStarts = placeGraphics(edit, intervals, total).map((g) => g.start);
    const sub = directedProfile(edit.perfil, edit.direccion!).subtitulos;
    const ritmo = analyzeRhythm(finalPlan, graphicStarts, total, sub.activo ? sub.tamano : undefined);
    const pb = await planBeats(edit).catch(() => null);
    const beat = pb ? beatReport(finalPlan, pb.grid) : undefined;
    if (beat?.avisos.length) ritmo.avisos.push(...beat.avisos);
    return {
      ok: true,
      resumen,
      avisos,
      ritmo,
      ...(beat ? { musicaBeat: { musica: pb!.musica, bpm: beat.bpm, confianza: beat.confianza, cortesEnElBeat: beat.cortesEnElBeat } } : {}),
      siguiente: ritmo.avisos.length
        ? 'Corrige los avisos de ritmo (vuelve a llamar a dirigir_edicion solo con las secciones que cambien) y después renderizar.'
        : 'El ritmo está equilibrado: renderizar y después revisa con revisar_borrador_visual / hoja_contacto_borrador y escuchar_audio.',
      plan: `Guardado: ${Object.keys(plan).filter((k) => (plan as Record<string, unknown>)[k] !== undefined).join(', ') || 'sin cambios'}. Duración final ${total.toFixed(2)} s. El plan completo, si lo necesitas, en ver_edicion.`,
    };
  },
});

export const EDITOR_AGENT_TOOLS: AgentTool[] = [
  ...LEARNING_AND_FEEDBACK_TOOLS,
  ...MEDIA_AND_KIT_TOOLS,
  ...PAID_BRAND_AND_OUTPUT_TOOLS,
  tool(hojaContactoBorradorTool),
  tool(revisarBorradorVisualTool),
  dirigirEdicion,
  verEdicion,
  palabrasBorrador,
  escucharAudio,
  cambiarPerfil,
  cambiarGuion,
  planearGraficos,
  renderizar,
  esperarRender,
  revisarHtmlVideo,
  renderizarHtmlVideo,
  publicarBorrador,
  ...(EDITOR_STUDIO_BRIDGE_TOOLS as unknown as AgentTool[]),
];

export function editorAgentToolsManifest() {
  return EDITOR_AGENT_TOOLS.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: z.toJSONSchema(t.schema, { io: 'input' }),
  }));
}

export async function runEditorAgentTool(editId: string, name: string, raw: unknown): Promise<unknown> {
  const t = EDITOR_AGENT_TOOLS.find((x) => x.name === name);
  if (!t) throw new AgentToolError(`Herramienta desconocida: "${name}".`, 404);
  const parsed = t.schema.safeParse(raw ?? {});
  if (!parsed.success) {
    throw new AgentToolError(`Datos no válidos — ${parsed.error.issues.map((i) => `${i.path.join('.') || 'entrada'}: ${i.message}`).join('; ')}`);
  }
  try {
    await getEdit(editId)
      .then((p) => ensureEnvelope(p))
      .catch(() => null);
    return await t.run(editId, parsed.data);
  } catch (err) {
    if (err instanceof AgentToolError) throw err;
    if (err instanceof BridgeToolError) throw new AgentToolError(err.message, err.status);
    if (err instanceof EditError) throw new AgentToolError(err.message, err.status);
    throw new AgentToolError(errorMessage(err, 'No se pudo completar.'), 500);
  }
}
