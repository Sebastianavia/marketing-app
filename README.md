# 🍋 Lulo Studio (`marketing-app`)

> **¿Vienes a actualizar tu copia local y probar lo último?** Mira [`ACTUALIZAR-Y-PROBAR.md`](ACTUALIZAR-Y-PROBAR.md) para los pasos exactos de `git pull`, claves y verificación rápida.

Plataforma local de producción audiovisual con IA construida en **Next.js 16 (App Router + TypeScript)** y conectada con **Claude Code**, **FFmpeg**, **HyperFrames**, **ElevenLabs**, **HeyGen**, **Apimart**, **OpenRouter** y **Cloudflare R2** (`video-feedback`).

Diseñada para que un equipo de marketing produzca, edite, revise y publique Reels, TikToks y Shorts a escala cuidando la calidad creativa, la identidad de marca y el consumo real de tokens y APIs.

---

## ✨ Módulos principales

| Módulo | Atajo | Qué hace | Motores principales |
|---|:---:|---|---|
| **Estudio Claude** | — | Chat a pantalla completa donde Claude planea piezas, calcula costos, pide aprobación antes de gastar y entrega el video. | Claude Opus 5.5 · MCP Studio Bridge |
| **Edición de video** | `Ctrl+6` | Quita pausas/muletillas, dirige cámara, subtítulos, gráficos, audio y sube borradores directo a la carpeta elegida en **Lulo Feedback**. Incluye **Estilos de Edición** (*Manual / Automático / Libre*), **Lotes** (con *Marcar/Desmarcar todos*), **Audio**, **Marcas** y **Manual vivo**. | Claude Opus 5.5 · ElevenLabs Scribe v2 · FFmpeg · HyperFrames · `yt-dlp` |
| **Generador UGC** | `Ctrl+3` | Storyboard interactivo por escenas editables, control de empalmes continuos/corte y montaje 9:16 automático. | OpenRouter · Kling · Hailuo · Seedance |
| **Guion a video** | `Ctrl+4` | Convierte un guion, idea o PDF en escenas con locución y clips IA. | **Muse Video 2.0 Ext** (~$0.015/s) · Gemini Omni · Veo · Kling · Hailuo · HeyGen |
| **Avatar Studio** | `Ctrl+1` | Foto + voz (texto ElevenLabs o audio propio) → presentador con sincronización labial. | ElevenLabs · HeyGen Avatar IV |
| **Clonación y reemplazo** | `Ctrl+2` | Reemplaza cara, objeto o voz sobre un clip existente conservando movimiento y cámara. | Muse Video 2.0 Ext · Seedance 2.0 |
| **Voice Studio** | `Ctrl+5` | Voces clonadas y locuciones en ES / EN / PT con etiquetas de emoción. | ElevenLabs |
| **Creación de imágenes** | `Ctrl+9` | Imágenes ultrarrealistas 1K–4K manteniendo la cara de un avatar guardado y productos de referencia. | GPT-Image · Seedream · Nano Banana |
| **Creación de avatar** | — | Biblioteca local de identidades reutilizables (8–14 fotos por persona). | Almacenamiento local |
| **Biblioteca de prompts** | — | Recetas probadas de prompts para imagen, video y formatos UGC. | Biblioteca interna |
| **Proyectos** | `Ctrl+7` | Explorador de carpetas generadas en disco + cambio rápido de carpeta raíz (`⚙️`). | Disco local (`settings.json`) |
| **Costos** | `Ctrl+8` | Registro por día, herramienta y proveedor con delta real por turno en `--resume` y exportación a Excel/CSV. | Registro local (`usage/`) |

---

## 🏗 Arquitectura del repositorio

