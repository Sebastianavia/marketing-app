import { z } from 'zod';
import { errorMessage } from '@/lib/errors';
import { getStoredVoices } from '@/lib/storage/voice-storage';
import { getEdit, logActivity, updateEdit } from '../edit-store';
import { normalizeProfile } from '../profile-store';
import { editIntervals } from '../cuts';
import { totalDuration } from '../timeline';
import { musicDir } from '../audio';
import { DirectionError, DirectionInputSchema, directionInFinal, prepareDirection } from '../direction';
import { NETWORKS, NETWORK_LABEL, OutputError, PostInputSchema, VariantInputSchema, exportForNetwork, renderVariant } from '../outputs';
import { scoreEdit } from '../score';
import { DUB_LANGS, PaidError, correctionCost, dubDraft, dubEstimate, generateCorrection, requestApproval, spendApproval } from '../paid';
import { applyBackgroundReport, detectBackgroundVoices } from '../voices';
import { ENGINE_LIMITS, brandOf } from '../brand-standard';
import { cutWordsByText, detectRestarts } from '../restarts';
import { AgentToolError, assertIdle, tool, type AgentTool } from './shared';

const crearVariante = tool({
  name: 'crear_variante',
  description:
    'Renderiza una VARIANTE del borrador actual sin tocarlo (ganchos A/B o versión corta/larga). Tarda como un render. $0.',
  schema: VariantInputSchema,
  run: async (editId, input) => {
    const p = await getEdit(editId);
    assertIdle(p);
    let v;
    try {
      v = await renderVariant(p, input);
    } catch (err) {
      if (err instanceof OutputError) throw new AgentToolError(err.message, err.status);
      throw err;
    }
    await updateEdit(editId, (q) => {
      q.variantes = [...(q.variantes ?? []).filter((x) => x.id !== v.id), v];
      logActivity(q, `Claude creó la variante «${v.nombre}» (${Math.round(v.duracion)} s).`);
    });
    return { ok: true, variante: v, siguiente: `Mírala con hoja_contacto_borrador o fotogramas (${v.archivo}) y dile a la persona qué cambia entre las variantes.` };
  },
});

const exportarRedes = tool({
  name: 'exportar_redes',
  description: 'Exporta el borrador actual para cada red (tiktok, instagram = Reels, shorts): zona segura, volumen y .srt. $0.',
  schema: z.object({ redes: z.array(z.enum(NETWORKS)).min(1).max(3) }),
  run: async (editId, input) => {
    const out = [];
    for (const red of input.redes) {
      const p = await getEdit(editId);
      assertIdle(p);
      try {
        const e = await exportForNetwork(p, red);
        await updateEdit(editId, (q) => {
          q.exportaciones = [...(q.exportaciones ?? []).filter((x) => x.red !== red), e];
          logActivity(q, `Exportado para ${NETWORK_LABEL[red]}.`);
        });
        out.push(e);
      } catch (err) {
        if (err instanceof OutputError) throw new AgentToolError(err.message, err.status);
        throw err;
      }
    }
    return { ok: true, exportaciones: out };
  },
});

const textoPost = tool({
  name: 'texto_post',
  description: 'Guarda el texto para publicar el video: descripción, hashtags (3–8) y primer comentario para fijar. $0.',
  schema: PostInputSchema,
  run: async (editId, input) => {
    await updateEdit(editId, (q) => {
      q.post = {
        descripcion: input.descripcion,
        hashtags: input.hashtags.map((h) => (h.startsWith('#') ? h : `#${h}`)),
        comentario: input.comentario,
        porRed: input.porRed,
        actualizado: new Date().toISOString(),
      };
      logActivity(q, 'Claude escribió el texto del post.');
    });
    return { ok: true };
  },
});

const puntuarBorrador = tool({
  name: 'puntuar_borrador',
  description: 'Nota de retención 0–100 del borrador actual con las 3 mejoras que más puntos suben. $0.',
  schema: z.object({}),
  run: async (editId) => {
    const p = await getEdit(editId);
    const nota = await scoreEdit(p);
    if (!nota) throw new AgentToolError('La nota necesita un plan de dirección (dirigir_edicion).');
    if (p.borrador) {
      await updateEdit(editId, (q) => {
        if (q.borrador && q.borrador.version === p.borrador?.version) q.borrador.nota = nota;
      });
    }
    return nota;
  },
});

