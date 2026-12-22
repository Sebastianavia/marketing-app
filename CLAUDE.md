# Lulo Studio (`marketing-app`) — Guía Ejecutiva de Desarrollo

> **Referencia histórica completa:** Todo el detalle por subsistema e historial de decisiones se conserva íntegro en [docs/CLAUDE-REFERENCE.md](docs/CLAUDE-REFERENCE.md). El plan arquitectónico y de optimización vive en [docs/plan-maestro-lulo-studio.md](docs/plan-maestro-lulo-studio.md).

---

## 1. Qué es este proyecto
**Lulo Studio** es una aplicación local en **Next.js 16 (App Router + TypeScript)** orientada a equipos de marketing para crear, editar y publicar contenido de video corto y anuncios:
- **Edición de Video con Claude Code + FFmpeg + HyperFrames** (`frontend/src/lib/editor/`, `frontend/src/components/editor/`)
- **Estilos de Edición reutilizables** (`editing-styles.ts`, `style-extractor.ts`, `EditingStylesPanel.tsx`) — extraen técnica de edición (animaciones, cambios de fondo, cortes, SFX, hooks) preservando siempre colores y fuentes de la marca del cliente.
- **Lotes de videos, Director Mode, Estudio Claude, Avatar Studio, UGC Studio, Voice Studio, Image Studio y Text-to-Video** (`frontend/src/components/tools/`, `frontend/src/components/director-mode/`)
- **Integración con Lulo Feedback (`video-feedback`)** vía bucket compartido **Cloudflare R2 (`video-feedback`)**: videos revisables, `.feedback.json`, `.lulo.json` y documentos compartidos `_lulo/*` (`manual`, `audio`, `marcas`, `estilos-edicion`, `skills`).
- **Backend auxiliar Python** (`backend/`): utilidades FastAPI/CrewAI/HeyGen aisladas.

---

## 2. Comandos esenciales
```bash
# Arrancar app local
cd frontend && npm run dev

# Verificar TypeScript (debe salir en 0 errores)
cd frontend && npx tsc --noEmit

# Diagnóstico de arquitectura (Archify, si está instalado en local)
node .agents/skills/archify/bin/archify.mjs code-analysis check . --config .archify/analysis.config.json --language ts --fail-on error --json
```

- **Rama principal en GitHub:** `master` (`origin/HEAD -> origin/master`). Haz siempre `git pull --rebase origin master` antes de subir cambios.
- **Puertos y datos:** la app corre en `http://localhost:3000`; los datos locales se guardan en `<dataDir>` (`lib/data/data-dir.ts`) y los videos compartidos se sincronizan con R2 (`lib/feedback/r2.ts`).

---

## 3. Reglas de Arquitectura y Seguridad (No negociables)
1. **Aprobación obligatoria de gastos IA:** ninguna herramienta de pago (Runway, Seedance, ElevenLabs, Apimart, Avatar, UGC, Doblaje) se ejecuta sin aprobación explícita del usuario validada por `assertAppUiRequest` (`lib/director/local-guard.ts`).
2. **Aislamiento de agentes Claude Code (`lib/ai/claude-code/agent-runner.ts`):**
   - `ENABLE_TOOL_SEARCH=auto` para carga perezosa de herramientas MCP.
   - `--max-turns` y *circuit breaker* de 3 errores consecutivos iguales para proteger el cupo.
   - System prompt ordenado **estático → semi-estático → dinámico** al final para maximizar el hit rate del Prompt Cache.
   - Para revisión visual usar `hoja_contacto_borrador` / `revisar_borrador_visual` (1 imagen mosaico 4×3) en vez de leer decenas de frames sueltos.
3. **Ruteo de modelos (`config/llm-models.ts`, `lib/ai/orchestrator.ts`):**
   - Edición de video / dirección creativa: **Opus 5.5** por defecto (`CLAUDE_SUBSCRIPTION_MODEL = 'opus'`), manteniendo el resto de ahorros de tokens (lazy-loading MCP, Prompt Caching y Contact Sheet 4×3).
   - Tareas ligeras (`taskTier: 'fast'`): **Gemini Flash ($0)** o **Haiku (`low`)**.
   - OpenRouter Anthropic usa `cacheControl: { type: 'ephemeral' }`.
4. **Dirección de dependencias (verificada por Archify):**
   - `config/` y `types/` → 0 dependencias hacia capas superiores.
   - `lib/` / `services/` → 0 imports hacia `components/` o `app/api/`, y **0 ciclos** entre archivos (`tools-paths.ts`, `audio-metrics.ts`, `batch-hooks.ts`, `quota-store.ts`).
   - `components/` → consumen `app/api/` solo por HTTP (`fetch`), nunca importando handlers.
5. **No dibujar gráficos con Pillow/PIL:** usar el motor de Lulo (`dirigir_edicion` / `kit_grafico`), HyperFrames o FFmpeg.
6. **Compatibilidad con `video-feedback`:** nunca romper el contrato de claves R2 (`<Proyecto>/<video>.mp4`, `.feedback.json`, `.lulo.json`, `_feedback/store.json`, `_lulo/*`).

---

## 4. Mapa rápido de carpetas (`frontend/src/`)
- `app/api/` — Endpoints REST/SSE (`editor/`, `feedback/`, `director/`, `studio/`, `ai/`, `storage/`)
- `config/` — Catálogos de modelos, costos, looks de edición, redes (núcleo compartido sin dependencias salientes)
- `lib/ai/` — `orchestrator.ts`, `gemini-pool.ts`, `openrouter.ts`, `claude-code/` (`agent-runner.ts`, `bridge.ts`, `quota-store.ts`, `creative-direction.ts`)
- `lib/editor/` — Motor de edición (`actions.ts`, `render.ts`, `audio.ts`, `ass.ts`, `batch.ts`, `edit-store.ts`, `editing-styles.ts`, `style-extractor.ts`, `contact-sheet.ts`, `tools/`)
- `lib/feedback/` — R2 (`r2.ts`) y sincronización con Lulo Feedback (`feedback.ts`)
- `lib/director/` y `lib/director-mode/` — Aprobaciones de gasto, producciones y Director Mode
- `services/` — Adaptadores externos (ElevenLabs, Cloudinary, Faceswap/Seedance, HeyGen)
- `components/` — UI (`editor/`, `tools/`, `director-mode/`, `ui/index.ts`)
- `hooks/` — Hooks reutilizables (`useVisibilityInterval`, etc.)
