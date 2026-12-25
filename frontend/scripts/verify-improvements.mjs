/**
 * Suite de verificación automatizada para las mejoras del Plan Maestro de Lulo Studio.
 * No realiza llamadas pagas a APIs externas: valida integridad arquitectónica, configuración IA,
 * herramientas MCP, utilidades de ciclos resueltos, índice ligero y generación real de Contact Sheet con FFmpeg.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = path.resolve(process.cwd());
const src = path.join(root, 'src');

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed++;
    console.error(`  [FAIL] ${name}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

console.log('\n=== Verificación Plan Maestro Lulo Studio ===\n');

await test('1. Ruteo de modelos: Opus por defecto para edición + Haiku para tareas rápidas', () => {
  const txt = fs.readFileSync(path.join(src, 'config/llm-models.ts'), 'utf8');
  assert.match(txt, /CLAUDE_SUBSCRIPTION_MODEL:\s*ClaudeModelTier\s*=\s*'opus'/);
  assert.match(txt, /CLAUDE_FAST_MODEL:\s*ClaudeModelTier\s*=\s*'haiku'/);
  assert.match(txt, /export type TaskTier = 'fast' \| 'standard' \| 'pro'/);
});

await test('2. OpenRouter Prompt Caching + ruteo taskTier en orchestrator.ts', () => {
  const txt = fs.readFileSync(path.join(src, 'lib/ai/orchestrator.ts'), 'utf8');
  assert.match(txt, /cacheControl:\s*\{\s*type:\s*'ephemeral'\s*\}/);
  assert.match(txt, /taskTier\?:\s*TaskTier/);
  assert.match(txt, /buildCachedMessages/);
});

await test('3. Lazy loading MCP (ENABLE_TOOL_SEARCH), --max-turns y circuit breaker en agent-runner.ts', () => {
  const txt = fs.readFileSync(path.join(src, 'lib/ai/claude-code/agent-runner.ts'), 'utf8');
  assert.match(txt, /ENABLE_TOOL_SEARCH/);
  assert.match(txt, /--max-turns/);
  assert.match(txt, /consecutiveErrCount >= 3/);
  assert.match(txt, /from '\.\/quota-store'/);
});

await test('4. System prompt ordenado estático → dinámico para Prompt Cache en claude-agent.ts', () => {
  const txt = fs.readFileSync(path.join(src, 'lib/editor/claude-agent.ts'), 'utf8');
  const staticIdx = txt.indexOf('${VIRAL_DIRECTION_PRINCIPLES}');
  const dynamicIdx = txt.indexOf('CONTEXTO DINÁMICO DE ESTA EDICIÓN');
  assert.ok(staticIdx > 0 && dynamicIdx > staticIdx, 'El bloque dinámico debe ir DESPUÉS del estático');
  assert.match(txt, /hoja_contacto_borrador/);
  assert.match(txt, /revisar_borrador_visual/);
});

await test('5. Monolitos MCP particionados (< 700 líneas cada módulo)', () => {
  const files = [
    'lib/editor/agent-tools.ts',
    'lib/editor/studio-bridge.ts',
    'lib/editor/tools/shared.ts',
    'lib/editor/tools/visual-qa.ts',
    'lib/editor/tools/learning-tools.ts',
    'lib/editor/tools/media-kit-tools.ts',
    'lib/editor/tools/paid-brand-tools.ts',
    'lib/editor/bridge/shared.ts',
    'lib/editor/bridge/video-ai-tools.ts',
    'lib/editor/bridge/ugc-tools.ts',
  ];
  for (const rel of files) {
    const full = path.join(src, rel);
    assert.ok(fs.existsSync(full), `Falta módulo esperado: ${rel}`);
    const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/).length;
    assert.ok(lines < 700, `${rel} tiene ${lines} líneas (debe ser < 700)`);
  }
});

await test('6. Todos los ciclos simples rotos con módulos hoja dedicados', () => {
  const leafFiles = [
    'lib/editor/tools-paths.ts',
    'lib/editor/audio-metrics.ts',
    'lib/editor/batch-hooks.ts',
    'lib/ai/claude-code/quota-store.ts',
    'components/ui/index.ts',
  ];
  for (const rel of leafFiles) {
    assert.ok(fs.existsSync(path.join(src, rel)), `Falta módulo hoja: ${rel}`);
  }
  assert.doesNotMatch(fs.readFileSync(path.join(src, 'lib/editor/realesrgan.ts'), 'utf8'), /from '\.\/claude-toolbox'/);
  assert.doesNotMatch(fs.readFileSync(path.join(src, 'lib/editor/voice.ts'), 'utf8'), /import\('\.\/audio'\)/);
  assert.doesNotMatch(fs.readFileSync(path.join(src, 'lib/editor/actions.ts'), 'utf8'), /import\('\.\/batch'\)/);
});

await test('7. Índice ligero de ediciones (_edits-index.json) y hook useVisibilityInterval', () => {
  const storeTxt = fs.readFileSync(path.join(src, 'lib/editor/edit-store.ts'), 'utf8');
  assert.match(storeTxt, /export async function listEditSummaries/);
  assert.match(storeTxt, /_edits-index\.json/);
  const routeTxt = fs.readFileSync(path.join(src, 'app/api/editor/projects/route.ts'), 'utf8');
  assert.match(routeTxt, /listEditSummaries/);
  assert.ok(fs.existsSync(path.join(src, 'hooks/useVisibilityInterval.ts')));
  for (const comp of [
    'components/editor/EditDetail.tsx',
    'components/editor/VideoEditorView.tsx',
    'components/editor/BatchesPanel.tsx',
    'components/costs/CostsView.tsx',
    'components/layout/TodaySpend.tsx',
    'components/layout/DirectorApprovals.tsx',
    'components/director-mode/ProductionBar.tsx',
    'components/tools/TextToVideoView.tsx',
    'components/claude/ClaudeAgentChat.tsx',
  ]) {
    assert.match(fs.readFileSync(path.join(src, comp), 'utf8'), /useVisibilityInterval/, `${comp} debe usar useVisibilityInterval`);
  }
});

await test('8. Compresión inteligente R2 (crf 24 + faststart) para borradores >25 MB en feedback.ts', () => {
  const txt = fs.readFileSync(path.join(src, 'lib/feedback/feedback.ts'), 'utf8');
  assert.match(txt, /prepareReviewUploadFile/);
  assert.match(txt, /'-crf',\s*'24'/);
  assert.match(txt, /\+faststart/);
});

await test('9. CLAUDE.md aligerado (<12 KB) y referencia completa preservada en docs/CLAUDE-REFERENCE.md', () => {
  const repoRoot = path.resolve(root, '..');
  const claudeMdSize = fs.statSync(path.join(repoRoot, 'CLAUDE.md')).size;
  const refSize = fs.statSync(path.join(repoRoot, 'docs/CLAUDE-REFERENCE.md')).size;
  assert.ok(claudeMdSize < 12 * 1024, `CLAUDE.md pesa ${claudeMdSize} bytes (debe ser < 12 KB)`);
  assert.ok(refSize > 100 * 1024, 'docs/CLAUDE-REFERENCE.md debe conservar la referencia completa');
});

await test('10. Prueba real FFmpeg: generación de Contact Sheet 4×3 sobre video sintético', () => {
  let hasFfmpeg = false;
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    hasFfmpeg = true;
  } catch {
    hasFfmpeg = false;
  }
  if (!hasFfmpeg) {
    console.log('    (ffmpeg no está en PATH global; prueba sintética omitida)');
    return;
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lulo-cs-test-'));
  try {
    const vid = path.join(tmp, 'sample.mp4');
    const sheet = path.join(tmp, 'sheet.jpg');
    execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'testsrc=duration=3:size=320x568:rate=24', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', vid], {
      stdio: 'ignore',
      timeout: 30_000,
    });
    execFileSync('ffmpeg', ['-y', '-i', vid, '-vf', 'fps=4,scale=160:-2,tile=4x3:padding=4:margin=4:color=0x111111', '-frames:v', '1', '-q:v', '3', sheet], {
      stdio: 'ignore',
      timeout: 30_000,
    });
    assert.ok(fs.existsSync(sheet) && fs.statSync(sheet).size > 2000, 'La hoja de contacto debe ser un JPEG válido');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

await test('11. Modelo Muse Video 2.0 Ext integrado (B-roll, DeepSwap, Editor MCP, Precios e Idempotency-Key)', () => {
  assert.match(fs.readFileSync(path.join(src, 'config/broll-models.ts'), 'utf8'), /id:\s*'muse-video-2-ext'/);
  assert.match(fs.readFileSync(path.join(src, 'config/seedance-pricing.ts'), 'utf8'), /'muse-video-2-ext':/);
  assert.match(fs.readFileSync(path.join(src, 'lib/ai/apimart-video.ts'), 'utf8'), /case 'muse-video-2-ext':/);
  assert.match(fs.readFileSync(path.join(src, 'lib/ai/apimart.ts'), 'utf8'), /Idempotency-Key/);
  assert.match(fs.readFileSync(path.join(src, 'services/faceswap.service.ts'), 'utf8'), /id:\s*'muse-video-2-ext'/);
  assert.match(fs.readFileSync(path.join(src, 'lib/editor/bridge/video-ai-tools.ts'), 'utf8'), /MUSE_MODEL = 'muse-video-2-ext'/);
});

await test('12. Modelo Seedance 2.5 Flash integrado en 480p por defecto con audio_urls lip-sync y escalado local', () => {
  const broll = fs.readFileSync(path.join(src, 'config/broll-models.ts'), 'utf8');
  assert.match(broll, /id:\s*'seedance-2-5-flash'[\s\S]*?resolution:\s*'480p'/);
  assert.match(fs.readFileSync(path.join(src, 'config/seedance-pricing.ts'), 'utf8'), /'seedance-2-5-flash':/);
  const av = fs.readFileSync(path.join(src, 'lib/ai/apimart-video.ts'), 'utf8');
  assert.match(av, /case 'seedance-2-5-flash':/);
  assert.match(av, /ensureLipSyncPrompt/);
  assert.match(fs.readFileSync(path.join(src, 'lib/ai/apimart.ts'), 'utf8'), /isSeedance25Flash/);
  assert.match(fs.readFileSync(path.join(src, 'lib/jobs/runner.ts'), 'utf8'), /audioUrls:\s*job\.input\.audioUrls/);
  assert.match(fs.readFileSync(path.join(src, 'services/faceswap.service.ts'), 'utf8'), /id:\s*'seedance-2-5-flash'/);
  const vat = fs.readFileSync(path.join(src, 'lib/editor/bridge/video-ai-tools.ts'), 'utf8');
  assert.match(vat, /SEEDANCE_25_FLASH = 'seedance-2-5-flash'/);
  assert.match(vat, /usarVozDelTramo/);
  assert.match(fs.readFileSync(path.join(src, 'lib/editor/studio-bridge.ts'), 'utf8'), /prepareVoiceAudioForUpload/);
  assert.match(fs.readFileSync(path.join(src, 'lib/studio/tools.ts'), 'utf8'), /'seedance-2-5-flash'/);
  assert.match(fs.readFileSync(path.join(src, 'lib/editor/claude-agent.ts'), 'utf8'), /seedance-2-5-flash/);
});

console.log(`\nResultado: ${passed} pasadas, ${failed} fallidas.\n`);
if (failed > 0) process.exit(1);
