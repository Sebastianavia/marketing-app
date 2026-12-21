import fsSync from 'fs';
import path from 'path';
import { z } from 'zod';
import { errorMessage } from '@/lib/errors';
import { originFeedbackForClaude, respondFromAgent, takeFeedbackFromAgent } from '@/lib/feedback/feedback';
import {
  LEARNED_LIST_DESCRIPTION,
  LEARNED_SAVE_DESCRIPTION,
  LearnedListSchema,
  LearnedSkillError,
  SaveSkillSchema,
  listLearnedForAgent,
  saveLearnedSkill,
} from '@/lib/ai/claude-code/learned-skills';
import { AGENT_VIDEO_SKILLS } from '@/lib/ai/claude-code/video-skills';
import { getEdit, logActivity, updateEdit } from '../edit-store';
import { listEditingStyles, recordStyleLearning } from '../editing-styles';
import { AREA_LABEL, LessonSchema, learnLessons, loadManual } from '../manual';
import { editAsset } from '../direction';
import { MetricInputSchema, analyzeRetention, bestTime, measureReference, metricsDoc, newMetric, referencesDoc, saveReference, shareMetric } from '../learning';
import { AgentToolError, tool, type AgentTool } from './shared';

const verFeedback = tool({
  name: 'ver_feedback',
  description:
    'Estado y notas de los borradores de esta edición subidos a la app de feedback (En revisión del equipo, Enviado a Claude, Claude trabajando, Claude respondió, Versión anterior). Tiempos [mm:ss] DEL BORRADOR subido: ubícalos con palabras_borrador. $0.',
  schema: z.object({}),
  run: async (editId) => originFeedbackForClaude('edicion', editId),
});

const tomarFeedback = tool({
  name: 'tomar_feedback',
  description:
    'Extrae las notas y el feedback que el equipo envió a Claude desde la app de feedback (estado «Enviado a Claude»): las descarga y deja esa versión en «Claude trabajando». Devuelve las notas para ejecutarlas. `key` sale de ver_feedback. $0.',
  schema: z.object({ key: z.string().min(1).max(400) }),
  run: async (editId, { key }) => takeFeedbackFromAgent(key, 'Claude · editor', { servicio: 'edicion', id: editId }),
});

const responderFeedback = tool({
  name: 'responder_feedback',
  description:
    'Al terminar de aplicar el feedback, deja tu respuesta para el equipo: nota por nota qué cambiaste y qué no se pudo (y por qué). La verán en la app de feedback y el video pasa a «Claude respondió». $0.',
  schema: z.object({ key: z.string().min(1).max(400), resumen: z.string().min(10).max(4000) }),
  run: async (editId, { key, resumen }) => ({
    ...(await respondFromAgent(key, resumen, { servicio: 'edicion', id: editId })),
    siguiente: 'Ahora guarda en el manual las lecciones generales de estas notas con aprender_del_feedback (mira ver_manual para confirmar las que ya existen).',
  }),
});

const verManual = tool({
  name: 'ver_manual',
  description:
    'El MANUAL DE EDICIÓN de Lulo (compartido por el equipo): todas las reglas activas con su id, área, por qué y cuántas veces el feedback las confirmó. Úsalo antes de aprender_del_feedback para confirmar reglas existentes en vez de duplicarlas. $0.',
  schema: z.object({}),
  run: async () => {
    const { manual, compartido, aviso } = await loadManual();
    return {
      version: manual.version,
      compartido,
      aviso,
      reglas: manual.reglas
        .filter((r) => r.estado === 'activa')
        .map((r) => ({ id: r.id, area: AREA_LABEL[r.area], regla: r.regla, porQue: r.porQue, confirmaciones: r.confirmaciones })),
    };
  },
});

const aprenderDelFeedback = tool({
  name: 'aprender_del_feedback',
  description:
    'Guarda en el MANUAL DE EDICIÓN (compartido por los 4 del equipo) lo aprendido del feedback o de lo que pide la persona: reglas GENERALES y accionables para cualquier video. Cada lección: area, regla, porQue, nota (la del equipo que la originó) y, si repite una regla existente, confirma = su id (ver_manual). Entran activas al momento. $0.',
  schema: z.object({ lecciones: z.array(LessonSchema).min(1).max(12) }),
  run: async (editId, { lecciones }) => {
    const p = await getEdit(editId);
    const { manual, result } = await learnLessons(lecciones, p.titulo, 'Claude');
    await updateEdit(editId, (x) => logActivity(x, `Claude guardó ${result.length} lección(es) en el manual de edición (v${manual.version}).`));
    return { ok: true, version: manual.version, lecciones: result };
  },
});

