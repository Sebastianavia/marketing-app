'use client';

import  { useState, useRef, useEffect } from 'react';
import {  type Expressiveness } from '@/components/voice/MotionControls';
import { postOrchestrated } from '@/lib/ai/orchestrator-client';
import {
  DEFAULT_ELEVEN_MODEL,
  DEFAULT_VOICE_SETTINGS,
  type VoiceSettingsState,
} from '@/config/elevenlabs-models';
import { useMiaStore } from '@/store/useMiaStore';
import { useProjectHydration } from '@/store/useProjectHydrationStore';
import { usePricingStore } from '@/store/usePricingStore';
import { useCloudinaryStore } from '@/store/useCloudinaryStore';
import { errorMessage } from '@/lib/errors';

export interface VoiceOption {
  id: string;
  name: string;
  style: string;
  category?: 'configured' | 'cloned' | 'premade';
  isDefault?: boolean;
}

const DEFAULT_ELEVENLABS_VOICES: VoiceOption[] = [
  { id: '21m00Tcm4TlvDq8ikWAM', name: 'Rachel', style: 'Conversacional / Calma', category: 'premade' },
  { id: '2EiwWnXFnvU5JabPnv8n', name: 'Clyde', style: 'Publicitario / Enérgico', category: 'premade' },
  { id: 'AZnzlk1XvdvUeBnXmlld', name: 'Domi', style: 'Narrativa / Juvenil', category: 'premade' },
  { id: 'EXAVITQu4vr4xnSDxMaL', name: 'Bella', style: 'Comercial / Cercana', category: 'premade' },
];

// Error específico de subida a Cloudinary (permite mostrar el toast correcto en la UI)
class CloudinaryUploadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CloudinaryUploadError';
  }
}

const ACTIVE_JOB_KEY = 'lulo_avatar_active_job';

