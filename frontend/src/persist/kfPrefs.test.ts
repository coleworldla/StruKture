/**
 * 0.24.0 — the KEYFRAMES habits live per device in the prefs: GRID, SNAP, SNAP TO targets, TIME format, FOLLOW, the
 * VIEW layers under the lanes, and SIGNAL NOTES FOLLOW (0.23.1 kept it in `E`, so it came back on at every launch).
 * The defaults reproduce 0.23.1 exactly (½ BEAT, SNAP on, no targets, beats, KEYFRAMES FOLLOW off, notes FOLLOW on,
 * no layers), a malformed saved value falls back to them, and prefs.ts stays outside the engine's import cycle — it
 * loads before any of it and may reach only persist/*, the log, the AudioSlice settings reader and the import-free grid table.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { LS } from './local';
import { KF_GRIDS, kfGridOf, isKfGridToken, type KfGridToken } from '@/engine/kfGrid';

const loadPrefs = () => import('./prefs');
const noMagnets = { keys: false, playhead: false, section: false, loop: false, cues: false, hits: false };
const noLayers = { waveform: false, hits: false, cues: false };
/** 0.24.0: the music under the lanes is shown until switched off */
const allLayers = { waveform: true, hits: true, cues: true };

beforeEach(() => { vi.resetModules(); localStorage.removeItem(LS.prefs); });
afterEach(() => { localStorage.removeItem(LS.prefs); });

