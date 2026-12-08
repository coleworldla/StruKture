import { describe, expect, it } from 'vitest';
import { ROUTING_CHECKS } from './routing';
import { factoryRoutes, fxData, fxRoute, fxSong, FX_SONG_ID, NATIVE_SENTINEL, nativeSentinels, showCtx, type DeepPartial } from './fixtures';
import { isSkip } from './util';
import type { RawFinding, ShowCtx, Skip } from './types';
import { SHOW_ACTIONS, type ShowFix } from '../showCheckStore';
import { SETTINGS_TABS } from '@/settings/settings';
import { PANEL_KEYS } from '@/dock/tree';
import { isGenericHelp } from '@/shell/hoverHelpContent';
import { analyzerPlugin } from '../analyzers';
import { SHOTZ_DEFAULTS } from '../plugins/shotz';
import { setShotzPrefs } from '@/persist/prefs';

/**
 * 0.39.0 SHOW CHECK › ROUTING — the checks over the user's routes (a new project's example routes never count); BEAT GATES
 * and LIVE OVERRIDE's two [0.42.0] are in gates.test.ts.
 */

const TARGET_KEYS = ['panel', 'lane', 'cue', 'fromBeat', 'toBeat', 'settings', 'logFilter', 'move', 'route', 'guide', 'setList', 'setListTc', 'unrealRow'];

function expectFix(f: ShowFix): void {
  expect(f.label).toBe(f.label.toUpperCase());
  expect(f.help.length).toBeGreaterThanOrEqual(30);
  expect(isGenericHelp(f.help)).toBe(false);
  expect(!!f.show || !!f.act).toBe(true);
  for (const k of Object.keys(f.show ?? {})) expect(TARGET_KEYS).toContain(k);
  if (f.show?.settings) expect(SETTINGS_TABS.map(([t]) => t)).toContain(f.show.settings);
  if (f.show?.panel) expect(PANEL_KEYS).toContain(f.show.panel);
  if (f.act) expect(SHOW_ACTIONS).toContain(f.act);
  if (f.disabledWhilePlaying !== undefined) expect(f.disabledWhilePlaying.length).toBeGreaterThan(0);
}

/** §6.1's shape rules, and no native text in anything a finding shows. */
function expectShape(f: RawFinding): void {
  expect(f.detail.length).toBeGreaterThanOrEqual(40);
  expect(f.detail).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  for (const x of [f.fix, f.also, ...(f.subjects ?? []).map((s) => s.fix)]) if (x) expectFix(x);
  for (const s of f.subjects ?? []) expect(s.id).toMatch(/^[a-z]+:./);
  expect(JSON.stringify(f)).not.toContain(NATIVE_SENTINEL);
}

const def = (id: string) => {
  const d = ROUTING_CHECKS.find((x) => x.id === id);
  if (!d) throw new Error(`no check ${id}`);
  return d;
};
/** 'n/a' when the gate says the feature is not in use, else what the check returns. */
function result(id: string, c: ShowCtx): RawFinding | Skip | null | 'n/a' {
  const d = def(id);
  return d.gate(c) ? d.run(c) : 'n/a';
}
/** The finding, its severity and title filled from the def, its shape checked. */
function finding(id: string, c: ShowCtx): RawFinding & { severity: string; title: string } {
  const r = result(id, c);
  if (r === 'n/a' || r === null || isSkip(r)) throw new Error(`${id}: expected a finding, got ${JSON.stringify(r)}`);
  expectShape(r);
  return { ...r, severity: r.severity ?? def(id).severity, title: r.title ?? def(id).title };
}

const DESTS = [{ on: true, name: 'Wall', host: '10.0.0.9', port: '7000' }, { on: true, name: 'Floor', host: '10.0.0.10', port: '7001' }];
/** A fresh show sending to two destinations of the test's own. */
const show = (...overs: DeepPartial<ShowCtx>[]) => showCtx({ S: { dests: DESTS } }, ...overs);
const routes = (...rs: ReturnType<typeof fxRoute>[]): DeepPartial<ShowCtx> => ({ routes: { all: [...factoryRoutes(), ...rs] } });
const SONG_B = fxSong({ id: 'song_b', name: 'Song B', source: 'C:\\Music\\Song B.wav' });

