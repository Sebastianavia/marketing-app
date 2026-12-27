import path from 'path';
import { z } from 'zod';
import { errorMessage } from '@/lib/errors';
import { EFFECT_PRESETS, cloneVoice, generateLocalSpeech, listEngines, listVoices, voiceStudioStatus, VoiceStudioError } from '@/lib/voice/voicestudio';
import { editFile, getEdit, logActivity, updateEdit } from '../edit-store';
import { BridgeToolError, EDITOR_TOOL_ID, bridgeTool as tool, resolveEditFile, type EditorBridgeTool } from './shared';

/**
 * Voz local GRATIS con VoiceStudio (lib/voice/voicestudio.ts): Claude clona la voz de la persona del video
 * y genera las locuciones que necesite en `claude/`. $0, sin aprobación. Lulo arranca VoiceStudio sin ventana.
 */

function wrap(err: unknown): never {
  if (err instanceof VoiceStudioError) throw new BridgeToolError(err.message, err.status);
  throw err;
}

const vozLocalVoces = tool({
  name: 'voz_local_voces',
  description:
    'VoiceStudio local (GRATIS, en este PC): estado, voces clonadas (id, nombre, idioma) y MOTORES instalados con sus etiquetas de expresión ' +
    'y si aceptan emoción por descripción (estilo). El primero (predeterminado: true) es el que eligió la persona: úsalo salvo que pida otro. Úsalo antes de voz_local_generar. $0.',
  schema: z.object({}),
  run: async () => {
    const estado = await voiceStudioStatus();
    if (!estado.instalado && !estado.activo) return { disponible: false, nota: estado.mensaje };
    try {
      const [voces, motores] = await Promise.all([listVoices(), listEngines()]);
      return { disponible: true, estado: estado.mensaje, voces, motores, motorRecomendado: motores[0]?.id ?? null };
    } catch (err) {
      return { disponible: false, nota: errorMessage(err) };
    }
  },
});

const vozLocalClonar = tool({
  name: 'voz_local_clonar',
  description:
    'Clona GRATIS en VoiceStudio la voz de la PERSONA DE ESTA EDICIÓN (solo ella o una muestra que la persona dio; nunca voces ajenas). ' +
    'Por defecto usa el video original; elige con desde/hasta 8–20 s donde hable sola, clara y sin música (mira palabras/frases). ' +
    'Devuelve vozId para voz_local_generar. Antes mira voz_local_voces: si ya existe su voz, reutilízala. $0.',
  schema: z.object({
    nombre: z.string().trim().min(2).max(80).describe('Nombre de la voz, p. ej. el nombre de la persona.'),
    archivo: z.string().optional().describe('Audio o video de la carpeta de la edición. Vacío = video original.'),
    desde: z.number().min(0).optional().describe('Segundo inicial de la muestra (en ese archivo).'),
    hasta: z.number().min(0).optional().describe('Segundo final (máx. 20 s después de desde).'),
    idioma: z.string().max(10).default('es'),
    transcripcion: z.string().max(1000).optional().describe('Texto exacto de la muestra (mejora la clonación). Vacío = VoiceStudio lo transcribe.'),
  }),
  run: async (editId, input) => {
    const p = await getEdit(editId);
    const src = input.archivo ? await resolveEditFile(p, input.archivo) : editFile(p, p.original.archivo);
    if (input.hasta !== undefined && input.desde !== undefined && input.hasta <= input.desde) throw new BridgeToolError('`hasta` debe ser mayor que `desde`.');
    const voz = await cloneVoice({ nombre: input.nombre, audioPath: src, idioma: input.idioma, transcripcion: input.transcripcion, desde: input.desde, hasta: input.hasta }).catch(wrap);
    await updateEdit(editId, (q) => logActivity(q, `Claude clonó la voz «${voz.nombre}» en VoiceStudio (local, gratis).`));
    return { vozId: voz.id, nombre: voz.nombre, transcripcionDeLaMuestra: voz.transcripcion, nota: 'Escucha un audio de prueba antes de usarla en todo el video.' };
  },
});

const vozLocalGenerar = tool({
  name: 'voz_local_generar',
  description:
    'Genera GRATIS una locución MP3 con VoiceStudio en este PC (voz clonada con voz_local_clonar o de voz_local_voces) y la guarda en `claude/`. ' +
    'Sirve para locuciones, frases nuevas con la voz de la persona y el audio de lip-sync (pásalo en `audio` a seedance-2-5-flash). ' +
    'Siempre con la mejor calidad configurada (máximos pasos, 24 bits, sin ruido, revisión de texto perdido). ' +
    'EXPRESIÓN: (1) `estilo` = emoción/entrega en lenguaje natural ("alegre y enérgico", "susurrando con suspenso", "serio y pausado") en motores con estilo (VoxCPM2); ' +
    '(2) etiquetas DENTRO del texto donde ocurren, solo las que lista voz_local_voces para ese motor (OmniVoice: [laughter], [sigh], [surprise-oh], [question-ah]…). ' +
    'Úsalas con medida: 1–3 por audio, donde la persona realmente lo haría. ' +
    'MUY lento con calidad máxima: ~15–20 s de cálculo por segundo de audio (la primera llamada de un motor carga el modelo; no alternes motores sin necesidad). Máx. 600 caracteres (~40 s de audio) por llamada: parte por frases o por cambio de emoción. ' +
    'Si vuelve `textoPerdido`, regenera esa parte. Escucha el resultado (escuchar_audio) antes de montarlo. $0.',
  schema: z.object({
    texto: z.string().trim().min(1).max(600).describe('Lo que se dice, con puntuación que marque las pausas y, si el motor las tiene, etiquetas como [laughter] donde ocurren.'),
    vozId: z.string().min(2).max(64).describe('id de voz_local_voces / voz_local_clonar.'),
    idioma: z.string().max(10).default('es'),
    motor: z.string().max(40).optional().describe('id de motor de voz_local_voces. Vacío = el predeterminado de la persona (recomendado).'),
    estilo: z.string().max(300).optional().describe('Emoción/entrega en lenguaje natural (solo motores con estilo).'),
    efecto: z.enum(EFFECT_PRESETS).optional().describe('Acabado. Vacío = el predeterminado de la persona. Opciones: broadcast (parejo y claro para redes), podcast (íntimo), cinematic (con aire), warm, bright, raw (sin procesar, si vas a mezclar tú).'),
    velocidad: z.number().min(0.7).max(1.4).optional().describe('1 = normal.'),
  }),
  run: async (editId, input) => {
    const p = await getEdit(editId);
    const rel = path.join('claude', `voz-local-${Date.now()}.mp3`);
    const r = await generateLocalSpeech({ ...input, tool: EDITOR_TOOL_ID, editId, destino: path.join(/*turbopackIgnore: true*/ p.carpeta, rel) }).catch(wrap);
    await updateEdit(editId, (q) => logActivity(q, `Claude generó una locución local con VoiceStudio · ${r.motor} (${r.segundos.toFixed(1)} s, gratis).`));
    return {
      audio: rel.replace(/\\/g, '/'),
      segundos: r.segundos,
      motor: r.motor,
      ...(r.textoPerdido ? { textoPerdido: r.textoPerdido, aviso: 'El motor se saltó este texto: regenéralo.' } : {}),
      costoUSD: 0,
    };
  },
});

export const BRIDGE_LOCAL_VOICE_TOOLS: EditorBridgeTool[] = [vozLocalVoces, vozLocalClonar, vozLocalGenerar];
