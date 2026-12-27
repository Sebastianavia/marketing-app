import os from 'os';
import path from 'path';
import type { ClaudeEffortLevel, ClaudeModelTier } from '@/config/llm-models';
import { ensureDataDir, readJson, writeJsonAtomic } from './data-dir';

export interface AppSettings {
  /** Carpeta donde se guardan proyectos, voces y todo lo generado. */
  basePath?: string;
  /** Nombre de quien usa este PC; aparece en el registro de costos. */
  personName?: string;
  /** Límite de gasto diario en USD (0 o vacío = sin límite). */
  dailyLimitUSD?: number;
  /** Presupuesto diario para que los gastos que pide Claude en el editor se aprueben solos (0 o vacío = apagado). */
  autoApproveDailyUSD?: number;
  /** Tope por pedido de la aprobación automática (0 o vacío = sin tope por pedido). */
  autoApproveMaxUSD?: number;
  /** Voz local (VoiceStudio): motor y acabado predeterminados para Voice Studio y Claude del editor. */
  voiceStudioMotor?: string;
  voiceStudioEfecto?: string;
  /** Quién maneja guiones y escenas: gratis (Gemini) o Claude. */
  orchestrator?: 'free' | 'claude-subscription' | 'claude-apikey' | 'claude-cheap' | 'claude-quality';
  /** Modelo de Claude Code: opus, sonnet, haiku. */
  claudeModel?: ClaudeModelTier;
  /** Nivel de esfuerzo / razonamiento: low (bajo), medium (medio), high (alto), xhigh (extra), max (máx). */
  claudeEffort?: ClaudeEffortLevel;
}

async function settingsPath() {
  const dir = await ensureDataDir();
  return path.join(/*turbopackIgnore: true*/ dir, 'settings.json');
}

export async function getSettings(): Promise<AppSettings> {
  return readJson<AppSettings>(await settingsPath(), {});
}

export async function updateSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
  const file = await settingsPath();
  const current = await readJson<AppSettings>(file, {});
  const next = { ...current, ...patch };
  await writeJsonAtomic(file, next);
  return next;
}

/** Nombre para el registro: el configurado o, si no hay, el usuario de Windows. */
export async function getPersonName(): Promise<string> {
  const s = await getSettings();
  if (s.personName?.trim()) return s.personName.trim();
  try {
    return os.userInfo().username || 'Sin nombre';
  } catch {
    return 'Sin nombre';
  }
}
