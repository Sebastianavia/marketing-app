import fs from 'fs/promises';
import path from 'path';
import { z } from 'zod';
import { avatarPhotoPath, getAvatar } from '@/lib/avatars/avatar-store';
import { cloudinaryStorageService } from '@/services/storage/cloudinary.service';
import { generateStoryboard, reviseScene } from '@/services/ugc-studio/orchestrator.service';
import { dispatchSceneRender, getSceneRenderStatus, planSceneRender } from '@/services/ugc-studio/scene-render.service';
import { assembleStoryboard } from '@/services/ugc-studio/assemble.service';
import { sanitizeSettings, type ReferenceRole, type Storyboard, type UgcReference } from '@/types/ugc-studio.types';
import { getEdit, logActivity, updateEdit } from '../edit-store';
import type { EditProject } from '../types';
import {
  BridgeToolError,
  bridgeTool,
  chargeApproval,
  copyIntoClaude,
  photoForUpload,
  resolveEditFile,
  sleep,
  verifyBeforeSpend,
  type EditorBridgeTool,
} from './shared';

interface EditUgcState {
  storyboard: Storyboard;
  references: UgcReference[];
  settings: ReturnType<typeof sanitizeSettings>;
  finalRel?: string;
}

const ugcStateFile = (p: EditProject) => path.join(/*turbopackIgnore: true*/ p.carpeta, 'claude', 'ugc-state.json');

async function loadUgcState(p: EditProject): Promise<EditUgcState | null> {
  try {
    return JSON.parse(await fs.readFile(ugcStateFile(p), 'utf8')) as EditUgcState;
  } catch {
    return null;
  }
}

async function saveUgcState(p: EditProject, state: EditUgcState) {
  const file = ugcStateFile(p);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(state, null, 2), 'utf8');
}

function ugcSummary(sb: Storyboard) {
  return {
    titulo: sb.title,
    gancho: sb.hook,
    cta: sb.cta,
    revisionClaude: sb.claudeReview?.resumen,
    escenas: sb.scenes.map((s) => ({
      escena: s.index,
      segundos: s.durationSeconds,
      dialogo: s.dialogue.map((d) => `${d.speaker}: ${d.line}`).join(' / '),
      transicion: s.transition.type,
      renderizada: Boolean(s.render?.videoUrl),
    })),
  };
}

async function estimateUgc(ugc: EditUgcState) {
  const escenas = [];
  for (const s of ugc.storyboard.scenes) {
    if (s.render?.videoUrl) continue;
    const plan = await planSceneRender(ugc.storyboard, s, ugc.references, ugc.settings, { estimateOnly: true });
    escenas.push({ escena: s.index, segundos: s.durationSeconds, costoUSD: plan.estimatedCostUSD });
  }
  return { escenas, totalUSD: Number(escenas.reduce((t, e) => t + e.costoUSD, 0).toFixed(4)), resolucion: ugc.settings.resolution };
}

