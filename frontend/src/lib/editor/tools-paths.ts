import fsSync from 'fs';
import path from 'path';
import { getDataDir } from '@/lib/data/data-dir';

/** Carpeta raíz donde Claude guarda sus herramientas locales (binarios, paquetes Python). */
export function toolsRoot(): string {
  return path.join(/*turbopackIgnore: true*/ getDataDir(), 'claude-herramientas');
}

/** Carpetas de paquetes de Python que Claude ha creado (py, py2, py3…): todas van en PYTHONPATH. */
export function pythonPackageDirs(root = toolsRoot()): string[] {
  try {
    return fsSync
      .readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory() && /^py\d*$/.test(e.name))
      .map((e) => path.join(/*turbopackIgnore: true*/ root, e.name))
      .sort();
  } catch {
    return [path.join(/*turbopackIgnore: true*/ root, 'py')];
  }
}
