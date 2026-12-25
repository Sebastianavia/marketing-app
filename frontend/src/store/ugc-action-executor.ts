import type { AgentAction, Storyboard, StoryboardScene, StudioSettings } from '@/types/ugc-studio.types';

export type UgcSceneTransition = 'continua' | 'corte_con_referencias';

interface ActionStoreView {
  storyboard: Storyboard | null;
  settings: StudioSettings;
  savedProjectPath: string | null;
  error: string | null;
  renameProject: (title: string) => void;
  stopRenderQueue: () => void;
  setSettings: (patch: Partial<StudioSettings>) => void;
  reviseScene: (sceneId: string, feedback: string) => Promise<boolean>;
  relightScene: (sceneId: string, lighting: string) => Promise<boolean>;
  changeAngle: (sceneId: string, angle: string) => Promise<boolean>;
  insertScene: (afterIndex: number, instructions: string) => Promise<void>;
  requestDeleteScenes: (sceneIds: string[]) => void;
  approveScene: (sceneId: string) => void;
  assemble: (projectName?: string) => Promise<void>;
}

export interface UgcActionContext {
  get: () => ActionStoreView;
  isStopped: () => boolean;
  resolveIds: (numbers: number[], fallback: 'all' | 'pending' | 'none') => string[];
  say: (content: string) => string;
  addCard: (card: {
    kind: 'regenerate' | 'open';
    title: string;
    detail: string;
    status: 'pending';
    brief?: string;
    settings?: Partial<StudioSettings>;
    projectName?: string;
  }) => string;
  blockedByRendering: () => boolean;
  moveAndCheck: (sceneId: string, to: number) => Promise<boolean>;
  duplicateAndCheck: (sceneId: string) => Promise<boolean>;
  applyTransition: (sceneId: string, type: UgcSceneTransition) => Promise<boolean>;
  openProjectByName: (name: string) => Promise<boolean>;
  describeSettings: (st: Partial<StudioSettings>) => string;
  runStoryboard: (brief: string) => Promise<void>;
  patchScene: (sceneId: string, patch: Partial<StoryboardScene>) => void;
  proposeRender: (sceneIds: string[], reason?: string) => Promise<void>;
  byIndex: (scenes: StoryboardScene[]) => StoryboardScene[];
}

interface PlannedStep {
  action: AgentAction;
  ids: string[] | null;
  afterId?: string;
  fromId?: string;
}

interface StepPayload {
  action: AgentAction;
  step: PlannedStep;
  ids: string[];
  deferredSettings: Partial<StudioSettings>;
}

/** Devuelve `'stop'` para abortar los pasos restantes del plan (p. ej. al pedir confirmación). */
type ActionHandler = (payload: StepPayload, ctx: UgcActionContext) => Promise<'continue' | 'stop'>;

const TARGETED_ACTIONS = new Set<AgentAction['type']>([
  'revise_scene',
  'relight_scene',
  'change_angle',
  'delete_scene',
  'retake_scene',
  'move_scene',
  'duplicate_scene',
  'set_transition',
]);

const STRUCTURAL_ACTIONS = new Set<AgentAction['type']>(['move_scene', 'duplicate_scene', 'set_transition']);

const fallbackFor = (a: AgentAction): 'all' | 'pending' | 'none' =>
  a.type === 'render_scenes' ? 'pending' : a.type === 'approve_scenes' ? 'all' : 'none';

function splitDeferredSettings(actions: AgentAction[], hasStoryboard: boolean) {
  const regenerateAt = hasStoryboard ? actions.findIndex((a) => a.type === 'generate_storyboard') : -1;
  const deferredSettings: Partial<StudioSettings> = {};
  if (regenerateAt < 0) return { actions, deferredSettings };
  for (const a of actions.slice(0, regenerateAt)) {
    if (a.type === 'update_settings') Object.assign(deferredSettings, a.settings);
  }
  const filtered = actions.filter((a, i) => !(i < regenerateAt && a.type === 'update_settings'));
  return { actions: filtered, deferredSettings };
}

