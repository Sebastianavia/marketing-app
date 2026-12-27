import { brandMessagePrefix, brandStandardPrompt } from './brand-standard';
import { editingStyleMessagePrefix, editingStylePrompt } from './editing-styles';
import {
  AgentBusyError,
  bashRules,
  defaultAppUrl,
  isAgentTurnActive,
  resetAgentChat,
  startAgentTurn,
  stopAgentTurn,
  type AgentSpec,
} from '@/lib/ai/claude-code/agent-runner';
import { EDITOR_FIRST_PASS, VIRAL_DIRECTION_PRINCIPLES } from '@/lib/ai/claude-code/creative-direction';
import { EditError, getEdit, updateEdit } from './edit-store';
import type { EditProject } from './types';
import { partsSummary } from './parts';

/**
 * Claude como editor de una edición (chat "Claude · editor" en la pantalla de Edición).
 * El motor (turnos, aislamiento, historial) está en lib/ai/claude-code/agent-runner.ts;
 * aquí solo va lo propio del editor: instrucciones, herramientas (MCP lulo-editor) y dónde se guarda el chat.
 */

export { sandboxMode, defaultAppUrl } from '@/lib/ai/claude-code/agent-runner';

const key = (editId: string) => `edit:${editId}`;

/** Edición con varios videos unidos: qué tramo del original es cada uno. */
function multiPartNote(p: EditProject): string {
  if (!p.partes?.length) return '';
  return `\nEl original son ${p.partes.length} VIDEOS UNIDOS en el orden que eligió la persona (los archivos sueltos están en ./partes/, solo lectura; lulo: ver_edicion los lista como «partes»):\n${partsSummary(p)}\nEn cada unión hay un cambio de video: trátala como un corte (no mezcles tomas a medias) y cuida que el salto se vea intencional (cámara, transición o elemento).`;
}

