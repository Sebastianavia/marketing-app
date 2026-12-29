'use client';

import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, Copy, FileText, FolderOpen, ImagePlus, Loader2, Plus, Save, Sparkles, Trash2, Upload } from 'lucide-react';
import {
  EDIT_FORMATS,
  FONT_SUGGESTIONS,
  GRAPHICS_AMOUNTS,
  MUSIC_CHOICES,
  SOCIAL_NETWORKS,
  SUBTITLE_POSITIONS,
  SUBTITLE_STYLES,
  blankProfileInput,
  type EditProfile,
  type ProfileInput,
} from '@/config/editor-looks';
import { editorApi, toInput } from './editor-api';
import { LookDots, LookPreview } from './LookPreview';
import { DocumentTemplateModal } from './DocumentTemplateModal';
import { ScopeBadge, ScopePicker, type Ambito } from './ScopePicker';

/**
 * Biblioteca de perfiles de edición ("tu marca"): todo lo que se repite en cada video
 * se guarda una vez y se elige con un clic al editar.
 */

interface Props {
  perfiles: EditProfile[];
  onChanged: (perfiles: EditProfile[], selectId?: string) => void;
  initialId?: string;
  /** Archivos de la carpeta de música propia. */
  musica: string[];
  onMusicRefresh: () => void;
}

