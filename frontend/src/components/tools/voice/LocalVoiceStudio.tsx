'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Cpu, Download, Loader2, Mic, Power, RefreshCw, Trash2, Upload, Volume2 } from 'lucide-react';
import { errorMessage } from '@/lib/errors';
import { ExpressionControls, type Engine } from './ExpressionControls';
import { VoiceHistory } from './VoiceHistory';

/**
 * Voice Studio · VoiceStudio local (gratis): clona y genera voz en este PC con el servidor de VoiceStudio
 * (lib/voice/voicestudio.ts). Mismas voces que el programa; Lulo lo arranca sin ventana si hace falta.
 */

interface Status {
  instalado: boolean;
  sinPreparar: boolean;
  activo: boolean;
  puerto: number | null;
  version: string | null;
  dispositivo: string | null;
  arrancando: boolean;
  mensaje: string;
}

interface Voice {
  id: string;
  nombre: string;
  idioma: string;
  tipo: string;
  transcripcion: string;
}

const LANGS = [
  { id: 'es', label: 'Español' },
  { id: 'en', label: 'Inglés' },
  { id: 'pt', label: 'Portugués' },
  { id: 'fr', label: 'Francés' },
  { id: 'it', label: 'Italiano' },
  { id: 'de', label: 'Alemán' },
  { id: '', label: 'Detectar solo' },
];

async function readError(res: Response, fallback: string) {
  const j = await res.json().catch(() => ({}));
  return (j as { error?: string }).error || fallback;
}

