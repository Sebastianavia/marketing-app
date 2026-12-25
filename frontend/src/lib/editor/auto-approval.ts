import path from 'path';
import { ensureDataDir, readJson, writeJsonAtomic } from '@/lib/data/data-dir';
import { getSettings, type AppSettings } from '@/lib/data/settings';
import { spentToday } from '@/lib/usage/usage-store';

/**
 * Aprobación automática de gastos del editor (Edición de video y Lotes) según un presupuesto diario.
 *
 * La persona lo configura SOLO desde Costos (ruta protegida con `assertAppUiRequest`); Claude no puede
 * cambiarlo. Cuando Claude llama a `pedir_aprobacion`, el pedido se aprueba solo si:
 *  - el presupuesto diario de aprobación automática es > 0 (0 = apagado, el valor por defecto),
 *  - el monto no pasa el tope por pedido (si hay tope),
 *  - lo ya aprobado automáticamente hoy + el máximo gastable de este pedido (monto + 10 % de margen)
 *    cabe en el presupuesto diario,
 *  - y cabe en el límite diario de la app (si hay límite).
 * Si no, queda pendiente como siempre y la persona decide. Cada aprobación automática queda anotada en
 * `<dataDir>/aprobaciones-automaticas.json` (se ve en Costos y en la edición como «aprobada automáticamente»).
 */

/** Margen que permite gastar cada aprobación por encima de su monto (igual que `checkApprovalBalance`). */
export const APPROVAL_MARGIN = 1.1;

export interface AutoApprovalEntry {
  fecha: string;
  editId: string;
  aprobacionId: string;
  concepto: string;
  montoUSD: number;
  /** Máximo que puede gastar (monto + margen): es lo que se descuenta del presupuesto. */
  reservadoUSD: number;
}

interface Ledger {
  entries: AutoApprovalEntry[];
}

export interface AutoApprovalConfig {
  /** Presupuesto diario de aprobación automática en USD (0 = apagado). */
  presupuestoDiarioUSD: number;
  /** Tope por pedido en USD (0 = sin tope por pedido). */
  maxPorPedidoUSD: number;
}

export type AutoApprovalDecision = { aprobada: true; reservadoUSD: number } | { aprobada: false; motivo: string };

const KEEP_DAYS = 60;

export function autoApprovalConfig(s: AppSettings): AutoApprovalConfig {
  return {
    presupuestoDiarioUSD: Math.max(0, s.autoApproveDailyUSD ?? 0),
    maxPorPedidoUSD: Math.max(0, s.autoApproveMaxUSD ?? 0),
  };
}

async function ledgerPath() {
  return path.join(/*turbopackIgnore: true*/ await ensureDataDir(), 'aprobaciones-automaticas.json');
}

async function readLedger(): Promise<Ledger> {
  const l = await readJson<Ledger>(await ledgerPath(), { entries: [] });
  return { entries: Array.isArray(l.entries) ? l.entries : [] };
}

const isToday = (iso: string, now = new Date()) => new Date(iso).toDateString() === now.toDateString();
const round4 = (n: number) => Number(n.toFixed(4));

/** Lo reservado hoy (hora local) por aprobaciones automáticas. */
export async function autoApprovedToday(): Promise<{ reservadoUSD: number; pedidos: number }> {
  const today = (await readLedger()).entries.filter((e) => isToday(e.fecha));
  return { reservadoUSD: round4(today.reduce((s, e) => s + e.reservadoUSD, 0)), pedidos: today.length };
}

/** Regla pura (sin disco) para poder probarla: ¿se aprueba solo este pedido? */
export function decideAutoApproval(
  cfg: AutoApprovalConfig,
  montoUSD: number,
  reservadoHoyUSD: number,
  limite: { diarioUSD: number; gastadoHoyUSD: number }
): AutoApprovalDecision {
  if (cfg.presupuestoDiarioUSD <= 0) return { aprobada: false, motivo: 'La aprobación automática está apagada.' };
  if (!(montoUSD > 0)) return { aprobada: false, motivo: 'Monto no válido.' };
  if (cfg.maxPorPedidoUSD > 0 && montoUSD > cfg.maxPorPedidoUSD + 1e-9) {
    return { aprobada: false, motivo: `Pasa el tope automático por pedido ($${cfg.maxPorPedidoUSD.toFixed(2)}).` };
  }
  const reservado = round4(montoUSD * APPROVAL_MARGIN);
  if (reservadoHoyUSD + reservado > cfg.presupuestoDiarioUSD + 1e-9) {
    const queda = Math.max(0, cfg.presupuestoDiarioUSD - reservadoHoyUSD);
    return { aprobada: false, motivo: `No cabe en el presupuesto automático de hoy (quedan $${queda.toFixed(2)} de $${cfg.presupuestoDiarioUSD.toFixed(2)}).` };
  }
  if (limite.diarioUSD > 0 && limite.gastadoHoyUSD + reservado > limite.diarioUSD + 1e-9) {
    return { aprobada: false, motivo: `Superaría el límite diario de $${limite.diarioUSD.toFixed(2)}.` };
  }
  return { aprobada: true, reservadoUSD: reservado };
}

