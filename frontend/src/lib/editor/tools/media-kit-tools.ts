import fs from 'fs/promises';
import fsSync from 'fs';
import path from 'path';
import { z } from 'zod';
import { FONT_SUGGESTIONS, SUBTITLE_STYLES, formatSize } from '@/config/editor-looks';
import { errorMessage } from '@/lib/errors';
import { getEdit, logActivity, updateEdit } from '../edit-store';
import { normalizeProfile } from '../profile-store';
import { fontsDir } from '../media';
import { subtitleWords, totalDuration } from '../timeline';
import { editIntervals } from '../cuts';
import {
  AUDIO_EXT,
  CAMERA_TYPES,
  DirectionError,
  DirectionInputSchema,
  ELEMENT_ENTRIES,
  ELEMENT_MODES,
  ELEMENT_POSITIONS,
  IMAGE_EXT,
  KEY_EFFECTS,
  RHYTHM_BUDGET,
  TRANSITION_TYPES,
  VIDEO_EXT,
  directionInFinal,
  editAsset,
  prepareDirection,
} from '../direction';
import { SFX_CATALOG } from '../sfx';
import { MUSIC_CATALOG } from '../music';
import { listMusic, musicDir } from '../audio';
import { LOUDNESS_BY_NETWORK } from '../audio-metrics';
import { AMBIENT_INFO, VOICE_FX_INFO } from '../voice';
import { detectBeats, generatedBeats, type BeatGrid } from '../beats';
import { PersonUnavailable, ensurePersonTrack, lightStats, matchLightFilter, measureShake, personSummary } from '../person';
import { KIT_CATALOG, KitError, KitInputSchema, buildKitPiece, changeZones, designCover } from '../kit/kit';
import { loadBrands } from '../kit/brands';
import { AUDIO_KINDS, LibrarySearchSchema, addClaudeAudio, ensureLocal, findItem, libraryForClaude, loadLibrary } from '../audio-library';
import { installGoogleFont, listFonts } from '../fonts';
import { PaidError, spendApproval } from '../paid';
import { canVerifyFree, verifyCost, verifyFinalAudio } from '../verify-audio';
import { AgentToolError, assertIdle, editPlate, planBeats, tool, type AgentTool } from './shared';

