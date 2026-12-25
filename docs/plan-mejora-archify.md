# Plan Maestro de Mejora Arquitectónica y Optimización — Lulo Studio (`marketing-app`)

> **Generado a partir de:** Archify v3.4 (`code-analysis` + diagrama interactivo de arquitectura) sobre `frontend/src` (commit base `7f0c0ab` + módulo *Estilos de Edición*).
>
> - **Diagrama interactivo de arquitectura:** `.archify/diagnosis-lulo-studio/architecture.html`
> - **Atlas y diagnóstico vinculado al diagrama (offline):** `.archify/diagnosis-lulo-studio/analysis/repo.analysis.html`
> - **Configuración de capas y exclusiones:** `.archify/analysis.config.json`

---

## 1. Resumen Ejecutivo: ¿Cómo está el proyecto hoy?

Archify analizó estáticamente los **404 archivos TypeScript** de `frontend/src` con el parser oficial `typescript@5.9.3`:

| Indicador | Resultado medido | Lectura rápida |
|---|---|---|
| Archivos TypeScript/JS analizados (`frontend/src` + `frontend/mcp`) | **405** (+ 4 Python en `backend/`) | Cobertura completa sin errores de parseo |
| Errores de sintaxis / parseo | **0** | El código compila limpio (`tsc --noEmit` = 0 errores) |
| **Violaciones de capas (`architecture/boundary`)** | **0** | 4 capas verificadas (`config`, `domain`, `api`, `ui`) con 3 reglas en verde |
| **Errores arquitectónicos (`error`)** | **2** | 1 ciclo de paquetes (`lib ↔ services`) + 1 ciclo de archivos (`claude-toolbox.ts ↔ realesrgan.ts`) |
| **Advertencias (`warning`)** | **125** | 117 funciones complejas, 5 concentraciones (`agent-tools.ts`, `studio-bridge.ts`, `lib`, `services`, `types`) y 3 ciclos diferidos |
| **Informativos (`info`)** | **127** | 120 funciones de complejidad media-alta, 6 sin barrel `index.ts` y 1 núcleo compartido saludable (`config`) |
| **Backend Python (`backend/`)** | **0 errores / 0 warnings** | 4 archivos analizados; solo 1 `info` (`generate_script_gemini`, complejidad 16) |
| **Módulo nuevo *Estilos de Edición*** | **0 hallazgos** | `editing-styles.ts`, `style-extractor.ts`, `EditingStylesPanel.tsx` y `EditingStyleSelector.tsx` salieron limpios |

### Diagnóstico en una frase
El proyecto **funciona y es rico en capacidades**, pero creció acumulando lógica en **archivos monolíticos (>1,000–1,500 líneas)** y **funciones gigantes (complejidad 68–168)**, especialmente en el motor de edición y las vistas de herramientas IA. Esto produce 3 efectos reales en el día a día:
1. **Riesgo de regresiones** cada vez que se toca el render, lotes o herramientas de Claude.
2. **Consumo excesivo de tokens y cupo de Claude** (los 2 archivos de herramientas MCP superan las 1,500 líneas cada uno y cargan 72 herramientas de golpe en cada sesión).
3. **Mantenimiento más lento** tanto para desarrolladores como para agentes IA.

---

## 2. Qué significa cada tipo de hallazgo que reportó Archify

| Regla de Archify | Qué significa en palabras simples | Por qué importa en Lulo Studio |
|---|---|---|
| `coupling/import-cycle` (**Error / Warning**) | El archivo A importa al archivo B, y B vuelve a importar a A. | En Node/Next.js puede provocar valores `undefined` al arrancar si cambia el orden de carga de módulos o en builds de producción/Turbopack. |
| `coupling/concentration` (**Warning**) | Un solo archivo supera las **1,500 líneas**. | Mezcla demasiadas responsabilidades. En `agent-tools.ts` y `studio-bridge.ts`, además dispara el tamaño del manifiesto MCP (más tokens en cada turno). |
| `complexity/function` (**Warning / Info**) | Una función tiene demasiados `if`, `switch`, ternarios y bucles (**complejidad ciclomática > 25**). | Arriba de 50 ya es muy difícil de razonar o probar sin romper otro flujo; en el proyecto hay 3 funciones arriba de **120** (máximo: **168**). |
| `coupling/internal-leak` (**Info**) | Varios módulos importan archivos sueltos de una carpeta UI sin punto de entrada (`index.ts`). | Menor; se resuelve en 2 minutos creando un barrel `components/ui/index.ts`. |