// Lotes lanzan varios turnos a la vez: las decisiones se hacen en fila para no pasarse del presupuesto.
// En globalThis: en desarrollo las rutas y el runner pueden cargar copias distintas de este módulo.
const g = globalThis as unknown as { __luloAutoApproval?: { queue: Promise<unknown> } };
const state = (g.__luloAutoApproval ??= { queue: Promise.resolve() });
function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const run = state.queue.then(fn, fn);
  state.queue = run.catch(() => undefined);
  return run;
}

/**
 * Un lote creado SIN «gastos de IA» nunca aprueba solo (antes eso solo lo impedía el prompt).
 * Lee el archivo del lote directamente para no importar `batch.ts` (que ya importa `paid.ts`).
 * Ante cualquier duda (no existe, no se puede leer) → no.
 */
export async function batchAllowsSpending(loteId: string): Promise<boolean> {
  if (!/^[\w-]{1,80}$/.test(loteId)) return false;
  const b = await readJson<{ gastosIA?: boolean } | null>(path.join(/*turbopackIgnore: true*/ await ensureDataDir(), 'lotes', `${loteId}.json`), null);
  return b?.gastosIA === true;
}

/**
 * Decide y, si se aprueba, anota la reserva en el registro. `aprobacionId` es el id que tendrá la aprobación.
 * Nunca lanza: ante cualquier error, el pedido queda pendiente (lo seguro).
 */
export function tryAutoApprove(editId: string, aprobacionId: string, concepto: string, montoUSD: number): Promise<AutoApprovalDecision> {
  return serialized(async () => {
    try {
      const s = await getSettings();
      const cfg = autoApprovalConfig(s);
      if (cfg.presupuestoDiarioUSD <= 0) return { aprobada: false, motivo: 'La aprobación automática está apagada.' } as const;
      const file = await ledgerPath();
      const ledger = await readLedger();
      const reservadoHoy = ledger.entries.filter((e) => isToday(e.fecha)).reduce((sum, e) => sum + e.reservadoUSD, 0);
      const limiteDiario = s.dailyLimitUSD ?? 0;
      const decision = decideAutoApproval(cfg, montoUSD, reservadoHoy, {
        diarioUSD: limiteDiario,
        gastadoHoyUSD: limiteDiario > 0 ? await spentToday() : 0,
      });
      if (!decision.aprobada) return decision;
      const cutoff = Date.now() - KEEP_DAYS * 86_400_000;
      ledger.entries = [
        ...ledger.entries.filter((e) => new Date(e.fecha).getTime() >= cutoff),
        { fecha: new Date().toISOString(), editId, aprobacionId, concepto, montoUSD: round4(montoUSD), reservadoUSD: decision.reservadoUSD },
      ];
      await writeJsonAtomic(file, ledger);
      return decision;
    } catch {
      return { aprobada: false, motivo: 'No se pudo comprobar el presupuesto automático.' } as const;
    }
  });
}

/** Devuelve al presupuesto una reserva que al final no se usó (p. ej. la persona decidió justo antes). */
export function releaseAutoApproval(aprobacionId: string): Promise<void> {
  return serialized(async () => {
    try {
      const ledger = await readLedger();
      const entries = ledger.entries.filter((e) => e.aprobacionId !== aprobacionId);
      if (entries.length !== ledger.entries.length) await writeJsonAtomic(await ledgerPath(), { entries });
    } catch {
      // Si no se puede escribir, la reserva queda contada: lo seguro es gastar de menos.
    }
  });
}