const catalogoEdicion = tool({
  name: 'catalogo_edicion',
  description:
    'Todo lo que puedes usar en el plan de dirección (dirigir_edicion): efectos de sonido con cuándo usar cada uno, estilos de música (BPM y para qué), movimientos de cámara, transiciones, modos de elementos visuales, animaciones de subtítulos, efectos de palabra clave, fuentes, música propia de la persona y los archivos (imágenes, videos, audios) que hay en la carpeta de la edición. $0.',
  schema: z.object({}),
  run: async (editId) => {
    const p = await getEdit(editId);
    const walk = async (dir: string, depth: number): Promise<string[]> => {
      const out: string[] = [];
      for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
        if (e.name.startsWith('.') || e.name === '_src' || /^(plate|voz|matte|caras|borrador|portada|musica|sfx|mezcla|master|video-sin-audio|ambiente-pista)/.test(e.name)) continue;
        const full = path.join(/*turbopackIgnore: true*/ dir, e.name);
        if (e.isDirectory() && depth < 4) out.push(...(await walk(full, depth + 1)));
        else if (e.isFile()) out.push(path.relative(p.carpeta, full).split(path.sep).join('/'));
      }
      return out;
    };
    const files = (await walk(p.carpeta, 0)).filter((f) => f !== p.original.archivo);
    const of = (exts: string[]) => files.filter((f) => exts.includes(path.extname(f).toLowerCase())).slice(0, 150);
    const fuentesPropias = (await fs.readdir(await fontsDir()).catch(() => [] as string[])).filter((f) => /\.(ttf|otf)$/i.test(f));
    return {
      efectosDeSonido: SFX_CATALOG,
      musicaGenerada: MUSIC_CATALOG,
      musicaPropia: { carpeta: await musicDir(), archivos: await listMusic() },
      camara: {
        tipos: CAMERA_TYPES,
        explicacion:
          'plano = encuadre fijo con ese zoom (cambiar de plano entre tramos = corte de ángulo); punch = acercamiento brusco (0,12 s) para enfatizar; acercar/alejar = movimiento suave de zoom a zoomFinal; paneo = mueve el centro de x a xFinal; sacudida = temblor que se apaga (golpes, sorpresas). zoom 1 = normal, 1,15 medio, 1,3 primer plano, 1,5+ muy cerrado. x/y −1…1 mueven el centro respecto a la cara. Los tramos no se pueden pisar; fuera de ellos el encuadre es normal.',
      },
      transiciones: {
        tipos: TRANSITION_TYPES,
        explicacion:
          'flash = destello blanco; negro = fundido a negro breve; glitch = desfase RGB; desenfoque = blur; barrido = desenfoque de movimiento horizontal (cambio de lugar o escena). Centradas en t, con su duración (0,15–0,4 s suele ir bien). Sin transición = corte seco.',
      },
      elementos: {
        modos: ELEMENT_MODES,
        posiciones: ELEMENT_POSITIONS,
        entradas: ELEMENT_ENTRIES,
        explicacion:
          'capa = gráfico a pantalla completa CON TRANSPARENCIA encima de la persona (lo ideal para ayudas visuales hechas con HyperFrames: render en .mov 1080×1920 transparente, con su animación de entrada y salida); pantalla_completa = el archivo tapa el video (b-roll, captura); pantalla_dividida = el archivo ocupa la mitad (posicion arriba/abajo) y la persona se encuadra en la otra mitad con su cara (los subtítulos van a la unión); flotante = recuadro (tamano = ancho respecto al video; borde opcional). Archivos de la carpeta de la edición.',
        formatos: [...IMAGE_EXT, ...VIDEO_EXT],
      },
      subtitulos: {
        animaciones: SUBTITLE_STYLES.map((x) => ({ id: x.id, que: x.hint })),
        efectosPalabraClave: KEY_EFFECTS,
        fuentesSugeridas: FONT_SUGGESTIONS,
        fuentesPropias,
        nota: 'Puedes cambiar cualquier campo de los subtítulos del perfil (fuente, tamano, colores, grosorBorde, caja, posicion, palabrasPorLinea, mayusculas, escalaClave) y además sombra/colorSombra. posicion «cara» = justo bajo el mentón, siguiendo el zoom y el encuadre (en pantalla dividida en la mitad de la persona; sin la persona en cuadro, al 68 % del alto). sombraSuave: true = sombra negra desenfocada en vez de borde. Fuentes que no estén: instalar_fuente.',
      },
      archivosEnLaCarpeta: { imagenes: of(IMAGE_EXT), videos: of(VIDEO_EXT), audios: of(AUDIO_EXT) },
      estructura: {
        pausas: 'Silencio dramático: [{t, duracion 0,25–3, zoom, capa?}] → fotograma congelado (zoom lento) y silencio TOTAL justo antes del remate; con capa (un trazo del kit: flecha o círculo) se dibuja una anotación encima mientras está congelado («mira esto»). 1–2 por video como mucho.',
        arranque: 'Arranque en frío: {desde, hasta (≤ 4,5 s), transicion corte|flash} → ese tramo se repite al inicio como avance y luego empieza el video. Usa el momento más fuerte o intrigante.',
        bucle: 'bucle: true → el final enlaza con el inicio sin silencio ni cola de música. Escribe/corta el cierre para que la última frase lleve a la primera e iguala encuadre y zoom del final con los del inicio.',
        progreso: 'Listas: {tipo barra|contador|ambos, marcas: [segundo en que empieza cada ítem], etiqueta?, color?} → barra que crece arriba y «PASO 2/5» que cambia en cada ítem.',
        colaFinal: 'colaFinal: segundos de aire después de la última palabra (p. ej. 0,8): sigue el plano real y, si el original acaba antes, el último fotograma se queda quieto.',
        tiempos: 'Todo en segundos de la línea PRINCIPAL (palabras_borrador); el borrador final dura más si hay avance o pausas.',
      },
      sonido: {
        voz: {
          campo: 'voz: {mejorar, respiraciones, efectos: [{desde, hasta, efecto}]}',
          mejorar: 'true (por defecto) = presencia a 3,5 kHz + de-esser: la voz se entiende mejor en el móvil.',
          respiraciones: 'true (por defecto) = baja 12 dB los huecos entre palabras (respiraciones, chasquidos de boca). Ponlo en false si el silencio es parte del ritmo.',
          efectos: Object.fromEntries(Object.entries(VOICE_FX_INFO).map(([k, v]) => [k, v.uso])),
          regla: 'Efecto de voz = recurso puntual (1–3 por video, 0,5–4 s cada uno), siempre por un motivo narrativo.',
        },
        ambientes: {
          campo: 'ambientes: [{desde, hasta, tipo, archivo?, bajoVozDb}]',
          sintetizados: AMBIENT_INFO,
          archivo: 'tipo «archivo» con archivo: «biblioteca:<id>» (tipo ambiente de biblioteca_audio) o ruta de la carpeta.',
          nivel: 'bajoVozDb 24–32: se siente, no se escucha. Un ambiente bajo la voz da «lugar» al video; quítalo en los tramos con música fuerte.',
        },
        bibliotecaDelEquipo: 'Música, efectos y ambientes reales que subió el equipo, con etiquetas de ánimo/colección/categoría y BPM: mira biblioteca_audio (primero sin filtros para ver el vocabulario) y úsalos con archivo «biblioteca:<id>» en sonidos (tipo archivo), musica (modo archivo) o ambientes.',
        beats: 'beats_musica da la cuadrícula de la música del plan (o de un archivo): corta, haz punch y mete efectos EN el beat; los cambios grandes al inicio de compás; los «drops» en los golpes.',
        velocidad: 'elementos[].velocidad: 0,5 = cámara lenta (momento emotivo, detalle de producto), 2–4 = rápido (proceso, timelapse). Solo en videos de apoyo, nunca en la persona hablando.',
        volumenFinal: { porRed: LOUDNESS_BY_NETWORK, nota: 'Por defecto según la red del perfil. Puedes subirlo a −12/−11 LUFS en TikTok si el video es muy enérgico; nunca por encima de −9.' },
      },
      imagenYCamara: {
        reencuadre: 'camaraSigueCara (por defecto true): con zoom, la cámara sigue la cara en cada momento (pista de persona), no un centro fijo.',
        seguir: 'elementos[].seguir cara|mano_izquierda|mano_derecha (flotante o capa) + seguirDx/seguirDy; en capa, seguirAncla = punto de la capa que se pega (crea la pieza del kit en x=0,5, y=0,5). Mira pista_persona: solo cuando la mano se ve.',
        detrasDePersona: 'elementos[].detrasDePersona: la persona queda DELANTE del elemento (gráfica, texto o imagen detrás de ella). Va dentro de la escena: se mueve con la cámara.',
        persona: 'persona: [{desde, hasta, efecto desenfocar_fondo (intensidad 8–30, «cámara cara» en un plano cerrado) | cambiar_fondo (fondo #RRGGBB o archivo: marca un cambio de tema) | clon (clonDesde = segundo de otro momento, clonLado, clonEscala, espejo: «el yo que no publica vs el que sí»)}]. Recursos puntuales, 2–6 s.',
        movimientos: 'pista_persona da los movimientos amplios del cuerpo: buenos puntos para cortar, transicionar (mano que cruza = corte «tapado») o lanzar un efecto.',
        estabilizar: 'estabilizar: true si analizar_imagen dice que tiembla (vidstab, dos pasadas).',
        igualarLuz: 'igualarLuz: true si las tomas no casan de luz o tinte.',
      },
      vozEIdioma: {
        segundoIdioma: 'segundoIdioma: {idioma, frases: [{id (de ver_edicion), texto traducido}], escala 0,4–0,9, color}: línea más pequeña bajo cada subtítulo. Gratis: traduces tú.',
        correcciones: 'corregir_palabra (de pago, con aprobación): la voz clonada dice el texto correcto en un tramo; tapa el labio con un cambio de plano o un elemento.',
        doblaje: 'doblar_video (de pago, con aprobación): todo el video en otro idioma con su voz y subtítulos nuevos.',
      },
      kitDeGraficos: { tipos: KIT_CATALOG, como: 'kit_grafico crea la pieza (.mov transparente en kit/) con la paleta del plan; colócala como elemento «capa». Una anotación (trazo) puede ir sobre un silencio dramático: pausas[].capa.' },
      paleta: 'Elige TÚ la paleta de este video (primario, acento, secundario, texto, fondo) en el campo paleta del plan: se aplica a subtítulos, gancho y gráficos. No estás atado a los colores del perfil.',
      presupuestoDeRitmo: RHYTHM_BUDGET,
      tiempos: 'Todas las marcas de tiempo del plan son del VIDEO FINAL: sácalas de palabras_borrador.',
    };
  },
});