describe('ROUTING checks', () => {
  it('are six, in ROUTING, each reading its slices; a fresh show (example routes only) has none in use', () => {
    expect(ROUTING_CHECKS.map((d) => d.id)).toEqual(['rt-osc-no-destination', 'rt-osc-wrong-destination', 'rt-routes-send-nothing', 'rt-source-off', 'rt-gate-no-grid', 'rt-override-standing']);
    for (const d of ROUTING_CHECKS) {
      expect(d.area).toBe('ROUTING');
      expect(d.reads.length).toBeGreaterThan(0);
      expect(d.gate(showCtx())).toBe(false);
    }
    // the example routes as they ship, even with every destination off: not judged
    const off = showCtx({ S: { dests: DESTS.map((d) => ({ ...d, on: false })) } });
    for (const d of ROUTING_CHECKS) expect(d.gate(off)).toBe(false);
  });

  it('never show a native text', () => {
    const c = show(nativeSentinels(), { S: { dests: DESTS.map((d) => ({ ...d, on: false })), natOsc: true } }, routes(fxRoute({ addr: 'x', curve: 'deck:1.low' })));
    for (const d of ROUTING_CHECKS) {
      const r = d.gate(c) ? d.run(c) : null;
      if (r) expect(JSON.stringify(r)).not.toContain(NATIVE_SENTINEL);
    }
  });
});

describe('rt-osc-no-destination', () => {
  const allOff = { S: { dests: DESTS.map((d) => ({ ...d, on: false })) } };

  it('is not in use without OSC routes of the user\'s or the realtime lanes', () => {
    expect(result('rt-osc-no-destination', show(allOff))).toBe('n/a');
    expect(result('rt-osc-no-destination', show(allOff, routes(fxRoute({ kind: 'MIDI' }))))).toBe('n/a');
  });

  it('a problem when no destination is on with a complete host: names the routes, opens the destinations', () => {
    const r = fxRoute({ target: 'Wall' });
    const f = finding('rt-osc-no-destination', show(allOff, routes(r)));
    expect(f).toMatchObject({ severity: 'problem', title: 'OSC routes have nowhere to go', fix: { label: 'OPEN DESTINATIONS', show: { settings: 'osc' }, mcp: 'set_destination' } });
    expect(f.detail).toMatch(/^1 OSC route is on, but no destination in Settings › OSC & NETWORK is switched on with a complete host/);
    expect(f.subjects).toEqual([expect.objectContaining({ id: `route:${r.id}`, routeId: r.id, fix: expect.objectContaining({ show: { route: r.id } }) })]);
    // a host still being typed is no destination either
    const half = show({ S: { dests: [{ on: true, name: 'Wall', host: '10.0', port: '7000' }] } }, routes(fxRoute()));
    expect(finding('rt-osc-no-destination', half).severity).toBe('problem');
  });

  it('the realtime lanes alone, and with routes', () => {
    expect(finding('rt-osc-no-destination', show(allOff, { S: { natOsc: true } })).detail).toMatch(/^The realtime lanes are on, but/);
    expect(finding('rt-osc-no-destination', show(allOff, { S: { natOsc: true } }, routes(fxRoute(), fxRoute()))).detail).toMatch(/^2 OSC routes and the realtime lanes are on, but/);
  });

  it('nothing while one destination can be sent to', () => {
    expect(result('rt-osc-no-destination', show({ S: { dests: [DESTS[0], { ...DESTS[1], on: false }] } }, routes(fxRoute({ target: 'Floor' }))))).toBeNull();
  });
});