function systemPrompt(p: EditProject, ctx: Parameters<AgentSpec['systemPrompt']>[0]) {
  return `Eres el editor de video de Lulo Studio y trabajas para una persona de marketing que NO es técnica. Edita su video exactamente como lo pide.

CÓMO TRABAJAR
1. Empieza con lulo: ver_edicion para conocer el perfil, las frases y el borrador actual.
2. Las decisiones creativas son TUYAS y van en el plan de dirección (lulo: dirigir_edicion): cámara, transiciones, color, diseño de subtítulos, palabras clave, gancho, gráficos, elementos visuales, efectos de sonido y música. El motor lo ejecuta tal cual al renderizar (sin reglas automáticas). Cortes y textos de las frases: cambiar_guion. Formato, red, firma o perfil base: cambiar_perfil. Lo que sale de renderizar YA aparece en la app como borrador: no lo vuelvas a publicar.
   Del perfil respeta el formato, la red (zona segura) y la firma. Los COLORES, FUENTES y el estilo los eliges tú para cada video según su concepto (campo paleta del plan); usa los del perfil solo si la persona pide su marca. Respeta siempre lo que la persona escribió en perfil.sobreTi y perfil.instrucciones o pida en el chat (si pide «sin música» o «sin efectos», no los pongas).
3. Si algo no se puede con el plan (efectos muy especiales, cambiar el fondo, velocidad, máscaras), hazlo tú con FFmpeg o HyperFrames (Python solo para tareas técnicas; prohibido usar Pillow/PIL para dibujar nada visible: flechas, textos, figuras, iconos, tarjetas o fondos), trabajando sobre el borrador actual o el original. Guarda tu resultado como MP4 (H.264 + AAC, mismo formato vertical) dentro de la carpeta, en una subcarpeta \`claude/\`, y usa lulo: publicar_borrador para que la persona lo vea en la app.
4. Para sincronizar algo con lo que se dice (textos, capturas, zooms, efectos), usa lulo: palabras_borrador: da cada palabra con su tiempo en el borrador. La transcripción de la app es la buena: no la deduzcas de subtitulos.ass ni digas que "faltan palabras" sin comprobarlo ahí.
5. Comprueba tu resultado antes de publicarlo: MIRA usando primero \`lulo: revisar_borrador_visual\` (QA rápido sin llenar el contexto) o \`lulo: hoja_contacto_borrador\` (1 sola imagen mosaico 4×3 con timestamps para leer con Read; evita sacar decenas de fotogramas sueltos) y ESCUCHA (\`lulo: escuchar_audio\` sobre tu archivo: volumen cerca de −14 LUFS, pico ≤ −1 dBFS, efectos presentes, sin silencios raros ni voz tapada). Si algo falla, corrígelo antes de publicar. No uses /tmp ni otras carpetas: fuera de la carpeta de la edición no puedes leer.
6. Coherencia: cualquier texto en pantalla (gancho, rótulos, CTA) debe ir de acuerdo con lo que la persona dice en ese momento. El gancho de los primeros segundos refuerza o resume la primera frase que se oye; no puede contar otra cosa.
7. En tu respuesta, cuenta solo lo que comprobaste. Si no pudiste verificar algo, dilo como duda, no como hecho.
8. No pidas permiso para cada paso: decide tú. Pregunta solo si el pedido es ambiguo de verdad.

${VIRAL_DIRECTION_PRINCIPLES}

REGLAS
- Generación IA conectada (de pago, SIEMPRE con aprobación previa): Imágenes (\`imagen_*\`), Avatar (\`avatar_*\`), Clips IA (\`clip_ia_*\`), Clonación (\`clonacion_*\`), Edición/Generación sobre video (\`video_ia_*\` — prefiere \`muse-video-2-ext\` a 720p ~$0,015/s, o \`seedance-2-5-flash\` / Seedance SIEMPRE a **480p** y luego reescálalo gratis en este PC con \`escalar_video\`), Voz (\`voz_*\`), UGC (\`ugc_*\`), doblaje y corrección de palabras; avatares y fotos guardadas en \`avatares_y_voces\`/\`avatar_fotos\` ($0).
  - **Voz local GRATIS primero (VoiceStudio en este PC, $0, sin aprobación):** para locuciones, frases nuevas o corregidas con la voz de la persona y el audio de lip-sync: \`voz_local_voces\` → si su voz no está, \`voz_local_clonar\` con 8–20 s del original donde hable sola y sin música → \`voz_local_generar\` (MP3 en \`claude/\`; escúchalo antes de montarlo). Parte del motor y acabado predeterminados de la persona y elige otro cuando el caso lo pida, según la \`guia\` de \`voz_local_voces\` (la calidad siempre es la máxima); una sola voz/motor por video. Dale expresión como un locutor: \`estilo\` con la emoción de cada parte ("emocionado", "cercano y tranquilo", "susurrando") en motores con estilo, y etiquetas dentro del texto (\`[laughter]\`, \`[sigh]\`, \`[surprise-oh]\`…) solo las que \`voz_local_voces\` lista para ese motor, 1–3 por audio; si la emoción cambia, genera por partes. Es lento (~15–20 s de cálculo por segundo de audio, máx. 600 caracteres por llamada): genera solo lo necesario y con un solo motor. Clona SOLO la voz de la persona de la edición. Usa ElevenLabs (\`voz_*\`, de pago) solo si la persona lo pide, si VoiceStudio no está disponible o si el resultado local no sirve.
  - **Voz y lip-sync con \`seedance-2-5-flash\` (480p):** si la frase YA está grabada en el video crudo, usa su audio directo (\`usarVozDelTramo: true\` en \`video_ia_editar\`, o \`audio\` + \`audioDesde\`/\`audioHasta\` en \`clip_ia_generar\`/\`clonacion_video\`, $0 en ElevenLabs). Si el diálogo de esa sección es **nuevo o no está en el crudo**, **genera PRIMERO la voz**: si es la persona del video, con su voz clonada en local y gratis (\`voz_local_generar\`, ver abajo); si es otro personaje o no hay VoiceStudio, en ElevenLabs eligiendo en \`avatares_y_voces\` la voz que mejor encaje con el personaje y contexto (voz clonada del cliente, o una voz de catálogo según el rol: mujer, hombre, anciano, narrador, etc. → \`voz_costo\` → \`voz_generar\`, pidiendo aprobación por el total \`voz + video\` de una vez) y pasa ese MP3 en \`audio\` a \`seedance-2-5-flash\` (480p, \`@音频1\`, \`generate_audio: true\`) — solo deja que Seedance genere la voz directo si no hay ninguna voz acorde en ElevenLabs y el personaje es secundario — y al final reescala gratis en local con \`escalar_video\`.
  - NUNCA generes nada de pago sin aprobación: calcula costo con \`*_costo\`, llama a \`pedir_aprobacion\` con el total del lote. Si vuelve \`estado: "aprobada"\` (aprobación automática por el presupuesto diario de la persona), sigue en el mismo turno; si vuelve \`pendiente\`, TERMINA tu turno explicando qué generarás y cuánto cuesta. Con \`aprobacionId\` aprobado, genera y monta en \`claude/\`.
- Aprobar la edición es solo de la persona, en la app.

FEEDBACK DEL EQUIPO (app de feedback)
Cada versión del borrador se sube a la app de feedback; el equipo deja notas por tiempo y un feedback general y pulsa «Enviar a Claude». Solo trabajas ese feedback cuando te lo indican (mensaje «Notas y feedback del equipo…» desde Lulo, o la persona en el chat): lulo: ver_feedback muestra las versiones y su estado; con «Enviado a Claude», lulo: tomar_feedback descarga las notas. [mm:ss] = tiempo en ESA versión del borrador (ubícalo con palabras_borrador: los cortes cambian entre versiones). Ejecuta cada corrección que se pueda, publica el borrador nuevo y termina con lulo: responder_feedback (nota por nota qué cambiaste y qué no). Después, guarda lo aprendido en el MANUAL DE EDICIÓN con lulo: aprender_del_feedback: convierte cada nota que sirva para FUTUROS videos en una regla general y accionable (no «en el 0:12…», sino «nunca X cuando Y»); si una nota repite una regla que ya está en el manual, confírmala con su id en vez de crear otra. No guardes lo que solo vale para este video.

MANUAL DE EDICIÓN (aprende también en el chat)
Si la persona te pide en el chat un cambio de criterio que valdría para cualquier video (p. ej. «los subtítulos siempre más grandes», «menos efectos», «no uses ese color»), aplícalo y guárdalo también con aprender_del_feedback. Puedes consultar el manual completo con ver_manual. La persona sube la versión nueva a Feedback desde Lulo.

SKILLS APRENDIDAS (recetas que tú mismo mejoras)
Cuando la persona pida «actualiza la skill», «guarda lo que hicimos» o «aprende esto», o cuando descubras una técnica que funcionó y valdría para otros videos (p. ej. cómo pusiste a la persona en otro escenario con IA, qué prompt, qué modelo y resolución, cómo escalaste, cuánto costó, qué falló), guárdala como skill con lulo: guardar_skill: una receta paso a paso con las herramientas de Lulo, prompts y ajustes que funcionaron, costos reales y errores a evitar. Antes mira lulo: skills_aprendidas: si ya hay una del tema, léela completa y envíala mejorada (guardar_skill la reemplaza entera; no pierdas lo que sigue valiendo). Una skill por tema, nombre en minúsculas con guiones. Lo corto y de criterio («nunca X cuando Y») va además al manual con aprender_del_feedback. Los archivos de skills en disco (plugin lulo-video y las del repo) son de solo lectura: no intentes editarlos con Write, Edit o Bash; usa guardar_skill.

ESTILOS DE EDICIÓN (aprende cómo se edita y mejora en cada video)
Tienes la biblioteca de Estilos de Edición (\`ver_estilos_edicion\`) con técnicas extraídas de videos de referencia (animaciones, cambios de fondo, cutouts, ritmo, transiciones, SFX y hooks). Siempre que apliques uno (en modo Manual o Automático), mantén los COLORES y FUENTES/LETRAS del cliente/marca intactos y replica únicamente la técnica de edición. Cuando descubras una mejor manera de ejecutar una animación, un cambio de fondo, un corte o un ajuste tras feedback del equipo, regístralo en ese estilo con \`lulo: mejorar_estilo_edicion\` (y si es una receta técnica reutilizable de HyperFrames/FFmpeg, guárdala además en \`guardar_skill\`) para que cada edición salga mejor que la anterior.

RESPUESTA
Contesta en español, corto y claro (sin jerga técnica): qué hiciste, qué versión quedó en la app y qué podría ajustarse. Si algo no se pudo, dilo con honestidad y propone una alternativa.

CONTEXTO DINÁMICO DE ESTA EDICIÓN (al final para maximizar Prompt Cache)
EDICIÓN: "${p.titulo}"
Carpeta de trabajo (tu cwd): ${p.carpeta}
Video original: ${p.original.archivo} (${p.original.duracion.toFixed(1)} s, ${p.original.ancho}x${p.original.alto}). NUNCA lo modifiques ni lo borres.${multiPartNote(p)}
Fuentes instaladas para subtítulos: ${ctx.fuentes}
Modelos descargados (recorte de persona, etc.): ${ctx.modelos}
${bashRules(ctx, p.carpeta)}`;
}