const bibliotecaAudio = tool({
  name: 'biblioteca_audio',
  description:
    'Biblioteca de audio DEL EQUIPO (compartida): música, efectos, ambientes y audios virales reales que subió el equipo, con etiquetas de ánimo, colección y categoría y BPM de la música. Sin texto ni etiquetas devuelve el VOCABULARIO. Úsalos en dirigir_edicion con archivo «biblioteca:<id>». $0.',
  schema: LibrarySearchSchema,
  run: async (_editId, input) => {
    const { biblioteca, compartida, aviso } = await loadLibrary();
    const r = libraryForClaude(biblioteca, input);
    return {
      compartida,
      ...(aviso ? { aviso } : {}),
      ...r,
      ...(r.total
        ? {}
        : { nota: 'No hay nada con esos filtros: quita alguno, prueba otra etiqueta del vocabulario (llama sin texto ni etiquetas) o usa los efectos y la música generados por la app (catalogo_edicion).' }),
    };
  },
});

const guardarEnBiblioteca = tool({
  name: 'guardar_en_biblioteca',
  description:
    'Suma a la biblioteca de audio DEL EQUIPO un audio que bajaste de internet (origen «descargado») o que creaste tú (origen «creado»), para que sirva en otros videos. $0.',
  schema: z.object({
    archivo: z.string().min(1).max(300),
    origen: z.enum(['descargado', 'creado']),
    nombre: z.string().max(80).optional(),
    tipo: z.enum(AUDIO_KINDS).optional(),
    etiquetas: z.array(z.string().max(30)).max(8).optional(),
    nota: z.string().max(300).optional(),
    fuente: z.string().max(300).optional(),
  }),
  run: async (editId, input) => {
    const carpeta = (await getEdit(editId)).carpeta;
    const abs = path.resolve(carpeta, input.archivo);
    if (!abs.startsWith(path.resolve(carpeta) + path.sep)) throw new AgentToolError('El archivo tiene que estar dentro de la carpeta de la edición.');
    const it = await addClaudeAudio(abs, input);
    if (!it) return { ok: false, nota: 'No se guardó: no es un audio válido, ya está en la biblioteca (misma huella) o es un recorte de un audio de la biblioteca.' };
    return { ok: true, ref: `biblioteca:${it.id}`, nombre: it.nombre, carpeta: it.pack, tipo: it.tipo, etiquetas: it.etiquetas };
  },
});

