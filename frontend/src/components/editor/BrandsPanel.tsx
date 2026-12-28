'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ScopeBadge, ScopePicker, type Ambito } from './ScopePicker';
import { BrandFontPicker } from './BrandFontPicker';
import { AlertCircle, Check, FileText, Loader2, Pencil, Plus, RotateCcw, Stamp, Upload, X } from 'lucide-react';
import { editorApi } from './editor-api';
import { DocumentTemplateModal } from './DocumentTemplateModal';

/** Mismos datos que lib/editor/kit/brands.ts (sin importar el módulo de servidor). */
interface Brand {
  id: string;
  nombre: string;
  colores: { primario: string; acento: string; texto: string };
  fuente: string;
  lema?: string;
  usuario?: string;
  cta?: string;
  nota?: string;
  estandar?: string;
  perfilId?: string;
  logoExt?: string;
  actualizada: string;
  quien: string;
  estado: 'activa' | 'retirada';
  ambito?: Ambito;
}
type Data = { marcas: Brand[]; compartidas: boolean; aviso?: string; nubeDisponible?: boolean };

const API = '/api/editor/brands';

async function readJson(r: Response): Promise<Data> {
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'No se pudieron usar las marcas.');
  return d as Data;
}

interface Draft {
  id?: string;
  nombre: string;
  primario: string;
  acento: string;
  texto: string;
  fuente: string;
  lema: string;
  usuario: string;
  cta: string;
  nota: string;
  estandar: string;
  perfilId: string;
  logo: File | null;
  /** Dónde se guarda: solo este PC o compartida con el equipo. */
  ambito: Ambito;
}
const emptyDraft = (ambito: Ambito): Draft => ({ nombre: '', primario: '#0B0B0B', acento: '#C6FF3D', texto: '#FFFFFF', fuente: 'Archivo Black', lema: '', usuario: '', cta: '', nota: '', estandar: '', perfilId: '', logo: null, ambito });

/**
 * Marcas del equipo: logo, colores, tipografía, lema y CTA. Claude las usa para la intro y el cierre
 * de los videos de cada marca (kit de gráficos). Compartidas por todos en R2.
 */