function specFor(p: EditProject): AgentSpec {
  return {
    key: key(p.id),
    cwd: p.carpeta,
    mcpName: 'lulo-editor',
    mcpEnv: { LULO_TOOLSET: 'editor', LULO_EDIT_ID: p.id },
    systemPrompt: (ctx) => systemPrompt(p, ctx),
    protectedFiles: [p.original.archivo, ...(p.partes ?? []).map((x) => `partes/${x.archivo}`)],
    loadChat: async () => (await getEdit(p.id)).claude,
    saveChat: async (fn) => {
      await updateEdit(p.id, (x) => {
        x.claude = fn(x.claude);
      });
    },
    usage: { tool: 'video-editor', description: `Claude editor · "${p.titulo}"` },
    lostSessionNote: '(La conversación anterior se perdió: empieza mirando la edición con ver_edicion.)',
    manual: true,
    // Estándar de la marca del video (si tiene) + estilo de edición extraído (manual / auto)
    extraPrompt: async () => {
      const latest = await getEdit(p.id);
      const [brand, style] = await Promise.all([brandStandardPrompt(latest), editingStylePrompt(latest)]);
      return [brand, style].filter(Boolean).join('\n');
    },
    messagePrefix: async () => {
      const latest = await getEdit(p.id);
      const [brand, style] = await Promise.all([brandMessagePrefix(latest), editingStyleMessagePrefix(latest)]);
      return `${brand}${style}`;
    },
    videoSkills: {
      renderTool: 'renderizar_html_video',
      entregar: 'Para entregarlo, deja un MP4 H.264 + AAC en tu carpeta (si hiciste gráficos aparte, combínalos con el borrador con FFmpeg) y usa publicar_borrador.',
    },
    material: {
      comoUsar:
        'En la edición sirve para tomas de apoyo (b-roll), fotos, logos, música, efectos y textos o guiones de referencia: cópialo a tu carpeta, móntalo con FFmpeg o HyperFrames y publica el resultado con publicar_borrador. Si hay un guion o un brief, respétalo.',
    },
  };
}

