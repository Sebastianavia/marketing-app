import fs from 'fs/promises';
import fsSync from 'fs';
import path from 'path';
import { z } from 'zod';
import { errorMessage } from '@/lib/errors';
import { isInside } from '@/lib/fs/inside';
import { getStorageBasePath } from '@/lib/storage/project-storage';
import { getMaterialFolder, getTaggedMaterialFolders } from '@/lib/material/material';
import { getEdit, updateEdit } from '../edit-store';
import { PaidError, assertDailyLimit, checkApprovalBalance, spendApproval } from '../paid';
import type { EditProject } from '../types';

export interface EditorBridgeTool<S extends z.ZodType = z.ZodType> {
  name: string;
  description: string;
  schema: S;
  run: (editId: string, input: z.infer<S>) => Promise<unknown>;
}

export const bridgeTool = <S extends z.ZodType>(t: EditorBridgeTool<S>) => t as unknown as EditorBridgeTool;
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const AVATAR_MODEL = 'heygen/avatar-iv';
export const CHARS_PER_SEC = 15;
export const EDITOR_TOOL_ID = 'video-editor';

export class BridgeToolError extends Error {
  constructor(
    message: string,
    readonly status = 400
  ) {
    super(message);
  }
}

export async function resolveEditFile(p: EditProject, file: string): Promise<string> {
  const raw = file.trim();
  if (!raw) throw new BridgeToolError('Indica la ruta de un archivo.');
  if (!path.isAbsolute(raw)) {
    const abs = path.resolve(/*turbopackIgnore: true*/ p.carpeta, raw);
    if (!isInside(p.carpeta, abs)) throw new BridgeToolError(`«${raw}» está fuera de la carpeta de la edición.`);
    if (!fsSync.existsSync(abs)) throw new BridgeToolError(`No existe «${raw}» en la carpeta de la edición.`, 404);
    return abs;
  }
  const abs = path.resolve(/*turbopackIgnore: true*/ raw);
  const key = `edit:${p.id}`;
  const allowed: string[] = [p.carpeta, await getStorageBasePath()];
  const mat = await getMaterialFolder(key).catch(() => null);
  if (mat) allowed.push(mat);
  for (const extra of await getTaggedMaterialFolders(key).catch(() => [])) allowed.push(extra.carpeta);
  if (!allowed.some((dir) => isInside(dir, abs))) {
    throw new BridgeToolError('Solo se pueden usar archivos de la carpeta de la edición, de la carpeta de material o de Proyectos.');
  }
  if (!fsSync.existsSync(abs)) throw new BridgeToolError(`No existe «${raw}».`, 404);
  return abs;
}

export async function photoForUpload(file: string): Promise<{ buffer: Buffer; name: string }> {
  const raw = await fs.readFile(file);
  if (raw.length <= 8 * 1024 * 1024) return { buffer: raw, name: path.basename(file) };
  try {
    type SharpFn = (b: Buffer) => { rotate: () => { resize: (o: object) => { jpeg: (o: object) => { toBuffer: () => Promise<Buffer> } } } };
    const sharp = ((await import('sharp')) as unknown as { default: SharpFn }).default;
    const out = await sharp(raw).rotate().resize({ width: 2048, height: 2048, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 88 }).toBuffer();
    return { buffer: out, name: `${path.parse(file).name}.jpg` };
  } catch {
    return { buffer: raw, name: path.basename(file) };
  }
}

export async function fileToDataUrl(file: string): Promise<string> {
  const ext = path.extname(file).toLowerCase();
  if (!['.jpg', '.jpeg', '.png', '.webp'].includes(ext)) {
    throw new BridgeToolError(`${path.basename(file)}: usa JPG, PNG o WEBP como referencia.`);
  }
  const pic = await photoForUpload(file);
  const mime = pic.name.toLowerCase().endsWith('.png') ? 'png' : pic.name.toLowerCase().endsWith('.webp') ? 'webp' : 'jpeg';
  return `data:image/${mime};base64,${pic.buffer.toString('base64')}`;
}

export async function copyIntoClaude(p: EditProject, src: string, filename: string): Promise<string> {
  const rel = path.join('claude', filename);
  const dest = path.join(/*turbopackIgnore: true*/ p.carpeta, rel);
  await fs.mkdir(path.dirname(dest), { recursive: true });
  await fs.copyFile(src, dest);
  return rel.replace(/\\/g, '/');
}

export function wrapPaidError(err: unknown): never {
  if (err instanceof PaidError) throw new BridgeToolError(err.message, err.status);
  if (err instanceof BridgeToolError) throw err;
  throw new BridgeToolError(errorMessage(err, 'No se pudo completar la generación.'), 502);
}

export async function verifyBeforeSpend(editId: string, aprobacionId: string, estimatedUSD: number) {
  const p = await getEdit(editId);
  try {
    checkApprovalBalance(p, aprobacionId, estimatedUSD);
    await assertDailyLimit(estimatedUSD);
  } catch (err) {
    wrapPaidError(err);
  }
  return p;
}

export async function chargeApproval(editId: string, aprobacionId: string, costUSD: number) {
  if (costUSD <= 0) return;
  try {
    await spendApproval(editId, aprobacionId, costUSD);
  } catch (err) {
    await updateEdit(editId, (p) => {
      const a = (p.aprobaciones ?? []).find((x) => x.id === aprobacionId);
      if (a) a.usadoUSD = Number((a.usadoUSD + costUSD).toFixed(4));
      p.costoUSD = Number(((p.costoUSD ?? 0) + costUSD).toFixed(4));
    });
    if (!(err instanceof PaidError)) throw err;
  }
}