```text
marketing-app/
├── frontend/                           # Next.js 16 (App Router + TypeScript + Tailwind v4)
│   ├── src/
│   │   ├── app/                        # Páginas y 114 endpoints REST/SSE (api/)
│   │   ├── components/
│   │   │   ├── editor/                 # Edición de video, Lotes, Estilos de Edición, Audio, Marcas
│   │   │   ├── tools/                  # UGC Studio, Guion a video, Avatar, Imágenes, Voz, Clonación
│   │   │   ├── director-mode/          # Modo Director por nodos y producción por fases
│   │   │   ├── studio/                 # Estudio Claude
│   │   │   ├── storage/                # Proyectos en disco y configuración de carpeta raíz
│   │   │   ├── costs/                  # Dashboard de costos y tokens
│   │   │   └── ui/                     # Primitivas UI compartidas (index.ts)
│   │   ├── config/                     # Catálogos de modelos (LLM, Muse/B-roll, Seedance, Imágenes, Looks)
│   │   ├── hooks/                      # Hooks compartidos (useVisibilityInterval, etc.)
│   │   ├── lib/
│   │   │   ├── ai/                     # Orchestrator (OpenRouter caching + Gemini), Claude Code runner
│   │   │   ├── editor/                 # Motor FFmpeg/ASS, dirección, estilos, Contact Sheet, MCP tools/ & bridge/
│   │   │   ├── feedback/               # Conector Cloudflare R2 ↔ Lulo Feedback (compresión inteligente)
│   │   │   ├── jobs/                   # Cola y runner de trabajos de video/avatar
│   │   │   └── storage/                # Carpetas locales de proyectos y biblioteca generada
│   │   ├── services/                   # Adaptadores externos (ElevenLabs, HeyGen, Apimart, Cloudinary, UGC)
│   │   └── store/                      # Stores Zustand (UGC + ugc-action-executor, Nav, Auth, Mia)
│   ├── scripts/
│   │   └── verify-improvements.mjs     # Suite de verificación rápida (11/11 checks + prueba real FFmpeg)
│   └── .env.local.example              # Plantilla de variables de entorno
├── backend/                            # Microservicio auxiliar opcional (Python / FastAPI / CrewAI / HeyGen)
├── docs/                               # Documentación técnica, planes y arquitectura
├── ACTUALIZAR-Y-PROBAR.md              # Guía rápida para el equipo
└── CLAUDE.md                           # Guía ejecutiva para agentes de código
```

---

## ⚡ Instalación y ejecución rápida

### Requisitos previos
- **Node.js 20+** y **Git** (en Windows: [Git for Windows](https://git-scm.com)).
- **FFmpeg** (versión *full* con `libass` para subtítulos `.ass`).
- **Claude Code CLI** con sesión iniciada (`claude` → `/login`) para usar tu suscripción Pro/Max.
- **`yt-dlp`** *(recomendado)* para extraer **Estilos de Edición** y referencias directo desde links de Instagram Reels, TikTok o YouTube Shorts:
  ```powershell
  winget install yt-dlp.yt-dlp
  ```

### Arrancar Lulo Studio
```powershell
cd frontend
cp .env.local.example .env.local   # Completa tus claves (OpenRouter, ElevenLabs, Apimart, HeyGen, R2)
npm install
npm run dev
```
Abre **http://localhost:3000**.

### Backend Python *(opcional)*
Solo si necesitas el microservicio FastAPI/CrewAI en el puerto `8000`:
```powershell
cd backend
.\venv\Scripts\activate
cp .env.example .env
python main.py
```

---

## 🛠 Comandos de verificación y mantenimiento

```powershell
# TypeScript estricto (objetivo: 0 errores)
cd frontend; npx tsc --noEmit

# ESLint en todo el proyecto (objetivo: 0 errores)
cd frontend; npm run lint

# Suite de verificación de arquitectura, ruteo, Muse 2.0 Ext y Contact Sheet FFmpeg (11/11)
cd frontend; node scripts/verify-improvements.mjs
```

---

## 📚 Mapa de documentación

| Documento | Para qué sirve |
|---|---|
| [`ACTUALIZAR-Y-PROBAR.md`](ACTUALIZAR-Y-PROBAR.md) | Guía paso a paso para el equipo: `git pull`, claves R2, `yt-dlp` y flujo completo con Lulo Feedback. |
| [`CLAUDE.md`](CLAUDE.md) | Guía ejecutiva compacta (<12 KB) con reglas de arquitectura, seguridad y mapa de carpetas para agentes IA. |
| [`docs/CLAUDE-REFERENCE.md`](docs/CLAUDE-REFERENCE.md) | Referencia histórica y técnica completa de cada subsistema. |
| [`docs/plan-maestro-lulo-studio.md`](docs/plan-maestro-lulo-studio.md) | Plan maestro de optimización de arquitectura, tokens y resultados medidos en producción. |
| [`docs/plan-mejora-archify.md`](docs/plan-mejora-archify.md) | Diagnóstico de complejidad y ciclos (Archify) y detalle de refactorizaciones aplicadas. |
| [`docs/feedback.md`](docs/feedback.md) | Arquitectura de integración con **Lulo Feedback** (`video-feedback`) sobre Cloudflare R2. |
| [`docs/claude-en-lulo-studio.md`](docs/claude-en-lulo-studio.md) | Instalación y solución de problemas de Claude Code en Windows y Mac. |
| [`docs/PLANTILLA-ESTILO-Y-MARCA.md`](docs/PLANTILLA-ESTILO-Y-MARCA.md) | Plantilla para redactar el estándar de edición de una marca/cliente. |