describe('KEYFRAMES device prefs', () => {
  it('an empty storage starts as 0.23.1 did — with the music under the lanes shown (0.24.0)', async () => {
    const s = (await loadPrefs()).usePrefs.getState();
    expect(s.kfGrid).toBe('1/2');
    expect(s.kfSnap).toBe(true);
    expect(s.kfMagnets).toEqual(noMagnets);
    expect(s.timeFormat).toBe('beats');
    expect(s.kfFollow).toBe(false);
    expect(s.snFollow).toBe(true);
    expect(s.kfLayers).toEqual(allLayers);
  });

  it('a malformed saved value falls back to its default, field by field', async () => {
    localStorage.setItem(LS.prefs, JSON.stringify({
      kfGrid: '1/5', kfSnap: 'false', kfMagnets: { keys: 'true', playhead: 1, section: true, loop: null }, timeFormat: 'frames',
      kfFollow: 'true', snFollow: 0, kfLayers: { waveform: 'yes', hits: true }, home: 'C:/Shows',
    }));
    const s = (await loadPrefs()).usePrefs.getState();
    expect(s.kfGrid).toBe('1/2');
    expect(s.kfSnap).toBe(true);                                        // only an explicit false switches SNAP off
    expect(s.kfMagnets).toEqual({ ...noMagnets, section: true });       // only an explicit true ticks a target
    expect(s.timeFormat).toBe('beats');
    expect(s.kfFollow).toBe(false);
    expect(s.snFollow).toBe(true);
    expect(s.kfLayers).toEqual(allLayers);                             // only an explicit false hides a layer
    expect(s.home).toBe('C:/Shows');
    vi.resetModules();
    localStorage.setItem(LS.prefs, JSON.stringify({ kfMagnets: null, kfLayers: [true], kfGrid: 4, timeFormat: null }));
    const t = (await loadPrefs()).usePrefs.getState();
    expect(t.kfMagnets).toEqual(noMagnets); expect(t.kfLayers).toEqual(allLayers);
    expect(t.kfGrid).toBe('1/2'); expect(t.timeFormat).toBe('beats');
  });

  it('setKfPrefs round-trips through localStorage and a reload keeps every field', async () => {
    const { usePrefs, setKfPrefs } = await loadPrefs();
    usePrefs.setState({ home: 'C:/Shows', snSnap: false, snGrid: 0.25 });
    const rev = usePrefs.getState().rev;
    setKfPrefs({ kfGrid: '1/16', kfSnap: false, timeFormat: 'barbeat', kfFollow: true, snFollow: false });
    setKfPrefs({ kfMagnets: { keys: true, section: true } });
    setKfPrefs({ kfMagnets: { section: false, hits: true } });          // merges: KEYS stays ticked
    setKfPrefs({ kfLayers: { hits: false } });
    setKfPrefs({ kfLayers: { cues: true } });
    expect(usePrefs.getState().rev).toBe(rev + 5);
    const want = {
      kfGrid: '1/16', kfSnap: false, timeFormat: 'barbeat', kfFollow: true, snFollow: false,
      kfMagnets: { ...noMagnets, keys: true, hits: true }, kfLayers: { waveform: true, hits: false, cues: true },
    };
    expect(usePrefs.getState()).toMatchObject(want);
    const saved = JSON.parse(localStorage.getItem(LS.prefs)!);
    expect(saved).toMatchObject(want);
    expect(saved.home).toBe('C:/Shows'); expect(saved.snSnap).toBe(false); expect(saved.snGrid).toBe(0.25);   // the other prefs ride along
    vi.resetModules();
    const reloaded = (await loadPrefs()).usePrefs.getState();
    expect(reloaded).toMatchObject(want);
    expect(reloaded.snGrid).toBe(0.25);
  });

  it('every grid token and time format survives a reload', async () => {
    for (const g of KF_GRIDS) {
      vi.resetModules();
      (await loadPrefs()).setKfPrefs({ kfGrid: g.token });
      vi.resetModules();
      expect((await loadPrefs()).usePrefs.getState().kfGrid).toBe(g.token);
    }
    for (const fmt of ['beats', 'barbeat', 'seconds', 'tc'] as const) {
      vi.resetModules();
      (await loadPrefs()).setKfPrefs({ timeFormat: fmt });
      vi.resetModules();
      expect((await loadPrefs()).usePrefs.getState().timeFormat).toBe(fmt);
    }
  });

  it('an unknown grid token, time format or a non-boolean is refused and nothing it names changes', async () => {
    const { usePrefs, setKfPrefs } = await loadPrefs();
    setKfPrefs({ kfGrid: '1/4', timeFormat: 'seconds' });
    setKfPrefs({ kfGrid: '1/5' as KfGridToken, timeFormat: 'frames' as 'beats', kfSnap: 'no' as unknown as boolean, kfFollow: 1 as unknown as boolean });
    setKfPrefs({ kfMagnets: { keys: 'yes' as unknown as boolean }, kfLayers: { waveform: null as unknown as boolean } });
    const s = usePrefs.getState();
    expect(s.kfGrid).toBe('1/4'); expect(s.timeFormat).toBe('seconds');
    expect(s.kfSnap).toBe(true); expect(s.kfFollow).toBe(false);
    expect(s.kfMagnets).toEqual(noMagnets); expect(s.kfLayers).toEqual(allLayers);
    expect(JSON.parse(localStorage.getItem(LS.prefs)!).kfGrid).toBe('1/4');
    expect(isKfGridToken('1/5')).toBe(false); expect(isKfGridToken(0.25)).toBe(false); expect(isKfGridToken('1/12')).toBe(true);
    expect(kfGridOf('1/5').token).toBe('1/2'); expect(kfGridOf(undefined).label).toBe('½ BEAT');
  });

  it('readKfMagnets ticks only an explicit true; readKfLayers hides only an explicit false', async () => {
    const { readKfMagnets, readKfLayers } = await loadPrefs();
    for (const v of [undefined, null, false, 'keys', [], 7, { keys: 1, cues: 'true' }]) {
      expect(readKfMagnets(v)).toEqual(noMagnets);
      expect(readKfLayers(v)).toEqual(allLayers);
    }
    expect(readKfMagnets({ keys: true, playhead: true, section: true, loop: true, cues: true, hits: true, extra: true }))
      .toEqual({ keys: true, playhead: true, section: true, loop: true, cues: true, hits: true });
    expect(readKfLayers({ waveform: true, hits: false, cues: true })).toEqual({ waveform: true, hits: false, cues: true });
    expect(readKfLayers({ waveform: false, hits: false, cues: false })).toEqual(noLayers);
  });

  it('the grid table reads as the menu does, ½ BEAT by default', () => {
    expect(KF_GRIDS.map((g) => g.token)).toEqual(['4', '1', '1/2', '1/4', '1/8', '1/16', '1/3', '1/6', '1/12']);
    expect(KF_GRIDS.map((g) => g.label)).toEqual(['BAR', '1 BEAT', '½ BEAT', '¼ BEAT', '⅛ BEAT', '1/16 BEAT', '⅓ BEAT', '⅙ BEAT', '1/12 BEAT']);
    expect(KF_GRIDS.map((g) => g.div)).toEqual([4, 1, 0.5, 0.25, 0.125, 1 / 16, 1 / 3, 1 / 6, 1 / 12]);
    expect(kfGridOf('1/6').note).toBe('16th-note triplets');
  });
});