const pedirAprobacion = tool({
  name: 'pedir_aprobacion',
  description:
    'Pide aprobación de gasto (imágenes, avatar, clips IA, clonación, voz, UGC, doblaje). Estima primero con `*_costo` y pide el total. Si vuelve `estado: "aprobada"` (aprobación automática por presupuesto diario), sigue en este mismo turno con ese aprobacionId; si vuelve `pendiente`, termina el turno y espera la decisión.',
  schema: z.object({ concepto: z.string().min(3).max(200), montoUSD: z.number().positive().max(20) }),
  run: async (editId, input) => {
    const ap = await requestApproval(editId, input.concepto, input.montoUSD);
    if (ap.estado === 'aprobada') {
      return {
        aprobacionId: ap.id,
        estado: 'aprobada',
        nota: `Aprobada automáticamente por el presupuesto diario de la persona ($${ap.montoUSD.toFixed(2)} + 10 % de margen). Sigue ahora mismo con lo que ibas a hacer usando este aprobacionId; no termines el turno.`,
      };
    }
    return {
      aprobacionId: ap.id,
      estado: 'pendiente',
      nota: `Tarjeta mostrada en la app${ap.motivoPendiente && !ap.motivoPendiente.includes('apagada') ? ` (no se aprobó sola: ${ap.motivoPendiente.replace(/\.$/, '')})` : ''}. Termina tu turno y espera la decisión.`,
    };
  },
});

const costoVozIdioma = tool({
  name: 'costo_voz_e_idioma',
  description: 'Cuánto costaría doblar el borrador actual (ElevenLabs Dubbing) y corregir textos con voz clonada. Úsalo antes de pedir_aprobacion. $0.',
  schema: z.object({ correcciones: z.array(z.string().max(200)).max(20).optional() }),
  run: async (editId, input) => {
    const p = await getEdit(editId);
    const d = p.borrador ? dubEstimate(p.borrador.duracion) : null;
    const c = (input.correcciones ?? []).reduce((sum, t) => sum + correctionCost(t), 0);
    return {
      doblajePorIdioma: d ? { ...d, nota: `Borrador de ${Math.round(p.borrador!.duracion)} s.` } : 'Sin borrador todavía.',
      correcciones: input.correcciones?.length ? { total: Number(c.toFixed(4)), textos: input.correcciones.length } : undefined,
      idiomasDeDoblaje: DUB_LANGS,
    };
  },
});

const vocesTool = tool({
  name: 'voces',
  description: 'Voces de ElevenLabs guardadas en la app (clonadas y de catálogo). $0.',
  schema: z.object({}),
  run: async () => ({
    voces: (await getStoredVoices()).map((v) => ({ id: v.id, nombre: v.name, tipo: v.category === 'cloned' ? 'clonada' : 'de catálogo', descripcion: v.description })),
  }),
});

