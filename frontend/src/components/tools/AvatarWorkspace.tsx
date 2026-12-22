'use client';

import { FeedbackButton } from '@/components/feedback/FeedbackButton';
import {
  Sparkles,
  Upload,
  Music,
  Mic,
  FileAudio,
  RotateCcw,
  Smartphone,
  Monitor,
  CheckCircle2,
  AlertCircle,
  Camera,
  Bot,
  Download,
  Loader2,
  Trash2,
  Cloud,
  FolderOpen,
  Receipt,
  RefreshCw,
  ChevronDown,
  KeyRound,
} from 'lucide-react';
import { VoiceModelPanel } from '@/components/voice/VoiceModelPanel';
import { MotionControls } from '@/components/voice/MotionControls';
import { SaveProjectWidget } from '../storage/SaveProjectWidget';
import { usePricingStore } from '@/store/usePricingStore';
import { useAvatarWorkspace, type AvatarVM } from './useAvatarWorkspace';


/** Avisos: error de subida, proyecto abierto desde disco y archivos que faltan. */
function AvatarBanners({ vm }: { vm: AvatarVM }) {
  const { activeProject, mediaWarnings, clearActiveProject, clearWarnings, setPhotoFile, setPhotoPreviewUrl, setLocalAudioFile, setLoadedAudioName, setFinalVideoUrl, setFinalCostUSD, setVideoDurationReal, handleOpenProjectFolder, toast, setToast } = vm;
  return (
    <>
    {/* Toast de error de subida multimedia */}
    {toast && (
      <div
        role="alert"
        className="fixed top-5 right-5 z-[100] flex items-center gap-2 rounded-xl border border-rose-500/30 bg-zinc-950/95 px-4 py-3 text-xs font-medium text-rose-300 shadow-2xl backdrop-blur-md animate-in fade-in slide-in-from-top-2"
      >
        <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
        <span>{toast}</span>
        <button type="button" onClick={() => setToast(null)} className="ml-2 text-fg-subtle hover:text-white">✕</button>
      </div>
    )}
    {/* 1. Banner de Proyecto Hidratado desde Disco */}
    {activeProject && (
      <div className="rounded-xl border border-line bg-surface-2 p-3.5 flex flex-wrap items-center justify-between gap-3 shadow-sm">
        <div className="flex items-center gap-2.5">
          <div className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
          <span className="text-xs tabular-nums text-fg-subtle">
            Proyecto Activo en Disco:
          </span>
          <span className="text-xs font-semibold text-fg">
            {activeProject.title || activeProject.name}
          </span>
          <span className="text-[10px] tabular-nums text-fg-subtle bg-surface-2/60 border border-line-strong px-2 py-0.5 rounded">
            /{activeProject.category}/{activeProject.name}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleOpenProjectFolder}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-line bg-surface text-fg-muted hover:text-fg text-xs tabular-nums transition-colors shadow-2xs"
            title="Abrir carpeta exacta en Explorador de Windows"
          >
            <FolderOpen className="h-3.5 w-3.5" />
            <span>Ver en Windows</span>
          </button>

          <button
            type="button"
            onClick={() => {
              clearActiveProject();
              setFinalVideoUrl(null);
              setFinalCostUSD(null);
              setVideoDurationReal(null);
              setPhotoPreviewUrl(null);
              setPhotoFile(null);
              setLocalAudioFile(null);
              setLoadedAudioName(null);
            }}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-line bg-surface text-fg-subtle hover:text-rose-500 text-xs tabular-nums transition-colors shadow-2xs"
            title="Desvincular este proyecto y empezar uno nuevo"
          >
            <RotateCcw className="h-3 w-3" />
            <span>Desvincular</span>
          </button>
        </div>
      </div>
    )}

    {/* 2. Banner de Advertencias Multimedia (Manejo no destructivo: preserva el guion) */}
    {mediaWarnings.length > 0 && (
      <div className="rounded-xl border border-amber-500/25 bg-amber-500/10 p-3.5 flex items-start justify-between gap-3 text-amber-700 dark:text-amber-300">
        <div className="flex items-start gap-2.5">
          <AlertCircle className="h-4 w-4 text-amber-500 dark:text-amber-400 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="text-xs font-semibold text-amber-800 dark:text-amber-200">
              Aviso de Archivos Multimedia en Disco
            </p>
            {mediaWarnings.map((warning, idx) => (
              <p key={idx} className="text-xs text-amber-800/90 dark:text-amber-300/90 leading-relaxed font-sans">
                {warning}
              </p>
            ))}
            <p className="text-[11px] text-fg-muted tabular-nums pt-0.5">
              ✓ El texto de tu guion y la configuración se han mantenido intactos en el editor.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={clearWarnings}
          className="text-fg-muted hover:text-fg text-xs px-2.5 py-1 rounded bg-surface-2/80 hover:bg-surface-2 shrink-0 transition-colors"
        >
          Entendido
        </button>
      </div>
    )}
    </>
  );
}