const skillsAprendidas = tool({
  name: 'skills_aprendidas',
  description: LEARNED_LIST_DESCRIPTION,
  schema: LearnedListSchema,
  run: async (_editId, { nombre }) =>
    listLearnedForAgent(nombre, AGENT_VIDEO_SKILLS).catch((err) => {
      throw err instanceof LearnedSkillError ? new AgentToolError(err.message, err.status) : err;
    }),
});

const guardarSkill = tool({
  name: 'guardar_skill',
  description: LEARNED_SAVE_DESCRIPTION,
  schema: SaveSkillSchema,
  run: async (editId, input) => {
    try {
      const { skill, creada } = await saveLearnedSkill(input, 'Claude · editor', { reserved: AGENT_VIDEO_SKILLS });
      await updateEdit(editId, (x) => logActivity(x, `Claude ${creada ? 'creó' : 'actualizó'} la skill «${skill.nombre}» (v${skill.version}): ${input.motivo}`));
      return { ok: true, nombre: skill.nombre, version: skill.version, creada, nota: 'Se carga como skill en el siguiente turno de cualquier Claude de Lulo.' };
    } catch (err) {
      throw err instanceof LearnedSkillError ? new AgentToolError(err.message, err.status) : err;
    }
  },
});

const verEstilosEdicion = tool({
  name: 'ver_estilos_edicion',
  description:
    'Lista todos los Estilos de Edición extraídos de videos de referencia (técnicas de animaciones, cambios de fondo, ritmo, cortes, zooms, transiciones, SFX, hook y mejoras aprendidas en videos previos). Úsala para estudiar cómo replicar una técnica manteniendo siempre los colores y fuentes del cliente. $0.',
  schema: z.object({}),
  run: async () => {
    const { styles } = await listEditingStyles();
    return {
      total: styles.length,
      styles: styles.map((s) => ({
        id: s.id,
        name: s.name,
        description: s.description,
        usesCount: s.usesCount ?? 0,
        study: s.study,
        learnings: s.learnings ?? [],
      })),
    };
  },
});

const mejorarEstiloEdicion = tool({
  name: 'mejorar_estilo_edicion',
  description:
    'Guarda una mejora técnica aprendida al aplicar un Estilo de Edición (qué animación, cambio de fondo, recorte, transición, timing o ajuste de SFX funcionó bien y qué evitar la próxima vez). Se comparte con el equipo en R2 para que Claude ejecute ese estilo cada vez mejor. Nunca guardes colores ni fuentes de un cliente específico como regla fija. $0.',
  schema: z.object({
    styleId: z.string().min(4).max(60).describe('ID del estilo de edición (de ver_edicion o ver_estilos_edicion)'),
    tecnica: z.string().trim().min(3).max(160).describe('Área o técnica (ej. "Cambio de fondo con cutout", "Animación de subtítulos", "Transición en hook")'),
    queFunciono: z.string().trim().min(5).max(400).describe('Qué ajuste o técnica concreta dio un gran resultado'),
    queEvitar: z.string().trim().max(300).optional().describe('Qué fallo o error evitar la próxima vez'),
    nuevaRegla: z.string().trim().max(260).optional().describe('Regla corta y accionable (agnóstica de colores/fuentes) para sumar al estilo'),
  }),
  run: async (editId, input) => {
    const p = await getEdit(editId);
    const updated = await recordStyleLearning(input.styleId, {
      video: p.titulo,
      tecnica: input.tecnica,
      queFunciono: input.queFunciono,
      queEvitar: input.queEvitar,
      nuevaRegla: input.nuevaRegla,
      quien: 'Claude',
    });
    return {
      ok: true,
      styleId: updated.id,
      name: updated.name,
      usesCount: updated.usesCount ?? 1,
      totalLearnings: updated.learnings?.length ?? 0,
      nota: 'Mejora guardada en el estilo (compartida con el equipo). La próxima edición que use este estilo aprovechará este aprendizaje.',
    };
  },
});

