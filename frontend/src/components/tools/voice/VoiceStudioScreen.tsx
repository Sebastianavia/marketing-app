'use client';

import React, { useEffect, useState } from 'react';
import { Cpu, Mic } from 'lucide-react';
import { VoiceStudioView } from '@/components/tools/VoiceStudioView';
import { LocalVoiceStudio } from './LocalVoiceStudio';

/** Voice Studio con dos proveedores: VoiceStudio local (gratis, en este PC) o ElevenLabs (de pago). */

type Provider = 'local' | 'elevenlabs';
const KEY = 'lulo.voiceStudio.provider';

function savedProvider(): Provider | null {
  try {
    const v = window.localStorage.getItem(KEY);
    return v === 'local' || v === 'elevenlabs' ? v : null;
  } catch {
    return null;
  }
}

export function VoiceStudioScreen() {
  const [provider, setProvider] = useState<Provider | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      const saved = savedProvider();
      if (saved) return setProvider(saved);
      // Primera vez: local si VoiceStudio está instalado en este PC
      fetch('/api/voicestudio/status', { cache: 'no-store' })
        .then((r) => r.json())
        .then((s: { instalado?: boolean; activo?: boolean }) => setProvider(s.instalado || s.activo ? 'local' : 'elevenlabs'))
        .catch(() => setProvider('elevenlabs'));
    }, 0);
    return () => clearTimeout(t);
  }, []);

  const choose = (p: Provider) => {
    setProvider(p);
    try {
      window.localStorage.setItem(KEY, p);
    } catch {}
  };

  const tab = (p: Provider, label: string, Icon: typeof Cpu) => (
    <button
      type="button"
      onClick={() => choose(p)}
      aria-pressed={provider === p}
      className={`flex items-center gap-2 rounded-lg px-4 py-1.5 text-xs font-medium transition-all ${provider === p ? 'border border-line bg-surface text-fg shadow-sm' : 'text-fg-muted hover:text-fg'}`}
    >
      <Icon className="h-3.5 w-3.5 text-accent" /> {label}
    </button>
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-fg-muted">Gratis en este PC con VoiceStudio, o con ElevenLabs (de pago).</p>
        <div className="inline-flex rounded-xl border border-line bg-surface-2/60 p-1" role="group" aria-label="Proveedor de voz">
          {tab('local', 'Local · gratis', Cpu)}
          {tab('elevenlabs', 'ElevenLabs · de pago', Mic)}
        </div>
      </div>
      {provider === 'local' && <LocalVoiceStudio />}
      {provider === 'elevenlabs' && <VoiceStudioView />}
    </div>
  );
}