---

## 3. Mapa de Calor: Dónde se concentran los 242 hallazgos

| Módulo / Carpeta | Errores | Warnings | Info | Diagnóstico |
|---|---|---|---|---|
| **`lib/editor`** | 0 *(+1 ciclo en raíz)* | **31** | **35** | Mayor concentración del repo: motor de render, lotes, audio, subtítulos ASS y 72 herramientas MCP |
| **`components/director-mode`** | 0 | **16** | **11** | Lienzo visual, barra de producción y nodos con mucha lógica de estado mezclada en JSX |
| **`components/editor`** | 0 | **15** | **9** | Pantallas densas (`EditDetail`, `BatchesPanel`, `AudioLibraryPanel`, `ProfilesPanel`) |
| **`components/tools`** | 0 | **10** | **9** | Vistas monolíticas (`AvatarWorkspace` 1,421 L, `TextToVideoView` 1,030 L, `UgcGeneratorView` 496 L) |
| **`lib/ai`** | 0 | **9** | **4** | `agent-runner.ts` (`runTurn`), `orchestrator.ts` y `apimart.ts` |
| **`app/api`** | 0 | **7** | **10** | Algunas rutas API hacen validación + lógica de negocio dentro del mismo `POST`/`GET` |
| **`lib/director-mode`** | 0 | **6** | **7** | `chat.ts` (`planChatAction`, complejidad 72) y `engine.ts` |
| Resto del proyecto | 0 | 26 | 36 | Distribuido de forma saludable (1–2 por carpeta) |

---

## 4. Todos los Hallazgos Críticos Detallados

### A. Acoplamiento, Ciclos y Capas (Diagnóstico completo con `--ir` + `--config`)
1. **[ERROR] Ciclo a nivel de paquetes (`coupling/cycle`):**
   - `frontend/src/lib` → `frontend/src/services` → `frontend/src/lib` (iniciado desde `frontend/src/lib/director-mode/generation.ts:7`).
   - **Solución exacta:** invertir la dependencia extrayendo los tipos/interfaces o contratos compartidos a `frontend/src/types/` o pasando los servicios por inyección, evitando que `lib/` importe directamente `services/`.
2. **[ERROR] Ciclo estricto de importación (`coupling/import-cycle`):**
   - `frontend/src/lib/editor/claude-toolbox.ts:2` importa `findRealEsrgan` de `realesrgan.ts`.
   - `frontend/src/lib/editor/realesrgan.ts:7` importa `toolsRoot` de `claude-toolbox.ts`.
   - **Solución exacta:** extraer `toolsRoot()` y utilidades puras de rutas a `frontend/src/lib/editor/tools-paths.ts`. Ambos archivos importan desde ahí y el ciclo desaparece.
3. **[WARNING] 3 ciclos diferidos de importación (`coupling/import-cycle`):**
   - `frontend/src/lib/ai/claude-code/agent-runner.ts` ↔ `quota-resume.ts` (5 archivos involucrados).
   - `frontend/src/lib/editor/actions.ts` ↔ `batch.ts`.
   - `frontend/src/lib/editor/audio.ts:12` ↔ `voice.ts`.
   - **Solución exacta:** extraer utilidades hoja compartidas (`audio-metrics.ts`, tipos de cola/cuota) para eliminar referencias circulares entre pares.
4. **[WARNING] Concentración extrema en archivos y módulos (`coupling/concentration`):**
   - `frontend/src/lib/editor/agent-tools.ts` (1,513 líneas — 51 herramientas MCP).
   - `frontend/src/lib/editor/studio-bridge.ts` (1,509 líneas — 21 herramientas puente).
   - `frontend/src/lib` concentra el 44 % de las líneas analizadas (36,971 de 84,776 en 137 archivos).
   - *(Positivo)* `frontend/src/config` actúa como núcleo compartido sano (89 % de alcance, 0 dependencias salientes).