export function LocalVoiceStudio() {
  const [status, setStatus] = useState<Status | null>(null);
  const [voices, setVoices] = useState<Voice[]>([]);
  const [voiceId, setVoiceId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  const [texto, setTexto] = useState('Hola, esta es mi voz generada en local con Lulo Studio, gratis y sin salir de mi computador.');
  const [idioma, setIdioma] = useState('es');
  const [velocidad, setVelocidad] = useState(1);
  const [engines, setEngines] = useState<Engine[]>([]);
  const [motor, setMotor] = useState('');
  const [estilo, setEstilo] = useState('');
  const [efecto, setEfecto] = useState('broadcast');
  const [saved, setSaved] = useState<{ motor: string; efecto: string } | null>(null);
  const [historyVersion, setHistoryVersion] = useState(0);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const [generating, setGenerating] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [audio, setAudio] = useState<{ url: string; segundos: number; calculo: number | null; nombre: string; motor: string } | null>(null);

  const [cloneName, setCloneName] = useState('');
  const [cloneLang, setCloneLang] = useState('es');
  const [cloneText, setCloneText] = useState('');
  const [cloneFile, setCloneFile] = useState<File | null>(null);
  const [cloning, setCloning] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const loadVoices = useCallback(async () => {
    const res = await fetch('/api/voicestudio/voices', { cache: 'no-store' });
    if (!res.ok) throw new Error(await readError(res, 'No se pudieron leer las voces.'));
    const j = (await res.json()) as { voces: Voice[]; motores?: Engine[] };
    setVoices(j.voces);
    setEngines(j.motores ?? []);
    setMotor((cur) => (cur && (j.motores ?? []).some((m) => m.id === cur) ? cur : (j.motores?.[0]?.id ?? '')));
    const d = await fetch('/api/voicestudio/defaults', { cache: 'no-store' }).then((r) => r.json()).catch(() => null);
    if (d?.efecto) {
      setSaved(d.motor ? { motor: d.motor, efecto: d.efecto } : null);
      setEfecto((cur) => (cur === 'broadcast' ? d.efecto : cur));
    }
    setVoiceId((cur) => (cur && j.voces.some((v) => v.id === cur) ? cur : (j.voces[0]?.id ?? '')));
  }, []);

  const loadStatus = useCallback(async () => {
    const res = await fetch('/api/voicestudio/status', { cache: 'no-store' });
    const s = (await res.json()) as Status;
    setStatus(s);
    return s;
  }, []);

  useEffect(() => {
    const t = setTimeout(() => {
      void loadStatus()
        .then((s) => (s.activo ? loadVoices() : undefined))
        .catch((e) => setError(errorMessage(e)));
    }, 0);
    return () => clearTimeout(t);
  }, [loadStatus, loadVoices]);

  useEffect(() => {
    if (!generating) return;
    const t0 = Date.now();
    const id = setInterval(() => setElapsed(Math.round((Date.now() - t0) / 1000)), 1000);
    return () => clearInterval(id);
  }, [generating]);

  useEffect(() => () => {
    if (audio?.url) URL.revokeObjectURL(audio.url);
  }, [audio]);

  const start = async () => {
    setStarting(true);
    setError(null);
    try {
      const res = await fetch('/api/voicestudio/status', { method: 'POST' });
      if (!res.ok) throw new Error(await readError(res, 'No se pudo arrancar VoiceStudio.'));
      setStatus((await res.json()) as Status);
      await loadVoices();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setStarting(false);
    }
  };

  const generate = async () => {
    setGenerating(true);
    setElapsed(0);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch('/api/voicestudio/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ texto, vozId: voiceId || undefined, idioma: idioma || undefined, velocidad, motor: motor || undefined, estilo: canStyle && estilo.trim() ? estilo.trim() : undefined, efecto }),
      });
      if (!res.ok) throw new Error(await readError(res, 'No se pudo generar el audio.'));
      const blob = await res.blob();
      setAudio({
        url: URL.createObjectURL(blob),
        segundos: Number(res.headers.get('X-Duration-Seconds')) || 0,
        calculo: Number(res.headers.get('X-Gen-Seconds')) || null,
        nombre: `voz-local-${Date.now()}.mp3`,
        motor: res.headers.get('X-Engine') ?? '',
      });
      const lost = res.headers.get('X-Dropped-Text');
      if (lost) setError(`El motor se saltó parte del texto: «${decodeURIComponent(lost).slice(0, 160)}». Vuelve a generar esa parte.`);
      setNotice('Audio guardado en tu biblioteca (Proyectos → Generados). Costo: $0.');
      setHistoryVersion((v) => v + 1);
      void loadStatus();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setGenerating(false);
    }
  };

  const clone = async () => {
    if (!cloneFile) return;
    setCloning(true);
    setError(null);
    setNotice(null);
    try {
      const form = new FormData();
      form.set('nombre', cloneName);
      form.set('idioma', cloneLang);
      if (cloneText.trim()) form.set('transcripcion', cloneText.trim());
      form.set('archivo', cloneFile);
      const res = await fetch('/api/voicestudio/voices', { method: 'POST', body: form });
      if (!res.ok) throw new Error(await readError(res, 'No se pudo clonar la voz.'));
      const { voz } = (await res.json()) as { voz: Voice };
      await loadVoices();
      setVoiceId(voz.id);
      setCloneName('');
      setCloneText('');
      setCloneFile(null);
      if (fileRef.current) fileRef.current.value = '';
      setNotice(`Voz «${voz.nombre}» clonada. También aparece en el programa VoiceStudio.`);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setCloning(false);
    }
  };

  const remove = async (id: string) => {
    setConfirmDelete(null);
    setError(null);
    try {
      const res = await fetch(`/api/voicestudio/voices?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(await readError(res, 'No se pudo borrar la voz.'));
      await loadVoices();
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  const ready = Boolean(status?.activo);
  const canStyle = Boolean((engines.find((e) => e.id === motor) ?? engines[0])?.estilo);
  const saveDefault = async () => {
    setError(null);
    const m = motor || engines[0]?.id;
    if (!m) return;
    const res = await fetch('/api/voicestudio/defaults', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ motor: m, efecto }) });
    if (!res.ok) return setError(await readError(res, 'No se pudo guardar el predeterminado.'));
    const d = (await res.json()) as { motor: string; efecto: string };
    setSaved(d);
    setNotice('Guardado: Voice Studio y Claude del editor usarán este motor y acabado por defecto.');
  };
  const insertTag = (tag: string) => {
    const el = textRef.current;
    const at = el ? el.selectionStart : texto.length;
    const next = `${texto.slice(0, at)}${at > 0 && texto[at - 1] !== ' ' ? ' ' : ''}${tag} ${texto.slice(at)}`;
    setTexto(next.slice(0, 8000));
    requestAnimationFrame(() => el?.focus());
  };
  const field = 'input-clean w-full px-3 py-2 text-[13px]';

  return (
    <div className="space-y-5">
      <div className="surface-card flex flex-wrap items-center gap-3 p-4">
        <Cpu className={`h-5 w-5 shrink-0 ${ready ? 'text-emerald-500' : 'text-fg-subtle'}`} />
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-medium text-fg">VoiceStudio · voz local gratis</p>
          <p className="text-[12px] text-fg-muted">
            {status ? status.mensaje : 'Comprobando…'}
            {status?.dispositivo ? ` · ${status.dispositivo}` : ''}
          </p>
          <p className="mt-0.5 text-[11px] text-fg-subtle">Clona y genera en este PC con el motor de VoiceStudio (OmniVoice). Siempre con la máxima calidad (más pasos, 24 bits, sin ruido): tarda unos 15–20 s de cálculo por segundo de audio (más la primera vez que se usa un motor). No necesitas abrir VoiceStudio.</p>
        </div>
        {status && !ready && status.instalado && (
          <button type="button" onClick={() => void start()} disabled={starting} className="btn-primary h-8 px-3 text-[12px]">
            {starting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Power className="h-3.5 w-3.5" />} {starting ? 'Arrancando…' : 'Arrancar'}
          </button>
        )}
        {ready && (
          <button type="button" onClick={() => void loadVoices().catch((e) => setError(errorMessage(e)))} className="btn-secondary h-8 px-3 text-[12px]">
            <RefreshCw className="h-3.5 w-3.5" /> Voces
          </button>
        )}
        {status && !status.instalado && (
          <a href="https://github.com/debpalash/VoiceStudio/releases/latest" target="_blank" rel="noreferrer" className="btn-secondary h-8 px-3 text-[12px]">
            Descargar VoiceStudio
          </a>
        )}
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/5 p-3 text-[13px] text-rose-600 dark:text-rose-400">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /> {error}
        </div>
      )}
      {notice && (
        <div className="flex items-start gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3 text-[13px] text-emerald-700 dark:text-emerald-300">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" /> {notice}
        </div>
      )}

      {ready && (
        <div className="grid gap-5 lg:grid-cols-5">
          <section className="surface-card space-y-3 p-4 lg:col-span-3" aria-label="Generar audio">
            <h3 className="flex items-center gap-2 text-sm font-medium text-fg">
              <Volume2 className="h-4 w-4 text-accent" /> Generar audio
            </h3>
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="space-y-1 text-[12px] text-fg-muted sm:col-span-1">
                Voz
                <select value={voiceId} onChange={(e) => setVoiceId(e.target.value)} className={field}>
                  {voices.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.nombre}
                    </option>
                  ))}
                  {!voices.length && <option value="">Sin voces: clona una</option>}
                </select>
              </label>
              <label className="space-y-1 text-[12px] text-fg-muted">
                Idioma
                <select value={idioma} onChange={(e) => setIdioma(e.target.value)} className={field}>
                  {LANGS.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 text-[12px] text-fg-muted">
                Velocidad · {velocidad.toFixed(2)}×
                <input type="range" min={0.7} max={1.4} step={0.05} value={velocidad} onChange={(e) => setVelocidad(Number(e.target.value))} className="w-full accent-[var(--accent)]" />
              </label>
            </div>
            <textarea ref={textRef} value={texto} onChange={(e) => setTexto(e.target.value)} rows={7} maxLength={8000} className={`${field} resize-y leading-relaxed`} aria-label="Texto a locutar" />
            <ExpressionControls engines={engines} motor={motor} setMotor={setMotor} estilo={estilo} setEstilo={setEstilo} efecto={efecto} setEfecto={setEfecto} onTag={insertTag} field={field} saved={saved} onSaveDefault={() => void saveDefault()} />
            <div className="flex flex-wrap items-center gap-3">
              <button type="button" onClick={() => void generate()} disabled={generating || !texto.trim() || !voiceId} className="btn-primary h-9 px-4 text-[13px]">
                {generating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Volume2 className="h-4 w-4" />} {generating ? `Generando… ${elapsed} s` : 'Generar (gratis)'}
              </button>
              <span className="text-[11.5px] tabular-nums text-fg-subtle">{texto.length} / 8000 caracteres</span>
            </div>
            {audio && (
              <div className="space-y-2 rounded-lg border border-line bg-surface-2 p-3">
                <audio controls src={audio.url} className="w-full" />
                <div className="flex flex-wrap items-center gap-3 text-[11.5px] tabular-nums text-fg-muted">
                  <span>
                    {audio.segundos.toFixed(1)} s de audio{audio.motor ? ` · ${audio.motor}` : ''}{audio.calculo ? ` · calculado en ${audio.calculo.toFixed(0)} s` : ''}
                  </span>
                  <a href={audio.url} download={audio.nombre} className="inline-flex items-center gap-1 text-accent hover:underline">
                    <Download className="h-3 w-3" /> Descargar MP3
                  </a>
                </div>
              </div>
            )}
          </section>

          <section className="surface-card space-y-3 p-4 lg:col-span-2" aria-label="Clonar voz">
            <h3 className="flex items-center gap-2 text-sm font-medium text-fg">
              <Mic className="h-4 w-4 text-emerald-500" /> Clonar una voz
            </h3>
            <p className="text-[11.5px] text-fg-subtle">Sube 8–20 s de la persona hablando sola, sin música (audio o video). Se usan los primeros 20 s. Clona solo voces con permiso de su dueño.</p>
            <input value={cloneName} onChange={(e) => setCloneName(e.target.value)} placeholder="Nombre de la voz" maxLength={80} className={field} aria-label="Nombre de la voz" />
            <div className="grid grid-cols-2 gap-2">
              <select value={cloneLang} onChange={(e) => setCloneLang(e.target.value)} className={field} aria-label="Idioma de la muestra">
                {LANGS.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.label}
                  </option>
                ))}
              </select>
              <button type="button" onClick={() => fileRef.current?.click()} className="btn-secondary h-9 truncate px-3 text-[12px]">
                <Upload className="h-3.5 w-3.5 shrink-0" /> <span className="truncate">{cloneFile ? cloneFile.name : 'Elegir audio'}</span>
              </button>
              <input ref={fileRef} type="file" accept="audio/*,video/*" className="hidden" onChange={(e) => setCloneFile(e.target.files?.[0] ?? null)} />
            </div>
            <textarea value={cloneText} onChange={(e) => setCloneText(e.target.value)} rows={2} placeholder="Lo que se dice en la muestra (opcional: VoiceStudio lo transcribe solo)" className={`${field} resize-y`} aria-label="Transcripción de la muestra" />
            <button type="button" onClick={() => void clone()} disabled={cloning || !cloneFile || !cloneName.trim()} className="btn-primary h-9 w-full px-4 text-[13px]">
              {cloning ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mic className="h-4 w-4" />} {cloning ? 'Clonando…' : 'Clonar voz (gratis)'}
            </button>

            <div className="border-t border-line pt-3">
              <p className="mb-1.5 text-[12px] font-medium text-fg">Voces de VoiceStudio ({voices.length})</p>
              <ul className="max-h-64 space-y-1 overflow-y-auto">
                {voices.map((v) => (
                  <li key={v.id} className="flex items-center gap-2 rounded-md px-2 py-1.5 text-[12.5px] hover:bg-surface-2">
                    <button type="button" onClick={() => setVoiceId(v.id)} className={`min-w-0 flex-1 truncate text-left ${v.id === voiceId ? 'font-medium text-fg' : 'text-fg-muted'}`}>
                      {v.nombre} <span className="text-[11px] text-fg-subtle">· {v.tipo} · {v.idioma}</span>
                    </button>
                    {confirmDelete === v.id ? (
                      <>
                        <button type="button" onClick={() => void remove(v.id)} className="text-[11.5px] font-medium text-rose-600 dark:text-rose-400">
                          Borrar
                        </button>
                        <button type="button" onClick={() => setConfirmDelete(null)} className="text-[11.5px] text-fg-muted">
                          No
                        </button>
                      </>
                    ) : (
                      <button type="button" onClick={() => setConfirmDelete(v.id)} className="text-fg-subtle hover:text-rose-500" aria-label={`Borrar voz ${v.nombre}`}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          </section>
        </div>
      )}

      {status && (status.activo || status.instalado) && <VoiceHistory version={historyVersion} />}
    </div>
  );
}