const ugcStoryboard = bridgeTool({
  name: 'ugc_storyboard',
  description:
    'UGC Studio: arma un storyboard de varias escenas con el equipo de agentes (Gemini + revisión Claude). $0. Tarda 2–4 min.',
  schema: z.object({
    brief: z.string().min(10).max(4000),
    avatarId: z.string().optional().describe('Avatar guardado: su portada se añade automáticamente como referencia de personaje.'),
    referencias: z
      .array(z.object({ archivo: z.string(), rol: z.enum(['personaje', 'producto', 'locacion', 'estilo', 'otro']), etiqueta: z.string().max(120) }))
      .max(6)
      .default([]),
    ajustes: z
      .object({
        segundosTotales: z.number().int().min(5).max(60).optional(),
        escenasMax: z.number().int().min(1).max(6).optional(),
        resolucion: z.enum(['480p', '768p']).optional(),
        formato: z.enum(['9:16', '16:9', '1:1']).optional(),
        idioma: z.enum(['es', 'en', 'pt']).optional(),
      })
      .default({}),
  }),
  run: async (editId, { brief, avatarId, referencias, ajustes }) => {
    const p = await getEdit(editId);
    const references: UgcReference[] = [];
    if (avatarId) {
      const a = await getAvatar(avatarId).catch(() => null);
      const file = a?.cover ?? a?.photos[0]?.file;
      if (!a || !file) throw new BridgeToolError('Ese avatar no existe o no tiene fotos (mira avatares_y_voces).', 404);
      const pic = await photoForUpload(await avatarPhotoPath(a.id, file));
      const up = await cloudinaryStorageService.uploadImage(pic.buffer, pic.name, 'lulo-studio/ugc-studio/references');
      references.push({ id: `ref${references.length + 1}`, url: up.publicUrl, role: 'personaje', label: a.name });
    }
    for (const r of referencias) {
      const pic = await photoForUpload(await resolveEditFile(p, r.archivo));
      const up = await cloudinaryStorageService.uploadImage(pic.buffer, pic.name, 'lulo-studio/ugc-studio/references');
      references.push({ id: `ref${references.length + 1}`, url: up.publicUrl, role: r.rol as ReferenceRole, label: r.etiqueta });
    }
    const settings = sanitizeSettings({
      ...(ajustes.segundosTotales ? { maxTotalSeconds: ajustes.segundosTotales } : {}),
      ...(ajustes.escenasMax ? { maxScenes: ajustes.escenasMax } : {}),
      ...(ajustes.resolucion ? { resolution: ajustes.resolucion } : {}),
      ...(ajustes.formato ? { aspectRatio: ajustes.formato } : {}),
      ...(ajustes.idioma ? { language: ajustes.idioma } : {}),
    });
    const storyboard = await generateStoryboard({ brief, references, settings }, () => {});
    storyboard.scenes = storyboard.scenes.map((s) => ({ ...s, status: 'approved' }));
    await saveUgcState(p, { storyboard, references, settings });
    return ugcSummary(storyboard);
  },
});

const ugcCambiarEscena = bridgeTool({
  name: 'ugc_cambiar_escena',
  description: 'UGC Studio: rehace una escena del storyboard con tus instrucciones. $0.',
  schema: z.object({ escena: z.number().int().min(1), instrucciones: z.string().min(5).max(1500) }),
  run: async (editId, { escena, instrucciones }) => {
    const p = await getEdit(editId);
    const ugc = await loadUgcState(p);
    if (!ugc) throw new BridgeToolError('Primero crea el storyboard con ugc_storyboard.', 409);
    const scene = ugc.storyboard.scenes.find((s) => s.index === escena);
    if (!scene) throw new BridgeToolError(`No existe la escena ${escena}.`, 404);
    const sb = await reviseScene({ storyboard: ugc.storyboard, references: ugc.references, settings: ugc.settings, sceneId: scene.id, feedback: instrucciones }, () => {});
    const stale = new Set<number>([escena]);
    for (const s of [...sb.scenes].sort((a, b) => a.index - b.index)) {
      if (s.index > escena && s.transition.type === 'continua' && stale.has(s.index - 1)) stale.add(s.index);
    }
    sb.scenes = sb.scenes.map((s) => (stale.has(s.index) ? { ...s, status: 'approved', render: undefined } : s));
    await saveUgcState(p, { ...ugc, storyboard: sb, finalRel: undefined });
    return { ...ugcSummary(sb), aRenderizarDeNuevo: [...stale].sort((x, y) => x - y) };
  },
});

const ugcCosto = bridgeTool({
  name: 'ugc_costo',
  description: 'UGC Studio: costo de renderizar las escenas pendientes del storyboard. No gasta. $0.',
  schema: z.object({}),
  run: async (editId) => {
    const p = await getEdit(editId);
    const ugc = await loadUgcState(p);
    if (!ugc) throw new BridgeToolError('Primero crea el storyboard con ugc_storyboard.', 409);
    return estimateUgc(ugc);
  },
});