5. **[OK] Reglas de capas (`architecture/boundary`):** **0 violaciones** entre `config`, `domain`, `api` y `ui`.

### B. Top 20 Funciones más Complejas (Hotspots exactos de Archify)

| # | Complejidad | Líneas | Función | Archivo | Acción recomendada |
|---:|---:|---:|---|---|---|
| 1 | **168** | 473 | `renderEditInner` | `lib/editor/render.ts` | Separar en 4 fases puras: `prepareAssets`, `buildVideoFilterGraph`, `buildAudioMix`, `finalizeOutput` |
| 2 | **149** | 1,030 | `TextToVideoView` | `components/tools/TextToVideoView.tsx` | Extraer estado/polling a `useTextToVideo` + subcomponentes por etapa |
| 3 | **120** | 1,421 | `AvatarWorkspace` | `components/tools/AvatarWorkspace.tsx` | Dividir en `AvatarLibrary`, `AvatarGeneratorForm`, `AvatarPreviewPanel` + hook de jobs |
| 4 | **95** | 496 | `UgcGeneratorView` | `components/tools/UgcGeneratorView.tsx` | Separar paneles de storyboard, configuración y render |
| 5 | **83** | 195 | `stepBatch` | `lib/editor/batch.ts` | Convertir máquina de estados en tabla de handlers por estado (`pending`, `editing`, `waiting_approval`, `done`) |
| 6 | **72** | 104 | `planChatAction` | `lib/director-mode/chat.ts` | Separar clasificación de intención y constructores de acción por tipo |
| 7 | **70** | 169 | `executeActions` | `store/useUgcStudioStore.ts` | Extraer ejecutores por acción en mapa tipado fuera del store Zustand |
| 8 | **68** | 228 | `buildFinalAudio` | `lib/editor/audio.ts` | Dividir mezcla en etapas: voz, SFX, música con ducking y normalización final |
| 9 | **66** | 244 | `buildAss` | `lib/editor/ass.ts` | Separar generador de estilos ASS, animaciones por palabra y posicionamiento facial |
| 10 | **66** | 134 | `analyzeRhythm` | `lib/editor/direction.ts` | Dividir cada regla de ritmo en validadores independientes componibles |
| 11 | **66** | 261 | `generateImages` | `lib/generation/image.ts` | Separar adaptadores por proveedor de imagen en mapa de estrategias |
| 12 | **65** | 193 | `ProductionBar` | `components/director-mode/ProductionBar.tsx` | Extraer acciones de exportación y estado de producción a subcomponentes |
| 13 | **64** | 203 | `buildGraph` | `components/director-mode/canvas/build-graph.ts` | Separar constructores de nodos y aristas por tipo de bloque |
| 14 | **64** | 329 | `AudioLibraryPanel` | `components/editor/AudioLibraryPanel.tsx` | Separar barra de filtros, reproductor y modal de importación |
| 15 | **57** | 436 | `ImageStudioView` | `components/tools/ImageStudioView.tsx` | Extraer galería de resultados y formulario de parámetros |
| 16 | **56** | 236 | `runTurn` | `lib/ai/claude-code/agent-runner.ts` | Separar preparación de entorno/prompt, ejecución CLI y manejo de reintentos/cupo |
| 17 | **55** | 132 | `validateAndBuildSeedancePayload` | `services/faceswap.service.ts` | Reemplazar validaciones manuales por esquema Zod declarativo |
| 18 | **52** | 198 | `DirectorNodeView` | `components/director-mode/canvas/nodes.tsx` | Mapa de renderers por tipo de nodo |
| 19 | **51** | 307 | `DirectorStudio` | `components/director-mode/DirectorStudio.tsx` | Extraer lógica de sesión/chat a hook dedicado |
| 20 | **51** | 391 | `NewBatch` | `components/editor/BatchesPanel.tsx` | Separar selector de carpetas, configuración de marca/estilo y cola |

---

## 5. Plan de Ejecución por Fases (Arquitectura + Tokens IA)