/** Cabecera del lienzo con el selector de formato. */
function CanvasHeader({ vm }: { vm: AvatarVM }) {
  const { aspectRatio, setAspectRatio } = vm;
  return (
    <div className="flex items-center justify-between px-1">
      <div className="flex items-center gap-2">
        <Camera className="h-4 w-4 text-accent" />
        <span className="text-xs font-medium text-fg">
          Lienzo de Producción (Stage)
        </span>
      </div>

      {/* Selector de relación de aspecto del lienzo */}
      <div className="inline-flex p-0.5 rounded-lg bg-surface-2 border border-line text-xs">
        <button
          type="button"
          onClick={() => setAspectRatio('9:16')}
          className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md transition-all ${
            aspectRatio === '9:16'
              ? 'bg-surface text-fg shadow-xs font-medium'
              : 'text-fg-subtle hover:text-fg'
          }`}
        >
          <Smartphone className="h-3 w-3" />
          <span>9:16</span>
        </button>
        <button
          type="button"
          onClick={() => setAspectRatio('16:9')}
          className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md transition-all ${
            aspectRatio === '16:9'
              ? 'bg-surface text-fg shadow-xs font-medium'
              : 'text-fg-subtle hover:text-fg'
          }`}
        >
          <Monitor className="h-3 w-3" />
          <span>16:9</span>
        </button>
      </div>
    </div>
  );
}

