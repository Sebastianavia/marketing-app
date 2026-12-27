# Guía de instalación · Voz local con VoiceStudio (para Claude y el equipo)

> **Para el agente (Claude Code) que lea esto:** sigue los pasos en orden en el PC de la persona. Cada paso
> dice cómo comprobarlo. Hay pasos que **descargan varios GB o instalan programas**: pide permiso a la persona
> antes (di el archivo, el origen y el tamaño) y deja que ella ejecute el instalador. Al final, corre el
> diagnóstico (`node scripts/voicestudio-doctor.mjs`) y cuéntale el resultado.
> El porqué de cada decisión y los resultados de las pruebas están en [plan-voicestudio-local.md](plan-voicestudio-local.md).

## 0. Qué es y qué queda funcionando

- **VoiceStudio** (github.com/debpalash/VoiceStudio, AGPL-3.0) es un programa local que clona voces y genera
  locuciones gratis en el PC. Lulo **no copia su código**: habla con su servidor local por HTTP
  (`frontend/src/lib/voice/voicestudio.ts`). **No copies código de VoiceStudio dentro de Lulo**, porque Lulo quedaría bajo AGPL.
- Todo (motores, modelos, voces) vive **dentro de VoiceStudio**. Lulo solo le pide clonar y generar.
- **No hace falta abrir VoiceStudio:** si su app no está abierta (puerto 3900), Lulo arranca su servidor sin
  ventana en el **3910**. Las voces son las mismas en el programa y en Lulo.
- **Qué queda funcionando:**
  - **Voice Studio → «Local · gratis»** en Lulo: clonar, generar (motor, acabado, emoción y etiquetas) y el historial por voz.
  - **Claude del editor:** herramientas `voz_local_voces`, `voz_local_clonar` y `voz_local_generar` ($0, sin aprobación).
- **Predeterminado del equipo:** motor **OmniVoice** + acabado **Broadcast**, siempre a calidad máxima. Claude elige otro motor o acabado cuando el caso lo pide. Ejemplos:
  - Una emoción descrita con palabras → VoxCPM2.
  - Un anuncio para un cliente → VoxCPM2, porque OmniVoice no es de uso comercial.

## 1. Requisitos

| | Windows (PC de Sebastian) | macOS |
|---|---|---|
| Sistema | Windows 10/11 x64 (ARM: experimental, solo CPU) | Apple Silicon (Intel no tiene VoxCPM2) |
| Disco libre | **~35 GB**: entorno 8–9 GB, OmniVoice 2,6 GB, VoxCPM2 ~10 GB de paquetes + 12 GB de modelo | ~30 GB |
| GPU | NVIDIA recomendada (CUDA; mucho más rápido). Sin NVIDIA funciona con CPU, muy lento | MPS (GPU de Apple), automático |
| Lulo | Esta rama o `master` con la voz local, `cd frontend && npm install` hecho | Igual |

**Comprobar el disco en Windows (PowerShell):** `Get-PSDrive C | Select-Object Used,Free`

## 2. Instalar VoiceStudio 0.6.3

Versión probada: **0.6.3** (estable, 2026-12-24). La 0.6.4 está en beta: no la uses sin probar.

**Windows:**
1. **Descarga** (pide permiso: `VoiceStudio-0.6.3-win-x64.exe`, ~177 MB, desde los releases oficiales):
   ```powershell
   gh release download v0.6.3 -R debpalash/VoiceStudio -p "VoiceStudio-0.6.3-win-x64.exe" -p "SHA256SUMS.txt" -D $env:TEMP\vs
   ```
2. **Verifica la integridad.** Los dos hashes deben coincidir (esperado `6cd58b69818fba0e997756b1059f9c19ca732e6e428f20a919b95593f31f2dab`):
   ```powershell
   (Get-FileHash $env:TEMP\vs\VoiceStudio-0.6.3-win-x64.exe -Algorithm SHA256).Hash.ToLower()
   Select-String "win-x64.exe" $env:TEMP\vs\SHA256SUMS.txt
   ```