/** Estado y acciones de Avatar Studio (retrato, guion, voz, render y guardado). */
export function useAvatarWorkspace() {
  // Integración de Hidratación de Proyectos Guardados en Disco
  const {
    activeProject,
    mediaWarnings,
    clearActiveProject,
    clearWarnings,
    setActiveProject,
  } = useProjectHydration();

  // Estado de imagen / foto de Retrato
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoPreviewUrl, setPhotoPreviewUrl] = useState<string | null>(null);
  const [aspectRatio, setAspectRatio] = useState<'9:16' | '16:9'>('9:16');

  // Estado del Guion (Google Gemini - Cero Costos)
  const [scriptPrompt, setScriptPrompt] = useState(
    'Presenta un sérum facial con ácido hialurónico destacando resultados en 7 días'
  );
  const [scriptText, setScriptText] = useState(
    'Descubre el poder del ácido hialurónico puro. Con solo dos gotas al día, tu piel lucirá un 40% más hidratada y luminosa en menos de una semana. Pruébalo hoy con envío gratis.'
  );
  const [isGeneratingScript, setIsGeneratingScript] = useState(false);

  // Estado del Audio Condicional: 'generar' (ElevenLabs) vs 'local' (Archivo MP3)
  const [audioMode, setAudioMode] = useState<'generar' | 'local'>('generar');
  const [availableVoices, setAvailableVoices] = useState<VoiceOption[]>(DEFAULT_ELEVENLABS_VOICES);
  const [selectedVoiceId, setSelectedVoiceId] = useState(DEFAULT_ELEVENLABS_VOICES[0].id);
  const [selectedModelId, setSelectedModelId] = useState<string>(DEFAULT_ELEVEN_MODEL);
  const [voiceSettings, setVoiceSettings] = useState<VoiceSettingsState>(DEFAULT_VOICE_SETTINGS);
  const [motionPrompt, setMotionPrompt] = useState('');
  const [expressiveness, setExpressiveness] = useState<Expressiveness>('low');
  const [isElevenLabsConfigured, setIsElevenLabsConfigured] = useState<boolean>(true);
  const [localAudioFile, setLocalAudioFile] = useState<File | null>(null);
  const [loadedAudioName, setLoadedAudioName] = useState<string | null>(null);

  // Voz activa actualmente seleccionada
  const selectedVoice = availableVoices.find((v) => v.id === selectedVoiceId) || availableVoices[0];

  // Estado para inyección manual y forzado de Voice ID explícito
  const [customVoiceId, setCustomVoiceId] = useState<string>('');
  const [useCustomVoiceId, setUseCustomVoiceId] = useState<boolean>(false);

  // Hidratación desde localStorage para persistencia del ID personalizado
  useEffect(() => {
    try {
      const savedCustomId = localStorage.getItem('elevenlabs_custom_voice_id');
      if (savedCustomId) {
        // localStorage solo existe en el cliente: leerlo en el render rompería la hidratación SSR
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setCustomVoiceId(savedCustomId);
      }
      const savedUseCustom = localStorage.getItem('elevenlabs_use_custom_voice_id');
      if (savedUseCustom === 'true') {
        setUseCustomVoiceId(true);
      }
    } catch (e) {
      console.warn('[AvatarWorkspace] Error leyendo custom_voice_id de localStorage:', e);
    }
  }, []);

  const handleCustomVoiceIdChange = (id: string) => {
    setCustomVoiceId(id);
    try {
      localStorage.setItem('elevenlabs_custom_voice_id', id);
    } catch (e) {}
  };

  const handleToggleCustomVoiceId = (enabled: boolean) => {
    setUseCustomVoiceId(enabled);
    try {
      localStorage.setItem('elevenlabs_use_custom_voice_id', String(enabled));
    } catch (e) {}
  };

  // Voice ID efectivo: Si el usuario introdujo un ID manual activo, tiene prioridad máxima
  const isForcingManualVoice = useCustomVoiceId && customVoiceId.trim().length > 0;
  const effectiveVoiceId = isForcingManualVoice ? customVoiceId.trim() : selectedVoiceId;

  // Estados de sincronización y eliminación de voces de ElevenLabs
  const [isSyncingVoices, setIsSyncingVoices] = useState(false);
  const [voiceToDelete, setVoiceToDelete] = useState<VoiceOption | null>(null);
  const [isDeletingVoice, setIsDeletingVoice] = useState(false);
  const [voiceSuccessMsg, setVoiceSuccessMsg] = useState<string | null>(null);

  // Cargar y sincronizar dinámicamente voces de ElevenLabs en tiempo real (purgando registros fantasma)
  // El indicador de sincronización lo enciende syncVoices (botones), no la carga inicial
  const fetchVoices = async (showSyncIndicator = false) => {
    try {
      const res = await fetch(`/api/elevenlabs/voices?t=${Date.now()}`, {
        cache: 'no-store',
        headers: { 'Cache-Control': 'no-cache' },
      });
      const data = await res.json();
      if (Array.isArray(data?.voices) && data.voices.length > 0) {
        setAvailableVoices(data.voices);
        // Validar si la voz actualmente seleccionada sigue existiendo tras la sincronización
        setSelectedVoiceId((prevId) => {
          const exists = data.voices.some((v: VoiceOption) => v.id === prevId);
          if (exists) return prevId;
          return data.configuredVoiceId || data.voices[0]?.id;
        });
      }
      if (typeof data?.isConfigured === 'boolean') {
        setIsElevenLabsConfigured(data.isConfigured);
      }
      if (showSyncIndicator) {
        setVoiceSuccessMsg('Sincronización en tiempo real completada: voces actualizadas y registros fantasma purgados.');
        setTimeout(() => setVoiceSuccessMsg(null), 3500);
      }
    } catch (err) {
      console.warn('[AvatarWorkspace] No se pudieron sincronizar las voces de ElevenLabs:', err);
    } finally {
      if (showSyncIndicator) setIsSyncingVoices(false);
    }
  };

  const syncVoices = () => {
    setIsSyncingVoices(true);
    void fetchVoices(true);
  };

  useEffect(() => {
    const first = setTimeout(() => void fetchVoices(), 0);
    return () => clearTimeout(first);
  }, []);

  const handleDeleteVoice = async () => {
    if (!voiceToDelete) return;
    setIsDeletingVoice(true);
    try {
      const res = await fetch(`/api/elevenlabs/voices/${voiceToDelete.id}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Fallo al eliminar la voz.');
      }

      setVoiceSuccessMsg(`Voz "${voiceToDelete.name}" eliminada de ElevenLabs y almacenamiento local.`);
      setTimeout(() => setVoiceSuccessMsg(null), 4000);
      const deletedId = voiceToDelete.id;
      setVoiceToDelete(null);

      // Si la voz borrada era la que estaba seleccionada, cambiar selección
      if (selectedVoiceId === deletedId) {
        const remaining = availableVoices.filter((v) => v.id !== deletedId);
        if (remaining.length > 0) {
          setSelectedVoiceId(remaining[0].id);
        }
      }

      await fetchVoices();
    } catch (err) {
      setErrorMsg(errorMessage(err, 'Error al eliminar la voz.'));
    } finally {
      setIsDeletingVoice(false);
    }
  };

  // Estado de Renderizado: Cloudinary Upload + OpenRouter Render
  const [isRendering, setIsRendering] = useState(false);
  const [renderProgress, setRenderProgress] = useState(0);
  const [renderPhase, setRenderPhase] = useState('');
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [finalVideoUrl, setFinalVideoUrl] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Facturación y Recibo de Consumo Final
  const [finalCostUSD, setFinalCostUSD] = useState<number | null>(null);
  const [videoDurationReal, setVideoDurationReal] = useState<number | null>(null);
  // Ruta del MP4 guardado automáticamente en la biblioteca (Generados/AAAA-MM)
  const [finalVideoPath, setFinalVideoPath] = useState<string | null>(null);

  // El render corre en el servidor; la vista solo sigue el trabajo. Si se cierra
  // la vista o la app, el trabajo continúa y se retoma al volver (ver efecto de reanudación).
  const followingJobRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      followingJobRef.current = null;
    };
  }, []);

  // Sincronización dinámica de precios al montar el componente
  useEffect(() => {
    usePricingStore.getState().syncPrices();
  }, []);

  // Estimación de costo basada en longitud del guion y tarifa verificada
  const wordCount = scriptText.trim().split(/\s+/).filter(Boolean).length;
  // Con audio local la duración real sale del archivo, no del guion (que puede estar vacío)
  const [localAudioSeconds, setLocalAudioSeconds] = useState<number | null>(null);
  useEffect(() => {
    if (!localAudioFile) return;
    const url = URL.createObjectURL(localAudioFile);
    const probe = new Audio();
    probe.preload = 'metadata';
    probe.onloadedmetadata = () => {
      setLocalAudioSeconds(Number.isFinite(probe.duration) ? probe.duration : null);
      URL.revokeObjectURL(url);
    };
    probe.onerror = () => {
      setLocalAudioSeconds(null);
      URL.revokeObjectURL(url);
    };
    probe.src = url;
    return () => URL.revokeObjectURL(url);
  }, [localAudioFile]);
  const usingLocalAudioLength = audioMode === 'local' && !!localAudioFile && !!localAudioSeconds;
  const estimatedSeconds = usingLocalAudioLength
    ? Math.max(1, Math.ceil(localAudioSeconds!))
    : Math.max(5, Math.ceil(wordCount / 2.3));
  const currentRate = usePricingStore((s) => s.getRatePerSecond('heygen/avatar-iv'));
  const estimatedCostUSD = Number((estimatedSeconds * currentRate).toFixed(2));

  // URLs públicas de activos en Cloudinary
  const [cloudinaryImageInfo, setCloudinaryImageInfo] = useState<{ url: string; id: string } | null>(null);
  const [cloudinaryAudioInfo, setCloudinaryAudioInfo] = useState<{ url: string; id: string } | null>(null);

  // Invalida el caché de Cloudinary para audio si el usuario cambia el guion, la voz, el modelo, parámetros de síntesis, ID manual o el archivo local
  useEffect(() => {
    // Pendiente al dividir AvatarWorkspace: derivar la validez del audio en vez de borrarlo en un efecto
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCloudinaryAudioInfo(null);
  }, [
    scriptText,
    selectedVoiceId,
    selectedModelId,
    audioMode,
    localAudioFile,
    voiceSettings,
    customVoiceId,
    useCustomVoiceId,
  ]);

  // Escucha activa de inyección desde Asistente (Mia)
  const injectedData = useMiaStore((s) => s.injectedData);
  const clearInjectedData = useMiaStore((s) => s.clearInjectedData);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const audioInputRef = useRef<HTMLInputElement>(null);

  // Efecto de Hidratación al Cargar Proyecto desde la Biblioteca
  useEffect(() => {
    if (!activeProject) return;

    // 1. Inyectar Guion exacto guardado en disco
    if (typeof activeProject.script === 'string') {
      // Hidratación única desde la Biblioteca (store externo)
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setScriptText(activeProject.script);
    }
    if (activeProject.prompt) {
      setScriptPrompt(activeProject.prompt);
    }

    // 2. Restaurar relación de aspecto
    if (activeProject.ratio === '16:9' || activeProject.ratio === '9:16') {
      setAspectRatio(activeProject.ratio as '9:16' | '16:9');
    }

    // 3. Restaurar Foto de Retrato
    if (activeProject.imageUrl) {
      setPhotoPreviewUrl(activeProject.imageUrl);
      setCloudinaryImageInfo({ url: activeProject.imageUrl, id: '' });
      setPhotoFile(null);
    } else if (activeProject.imagePath) {
      const localMediaUrl = `/api/projects/media?path=${encodeURIComponent(activeProject.imagePath)}`;
      setPhotoPreviewUrl(localMediaUrl);
      setPhotoFile(null);
    }

    // 4. Restaurar Configuración de Audio
    if (activeProject.audioMode === 'local' || activeProject.audioMode === 'generar') {
      setAudioMode(activeProject.audioMode);
    }
    if (activeProject.voiceId) {
      setSelectedVoiceId(activeProject.voiceId);
    }
    if (activeProject.audioUrl) {
      setCloudinaryAudioInfo({ url: activeProject.audioUrl, id: '' });
    }
    if (activeProject.audioName) {
      setLoadedAudioName(activeProject.audioName);
    }

    // 5. Restaurar Video si ya existía render
    if (activeProject.videoUrl) {
      setFinalVideoUrl(activeProject.videoUrl);
    } else if (activeProject.videoPath) {
      setFinalVideoUrl(`/api/projects/media?path=${encodeURIComponent(activeProject.videoPath)}`);
    }

    // 6. Restaurar Recibo de Costo si existía
    if (activeProject.finalCostUSD !== undefined) {
      setFinalCostUSD(activeProject.finalCostUSD);
    }
    if (activeProject.videoDurationReal !== undefined) {
      setVideoDurationReal(activeProject.videoDurationReal);
    }
  }, [activeProject]);

  useEffect(() => {
    if (injectedData && (injectedData.targetTool === 'avatar-studio' || injectedData.targetTool === 'all')) {
      // Consume un evento único del store de Mia (y lo borra)
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setScriptText(injectedData.content);
      clearInjectedData();
    }
  }, [injectedData, clearInjectedData]);

  const handleOpenProjectFolder = async () => {
    if (!activeProject?.path) return;
    try {
      await fetch('/api/projects/open-folder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: activeProject.path }),
      });
    } catch (err) {
      console.error('Error abriendo carpeta:', err);
    }
  };

  // Manejo de carga de imagen para el Canvas
  const handlePhotoSelect = (file: File) => {
    setPhotoFile(file);
    const objectUrl = URL.createObjectURL(file);
    setPhotoPreviewUrl(objectUrl);
    setFinalVideoUrl(null);
    setErrorMsg(null);
    setCloudinaryImageInfo(null);
  };

  // 1. Módulo de Texto: guion con el orquestador (Gemini gratis o Claude, según Ajustes)
  const handleGenerateScriptWithAI = async () => {
    if (!scriptPrompt.trim()) return;
    setIsGeneratingScript(true);
    setErrorMsg(null);

    try {
      const res = await postOrchestrated('/api/script/generate', { prompt: scriptPrompt, tool: 'avatar-studio' });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || 'No se pudo redactar el guion.');
      }

      const data = await res.json();
      setScriptText(data.script || scriptPrompt);
    } catch (err) {
      setErrorMsg(errorMessage(err, 'Error generando el guion.'));
    } finally {
      setIsGeneratingScript(false);
    }
  };

  // ===========================================================================
  // FLUJO DE RENDERIZADO: CLOUDINARY STORAGE + OPENROUTER (heygen/avatar-iv)
  // ===========================================================================
  const [toast, setToast] = useState<string | null>(null);
  const showToast = (message: string) => {
    setToast(message);
    setTimeout(() => setToast(null), 5000);
  };

  /**
   * Sigue un trabajo de render del servidor hasta que termine.
   * Si la vista se desmonta, deja de consultar (el trabajo sigue en el servidor).
   */
  const followJob = async (jobId: string, startedAtMs: number) => {
    followingJobRef.current = jobId;
    setIsRendering(true);
    const tick = setInterval(() => {
      setElapsedSeconds(Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)));
    }, 1000);

    try {
      while (mountedRef.current && followingJobRef.current === jobId) {
        const res = await fetch(`/api/jobs/${jobId}`, { cache: 'no-store' });
        if (res.status === 404) {
          throw new Error('El trabajo de render ya no existe.');
        }
        if (res.ok) {
          const job = await res.json();
          setRenderPhase(job.phase || 'Generando el video…');

          if (job.status === 'completed' && job.videoUrl) {
            setFinalVideoUrl(job.videoUrl);
            setFinalVideoPath(job.outputPath ?? null);
            setVideoDurationReal(job.durationSec ?? null);
            setFinalCostUSD(typeof job.costUSD === 'number' ? Number(job.costUSD.toFixed(2)) : null);
            setRenderProgress(100);
            setRenderPhase('Video listo y guardado en tu biblioteca');
            setIsRendering(false);
            try {
              localStorage.removeItem(ACTIVE_JOB_KEY);
            } catch {}
            return;
          }

          if (job.status === 'failed') {
            try {
              localStorage.removeItem(ACTIVE_JOB_KEY);
            } catch {}
            throw new Error(`${job.error || 'El render falló en el proveedor.'} Puedes reintentar.`);
          }

          // Avance aproximado mientras el proveedor procesa
          setRenderProgress((prev) => (job.status === 'queued' ? Math.max(prev, 62) : Math.min(Math.max(prev, 70) + 1, 95)));
        }
        await new Promise((resolve) => setTimeout(resolve, 3000));
      }
    } finally {
      clearInterval(tick);
    }
  };

  // Reanudar un render que seguía en curso al cerrar la vista o la app
  useEffect(() => {
    let jobId: string | null = null;
    try {
      jobId = localStorage.getItem(ACTIVE_JOB_KEY);
    } catch {}
    if (!jobId) return;

    (async () => {
      const res = await fetch(`/api/jobs/${jobId}`, { cache: 'no-store' }).catch(() => null);
      if (!res || !res.ok) {
        try {
          localStorage.removeItem(ACTIVE_JOB_KEY);
        } catch {}
        return;
      }
      const job = await res.json();
      if (job.status === 'queued' || job.status === 'processing' || job.status === 'completed') {
        setErrorMsg(null);
        setRenderProgress(job.status === 'completed' ? 100 : 70);
        followJob(job.id, Date.parse(job.createdAt)).catch((err) => {
          setErrorMsg(err.message);
          setIsRendering(false);
        });
      } else {
        try {
          localStorage.removeItem(ACTIVE_JOB_KEY);
        } catch {}
      }
    })();
    // Solo al montar la vista
  }, []);

  const handleRender = async () => {
    // Resolver foto activa (archivo seleccionado o hidratado desde preview / disco / nube)
    let activeImageFile = photoFile;
    if (!activeImageFile && photoPreviewUrl && !cloudinaryImageInfo?.url) {
      try {
        const fetchRes = await fetch(photoPreviewUrl);
        const blob = await fetchRes.blob();
        activeImageFile = new File([blob], activeProject?.avatarName || 'portrait.png', {
          type: blob.type || 'image/png',
        });
      } catch (e) {
        console.warn('No se pudo convertir preview a archivo:', e);
      }
    }

    if (!activeImageFile && !cloudinaryImageInfo?.url) {
      setErrorMsg('Debes tener una foto de retrato en el lienzo para iniciar el render.');
      return;
    }

    // Resolver audio activo para modo local
    let activeLocalAudio = localAudioFile;
    if (audioMode === 'local' && !activeLocalAudio && activeProject?.audioPath && !cloudinaryAudioInfo?.url) {
      try {
        const fetchRes = await fetch(`/api/projects/media?path=${encodeURIComponent(activeProject.audioPath)}`);
        const blob = await fetchRes.blob();
        activeLocalAudio = new File([blob], activeProject.audioName || 'speech.mp3', {
          type: blob.type || 'audio/mpeg',
        });
      } catch (e) {
        console.warn('No se pudo convertir audio de disco a archivo:', e);
      }
    }

    if (audioMode === 'local' && !activeLocalAudio && !cloudinaryAudioInfo?.url) {
      setErrorMsg('En modo local debes seleccionar un archivo .mp3 desde tu disco duro.');
      return;
    }

    if (audioMode === 'generar' && !scriptText.trim()) {
      setErrorMsg('El guion de locución no puede estar vacío.');
      return;
    }

    setIsRendering(true);
    setRenderProgress(5);
    setElapsedSeconds(0);
    setErrorMsg(null);
    setFinalVideoUrl(null);
    setFinalVideoPath(null);
    setFinalCostUSD(null);
    setVideoDurationReal(null);

    const timer = setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);

    try {
      // -----------------------------------------------------------------------
      // PASO 1 & 2: SUBIR ACTIVOS A CLOUDINARY (await secuencial + validación)
      // -----------------------------------------------------------------------
      setRenderPhase('Subiendo activos a Cloudinary...');
      setRenderProgress(15);

      // Sube un Blob a Cloudinary y garantiza devolver una URL https (secure_url)
      const uploadToCloudinary = async (
        blob: Blob,
        type: 'image' | 'audio',
        filename: string
      ): Promise<{ url: string; id: string }> => {
        const formData = new FormData();
        formData.append('file', blob, filename);
        formData.append('type', type);

        const res = await fetch('/api/storage/cloudinary', { method: 'POST', body: formData });
        const data = await res.json().catch(() => ({}));

        const url = typeof data?.publicUrl === 'string' ? data.publicUrl.trim() : '';
        if (!res.ok || !/^https?:\/\//i.test(url)) {
          throw new CloudinaryUploadError(data?.error || `Cloudinary no devolvió una secure_url válida para ${type}.`);
        }
        // Refrescar contador en tiempo real tras la subida
        useCloudinaryStore.getState().fetchCount();
        return { url, id: data.publicId || '' };
      };

      // 2a. Retrato (reutiliza la URL ya subida si existe)
      let publicImageUrl: string = cloudinaryImageInfo?.url || '';
      if (!publicImageUrl) {
        if (!activeImageFile) throw new CloudinaryUploadError('No hay imagen para subir.');
        setRenderPhase('Subiendo foto de retrato a Cloudinary...');
        setRenderProgress(25);
        const img = await uploadToCloudinary(activeImageFile, 'image', activeImageFile.name || 'portrait.png');
        publicImageUrl = img.url;
        setCloudinaryImageInfo(img);
      }

      // 2b. Audio (ElevenLabs o MP3 local); se espera a que termine antes de continuar
      let publicAudioUrl: string = cloudinaryAudioInfo?.url || '';
      if (!publicAudioUrl) {
        let audioBlobToUpload: Blob;
        if (audioMode === 'generar') {
          setRenderPhase('Sintetizando voz neuronal con ElevenLabs...');
          const ttsRes = await fetch('/api/elevenlabs/tts', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              tool: 'avatar-studio',
              text: scriptText.trim(),
              voiceId: effectiveVoiceId,
              language: 'es',
              modelId: selectedModelId,
              // El servidor envía a ElevenLabs solo los ajustes que admite el modelo
              voiceSettings,
            }),
          });

          if (!ttsRes.ok) {
            const errData = await ttsRes.json().catch(() => ({}));
            throw new Error(errData.error || 'Fallo durante la síntesis de audio en ElevenLabs.');
          }

          audioBlobToUpload = await ttsRes.blob();
        } else {
          if (!activeLocalAudio) throw new CloudinaryUploadError('No hay audio para subir.');
          audioBlobToUpload = activeLocalAudio;
        }

        setRenderPhase('Subiendo audio a Cloudinary...');
        setRenderProgress(45);
        const aud = await uploadToCloudinary(audioBlobToUpload, 'audio', 'speech.mp3');
        publicAudioUrl = aud.url;
        setCloudinaryAudioInfo(aud);
      }

      // Guardia final: jamás enviar el payload a OpenRouter con valores vacíos/undefined
      if (!publicImageUrl || !publicAudioUrl) {
        throw new CloudinaryUploadError('Faltan URLs públicas de imagen o audio.');
      }

      // -----------------------------------------------------------------------
      // PASO 3: CREAR EL TRABAJO DE RENDER EN SEGUNDO PLANO
      //         El servidor envía a OpenRouter (heygen/avatar-iv), espera el
      //         resultado, guarda el MP4 en la biblioteca y registra el costo.
      // -----------------------------------------------------------------------
      setRenderPhase('Enviando el trabajo…');
      setRenderProgress(60);

      const jobResponse = await fetch('/api/render-jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tool: 'avatar-studio',
          title: activeProject?.title || activeProject?.name || 'Avatar Studio',
          provider: 'openrouter',
          model: 'heygen/avatar-iv',
          imageUrl: publicImageUrl,
          audioUrl: publicAudioUrl,
          aspectRatio,
          estimatedSeconds,
          motionPrompt: motionPrompt.trim() || undefined,
          expressiveness,
        }),
      });

      const jobData = await jobResponse.json().catch(() => ({}));
      if (!jobResponse.ok || !jobData.jobId) {
        throw new Error(jobData.error || 'No se pudo crear el trabajo de render.');
      }

      try {
        localStorage.setItem(ACTIVE_JOB_KEY, jobData.jobId);
      } catch {
        // Sin localStorage la reanudación no funciona, pero el render sigue en el servidor
      }

      clearInterval(timer);
      await followJob(jobData.jobId, Date.now());
    } catch (err) {
      console.error('[Render Error]:', err);
      if (err instanceof CloudinaryUploadError) {
        showToast('Error al subir archivos multimedia');
        setErrorMsg(`Error al subir archivos a Cloudinary: ${err.message}. Verifica tu conexión y vuelve a intentar.`);
      } else {
        setErrorMsg(errorMessage(err, 'Error durante el proceso de renderizado. Por favor reintenta la operación.'));
      }
      setIsRendering(false);
      clearInterval(timer);
    }
  };
  return {
    activeProject,
    mediaWarnings,
    clearActiveProject,
    clearWarnings,
    setActiveProject,
    photoFile,
    setPhotoFile,
    photoPreviewUrl,
    setPhotoPreviewUrl,
    aspectRatio,
    setAspectRatio,
    scriptPrompt,
    setScriptPrompt,
    scriptText,
    setScriptText,
    isGeneratingScript,
    setIsGeneratingScript,
    audioMode,
    setAudioMode,
    availableVoices,
    setAvailableVoices,
    selectedVoiceId,
    setSelectedVoiceId,
    selectedModelId,
    setSelectedModelId,
    voiceSettings,
    setVoiceSettings,
    motionPrompt,
    setMotionPrompt,
    expressiveness,
    setExpressiveness,
    isElevenLabsConfigured,
    setIsElevenLabsConfigured,
    localAudioFile,
    setLocalAudioFile,
    loadedAudioName,
    setLoadedAudioName,
    selectedVoice,
    customVoiceId,
    setCustomVoiceId,
    useCustomVoiceId,
    setUseCustomVoiceId,
    handleCustomVoiceIdChange,
    handleToggleCustomVoiceId,
    isForcingManualVoice,
    effectiveVoiceId,
    isSyncingVoices,
    setIsSyncingVoices,
    voiceToDelete,
    setVoiceToDelete,
    isDeletingVoice,
    setIsDeletingVoice,
    voiceSuccessMsg,
    setVoiceSuccessMsg,
    fetchVoices,
    syncVoices,
    handleDeleteVoice,
    isRendering,
    setIsRendering,
    renderProgress,
    setRenderProgress,
    renderPhase,
    setRenderPhase,
    elapsedSeconds,
    setElapsedSeconds,
    finalVideoUrl,
    setFinalVideoUrl,
    errorMsg,
    setErrorMsg,
    finalCostUSD,
    setFinalCostUSD,
    videoDurationReal,
    setVideoDurationReal,
    finalVideoPath,
    setFinalVideoPath,
    followingJobRef,
    mountedRef,
    wordCount,
    localAudioSeconds,
    setLocalAudioSeconds,
    usingLocalAudioLength,
    estimatedSeconds,
    currentRate,
    estimatedCostUSD,
    cloudinaryImageInfo,
    setCloudinaryImageInfo,
    cloudinaryAudioInfo,
    setCloudinaryAudioInfo,
    injectedData,
    clearInjectedData,
    fileInputRef,
    audioInputRef,
    handleOpenProjectFolder,
    handlePhotoSelect,
    handleGenerateScriptWithAI,
    toast,
    setToast,
    showToast,
    followJob,
    handleRender,
  };
}

export type AvatarVM = ReturnType<typeof useAvatarWorkspace>;