// ---------- prefs stays outside the import cycle ----------

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Specifiers a module imports at run time (type-only imports are erased), by TypeScript's own parser. */
function runtimeImports(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const named = clause?.namedBindings && ts.isNamedImports(clause.namedBindings) ? clause.namedBindings.elements : undefined;
      const erased = !!clause && (clause.isTypeOnly || (!clause.name && !!named && named.length > 0 && named.every((e) => e.isTypeOnly)));
      if (!erased) out.push(node.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) && !node.isTypeOnly) {
      out.push(node.moduleSpecifier.text);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments.length && ts.isStringLiteralLike(node.arguments[0])) {
      out.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

function resolveSpec(from: string, spec: string): string | null {
  const base = spec.startsWith('@/') ? resolve(SRC, spec.slice(2)) : spec.startsWith('.') ? resolve(dirname(from), spec) : null;
  if (!base) return null;                                               // a package (zustand)
  const found = [`${base}.ts`, `${base}.tsx`, resolve(base, 'index.ts')].find((f) => existsSync(f));
  if (found) return found;
  if (/\.tsx?$/.test(base) && existsSync(base)) return base;
  throw new Error(`${relSrc(from)}: "${spec}" does not resolve`);
}

const relSrc = (f: string) => f.slice(SRC.length + 1).split('\\').join('/');

describe('prefs.ts stays outside the engine import cycle', () => {
  it('imports only persist/*, the log, the AudioSlice settings reader and the import-free grid table', () => {
    const prefs = resolve(SRC, 'persist/prefs.ts');
    const direct = runtimeImports(prefs);
    const allowed = new Set(['zustand', './fs', './local', './remotePrefs', '@/log/log', '@/engine/plugins/audiosliceSettings', '@/engine/plugins/shotzSettings', '@/engine/kfGrid', '@/engine/notice']);
    expect(direct.filter((s) => !allowed.has(s))).toEqual([]);
    expect(runtimeImports(resolve(SRC, 'engine/kfGrid.ts'))).toEqual([]);
    expect(runtimeImports(resolve(SRC, 'engine/notice.ts'))).toEqual([]);   // [0.62.0] the live-show notice's words
    expect(runtimeImports(resolve(SRC, 'persist/remotePrefs.ts'))).toEqual([]);
    expect(runtimeImports(resolve(SRC, 'engine/plugins/shotzSettings.ts'))).toEqual([]);   // [0.52.0] the SHOTZ plugin's settings
  });

  it('nothing prefs reaches at run time is a module of the cycle', () => {
    const cycle = ['engine/state.ts', 'store/app.ts', 'engine/notes.ts', 'engine/keyframes.ts', 'engine/drawKf.ts', 'engine/kfEdit.ts',
      'engine/parameterGroups.ts', 'engine/tick.ts', 'engine/generator.ts', 'settings/settings.ts', 'engine/kfView.ts'];
    const seen = new Set<string>();
    const stack = [resolve(SRC, 'persist/prefs.ts')];
    while (stack.length) {
      const f = stack.pop()!;
      if (seen.has(f)) continue;
      seen.add(f);
      for (const spec of runtimeImports(f)) { const to = resolveSpec(f, spec); if (to && !seen.has(to)) stack.push(to); }
    }
    const reached = [...seen].map(relSrc);
    expect(reached).toContain('engine/kfGrid.ts');
    expect(reached.filter((f) => cycle.includes(f))).toEqual([]);
  });
});