/** Video final renderizado. */
function FinalVideoPreview({ vm }: { vm: AvatarVM }) {
  const { finalVideoUrl, finalCostUSD, videoDurationReal, estimatedCostUSD } = vm;
  if (!(finalVideoUrl)) return null;
  return (
    <div className="relative w-full h-full flex flex-col items-center justify-center bg-black">
      <video
        src={finalVideoUrl}
        controls
        autoPlay
        loop
        className="w-full h-full object-contain"
      />
      <div className="absolute top-3 right-3 flex items-center gap-2">
        {finalCostUSD !== null && (
          <div
            className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg backdrop-blur-md border text-[11px] tabular-nums shadow-lg ${
              estimatedCostUSD !== undefined && finalCostUSD > estimatedCostUSD
                ? 'bg-amber-950/80 border-amber-500/40 text-amber-300'
                : 'bg-emerald-950/80 border-emerald-500/40 text-emerald-300'
            }`}
          >
            <Receipt className="h-3 w-3" />
            <span>${finalCostUSD.toFixed(2)} USD ({videoDurationReal}s)</span>
          </div>
        )}
        <a
          href={finalVideoUrl}
          download="avatar_render_final.mp4"
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-900/90 hover:bg-zinc-800 text-white text-xs font-medium border border-white/10 shadow-lg backdrop-blur-md transition-colors"
        >
          <Download className="h-3.5 w-3.5" />
          <span>MP4</span>
        </a>
      </div>
    </div>
  );
}

/** Vista previa del retrato (con guía de encuadre y progreso del render). */
function PortraitPreview({ vm }: { vm: AvatarVM }) {
  const { photoPreviewUrl, isRendering, renderProgress, renderPhase, elapsedSeconds, fileInputRef } = vm;
  if (!(photoPreviewUrl)) return null;
  return (
    <div className="relative w-full h-full group">
      <img
        src={photoPreviewUrl}
        alt="Retrato de avatar"
        className="w-full h-full object-cover"
      />

      {/* Guía de encuadre facial (Regla de Tercios) */}
      <div className="absolute inset-0 pointer-events-none opacity-25 grid grid-cols-3 grid-rows-3 border border-white/20">
        <div className="border-r border-b border-white/20" />
        <div className="border-r border-b border-white/20" />
        <div className="border-b border-white/20" />
        <div className="border-r border-b border-white/20" />
        <div className="border-r border-b border-white/20 flex items-center justify-center">
          <div className="h-10 w-10 rounded-full border border-dashed border-emerald-400/60" />
        </div>
        <div className="border-b border-white/20" />
        <div className="border-r border-white/20" />
        <div className="border-r border-white/20" />
        <div />
      </div>

      {/* Overlay de procesamiento activo (Cloudinary + OpenRouter) */}
      {isRendering && (
        <div className="absolute inset-0 bg-black/85 backdrop-blur-sm flex flex-col items-center justify-center p-6 text-center animate-in fade-in">
          <div className="relative mb-4">
            <Loader2 className="h-10 w-10 text-emerald-400 animate-spin" />
            <Cloud className="h-4 w-4 text-emerald-300 absolute inset-0 m-auto animate-pulse" />
          </div>

          <p className="text-xs font-semibold text-white tracking-wide mb-1">
            {renderPhase}
          </p>
          <p className="text-[11px] tabular-nums text-fg-muted mb-4">
            Tiempo transcurrido: {elapsedSeconds}s · Progreso: {renderProgress}%
          </p>

          <div className="w-full max-w-[200px] bg-surface-2 rounded-full h-1.5 overflow-hidden">
            <div
              className="bg-gradient-to-r from-emerald-500 to-accent h-full transition-all duration-500"
              style={{ width: `${renderProgress}%` }}
            />
          </div>
        </div>
      )}

      {/* Botón flotante para cambiar imagen */}
      {!isRendering && (
        <div className="absolute top-3 left-3 flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-950/80 hover:bg-zinc-900 text-zinc-300 hover:text-white text-[11px] border border-white/10 backdrop-blur-md transition-colors"
          >
            <RotateCcw className="h-3 w-3" />
            <span>Cambiar Foto</span>
          </button>
        </div>
      )}
    </div>
  );
}

/** Zona para cargar la foto. */
function PortraitDropzone({ vm }: { vm: AvatarVM }) {
  const { fileInputRef, handlePhotoSelect } = vm;
  return (
    <div
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        const file = e.dataTransfer.files?.[0];
        if (file) handlePhotoSelect(file);
      }}
      onClick={() => fileInputRef.current?.click()}
      className="flex flex-col items-center justify-center p-8 text-center cursor-pointer group w-full h-full hover:bg-surface-2/50 transition-colors"
    >
      <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-surface shadow-2xs group-hover:bg-surface-2 text-fg-subtle group-hover:text-emerald-500 dark:group-hover:text-emerald-400 transition-all mb-3 border border-line">
        <Camera className="h-6 w-6" />
      </div>
      <p className="text-xs font-medium text-fg mb-1">
        Arrastra tu foto de avatar aquí
      </p>
      <p className="text-[11px] text-fg-subtle max-w-[200px]">
        Retrato nítido frontal (.jpg, .png). Rostro iluminado y mirando a cámara.
      </p>
    </div>
  );
}

/** Lienzo: video final, retrato o zona de carga. */
function AvatarCanvas({ vm }: { vm: AvatarVM }) {
  const { activeProject, photoPreviewUrl, aspectRatio, finalVideoUrl, finalVideoPath, fileInputRef, handlePhotoSelect } = vm;
  return (
    <div
      className={`relative mx-auto rounded-2xl border border-line bg-surface-2 overflow-hidden shadow-xl transition-all duration-300 flex items-center justify-center ${
        aspectRatio === '9:16'
          ? 'w-full max-w-[340px] aspect-[9/16]'
          : 'w-full aspect-[16/9]'
      }`}
    >
        {finalVideoUrl ? <FinalVideoPreview vm={vm} /> : photoPreviewUrl ? <PortraitPreview vm={vm} /> : <PortraitDropzone vm={vm} />}

      <input
        ref={fileInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) handlePhotoSelect(file);
        }}
      />
      {finalVideoUrl && finalVideoPath && (
        <FeedbackButton
          key={finalVideoPath}
          className="mx-auto mt-3 w-full max-w-[340px]"
          fuente={{ tipo: 'archivo', servicio: 'avatar', ruta: finalVideoPath, titulo: activeProject?.title || activeProject?.name || 'Avatar Studio' }}
        />
      )}
    </div>
  );
}

/** Avisos del inspector: error y sincronización de voces. */
function InspectorBanners({ vm }: { vm: AvatarVM }) {
  const { voiceSuccessMsg, isRendering, errorMsg, handleRender } = vm;
  return (
    <>
    {/* Banner de error si ocurre fallo */}
    {errorMsg && (
      <div className="flex items-center justify-between gap-3 p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-700 dark:text-rose-300 text-xs animate-in fade-in">
        <div className="flex items-center gap-2">
          <AlertCircle className="h-4 w-4 shrink-0 text-rose-500 dark:text-rose-400" />
          <span>{errorMsg}</span>
        </div>
        <button
          type="button"
          onClick={handleRender}
          disabled={isRendering}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-medium text-[11px] transition-colors shrink-0 shadow-xs cursor-pointer"
        >
          <RotateCcw className="h-3 w-3" />
          <span>Reintentar</span>
        </button>
      </div>
    )}

    {/* Banner informativo de sincronización o borrado de voces */}
    {voiceSuccessMsg && (
      <div className="flex items-center gap-2 p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-700 dark:text-emerald-300 text-xs animate-in fade-in">
        <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
        <span>{voiceSuccessMsg}</span>
      </div>
    )}
    </>
  );
}

/** Módulo 1: guion (redactar con IA o escribir). */
function ScriptBlock({ vm }: { vm: AvatarVM }) {
  const { scriptPrompt, setScriptPrompt, scriptText, setScriptText, isGeneratingScript, localAudioSeconds, usingLocalAudioLength, estimatedCostUSD, handleGenerateScriptWithAI } = vm;
  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between">
        <label className="text-xs font-medium text-fg-muted flex items-center gap-1.5">
          <Bot className="h-3.5 w-3.5 text-emerald-500 dark:text-emerald-400" />
          <span>1. Guion de locución</span>
        </label>

        <button
          type="button"
          disabled={isGeneratingScript || !scriptPrompt.trim()}
          onClick={handleGenerateScriptWithAI}
          className="flex items-center gap-1.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400 hover:text-emerald-500 dark:hover:text-emerald-300 transition-colors disabled:opacity-40 cursor-pointer"
        >
          <Sparkles className="h-3 w-3" />
          <span>{isGeneratingScript ? 'Redactando…' : 'Generar con IA'}</span>
        </button>
      </div>

      {/* Prompt de entrada para redactar con IA */}
      <input
        type="text"
        value={scriptPrompt}
        onChange={(e) => setScriptPrompt(e.target.value)}
        placeholder="Idea o producto (ej: Serum antiedad de vitamina C)"
        className="w-full rounded-xl bg-surface-2 hover:bg-surface-2/60 border border-line focus:border-accent/60 focus:ring-1 focus:ring-accent/40 px-3.5 py-2 text-xs text-fg placeholder:text-fg-subtle outline-none transition-all"
      />

      {/* Textarea con el guion final que dirá el avatar */}
      <textarea
        rows={3}
        value={scriptText}
        onChange={(e) => setScriptText(e.target.value)}
        placeholder="Escribe o edita el texto exacto que el avatar dirá..."
        className="w-full rounded-xl bg-surface-2 hover:bg-surface-2/60 border border-line focus:border-accent/60 focus:ring-1 focus:ring-accent/40 p-3.5 text-xs text-fg placeholder:text-fg-subtle outline-none transition-all resize-none leading-relaxed"
      />

      <div className="flex justify-between text-[11px] text-fg-subtle tabular-nums">
        <span>
          {usingLocalAudioLength
            ? `Audio local: ${Math.round(localAudioSeconds!)}s · ≈ $${estimatedCostUSD.toFixed(2)}`
            : `Aprox. ~${Math.round(scriptText.split(/\s+/).filter(Boolean).length / 2.5)}s de locución`}
        </span>
        <span>{scriptText.length} caracteres</span>
      </div>
    </div>
  );
}

/** Cabecera del audio con el cambio generar / archivo local. */
function VoiceHeader({ vm }: { vm: AvatarVM }) {
  const { audioMode, setAudioMode, isSyncingVoices, syncVoices } = vm;
  return (
    <div className="flex items-center justify-between">
      <div className="flex items-center gap-2">
        <label className="text-xs font-medium text-fg-muted flex items-center gap-1.5">
          <Music className="h-3.5 w-3.5 text-accent" />
          <span>2. Fuente de Audio (Locución o Archivo Local)</span>
        </label>
        {audioMode === 'generar' && (
          <button
            type="button"
            onClick={syncVoices}
            disabled={isSyncingVoices}
            title="Sincronizar directamente con ElevenLabs y purgar registros fantasma"
            className="flex items-center gap-1 text-[10px] tabular-nums px-2 py-0.5 rounded-lg border border-line bg-surface-2 hover:bg-surface-2 text-fg-muted hover:text-accent transition-colors cursor-pointer"
          >
            <RefreshCw className={`h-2.5 w-2.5 ${isSyncingVoices ? 'animate-spin text-accent' : ''}`} />
            <span>{isSyncingVoices ? 'Sincronizando...' : 'Sincronizar'}</span>
          </button>
        )}
      </div>

      {/* Segmented Switch: generar vs local */}
      <div className="inline-flex p-0.5 rounded-lg bg-surface-2 border border-line text-xs">
        <button
          type="button"
          onClick={() => setAudioMode('generar')}
          className={`flex items-center gap-1.5 px-3 py-1 rounded-md transition-all ${
            audioMode === 'generar'
              ? 'bg-surface text-fg shadow-xs font-medium'
              : 'text-fg-subtle hover:text-fg'
          }`}
        >
          <Mic className="h-3 w-3" />
          <span>ElevenLabs</span>
        </button>
        <button
          type="button"
          onClick={() => setAudioMode('local')}
          className={`flex items-center gap-1.5 px-3 py-1 rounded-md transition-all ${
            audioMode === 'local'
              ? 'bg-surface text-fg shadow-xs font-medium'
              : 'text-fg-subtle hover:text-fg'
          }`}
        >
          <FileAudio className="h-3 w-3" />
          <span>Audio Local MP3</span>
        </button>
      </div>
    </div>
  );
}

/** Audio generado con ElevenLabs: voz, modelo y ajustes. */
function GeneratedVoice({ vm }: { vm: AvatarVM }) {
  const { scriptText, setScriptText, availableVoices, selectedVoiceId, setSelectedVoiceId, selectedModelId, setSelectedModelId, voiceSettings, setVoiceSettings, isElevenLabsConfigured, selectedVoice, customVoiceId, useCustomVoiceId, handleCustomVoiceIdChange, handleToggleCustomVoiceId, isSyncingVoices, setVoiceToDelete, syncVoices } = vm;
  return (
    <div className="space-y-2.5">
      {/* 1. Selector Minimalista de Voces (Menú Desplegable o ID Manual) */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-medium text-fg-muted flex items-center gap-1.5">
            <Mic className="h-3 w-3 text-accent" />
            <span>Voz de Locución:</span>
          </span>

          {/* Botón para alternar / usar ID personalizado */}
          <button
            type="button"
            onClick={() => handleToggleCustomVoiceId(!useCustomVoiceId)}
            className={`flex items-center gap-1 text-[10px] tabular-nums px-2 py-0.5 rounded-lg border transition-all cursor-pointer ${
              useCustomVoiceId
                ? 'bg-accent border-accent text-accent font-semibold shadow-2xs'
                : 'border-line bg-surface-2 hover:bg-surface-2 text-fg-muted hover:text-accent'
            }`}
            title="Forzar un Voice ID específico sin depender de la lista desplegable"
          >
            <KeyRound className="h-2.5 w-2.5 text-accent" />
            <span>{useCustomVoiceId ? '✓ ID Manual Activo' : 'Usar ID Personalizado'}</span>
          </button>
        </div>

        {useCustomVoiceId ? (
          /* Inyección Manual de Voice ID */
          <div className="space-y-2 p-2.5 rounded-xl bg-accent/60 border border-accent/80 animate-in fade-in">
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <input
                  type="text"
                  value={customVoiceId}
                  onChange={(e) => handleCustomVoiceIdChange(e.target.value)}
                  placeholder="Introduce tu voice_id explícito (ej: oio1IiuJQR7FuDyK6NYDno)..."
                  className="w-full rounded-lg bg-surface border border-accent/80 focus:border-accent focus:ring-1 focus:ring-accent/40 px-3 py-1.5 text-xs tabular-nums text-fg placeholder:text-fg-subtle outline-none transition-all"
                />
              </div>
              <button
                type="button"
                onClick={() => handleToggleCustomVoiceId(false)}
                className="px-2.5 py-1.5 rounded-lg border border-line bg-surface text-[11px] tabular-nums text-fg-subtle hover:text-fg transition-colors cursor-pointer shrink-0"
                title="Volver a seleccionar desde el menú desplegable"
              >
                Usar Menú
              </button>
            </div>
            <div className="flex items-center justify-between text-[10px] tabular-nums text-accent px-0.5">
              <span>⚡ Prioridad Alta: Este Voice ID forzará la síntesis ignorando el desplegable.</span>
              {customVoiceId.trim() && (
                <span className="text-emerald-600 dark:text-emerald-400 font-semibold">Guardado localmente ✓</span>
              )}
            </div>
          </div>
        ) : (
          /* Selector Desplegable Estándar */
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <select
                value={selectedVoiceId}
                onChange={(e) => setSelectedVoiceId(e.target.value)}
                className="w-full appearance-none rounded-xl bg-surface-2 hover:bg-surface-2/80 border border-line focus:border-accent/60 focus:ring-1 focus:ring-accent/40 pl-3 pr-8 py-2 text-xs font-medium text-fg outline-none transition-all cursor-pointer"
              >
                {availableVoices.map((voice) => {
                  const isCloned = voice.category === 'configured' || voice.category === 'cloned';
                  return (
                    <option
                      key={voice.id}
                      value={voice.id}
                      className="bg-surface text-fg py-1"
                    >
                      {isCloned ? `⭐ ${voice.name} (Clonada)` : voice.name}
                    </option>
                  );
                })}
              </select>
              <ChevronDown className="absolute right-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-fg-subtle pointer-events-none" />
            </div>

            {/* Botón de borrado si la voz activa es clonada */}
            {selectedVoice && (selectedVoice.category === 'cloned' || selectedVoice.category === 'configured') && (
              <button
                type="button"
                title="Eliminar esta voz clonada de ElevenLabs y almacenamiento local"
                onClick={() => setVoiceToDelete(selectedVoice)}
                className="p-2 rounded-xl border border-line bg-surface-2 hover:bg-rose-500/10 hover:border-rose-500/30 dark:hover:bg-rose-500/20 text-fg-subtle hover:text-rose-600 dark:hover:text-rose-400 transition-colors cursor-pointer shrink-0"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}

            {/* Botón Sincronizar en tiempo real */}
            <button
              type="button"
              onClick={syncVoices}
              disabled={isSyncingVoices}
              title="Sincronizar en tiempo real con ElevenLabs y purgar registros fantasma"
              className="flex items-center gap-1.5 text-xs font-medium px-3 py-2 rounded-xl border border-line bg-surface-2 hover:bg-surface-2 text-fg-muted hover:text-accent transition-colors cursor-pointer shrink-0 disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${isSyncingVoices ? 'animate-spin text-accent' : ''}`} />
              <span className="hidden sm:inline">{isSyncingVoices ? 'Sincronizando...' : 'Sincronizar'}</span>
            </button>
          </div>
        )}

        {/* Subtítulo informativo */}
        <div className="flex items-center justify-between text-[11px] text-fg-subtle px-1">
          {useCustomVoiceId && customVoiceId.trim() ? (
            <span className="tabular-nums text-accent">
              Voice ID Forzado: {customVoiceId.trim()}
            </span>
          ) : selectedVoice ? (
            <span className="truncate">{selectedVoice.style}</span>
          ) : null}

          {useCustomVoiceId && customVoiceId.trim() ? (
            <span className="text-[10px] tabular-nums px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-600 dark:bg-amber-400/20 dark:text-amber-300 font-medium">
              Prioridad Manual Activa
            </span>
          ) : selectedVoice && (selectedVoice.category === 'configured' || selectedVoice.category === 'cloned') ? (
            <span className="text-[10px] tabular-nums px-1.5 py-0.5 rounded bg-accent/10 text-accent font-medium shrink-0 ml-2">
              {selectedVoice.category === 'configured' ? '⭐ Voz Oficial' : '⭐ Clonada'}
            </span>
          ) : null}
        </div>
      </div>

      {/* Modelo de ElevenLabs y sus ajustes (solo los que admite cada modelo) */}
      <div className="pt-2 border-t border-line">
        <VoiceModelPanel
          modelId={selectedModelId}
          onModelChange={setSelectedModelId}
          settings={voiceSettings}
          onSettingsChange={setVoiceSettings}
          text={scriptText}
          onTextChange={setScriptText}
          tool="avatar-studio"
        />
      </div>

      {!isElevenLabsConfigured && (
        <div className="flex items-start gap-2 p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/20 text-amber-700 dark:text-amber-300 text-[11px]">
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
          <p>
            Configura <strong>ELEVENLABS_API_KEY</strong> y tu <strong>ELEVENLABS_VOICE_ID</strong> en tu archivo <code className="px-1 py-0.5 rounded bg-bg/10 tabular-nums">.env.local</code> para activar la locución con tu voz personalizada sin límites.
          </p>
        </div>
      )}
    </div>
  );
}

