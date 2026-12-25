# Plan Maestro Integral de Mejora — Lulo Studio (`marketing-app`) + Lulo Feedback (`video-feedback`)

> **Fuentes consolidadas en este plan:**
> 1. **Diagnóstico Completo de Arquitectura Archify v3.4** (árbol completo `frontend/src` + `frontend/mcp` + `backend/` con reglas de capas y diagrama vinculado):
>    - Workbench interactivo en vivo: `http://127.0.0.1:59709` (mientras esté activo `archify start`)
>    - Diagrama de arquitectura offline: [architecture.html](file:///c:/github/marketing-app/.archify/diagnosis-lulo-studio/architecture.html)
>    - Atlas de código offline: [repo.analysis.html](file:///c:/github/marketing-app/.archify/diagnosis-lulo-studio/analysis/repo.analysis.html)
> 2. **Auditoría Técnica y de Optimización de Tokens IA:** [auditoria-optimizacion-lulo-studio.md](file:///C:/Users/sebas/.gemini/antigravity/brain/bbe25ad8-d151-470b-81cf-534fc1ab374b/auditoria-optimizacion-lulo-studio.md)
> 3. **Plan inicial de hallazgos Archify:** [plan-mejora-archify.md](file:///c:/github/marketing-app/docs/plan-mejora-archify.md)
>
> **Regla inviolable de ejecución:** Todas las mejoras son **modulares e incrementales**. No se elimina ni rompe ningún flujo activo (Runway, Seedance, ElevenLabs, HeyGen, Cloudflare R2, Lulo Feedback, Editor con Claude, ni Estilos de Edición).

---

## 1. Fotografía Real del Proyecto Hoy (Línea Base Medida)

| Dimensión | Estado actual medido | Meta tras ejecutar el plan |
|---|---|---|
| **Compilación TypeScript (`tsc --noEmit`)** | 0 errores (`405` archivos TS/JS + `4` Python) | 0 errores en cada sprint |
| **Violaciones de capas (`architecture/boundary`)** | **0 violaciones** (`config`, `domain`, `api`, `ui`) | Mantener en **0** con compuerta automática |
| **Errores estructurales Archify (`error`)** | **2** (`lib ↔ services` [21↔21 imports] y `claude-toolbox ↔ realesrgan`) | **0 errores** |
| **Ciclos diferidos (`warning`)** | **3** (`agent-runner ↔ quota-resume`, `actions ↔ batch`, `audio ↔ voice`) | **0 ciclos** |
| **Monolitos >1,500 líneas** | **2** (`agent-tools.ts` 1,513 L · `studio-bridge.ts` 1,509 L) | **0 archivos >600 L** en motor MCP |
| **Funciones con complejidad extrema (>50)** | **20 funciones** (top: `renderEditInner` **168**, `TextToVideoView` **149**, `AvatarWorkspace` **120**) | Top 10 funciones por debajo de **35** |
| **Herramientas MCP cargadas al arrancar** | **72 herramientas** eager (~22k–35k tokens fijos) | Lazy loading (`ENABLE_TOOL_SEARCH=auto`) + gateway (~2k–4k tokens) |
| **Modelo por defecto en edición/lotes** | **Opus** para todo (incluso copy y tareas simples) | **Sonnet** diario + **Flash/Haiku** ligero + **Opus** bajo demanda (**-55 % a -75 % cupo**) |
| **Visión del borrador (frames)** | 15–40 frames sueltos vía `Read` (~30k–50k tokens) | **1 Contact Sheet 4×3** + QA visual delegado (**-85 % a -90 % tokens visuales**) |
| **Prompt Caching en OpenRouter** | Desactivado + chat aplanado (`messagesToPrompt`) | `cache_control: ephemeral` + historial estructurado (**-70 % a -85 % costo input**) |
| **Polling local y lectura de disco** | **17 `setInterval`** siempre activos + `listEdits()` lee JSONs completos | Pausa automática en segundo plano + `edits-index.json` (**10×–20× más rápido**) |
| **Contexto dev (`CLAUDE.md`)** | **111.5 KB (~27,881 tokens)** | **<12 KB (~3,000 tokens)** |
| **Backend Python (`backend/`)** | 4 archivos · 0 errores · 0 warnings · 1 `info` (complejidad 16) | Mantener limpio y aislado |
| **Almacenamiento R2 (`video-feedback`)** | 10 GB gratis + `_feedback/store.json` + borradores sin comprimir | Compresión opcional `crf 24 + faststart` (**5× más videos**) + D1 listo para activar |

---

## 2. Diagnóstico y Plan por Áreas de la Aplicación

### Área 1 — Inteligencia Artificial, Tokens, Modelos y Prompt Caching
*Objetivo: multiplicar **3×–4×** los videos producidos por ventana de 5 horas y reducir costos API hasta un **75 %** sin bajar calidad creativa.*

1. **Lazy Loading de herramientas MCP + Protección contra bucles (`agent-runner.ts`):**
   - Activar `ENABLE_TOOL_SEARCH: 'auto'` en el entorno del subproceso Claude Code para dejar de cargar las 72 definiciones MCP (~25k–35k tokens) en cada inicio.
   - Añadir `--max-turns` configurable por tipo de trabajo (`35` primer pase, `15` correcciones de Lulo Feedback, `20` modo chat) y un *circuit breaker* que detenga reintentos cuando una herramienta devuelve el mismo error 3 veces seguidas.
   - Desactivar herramientas innecesarias (`WebSearch`, `WebFetch`, skills pesados) cuando la tarea es solo un ajuste puntual de subtítulos o ritmo.
2. **Ruteo inteligente multi-modelo (`config/llm-models.ts` y `lib/ai/orchestrator.ts`):**
   - **Edición diaria, lotes nocturnos y correcciones de Feedback:** **Sonnet 5.5** (`effort: 'medium'` en 1.er pase, `'low'` en retoques de 1–3 notas).
   - **Modo Pro / Flagship (5–10 % de videos):** botón explícito en UI para lanzar con **Opus 5.5** (`medium`/`high`) o escalación manual tras fallo.
   - **Tareas one-shot ligeras** (títulos, captions, clasificación de audio, análisis de estilos en `style-extractor.ts`, JSON cortos): **Gemini Flash (\$0)** o **Haiku 5.5**.
   - **Regla de sesión sticky:** una vez iniciada una sesión `--resume`, no cambiar de modelo en medio del hilo para no invalidar el Prompt Cache.
3. **Deduplicar y ordenar el System Prompt por estabilidad de caché (`creative-direction.ts`, `manual.ts`, `claude-agent.ts`):**
   - Eliminar reglas repetidas 2–3 veces entre `VIRAL_DIRECTION_PRINCIPLES` (21.4 KB) y `baseRulesText()` en `manual.ts` (33.6 KB) → reducir el bloque fijo de ~14k tokens a **~4k–5k tokens**.
   - Ordenar `.sistema.txt` siguiendo estrictamente la jerarquía de caché de Anthropic:
     `[1. Reglas 100 % estáticas] → [2. Top 30 reglas del Manual + Marca + Estilo de Edición] → [3. Datos dinámicos del proyecto al final]`.
4. **Prompt Caching real en OpenRouter (`lib/ai/orchestrator.ts`):**
   - Añadir `cacheControl: { type: 'ephemeral' }` en `providerOptions` para el bloque `system` y prompts largos hacia modelos `anthropic/*`.
   - En `orchestrateChat`, dejar de aplanar conversaciones con `messagesToPrompt()` cuando se usa API y enviar el arreglo `messages` nativo con punto de caché en el penúltimo turno.
5. **Visión eficiente por Contact Sheet + QA visual delegado:**
   - Crear herramienta `hoja_contacto_borrador`: FFmpeg genera **1 sola imagen mosaico 4×3** (`1024×1280`) con el timestamp `[00:04]` quemado en cada celda (~1,500 tokens totales frente a ~35,000 de leer 25 frames sueltos).
   - Crear herramienta `revisar_borrador_visual`: envía el Contact Sheet a **Gemini Flash (\$0)** o **Haiku** y devuelve a Claude solo un JSON conciso con defectos detectados (`[{ t, problema }]`), evitando que las imágenes queden pegadas en el historial `--resume`.

---

### Área 2 — Arquitectura, Acoplamiento y Salud Estructural (Hallazgos Archify)
*Objetivo: bajar de **2 errores y 3 ciclos diferidos** a **0 errores y 0 ciclos**, y dividir los monolitos >1,500 líneas.*

1. **Eliminar Error #1 (`coupling/import-cycle` en archivo):**
   - **Problema:** `lib/editor/claude-toolbox.ts:2` ↔ `lib/editor/realesrgan.ts:7`.
   - **Solución:** extraer `toolsRoot()` y utilidades puras de rutas a `frontend/src/lib/editor/tools-paths.ts`. Ambos archivos importan desde `tools-paths.ts`.
2. **Eliminar Error #2 (`coupling/cycle` a nivel de paquete · 21↔21 imports):**
   - **Problema:** `frontend/src/lib` y `frontend/src/services` se importan mutuamente (21 imports en cada dirección) porque `lib/` mezcla utilidades base (`errors.ts`, `storage/*`, `video/ffmpeg.ts`) con orquestadores de negocio (`director-mode/generation.ts`, `director/production-jobs.ts`) que consumen servicios externos (`elevenlabs.service.ts`, `cloudinary.service.ts`).
   - **Solución arquitectónica limpia:**
     - Definir frontera clara de 3 niveles dentro del backend Next.js:
       1. **`lib/core/` (o `shared/`):** `errors.ts`, `storage/*`, `video/ffmpeg.ts`, helpers puros — **0 imports hacia `services/`**.
       2. **`services/`:** adaptadores externos (ElevenLabs, Cloudinary, Faceswap, HeyGen, R2) — solo importan `config/`, `types/` y `lib/core/`.
       3. **`lib/editor/`, `lib/director/`, `lib/director-mode/`, `lib/generation/`:** casos de uso — importan `services/` y `lib/core/`, nunca al revés.
     - Actualizar `.archify/analysis.config.json` para vigilar esa nueva capa `core` vs `services` vs `domain` automáticamente.
3. **Eliminar los 3 ciclos diferidos (`warning`):**
   - `lib/editor/audio.ts` ↔ `voice.ts` → extraer `lib/editor/audio-metrics.ts`.
   - `lib/editor/actions.ts` ↔ `batch.ts` → extraer tipos/helpers de encolado en `lib/editor/batch-types.ts` o inyectar callback de ejecución.
   - `lib/ai/claude-code/agent-runner.ts` ↔ `quota-resume.ts` (5 archivos) → separar estado/persistencia de cuota en un módulo hoja `quota-store.ts`.
4. **Particionar los 2 monolitos MCP (`coupling/concentration`, >1,500 líneas cada uno):**
   - **`lib/editor/agent-tools.ts` (1,513 L → 6 módulos de ~200–300 L en `lib/editor/tools/`):**
     - `tools/edit-state.ts` (`ver_edicion`, `cambiar_guion`, `cambiar_perfil`, `dirigir_edicion`)
     - `tools/render.ts` (`renderizar`, `esperar_render`, `publicar_borrador`, `hoja_contacto_borrador`, `revisar_borrador_visual`)
     - `tools/media.ts` (`biblioteca_audio`, `beats_musica`, `pista_persona`, `kit_grafico`)
     - `tools/learning.ts` (`ver_manual`, `aprender_del_feedback`, `guardar_skill`, `ver_estilos_edicion`, `mejorar_estilo_edicion`)
     - `tools/feedback.ts` (`ver_feedback`, `tomar_feedback`, `responder_feedback`)
     - `tools/index.ts` (ensamblador del servidor MCP)
   - **`lib/editor/studio-bridge.ts` (1,509 L → módulos por dominio + carga bajo demanda):**
     - Separar `bridge-image.ts`, `bridge-video.ts`, `bridge-avatar.ts`, `bridge-voice.ts` y exponer un único *gateway* en el editor para no inyectar 21 esquemas pesados cuando solo se edita un reel.
5. **Estandarizar puntos de entrada (`components/ui/index.ts` y barrels opcionales):**
   - Resolver `coupling/internal-leak` en `components/ui` y documentar si las importaciones profundas en `lib/` y `components/` son convención deliberada (para silenciar ruido en Archify sin perder visibilidad de errores reales).

---

### Área 3 — Motor de Edición de Video, FFmpeg, HyperFrames y Estilos de Edición
*Objetivo: reducir el riesgo de bugs al tocar render/audio/subtítulos y consolidar el aprendizaje de estilos.*

1. **Descomponer los 5 núcleos más complejos del motor (`lib/editor/`):**
   - `renderEditInner` en [render.ts](file:///c:/github/marketing-app/frontend/src/lib/editor/render.ts) (**complejidad 168**, 473 L) → separar en 4 etapas puras y testeables: `prepareAssets`, `buildVideoFilterGraph`, `buildAudioMix`, `finalizeOutput`.
   - `stepBatch` en [batch.ts](file:///c:/github/marketing-app/frontend/src/lib/editor/batch.ts) (**83**) → reemplazar el `switch`/árbol de `if` por una tabla de handlers por estado (`pending`, `editing`, `waiting_approval`, `failed`, `done`).
   - `buildFinalAudio` en [audio.ts](file:///c:/github/marketing-app/frontend/src/lib/editor/audio.ts) (**68**) → pipeline modular: limpieza de voz → SFX → música con ducking → normalización LUFS.
   - `buildAss` en [ass.ts](file:///c:/github/marketing-app/frontend/src/lib/editor/ass.ts) (**66**) → separar generador de estilos ASS, animaciones palabra por palabra y posicionamiento inteligente respecto al rostro.
   - `analyzeRhythm` en [direction.ts](file:///c:/github/marketing-app/frontend/src/lib/editor/direction.ts) (**66**) → validadores independientes componibles por regla de ritmo.
   - `runTurn` en [agent-runner.ts](file:///c:/github/marketing-app/frontend/src/lib/ai/claude-code/agent-runner.ts) (**56**) → separar `prepareTurnContext`, `executeTurnProcess` y `handleTurnOutcome`.
2. **Consolidar el módulo *Estilos de Edición* (ya limpio con 0 hallazgos en Archify):**
   - Rutear el análisis multimodal en [style-extractor.ts](file:///c:/github/marketing-app/frontend/src/lib/editor/style-extractor.ts) explícitamente hacia **Gemini Flash (\$0)** (o hoja de contacto 4×2) para no gastar cupo de Opus al extraer estilos.
   - Instalar `yt-dlp` en Windows (`winget install yt-dlp.yt-dlp`) para habilitar extracción directa desde enlaces de Instagram Reels, TikTok y YouTube Shorts (actualmente soporta archivos locales y MP4 directos).
   - Añadir un pequeño indicador en la tarjeta del estilo mostrando cuántas veces se aplicó y el último aprendizaje registrado por Claude (`mejorar_estilo_edicion`).

---

### Área 4 — UI/UX, Herramientas IA, Director Mode y Rendimiento Frontend
*Objetivo: pantallas más ágiles, menor consumo de CPU/disco local y componentes fáciles de mantener.*

1. **Rendimiento de red local y disco (ganancia inmediata en fluidez):**
   - **Índice ligero `edits-index.json` en [edit-store.ts](file:///c:/github/marketing-app/frontend/src/lib/editor/edit-store.ts):** guardar solo metadatos de listado (`EditSummary`) para que `GET /api/editor/projects` no parsee JSONs con transcripciones completas e historiales de chat cada 2.5 s (**10×–20× más rápido**).
   - **Hook `useVisibilityInterval(fn, ms)`:** reemplazar los **17 `setInterval`** actuales (`EditDetail`, `VideoEditorView`, `BatchesPanel`, `TodaySpend`, `CostsView`, etc.) para pausar automáticamente el polling cuando `document.hidden === true` y refrescar inmediatamente al volver a la pestaña.
   - Migrar progresivamente el progreso de render y lotes de polling a **SSE** (mismo patrón ya probado en el chat de Claude).
2. **Dividir las 3 vistas monolíticas de herramientas (`components/tools/`):**
   - [TextToVideoView.tsx](file:///c:/github/marketing-app/frontend/src/components/tools/TextToVideoView.tsx) (**complejidad 149**, 1,030 L) → hook `useTextToVideo` + subcomponentes por etapa (prompt/referencias, parámetros, cola/preview).
   - [AvatarWorkspace.tsx](file:///c:/github/marketing-app/frontend/src/components/tools/AvatarWorkspace.tsx) (**complejidad 120**, 1,421 L) → `AvatarLibrary`, `AvatarGeneratorForm`, `AvatarPreviewPanel` + hook de jobs.
   - [UgcGeneratorView.tsx](file:///c:/github/marketing-app/frontend/src/components/tools/UgcGeneratorView.tsx) (**complejidad 95**, 496 L) + `executeActions` en [useUgcStudioStore.ts](file:///c:/github/marketing-app/frontend/src/store/useUgcStudioStore.ts) (**70**) → extraer ejecutores de acciones a un mapa tipado fuera del store Zustand.
   - [ImageStudioView.tsx](file:///c:/github/marketing-app/frontend/src/components/tools/ImageStudioView.tsx) (**57**) y [generateImages](file:///c:/github/marketing-app/frontend/src/lib/generation/image.ts) (**66**) → separar galería/formulario y estrategias por proveedor.
   - `validateAndBuildSeedancePayload` en [faceswap.service.ts](file:///c:/github/marketing-app/frontend/src/services/faceswap.service.ts) (**55**) → reemplazar validaciones imperativas por esquema **Zod** declarativo.
3. **Simplificar Director Mode (`components/director-mode/` y `lib/director-mode/`):**
   - `planChatAction` (**72**), `ProductionBar` (**65**), `buildGraph` (**64**), `DirectorNodeView` (**52**) y `DirectorStudio` (**51**) → separar clasificación de intención, renderers por tipo de nodo y hook de sesión.
4. **Mejorar paneles densos del editor (`components/editor/`):**
   - [AudioLibraryPanel.tsx](file:///c:/github/marketing-app/frontend/src/components/editor/AudioLibraryPanel.tsx) (**64**) y `NewBatch` en [BatchesPanel.tsx](file:///c:/github/marketing-app/frontend/src/components/editor/BatchesPanel.tsx) (**51**) → separar barra de filtros, reproductor y modal de alta.
   - Añadir selector visible de **«Modelo / Modo»** (*Rápido · Sonnet* vs *Pro · Opus*) en `NewEdit` y `BatchesPanel` con estimación orientativa de cupo.

---

### Área 5 — Ecosistema Lulo Feedback (`video-feedback`) y Almacenamiento Híbrido R2 + Drive
*Objetivo: multiplicar la capacidad de los 10 GB gratuitos de R2 y hacer el flujo de despliegue y revisión a prueba de fallos.*

1. **Compresión inteligente previa a subir borradores a R2 (`marketing-app` → `video-feedback`):**
   - Añadir opción (activada por defecto para borradores de revisión) que re-codifica rápido a H.264 `crf 24` + `-movflags +faststart` antes de subir a R2: reduce un borrador de 80–150 MB a **12–25 MB** (**5× más videos en los 10 GB gratis** y reproducción instantánea en móvil sin afectar el master local).
2. **Activar Cloudflare D1 en `video-feedback` cuando crezca el volumen:**
   - Ya existe la migración [0001_init.sql](file:///C:/github/video-feedback/migrations/0001_init.sql) y el adaptador dual en `functions/_lib/store.js`. Al enlazar D1 (`DB`) en Cloudflare Pages se elimina el escaneo repetido de objetos R2 en `GET /api/workspace` y la contención de escritura en `_feedback/store.json`.
3. **Automatizar despliegue de `video-feedback`:**
   - Hoy Cloudflare Pages (`video-feedback-b07.pages.dev`) está en modo *Direct Upload* (cada `git push` exige `npx wrangler pages deploy --branch main`). Conectar el repo GitHub o añadir un GitHub Action con `cloudflare/wrangler-action` garantiza que `main` y producción estén siempre sincronizados.
4. **Flujo de archivo en Google Drive:**
   - Documentar/preconfigurar URL base de carpetas de Google Drive por marca en `video-feedback` (ej. un botón directo «Abrir carpeta Drive de esta marca») para que *«Archivar en Drive y liberar R2»* tome 2 clics.

---

### Área 6 — Backend Python (`backend/`), Documentación de Agentes y Gobernanza Continua
*Objetivo: mantener la salud del repo a largo plazo y ahorrar tokens también durante el desarrollo.*

1. **Aligerar `CLAUDE.md` (111.5 KB → <12 KB):**
   - Mover el histórico largo y especificaciones detalladas de subsistemas a `docs/arquitectura/` y dejar en `CLAUDE.md` solo la guía ejecutiva, convenciones, mapa de carpetas y comandos críticos → ahorra **~25,000 tokens** cada vez que se abre una sesión de desarrollo.
2. **Higiene Git y `.gitignore`:**
   - Añadir `.archify/` a `.gitignore` (evita subir ~15–20 MB de reportes locales generados).
   - Mantener la disciplina de rama en `marketing-app`: la rama activa es **`master`** (hacer siempre `git pull --rebase origin master` antes de subir cambios para convivir sin conflictos con el equipo).
3. **Compuerta de calidad con Archify + Tests mínimos críticos:**
   - Guardar `.archify/diagnosis-lulo-studio/baseline.json` tras cerrar Fase 0 y correr periódicamente:
     ```powershell
     node .agents/skills/archify/bin/archify.mjs code-analysis check c:\github\marketing-app --config .archify\analysis.config.json --language ts --fail-on error --json
     ```
   - Añadir pruebas unitarias ligeras (Node test runner / Vitest) para las funciones críticas que vamos a refactorizar en Fase 2 (`render.ts`, `batch.ts`, `audio.ts`, `ass.ts`, `editing-styles.ts`) **antes** de dividirlas.
4. **Backend Python (`backend/`):**
   - Ya está sano (0 errores, 0 warnings en 4 archivos). Mantenerlo desacoplado; únicamente extraer helpers en `generate_script_gemini` (`talking_photo_pipeline.py:102`, complejidad 16) si se vuelve a editar ese flujo.

---

## 3. Hoja de Ruta Ejecutiva (5 Fases Ordenadas por Impacto / Riesgo)

| Fase | Nombre | Alcance exacto | Tiempo est. | Riesgo | Impacto medible |
|---|---|---|---:|---|---|
| **Fase 0** | **Cero Errores Archify + Higiene** | Romper `claude-toolbox ↔ realesrgan` (`tools-paths.ts`), romper los 3 ciclos diferidos (`audio-metrics.ts`, `batch-types.ts`, `quota-store.ts`), crear `components/ui/index.ts`, añadir `.archify/` a `.gitignore` y sincronizar *Estilos de Edición* a `master`. | ~1–1.5 h | Muy bajo | De 2 errores y 3 ciclos diferidos → **1 error restante** (el de `lib ↔ services`) y repo listo para push limpio |
| **Fase 1** | **Shock de Ahorro de Tokens (P0)** | `ENABLE_TOOL_SEARCH=auto` + `--max-turns` + circuit breaker en `agent-runner.ts`; ruteo **Sonnet / Flash / Haiku / Opus**; Contact Sheet 4×3 + QA visual delegado; deduplicar y ordenar System Prompt; `cacheControl: ephemeral` en OpenRouter; `CLAUDE.md` <12 KB. | Medio día | Bajo | **-55 % a -75 % consumo de tokens/cupo**; **3×–4×** más videos por ventana de 5 h |
| **Fase 2** | **Desacoplamiento Estructural (`lib ↔ services` + MCP)** | Particionar `agent-tools.ts` (1,513 L) y `studio-bridge.ts` (1,509 L) bajo `lib/editor/tools/`; separar `lib/core/` de orquestadores para eliminar el ciclo 21↔21 `lib ↔ services` y llegar a **0 errores Archify**. | 1 día | Medio | **0 errores Archify**, **0 monolitos >1,500 L**, HMR y lectura IA mucho más rápidos |
| **Fase 3** | **Motor de Video + Rendimiento Local** | Índice `edits-index.json` + hook `useVisibilityInterval` (17 timers); refactor modular con tests de `renderEditInner` (168), `stepBatch` (83), `buildFinalAudio` (68), `buildAss` (66), `analyzeRhythm` (66) y `runTurn` (56). | 1–2 días | Medio | Listado **10×–20× más rápido**, 0 polling ocioso, motor testeable sin regresiones |
| **Fase 4** | **Vistas IA, Director Mode y R2/D1** | Descomponer `TextToVideoView` (149), `AvatarWorkspace` (120), `UgcGeneratorView` (95), `useUgcStudioStore` (70) y Director Mode; compresión H.264 `crf 24 + faststart` al subir a Feedback; activar Cloudflare D1 + auto-deploy en `video-feedback`; instalar `yt-dlp`. | 2 días | Medio | Complejidad top <35 en toda la app; **5× más capacidad en R2 gratis**; Links IG/TikTok activos |

---

## 4. Criterios de Éxito (Verificables al Cerrar Cada Fase)

- [x] **Fase 0:** `npx tsc --noEmit` = 0 errores; `claude-toolbox ↔ realesrgan` y los 3 ciclos diferidos eliminados (`0` ciclos entre archivos en Archify); `.archify/` en `.gitignore`.
- [x] **Fase 1:** En edición real con **Opus 5.5** (`video 1 miguel opus`, 71 s), el consumo cayó **-66 %** (de 6.95M → 2.37M tokens) y **-90 %** en ajustes `--resume` (4.90M → 0.49M); `.sistema.txt` bajó de 68 KB → 43 KB; extracción de estilos usa Contact Sheet + Gemini Flash; OpenRouter usa `cacheControl: ephemeral`; `CLAUDE.md` < 6 KB; modos *Libre*, *Manual* y *Automático* intactos.
- [x] **Fase 2:** Monolitos MCP particionados (`agent-tools.ts`, `studio-bridge.ts`, `tools/*`, `bridge/*`, todos <700 líneas) y 0 ciclos de importación entre archivos. *(Único aviso restante a nivel carpeta: `lib ↔ services`, pospuesto deliberadamente para no mover ~40 archivos sin impacto en runtime).*
- [x] **Fase 3:** `renderEditInner` (168→20), `stepBatch` (83→<25), `buildAss` (66→17), `analyzeRhythm` (66→16) y `runTurn` (61→<25) refactorizados; `_edits-index.json` y `useVisibilityInterval` activos en 9 componentes.
- [x] **Fase 4:** `TextToVideoView`, `AvatarWorkspace`, `UgcGeneratorView`, `useUgcStudioStore` (`ugc-action-executor.ts`), `AudioLibraryPanel` y `ImageStudioView` refactorizados (complejidad máxima global bajada de **168 → 51**); compresión inteligente R2 (`crf 24 + faststart` para >25 MB) activa; `yt-dlp 2026.12.12` verificado; **Muse Video 2.0 Ext** integrado (~$0.015/s).

---

## 5. Resumen de Resultados Medidos (Diciembre 2026)

| Indicador | Antes | Después | Verificación |
|---|---:|---:|---|
| TypeScript (`tsc --noEmit`) | — | **0 errores** | `cd frontend && npx tsc --noEmit` |
| ESLint global (`npm run lint`) | 3 errores hooks | **0 errores** | `cd frontend && npm run lint` |
| Suite de verificación automática | — | **11/11 PASS** | `node scripts/verify-improvements.mjs` |
| Ciclos de importación entre archivos | 4 (1 eager + 3 diferidos) | **0 ciclos** | Archify (424 archivos) |
| Complejidad ciclomática máxima | **168** (`renderEditInner`) | **51** *(ninguna función ≥ 52)* | Archify (424 archivos) |
| Tamaño `CLAUDE.md` | 111.5 KB | **~5.8 KB** | Referencia íntegra en `docs/CLAUDE-REFERENCE.md` |
| Tamaño `.sistema.txt` (prompt Opus) | 68.1 KB | **43.3 KB** (*-36 %*) | Medido en edición real |
| Tokens totales en reel 71 s (Opus 5.5) | **6.95M tokens** | **2.37M tokens** (*-66 %*) | Medido en `usage/2026-12.jsonl` |
| Tokens en ajuste `--resume` | **4.90M tokens** | **0.49M tokens** (*-90 %*) | Con delta real de costo por turno |
| Costo de video IA más económico | $0.37/s (Seedance 2.0) | **~$0.015/s** (Muse Video 2.0 Ext) | 25× más barato, 720p + audio |

### Decisiones operativas registradas
- **Modelo por defecto del editor:** Se mantiene **Claude Opus 5.5** (`CLAUDE_SUBSCRIPTION_MODEL = 'opus'`) por calidad creativa superior, combinado con todos los ahorros de tokens (Prompt Caching, deduplicación, lazy-loading MCP y Contact Sheet 4×3).
- **Almacenamiento en `video-feedback`:** Se mantiene **Cloudflare R2 (`_feedback/store.json`)** en producción. La activación de **Cloudflare D1** queda en pausa por decisión del equipo para no arriesgar datos actuales ni migraciones innecesarias mientras R2 responde con margen.
- **Lotes de videos:** Añadidos controles de selección rápida (**Marcar todos / Desmarcar todos** + contador) en `BatchesPanel.tsx`.
