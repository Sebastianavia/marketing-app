/**
 * Puente de callbacks entre `actions.ts` y `batch.ts` para evitar ciclo de importación.
 * `batch.ts` registra su manejador de aprobaciones al cargar el módulo.
 */

export interface BatchApprovalHook {
  handlesApproval: (loteId: string) => Promise<boolean>;
  kick: () => void;
}

const g = globalThis as unknown as { __luloBatchApprovalHook?: BatchApprovalHook };

export function registerBatchApprovalHook(hook: BatchApprovalHook): void {
  g.__luloBatchApprovalHook = hook;
}

export async function notifyBatchApproval(loteId: string): Promise<boolean> {
  const hook = g.__luloBatchApprovalHook;
  if (!hook) return false;
  if (await hook.handlesApproval(loteId)) {
    hook.kick();
    return true;
  }
  return false;
}