/** Audio local (MP3 del disco). */
function LocalAudio({ vm }: { vm: AvatarVM }) {
  const { activeProject, localAudioFile, setLocalAudioFile, loadedAudioName, setLoadedAudioName, audioInputRef } = vm;
  return (
    <div>
      <input
        ref={audioInputRef}
        type="file"
        accept=".mp3,.mpeg,.mpga,.wav,audio/mpeg,audio/mp3,audio/wav"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) setLocalAudioFile(file);
        }}
      />

      {localAudioFile ? (
        <div className="flex items-center justify-between p-3 rounded-xl bg-surface-2 border border-line">
          <div className="flex items-center gap-2.5 truncate">
            <FileAudio className="h-4 w-4 text-emerald-500 dark:text-emerald-400 shrink-0" />
            <span className="text-xs font-medium text-fg truncate">
              {localAudioFile.name}
            </span>
            <span className="text-[11px] tabular-nums text-fg-subtle shrink-0">
              ({(localAudioFile.size / (1024 * 1024)).toFixed(2)} MB)
            </span>
          </div>

          <button
            type="button"
            onClick={() => setLocalAudioFile(null)}
            className="text-fg-subtle hover:text-rose-500 dark:hover:text-rose-400 p-1 cursor-pointer"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : loadedAudioName || activeProject?.audioName ? (
        <div className="flex items-center justify-between p-3 rounded-xl bg-surface-2 border border-emerald-500/20">
          <div className="flex items-center gap-2.5 truncate">
            <FileAudio className="h-4 w-4 text-emerald-500 dark:text-emerald-400 shrink-0" />
            <span className="text-xs font-medium text-fg truncate">
              {loadedAudioName || activeProject?.audioName}
            </span>
            <span className="text-[10px] tabular-nums text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 px-1.5 py-0.5 rounded border border-emerald-500/20 shrink-0">
              Restaurado de Disco
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => audioInputRef.current?.click()}
              className="text-[11px] text-fg-muted hover:text-fg px-2 py-1 rounded bg-surface border border-line transition-colors shadow-2xs"
              title="Cambiar archivo por otro"
            >
              Cambiar
            </button>
            <button
              type="button"
              onClick={() => {
                setLoadedAudioName(null);
                setLocalAudioFile(null);
              }}
              className="text-fg-subtle hover:text-rose-500 dark:hover:text-rose-400 p-1 cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      ) : (
        <div
          onClick={() => audioInputRef.current?.click()}
          className="flex items-center justify-center gap-2 p-3.5 rounded-xl border border-dashed border-line-strong hover:border-line-strong bg-surface-2/70 hover:bg-surface-2/60 cursor-pointer text-xs text-fg-muted transition-colors"
        >
          <Upload className="h-4 w-4 text-fg-subtle" />
          <span>Seleccionar archivo .mp3 desde tu disco duro</span>
        </div>
      )}
    </div>
  );
}