const corregirPalabra = tool({
  name: 'corregir_palabra',
  description:
    'Corrige una palabra o frase mal dicha con la voz CLONADA de la persona (ElevenLabs, de pago: necesita aprobacionId aprobado). Tapa el labio con un cambio de plano o elemento y renderiza.',
  schema: z.object({
    desde: z.number().min(0),
    hasta: z.number().min(0),
    texto: z.string().trim().min(1).max(200),
    vozId: z.string().min(5),
    aprobacionId: z.string().min(3),
    idioma: z.string().max(5).optional(),
  }),
  run: async (editId, input) => {
    if (input.hasta <= input.desde + 0.05 || input.hasta - input.desde > 6) throw new AgentToolError('El tramo debe durar entre 0,05 y 6 s.');
    const voz = (await getStoredVoices()).find((v) => v.id === input.vozId);
    if (!voz) throw new AgentToolError('Esa voz no está guardada en la app (mira voces).');
    const p0 = await getEdit(editId);
    assertIdle(p0);
    const cost = correctionCost(input.texto);
    try {
      await spendApproval(editId, input.aprobacionId, cost);
    } catch (err) {
      if (err instanceof PaidError) throw new AgentToolError(err.message, err.status);
      throw err;
    }
    let gen;
    try {
      gen = await generateCorrection(p0, { texto: input.texto, vozId: voz.id, vozNombre: voz.name, idioma: input.idioma });
    } catch (err) {
      await updateEdit(editId, (q) => {
        const a = (q.aprobaciones ?? []).find((x) => x.id === input.aprobacionId);
        if (a) a.usadoUSD = Math.max(0, Number((a.usadoUSD - cost).toFixed(4)));
      });
      throw new AgentToolError(errorMessage(err, 'No se pudo generar la voz.'), 502);
    }
    const intervals = editIntervals(p0, normalizeProfile(p0.perfil).ritmo);
    const total = totalDuration(intervals);
    const lib = await musicDir();
    await updateEdit(editId, (q) => {
      const prev = q.direccion ? directionInFinal(q.direccion, intervals, total).correcciones ?? [] : [];
      try {
        const r = prepareDirection(
          q,
          DirectionInputSchema.parse({ correcciones: [...prev, { desde: input.desde, hasta: input.hasta, archivo: gen.archivo, texto: input.texto }] }),
          intervals,
          total,
          q.direccion,
          lib
        );
        q.direccion = r.direccion;
      } catch (err) {
        if (err instanceof DirectionError) throw new AgentToolError(err.message);
        throw err;
      }
      logActivity(q, `Claude corrigió «${input.texto}» con la voz de ${voz.name}.`);
    });
    return {
      ok: true,
      archivo: gen.archivo,
      costoUSD: Number(gen.costUSD.toFixed(4)),
      siguiente: `Tapa el labio en ${input.desde}–${input.hasta} s (cambio de plano, punch o un elemento) y renderiza.`,
    };
  },
});

const doblarVideo = tool({
  name: 'doblar_video',
  description: 'Dobla el borrador actual a otro idioma con ElevenLabs (de pago: necesita aprobacionId aprobado). Queda como variante «doblaje-<idioma>».',
  schema: z.object({ idioma: z.enum(Object.keys(DUB_LANGS) as [string, ...string[]]), gancho: z.string().max(120).optional(), aprobacionId: z.string().min(3) }),
  run: async (editId, input) => {
    const p = await getEdit(editId);
    assertIdle(p);
    if (!p.borrador) throw new AgentToolError('Primero hace falta un borrador.');
    let r;
    try {
      r = await dubDraft(editId, input);
    } catch (err) {
      if (err instanceof PaidError) throw new AgentToolError(err.message, err.status);
      throw err;
    }
    const v = {
      id: `doblaje-${input.idioma}`,
      nombre: `Doblaje ${DUB_LANGS[input.idioma]}`,
      descripcion: `Doblado con ElevenLabs y subtítulos en ${DUB_LANGS[input.idioma]}`,
      archivo: r.archivo,
      duracion: r.duracion,
      creado: new Date().toISOString(),
      deVersion: p.borrador.version,
    };
    await updateEdit(editId, (q) => {
      q.variantes = [...(q.variantes ?? []).filter((x) => x.id !== v.id), v];
      logActivity(q, `Doblaje a ${DUB_LANGS[input.idioma]} listo (~$${r.costoUSD.toFixed(2)}).`);
    });
    return { ok: true, variante: v, costoUSD: r.costoUSD, siguiente: 'Míralo con fotogramas y escucha un tramo; avisa de los textos en pantalla que siguen en español.' };
  },
});

const vocesDeFondo = tool({
  name: 'voces_de_fondo',
  description: 'Voces que NO son de la persona del video (apuntador detrás de cámara, gente de fondo). Con revisar: true vuelve a analizar (gratis, local) y lo aplica.',
  schema: z.object({ revisar: z.boolean().default(false) }),
  run: async (editId, input) => {
    let p = await getEdit(editId);
    if (input.revisar || !p.vocesFondo) {
      assertIdle(p);
      const report = await detectBackgroundVoices(p);
      ({ edit: p } = await updateEdit(editId, (q) => {
        applyBackgroundReport(q, report);
        logActivity(q, `Claude revisó las voces de fondo. ${report.resumen}`);
      }));
    }
    const r = p.vocesFondo!;
    return {
      resumen: r.resumen,
      hablantesDetectados: r.hablantes,
      conAnalisisDeLabios: r.conLabios,
      frasesDeFondo: r.frasesDeFondo,
      zonasDeVozAjena: r.zonas.filter((z) => z.fuente === 'sin_transcribir'),
      comoSeAplica: `Las frases de fondo quedan cortadas. Las zonas de ${'≥'} 0,35 s se cortan; las más cortas se silencian en el render. Si una frase marcada SÍ es de la persona, vuelve a ponerla con cambiar_guion (cortar: false).`,
    };
  },
});