const ugcRenderizar = bridgeTool({
  name: 'ugc_renderizar',
  description: 'UGC Studio: renderiza las escenas pendientes del storyboard. DE PAGO: necesita aprobacionId aprobado (ugc_costo → pedir_aprobacion).',
  schema: z.object({ aprobacionId: z.string().min(3) }),
  run: async (editId, { aprobacionId }) => {
    const p = await getEdit(editId);
    const ugc = await loadUgcState(p);
    if (!ugc) throw new BridgeToolError('Primero crea el storyboard con ugc_storyboard.', 409);
    const est = await estimateUgc(ugc);
    await verifyBeforeSpend(editId, aprobacionId, est.totalUSD);

    const hechas: Array<{ escena: number; costoUSD: number }> = [];
    for (const s0 of [...ugc.storyboard.scenes].sort((a, b) => a.index - b.index)) {
      const s = ugc.storyboard.scenes.find((x) => x.id === s0.id)!;
      if (s.render?.videoUrl) continue;
      const plan = await planSceneRender(ugc.storyboard, s, ugc.references, ugc.settings);
      await verifyBeforeSpend(editId, aprobacionId, plan.estimatedCostUSD);
      const taskId = await dispatchSceneRender(ugc.storyboard, s, plan, ugc.settings);
      let done: Awaited<ReturnType<typeof getSceneRenderStatus>> | null = null;
      for (let i = 0; i < 150 && !done; i++) {
        await sleep(6000);
        const st = await getSceneRenderStatus(taskId).catch(() => null);
        if (st?.status === 'completed') done = st;
        else if (st?.status === 'failed') throw new BridgeToolError(`La escena ${s.index} falló: ${st.error ?? 'sin detalle'}`, 502);
      }
      if (!done) throw new BridgeToolError(`La escena ${s.index} tardó demasiado (taskId ${taskId}).`, 504);
      const cost = Number((done.costUSD ?? plan.estimatedCostUSD).toFixed(4));
      s.status = 'rendered';
      s.render = { taskId, videoUrl: done.videoUrl, lastFrameUrl: done.lastFrameUrl, costUSD: cost, resolution: ugc.settings.resolution, aspectRatio: ugc.settings.aspectRatio };
      ugc.finalRel = undefined;
      await saveUgcState(p, ugc);
      await chargeApproval(editId, aprobacionId, cost);
      hechas.push({ escena: s.index, costoUSD: cost });
    }
    const totalUSD = Number(hechas.reduce((t, h) => t + h.costoUSD, 0).toFixed(4));
    await updateEdit(editId, (q) => {
      logActivity(q, `Claude renderizó ${hechas.length} escena(s) UGC (~$${totalUSD.toFixed(3)}).`);
    });
    return { renderizadas: hechas, totalUSD };
  },
});

const ugcMontar = bridgeTool({
  name: 'ugc_montar',
  description: 'UGC Studio: une las escenas renderizadas en un MP4 ($0) y guarda copia en `claude/`.',
  schema: z.object({ nombre: z.string().max(80).optional() }),
  run: async (editId, { nombre }) => {
    const p = await getEdit(editId);
    const ugc = await loadUgcState(p);
    if (!ugc) throw new BridgeToolError('Primero crea el storyboard con ugc_storyboard.', 409);
    const r = await assembleStoryboard({ storyboard: ugc.storyboard, references: ugc.references, settings: ugc.settings, projectName: nombre || p.titulo });
    const rel = await copyIntoClaude(p, r.videoPath, `ugc-${Date.now()}.mp4`);
    ugc.finalRel = rel;
    await saveUgcState(p, ugc);
    return { video: rel, guardadoEnProyectos: r.videoPath };
  },
});

export const BRIDGE_UGC_TOOLS: EditorBridgeTool[] = [
  ugcStoryboard,
  ugcCambiarEscena,
  ugcCosto,
  ugcRenderizar,
  ugcMontar,
];