/** Módulo 3: botón principal de render (Cloudinary → OpenRouter). */
function RenderBlock({ vm }: { vm: AvatarVM }) {
  const { photoFile, photoPreviewUrl, isRendering, renderPhase, handleRender } = vm;
  return (
    <div className="pt-3 border-t border-line">
      <button
        type="button"
        disabled={isRendering || (!photoFile && !photoPreviewUrl)}
        onClick={handleRender}
        className="btn-primary w-full h-12 px-4 text-sm !justify-between"
      >
        <div className="flex items-center gap-2">
          {isRendering ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Cloud className="h-4 w-4" />
          )}
          <span>
            {isRendering
              ? renderPhase
              : 'Generar video'}
          </span>
        </div>

        <span className="text-[12px] font-medium opacity-75 tabular-nums">
          Avatar IV
        </span>
      </button>
    </div>
  );
}

/** Guardar el proyecto en disco con su recibo. */
function AvatarSaveWidget({ vm }: { vm: AvatarVM }) {
  const { activeProject, setActiveProject, photoFile, photoPreviewUrl, aspectRatio, scriptPrompt, scriptText, audioMode, selectedVoiceId, localAudioFile, loadedAudioName, finalVideoUrl, finalCostUSD, videoDurationReal, finalVideoPath, estimatedCostUSD, cloudinaryImageInfo, cloudinaryAudioInfo } = vm;
  return (
    <SaveProjectWidget
      category="HeyGen"
      projectData={{
        id: activeProject?.id,
        title: activeProject?.title || activeProject?.name || `TalkingPhoto_${new Date().toISOString().slice(0, 10)}`,
        script: scriptText,
        prompt: scriptPrompt,
        imageFile: photoFile,
        imageUrl: cloudinaryImageInfo?.url || (photoPreviewUrl?.startsWith('http') ? photoPreviewUrl : undefined),
        imagePath: activeProject?.imagePath,
        avatarName: photoFile ? photoFile.name : (activeProject?.avatarName || 'Retrato Personal'),
        audioMode,
        voiceId: selectedVoiceId,
        audioFile: localAudioFile,
        audioUrl: cloudinaryAudioInfo?.url || (activeProject?.audioUrl || undefined),
        audioPath: activeProject?.audioPath,
        audioName: localAudioFile ? localAudioFile.name : (loadedAudioName || activeProject?.audioName || undefined),
        ratio: aspectRatio,
        videoUrl: finalVideoUrl || undefined,
        videoPath: finalVideoPath || activeProject?.videoPath || undefined,
        status: finalVideoUrl ? 'rendered' : 'draft',
        finalCostUSD: finalCostUSD ?? undefined,
        videoDurationReal: videoDurationReal ?? undefined,
        estimatedCostUSD: estimatedCostUSD,
        modelUsed: 'heygen/avatar-iv',
        costPerSecondVerified: usePricingStore.getState().getRatePerSecond('heygen/avatar-iv'),
      }}
      onSaved={(savedProj) => {
        setActiveProject(savedProj);
      }}
    />
  );
}