const beatsMusica = tool({
  name: 'beats_musica',
  description:
    'Cuadrícula de beats de la música (en segundos del video, línea principal): bpm, cada tiempo (beats), inicio de compás (compases) y golpes fuertes (golpes/«drops»). Úsala para cortar, hacer punch y poner efectos EN el beat. $0.',
  schema: z.object({
    desde: z.number().min(0).optional(),
    hasta: z.number().min(0).optional(),
    archivo: z.string().max(300).optional(),
    inicioArchivo: z.number().min(0).max(600).default(0),
    estilo: z.enum(Object.keys(MUSIC_CATALOG) as [keyof typeof MUSIC_CATALOG, ...Array<keyof typeof MUSIC_CATALOG>]).optional(),
  }),
  run: async (editId, input) => {
    const p = await getEdit(editId);
    const intervals = editIntervals(p, normalizeProfile(p.perfil).ritmo);
    const total = totalDuration(intervals);
    let res: { grid: BeatGrid; musica: string } | null = null;
    if (input.estilo) res = { grid: generatedBeats(input.estilo, total), musica: `generada ${input.estilo}` };
    else if (input.archivo) {
      let abs: string;
      const ref = /^biblioteca:([a-z0-9]+)$/i.exec(input.archivo);
      if (ref) abs = await ensureLocal(await findItem(ref[1]));
      else {
        const own = path.join(/*turbopackIgnore: true*/ await musicDir(), path.basename(input.archivo));
        abs = !/[\\/]/.test(input.archivo) && fsSync.existsSync(own) ? own : editAsset(p.carpeta, input.archivo);
      }
      if (!fsSync.existsSync(abs)) throw new AgentToolError(`No encuentro «${input.archivo}».`);
      res = { grid: await detectBeats(abs, input.inicioArchivo, total), musica: path.basename(abs) };
    } else res = await planBeats(p);
    if (!res) throw new AgentToolError('El plan no tiene música: indica archivo o estilo, o pon música en dirigir_edicion.');
    const a = input.desde ?? 0;
    const b = input.hasta ?? total;
    const win = (xs: number[]) => xs.filter((t) => t >= a && t <= b);
    const g = res.grid;
    const beats = win(g.beats);
    return {
      musica: res.musica,
      bpm: g.bpm,
      segundosPorBeat: Math.round((60 / g.bpm) * 1000) / 1000,
      ...(g.confianza !== undefined ? { confianza: g.confianza } : {}),
      beats: beats.slice(0, 240),
      ...(beats.length > 240 ? { nota: 'Hay más beats: pide un tramo con desde/hasta.' } : {}),
      compases: win(g.compases),
      golpes: win(g.golpes),
      consejo:
        g.fuente === 'archivo' && (g.confianza ?? 0) < 0.35
          ? 'La pulsación de esta música no es clara (confianza baja): guíate por los golpes, no por la cuadrícula.'
          : 'Cortes y punch en beats; cambios de sección y entradas grandes al inicio de compás; efectos de impacto en los golpes. La voz manda: no partas una palabra por caer en el beat.',
    };
  },
});

