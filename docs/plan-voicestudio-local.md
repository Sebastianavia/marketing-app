# Plan · Voz local con VoiceStudio en Lulo Studio

Rama: `feat/voice-studio-audio-local` · Fecha: 2026-12-26

## 1. Qué es VoiceStudio y cómo funciona (análisis del programa instalado)

- **Programa:** VoiceStudio (github.com/debpalash/VoiceStudio), alternativa local a ElevenLabs: clonación de voz,
  diseño de voz, doblaje, transcripción y audiolibros. Licencia **AGPL-3.0** (hay licencia comercial aparte).
- **Versión:** el Mac tenía la **0.5.7**; se actualizó a la **0.6.3** (última estable, 2026-12-24; la 0.6.4 está en beta).
  DMG descargado de los releases oficiales, SHA256 verificado contra `SHA256SUMS.txt`, firma Developer ID
  «YUPCHA SOFTWARES PRIVATE LIMITED (CR8M2NTH2K)» notarizada por Apple (mismo equipo que la 0.5.7). La 0.5.7 quedó en la Papelera.
- **Arquitectura:**
  - App de escritorio (Electron) + **servidor FastAPI** en `127.0.0.1:3900`.
  - El servidor corre en un entorno Python propio, que la app prepara con `uv`:
    - **macOS:** `~/Library/Application Support/VoiceStudio/runtime/project/.venv` (unos 3,8 GB con PyTorch y los motores).
    - **Windows:** `%APPDATA%\VoiceStudio\runtime\project\.venv\Scripts\python.exe` (sin verificar todavía en Windows).
  - Comando con que la app lo arranca:
    `.venv/bin/python -m uvicorn main:app --app-dir backend --host 127.0.0.1 --port 3900` (cwd = `runtime/project`).
  - **Datos:** voces, historial y base SQLite en `~/Library/Application Support/OmniVoice`
    (Windows: `%APPDATA%\OmniVoice`; Linux: `~/.omnivoice`).
  - Motores en `<datos>/engines`; los modelos en la caché de Hugging Face.
  - Sin clave de API en local: confía en las conexiones de loopback.
- **Motor por defecto:** `omnivoice` (k2-fsa/OmniVoice, Apache-2.0), más de 600 idiomas, clonación *zero-shot* con
  referencia de hasta 20 s y GPU Apple (MPS) en este Mac. Otros motores instalables: IndexTTS2 (emociones),
  CosyVoice, VoxCPM2, MOSS, Supertonic…
- **Clonación (lo que hace el programa):**
  1. `POST /profiles` (multipart) con `name`, `ref_audio`, `language` y `kind=clone`.
  2. Si no se le pasa `ref_text`, transcribe la referencia sola (Whisper) y guarda el perfil. Elige la mejor ventana de 20 s (`ref_strategy: best_window`).
- **Generación:** `POST /generate` (multipart) con:
  - Parámetros principales: `text`, `language`, `profile_id` (o `ref_audio`), `speed`, `instruct`, `seed`, `effect_preset` (por defecto `broadcast`).
  - Textos largos: los parte por frases (`max_chunk_chars`, por defecto 800) y une los trozos con *crossfade*.
  - Respuesta: WAV mono de 24 kHz con cabeceras `x-audio-id`, `x-audio-duration`, `x-gen-time` y `x-seed`.
  - También expone `/v1/audio/speech` compatible con OpenAI y un servidor MCP propio.
- **Medido en este Mac (M-series, MPS):** con el modelo cargado, unos 3,5–7 s de cálculo por segundo de audio
  (7,7 s de audio en 57 s; 2 s en 27 s con la carga incluida). La primera llamada carga el modelo (~2,5 GB).
  El modelo se descarga de memoria tras 15 min sin uso (`OMNIVOICE_IDLE_TIMEOUT`, 900 s).
- **Sin ventana:** probado. Con la app cerrada, el mismo comando arranca el servidor, ve las voces guardadas, clona y genera.

## 2. Decisiones

