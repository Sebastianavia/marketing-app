# Actualizar y probar Lulo Studio

Guía rápida para traer los últimos cambios a tu PC y probar el flujo completo:
**Lulo Studio (Opus 5.5 + Estilos de Edición + Lotes + Muse 2.0 Ext) → Lulo Feedback (R2) → Claude → nueva versión**.

> Las claves **no** están en el repo. Pídeselas al dueño por privado.

---

## 1. Requisitos (una sola vez)

- **Node.js 20+** y **Git**.
- **Claude Code** con tu sesión iniciada (plan Pro o Max):
  ```powershell
  irm https://claude.ai/install.ps1 | iex
  claude          # dentro escribe /login y entra con tu cuenta
  ```
- **Windows:**
  - **Git for Windows** (https://git-scm.com), que Claude Code usa para ejecutar comandos.
  - **FFmpeg «full»** (con `libass`), para los subtítulos del editor y compresión R2.
  - **`yt-dlp`** *(para pegar links de Instagram Reels, TikTok y YouTube Shorts en Estilos de Edición y referencias)*:
    ```powershell
    winget install yt-dlp.yt-dlp
    # Si ya lo tenías instalado y quieres actualizar extractores:
    winget upgrade --id yt-dlp.yt-dlp
    ```
  - Detalle completo en [`docs/claude-en-lulo-studio.md`](docs/claude-en-lulo-studio.md).

---

## 2. Traer los cambios

En la carpeta del proyecto:

```powershell
git pull --rebase
cd frontend
npm install
```

*(Opcional) Verifica que tu entorno quedó 100 % sano:*
```powershell
node scripts/verify-improvements.mjs
```
Debe terminar con **`11 pasadas, 0 fallidas`**.

---

## 3. Claves en `frontend/.env.local`

Asegúrate de tener configuradas tus claves (las de R2 y APIs te las pasa el dueño):

```env
# Lulo Feedback (Cloudflare R2 compartido — sigue usando R2, sin D1)
FEEDBACK_R2_ENDPOINT=
FEEDBACK_R2_ACCESS_KEY_ID=
FEEDBACK_R2_SECRET_ACCESS_KEY=
FEEDBACK_R2_BUCKET=video-feedback
FEEDBACK_APP_URL=https://video-feedback-b07.pages.dev

# Proveedores IA (según los módulos que uses)
OPENROUTER_API_KEY=
APIMART_API_KEY=          # Muse Video 2.0 Ext (~$0.015/s), Seedance, Omni, Seedream
ELEVENLABS_API_KEY=
HEYGEN_API_KEY=
```

- Nunca subas `.env.local` al repo (ya está en `.gitignore`).

---

## 4. Arrancar

```powershell
cd frontend
npm run dev
```

1. Abre **http://localhost:3000**.
2. En el selector **IA** de la barra superior, elige **«Claude · mi suscripción»** (modelo **Opus 5.5** por defecto para edición de video).
3. *(Opcional)* Para cambiar dónde se guardan tus proyectos en disco (ej. pasarlos a `D:\LuloStudio_Projects`), ve a **Proyectos (`Ctrl+7`)** y haz clic en la ruta con el engranaje ⚙️ arriba a la derecha.

---

## 5. Qué probar en esta versión

### A. Edición de video + Lulo Feedback (con selector de carpeta)
1. Abre o crea una edición en **Edición de video** (`Ctrl+6`).
2. Debajo del borrador, pulsa **«Subir a Feedback»**, elige la **carpeta / marca** de Lulo Feedback (sincronizada en vivo desde `video-feedback`) y pulsa **Subir**.
   - Borradores >25 MB se comprimen automáticamente con H.264 (`crf 24 + faststart`) para ahorrar espacio en R2 sin tocar tu master local.
3. Abre **https://video-feedback-b07.pages.dev**, deja notas con marca de tiempo y pulsa **«Enviar a Claude»**.
4. Vuelve a Lulo Studio, pulsa **↻** en el bloque **Feedback** y luego **«Extraer notas y feedback»**. Claude aplicará las correcciones y publicará la siguiente versión.

### B. Estilos de Edición (extracción desde link o MP4)
1. Dentro de **Edición de video**, abre la pestaña **Estilos de Edición**.
2. Pulsa **«Extraer estilo»**, pega un link público de Instagram Reel / TikTok / YouTube Shorts (o sube un `.mp4`) y espera el análisis rápido (usa Contact Sheet + Gemini Flash).
3. Al crear o editar un video, prueba el selector **Estilo de edición**: **Manual**, **Automático (Claude elige)** o **Libre**. Los colores y fuentes de la marca del cliente siempre prevalecen.

### C. Lotes de videos (selección rápida)
- En **Edición de video → Lotes**, al cargar una carpeta con muchos videos en modo *«cada video suelto»*, usa los botones **Marcar todos** / **Desmarcar todos** junto al contador para elegir exactamente cuáles lanzar.

### D. Muse Video 2.0 Ext (~$0.015/s)
- Disponible en **Guion a video**, **Clonación y reemplazo** y desde las herramientas MCP del editor (720p, 4–30 s, audio opcional, hasta 20 imágenes de referencia, edición y extensión).

---

## 6. Errores típicos y solución rápida

| Mensaje / Síntoma | Qué hacer |
|---|---|
| «Falta configurar la app de feedback» | Revisa las variables `FEEDBACK_R2_*` en `frontend/.env.local` y reinicia `npm run dev` |
| «El equipo todavía no ha enviado sus notas a Claude» | En Lulo Feedback falta pulsar **«Enviar a Claude»** |
| Error al bajar link de Instagram/TikTok | Ejecuta `winget upgrade --id yt-dlp.yt-dlp` o sube el `.mp4` desde la pestaña *Subir video* |
| Claude no responde o pide iniciar sesión | En una terminal: `claude` y luego `/login` |
| Ver consumo real por turno | Revisa **Costos (`Ctrl+8`)**; en turnos `--resume` muestra el delta real del turno y el acumulado de sesión |

Más detalle técnico: [`docs/feedback.md`](docs/feedback.md) y [`docs/plan-maestro-lulo-studio.md`](docs/plan-maestro-lulo-studio.md).