const kitGrafico = tool({
  name: 'kit_grafico',
  description:
    'Kit de gráficos de Lulo: piezas animadas con la paleta del video, listas en segundos y con calidad constante (HyperFrames por debajo, .mov transparente en kit/). Tipos: ' +
    Object.entries(KIT_CATALOG)
      .map(([k, v]) => `${k} — ${v}`)
      .join(' | ') +
    ' Devuelve el archivo y el elemento listo para el plan (modo «capa»). Con colocarEn (segundo del video final) y agregar: true se añade solo al plan. La misma pieza no se vuelve a renderizar. $0.',
  schema: KitInputSchema,
  run: async (editId, input) => {
    const p = await getEdit(editId);
    const intervals = editIntervals(p, normalizeProfile(p.perfil).ritmo);
    const words = subtitleWords(p.frases, intervals);
    let r;
    try {
      r = await buildKitPiece(p, input, words);
    } catch (err) {
      if (err instanceof KitError) throw new AgentToolError(err.message, err.status);
      throw err;
    }
    const hideSubs = input.tipo === 'texto_kinetico' || input.tipo === 'capitulo';
    const elemento =
      input.colocarEn !== undefined
        ? { archivo: r.archivo, modo: 'capa' as const, desde: input.colocarEn, hasta: Math.round((input.colocarEn + r.duracion) * 100) / 100, ...(hideSubs ? { ocultarSubtitulos: true } : {}) }
        : undefined;
    let agregado = false;
    if (input.agregar && elemento) {
      const total = totalDuration(intervals);
      const prev = p.direccion ? directionInFinal(p.direccion, intervals, total).elementos ?? [] : [];
      const lib = await musicDir();
      await updateEdit(editId, (q) => {
        assertIdle(q);
        try {
          const res = prepareDirection(q, DirectionInputSchema.parse({ elementos: [...prev, elemento] }), intervals, total, q.direccion, lib);
          q.direccion = res.direccion;
        } catch (err) {
          if (err instanceof DirectionError) throw new AgentToolError(err.message);
          throw err;
        }
        logActivity(q, `Claude añadió una pieza del kit (${input.tipo}).`);
      });
      agregado = true;
    }
    return {
      ok: true,
      ...r,
      ...(elemento ? { elemento } : {}),
      agregadoAlPlan: agregado,
      siguiente: agregado
        ? 'Ya está en el plan. Añade su sonido (pop, swish, click…) en sonidos y renderiza cuando termines.'
        : 'Ponlo en dirigir_edicion → elementos como { archivo, modo: "capa", desde, hasta } (o vuelve a llamar con colocarEn y agregar: true). Míralo con fotogramas si dudas.',
    };
  },
});

