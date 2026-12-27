'use client';

import React, { useRef, useState } from 'react';
import { Loader2, Mic, Trash2, Upload } from 'lucide-react';
import { errorMessage } from '@/lib/errors';

/** Clonar una voz y lista de voces de VoiceStudio (Voice Studio · local). */

interface Voice {
  id: string;
  nombre: string;
  idioma: string;
  tipo: string;
}

interface Props {
  voices: Voice[];
  voiceId: string;
  setVoiceId: (id: string) => void;
  field: string;
  langs: { id: string; label: string }[];
  reload: () => Promise<void>;
  onError: (msg: string | null) => void;
  onNotice: (msg: string | null) => void;
}

async function readError(res: Response, fallback: string) {
  const j = await res.json().catch(() => ({}));
  return (j as { error?: string }).error || fallback;
}

export function VoiceLibraryPanel({ voices, voiceId, setVoiceId, field, langs: LANGS, reload, onError, onNotice }: Props) {
  const [cloneName, setCloneName] = useState('');
  const [cloneLang, setCloneLang] = useState('es');
  const [cloneText, setCloneText] = useState('');
  const [cloneFile, setCloneFile] = useState<File | null>(null);
  const [cloning, setCloning] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const clone = async () => {
    if (!cloneFile) return;
    setCloning(true);
    onError(null);
    onNotice(null);
    try {
      const form = new FormData();
      form.set('nombre', cloneName);
      form.set('idioma', cloneLang);
      if (cloneText.trim()) form.set('transcripcion', cloneText.trim());
      form.set('archivo', cloneFile);
      const res = await fetch('/api/voicestudio/voices', { method: 'POST', body: form });
      if (!res.ok) throw new Error(await readError(res, 'No se pudo clonar la voz.'));
      const { voz } = (await res.json()) as { voz: Voice };
      await reload();
      setVoiceId(voz.id);
      setCloneName('');
      setCloneText('');
      setCloneFile(null);
      if (fileRef.current) fileRef.current.value = '';
      onNotice(`Voz «${voz.nombre}» clonada. También aparece en el programa VoiceStudio.`);
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setCloning(false);
    }
  };

  const remove = async (id: string) => {
    setConfirmDelete(null);
    onError(null);
    try {
      const res = await fetch(`/api/voicestudio/voices?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(await readError(res, 'No se pudo borrar la voz.'));
      await reload();
    } catch (e) {
      onError(errorMessage(e));
    }
  };

  return (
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
  );
}
