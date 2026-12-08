import { describe, expect, it } from 'vitest';
import { MCP_CHECKS } from './mcp';
import { NATIVE_SENTINEL, nativeSentinels, showCtx, type DeepPartial } from './fixtures';
import { isSkip } from './util';
import type { RawFinding, ShowCtx, Skip } from './types';
import { SHOW_ACTIONS, type ShowFix } from '../showCheckStore';
import { SETTINGS_TABS } from '@/settings/settings';
import { PANEL_KEYS } from '@/dock/tree';
import { isGenericHelp } from '@/shell/hoverHelpContent';

/** 0.39.0 SHOW CHECK › MCP — the MCP server and its developer tools (spec §3.9). */
const TARGET_KEYS = ['panel', 'lane', 'cue', 'fromBeat', 'toBeat', 'settings', 'logFilter', 'move', 'route', 'guide', 'setList', 'setListTc', 'unrealRow'];

/** The shape every finding keeps (§6.1): a real detail, SHOUTED buttons with specific help, real targets and actions. */
function expectShape(id: string, f: RawFinding): void {
  expect(f.detail.length, id).toBeGreaterThanOrEqual(40);
  expect(f.detail, id).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  const fixes = [f.fix, f.also, ...(f.subjects ?? []).map((s) => s.fix)].filter((x): x is ShowFix => !!x);
  for (const x of fixes) {
    expect(x.label, id).toBe(x.label.toUpperCase());
    expect(x.help.length, `${id} · ${x.label}`).toBeGreaterThanOrEqual(30);
    expect(isGenericHelp(x.help), `${id} · ${x.label}`).toBe(false);
    expect(!!(x.show || x.act), `${id} · ${x.label}`).toBe(true);
    for (const k of Object.keys(x.show ?? {})) expect(TARGET_KEYS, id).toContain(k);
    if (x.show?.settings) expect(SETTINGS_TABS.map(([v]) => v as string), id).toContain(x.show.settings);
    if (x.show?.panel) expect(PANEL_KEYS, id).toContain(x.show.panel);
    if (x.act) expect(SHOW_ACTIONS, id).toContain(x.act);
    if (x.disabledWhilePlaying !== undefined) expect(x.disabledWhilePlaying.length, id).toBeGreaterThan(0);
  }
}

const def = (id: string) => {
  const d = MCP_CHECKS.find((x) => x.id === id);
  if (!d) throw new Error(`no check ${id}`);
  return d;
};
/** 'gated' when the gate is false, else what run returns */
const check = (id: string, c: ShowCtx): RawFinding | Skip | null | 'gated' => (def(id).gate(c) ? def(id).run(c) : 'gated');
/** the finding (shape-checked), or a throw */
function finding(id: string, c: ShowCtx): RawFinding {
  const r = check(id, c);
  if (!r || r === 'gated' || isSkip(r)) throw new Error(`${id}: no finding (${JSON.stringify(r)})`);
  expectShape(id, r);
  return r;
}
const sev = (id: string, f: RawFinding) => f.severity ?? def(id).severity;
const title = (id: string, f: RawFinding) => f.title ?? def(id).title;

const DOWN: DeepPartial<ShowCtx> = { mcp: { enabled: true, rev: 3, running: false, port: 47410, error: 'port 47410 is in use' } };
const NO_DISCOVERY: DeepPartial<ShowCtx> = { mcp: { enabled: true, rev: 3, running: true, port: 47410, discoveryWritten: 0, discoveryError: 'could not write the discovery file' } };
const RUNNING: DeepPartial<ShowCtx> = { mcp: { enabled: true, rev: 3, running: true, port: 47410, discoveryWritten: 1 } };