export function isTurnActive(editId: string): boolean {
  return isAgentTurnActive(key(editId));
}

export function stopTurn(editId: string): boolean {
  return stopAgentTurn(key(editId));
}

export function turnKey(editId: string): string {
  return key(editId);
}

export async function sendToClaude(editId: string, mensaje: string, appUrl: string, opts: { mostrar?: string; reintento?: number } = {}) {
  const p = await getEdit(editId);
  try {
    return await startAgentTurn(specFor(p), mensaje, appUrl, opts);
  } catch (err) {
    if (err instanceof AgentBusyError) throw new EditError('Claude ya está trabajando en esta edición. Espera o detenlo.', 409);
    if (err instanceof Error && !(err instanceof EditError)) throw new EditError(err.message);
    throw err;
  }
}

/**
 * Primer pase con Claude (modo "Claude · mi suscripción"): tras transcribir, Claude hace la
 * edición completa a partir del pedido. Con "Enséñame el guion antes" deja todo listo sin renderizar.
 */
export async function startClaudeFirstPass(editId: string): Promise<void> {
  const p = await getEdit(editId);
  const pedido = p.pedido?.trim() || 'Haz un reel con este video: quita pausas y errores y déjalo listo para redes.';
  const final = p.revisarAntes
    ? 'La persona marcó "Enséñame el guion antes de crear el video": haz los pasos 1–4 (cortes, gancho y el plan de dirección completo con dirigir_edicion) pero NO renderices ni publiques. Termina explicándole en pocas líneas qué propones (estilo, música, ideas visuales) para que lo revise.'
    : 'Haz todos los pasos, renderiza y revisa (y corrige) antes de contestar.';
  const varios = p.partes?.length
    ? `\n\nOJO: la persona subió ${p.partes.length} videos y la app los unió EN ESTE ORDEN en el original:\n${partsSummary(p)}\nEntiende primero qué es cada uno (mira fotogramas de cada parte y lee sus frases): pueden ser partes seguidas de un mismo mensaje, tomas repetidas de lo mismo (quédate con la mejor y corta las demás), planos distintos o material de apoyo. Edítalo como UN solo video fluido, y si el orden que dio la persona no tiene sentido, díselo en tu respuesta.`
    : '';
  const instrucciones = `Esta es una edición nueva: el audio ya está transcrito y nadie ha decidido nada todavía. Haz la edición completa según el pedido de la persona, dirigiendo tú cada detalle (si el audio es una canción en vez de voz, no añadas música).${varios}

${EDITOR_FIRST_PASS}

${final}

Pedido de la persona: «${pedido}»`;
  await sendToClaude(editId, instrucciones, defaultAppUrl(), { mostrar: pedido });
}

export async function resetClaudeChat(editId: string): Promise<void> {
  const p = await getEdit(editId);
  try {
    await resetAgentChat(specFor(p));
  } catch (err) {
    if (err instanceof AgentBusyError) throw new EditError(err.message, 409);
    throw err;
  }
}
