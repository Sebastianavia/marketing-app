'use client';

import React, { useState } from 'react';
import { Check, Pencil, ShieldCheck, X } from 'lucide-react';
import { usd } from '@/lib/usage/usage-stats';

/** Presupuesto diario con el que los gastos que pide Claude en el editor (y en Lotes) se aprueban solos. */

export interface AutoApproveInfo {
  presupuestoDiarioUSD: number;
  maxPorPedidoUSD: number;
  reservadoUSD: number;
  pedidos: number;
}

interface Props {
  info: AutoApproveInfo;
  limitUSD: number;
  onSave: (patch: { autoApproveDailyUSD: number; autoApproveMaxUSD: number }) => Promise<boolean>;
}

const toNumber = (v: string) => Number(v.replace(',', '.') || 0);

export function AutoApproveCard({ info, limitUSD, onSave }: Props) {
  const [editing, setEditing] = useState(false);
  const [daily, setDaily] = useState('');
  const [max, setMax] = useState('');
  const on = info.presupuestoDiarioUSD > 0;
  const left = Math.max(0, info.presupuestoDiarioUSD - info.reservadoUSD);
  const ratio = on ? Math.min(1, info.reservadoUSD / info.presupuestoDiarioUSD) : 0;

  const startEdit = () => {
    setDaily(on ? String(info.presupuestoDiarioUSD) : '');
    setMax(info.maxPorPedidoUSD ? String(info.maxPorPedidoUSD) : '');
    setEditing(true);
  };

  return (
    <section className="surface-card p-4" aria-label="Aprobación automática de gastos del editor">
      <div className="flex flex-wrap items-start gap-3">
        <ShieldCheck className={`mt-0.5 h-5 w-5 shrink-0 ${on ? 'text-accent' : 'text-fg-subtle'}`} />
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-medium text-fg">
            Aprobación automática del editor · {on ? 'activa' : 'apagada'}
          </p>
          {on ? (
            <>
              <p className="mt-0.5 text-[12px] tabular-nums text-fg-muted">
                Claude puede aprobar solo hasta {usd(info.presupuestoDiarioUSD)} al día
                {info.maxPorPedidoUSD > 0 ? `, máximo ${usd(info.maxPorPedidoUSD)} por pedido` : ''}. Hoy: {usd(info.reservadoUSD)} en {info.pedidos}{' '}
                {info.pedidos === 1 ? 'pedido' : 'pedidos'} · quedan {usd(left)}.
              </p>
              <div className="mt-2 h-1.5 max-w-md overflow-hidden rounded-full bg-surface-2" role="meter" aria-valuemin={0} aria-valuemax={info.presupuestoDiarioUSD} aria-valuenow={info.reservadoUSD} aria-label="Presupuesto automático usado hoy">
                <div className={`h-full rounded-full ${ratio >= 1 ? 'bg-[var(--chart-alert)]' : ratio >= 0.8 ? 'bg-amber-500' : 'bg-accent'}`} style={{ width: `${ratio * 100}%` }} />
              </div>
            </>
          ) : (
            <p className="mt-0.5 text-[12px] text-fg-muted">Cada gasto que pide Claude en Edición de video y Lotes espera a que lo apruebes.</p>
          )}
          <p className="mt-1 text-[11.5px] text-fg-subtle">
            Cuenta el monto pedido + 10 % de margen. Lo que no cabe (o pasa el tope por pedido) sigue pidiendo tu aprobación.
            {limitUSD > 0 ? ` El límite diario de ${usd(limitUSD)} sigue mandando.` : ''}
          </p>
        </div>
        {!editing && (
          <button type="button" onClick={startEdit} className="inline-flex items-center gap-1 rounded-md px-1 py-0.5 text-[11.5px] text-fg-muted hover:bg-surface-2 hover:text-fg">
            <Pencil className="h-3 w-3" /> {on ? 'Cambiar' : 'Activar'}
          </button>
        )}
      </div>
      {editing && (
        <form
          className="mt-3 flex flex-wrap items-center gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (await onSave({ autoApproveDailyUSD: toNumber(daily), autoApproveMaxUSD: toNumber(max) })) setEditing(false);
          }}
        >
          <label className="flex items-center gap-1 text-[12px] text-fg-muted">
            Presupuesto al día $
            <input autoFocus inputMode="decimal" value={daily} onChange={(e) => setDaily(e.target.value)} className="input-clean h-7 w-20 px-2 text-[12px] tabular-nums" aria-label="Presupuesto diario de aprobación automática en dólares (0 = apagada)" />
          </label>
          <label className="flex items-center gap-1 text-[12px] text-fg-muted">
            Máx. por pedido $
            <input inputMode="decimal" value={max} onChange={(e) => setMax(e.target.value)} placeholder="sin tope" className="input-clean h-7 w-20 px-2 text-[12px] tabular-nums" aria-label="Tope por pedido en dólares (vacío = sin tope)" />
          </label>
          <button type="submit" className="btn-secondary h-7 w-7" aria-label="Guardar">
            <Check className="h-3 w-3" />
          </button>
          <button type="button" onClick={() => setEditing(false)} className="btn-secondary h-7 w-7" aria-label="Cancelar">
            <X className="h-3 w-3" />
          </button>
          <span className="text-[11.5px] text-fg-subtle">0 = apagada</span>
        </form>
      )}
    </section>
  );
}