| Tema | Decisión | Por qué |
|---|---|---|
| Integración | **Lulo habla con el servidor local de VoiceStudio por HTTP.** No se copia su código. | Clona y genera exactamente igual que el programa, con sus motores y modelos, y se actualiza con él. Al ser un proceso separado, Lulo no queda bajo AGPL. |
| ¿Hay que abrir VoiceStudio? | **No.** Si el servidor no responde, Lulo lo arranca sin ventana con el entorno de VoiceStudio. | Se usa todo desde Lulo. Si la app de VoiceStudio ya está abierta (puerto 3900), Lulo usa ese servidor. Si no, arranca el suyo en el **3910**, para no chocar si luego abres la app. |
| Voces | **Las mismas voces de VoiceStudio.** | Una voz clonada en VoiceStudio sirve en Lulo y al revés. |
| Costo | **$0.** | No pasa por aprobaciones ni por el límite diario. Queda en Costos con $0 y proveedor `voicestudio`, para saber qué se generó. |
| Dónde se guarda | WAV de VoiceStudio convertido a **MP3**: en la biblioteca de Lulo (Voice Studio) o en `claude/` (editor). | Igual que los audios de ElevenLabs. |
| Consentimiento | Claude solo clona la voz de la persona que aparece en el material de la edición, o una muestra que la persona dio. | Clonar voces ajenas sin permiso no se permite. |

## 3. Qué se construye

### 3.1 Servidor (Lulo)
- `lib/voice/voicestudio.ts`: cliente de VoiceStudio.
  - `voiceStudioStatus()`: instalado, servidor activo, versión, dispositivo y motor.
  - `ensureVoiceStudio()`: usa el 3900 o el 3910. Si ninguno responde, arranca el servidor sin ventana (proceso desacoplado, registro en `<dataDir>/voicestudio-server.log`) y espera hasta 5 min.
  - `listVoices()`, `cloneVoice()`, `deleteVoice()`.
  - `generateSpeech()`: una a la vez, WAV → MP3 con FFmpeg, guardado en la biblioteca y registro en Costos con $0.
- Rutas `app/api/voicestudio/`:
  - `GET status`.
  - `POST start`.
  - `GET|POST|DELETE voices`: clonar con multipart.
  - `POST tts`.
  - Todas las que escriben o arrancan procesos van protegidas con `assertAppUiRequest`, para que solo las llame la ventana de Lulo.

### 3.2 Voice Studio en Lulo (UI)
- Selector de proveedor: **«ElevenLabs (de pago)» / «VoiceStudio · local (gratis)»**.
- Panel local:
  - Estado del servidor, con botón «Arrancar» si hace falta.
  - Voces de VoiceStudio.
  - Clonar: nombre + audio de 5–20 s + idioma; la transcripción es automática.
  - Borrar voz, con confirmación.
  - Generar: texto, voz, idioma y velocidad, con reproductor y descarga.
  - Aviso de que tarda (unos 5 s de cálculo por segundo de audio).

### 3.3 Claude en el editor (herramientas MCP, $0, sin aprobación)
- `voz_local_voces`: voces de VoiceStudio y estado del servidor.
- `voz_local_clonar`: clona desde un audio o video de la edición, o desde el original con `desde`/`hasta`. Recorta 5–20 s con FFmpeg y lo sube como referencia. Solo la voz de la persona del material.
- `voz_local_generar`: texto + `vozId` + idioma/velocidad → `claude/voz-local-*.mp3` con la duración real. Sirve para locuciones, correcciones de palabras con la voz de la persona y audio para lip-sync con `seedance-2-5-flash`.
- Prompt del editor: para voces, **primero VoiceStudio local** (gratis). ElevenLabs solo si la persona lo pide, si VoiceStudio no está o si hace falta algo que el local no tiene (doblaje completo de ElevenLabs).

## 4. Pruebas
- **Cliente:**
  - Estado con el servidor arriba y abajo; arranque sin ventana.
  - Clonar → generar → borrar con una voz de prueba.
  - Conversión a MP3 y duración.
- **Herramientas de Claude:**
  - `voz_local_clonar` desde un tramo de video.
  - `voz_local_generar` guarda en `claude/` dentro de la carpeta de la edición.
- **App:**
  - Validación: `tsc`, lint, `verify-improvements`, `npm run build`.
  - Navegador: Voice Studio en modo local.

### Resultados (2026-12-26, Mac M-series)
- **Cliente:** con VoiceStudio apagado, Lulo arrancó el servidor sin ventana en el 3910 en unos 2 s. Leyó las 3 voces del programa, clonó una voz de prueba (transcripción automática), generó un MP3 de 3,4 s en 30 s y borró la voz.
- **Herramientas de Claude:**
  - `voz_local_voces` OK.
  - `voz_local_clonar` desde el original con desde/hasta OK.
  - `voz_local_generar` → `claude/voz-local-*.mp3` (3,1 s) OK.
  - Rechaza rutas fuera de la edición.
  - Deja el registro en el historial de la edición.
