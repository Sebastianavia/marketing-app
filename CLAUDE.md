# Lulo Studio (`marketing-app`) — Guía Ejecutiva de Desarrollo

> **Referencia histórica completa:** Todo el detalle por subsistema e historial de decisiones se conserva íntegro en [docs/CLAUDE-REFERENCE.md](docs/CLAUDE-REFERENCE.md). El plan arquitectónico y resultados medidos viven en [docs/plan-maestro-lulo-studio.md](docs/plan-maestro-lulo-studio.md) y [docs/plan-mejora-archify.md](docs/plan-mejora-archify.md).

---

## 1. Qué es este proyecto
**Lulo Studio** es una aplicación local en **Next.js 16 (App Router + TypeScript)** orientada a equipos de marketing para crear, editar y publicar contenido de video corto y anuncios:
- **Edición de Video con Claude Code (Opus 5.5) + FFmpeg + HyperFrames** (`frontend/src/lib/editor/`, `frontend/src/components/editor/`)
- **Sin cortes automáticos al inicio y transcripción opcional** (`lib/editor/analyze.ts`): tras transcribir, las voces de fondo y las tomas repetidas solo se **marcan** (no se corta nada solo) y la IA no aplica cortes; los cortes los decide Claude o la persona. «Transcribir la voz» es una opción al crear una edición o un lote (por defecto sí); los videos sin audio se saltan la transcripción solos (`sinTranscripcion`) y se editan con lo visual usando el video completo.
- **Estilos de Edición reutilizables** (`editing-styles.ts`, `style-extractor.ts`, `EditingStylesPanel.tsx`) — extraen técnica de edición (animaciones, cambios de fondo, cortes, SFX, hooks) vía `yt-dlp` / MP4 + Contact Sheet + Gemini Flash, preservando siempre colores y fuentes de la marca del cliente.
- **Marcas, «Estilos» (perfiles) y «Estilos de edición» con ámbito a elegir** (`ambito: 'local' | 'nube'`, helpers `scopedDocs`/`localDoc`/`assertScope` en `lib/editor/shared-doc.ts`): al crearlos la persona elige **Local** (solo este PC) o **Nube** (R2, compartido con el equipo) y puede moverlos después. Por defecto como antes: marcas y estilos de edición → nube si R2 está configurado; perfiles → local. El estilo creado desde una marca va donde está la marca.
- **Lotes de videos (con selección múltiple *Marcar/Desmarcar todos*), Director Mode, Estudio Claude, Avatar Studio, UGC Studio, Voice Studio, Image Studio, Clonación IA y Text-to-Video (incluyendo Muse Video 2.0 Ext a ~$0.015/s)**.
- **Integración con Lulo Feedback (`video-feedback`)** vía bucket compartido **Cloudflare R2 (`video-feedback`)**: subida con selector de carpeta, compresión inteligente H.264 (`crf 24 + faststart` para >25 MB), `.feedback.json`, `.lulo.json` y documentos compartidos `_lulo/*`. *(Cloudflare D1 permanece desactivado en producción por decisión del equipo; el almacenamiento activo es R2.)*
- **Backend auxiliar Python** (`backend/`): utilidades FastAPI/CrewAI/HeyGen aisladas.

---

## 2. Comandos esenciales
```bash
# Arrancar app local (http://localhost:3000)
cd frontend && npm run dev

# Verificar TypeScript y ESLint (objetivo: 0 errores)
cd frontend && npx tsc --noEmit && npm run lint

# Suite de verificación rápida (11/11 checks + Contact Sheet real FFmpeg)
cd frontend && node scripts/verify-improvements.mjs

# Diagnóstico de arquitectura (Archify, si está instalado en local)
node .agents/skills/archify/bin/archify.mjs code-analysis check . --config .archify/analysis.config.json --language ts --json
```

- **Ramas:** `master` es la rama principal (`origin/HEAD -> origin/master`). Haz siempre `git pull --rebase` antes de subir cambios para convivir sin conflictos con el equipo.
- **Datos locales:** ajustes y registros viven en `<dataDir>` (`%APPDATA%\LuloStudio` en Windows, ver `lib/data/data-dir.ts`); los proyectos generados viven en `basePath` (`settings.json`, configurable desde **Proyectos → ⚙️**).

---

## 3. Reglas de Arquitectura y Seguridad (No negociables)
1. **Aprobación obligatoria de gastos IA:** ninguna herramienta de pago (Runway, Muse, Seedance, ElevenLabs, Apimart, Avatar, UGC, Doblaje) se ejecuta sin aprobación explícita del usuario validada por `assertAppUiRequest` (`lib/director/local-guard.ts`).
   - **Excepción configurada por la persona — aprobación automática del editor** (`lib/editor/auto-approval.ts`): en **Costos** la persona puede fijar un presupuesto diario (y opcionalmente un tope por pedido) con el que los `pedir_aprobacion` de Edición de video y Lotes se aprueban solos (monto + 10 % de margen; el límite diario sigue mandando). Apagada por defecto (0); solo se cambia desde la ventana de la app (`/api/settings/profile`, protegida con `assertAppUiRequest`), nunca desde Claude/MCP. Cada aprobación automática queda marcada (`automatica: true`) y anotada en `<dataDir>/aprobaciones-automaticas.json`. Lo que no cabe sigue esperando a la persona; en Lotes, un gasto que esperaba se aprueba solo en cuanto cabe en el presupuesto (`autoApprovePending` en cada vuelta del planificador). Los lotes sin «gastos de IA» nunca aprueban solos. Director Mode y Estudio Claude no la usan.