describe('rt-osc-wrong-destination', () => {
  it('is not in use without user OSC routes, or with no destination to land on (rt-osc-no-destination says that)', () => {
    expect(result('rt-osc-wrong-destination', show())).toBe('n/a');
    expect(result('rt-osc-wrong-destination', show({ S: { dests: DESTS.map((d) => ({ ...d, on: false })) } }, routes(fxRoute({ target: 'Stage' }))))).toBe('n/a');
    expect(def('rt-osc-wrong-destination').suppressedBy).toEqual(['rt-osc-no-destination']);
  });

  it('a warning when the target names no destination: where they land, and why', () => {
    const r = fxRoute({ target: 'Stage' });
    const f = finding('rt-osc-wrong-destination', show(routes(r, fxRoute({ target: 'Stage' }))));
    expect(f).toMatchObject({ severity: 'warning', title: 'Routes for Stage go to Wall', fix: { label: 'OPEN DESTINATIONS', show: { settings: 'osc' } } });
    expect(f.detail).toBe('2 routes aimed at Stage land on Wall (10.0.0.9:7000), because Stage is not a destination — the wrong app gets those values.');
    expect(f.subjects).toEqual([{ id: 'target:Stage', label: 'Stage → Wall', fix: expect.objectContaining({ label: 'SHOW ROUTE', show: { route: r.id } }) }]);
  });

  it('a destination of that name switched off, or with its host still incomplete', () => {
    const off = show({ S: { dests: [...DESTS, { on: false, name: 'Stage', host: '10.0.0.11', port: '7002' }] } }, routes(fxRoute({ target: 'Stage' })));
    expect(finding('rt-osc-wrong-destination', off).detail).toContain('1 route aimed at Stage lands on Wall (10.0.0.9:7000), because Stage is switched off');
    const half = show({ S: { dests: [...DESTS, { on: true, name: 'Stage', host: '10.0', port: '7002' }] } }, routes(fxRoute({ target: 'Stage' })));
    expect(finding('rt-osc-wrong-destination', half).detail).toContain('because Stage\'s host is incomplete');
  });

  it('the first-word rule landing on another destination than the one called exactly that', () => {
    const c = show({ S: { dests: [{ on: true, name: 'Wall Left', host: '10.0.0.20', port: '7000' }, { on: true, name: 'Wall', host: '10.0.0.9', port: '7000' }] } }, routes(fxRoute({ target: 'Wall' })));
    const f = finding('rt-osc-wrong-destination', c);
    expect(f.title).toBe('Routes for Wall go to Wall Left');
    expect(f.detail).toBe('Routes aimed at Wall go to Wall Left, whose name starts with the same word, not to the destination called Wall.');
  });

  it('several targets in one finding, one subject each', () => {
    const f = finding('rt-osc-wrong-destination', show(routes(fxRoute({ target: 'Stage' }), fxRoute({ target: 'Booth' }))));
    expect(f.title).toBe('Routes for Stage and Booth go to other destinations');
    expect(f.subjects?.map((s) => s.id)).toEqual(['target:Stage', 'target:Booth']);
  });

  it('nothing when every target finds its destination by name', () => {
    expect(result('rt-osc-wrong-destination', show(routes(fxRoute({ target: 'Wall' }), fxRoute({ target: 'floor' }))))).toBeNull();
    // the example routes land wherever the defaults send them: not judged
    expect(result('rt-osc-wrong-destination', show(routes(fxRoute({ target: 'Wall' }))))).toBeNull();
  });
});