- **App:**
  - Voice Studio en modo local: genera 5,8 s de audio (84 s de cálculo, con el modelo recién cargado), con reproductor, descarga y guardado en la biblioteca. Sin errores en la consola.
  - Validación: `tsc`, lint (0 errores), `verify-improvements` 12/12 y `npm run build` OK.

### Revisión de errores y Windows (2026-12-26)
- **Bug corregido:** con un `vozId` inexistente, VoiceStudio no falla y genera con otra voz. Ahora Lulo valida la voz antes y devuelve un error claro.
- **Bug corregido:** `instruccion` mandaba `instruct`, que en VoiceStudio sirve para *diseñar* voces y podía cambiar la voz clonada. Se quitó; las etiquetas como `[laughter]` van dentro del texto.
- **Windows:** las rutas se sacaron del código fuente de VoiceStudio 0.6.3 (`electron/src/main/backend.ts`, `storage-scope.ts`, `electron-builder.config.mjs`), no supuestas.
  - **Entorno:** `%APPDATA%\VoiceStudio\runtime\project\.venv\Scripts\python.exe`.
  - **Programa:** instalación por usuario en `%LOCALAPPDATA%\Programs\VoiceStudio\resources`. El usuario puede cambiar la carpeta; los binarios son opcionales.
  - **Carpeta elegida al instalar:** si se eligió otra (p. ej. `D:\VoiceStudio`), se lee `runtime-location.json`. Con `scoped`, al servidor se le pasan `OMNIVOICE_DATA_DIR`, `OMNIVOICE_CACHE_DIR` y `TEMP`/`TMP`, igual que la app; si no, vería otras voces y volvería a descargar los modelos.
  - **Variables de Python:** se quitan `PYTHONHOME`/`PYTHONPATH` heredados.
  - **Arranque:** espera hasta 5 min (antivirus en el primer arranque). Sin las variables de la app de escritorio, el servidor arranca normal (`backend_drain_fd` devuelve `None`), igual que en Docker.
- **Límite de tiempo:** las herramientas MCP del editor tienen 20 min, así que `voz_local_generar` acepta hasta 1500 caracteres por llamada (~1,5 min de audio).
- **Pruebas:**
  - 12 de rutas (Windows por defecto, Windows con `D:` *scoped* y sin *scoped*, JSON dañado, Linux, Mac real).
  - 12 de punta a punta con casos de error: muestra corta, `hasta < desde`, archivo fuera de la edición, id inválido, texto vacío, voz inexistente, idioma automático y dos generaciones a la vez.
  - Las 4 rutas que escriben devuelven 403 si la llamada no viene de la ventana de Lulo.
  - Archify: 0 errores y 0 ciclos.
  - Lo que no se pudo: ejecutar en un Windows real desde este Mac. **Falta probarlo en el PC de Sebastian.**

### Emociones, etiquetas y calidad máxima (2026-12-26)
- **Todo vive dentro de VoiceStudio:** motores, modelos y entornos los instala VoiceStudio en su carpeta (`OmniVoice/engines`, caché de Hugging Face). Lulo solo elige motor y parámetros.
- **Motor instalado: VoxCPM2** (`POST /engines/sidecar/voxcpm2/install`). Pesos Apache-2.0, 48 kHz y 30 idiomas con español; emoción y estilo por descripción (`instruct`). Los pesos ocupan **12 GB** en `~/.cache/huggingface`.
- **Licencias según el registro de VoiceStudio:**
  - **OmniVoice (el motor por defecto): pesos CC-BY-NC, uso NO comercial.** Por eso Lulo prefiere VoxCPM2 y marca OmniVoice con aviso.
  - **VoxCPM2 y CosyVoice:** Apache-2.0.
- **Calidad máxima, siempre:**
  - OmniVoice: `num_step` 32, el preset de calidad de VoiceStudio (por defecto 16). VoxCPM2: 25 (por defecto 10).
  - `guidance_scale` 2.0, `denoise`, `wav_bits` 24 y `verify_speech`: Whisper revisa si el motor se saltó texto y Lulo lo informa (`textoPerdido`).
  - MP3 a 320 kbps (48 kHz en VoxCPM2). `effect_preset` elegible; por defecto `broadcast`.
