import { errorMessage } from '@/lib/errors';
import {
  cancelResume,
  getResume,
  loadResumes,
  MAX_AUTO_RESUMES,
  RESUME_MESSAGE,
  resumeLabel,
  resumeTime,
  scheduleResume,
  type PendingResume,
} from './quota-store';

export {
  cancelResume,
  getResume,
  MAX_AUTO_RESUMES,
  RESUME_MESSAGE,
  resumeLabel,
  resumeTime,
  scheduleResume,
  type PendingResume,
};

/**
 * Vigilante que reanuda automáticamente los turnos de Claude cuando vuelve el cupo.
 * La persistencia vive en `quota-store.ts` para evitar dependencias circulares con `agent-runner.ts`.
 */

const CHECK_MS = 30_000;

const g = globalThis as unknown as {
  __luloResumeWatcher?: { timer?: ReturnType<typeof setInterval>; busy?: boolean };
};
const watcher = (g.__luloResumeWatcher ??= {});

/** Envía el mensaje de reanudar a la herramienta dueña de la clave. */
async function dispatch(item: PendingResume): Promise<void> {
  const sep = item.clave.indexOf(':');
  const kind = item.clave.slice(0, sep);
  const id = item.clave.slice(sep + 1);
  const { defaultAppUrl } = await import('@/lib/ai/claude-code/agent-runner');
  const opts = { mostrar: '↻ Reanudación automática: volvió el cupo de Claude.', reintento: item.intentos };
  if (kind === 'edit') {
    const { sendToClaude } = await import('@/lib/editor/claude-agent');
    await sendToClaude(id, RESUME_MESSAGE, defaultAppUrl(), opts);
  } else if (kind === 'director') {
    const { sendToDirector } = await import('@/lib/director-mode/claude-director');
    await sendToDirector(id, RESUME_MESSAGE, defaultAppUrl(), opts);
  } else if (kind === 'studio') {
    const { sendToStudio } = await import('@/lib/studio/claude-studio');
    await sendToStudio(id, RESUME_MESSAGE, defaultAppUrl(), opts);
  } else {
    throw new Error(`clave desconocida: ${item.clave}`);
  }
}

async function tick() {
  if (watcher.busy) return;
  watcher.busy = true;
  try {
    const { isAgentTurnActive } = await import('@/lib/ai/claude-code/agent-runner');
    const now = Date.now();
    for (const item of [...(await loadResumes())]) {
      if (Date.parse(item.en) > now) continue;
      // Ya hay un turno (la persona se adelantó): ese turno decide
      if (isAgentTurnActive(item.clave)) {
        await cancelResume(item.clave);
        continue;
      }
      try {
        // startAgentTurn la quita de la lista; si vuelve a cortarse por cupo, se apunta otra vez
        await dispatch(item);
        console.log(`[claude-reanudar] ${item.clave}: reanudado (intento ${item.intentos})`);
      } catch (err) {
        // El proyecto ya no existe u otro error permanente: se olvida
        console.error(`[claude-reanudar] ${item.clave}: ${errorMessage(err)}`);
        await cancelResume(item.clave);
      }
    }
  } finally {
    watcher.busy = false;
  }
}

/** Arranca el vigilante (una vez por proceso). */
export function startResumeWatcher() {
  if (watcher.timer) return;
  watcher.timer = setInterval(() => void tick().catch(() => undefined), CHECK_MS);
  void tick().catch(() => undefined);
}
