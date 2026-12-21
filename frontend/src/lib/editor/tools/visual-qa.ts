import path from 'path';
import { z } from 'zod';
import { getEdit } from '../edit-store';
import { buildContactSheet, reviewDraftVisually } from '../contact-sheet';

/**
 * Herramientas MCP de inspección visual eficiente (Contact Sheet 4×3 + QA visual delegado).
 * Evitan que Claude lea 15–40 fotogramas sueltos (~30k–50k tokens pegados en `--resume`).
 */

export const hojaContactoBorradorTool = {
  name: 'hoja_contacto_borrador',
  description:
    'Genera UNA sola imagen mosaico (Contact Sheet 4×3 con timestamps quemados) del borrador actual o del video original para revisarlo con un único Read (~1,500 tokens en vez de 30,000+ por decenas de fotogramas sueltos). $0.',
  schema: z.object({
    fuente: z.enum(['borrador', 'original']).default('borrador').describe('Qué video inspeccionar'),
    columnas: z.number().int().min(2).max(6).optional().describe('Columnas del mosaico (default 4)'),
    filas: z.number().int().min(1).max(5).optional().describe('Filas del mosaico (default 3)'),
  }),
  run: async (editId: string, input: { fuente?: 'borrador' | 'original'; columnas?: number; filas?: number }) => {
    const p = await getEdit(editId);
    const useOriginal = input.fuente === 'original' || !p.borrador?.archivo;
    const videoPath = useOriginal
      ? path.join(/*turbopackIgnore: true*/ p.carpeta, p.original.archivo)
      : path.join(/*turbopackIgnore: true*/ p.carpeta, p.borrador!.archivo);
    const outName = useOriginal ? 'hoja-contacto-original.jpg' : 'hoja-contacto-borrador.jpg';
    const outPath = path.join(/*turbopackIgnore: true*/ p.carpeta, 'claude', outName);
    const sheet = await buildContactSheet(videoPath, outPath, {
      cols: input.columnas ?? 4,
      rows: input.filas ?? 3,
    });
    return {
      ok: true,
      fuente: useOriginal ? 'original' : 'borrador',
      archivo: `claude/${outName}`,
      ruta: sheet.filePath,
      grilla: `${sheet.cols}x${sheet.rows}`,
      duracionSeg: Number(sheet.durationSec.toFixed(1)),
      tiemposSeg: sheet.timestamps,
      nota: `Lee esta única imagen con Read (./claude/${outName}) en vez de extraer fotogramas sueltos.`,
    };
  },
};

export const revisarBorradorVisualTool = {
  name: 'revisar_borrador_visual',
  description:
    'Ejecuta control de calidad visual rápido del borrador actual usando un Contact Sheet 4×3 evaluado por un modelo económico (Gemini Flash / Haiku). Devuelve puntajeVisual (0–100) y lista corta de problemas por segundo sin cargar imágenes pesadas en tu historial. $0–$0.001.',
  schema: z.object({
    enfoque: z.string().max(240).optional().describe('Aspecto específico a revisar (ej. "subtítulos y cara", "cambios de fondo")'),
  }),
  run: async (editId: string, input: { enfoque?: string }) => {
    const p = await getEdit(editId);
    if (!p.borrador?.archivo) {
      return { ok: false, error: 'Todavía no hay un borrador renderizado. Ejecuta renderizar primero.' };
    }
    const videoPath = path.join(/*turbopackIgnore: true*/ p.carpeta, p.borrador.archivo);
    const outDir = path.join(/*turbopackIgnore: true*/ p.carpeta, 'claude');
    const report = await reviewDraftVisually(videoPath, outDir, {
      titulo: p.titulo,
      formato: p.perfil?.formato ?? '9:16',
      enfoque: input.enfoque,
    });
    return {
      ok: true,
      puntajeVisual: report.puntajeVisual,
      resumen: report.resumen,
      problemas: report.problemas,
      puntosFuertes: report.puntosFuertes,
      hojaContacto: 'claude/hoja-contacto-qa.jpg',
    };
  },
};