const registrarMetricas = tool({
  name: 'registrar_metricas',
  description:
    'Registra las métricas reales de este video publicado (de una captura o CSV que la persona adjuntó: léelos tú con Read) y cruza la curva de retención con el plan: en cada caída fuerte te dice qué había en pantalla, cuántos segundos llevaba sin cambio visual y qué se decía. Con eso guarda lecciones con evidencia (aprender_del_feedback). retencion: [{t (segundo del video publicado), pct}] con todos los puntos que puedas leer de la gráfica. Se comparte con el equipo (para comparar y la mejor hora). $0.',
  schema: MetricInputSchema,
  run: async (editId, input) => {
    const p = await getEdit(editId);
    const m = await newMetric(p, input);
    await updateEdit(editId, (q) => {
      q.metricas = [...(q.metricas ?? []), m];
      logActivity(q, `Métricas de ${input.red} registradas${input.vistas !== undefined ? ` (${input.vistas} vistas)` : ''}.`);
    });
    await shareMetric(p, m).catch(() => undefined);
    const { compartido } = await metricsDoc.load();
    return { ok: true, compartido, ...analyzeRetention(p, input) };
  },
});

const mejorHora = tool({
  name: 'mejor_hora',
  description: 'Mejor día y franja para publicar según las métricas reales del equipo (registrar_metricas con fecha y hora). Con pocos datos devuelve solo una orientación general por red (y lo dice). $0.',
  schema: z.object({}),
  run: async () => bestTime(),
});

const analizarReferencia = tool({
  name: 'analizar_referencia',
  description:
    'Mide un video de referencia viral (url de YouTube/TikTok/Instagram que se baja con yt-dlp, o un archivo de la carpeta o del material): cortes por minuto, duración media y máxima de los planos, primer corte, volumen y BPM, y deja una HOJA de 12 fotogramas (Read) para que veas subtítulos, colores, gráficos y encuadres. Luego guarda tu ficha con guardar_referencia. El video es solo para medir: nunca lo uses dentro de una edición. $0.',
  schema: z.object({ url: z.string().url().optional(), archivo: z.string().max(400).optional(), nombre: z.string().max(80).optional() }),
  run: async (editId, input) => {
    let archivo: string | undefined;
    if (input.archivo) {
      const p = await getEdit(editId);
      archivo = path.isAbsolute(input.archivo) ? input.archivo : editAsset(p.carpeta, input.archivo);
      if (!fsSync.existsSync(archivo)) throw new AgentToolError(`No existe «${input.archivo}».`);
    }
    if (!input.url && !archivo) throw new AgentToolError('Indica url o archivo.');
    try {
      const r = await measureReference({ url: input.url, archivo, nombre: input.nombre });
      return { ...r, siguiente: r.hoja ? `Mira la hoja (Read ${r.hoja}) y guarda la ficha con guardar_referencia { id: "${r.ficha.id}", estilo, ideas, cuandoUsar }.` : 'Guarda la ficha con guardar_referencia.' };
    } catch (err) {
      throw new AgentToolError(errorMessage(err, 'No se pudo analizar la referencia.'), 400);
    }
  },
});

const guardarReferencia = tool({
  name: 'guardar_referencia',
  description:
    'Guarda (compartida con el equipo) la ficha de una referencia medida con analizar_referencia, con lo que viste: estilo (subtítulos, colores, gráficos, encuadres, ritmo), ideas concretas para imitar y cuándo usarla. Después cualquier Claude puede imitarla (referencias). $0.',
  schema: z.object({
    id: z.string().max(20),
    nombre: z.string().max(80).optional(),
    estilo: z.string().trim().min(20).max(1200),
    ideas: z.array(z.string().max(200)).min(1).max(10),
    cuandoUsar: z.string().max(300).optional(),
  }),
  run: async (_editId, input) => {
    try {
      return { ok: true, ...(await saveReference(input.id, input)) };
    } catch (err) {
      throw new AgentToolError(errorMessage(err, 'No se pudo guardar.'), 400);
    }
  },
});

const referenciasTool = tool({
  name: 'referencias',
  description: 'Fichas de videos de referencia que el equipo analizó (ritmo medido + estilo e ideas): para imitar una en un video concreto cuando la persona lo pida o encaje. $0.',
  schema: z.object({}),
  run: async () => {
    const { data, compartido, aviso } = await referencesDoc.load();
    return { compartido, ...(aviso ? { aviso } : {}), fichas: data.fichas };
  },
});

export const LEARNING_AND_FEEDBACK_TOOLS: AgentTool[] = [
  verManual,
  aprenderDelFeedback,
  skillsAprendidas,
  guardarSkill,
  verEstilosEdicion,
  mejorarEstiloEdicion,
  verFeedback,
  tomarFeedback,
  responderFeedback,
  registrarMetricas,
  mejorHora,
  analizarReferencia,
  guardarReferencia,
  referenciasTool,
];