export function BrandsPanel() {
  const [data, setData] = useState<Data | null>(null);
  const defaultScope: Ambito = data?.nubeDisponible ? 'nube' : 'local';
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [showRetired, setShowRetired] = useState(false);
  const [estilos, setEstilos] = useState<Array<{ id: string; nombre: string }>>([]);
  const [aviso, setAviso] = useState<string | null>(null);

  const [docBusy, setDocBusy] = useState(false);
  const [showTemplate, setShowTemplate] = useState(false);
  const docInputRef = useRef<HTMLInputElement>(null);

  const importFromDocument = async (file: File | null) => {
    if (!file) return;
    setDocBusy(true);
    setError(null);
    setAviso(null);
    try {
      const res = await editorApi.brandFromDocument(file);
      const b = res.marca;
      setDraft({
        nombre: b.nombre || '',
        primario: b.colores.primario || '#0B0B0B',
        acento: b.colores.acento || '#C6FF3D',
        texto: b.colores.texto || '#FFFFFF',
        fuente: b.fuente || 'Archivo Black',
        lema: b.lema || '',
        usuario: b.usuario || '',
        cta: b.cta || '',
        nota: b.nota || '',
        estandar: b.estandar || '',
        perfilId: b.perfilId || '',
        logo: null,
        ambito: defaultScope,
      });
      setAviso(`Datos extraídos del documento: ${res.explicacion}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo leer el documento de la marca.');
    } finally {
      setDocBusy(false);
      if (docInputRef.current) docInputRef.current.value = '';
    }
  };
  const loadStyles = useCallback(async () => {
    const r = await fetch('/api/editor/profiles', { cache: 'no-store' }).catch(() => null);
    const d = r?.ok ? await r.json() : { perfiles: [] };
    setEstilos((d.perfiles ?? []).map((x: { id: string; nombre: string }) => ({ id: x.id, nombre: x.nombre })));
  }, []);
  useEffect(() => {
    const t = setTimeout(() => void loadStyles(), 0);
    return () => clearTimeout(t);
  }, [loadStyles]);

  // La IA convierte el estándar de la marca en un estilo y lo deja como estilo por defecto
  const createStyle = async (id: string) => {
    setBusy(`estilo-${id}`);
    setError(null);
    setAviso(null);
    try {
      const r = await fetch(API, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accion: 'crear_estilo', id }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || 'No se pudo crear el estilo.');
      setData(d);
      await loadStyles();
      setAviso(`Estilo «${d.estilo?.nombre}» creado y asignado a la marca. ${d.explicacion ?? ''}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo crear el estilo.');
    } finally {
      setBusy(null);
    }
  };

  const load = useCallback(async () => {
    try {
      setData(await readJson(await fetch(API, { cache: 'no-store' })));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudieron leer las marcas.');
    }
  }, []);
  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load]);

  const save = async () => {
    if (!draft) return;
    setBusy('guardar');
    setError(null);
    try {
      const fd = new FormData();
      if (draft.id) fd.append('id', draft.id);
      if (draft.logo) fd.append('logo', draft.logo);
      fd.append('ambito', draft.ambito);
      fd.append(
        'datos',
        JSON.stringify({
          nombre: draft.nombre.trim(),
          colores: { primario: draft.primario, acento: draft.acento, texto: draft.texto },
          fuente: draft.fuente,
          lema: draft.lema.trim() || undefined,
          usuario: draft.usuario.trim() || undefined,
          cta: draft.cta.trim() || undefined,
          nota: draft.nota.trim() || undefined,
          estandar: draft.estandar.trim() || undefined,
          perfilId: draft.perfilId || undefined,
        })
      );
      setData(await readJson(await fetch(API, { method: 'POST', body: fd })));
      setDraft(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar.');
    } finally {
      setBusy(null);
    }
  };

  const setState = async (id: string, accion: 'retirar' | 'reactivar') => {
    setBusy(id);
    setError(null);
    try {
      setData(await readJson(await fetch(API, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accion, id }) })));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar.');
    } finally {
      setBusy(null);
    }
  };

  if (!data && !error) {
    return (
      <div className="flex items-center gap-2 text-[13px] text-fg-muted">
        <Loader2 className="h-4 w-4 animate-spin" /> Cargando las marcas…
      </div>
    );
  }
  const marcas = (data?.marcas ?? []).filter((m) => (showRetired ? m.estado === 'retirada' : m.estado === 'activa'));
  const color = (key: 'primario' | 'acento' | 'texto', label: string) =>
    draft && (
      <div className="flex items-center gap-2 text-[12px] text-fg-muted">
        <input
          type="color"
          value={/^#[0-9A-Fa-f]{6}$/.test(draft[key]) ? draft[key] : '#000000'}
          onChange={(e) => setDraft({ ...draft, [key]: e.target.value.toUpperCase() })}
          className="h-8 w-10 cursor-pointer rounded border border-line bg-transparent"
          aria-label={`${label} (selector)`}
        />
        {/* Se puede escribir o pegar el código (#F4581C o F4581C) */}
        <input
          value={draft[key]}
          onChange={(e) => {
            const v = e.target.value.trim().toUpperCase().replace(/[^#0-9A-F]/g, '');
            setDraft({ ...draft, [key]: v && !v.startsWith('#') ? `#${v}` : v });
          }}
          maxLength={7}
          spellCheck={false}
          placeholder="#000000"
          className={`input-clean h-8 w-[88px] px-2 font-mono text-[12px] ${/^#[0-9A-F]{6}$/.test(draft[key]) ? '' : 'border-rose-500/60'}`}
          aria-label={`${label} (código)`}
        />
        {label}
      </div>
    );

  return (
    <section className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-[75ch] space-y-1">
          <h2 className="flex items-center gap-2 text-[15px] font-semibold text-fg">
            <Stamp className="h-4 w-4 text-accent" /> Marcas
          </h2>
          <p className="text-[12px] text-fg-muted">
            Logo, colores, tipografía y llamada a la acción de cada marca o cliente. Cuando un video es de una marca, Claude hace su intro y su cierre con estos datos (kit de gráficos).
            {' '}Cada marca puede quedar solo en este PC (Local) o compartida con el equipo (Nube).
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={docInputRef}
            type="file"
            accept=".pdf,.txt,.md,text/plain,application/pdf"
            className="hidden"
            onChange={(e) => void importFromDocument(e.target.files?.[0] ?? null)}
          />
          <button
            type="button"
            onClick={() => setShowTemplate(true)}
            className="btn-secondary h-9 px-3 text-[12px]"
            title="Ver plantilla para tus manuales de marca o estándar"
          >
            <FileText className="h-3.5 w-3.5" /> Ver plantilla
          </button>
          <button
            type="button"
            disabled={docBusy}
            onClick={() => docInputRef.current?.click()}
            className="btn-secondary h-9 px-3 text-[12px]"
          >
            {docBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
            {docBusy ? 'Analizando documento…' : 'Importar PDF / doc'}
          </button>
          {!draft && (
            <button type="button" onClick={() => setDraft(emptyDraft(defaultScope))} className="btn-primary h-9 px-3 text-[12px]">
              <Plus className="h-3.5 w-3.5" /> Nueva marca
            </button>
          )}
        </div>
      </div>

      {data?.aviso && <p className="rounded-lg border border-line bg-surface px-3 py-2 text-[12px] text-fg-muted">{data.aviso}</p>}
      {aviso && <p className="rounded-lg border border-accent/40 bg-accent/10 px-3 py-2 text-[12px] text-fg">{aviso}</p>}
      {error && (
        <p className="flex items-center gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-[12px] text-red-600 dark:text-red-300">
          <AlertCircle className="h-4 w-4 shrink-0" /> {error}
        </p>
      )}

      {draft && (
        <div className="space-y-3 rounded-xl border border-accent/40 bg-surface p-4">
          <div className="grid gap-2">
            <input value={draft.nombre} onChange={(e) => setDraft({ ...draft, nombre: e.target.value })} maxLength={60} placeholder="Nombre de la marca" className="input-clean h-9 px-3 text-[13px]" />
          </div>
          <ScopePicker value={draft.ambito} onChange={(ambito) => setDraft({ ...draft, ambito })} nubeDisponible={Boolean(data?.nubeDisponible)} que="la marca" />
          <div className="flex flex-wrap gap-4">
            {color('primario', 'Primario')}
            {color('acento', 'Acento')}
            {color('texto', 'Texto')}
          </div>
          <label className="flex flex-wrap items-center gap-2 text-[12px]">
            <span className="font-medium text-fg">Estilo por defecto</span>
            <select value={draft.perfilId} onChange={(e) => setDraft({ ...draft, perfilId: e.target.value })} className="input-clean h-8 px-2 text-[12px]" aria-label="Estilo por defecto de la marca">
              <option value="">Ninguno (se elige en cada edición)</option>
              {estilos.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.nombre}
                </option>
              ))}
            </select>
            <span className="text-[11px] text-fg-subtle">Se elige solo en «Nueva edición» al escoger esta marca.</span>
          </label>
          <BrandFontPicker value={draft.fuente} onChange={(fuente) => setDraft({ ...draft, fuente })} colores={{ primario: /^#[0-9A-F]{6}$/i.test(draft.primario) ? draft.primario : '#000000', acento: /^#[0-9A-F]{6}$/i.test(draft.acento) ? draft.acento : '#FFFFFF', texto: /^#[0-9A-F]{6}$/i.test(draft.texto) ? draft.texto : '#FFFFFF' }} />
          <label className="flex cursor-pointer items-center gap-3 rounded-lg border border-dashed border-line px-3 py-2.5 text-[12px] text-fg-muted hover:border-accent/60">
            <Upload className="h-4 w-4" />
            <span className="min-w-0 flex-1 truncate">{draft.logo ? draft.logo.name : draft.id ? 'Cambiar logo (opcional; mejor PNG o SVG con fondo transparente)' : 'Logo (opcional; mejor PNG o SVG con fondo transparente)'}</span>
            <input type="file" accept=".png,.jpg,.jpeg,.webp,.svg,image/*" className="sr-only" onChange={(e) => setDraft({ ...draft, logo: e.target.files?.[0] ?? null })} />
          </label>
          <div className="grid gap-2 sm:grid-cols-3">
            <input value={draft.lema} onChange={(e) => setDraft({ ...draft, lema: e.target.value })} maxLength={80} placeholder="Lema (opcional)" className="input-clean h-9 px-3 text-[12px]" />
            <input value={draft.usuario} onChange={(e) => setDraft({ ...draft, usuario: e.target.value })} maxLength={40} placeholder="Usuario: @marca" className="input-clean h-9 px-3 text-[12px]" />
            <input value={draft.cta} onChange={(e) => setDraft({ ...draft, cta: e.target.value })} maxLength={60} placeholder="CTA del cierre: Síguenos" className="input-clean h-9 px-3 text-[12px]" />
          </div>
          <input value={draft.nota} onChange={(e) => setDraft({ ...draft, nota: e.target.value })} maxLength={300} placeholder="Nota para Claude (tono, cuándo usar intro o cierre…)" className="input-clean h-9 w-full px-3 text-[12px]" />
          <label className="block space-y-1">
            <span className="text-[12px] font-medium text-fg">Estándar de edición del cliente (opcional)</span>
            <span className="block text-[11px] text-fg-muted">Pega aquí las reglas de edición que entrega el cliente. En los videos de esta marca, Claude las sigue por encima del manual general y avisa de lo que el motor no pueda cumplir.</span>
            <textarea value={draft.estandar} onChange={(e) => setDraft({ ...draft, estandar: e.target.value })} maxLength={40000} rows={8} placeholder="ESTÁNDAR DE EDICIÓN … (formato, corte, subtítulos, colores, efectos, cierre…)" className="input-clean w-full resize-y px-3 py-2 font-mono text-[11px]" />
          </label>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setDraft(null)} className="btn-secondary h-8 px-3 text-[12px]">
              Cancelar
            </button>
            <button type="button" onClick={() => void save()} disabled={draft.nombre.trim().length < 2 || busy === 'guardar' || ![draft.primario, draft.acento, draft.texto].every((c) => /^#[0-9A-F]{6}$/i.test(c))} className="btn-primary h-8 px-3 text-[12px]">
              {busy === 'guardar' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />} Guardar
            </button>
          </div>
        </div>
      )}

      <div className="flex justify-end text-[12px]">
        <button type="button" onClick={() => setShowRetired((v) => !v)} className="text-fg-subtle hover:text-fg-muted">
          {showRetired ? 'Ver activas' : `Ver retiradas (${(data?.marcas ?? []).filter((m) => m.estado === 'retirada').length})`}
        </button>
      </div>

      {marcas.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line px-4 py-8 text-center text-[12px] text-fg-muted">{showRetired ? 'No hay marcas retiradas.' : 'Todavía no hay marcas. Crea la de Lulo o la de un cliente.'}</p>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2">
          {marcas.map((m) => (
            <li key={m.id} className={`flex items-start gap-3 rounded-xl border border-line bg-surface p-3 ${m.estado === 'retirada' ? 'opacity-60' : ''}`}>
              <div className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-lg" style={{ background: m.colores.primario }}>
                {m.logoExt && m.estado === 'activa' ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={`${API}?logo=${encodeURIComponent(m.id)}&v=${encodeURIComponent(m.actualizada)}`} alt={`Logo de ${m.nombre}`} className="h-12 w-12 object-contain" />
                ) : (
                  <span className="text-[18px] font-bold" style={{ color: m.colores.acento }}>
                    {m.nombre.slice(0, 1)}
                  </span>
                )}
              </div>
              <div className="min-w-0 flex-1 space-y-1">
                <p className="flex items-center gap-2 text-[13px] font-medium text-fg">
                  {m.nombre} <ScopeBadge ambito={m.ambito} />
                </p>
                <p className="flex items-center gap-1.5 text-[11px] text-fg-subtle">
                  {[m.colores.primario, m.colores.acento, m.colores.texto].map((c, i) => (
                    <span key={i} className="inline-block h-3 w-3 rounded-full border border-line" style={{ background: c }} title={c} />
                  ))}
                  <span className="ml-1">{m.fuente}</span>
                </p>
                {(m.lema || m.usuario || m.cta) && <p className="truncate text-[11px] text-fg-muted">{[m.lema, m.cta, m.usuario].filter(Boolean).join(' · ')}</p>}
                {m.estandar?.trim() && <p className="text-[11px] font-medium text-accent">Con estándar de edición ({m.estandar.trim().split('\n').length} líneas)</p>}
                <p className="text-[11px] text-fg-muted">Estilo: {estilos.find((x) => x.id === m.perfilId)?.nombre ?? 'ninguno'}</p>
                {m.estandar?.trim() && m.estado === 'activa' && (
                  <button type="button" disabled={!!busy} onClick={() => void createStyle(m.id)} className="btn-secondary mt-1 h-7 px-2.5 text-[11px]" title="La IA lee el estándar y crea un estilo que lo cumple (formato, subtítulos, gancho, ritmo, sonido)">
                    {busy === `estilo-${m.id}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />} {m.perfilId ? 'Rehacer estilo desde el estándar' : 'Crear estilo desde el estándar'}
                  </button>
                )}
              </div>
              {m.estado === 'activa' ? (
                <div className="flex gap-0.5">
                  <button
                    type="button"
                    onClick={() =>
                      setDraft({ id: m.id, nombre: m.nombre, primario: m.colores.primario, acento: m.colores.acento, texto: m.colores.texto, fuente: m.fuente, lema: m.lema ?? '', usuario: m.usuario ?? '', cta: m.cta ?? '', nota: m.nota ?? '', estandar: m.estandar ?? '', perfilId: m.perfilId ?? '', logo: null, ambito: m.ambito ?? defaultScope })
                    }
                    className="rounded p-1 text-fg-subtle hover:bg-surface-2 hover:text-fg"
                    aria-label={`Editar ${m.nombre}`}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                  <button type="button" disabled={busy === m.id} onClick={() => void setState(m.id, 'retirar')} className="rounded p-1 text-fg-subtle hover:bg-surface-2 hover:text-fg" aria-label={`Retirar ${m.nombre}`}>
                    {busy === m.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <X className="h-3.5 w-3.5" />}
                  </button>
                </div>
              ) : (
                <button type="button" disabled={busy === m.id} onClick={() => void setState(m.id, 'reactivar')} className="rounded p-1 text-fg-subtle hover:bg-surface-2 hover:text-fg" aria-label={`Reactivar ${m.nombre}`}>
                  <RotateCcw className="h-3.5 w-3.5" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <DocumentTemplateModal isOpen={showTemplate} onClose={() => setShowTemplate(false)} />
    </section>
  );
}