function buildPlan(actions: AgentAction[], ctx: UgcActionContext): PlannedStep[] {
  const hadStoryboard = Boolean(ctx.get().storyboard);
  return actions.map((action) => ({
    action,
    ids: hadStoryboard ? ctx.resolveIds(action.scenes, fallbackFor(action)) : null,
    afterId: action.type === 'insert_scene' && hadStoryboard ? ctx.resolveIds(action.scenes.filter((n) => n > 0), 'none')[0] : undefined,
    fromId: action.type === 'move_scene' && hadStoryboard ? ctx.resolveIds(action.scenes.slice(0, 1), 'none')[0] : undefined,
  }));
}

async function handleMoveScene({ action, step }: StepPayload, ctx: UgcActionContext): Promise<'continue'> {
  const [from, to] = action.scenes;
  const id = step.fromId ?? ctx.resolveIds([from], 'none')[0];
  if (!id || !to || from === to) {
    ctx.say('Dime qué escena mover y a qué posición, por ejemplo "pasa la 3 antes de la 2".');
    return 'continue';
  }
  ctx.say(`Muevo la escena ${from} a la posición ${to} y reviso cómo quedan los empalmes.`);
  await ctx.moveAndCheck(id, to);
  return 'continue';
}

async function handleSetTransition({ action, ids }: StepPayload, ctx: UgcActionContext): Promise<'continue'> {
  const text = action.instructions.toLowerCase();
  const isCut = /^\s*corte/.test(text) || (!/continu/.test(text) && /corte|nuevo|otro|referencia/.test(text));
  for (const id of ids) await ctx.applyTransition(id, isCut ? 'corte_con_referencias' : 'continua');
  return 'continue';
}

async function handleOpenProject({ action }: StepPayload, ctx: UgcActionContext): Promise<'continue' | 'stop'> {
  const name = action.instructions.trim();
  if (!name) return 'continue';
  const scenes = ctx.get().storyboard?.scenes ?? [];
  const atRisk = scenes.some((s) => s.status === 'rendering') || (!ctx.get().savedProjectPath && scenes.some((s) => s.render?.videoUrl));
  if (atRisk) {
    ctx.addCard({
      kind: 'open',
      title: `Abrir "${name}"`,
      detail: 'El proyecto actual tiene escenas renderizándose o clips sin guardar: se dejarán de seguir o se perderán.',
      status: 'pending',
      projectName: name,
    });
    return 'stop';
  }
  await ctx.openProjectByName(name);
  return 'stop';
}

async function handleUpdateSettings({ action }: StepPayload, ctx: UgcActionContext): Promise<'continue'> {
  const wanted = action.settings ?? {};
  if (Object.keys(wanted).length === 0) return 'continue';
  ctx.get().setSettings(wanted);
  const applied = ctx.get().settings;
  const clamped = (['maxScenes', 'maxTotalSeconds'] as const).filter((k) => wanted[k] !== undefined && wanted[k] !== applied[k]);
  if (clamped.length > 0) {
    ctx.say(`Ajusté al máximo permitido: ${applied.maxScenes} escenas y ${applied.maxTotalSeconds} s.`);
  }
  return 'continue';
}

async function handleGenerateStoryboard({ action, deferredSettings }: StepPayload, ctx: UgcActionContext): Promise<'continue' | 'stop'> {
  const brief = action.instructions;
  if (!brief) return 'continue';
  const current = ctx.get().storyboard;
  if (current) {
    const rendered = current.scenes.filter((s) => s.render?.videoUrl).length;
    ctx.addCard({
      kind: 'regenerate',
      title: 'Crear un storyboard nuevo',
      detail: `Reemplaza el storyboard actual${
        rendered > 0 ? ` y deja fuera ${rendered} clip(s) ya renderizado(s) (siguen en el historial si el proyecto está guardado)` : ''
      }.${ctx.describeSettings(deferredSettings)}`,
      status: 'pending',
      brief,
      settings: Object.keys(deferredSettings).length > 0 ? deferredSettings : undefined,
    });
    return 'stop';
  }
  await ctx.runStoryboard(brief);
  return 'continue';
}