### Fase 0 — Higiene Arquitectónica Inmediata (~45 min · Riesgo mínimo)
**Objetivo:** Dejar **0 errores** en Archify y limpiar el repositorio.
1. **Romper el error `coupling/import-cycle`:** crear `frontend/src/lib/editor/tools-paths.ts` con `toolsRoot()` y actualizar los imports de `claude-toolbox.ts` y `realesrgan.ts`.
2. **Romper el warning `coupling/import-cycle`:** extraer `audio-metrics.ts` para desacoplar `audio.ts` ↔ `voice.ts`.
3. **Añadir `frontend/src/components/ui/index.ts`** para resolver el `internal-leak`.
4. **Añadir `.archify/` a `.gitignore`** para no subir los 15 MB de reportes locales al repo Git.
5. **Verificación:** correr `archify code-analysis check frontend/src --language ts` → confirmar **`errors: 0`** y **`coupling/import-cycle: 0`**.

---

### Fase 1 — Optimización de Tokens + Descomposición de `agent-tools.ts` y `studio-bridge.ts` (Medio día · Ahorro 55–75 % de tokens)
**Objetivo:** Atacar simultáneamente los 2 archivos >1,500 líneas de Archify y el mayor gasto de tokens/cupo.
1. **Activar lazy-loading MCP y techo de turnos** en `lib/ai/claude-code/agent-runner.ts`:
   - Pasar `ENABLE_TOOL_SEARCH: 'auto'` en `childEnv`.
   - Añadir `--max-turns` configurable (ej. `35` en primer pase, `15` en correcciones de Feedback) y un circuit breaker si una herramienta falla 3 veces seguidas.
2. **Particionar `agent-tools.ts` (1,513 L) y `studio-bridge.ts` (1,509 L)** en módulos por dominio bajo `lib/editor/tools/`:
   - `tools/edit-state.ts` (`ver_edicion`, `cambiar_guion`, `cambiar_perfil`, `dirigir_edicion`)
   - `tools/render.ts` (`renderizar`, `esperar_render`, `publicar_borrador`, `hoja_contacto_borrador`)
   - `tools/media.ts` (`biblioteca_audio`, `beats_musica`, `pista_persona`, `kit_grafico`)
   - `tools/learning.ts` (`ver_manual`, `aprender_del_feedback`, `guardar_skill`, `ver_estilos_edicion`, `mejorar_estilo_edicion`)
   - `tools/feedback.ts` (`ver_feedback`, `tomar_feedback`, `responder_feedback`)
   - `tools/studio-gateway.ts` (exponer las 21 herramientas de `studio-bridge.ts` solo bajo demanda o agrupadas por dominio, evitando cargar 21 esquemas pesados cuando solo se edita un reel).
3. **Ruteo inteligente de modelos por tarea** (`config/llm-models.ts` y `lib/ai/orchestrator.ts`):
   - **Edición diaria / lotes / Feedback:** **Sonnet 5.5** (`medium` en 1.er pase, `low` en retoques) → multiplica **3×–4×** la cantidad de videos por ventana de 5 h.
   - **Opus 5.5:** botón explícito *«Modo Pro/Opus»* o escalación solo para el 5–10 % de videos complejos.
   - **One-shot ligeros** (extraer estilos, captions, títulos, clasificación, análisis visual): **Gemini Flash ($0)** o **Haiku 5.5**.
   - **Prompt Caching en OpenRouter:** añadir `cacheControl: { type: 'ephemeral' }` en bloques `system` y conservar el array de mensajes estructurado en `orchestrateChat` (sin aplanarlo con `messagesToPrompt()`).
4. **Visión por Contact Sheet (mosaico 4×3):**
   - Sustituir la lectura de 15–30 fotogramas sueltos por **1 sola imagen mosaico** con timestamps quemados (y opción de QA visual delegado a Gemini Flash/Haiku) → ahorra **80–90 %** de tokens visuales en el historial `--resume`.