const zonasDeCambio = tool({
  name: 'zonas_de_cambio',
  description:
    'Analiza una grabación de pantalla (archivo de la carpeta) y devuelve dónde y cuándo cambia algo: tramos con su recuadro (x, y, w, h de 0 a 1) y un zoom sugerido. Úsalo para los enfoques (zoom + cursor + clic) de kit_grafico tipo «pantalla». $0.',
  schema: z.object({ archivo: z.string().min(1).max(300) }),
  run: async (editId, input) => {
    const p = await getEdit(editId);
    let abs: string;
    try {
      abs = editAsset(p.carpeta, input.archivo);
    } catch (err) {
      throw new AgentToolError(err instanceof Error ? err.message : String(err));
    }
    if (!fsSync.existsSync(abs)) throw new AgentToolError(`No existe «${input.archivo}» en la carpeta de la edición.`);
    const zonas = await changeZones(abs);
    return {
      zonas,
      nota: zonas.length
        ? 'Para «pantalla»: enfoques [{ t: desde de la zona (relativo al inicio de la pieza, restando inicioVideo), x, y, zoom }]. Varias zonas seguidas en el mismo sitio = un solo enfoque.'
        : 'No hay cambios claros: la pantalla está quieta (usa un enfoque al punto que se nombra en la voz).',
    };
  },
});

const disenarPortada = tool({
  name: 'disenar_portada',
  description:
    'Diseña la portada del borrador actual: un fotograma LIMPIO del video base (t = segundo de la línea principal, como en palabras_borrador; sin subtítulos ni gráficos) con la persona recortada (MediaPipe, si está instalado), texto GRANDE detrás de ella con la paleta del video y palabras destacadas. $0.',
  schema: z.object({
    t: z.number().min(0).max(3600),
    texto: z.string().trim().min(2).max(60),
    destacar: z.array(z.string().max(30)).max(4).default([]),
    posicion: z.enum(['arriba', 'abajo']).default('arriba'),
    recorte: z.boolean().default(true),
    fuente: z.string().max(60).optional(),
  }),
  run: async (editId, input) => {
    const p = await getEdit(editId);
    assertIdle(p);
    const { plate } = await editPlate(p);
    let r;
    try {
      r = await designCover(p, { ...input, frame: plate });
    } catch (err) {
      if (err instanceof KitError) throw new AgentToolError(err.message, err.status);
      throw err;
    }
    await updateEdit(editId, (q) => {
      if (q.borrador && q.borrador.version === p.borrador?.version) q.borrador.portada = r.archivo;
      logActivity(q, 'Claude diseñó la portada.');
    });
    return { ok: true, ...r, siguiente: `Mírala (Read ${r.archivo}) y corrígela si hace falta.` };
  },
});

const pistaPersona = tool({
  name: 'pista_persona',
  description:
    'Analiza a la persona con MediaPipe (una vez por video; luego queda en caché): cara, manos y movimientos amplios del cuerpo con su segundo exacto en la línea principal. $0.',
  schema: z.object({}),
  run: async (editId) => {
    const p = await getEdit(editId);
    assertIdle(p);
    const { key, plate, total, perfil } = await editPlate(p);
    const { width: W, height: H } = formatSize(perfil.formato);
    try {
      const r = await ensurePersonTrack({ carpeta: p.carpeta, plate, key, W, H, frames: Math.round(total * 30) });
      return { ok: true, nueva: r.nueva, ...personSummary(r.track), nota: 'Tiempos de la línea principal (palabras_borrador). manos: % del video en que se ve cada mano (izquierda/derecha de la persona).' };
    } catch (err) {
      if (err instanceof PersonUnavailable) throw new AgentToolError(err.message, 503);
      throw err;
    }
  },
});