- **Expresión:**
  - `estilo` (descripción libre) en motores que lo aceptan. Si un motor no lo acepta, se rechaza con un mensaje que lista sus etiquetas.
  - Etiquetas dentro del texto: `voz_local_voces` las lista por motor (OmniVoice: `[laughter]`, `[sigh]`, `[surprise-oh]`…).
  - En la UI: selector de motor y acabado, ideas de estilo y botones que insertan la etiqueta donde está el cursor.
- **Bug corregido:** `fetch` de Node (undici) corta a los 5 min sin cabeceras aunque se pida más. Las llamadas a VoiceStudio ahora usan `node:http` con el tiempo configurado (20 min).
- **Medido en este Mac:**
  - VoxCPM2: 4,2 s de audio en 615 s la primera vez (descarga y carga del modelo) y 3,8 s en 72 s con el modelo cargado.
  - OmniVoice a 32 pasos: 5,1 s en 185 s, recargando el modelo tras cambiar de motor.
  - Por eso la herramienta de Claude acepta hasta 600 caracteres por llamada y le pide no alternar motores.

### Revisión de bugs 2 (2026-12-26)
- **Historial con VoiceStudio apagado:** los audios de Lulo salían como «Voz borrada». Ahora cada entrada guarda `vozNombre` y solo se marca «(borrada)» si VoiceStudio responde y la voz ya no existe.
- **Etiquetas leídas en voz alta:** al cambiar a un motor sin etiquetas (VoxCPM2), `[laughter]` se habría leído. Ahora se quitan las etiquetas conocidas que el motor elegido no entiende; otros corchetes se respetan.
- **Servidor duplicado:** si VoiceStudio tardaba más de 2,5 s en `/health` mientras generaba, Lulo lanzaba otro servidor. Ahora, si el puerto está abierto, espera hasta 15 s antes de arrancar uno nuevo.
- **Arranque fallido:** si el servidor se cierra al arrancar, Lulo lo detecta en segundos y muestra el final del registro, en vez de esperar 5 min.
- **Voces duplicadas:** `voz_local_clonar` reutiliza una voz con el mismo nombre en vez de crear otra.
- **Emoción sin motor:** si Claude pide `estilo` sin motor y el predeterminado no lo acepta, se usa el mejor motor que sí lo acepta, en vez de fallar.
- **Complejidad:** `LocalVoiceStudio` (50) se separó en `VoiceLibraryPanel` (clonar y lista de voces).
- **Pruebas:**
  - 7 unitarias, incluida la de un servidor simulado que se cierra al arrancar.
  - 4 de regresión real: arranque, reutilizar voz, un solo servidor durante la generación y cambio a VoxCPM2.
  - Validación: `tsc`, lint (0 errores), `verify-improvements` 12/12, `npm run build`, Archify con 0 errores y 0 ciclos, y navegador sin errores en la consola.

### Sin restricciones por licencia (2026-12-26)
- Decisión del dueño: hoy la app es **solo para videos propios, sin ánimo de lucro**. Se quitaron los avisos y la regla que hacía cambiar a Claude de motor por «uso comercial»; Claude elige solo por calidad y por el caso.

## 5. Pendiente / riesgos
- **Antes de publicar la app o usarla para clientes:** revisar las licencias de los pesos según `backend/config/model_licenses.json` de VoiceStudio.
  - OmniVoice (y sus variantes MLX/GGUF): CC-BY-NC, no comercial.
  - VoxCPM2 y CosyVoice: Apache-2.0.
  - IndexTTS 2.5: licencia propia.
  - Además, la AGPL de VoiceStudio si se distribuye junto con Lulo.
  - Volver a poner avisos y reglas de motor por licencia en `lib/voice/voicestudio.ts` (ENGINE_INFO) y en la guía de `local-voice-tools.ts`.
- **Windows (PC de Sebastian):** rutas deducidas, sin probar. Si VoiceStudio no está instalado o nunca se abrió (su entorno no existe), Lulo lo dice y ofrece abrirlo una vez para que se prepare.
- **Dos servidores a la vez:** si la app de VoiceStudio se abre mientras corre el de Lulo (3910), hay dos procesos con el modelo en memoria (~2,5 GB cada uno). Se descargan solos a los 15 min sin uso.
- **Velocidad:** el local es más lento que ElevenLabs. Para lotes largos de locución, conviene generar todo de una vez.
- **Cambios de la API de VoiceStudio:** se usa la API de la 0.6.3. Si una versión futura la cambia, el cliente lo detecta por la versión de `/health` y avisa.
- **Licencia:** si algún día Lulo se distribuye con VoiceStudio incluido, hay que revisar la AGPL o pedir su licencia comercial.