3. **Que la persona ejecute el instalador** (doble clic): es por usuario, sin administrador, y va por defecto a `%LOCALAPPDATA%\Programs\VoiceStudio`.
   - Puede elegir otra carpeta. Lulo la encuentra por `runtime-location.json`, sin configurar nada.

**macOS:** el mismo procedimiento con `VoiceStudio-0.6.3-mac-arm64.dmg`. Verifica también la firma: `spctl -a -vv` debe decir «Notarized Developer ID».

## 3. Preparar el entorno de VoiceStudio (una sola vez)

1. **Que la persona abra VoiceStudio.** En la primera pantalla elige **«Install local runtime»**:
   - Descarga Python y PyTorch: varios GB, entre 10 y 30 min.
   - Con NVIDIA instala CUDA solo; sin NVIDIA, la versión CPU.
   - Puede elegir otro disco (p. ej. `D:\VoiceStudio`) si C: está justo.
2. Cuando termine, dejar que descargue el modelo por defecto (OmniVoice, ~2,6 GB) y hacer una prueba de voz en el programa.
3. **Cerrar VoiceStudio.** Desde aquí no hace falta abrirlo.

**Comprobar:** existe `%APPDATA%\VoiceStudio\runtime\project\.venv\Scripts\python.exe`, o `<carpeta elegida>\project\...`.
`node scripts/voicestudio-doctor.mjs` lo marca con ✅ en «1. Instalación».

## 4. Instalar VoxCPM2 (emociones por descripción, calidad 48 kHz, uso comercial)

Pide permiso a la persona: son **~10 GB de paquetes**, y la primera generación descarga **12 GB de modelo**.

1. **Arranca Lulo** (`cd frontend && npm run dev`) y entra una vez a Voice Studio → «Local · gratis». Así Lulo arranca el servidor en el 3910.
   - Alternativa: abre la app de VoiceStudio y usa el puerto 3900.
2. **Lanza la instalación** (PowerShell; cambia 3910 por 3900 si usas la app abierta):
   ```powershell
   Invoke-RestMethod -Method Post http://127.0.0.1:3910/engines/sidecar/voxcpm2/install
   ```
3. **Sigue el progreso** hasta que `installed` sea `True` (pasos: preflight, create_venv, install_deps, verify, persist):
   ```powershell
   (Invoke-RestMethod http://127.0.0.1:3910/engines/sidecar/voxcpm2/install/status) | ConvertTo-Json -Depth 5
   ```
   - También se puede instalar desde la app: Settings → Models → VoxCPM2.
4. **Primera generación con VoxCPM2:** tarda (descarga el modelo). Hazla desde Lulo con el motor VoxCPM2 y ten paciencia (~10 min). Lulo espera hasta 20 min por llamada.

**IndexTTS 2.5 (opcional):** las emociones más finas (intensidad, mezcla, emoción copiada de un audio), ~12 GB.
- Solo vale la pena con **NVIDIA**; en Mac va por CPU y es muy lento.
- Se instala igual, con `.../engines/sidecar/indextts2/install`.
- Lulo ya lo reconoce si está instalado. Su licencia es propia: revísala antes de usarlo en trabajos comerciales.

## 5. Traer el código y comprobar Lulo

1. `git fetch && git checkout feat/voice-studio-audio-local && git pull`, o `master` si ya se unió.
2. `cd frontend && npm install && npm run dev`.
3. `node scripts/voicestudio-doctor.mjs` → debe terminar en «✅ Lo esencial está listo».

## 6. Dejar la configuración del equipo

1. **Predeterminado:** Lulo → **Voice Studio** → **«Local · gratis»** → Motor **«VoiceStudio (k2-fsa/OmniVoice…)»**, Acabado **«Broadcast»** → **«Guardar como predeterminado»**.
   - Debe aparecer «✓ Predeterminado (lo usa Claude)».
   - Queda en `<datos de Lulo>/settings.json` como `voiceStudioMotor` / `voiceStudioEfecto`. Windows: `%APPDATA%\LuloStudio\settings.json`.