5. **Deduplicar y ordenar el System Prompt** (`creative-direction.ts` + `manual.ts`):
   - Eliminar reglas repetidas 2–3 veces entre `VIRAL_DIRECTION_PRINCIPLES` y `baseRulesText()`.
   - Ordenar `.sistema.txt` estrictamente: `[100 % estático] → [manual/marca/estilo] → [datos dinámicos del proyecto]` para maximizar el hit rate del prefix cache.

---

### Fase 2 — Reducción de Complejidad en el Motor y Vistas Críticas (1–2 días)
**Objetivo:** Bajar los top hotspots de Archify (de complejidad 80–168 a <25–30 por función) sin cambiar funcionalidad.
1. **Motor de render y lotes (`lib/editor/`):**
   - Refactorizar `renderEditInner` (168 → 4 funciones de <35), `stepBatch` (83 → mapa de transiciones), `buildFinalAudio` (68 → pipeline de 4 etapas), `buildAss` (66) y `analyzeRhythm` (66).
   - Separar `runTurn` (56) en `agent-runner.ts` en `prepareTurnContext`, `executeTurn` y `handleTurnResult`.
2. **Vistas monolíticas de herramientas (`components/tools/`):**
   - Descomponer `AvatarWorkspace.tsx` (1,421 L, complejidad 120), `TextToVideoView.tsx` (1,030 L, complejidad 149) y `UgcGeneratorView.tsx` (496 L, complejidad 95) en hooks de estado + subcomponentes enfocados.
3. **Director Mode (`components/director-mode/` y `lib/director-mode/`):**
   - Simplificar `planChatAction` (72), `ProductionBar` (65), `buildGraph` (64), `DirectorNodeView` (52) y `DirectorStudio` (51).

---

### Fase 3 — Rendimiento Local, Persistencia y Control Continuo (1–2 días)
**Objetivo:** Hacer la app más rápida en uso diario y evitar que la deuda técnica vuelva a crecer.
1. **Índice ligero de ediciones (`edits-index.json`)** en `lib/editor/edit-store.ts`: que `listEdits()` no lea ni parsee megabytes de transcripciones y chats cada 2.5 s.
2. **Pausar los 17 `setInterval` en segundo plano:** crear hook `useVisibilityInterval` (detiene polling cuando `document.hidden === true`) y migrar progreso de render/lotes a SSE donde convenga.
3. **Aligerar `CLAUDE.md` (111.5 KB → <12 KB):** mover histórico y detalles profundos a `docs/` para ahorrar ~25,000 tokens cada vez que se abre Claude Code en el repositorio.
4. **Activar Cloudflare D1 en `video-feedback`:** aplicar la migración ya creada (`migrations/0001_init.sql`) cuando crezcan los videos/audios en R2, y añadir compresión opcional `crf 24 + faststart` al subir borradores a R2 (5× más videos en los 10 GB gratis).
5. **Compuerta automática con Archify:** guardar un `baseline.json` y correr periódicamente:
   ```powershell
   node .agents/skills/archify/bin/archify.mjs code-analysis check frontend/src --language ts --fail-on error --json
   ```
   para garantizar que **ningún commit nuevo introduzca ciclos de importación ni nuevos monolitos**.

---

## 6. Checklist de Verificación Post-Mejora

- [x] `archify code-analysis check frontend/src --language ts` reporta **0 errores** (`coupling/import-cycle = 0`).
- [x] `agent-tools.ts` y `studio-bridge.ts` desaparecen de `coupling/concentration` (<1,500 líneas cada módulo).
- [x] `npx tsc --noEmit` pasa con **0 errores** tras cada fase.
- [ ] En una edición de prueba con Claude Code, el consumo base de tokens al iniciar sesión cae al menos **50 %** (verificable en la pestaña **Costos**). *Sin medir todavía: requiere una edición real.*
- [x] Las 8 funciones más complejas bajan por debajo de complejidad **35–40** (todas por debajo de 25, ver §7).

---

## 7. Iteración 2 — Fase 2 terminada (2026-12-21, rama `feat/optimizacion-arquitectura-tokens`)

Cuatro pasadas de Archify (3.4.0, `frontend/src`, 420 archivos) con mejoras entre cada una. Todo son
refactorizaciones sin cambio de comportamiento: cada función se comparó con su versión anterior.