/** Confirmación para borrar una voz clonada en ElevenLabs. */
function DeleteVoiceModal({ vm }: { vm: AvatarVM }) {
  const { voiceToDelete, setVoiceToDelete, isDeletingVoice, handleDeleteVoice } = vm;
  if (!(voiceToDelete)) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-bg/60 backdrop-blur-xs p-4 animate-in fade-in duration-150">
      <div className="w-full max-w-sm rounded-2xl border border-line bg-surface p-5 shadow-2xl space-y-4">
        <div className="flex items-start gap-3">
          <div className="p-2.5 rounded-xl bg-rose-500/10 text-rose-500 dark:text-rose-400 border border-rose-500/20 shrink-0">
            <Trash2 className="h-5 w-5" />
          </div>
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-fg">
              ¿Eliminar Voz de ElevenLabs?
            </h3>
            <p className="text-xs text-fg-subtle leading-relaxed">
              ¿Estás seguro de que deseas eliminar permanentemente la voz{' '}
              <strong className="text-fg">
                &quot;{voiceToDelete.name}&quot;
              </strong>{' '}
              tanto de ElevenLabs como de tu almacenamiento local? Esta acción no se puede deshacer.
            </p>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-line">
          <button
            type="button"
            disabled={isDeletingVoice}
            onClick={() => setVoiceToDelete(null)}
            className="px-3 py-1.5 rounded-lg text-xs font-medium text-fg-muted hover:bg-surface-2 transition-colors cursor-pointer"
          >
            Cancelar
          </button>
          <button
            type="button"
            disabled={isDeletingVoice}
            onClick={handleDeleteVoice}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium transition-colors shadow-xs disabled:opacity-50 cursor-pointer"
          >
            {isDeletingVoice ? (
              <>
                <Loader2 className="h-3 w-3 animate-spin" />
                <span>Eliminando...</span>
              </>
            ) : (
              <>
                <Trash2 className="h-3 w-3" />
                <span>Eliminar Voz</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

export function AvatarWorkspace() {
  const vm = useAvatarWorkspace();
  const { audioMode, motionPrompt, setMotionPrompt, expressiveness, setExpressiveness } = vm;
  return (
    <div className="space-y-4">
      <AvatarBanners vm={vm} />

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* =====================================================================
            COLUMNA IZQUIERDA: EL STUDIO CANVAS / STAGE VISUAL (Lienzo Cinemático)
            ===================================================================== */}
        <div className="lg:col-span-5 space-y-3">
        <CanvasHeader vm={vm} />

        {/* CONTENEDOR PRINCIPAL DEL CANVAS */}
        <AvatarCanvas vm={vm} />
      </div>

      {/* =====================================================================
          COLUMNA DERECHA: EL INSPECTOR DE PRODUCCIÓN (Paso a Paso Modular)
          ===================================================================== */}
      <div className="lg:col-span-7 space-y-4">
        <InspectorBanners vm={vm} />

        <div className="rounded-2xl border border-line bg-surface p-5 space-y-5 shadow-xs">
          {/* =================================================================
              MÓDULO 1: GUION & TEXTO (Google Gemini - Cero Costos / Pool Activo)
              ================================================================= */}
          <ScriptBlock vm={vm} />

          {/* =================================================================
              MÓDULO 2: AUDIO CONDICIONAL (ElevenLabs vs Local MP3)
              ================================================================= */}
          <div className="space-y-3 pt-3 border-t border-line">
            <VoiceHeader vm={vm} />

            {audioMode === 'generar' ? <GeneratedVoice vm={vm} /> : <LocalAudio vm={vm} />}
          </div>

          {/* Movimiento y expresividad de HeyGen Avatar IV */}
          <div className="pt-3 border-t border-line">
            <MotionControls
              motionPrompt={motionPrompt}
              onMotionPromptChange={setMotionPrompt}
              expressiveness={expressiveness}
              onExpressivenessChange={setExpressiveness}
            />
          </div>

          {/* =================================================================
              MÓDULO 3: BOTÓN PRINCIPAL DE RENDERIZADO (Cloudinary -> OpenRouter)
              ================================================================= */}
          <RenderBlock vm={vm} />
        </div>

        <AvatarSaveWidget vm={vm} />
      </div>
    </div>

    <DeleteVoiceModal vm={vm} />
  </div>
  );
}