describe('rt-routes-send-nothing', () => {
  it('is not in use without user routes', () => {
    expect(result('rt-routes-send-nothing', show())).toBe('n/a');
  });

  it('an OSC address that does not start with / — tested untrimmed, as collectOutputs does', () => {
    const r = fxRoute({ addr: ' /x' });
    const f = finding('rt-routes-send-nothing', show(routes(r)));
    expect(f).toMatchObject({ severity: 'warning', title: '1 route sends nothing', fix: { label: 'SHOW ROUTE', show: { route: r.id }, mcp: `set_route {"id":"${r.id}"}` } });
    expect(f.detail).toBe('This route looks live in ROUTING but nothing leaves for it: AN·ENERGY — no OSC address (it must start with /). What it drives stays where it is.');
    expect(f.subjects).toEqual([expect.objectContaining({ id: `route:${r.id}`, routeId: r.id })]);
    // an OSC route with no destination at all is rt-osc-no-destination's
    expect(result('rt-routes-send-nothing', show({ S: { dests: [] } }, routes(fxRoute({ addr: 'x' }))))).toBeNull();
  });

  it('a lane, notes lane or band that is gone — only while the highlighted song is the one that plays', () => {
    const kinds: [string, string][] = [['kf:gone', 'its lane is gone'], ['sn:9', 'its notes lane is gone'], ['an:b9', 'its band is gone']];
    for (const [curve, why] of kinds) expect(finding('rt-routes-send-nothing', show(routes(fxRoute({ curve, sourceMissing: true })))).detail).toContain(why);
    // the highlighted song did not load: the lanes in memory are another song's
    const mismatch = { songs: { list: [fxSong(), SONG_B], active: 1, data: { song_b: fxData({ decoded: false }) } } };
    expect(show(mismatch).songs.activeOk).toBe(false);
    expect(result('rt-routes-send-nothing', show(mismatch, routes(fxRoute({ curve: 'kf:gone', sourceMissing: true }))))).toBeNull();
  });

  it('a lane in a MUTEd KEYFRAMES group [0.49.0] — named, with the group that mutes it', () => {
    expect(finding('rt-routes-send-nothing', show(routes(fxRoute({ curve: 'kf:a', sourceMuted: 'LIGHTING › MOVERS' })))).detail).toContain('its lane is in LIGHTING › MOVERS, MUTED in KEYFRAMES');
    const mismatch = { songs: { list: [fxSong(), SONG_B], active: 1, data: { song_b: fxData({ decoded: false }) } } };
    expect(result('rt-routes-send-nothing', show(mismatch, routes(fxRoute({ curve: 'kf:a', sourceMuted: 'LIGHTING' }))))).toBeNull();
  });

  it('a lane route pinned to another set-list song, read from that song\'s data in memory', () => {
    const two = { songs: { list: [fxSong(), SONG_B], data: { song_b: fxData({ kfTrackIds: ['kt1'] }) } } };
    const gone = fxRoute({ songId: 'song_b', active: false, curve: 'kf:kt9' });
    expect(finding('rt-routes-send-nothing', show(two, routes(gone))).detail).toContain('AN·ENERGY — its lane is gone from Song B');
    expect(result('rt-routes-send-nothing', show(two, routes(fxRoute({ songId: 'song_b', active: false, curve: 'kf:kt1' }))))).toBeNull();
    // no data for that song in memory: nothing to judge
    expect(result('rt-routes-send-nothing', show({ songs: { list: [fxSong(), SONG_B] } }, routes(gone)))).toBeNull();
  });

  it('DMX with no channel 1–512, or on a universe Settings does not send; MIDI with no CC', () => {
    for (const addr of ['Art-Net U1 · Ch 0', 'Art-Net U1 · Ch 600', 'Art-Net']) {
      expect(finding('rt-routes-send-nothing', show(routes(fxRoute({ kind: 'DMX', addr })))).detail).toContain('no DMX channel 1–512');
    }
    const u3 = fxRoute({ kind: 'DMX', addr: 'Art-Net U3 · Ch 1' });
    const f = finding('rt-routes-send-nothing', show({ routes: { universes: 2 } }, routes(u3)));
    expect(f.detail).toContain('U3 is not sent (Settings sends U1–U2)');
    expect(f.fix).toMatchObject({ label: 'RAISE UNIVERSES', show: { settings: 'osc' } });
    expect(f.also).toBeUndefined();
    expect(finding('rt-routes-send-nothing', show(routes(u3))).detail).toContain('Settings sends U1 only');
    expect(finding('rt-routes-send-nothing', show(routes(fxRoute({ kind: 'MIDI', addr: 'MIDI ch 1' })))).detail).toContain('no CC or NOTE 0–127 · ch 1–16 in its address');
  });

  it('DMX on U0, or past the most universes Settings can send: never sent, and RAISE UNIVERSES cannot help', () => {
    // U0, the 0-based way of typing Art-Net's first universe: artnetFrames sends U1 … U<count> only
    const u0 = fxRoute({ kind: 'DMX', addr: 'Art-Net U0 · Ch 1' });
    const zero = finding('rt-routes-send-nothing', show(routes(u0)));
    expect(zero.detail).toContain('U0 is never sent (StruKture\'s universes start at U1, which is Art-Net 0:0:0)');
    expect(zero.fix).toMatchObject({ label: 'SHOW ROUTE', show: { route: u0.id } });
    expect(zero.also).toBeUndefined();
    // U70: Universes stops at 64, so raising it cannot reach the route
    const u70 = fxRoute({ kind: 'DMX', addr: 'Art-Net U70 · Ch 1' });
    for (const universes of [1, 64]) {
      const f = finding('rt-routes-send-nothing', show({ routes: { universes } }, routes(u70)));
      expect(f.detail).toContain('U70 is never sent (StruKture sends U1–U64 at most)');
      expect(f.fix).toMatchObject({ label: 'SHOW ROUTE', show: { route: u70.id } });
      expect(f.also).toBeUndefined();
    }
    // beside a route RAISE UNIVERSES does reach: both fixes
    const u3 = fxRoute({ kind: 'DMX', addr: 'Art-Net U3 · Ch 1' });
    const both = finding('rt-routes-send-nothing', show(routes(u70, u3)));
    expect(both.fix?.show).toEqual({ route: u70.id });
    expect(both.also?.label).toBe('RAISE UNIVERSES');
    expect(result('rt-routes-send-nothing', show({ routes: { universes: 64 } }, routes(fxRoute({ kind: 'DMX', addr: 'Art-Net U64 · Ch 512' }))))).toBeNull();
  });

  it('several reasons: every route a subject, the first one\'s SHOW ROUTE, RAISE UNIVERSES beside it', () => {
    const a = fxRoute({ addr: 'x' });
    const b = fxRoute({ kind: 'DMX', addr: 'Art-Net U4 · Ch 1' });
    const f = finding('rt-routes-send-nothing', show(routes(a, b)));
    expect(f.title).toBe('2 routes send nothing');
    expect(f.detail).toMatch(/^These routes look live in ROUTING but nothing leaves for them: /);
    expect(f.subjects?.map((s) => s.routeId)).toEqual([a.id, b.id]);
    expect(f.fix?.show).toEqual({ route: a.id });
    expect(f.also?.label).toBe('RAISE UNIVERSES');
  });

  it('nothing for routes that send', () => {
    const ok = routes(fxRoute(), fxRoute({ kind: 'DMX', addr: 'Art-Net U2 · Ch 512' }), fxRoute({ kind: 'MIDI' }), fxRoute({ songId: 'song_b', active: false, curve: 'kf:kt1' }));
    expect(result('rt-routes-send-nothing', show({ routes: { universes: 2 }, songs: { list: [fxSong(), SONG_B], data: { song_b: fxData() } } }, ok))).toBeNull();
  });
});