const estandarMarca = tool({
  name: 'estandar_marca',
  description: 'Estándar de edición de la marca de esta edición (manda sobre el manual y el criterio general). $0.',
  schema: z.object({}),
  run: async (editId) => {
    const p = await getEdit(editId);
    const b = await brandOf(p);
    if (!b) return { marca: null, nota: 'Esta edición no tiene marca. Si el video es de una marca guardada, usar_marca.' };
    return { marca: { id: b.id, nombre: b.nombre, colores: b.colores, fuente: b.fuente }, estandar: b.estandar ?? null, limitacionesDelMotor: ENGINE_LIMITS };
  },
});

const usarMarca = tool({
  name: 'usar_marca',
  description: 'Asigna esta edición a una marca guardada (nombre o id de marcas); marca: null la quita. $0.',
  schema: z.object({ marca: z.string().max(60).nullable() }),
  run: async (editId, input) => {
    if (input.marca === null) {
      await updateEdit(editId, (q) => {
        q.marcaId = undefined;
        logActivity(q, 'Claude quitó la marca de la edición.');
      });
      return { ok: true, marca: null };
    }
    const { findBrand } = await import('../kit/brands');
    const b = await findBrand(input.marca).catch(() => null);
    if (!b) throw new AgentToolError(`No hay ninguna marca «${input.marca}» (mira marcas).`, 404);
    await updateEdit(editId, (q) => {
      q.marcaId = b.id;
      logActivity(q, `Edición asignada a la marca ${b.nombre}.`);
    });
    return { ok: true, marca: b.nombre, tieneEstandar: !!b.estandar?.trim(), siguiente: b.estandar ? 'Lee estandar_marca y síguelo.' : 'La marca no tiene estándar de edición: sigue el manual.' };
  },
});

const cortarPalabras = tool({
  name: 'cortar_palabras',
  description: 'Corta o restaura palabras exactas dentro de una frase conservada; `detectar: true` busca arranques repetidos en el guion. $0.',
  schema: z.object({
    cortes: z
      .array(z.object({ frase: z.string(), quitar: z.string().min(1).max(200), ocurrencia: z.number().int().min(1).max(10).default(1), restaurar: z.boolean().default(false) }))
      .max(40)
      .default([]),
    detectar: z.boolean().default(false),
  }),
  run: async (editId, input) => {
    const resultados: unknown[] = [];
    await updateEdit(editId, (q) => {
      assertIdle(q);
      for (const c of input.cortes) {
        const f = q.frases.find((x) => x.id === c.frase);
        if (!f) {
          resultados.push({ frase: c.frase, ok: false, error: 'No existe esa frase (mira ver_edicion).' });
          continue;
        }
        resultados.push({ frase: c.frase, ...cutWordsByText(f, c.quitar, !c.restaurar, c.ocurrencia) });
      }
      if (input.detectar) resultados.push({ detectados: detectRestarts(q.frases) });
      logActivity(q, `Claude cortó por palabra (${input.cortes.length} cambio(s)${input.detectar ? ' + detección de arranques repetidos' : ''}).`);
    });
    return { resultados, siguiente: 'Comprueba con palabras_borrador que no quedan medias palabras ni repeticiones y renderiza.' };
  },
});

export const PAID_BRAND_AND_OUTPUT_TOOLS: AgentTool[] = [
  crearVariante,
  exportarRedes,
  textoPost,
  puntuarBorrador,
  pedirAprobacion,
  costoVozIdioma,
  vocesTool,
  corregirPalabra,
  doblarVideo,
  vocesDeFondo,
  estandarMarca,
  usarMarca,
  cortarPalabras,
];