export function ProfilesPanel({ perfiles, onChanged, initialId, musica, onMusicRefresh }: Props) {
  const [selectedId, setSelectedId] = useState<string | 'new' | null>(initialId ?? perfiles[0]?.id ?? null);
  const selected = selectedId && selectedId !== 'new' ? perfiles.find((p) => p.id === selectedId) : undefined;
  // Marcas que usan cada estilo como estilo por defecto
  const [marcas, setMarcas] = useState<Array<{ nombre: string; perfilId?: string; estado: string }>>([]);
  useEffect(() => {
    let alive = true;
    fetch('/api/editor/brands', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : { marcas: [] }))
      .then((d) => alive && setMarcas(d.marcas ?? []))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  const brandsOf = (id: string) => marcas.filter((m) => m.estado === 'activa' && m.perfilId === id).map((m) => m.nombre);

  // Dónde se guarda cada estilo (solo este PC o compartido); lo elegido para el que se está editando/creando
  const [nubeDisponible, setNubeDisponible] = useState(false);
  const [scopeDraft, setScopeDraft] = useState<Record<string, Ambito>>({});
  useEffect(() => {
    let alive = true;
    editorApi
      .profilesWithScope()
      .then((d) => alive && setNubeDisponible(Boolean(d.nubeDisponible)))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  const scopeKey = selectedId ?? '';
  const scope: Ambito = scopeDraft[scopeKey] ?? (selected?.ambito as Ambito | undefined) ?? 'local';
  const scopeBar = (
    <div className="rounded-xl border border-line bg-surface p-3">
      <p className="mb-1.5 text-[12px] font-medium text-fg">Dónde se guarda este estilo</p>
      <ScopePicker value={scope} onChange={(v) => setScopeDraft((d) => ({ ...d, [scopeKey]: v }))} nubeDisponible={nubeDisponible} que="el estilo" />
    </div>
  );

  const [draftSeed, setDraftSeed] = useState<ProfileInput | null>(null);
  const [refNote, setRefNote] = useState<string | null>(null);
  const [refBusy, setRefBusy] = useState(false);
  const [refError, setRefError] = useState<string | null>(null);
  const refInput = useRef<HTMLInputElement>(null);

  const [docBusy, setDocBusy] = useState(false);
  const [docError, setDocError] = useState<string | null>(null);
  const [showTemplate, setShowTemplate] = useState(false);
  const docInput = useRef<HTMLInputElement>(null);

  const startNew = (from?: EditProfile) => {
    setSelectedId('new');
    setRefNote(null);
    setDraftSeed(from ? { ...toInput(from), nombre: `${from.nombre} (copia)` } : blankProfileInput());
  };

  const fromDocument = async (file: File | null) => {
    if (!file) return;
    setDocBusy(true);
    setDocError(null);
    try {
      const r = await editorApi.profileFromDocument(file);
      setSelectedId('new');
      setDraftSeed(r.perfil);
      setRefNote(r.explicacion);
    } catch (err) {
      setDocError(err instanceof Error ? err.message : 'No se pudo analizar el documento.');
    } finally {
      setDocBusy(false);
      if (docInput.current) docInput.current.value = '';
    }
  };

  const fromReferences = async (list: FileList | null) => {
    const files = Array.from(list ?? []).slice(0, 6);
    if (!files.length) return;
    setRefBusy(true);
    setRefError(null);
    try {
      const r = await editorApi.profileFromReferences(files);
      setSelectedId('new');
      setDraftSeed(r.perfil);
      setRefNote(r.explicacion);
    } catch (err) {
      setRefError(err instanceof Error ? err.message : 'No se pudo analizar las referencias.');
    } finally {
      setRefBusy(false);
      if (refInput.current) refInput.current.value = '';
    }
  };

  return (
    <div className="space-y-4">
    <p className="max-w-[80ch] text-[12px] text-fg-muted">
      <b className="text-fg">El estilo es el punto de partida de cada edición:</b> formato, red, cómo se corta, subtítulos, gancho y sonido. Si la edición es de una marca con estándar de edición, el estándar manda. Cada marca puede tener su estilo por defecto (pestaña Marcas), que se elige solo en «Nueva edición».
    </p>
    <div className="grid gap-6 lg:grid-cols-[260px_minmax(0,1fr)]">
      <aside className="space-y-2">
        <div className="flex items-center justify-between">
          <p className="text-[12px] font-medium text-fg-muted">Tus estilos</p>
          <button type="button" onClick={() => startNew()} className="btn-secondary h-8 px-2.5 text-[12px]">
            <Plus className="h-3.5 w-3.5" /> Nuevo
          </button>
        </div>
        {perfiles.map((p) => (
          <button
            key={p.id}
            type="button"
            onClick={() => setSelectedId(p.id)}
            className={`flex w-full items-start gap-3 rounded-xl border p-3 text-left transition-colors cursor-pointer ${
              selectedId === p.id ? 'border-accent bg-surface' : 'border-line bg-surface hover:border-fg-subtle'
            }`}
          >
            <LookDots look={p} />
            <span className="min-w-0">
              <span className="flex items-center gap-1.5 text-[13px] font-medium text-fg">
                <span className="truncate">{p.nombre}</span> <ScopeBadge ambito={p.ambito} />
              </span>
              <span className="line-clamp-2 text-[11px] text-fg-subtle">{p.descripcion || 'Sin descripción'}</span>
              {brandsOf(p.id).length > 0 && <span className="mt-0.5 block text-[10px] font-medium text-accent">Marca: {brandsOf(p.id).join(', ')}</span>}
            </span>
          </button>
        ))}
        {perfiles.length === 0 && <p className="text-[12px] text-fg-subtle">Todavía no hay estilos. Crea el primero.</p>}

        <div className="space-y-2 rounded-xl border border-dashed border-accent/40 bg-accent/5 p-3">
          <p className="flex items-center gap-1.5 text-[12px] font-medium text-fg">
            <FileText className="h-3.5 w-3.5 text-accent" /> Importar documento o PDF
          </p>
          <p className="text-[11px] text-fg-subtle">Sube un PDF, manual o estándar (o .txt / .md): la IA extrae tipografía, tamaños, colores y reglas para crear el estilo.</p>
          <input ref={docInput} type="file" accept=".pdf,.txt,.md,text/plain,application/pdf" className="hidden" onChange={(e) => void fromDocument(e.target.files?.[0] ?? null)} />
          <div className="flex gap-1.5">
            <button type="button" disabled={docBusy} onClick={() => docInput.current?.click()} className="btn-primary h-8 flex-1 px-2.5 text-[12px]">
              {docBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />} {docBusy ? 'Analizando…' : 'Subir documento'}
            </button>
            <button type="button" onClick={() => setShowTemplate(true)} title="Ver plantilla recomendada" className="btn-secondary h-8 px-2 text-[12px]">
              <FileText className="h-3.5 w-3.5" />
            </button>
          </div>
          {docError && <p className="text-[11px] text-rose-600 dark:text-rose-400">{docError}</p>}
        </div>

        <div className="space-y-2 rounded-xl border border-dashed border-line p-3">
          <p className="flex items-center gap-1.5 text-[12px] font-medium text-fg">
            <Sparkles className="h-3.5 w-3.5 text-accent" /> Crear desde referencias
          </p>
          <p className="text-[11px] text-fg-subtle">Sube 1 a 6 capturas de reels que te gusten: la IA propone colores, fuente y estilo de subtítulos.</p>
          <input ref={refInput} type="file" accept="image/png,image/jpeg,image/webp" multiple className="hidden" onChange={(e) => void fromReferences(e.target.files)} />
          <button type="button" disabled={refBusy} onClick={() => refInput.current?.click()} className="btn-secondary h-8 w-full px-3 text-[12px]">
            {refBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ImagePlus className="h-3.5 w-3.5" />} {refBusy ? 'Analizando…' : 'Elegir capturas'}
          </button>
          {refError && <p className="text-[11px] text-rose-600 dark:text-rose-400">{refError}</p>}
        </div>
      </aside>

      {selectedId === 'new' && draftSeed ? (
        <div className="min-w-0 space-y-3">
          {scopeBar}
          <ProfileForm
          key={`new-${draftSeed.nombre}-${refNote ?? ''}`}
          initial={draftSeed}
          note={refNote}
          musica={musica}
          onMusicRefresh={onMusicRefresh}
          onSave={async (input) => {
            const created = await editorApi.createProfile(input, scope);
            const list = await editorApi.profiles();
            onChanged(list, created.id);
            setSelectedId(created.id);
          }}
          onCancel={() => setSelectedId(perfiles[0]?.id ?? null)}
        />
        </div>
      ) : selected ? (
        <div className="min-w-0 space-y-3">
          {scopeBar}
          <ProfileForm
          key={selected.id + selected.actualizado}
          initial={toInput(selected)}
          musica={musica}
          onMusicRefresh={onMusicRefresh}
          onSave={async (input) => {
            await editorApi.updateProfile(selected.id, input, scope);
            onChanged(await editorApi.profiles(), selected.id);
          }}
          onDuplicate={() => startNew(selected)}
          onDelete={async () => {
            await editorApi.deleteProfile(selected.id);
            const list = await editorApi.profiles();
            onChanged(list);
            setSelectedId(list[0]?.id ?? null);
          }}
        />
        </div>
      ) : (
        <div className="flex items-center justify-center rounded-xl border border-dashed border-line p-12 text-[13px] text-fg-subtle">
          Elige un estilo o crea uno nuevo.
        </div>
      )}
    </div>
    <DocumentTemplateModal isOpen={showTemplate} onClose={() => setShowTemplate(false)} />
    </div>
  );
}

// ── Formulario ────────────────────────────────────────────────────────────────

interface FormProps {
  initial: ProfileInput;
  note?: string | null;
  musica: string[];
  onMusicRefresh: () => void;
  onSave: (p: ProfileInput) => Promise<void>;
  onCancel?: () => void;
  onDuplicate?: () => void;
  onDelete?: () => Promise<void>;
}

function ProfileForm({ initial, note, musica, onMusicRefresh, onSave, onCancel, onDuplicate, onDelete }: FormProps) {
  const [p, setP] = useState<ProfileInput>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const set = <K extends keyof ProfileInput>(k: K, v: ProfileInput[K]) => {
    setSaved(false);
    setP((x) => ({ ...x, [k]: v }));
  };
  const sub = <K extends keyof ProfileInput['subtitulos']>(k: K, v: ProfileInput['subtitulos'][K]) =>
    set('subtitulos', { ...p.subtitulos, [k]: v });
  const hook = <K extends keyof ProfileInput['gancho']>(k: K, v: ProfileInput['gancho'][K]) => set('gancho', { ...p.gancho, [k]: v });
  const rit = <K extends keyof ProfileInput['ritmo']>(k: K, v: ProfileInput['ritmo'][K]) => set('ritmo', { ...p.ritmo, [k]: v });
  const gra = <K extends keyof ProfileInput['graficos']>(k: K, v: ProfileInput['graficos'][K]) => set('graficos', { ...p.graficos, [k]: v });
  const son = <K extends keyof ProfileInput['sonido']>(k: K, v: ProfileInput['sonido'][K]) => set('sonido', { ...p.sonido, [k]: v });
  const fir = <K extends keyof ProfileInput['firma']>(k: K, v: ProfileInput['firma'][K]) => set('firma', { ...p.firma, [k]: v });

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await onSave(p);
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar.');
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!onDelete || !window.confirm(`¿Borrar el perfil "${p.nombre}"? Las ediciones hechas con él no cambian.`)) return;
    setBusy(true);
    try {
      await onDelete();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo borrar.');
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_230px]">
      <div className="space-y-5">
        {note && (
          <p className="flex items-start gap-2 rounded-xl border border-accent/40 bg-surface px-4 py-3 text-[12px] text-fg">
            <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" /> {note} Revísalo y dale a Guardar.
          </p>
        )}
        <Section title="Estilo">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Nombre *">
              <input value={p.nombre} onChange={(e) => set('nombre', e.target.value)} placeholder="Ej.: Mi marca" className="input-clean h-9 w-full px-3 text-[13px]" />
            </Field>
            <Field label="Descripción corta">
              <input value={p.descripcion} onChange={(e) => set('descripcion', e.target.value)} placeholder="Para reconocerlo en la lista" className="input-clean h-9 w-full px-3 text-[13px]" />
            </Field>
          </div>
          <Field label="Sobre ti (para que la IA entienda tu negocio)">
            <textarea
              value={p.sobreTi}
              onChange={(e) => set('sobreTi', e.target.value)}
              rows={3}
              placeholder="Ej.: Vendo cursos de marketing para emprendedoras en Colombia. Hablo cercano y directo."
              className="input-clean w-full resize-y px-3 py-2 text-[13px]"
            />
          </Field>
          <Field label="Tus reglas de edición (la IA las sigue siempre)">
            <textarea
              value={p.instrucciones}
              onChange={(e) => set('instrucciones', e.target.value)}
              rows={3}
              placeholder="Ej.: Nunca cortes los precios. Si repito el inicio, deja la última toma. Máximo 60 segundos."
              className="input-clean w-full resize-y px-3 py-2 text-[13px]"
            />
          </Field>
          <Field label="Formato">
            <Segmented value={p.formato} options={EDIT_FORMATS.map((f) => ({ id: f.id, label: f.label }))} onChange={(v) => set('formato', v)} />
          </Field>
          <Field label="Red principal (zona segura: los textos no quedan debajo de sus botones)">
            <Segmented value={p.red} options={SOCIAL_NETWORKS.map((n) => ({ id: n.id, label: n.label }))} onChange={(v) => set('red', v)} />
          </Field>
        </Section>

        <Section title="Subtítulos" toggle={{ on: p.subtitulos.activo, set: (v) => sub('activo', v) }}>
          <fieldset disabled={!p.subtitulos.activo} className="space-y-3 disabled:opacity-50">
            <Field label="Estilo">
              <Segmented value={p.subtitulos.estilo} options={SUBTITLE_STYLES.map((s) => ({ id: s.id, label: s.label, hint: s.hint }))} onChange={(v) => sub('estilo', v)} />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Fuente">
                <input list="lulo-editor-fonts" value={p.subtitulos.fuente} onChange={(e) => sub('fuente', e.target.value)} className="input-clean h-9 w-full px-3 text-[13px]" />
                <datalist id="lulo-editor-fonts">
                  {FONT_SUGGESTIONS.map((f) => (
                    <option key={f} value={f} />
                  ))}
                </datalist>
              </Field>
              <Field label="Posición">
                <Segmented value={p.subtitulos.posicion} options={SUBTITLE_POSITIONS} onChange={(v) => sub('posicion', v)} />
              </Field>
              <Range label="Tamaño" value={p.subtitulos.tamano} min={30} max={160} step={2} unit="px" onChange={(v) => sub('tamano', v)} />
              <Range
                label="Palabras a la vez"
                value={p.subtitulos.estilo === 'palabra' ? 1 : p.subtitulos.palabrasPorLinea}
                min={1}
                max={8}
                step={1}
                disabled={p.subtitulos.estilo === 'palabra'}
                onChange={(v) => sub('palabrasPorLinea', v)}
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-4">
              <ColorField label="Texto" value={p.subtitulos.colorTexto} onChange={(v) => sub('colorTexto', v)} />
              <ColorField label="Resaltado" value={p.subtitulos.colorResaltado} onChange={(v) => sub('colorResaltado', v)} />
              <ColorField label="Borde" value={p.subtitulos.colorBorde} onChange={(v) => sub('colorBorde', v)} disabled={p.subtitulos.caja} />
              <ColorField label="Caja" value={p.subtitulos.colorCaja} onChange={(v) => sub('colorCaja', v)} disabled={!p.subtitulos.caja} />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Range label="Grosor del borde" value={p.subtitulos.grosorBorde} min={0} max={12} step={1} unit="px" disabled={p.subtitulos.caja} onChange={(v) => sub('grosorBorde', v)} />
              <Range label="Tamaño de la palabra clave" value={p.subtitulos.escalaClave} min={100} max={250} step={5} unit="%" onChange={(v) => sub('escalaClave', v)} />
              <Range label="Opacidad de la caja" value={p.subtitulos.opacidadCaja} min={30} max={100} step={5} unit="%" disabled={!p.subtitulos.caja} onChange={(v) => sub('opacidadCaja', v)} />
              <div className="flex flex-wrap items-end gap-4 pb-1">
                <Check label="Caja detrás del texto" checked={p.subtitulos.caja} onChange={(v) => sub('caja', v)} />
                <Check label="MAYÚSCULAS" checked={p.subtitulos.mayusculas} onChange={(v) => sub('mayusculas', v)} />
              </div>
            </div>
          </fieldset>
        </Section>

        <Section title="Texto gancho (primeros segundos)" toggle={{ on: p.gancho.activo, set: (v) => hook('activo', v) }}>
          <fieldset disabled={!p.gancho.activo} className="grid gap-3 disabled:opacity-50 sm:grid-cols-4">
            <ColorField label="Texto" value={p.gancho.colorTexto} onChange={(v) => hook('colorTexto', v)} />
            <ColorField label="Fondo" value={p.gancho.colorFondo} onChange={(v) => hook('colorFondo', v)} />
            <Range label="Tamaño" value={p.gancho.tamano} min={30} max={140} step={2} unit="px" onChange={(v) => hook('tamano', v)} />
            <Range label="Duración" value={p.gancho.duracionSeg} min={1} max={10} step={0.5} unit="s" onChange={(v) => hook('duracionSeg', v)} />
            <div className="sm:col-span-2">
              <Field label="Fuente del gancho (vacío = la de los subtítulos)">
                <input list="lulo-editor-fonts" value={p.gancho.fuente} placeholder={p.subtitulos.fuente} onChange={(e) => hook('fuente', e.target.value)} className="input-clean h-9 w-full px-3 text-[13px]" />
              </Field>
            </div>
            <div className="flex items-end pb-1 sm:col-span-2">
              <Check label="MAYÚSCULAS" checked={p.gancho.mayusculas} onChange={(v) => hook('mayusculas', v)} />
            </div>
          </fieldset>
          <p className="text-[11px] text-fg-subtle">La IA propone el texto en cada video y tú lo puedes cambiar antes de crear el video.</p>
        </Section>

        <Section title="Ritmo y cortes">
          <div className="grid gap-3 sm:grid-cols-2">
            <Range label="Cortar pausas más largas que" value={p.ritmo.pausaMaxSeg} min={0.15} max={2} step={0.05} unit="s" onChange={(v) => rit('pausaMaxSeg', v)} />
            <Range label="Aire antes y después de cada frase" value={p.ritmo.margenSeg} min={0} max={0.4} step={0.02} unit="s" onChange={(v) => rit('margenSeg', v)} />
            <Range label="Zoom en los cortes" value={p.ritmo.zoomPct} min={5} max={25} step={1} unit="%" disabled={!p.ritmo.zoomEnCortes && !p.ritmo.zoomSuave} onChange={(v) => rit('zoomPct', v)} />
          </div>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            <Check label="Quitar errores y repeticiones con IA" checked={p.ritmo.quitarErrores} onChange={(v) => rit('quitarErrores', v)} />
            <Check label="Zoom alterno en los cortes" checked={p.ritmo.zoomEnCortes} onChange={(v) => rit('zoomEnCortes', v)} />
            <Check label="Zoom suave (acercamiento lento en cada plano)" checked={p.ritmo.zoomSuave} onChange={(v) => rit('zoomSuave', v)} />
            <Check label="Igualar volumen (Instagram/TikTok)" checked={p.ritmo.normalizarAudio} onChange={(v) => rit('normalizarAudio', v)} />
          </div>
        </Section>

        <Section title="Gráficos animados">
          <Field label="Cantidad (la IA propone, tú apruebas)">
            <Segmented value={p.graficos.cantidad} options={GRAPHICS_AMOUNTS.map((g) => ({ id: g.id, label: g.label, hint: g.hint }))} onChange={(v) => gra('cantidad', v)} />
          </Field>
          <fieldset disabled={p.graficos.cantidad === 'ninguno'} className="space-y-3 disabled:opacity-50">
            <div className="grid gap-3 sm:grid-cols-4">
              <ColorField label="Fondo tarjeta" value={p.graficos.colorFondo} onChange={(v) => gra('colorFondo', v)} />
              <ColorField label="Borde" value={p.graficos.colorBorde} onChange={(v) => gra('colorBorde', v)} />
              <ColorField label="Texto" value={p.graficos.colorTexto} onChange={(v) => gra('colorTexto', v)} />
              <ColorField label="Acento" value={p.graficos.colorAcento} onChange={(v) => gra('colorAcento', v)} />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Range label="Opacidad de la tarjeta" value={p.graficos.opacidad} min={30} max={100} step={1} unit="%" onChange={(v) => gra('opacidad', v)} />
              <Field label="Fuente de cifras y palabras gigantes">
                <input list="lulo-editor-fonts" value={p.graficos.fuenteImpacto} onChange={(e) => gra('fuenteImpacto', e.target.value)} className="input-clean h-9 w-full px-3 text-[13px]" />
              </Field>
            </div>
            <div className="flex flex-wrap gap-x-5 gap-y-2">
              <Check label="Palabras gigantes detrás de mi cabeza (necesita el recorte)" checked={p.graficos.textoDetras} onChange={(v) => gra('textoDetras', v)} />
              <Check label="Ocultar subtítulos mientras se ve un gráfico" checked={p.graficos.ocultarSubtitulos} onChange={(v) => gra('ocultarSubtitulos', v)} />
            </div>
          </fieldset>
        </Section>

        <Section title="Sonido">
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            <Check label="Limpiar la voz (graves, ruido y compresor suave)" checked={p.sonido.limpiarVoz} onChange={(v) => son('limpiarVoz', v)} />
            <Check label="Efectos de sonido" checked={p.sonido.efectos} onChange={(v) => son('efectos', v)} />
          </div>
          <fieldset disabled={!p.sonido.efectos} className="flex flex-wrap gap-x-5 gap-y-2 pl-1 disabled:opacity-50">
            <Check label="Golpe al salir el gancho" checked={p.sonido.efectosGancho} onChange={(v) => son('efectosGancho', v)} />
            <Check label="Whoosh en los cortes con zoom" checked={p.sonido.efectosCortes} onChange={(v) => son('efectosCortes', v)} />
            <Check label="Sonido al entrar gráficos y palabras gigantes" checked={p.sonido.efectosGraficos} onChange={(v) => son('efectosGraficos', v)} />
          </fieldset>
          <Field label="Música de fondo">
            <Segmented value={p.sonido.musica} options={MUSIC_CHOICES.map((m) => ({ id: m.id, label: m.label, hint: m.hint }))} onChange={(v) => son('musica', v)} />
          </Field>
          {p.sonido.musica === 'archivo' && (
            <div className="flex flex-wrap items-end gap-2">
              <label className="block min-w-[220px] flex-1 space-y-1 text-[12px] text-fg-muted">
                <span className="block">Archivo de tu carpeta de música</span>
                <select value={p.sonido.musicaArchivo} onChange={(e) => son('musicaArchivo', e.target.value)} className="input-clean h-9 w-full px-2 text-[13px]">
                  <option value="">{musica.length ? 'Elige una canción' : 'La carpeta está vacía'}</option>
                  {musica.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </label>
              <button type="button" onClick={() => void editorApi.openMusic()} className="btn-secondary h-9 px-3 text-[12px]">
                <FolderOpen className="h-3.5 w-3.5" /> Abrir carpeta
              </button>
              <button type="button" onClick={onMusicRefresh} className="btn-secondary h-9 px-3 text-[12px]">
                Actualizar lista
              </button>
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-3">
            <Range label="Música bajo la voz" value={p.sonido.musicaBajoVozDb} min={6} max={30} step={1} unit=" dB" disabled={p.sonido.musica === 'ninguna'} onChange={(v) => son('musicaBajoVozDb', v)} />
            <Range label="Baja más mientras hablas" value={p.sonido.duckingDb} min={0} max={15} step={1} unit=" dB" disabled={p.sonido.musica === 'ninguna'} onChange={(v) => son('duckingDb', v)} />
            <Range label="Efectos bajo la voz" value={p.sonido.efectosBajoVozDb} min={6} max={35} step={1} unit=" dB" disabled={!p.sonido.efectos} onChange={(v) => son('efectosBajoVozDb', v)} />
          </div>
          <p className="text-[11px] text-fg-subtle">Recomendado: música 12 dB bajo la voz, que baje 7 dB más cuando hablas, y efectos 20–25 dB bajo la voz.</p>
        </Section>

        <Section title="Firma en pantalla" toggle={{ on: p.firma.activo, set: (v) => fir('activo', v) }}>
          <fieldset disabled={!p.firma.activo} className="space-y-3 disabled:opacity-50">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Texto (tu usuario o marca)">
                <input value={p.firma.texto} maxLength={40} placeholder="@tuusuario" onChange={(e) => fir('texto', e.target.value)} className="input-clean h-9 w-full px-3 text-[13px]" />
              </Field>
              <Field label="Fuente (vacío = la de los subtítulos)">
                <input list="lulo-editor-fonts" value={p.firma.fuente} placeholder={p.subtitulos.fuente} onChange={(e) => fir('fuente', e.target.value)} className="input-clean h-9 w-full px-3 text-[13px]" />
              </Field>
            </div>
            <div className="grid gap-3 sm:grid-cols-4">
              <ColorField label="Color" value={p.firma.color} onChange={(v) => fir('color', v)} />
              <Range label="Tamaño" value={p.firma.tamano} min={20} max={80} step={2} unit="px" onChange={(v) => fir('tamano', v)} />
              <Range label="Opacidad" value={p.firma.opacidad} min={20} max={100} step={5} unit="%" onChange={(v) => fir('opacidad', v)} />
              <Field label="Posición">
                <Segmented value={p.firma.posicion} options={[{ id: 'arriba' as const, label: 'Arriba' }, { id: 'abajo' as const, label: 'Abajo' }]} onChange={(v) => fir('posicion', v)} />
              </Field>
            </div>
          </fieldset>
          <p className="text-[11px] text-fg-subtle">Se ve todo el video, pequeña y dentro de la zona segura de la red.</p>
        </Section>

        {error && (
          <p className="flex items-center gap-2 text-[12px] text-rose-600 dark:text-rose-400">
            <AlertCircle className="h-4 w-4" /> {error}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={save} disabled={busy || p.nombre.trim().length < 2} className="btn-primary h-9 px-4 text-[13px]">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Guardar estilo
          </button>
          {saved && <span className="text-[12px] text-fg-muted">Guardado</span>}
          {onCancel && (
            <button type="button" onClick={onCancel} className="btn-secondary h-9 px-4 text-[13px]">
              Cancelar
            </button>
          )}
          {onDuplicate && (
            <button type="button" onClick={onDuplicate} className="btn-secondary h-9 px-3 text-[13px]">
              <Copy className="h-3.5 w-3.5" /> Duplicar
            </button>
          )}
          <button type="button" onClick={() => void editorApi.openFonts()} className="btn-secondary h-9 px-3 text-[13px]" title="Copia aquí archivos .ttf u .otf para usarlos en los subtítulos">
            <FolderOpen className="h-3.5 w-3.5" /> Mis fuentes
          </button>
          {onDelete && (
            <button type="button" onClick={remove} disabled={busy} className="btn-secondary ml-auto h-9 px-3 text-[13px] text-rose-600 dark:text-rose-400">
              <Trash2 className="h-3.5 w-3.5" /> Borrar
            </button>
          )}
        </div>
      </div>

      <div className="space-y-2 xl:sticky xl:top-4 xl:self-start">
        <p className="text-[12px] font-medium text-fg-muted">Vista previa</p>
        <LookPreview look={p} width={210} />
        <p className="max-w-[210px] text-[11px] text-fg-subtle">Aproximada: el video final usa la misma fuente y colores.</p>
      </div>
    </div>
  );
}

// ── Piezas del formulario ─────────────────────────────────────────────────────

function Section({ title, toggle, children }: { title: string; toggle?: { on: boolean; set: (v: boolean) => void }; children: React.ReactNode }) {
  return (
    <section className="space-y-3 rounded-xl border border-line bg-surface p-5">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-[13px] font-semibold text-fg">{title}</h3>
        {toggle && <Check label={toggle.on ? 'Activado' : 'Desactivado'} checked={toggle.on} onChange={toggle.set} />}
      </div>
      {children}
    </section>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1 text-[12px] text-fg-muted">
      <span className="block">{label}</span>
      {children}
    </label>
  );
}

function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="inline-flex cursor-pointer items-center gap-2 text-[12px] text-fg">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="h-4 w-4 accent-[var(--accent)]" />
      {label}
    </label>
  );
}

function Range({
  label,
  value,
  min,
  max,
  step,
  unit = '',
  disabled,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  disabled?: boolean;
  onChange: (v: number) => void;
}) {
  return (
    <label className={`block space-y-1 text-[12px] text-fg-muted ${disabled ? 'opacity-50' : ''}`}>
      <span className="flex justify-between">
        <span>{label}</span>
        <span className="tabular-nums text-fg">
          {Number.isInteger(step) ? value : value.toFixed(2)}
          {unit}
        </span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
        className="slider-minimal w-full"
      />
    </label>
  );
}

function ColorField({ label, value, onChange, disabled }: { label: string; value: string; onChange: (v: string) => void; disabled?: boolean }) {
  const [text, setText] = useState(value);
  const [prev, setPrev] = useState(value);
  if (prev !== value) {
    setPrev(value);
    setText(value);
  }
  return (
    <label className={`block space-y-1 text-[12px] text-fg-muted ${disabled ? 'opacity-50' : ''}`}>
      <span className="block">{label}</span>
      <span className="flex items-center gap-2">
        <input
          type="color"
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value.toUpperCase())}
          className="h-9 w-10 shrink-0 cursor-pointer rounded-md border border-line bg-transparent p-0.5"
        />
        <input
          value={text}
          disabled={disabled}
          maxLength={7}
          onChange={(e) => {
            const v = e.target.value.trim();
            setText(v);
            if (/^#[0-9a-fA-F]{6}$/.test(v)) onChange(v.toUpperCase());
          }}
          className="input-clean h-9 w-full min-w-0 px-2 font-mono text-[12px] uppercase"
        />
      </span>
    </label>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: Array<{ id: T; label: string; hint?: string }>;
  onChange: (v: T) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1.5" role="radiogroup">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={value === o.id}
          title={o.hint}
          onClick={() => onChange(o.id)}
          className={`rounded-lg border px-2.5 py-1.5 text-[12px] transition-colors cursor-pointer ${
            value === o.id ? 'border-accent bg-surface-2 font-medium text-fg' : 'border-line text-fg-muted hover:text-fg'
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