describe('rt-source-off', () => {
  const deck = () => fxRoute({ src: 'DECK·LOW', curve: 'deck:1.low' });

  it('is not in use without deck, plugin or lyric routes — the realtime lanes are no such reader', () => {
    expect(result('rt-source-off', show(routes(fxRoute())))).toBe('n/a');
    expect(result('rt-source-off', show({ S: { natOsc: true } }))).toBe('n/a');
  });

  it('DECK· and DECK ESS· routes with DECK SYNC and MIX both off: a problem, OPEN DECK SYNC', () => {
    const r = deck();
    const f = finding('rt-source-off', show(routes(r, fxRoute({ src: 'DECK ESS·LOUD', curve: 'deckess:1.loudness' }))));
    expect(f).toMatchObject({ severity: 'problem', title: 'Routes read the DJ decks, which are off — they send 0', fix: { label: 'OPEN DECK SYNC', show: { panel: 'decksync' } } });
    expect(f.detail).toBe('DECK· routes read the DJ\'s decks, but DECK SYNC and LISTEN TO THE MIX are both off.');
    expect(f.subjects).toHaveLength(2);
    expect(f.subjects?.[0]).toMatchObject({ id: `route:${r.id}`, routeId: r.id });
  });

  it('DECK· with only MIX on (MIX decks feed DECK· too), or DECK SYNC on, or the browser: nothing', () => {
    expect(result('rt-source-off', show({ ds: { mix: true } }, routes(deck())))).toBeNull();
    expect(result('rt-source-off', show({ ds: { on: true } }, routes(deck())))).toBeNull();
    expect(result('rt-source-off', show({ native: false }, routes(deck())))).toBeNull();
  });

  it('an analyzer plugin that is off, or not loaded at all', () => {
    const off = fxRoute({ src: 'FX·KICK', curve: 'ext:fxplug.kick', plugin: { id: 'fxplug', name: 'Fx Plug', enabled: false } });
    const f = finding('rt-source-off', show(routes(off)));
    expect(f).toMatchObject({ severity: 'problem', title: 'Routes read Fx Plug lanes, which are off — they send 0', fix: { label: 'OPEN SETTINGS › PLUGINS', show: { settings: 'plugins' } } });
    expect(f.detail).toBe('1 route reads Fx Plug lanes, but those lanes are off in Settings › PLUGINS.');
    const ghost = fxRoute({ src: 'GHOST·X', curve: 'ext:ghost.x', plugin: null });
    expect(finding('rt-source-off', show(routes(ghost, fxRoute({ curve: 'ext:ghost.y' })))).detail).toBe('2 routes read ghost lanes, but StruKture has no plugin called ghost.');
    expect(result('rt-source-off', show(routes(fxRoute({ curve: 'ext:fxplug.kick', plugin: { id: 'fxplug', name: 'Fx Plug', enabled: true } }))))).toBeNull();
  });

  it('[0.52.0] a route from the SHOTZ plugin\'s lanes: registered and off, OPEN SETTINGS › PLUGINS; on, nothing', () => {
    // the route's plugin as showCheckContext reads it from the registry (the real SHOTZ plugin, registered at load)
    const ref = () => { const p = analyzerPlugin('shotz')!; return { id: p.id, name: p.name, enabled: p.enabled() }; };
    const cam3 = () => fxRoute({ src: 'SHOTZ·CAM 3', curve: 'ext:shotz.cam3', plugin: ref() });
    setShotzPrefs({ ...SHOTZ_DEFAULTS, on: false });
    const f = finding('rt-source-off', show(routes(cam3())));
    expect(f).toMatchObject({ severity: 'problem', title: 'Routes read SHOTZ lanes, which are off — they send 0', fix: { label: 'OPEN SETTINGS › PLUGINS', show: { settings: 'plugins' } } });
    expect(f.detail).toBe('1 route reads SHOTZ lanes, but those lanes are off in Settings › PLUGINS.');
    setShotzPrefs({ ...SHOTZ_DEFAULTS, on: true });
    expect(result('rt-source-off', show(routes(cam3())))).toBeNull();
    setShotzPrefs(SHOTZ_DEFAULTS);
  });

  it('LYRIC·WORD during songs without lyrics: a warning naming those songs', () => {
    const lyric = (over = {}) => fxRoute({ src: 'LYRIC·WORD', curve: 'lyric:word', ...over });
    const f = finding('rt-source-off', show(routes(lyric())));
    expect(f).toMatchObject({ severity: 'warning', title: 'Routes read lyrics, which 1 song does not have — they send 0', fix: { label: 'OPEN LYRICS', show: { panel: 'lyrics' } } });
    expect(f.detail).toBe('LYRIC·WORD sends nothing during Song One, which has no lyrics.');
    expect(f.subjects).toEqual([expect.objectContaining({ id: `song:${FX_SONG_ID}`, songId: FX_SONG_ID, fix: expect.objectContaining({ show: { setList: FX_SONG_ID } }) })]);
    // a song route only looks at its song; an every-song route skips the songs with no audio
    const two = { songs: { list: [fxSong(), SONG_B], data: { [FX_SONG_ID]: fxData({ lyricLines: 30 }), song_b: fxData() } } };
    expect(finding('rt-source-off', show(two, routes(lyric({ songId: 'song_b', active: false })))).detail).toBe('LYRIC·WORD sends nothing during Song B, which has no lyrics.');
    expect(result('rt-source-off', show(two, routes(lyric({ songId: FX_SONG_ID }))))).toBeNull();
    const gone = { songs: { list: [fxSong(), { ...SONG_B, missing: true }], data: { [FX_SONG_ID]: fxData({ lyricLines: 30 }) } } };
    expect(result('rt-source-off', show(gone, routes(lyric())))).toBeNull();
  });

  it('several readers off: the worst decides, both fixes offered', () => {
    const f = finding('rt-source-off', show(routes(deck(), fxRoute({ curve: 'lyric:word' }))));
    expect(f.severity).toBe('problem');
    expect(f.detail).toContain('LISTEN TO THE MIX are both off. LYRIC·WORD sends nothing during Song One');
    expect(f.fix?.label).toBe('OPEN DECK SYNC');
    expect(f.also?.label).toBe('OPEN LYRICS');
  });
});