| Función | Antes | Después | Cómo se comprobó que hace lo mismo |
|---|---|---|---|
| `renderEditInner` (render.ts) | 168 | 20 | Render real de 2 ediciones (una dirigida por Claude con cámara que sigue la cara, persona, segundo idioma y elementos): `filtros.txt`, `subtitulos.ass` y el resultado idénticos byte a byte |
| `TextToVideoView` | 151 | < 25 | tsc + lint (la vista Manual ya no se monta en la app) |
| `AvatarWorkspace` | 120 | < 25 | En el navegador: formato, audio local/ElevenLabs, guion; hook en `useAvatarWorkspace.tsx` |
| `UgcGeneratorView` | 95 | < 25 | En el navegador: ajustes, historial, chat |
| `stepBatch` (lotes) | 83 | < 25 | Traslado línea a línea a funciones por etapa |
| `planChatAction` | 72 | < 25 | 20 000 casos aleatorios: idéntico |
| `buildAss` | 66 | 17 | 3 000 casos con las palabras de 32 ediciones reales: idéntico |
| `analyzeRhythm` | 66 | 16 | 4 000 planes derivados de 25 planes reales: idéntico |
| `generateImages` | 66 | < 25 | 300 casos con Apimart/OpenRouter simulados, incluido lo que se registra en Costos: idéntico |
| `buildGraph` | 64 | < 25 | 5 000 casos: idéntico |
| `ProductionBar` | 65 | 19 | En el navegador con una producción real (presupuesto y detalle) |
| `runTurn` (agent-runner) | 61 | < 25 | Claude Code simulado en 14 escenarios (texto, herramientas, circuit breaker, cupo, sesión perdida, máx. pasos, caída): argumentos, entorno, prompt, eventos y chat idénticos |
| `DirectorNodeView` | 52 | < 25 | Un componente por tipo de nodo; lienzo revisado en el navegador |

Además: `components/ui` solo se importa por su `index.ts` (fin del aviso `internal-leak`) y 3 errores de lint
`react-hooks` que traía la rama (`useVisibilityInterval`, `EditingStylesPanel`, `FeedbackButton`).

**Resultado:** funciones con complejidad ≥ 50: **21 → 8**; errores 0; ciclos 0; ningún archivo > 1 500 líneas;
comparación de Archify contra el inicio de la iteración: `comparable: true`, 15 hallazgos resueltos y los
«nuevos» son las piezas extraídas (todas con menos complejidad). `tsc`, lint (0 errores), `npm run build` y
`scripts/verify-improvements.mjs` (10/10) en verde.

**Queda (opcional):** `executeActions` del store de UGC (70), `AudioLibraryPanel` (64), `ImageStudioView` (57) y
seis paneles en torno a 51 (`DirectorStudio`, `NewBatch`, `BrandsPanel`, `NewEdit`, `ToolsPanel`, `SceneNode`).
### Pendientes

1. **Medir el ahorro de tokens en una edición real:** hacer la misma edición en `master` y en esta rama y comparar
   tokens de entrada/salida y cupo. Estimación sin medir: ~15–40 % menos tokens de entrada por edición (casi todo por
   la hoja de contacto 4×3 en vez de fotogramas sueltos) y ~28 000 tokens menos al abrir cada sesión de desarrollo
   (`CLAUDE.md` de 111 000 a 5 200 caracteres). Comprobar también qué modelo hay guardado en el selector (si está
   Opus, el cambio de modelo por defecto a Sonnet no aplica) y si `ENABLE_TOOL_SEARCH=auto` cambia algo frente al
   comportamiento por defecto de Claude Code.
2. **Activar D1 en `video-feedback`** (somos dueños; la publicación en Cloudflare se hace a mano). Antes de enlazar
   `DB`: copiar los datos de `_feedback/store.json` a D1 (si no, la app arranca vacía) y cambiar `writeD1Store`, que hoy
   borra y reescribe todas las tablas sin control de concurrencia (dos comentarios a la vez pueden perder uno).
   Probar en local con `wrangler dev`. Con el volumen actual no es urgente.