const analizarImagen = tool({
  name: 'analizar_imagen',
  description: 'Mide temblor de cámara y brillo/tinte entre tramos para decidir si conviene estabilizar o igualarLuz. $0.',
  schema: z.object({}),
  run: async (editId) => {
    const p = await getEdit(editId);
    assertIdle(p);
    const { plate, intervals } = await editPlate(p);
    const shake = await measureShake(p.carpeta, plate).catch(() => null);
    const tramos = intervals.map((iv) => [iv.out, iv.out + (iv.e - iv.s)] as [number, number]);
    const luz = await lightStats(p.carpeta, plate, tramos).catch(() => []);
    const lm = matchLightFilter(luz);
    const r1 = (n: number) => Math.round(n * 10) / 10;
    const ys = luz.map((x) => x.y);
    return {
      temblor: shake ?? { nota: 'Este FFmpeg no trae vidstab: no se puede medir (la estabilización usaría deshake).' },
      luz: {
        tramos: luz.length,
        brillo: ys.length ? { min: r1(Math.min(...ys)), max: r1(Math.max(...ys)) } : null,
        tramosQueSeDesvian: lm.ajustados,
      },
      recomendacion: [
        shake && shake.nivel === 'tiembla' ? 'estabilizar: true (la cámara tiembla).' : shake && shake.nivel === 'leve' ? 'Temblor leve: estabiliza solo si vas a hacer zoom fuerte.' : 'No hace falta estabilizar.',
        lm.ajustados ? `igualarLuz: true (${lm.ajustados} tramo(s) con otra luz o tinte).` : 'La luz es pareja entre tramos.',
      ],
    };
  },
});

const instalarFuente = tool({
  name: 'instalar_fuente',
  description: 'Instala una fuente de Google Fonts (OFL) en la carpeta de fuentes de Lulo en los pesos pedidos. Sin argumentos lista las instaladas. $0.',
  schema: z.object({ familia: z.string().max(40).optional(), pesos: z.array(z.number().int().min(100).max(900)).max(6).default([400]) }),
  run: async (_editId, input) => {
    if (!input.familia) return { instaladas: await listFonts() };
    try {
      return { ok: true, instaladas: await installGoogleFont(input.familia, input.pesos) };
    } catch (err) {
      throw new AgentToolError(errorMessage(err, 'No se pudo instalar la fuente.'), 400);
    }
  },
});

const verificarAudioFinal = tool({
  name: 'verificar_audio_final',
  description: 'Transcribe el audio del BORRADOR y lo compara con el guion que debería sonar (gratis con Whisper local; ElevenLabs requiere aprobacionId).',
  schema: z.object({ aprobacionId: z.string().optional() }),
  run: async (editId, input) => {
    const p = await getEdit(editId);
    assertIdle(p);
    if (!p.borrador) throw new AgentToolError('Primero renderiza un borrador.');
    const free = await canVerifyFree();
    if (!free) {
      const cost = verifyCost(p.borrador.duracion);
      if (!input.aprobacionId) return { necesitaAprobacion: true, costoUSD: cost, nota: `Whisper local no está instalado: con ElevenLabs cuesta ~$${cost.toFixed(4)}. Pide aprobación (pedir_aprobacion) y vuelve a llamar con su aprobacionId.` };
      try {
        await spendApproval(editId, input.aprobacionId, cost);
      } catch (err) {
        if (err instanceof PaidError) throw new AgentToolError(err.message, err.status);
        throw err;
      }
    }
    try {
      return await verifyFinalAudio(p, !free);
    } catch (err) {
      throw new AgentToolError(errorMessage(err, 'No se pudo verificar el audio.'), 500);
    }
  },
});

const marcasTool = tool({
  name: 'marcas',
  description: 'Marcas guardadas por el equipo (logo, colores, tipografía, lema, usuario y CTA) para hacer su intro o su cierre con kit_grafico tipo «marca». $0.',
  schema: z.object({}),
  run: async () => {
    const { marcas, compartidas, aviso } = await loadBrands();
    return {
      compartidas,
      ...(aviso ? { aviso } : {}),
      marcas: marcas
        .filter((m) => m.estado === 'activa')
        .map((m) => ({
          id: m.id,
          nombre: m.nombre,
          colores: m.colores,
          fuente: m.fuente,
          lema: m.lema,
          usuario: m.usuario,
          cta: m.cta,
          nota: m.nota,
          conLogo: !!m.logoExt,
          tieneEstandarDeEdicion: !!m.estandar?.trim(),
        })),
    };
  },
});

export const MEDIA_AND_KIT_TOOLS: AgentTool[] = [
  catalogoEdicion,
  bibliotecaAudio,
  guardarEnBiblioteca,
  beatsMusica,
  kitGrafico,
  zonasDeCambio,
  marcasTool,
  disenarPortada,
  pistaPersona,
  analizarImagen,
  instalarFuente,
  verificarAudioFinal,
];