2. **Prueba en Voice Studio:**
   - Generar una frase con una voz.
   - Clonar una voz con 8–20 s de audio limpio (solo voces con permiso de su dueño).
   - Revisar que aparezca en **«Historial por voz»**.
3. **Prueba con Claude del editor:** en una edición con un video de la persona, pídele:
   > «Clona mi voz desde el video y genera una locución que diga: …, con una risa al final.»

   Claude debe usar, en orden, `voz_local_voces` → `voz_local_clonar` → `voz_local_generar`, y dejar el MP3 en `claude/`.

**Ojo con la licencia:** OmniVoice (el predeterminado) tiene pesos **CC-BY-NC (no comercial)** según el registro de licencias de VoiceStudio. Para anuncios o videos de clientes, usa VoxCPM2 (Apache-2.0). Claude ya lo sabe; si el equipo decide que todo es comercial, cambien el predeterminado a VoxCPM2.

## 7. Cómo funciona por dentro (para depurar)

| Pieza | Dónde |
|---|---|
| Cliente de VoiceStudio: rutas, arranque sin ventana, voces, motores, generación, historial | `frontend/src/lib/voice/voicestudio.ts` |
| Historial por voz (`<datos de Lulo>/voz-local-historial.jsonl`) | `frontend/src/lib/voice/voice-history.ts` |
| Rutas de la app (las que escriben solo aceptan la ventana de Lulo, `assertAppUiRequest`) | `frontend/src/app/api/voicestudio/*` |
| Pantalla | `frontend/src/components/tools/voice/*` |
| Herramientas de Claude del editor + guía de elección de motor/acabado | `frontend/src/lib/editor/bridge/local-voice-tools.ts` |
| Indicaciones al Claude del editor | `frontend/src/lib/editor/claude-agent.ts` (sección «Voz local GRATIS primero») |

- **Calidad máxima fija:**
  - OmniVoice a 32 pasos, VoxCPM2 a 25. Además: guidance 2.0, denoise, WAV de 24 bits y revisión con Whisper del texto perdido.
  - MP3 a 320 kbps (160 kbps en motores de 24 kHz, por límite del formato).
- **Velocidad:** ~15–20 s de cálculo por segundo de audio con calidad máxima. Más con CPU; mucho menos con una NVIDIA.
  - Cada llamada de Claude acepta como máximo 600 caracteres.
- **Registro del servidor que arranca Lulo:** `<datos de Lulo>/voicestudio-server.log`.

## 8. Problemas frecuentes

| Síntoma | Causa probable | Qué hacer |
|---|---|---|
| «VoiceStudio está instalado pero nunca se abrió» | Falta el entorno de Python | Paso 3: abrir VoiceStudio → «Install local runtime» |
| «El servidor de VoiceStudio se cerró al arrancar» | Entorno roto o puerto 3910 ocupado | Ver `voicestudio-server.log`. En la app: Settings → «Clean & Retry». `netstat -ano \| findstr 3910` |
| «No arrancó en 5 min» | Primer arranque con antivirus o PC lento | Reintentar. Excluir la carpeta de VoiceStudio del antivirus si la persona lo aprueba |
| Lulo ve otras voces que la app | Carpeta elegida con datos aparte | Lulo lee `runtime-location.json`; correr el diagnóstico y revisar la línea «Carpeta elegida» |
| Generación muy lenta | Sin GPU (CPU) o primer uso de un motor | Normal la primera vez. Con NVIDIA, verificar en la app que use CUDA |
| «El motor X no está instalado» | Motor sin instalar | Paso 4 |
| Audio con la palabra «laughter» | No debería pasar: Lulo quita las etiquetas que el motor no entiende | Avisar con el texto exacto |
| Dos VoiceStudio en memoria | App abierta y servidor de Lulo a la vez (~2,5 GB cada uno) | Cerrar uno. Cada motor descarga su modelo a los 15 min sin uso |