2. **Eficiencia y aislamiento de agentes Claude Code (`lib/ai/claude-code/agent-runner.ts`):**
   - `ENABLE_TOOL_SEARCH=auto` para carga perezosa de herramientas MCP, descripciones MCP compactas y catálogos no duplicados.
   - *Circuit breaker* de 3 errores consecutivos iguales para proteger el cupo. **Sin límite de pasos (`--max-turns`) por defecto** (cortaba ediciones completas a la mitad); se puede volver a poner con `CLAUDE_CODE_MAX_TURNS=N`.
   - System prompt deduplicado y ordenado **estático → semi-estático → dinámico** (`creative-direction.ts` + `COMPACT_BASE_RULES_FOR_PROMPT` en `manual.ts` + `claude-agent.ts`) para maximizar hits del Prompt Cache.
   - Registro de costos en sesiones `--resume` reportando el **delta real del turno** (`turnEquivalentCostUSD`).
   - Para revisión visual usar `hoja_contacto_borrador` / `revisar_borrador_visual` (1 imagen mosaico 4×3) en vez de leer decenas de frames sueltos.
3. **Ruteo de modelos (`config/llm-models.ts`, `lib/ai/orchestrator.ts`):**
   - Edición de video / dirección creativa: **Opus 5.5** por defecto (`CLAUDE_SUBSCRIPTION_MODEL = 'opus'`).
   - Tareas ligeras (`taskTier: 'fast'`): **Gemini Flash ($0)** o **Haiku (`low`)**.
   - Video IA económico: **Muse Video 2.0 Ext** (`muse-video-2-ext`, ~\$0.015/s, 720p + audio, `Idempotency-Key`, omitiendo parámetros no soportados `seed`/`width`/`height`/`quality`/`return_last_frame`).
   - OpenRouter Anthropic usa `cacheControl: { type: 'ephemeral' }`.
4. **Dirección de dependencias y complejidad (verificada por Archify):**
   - `config/` y `types/` → 0 dependencias hacia capas superiores.
   - **0 ciclos de importación entre archivos** (`tools-paths.ts`, `audio-metrics.ts`, `batch-hooks.ts`, `quota-store.ts`, `ugc-action-executor.ts`).
   - Módulos MCP particionados (`tools/*`, `bridge/*`, todos <700 líneas) y complejidad máxima global ≤51 (bajada desde 168).
   - `components/` → consumen `app/api/` solo por HTTP (`fetch`), nunca importando handlers.
5. **No dibujar gráficos con Pillow/PIL:** usar el motor de Lulo (`dirigir_edicion` / `kit_grafico`), HyperFrames o FFmpeg.
6. **Compatibilidad con `video-feedback`:** nunca romper el contrato de claves R2 (`<Proyecto>/<video>.mp4`, `.feedback.json`, `.lulo.json`, `_feedback/store.json`, `_lulo/*`).

---

## 4. Mapa rápido de carpetas (`frontend/src/`)
- `app/api/` — 114 endpoints REST/SSE (`editor/`, `feedback/`, `director/`, `studio/`, `ai/`, `storage/`)
- `config/` — Catálogos de modelos (`llm-models.ts`, `broll-models.ts`, `seedance-pricing.ts`, `image-models.ts`, `editor-looks.ts`)
- `lib/ai/` — `orchestrator.ts`, `apimart.ts`, `apimart-video.ts`, `gemini-pool.ts`, `openrouter.ts`, `claude-code/` (`agent-runner.ts`, `bridge.ts`, `quota-store.ts`, `creative-direction.ts`)
- `lib/editor/` — Motor de edición (`actions.ts`, `render.ts`, `audio.ts`, `ass.ts`, `batch.ts`, `edit-store.ts`, `editing-styles.ts`, `style-extractor.ts`, `contact-sheet.ts`, `tools/*`, `bridge/*`)
- `lib/feedback/` — R2 (`r2.ts`) y sincronización con Lulo Feedback (`feedback.ts`)
- `lib/director/` y `lib/director-mode/` — Aprobaciones de gasto, producciones y Director Mode
- `services/` — Adaptadores externos (ElevenLabs, Cloudinary, Faceswap/Seedance/Muse, HeyGen, UGC Studio)
- `store/` — Zustand stores (`useUgcStudioStore.ts`, `ugc-action-executor.ts`, `useNavStore.ts`, `useAuthStore.ts`, `useMiaStore.ts`)
- `components/` — UI (`editor/`, `tools/`, `director-mode/`, `storage/`, `costs/`, `ui/index.ts`)
- `hooks/` — Hooks reutilizables (`useVisibilityInterval`, etc.)