describe('SHOW CHECK › MCP', () => {
  it('has the two checks of §3.9 with their base severities, each reading the MCP slice', () => {
    expect(MCP_CHECKS.map((d) => [d.id, d.area, d.severity, d.reads])).toEqual([
      ['mcp-down', 'MCP', 'warning', ['mcp']],
      ['mcp-dev-tools', 'MCP', 'info', ['mcp']],
    ]);
  });

  it('a fresh show (MCP off) applies neither', () => {
    const c = showCtx();
    for (const d of MCP_CHECKS) expect(check(d.id, c), d.id).toBe('gated');
  });

  describe('mcp-down', () => {
    it('is not in use in the browser, with the server switched off, or before a status has arrived', () => {
      expect(check('mcp-down', showCtx(DOWN, { native: false }))).toBe('gated');
      expect(check('mcp-down', showCtx(DOWN, { mcp: { enabled: false } }))).toBe('gated');
      expect(check('mcp-down', showCtx(DOWN, { mcp: { rev: 0 } }))).toBe('gated');
    });

    it('switched on but not running: a warning (after 15 s) with the server\'s own reason and Settings › MCP', () => {
      const f = finding('mcp-down', showCtx(DOWN));
      expect(sev('mcp-down', f)).toBe('warning');
      expect(f.reason).toBe('down');
      expect(title('mcp-down', f)).toBe('The MCP server is on, but models cannot reach it');
      expect(f.detail).toBe('The MCP server is switched on but not running (port 47410 is in use), so models cannot reach StruKture — another StruKture may own it, or its port is taken.');
      expect(f.fix).toMatchObject({ label: 'OPEN SETTINGS › MCP', show: { settings: 'mcp' } });
      expect(f.fix?.act).toBeUndefined();
      expect(def('mcp-down').graceMs).toBe(15000);
    });

    it('started from the environment (STRUKTURE_MCP_TOKEN) counts as switched on; no reason given, none shown; a long one is cut', () => {
      expect(finding('mcp-down', showCtx(DOWN, { mcp: { enabled: false, envConfigured: true, error: '' } })).detail).toMatch(/^The MCP server is switched on but not running, so models cannot reach StruKture/);
      const long = finding('mcp-down', showCtx(DOWN, { mcp: { error: 'x'.repeat(200) } }));
      expect(long.detail).toContain(`(${'x'.repeat(80)})`);
      expect(long.detail).not.toContain('x'.repeat(81));
    });

    it('running, but the discovery file was not written: models cannot find it — the host\'s text is not repeated', () => {
      const f = finding('mcp-down', showCtx(NO_DISCOVERY));
      expect(f.reason).toBe('discovery');
      expect(f.detail).toBe("The MCP server runs on port 47410, but models cannot find it: the discovery file a model's helper reads was not written.");
      expect(f.detail).not.toContain('could not write');
    });

    it('near misses: running with the discovery file written, or not written yet without an error', () => {
      expect(check('mcp-down', showCtx(RUNNING))).toBeNull();
      expect(check('mcp-down', showCtx(NO_DISCOVERY, { mcp: { discoveryError: '' } }))).toBeNull();
      expect(check('mcp-down', showCtx(NO_DISCOVERY, { mcp: { discoveryWritten: 2 } }))).toBeNull();
    });
  });

  describe('mcp-dev-tools', () => {
    it('is not in use in the browser or while the server does not run', () => {
      expect(check('mcp-dev-tools', showCtx(RUNNING, { mcp: { dev: true }, native: false }))).toBe('gated');
      expect(check('mcp-dev-tools', showCtx(DOWN, { mcp: { dev: true } }))).toBe('gated');
    });

    it('the Settings switch on: a note — a model can run code in the app', () => {
      const f = finding('mcp-dev-tools', showCtx(RUNNING, { mcp: { dev: true } }));
      expect(sev('mcp-dev-tools', f)).toBe('info');
      expect(title('mcp-dev-tools', f)).toBe('Developer tools are open to models');
      expect(f.detail).toBe('A connected model can run code inside StruKture (dev_eval). Switch developer tools off for the show unless you need them.');
      expect(f.fix).toMatchObject({ label: 'OPEN SETTINGS › MCP', show: { settings: 'mcp' } });
      expect(f.fix?.help).toMatch(/Developer tools in the app/);
      expect(def('mcp-dev-tools').graceMs ?? 0).toBe(0);
    });

    it('set by the environment (STRUKTURE_MCP_DEV): the note says the app has no switch for them', () => {
      for (const dev of [false, true]) {
        const f = finding('mcp-dev-tools', showCtx(RUNNING, { mcp: { envDev: true, dev } }));
        expect(f.reason).toBe('env');
        expect(f.detail).toMatch(/unless you need them — they are set by the environment, so the app has no switch for them\.$/);
        expect(f.fix?.help).toMatch(/STRUKTURE_MCP_DEV/);
      }
    });

    it('near miss: developer tools off', () => {
      expect(check('mcp-dev-tools', showCtx(RUNNING))).toBeNull();
    });
  });

  it('no text the host wrote reaches a finding (the server\'s own error is shown on purpose)', () => {
    const cases: [string, DeepPartial<ShowCtx>][] = [
      ['mcp-down', NO_DISCOVERY],
      ['mcp-down', DOWN],
      ['mcp-dev-tools', { ...RUNNING, mcp: { ...RUNNING.mcp, envDev: true } }],
    ];
    for (const [id, over] of cases) {
      // the sentinel goes in after the case, so the discovery error is the host's
      const f = finding(id, showCtx(over, nativeSentinels()));
      expect(JSON.stringify(f), id).not.toContain(NATIVE_SENTINEL);
    }
  });
});