async function handleInsertScene({ action, step }: StepPayload, ctx: UgcActionContext): Promise<'continue'> {
  const scenes = ctx.get().storyboard?.scenes ?? [];
  const count = scenes.length;
  const after = step.afterId
    ? (scenes.find((s) => s.id === step.afterId)?.index ?? count)
    : action.scenes.includes(0)
      ? 0
      : count;
  await ctx.get().insertScene(after, action.instructions);
  return 'continue';
}

async function handleAssembleVideo({ action }: StepPayload, ctx: UgcActionContext): Promise<'continue'> {
  const stale = ctx.byIndex(ctx.get().storyboard?.scenes ?? []).filter((s) => s.render?.stale).map((s) => s.index);
  if (stale.length > 0) {
    ctx.say(`Ojo: la escena ${stale.join(', ')} está desactualizada, así que su empalme puede saltar. La uno igual; si quieres, pídeme renderizar lo pendiente.`);
  }
  await ctx.get().assemble(action.instructions || undefined);
  return 'continue';
}

const ACTION_HANDLERS: Record<AgentAction['type'], ActionHandler> = {
  move_scene: handleMoveScene,
  duplicate_scene: async ({ ids }, ctx) => {
    for (const id of ids) {
      if (!(await ctx.duplicateAndCheck(id))) break;
    }
    return 'continue';
  },
  set_transition: handleSetTransition,
  rename_project: async ({ action }, ctx) => {
    ctx.get().renameProject(action.instructions);
    return 'continue';
  },
  open_project: handleOpenProject,
  stop_render: async (_p, ctx) => {
    ctx.get().stopRenderQueue();
    return 'continue';
  },
  update_settings: handleUpdateSettings,
  generate_storyboard: handleGenerateStoryboard,
  revise_scene: async ({ ids, action }, ctx) => {
    for (const id of ids) await ctx.get().reviseScene(id, action.instructions);
    return 'continue';
  },
  relight_scene: async ({ ids, action }, ctx) => {
    for (const id of ids) await ctx.get().relightScene(id, action.instructions);
    return 'continue';
  },
  change_angle: async ({ ids, action }, ctx) => {
    for (const id of ids) await ctx.get().changeAngle(id, action.instructions);
    return 'continue';
  },
  insert_scene: handleInsertScene,
  delete_scene: async ({ ids }, ctx) => {
    if (ids.length > 0) ctx.get().requestDeleteScenes(ids);
    return 'continue';
  },
  approve_scenes: async ({ ids }, ctx) => {
    ids.forEach((id) => ctx.get().approveScene(id));
    return 'continue';
  },
  retake_scene: async ({ ids }, ctx) => {
    ids.forEach((id) => ctx.patchScene(id, { seed: Math.floor(Math.random() * 2_000_000_000) }));
    await ctx.proposeRender(ids, 'Repetiré la toma con otra variación (mismo guion).');
    return 'continue';
  },
  render_scenes: async ({ ids }, ctx) => {
    if (ids.length === 0) ctx.say('No hay escenas pendientes de renderizar.');
    else await ctx.proposeRender(ids);
    return 'continue';
  },
  assemble_video: handleAssembleVideo,
};

/** Ejecuta en orden las acciones que decidió el agente creativo de UGC Studio. */
export async function executeUgcActions(rawActions: AgentAction[], ctx: UgcActionContext): Promise<void> {
  const { actions, deferredSettings } = splitDeferredSettings(rawActions, Boolean(ctx.get().storyboard));
  const planned = buildPlan(actions, ctx);

  for (const step of planned) {
    if (ctx.get().error) return;
    if (ctx.isStopped()) {
      ctx.say('Detuve los cambios que faltaban.');
      return;
    }
    const ids = step.ids ?? ctx.resolveIds(step.action.scenes, fallbackFor(step.action));
    if (TARGETED_ACTIONS.has(step.action.type) && ids.length === 0) {
      ctx.say('No supe a qué escena te refieres. Dime su número (aparece en la esquina de cada tarjeta).');
      continue;
    }
    if (STRUCTURAL_ACTIONS.has(step.action.type) && ctx.blockedByRendering()) return;

    const handler = ACTION_HANDLERS[step.action.type];
    const outcome = await handler({ action: step.action, step, ids, deferredSettings }, ctx);
    if (outcome === 'stop') return;
  }
}
