import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import ts from 'typescript';

/**
 * 0.39.0 SHOW CHECK stays out of the boot order: the store the top bar imports is a leaf, the checks are pure, the
 * runner imports only the store, the project store, the LOG and the registry, and the context reader imports
 * everything inside its slices. Either import order resolves, and starting before the project boots asks nothing.
 */
const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel: string) => readFileSync(join(SRC, rel), 'utf8');

/** The modules a file imports at load for their values, by TypeScript's own parser (type-only imports are erased; re-exports count; import() does not). */
function valueImports(text: string): string[] {
  const source = ts.createSourceFile('x.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out: string[] = [];
  for (const node of source.statements) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const named = clause?.namedBindings && ts.isNamedImports(clause.namedBindings) ? clause.namedBindings.elements : undefined;
      const erased = !!clause && (clause.isTypeOnly || (!clause.name && !!named && named.length > 0 && named.every((e) => e.isTypeOnly)));
      if (!erased) out.push(node.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) && !node.isTypeOnly) {
      out.push(node.moduleSpecifier.text);
    }
  }
  return out;
}

const AREA_DIR = 'engine/showChecks';
const areaFiles = readdirSync(join(SRC, AREA_DIR)).filter((f) => /\.ts$/.test(f) && !/\.test\.ts$/.test(f) && f !== 'fixtures.ts');

describe('SHOW CHECK imports', () => {
  it('the store imports only zustand (and a type)', () => {
    expect(valueImports(read('engine/showCheckStore.ts'))).toEqual(['zustand']);
  });
  it('the registry is pure: smpte, tcFollow, oscHost and its own files', () => {
    const siblings = new Set(areaFiles.map((f) => `./${f.replace(/\.ts$/, '')}`));
    expect(areaFiles).toEqual(expect.arrayContaining(['types.ts', 'index.ts', 'backup.ts', 'project.ts', 'songs.ts', 'playback.ts', 'timecode.ts', 'routing.ts', 'outputs.ts', 'decks.ts', 'integrations.ts', 'mcp.ts']));
    for (const f of areaFiles) {
      for (const m of valueImports(read(`${AREA_DIR}/${f}`))) expect([f, ['@/time/smpte', '../tcFollow', '../oscHost'].includes(m) || siblings.has(m)]).toEqual([f, true]);
    }
    expect(valueImports(read(`${AREA_DIR}/types.ts`))).toEqual([]);
  });
  it('the runner: the store, the project store, the LOG, the registry and the context reader', () => {
    const allowed = ['./showCheckStore', './projectStore', '@/log/log', './showChecks', './showCheckContext'];
    expect(valueImports(read('engine/showCheck.ts')).filter((m) => !allowed.includes(m))).toEqual([]);
  });
  it('the context reader, the actions and the guide link import nothing at load', () => {
    expect(valueImports(read('engine/showCheckContext.ts'))).toEqual([]);
    expect(valueImports(read('engine/showCheckActions.ts'))).toEqual([]);
    expect(valueImports(read('engine/showCheckGuide.ts'))).toEqual([]);
  });
  it('the chip imports only react and the store; the MCP tool only a type', () => {
    if (existsSync(join(SRC, 'shell/ShowCheckChip.tsx'))) expect(valueImports(read('shell/ShowCheckChip.tsx')).filter((m) => !['react', '@/engine/showCheckStore'].includes(m))).toEqual([]);
    if (existsSync(join(SRC, 'engine/mcpShowCheck.ts'))) expect(valueImports(read('engine/mcpShowCheck.ts'))).toEqual([]);
  });
  it('BACKUP [0.43.0]: its store is a leaf (zustand), its chip imports only react and that store, its LOG words only the LOG and the check words', () => {
    expect(valueImports(read('engine/backupStore.ts'))).toEqual(['zustand']);
    if (existsSync(join(SRC, 'shell/BackupChip.tsx'))) expect(valueImports(read('shell/BackupChip.tsx')).filter((m) => !['react', '@/engine/backupStore'].includes(m))).toEqual([]);
    expect(valueImports(read('engine/backupLog.ts')).sort()).toEqual(['./showChecks/backup', '@/log/log']);
  });
  it('the parser tells type imports from value imports', () => {
    expect(valueImports("import type { A } from './a';\nimport { type B, type C } from './b';\nimport { d, type E } from './d';\nexport { f } from './f';\nexport type { G } from './g';\nimport './h';")).toEqual(['./d', './f', './h']);
  });
});

describe('boot order', () => {
  afterEach(() => { vi.useRealTimers(); vi.resetModules(); delete window.__JUCE__; });
  const chip = existsSync(join(SRC, 'shell/ShowCheckChip.tsx'));
  // BACKUP [0.43.0]: its leaf store and the top bar's LIVE / STANDBY chip load before or after the rest alike
  const bkChip = existsSync(join(SRC, 'shell/BackupChip.tsx'));
  const order = ['@/engine/showCheckStore', '@/engine/backupStore', ...(chip ? ['@/shell/ShowCheckChip'] : []), ...(bkChip ? ['@/shell/BackupChip'] : []), '@/engine/showCheck', '@/engine/mcp'];
  for (const list of [order, [...order].reverse()]) {
    it(`${list.join(' → ')} resolves, and the stores start empty`, async () => {
      vi.resetModules();
      for (const m of list) await expect(import(/* @vite-ignore */ m)).resolves.toBeDefined();
      const { useShowCheck } = await import('@/engine/showCheckStore');
      expect(useShowCheck.getState()).toMatchObject({ report: null, chip: null, running: false, acks: {}, standby: false });
      const { useBackup } = await import('@/engine/backupStore');
      expect(useBackup.getState()).toMatchObject({ native: false, enabled: false, role: 'off', status: null, chip: { visible: false } });
    }, 30000);   // the first order loads the whole MCP module graph cold
  }
  it('started before the project boots: no run, nothing asked of the host', async () => {
    vi.resetModules();
    vi.useFakeTimers();
    const bridge = vi.fn(() => ({}));
    window.__JUCE__ = { backend: { emitEvent: vi.fn(), addEventListener: vi.fn(), invoke: bridge } };
    const { startShowCheck, lastShowReport } = await import('@/engine/showCheck');
    const stop = startShowCheck();
    await vi.advanceTimersByTimeAsync(40000);
    expect(lastShowReport()).toBeNull();
    expect(bridge).not.toHaveBeenCalled();
    stop();
  });
});
