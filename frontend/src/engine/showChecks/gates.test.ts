import { describe, expect, it } from 'vitest';
import { AREA_SUMMARIES, SHOW_CHECKS } from './index';
import { ROUTING_CHECKS } from './routing';
import { OUTPUTS_CHECKS } from './outputs';
import { factoryRoutes, fxData, fxRoute, fxSong, FX_PERF, FX_SONG_ID, NATIVE_SENTINEL, nativeSentinels, showCtx, type DeepPartial } from './fixtures';
import { isSkip } from './util';
import type { RawFinding, ShowCtx, ShowRoute, Skip } from './types';
import { AREA_ORDER, SHOW_ACTIONS, verdictOf, type ShowArea, type ShowFix } from '../showCheckStore';
import { evaluateShowChecks } from '../showCheck';
import type { GateClosedWhy } from '../gateState';
import { SETTINGS_TABS } from '@/settings/settings';
import { PANEL_KEYS } from '@/dock/tree';
import { isGenericHelp } from '@/shell/hoverHelpContent';

/**
 * 0.42.0 SHOW CHECK for BEAT GATES and LIVE OVERRIDE: rt-gate-no-grid (a song-clock GATE on a song not analysed, a
 * deck-clock one on a deck with no beat grid), rt-override-standing (no grace, never a release), out-midi-notes (notes go
 * only to the chosen port), out-midi on the CC routes only, rt-routes-send-nothing's GATE and NOTE reasons, and the gate
 * edges a stall sent late in sys-ui-stall — each over a plain context, as the other area tests do.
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
}

/** §6.1's shape rules (routing.test.ts), and no native text in anything a finding shows. */
function expectShape(f: RawFinding): void {
  expect(f.detail.length).toBeGreaterThanOrEqual(40);
  expect(f.detail).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  for (const x of [f.fix, f.also, ...(f.subjects ?? []).map((s) => s.fix)]) if (x) expectFix(x);
  for (const s of f.subjects ?? []) expect(s.id).toMatch(/^[a-z]+:./);
  const ids = (f.subjects ?? []).map((s) => s.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect(JSON.stringify(f)).not.toContain(NATIVE_SENTINEL);
}

const def = (id: string) => {
  const d = SHOW_CHECKS.find((x) => x.id === id);
  if (!d) throw new Error(`no check ${id}`);
  return d;
};
/** 'n/a' when the gate says the feature is not in use, else what the check returns. */
function result(id: string, c: ShowCtx): RawFinding | Skip | null | 'n/a' {
  const d = def(id);
  return d.gate(c) ? d.run(c) : 'n/a';
}
function finding(id: string, c: ShowCtx): RawFinding & { severity: string; title: string } {
  const r = result(id, c);
  if (r === 'n/a' || r === null || isSkip(r)) throw new Error(`${id}: expected a finding, got ${JSON.stringify(r)}`);
  expectShape(r);
  return { ...r, severity: r.severity ?? def(id).severity, title: r.title ?? def(id).title };
}
function skipped(id: string, c: ShowCtx): Skip {
  const r = result(id, c);
  if (r === 'n/a' || r === null || !isSkip(r)) throw new Error(`${id}: expected NOT CHECKED, got ${JSON.stringify(r)}`);
  if (r.fix) expectFix(r.fix);
  return r;
}

const DESTS = [{ on: true, name: 'Wall', host: '10.0.0.9', port: '7000' }];
const show = (...overs: DeepPartial<ShowCtx>[]) => showCtx({ S: { dests: DESTS } }, ...overs);
const routes = (...rs: ShowRoute[]): DeepPartial<ShowCtx> => ({ routes: { all: [...factoryRoutes(), ...rs] } });
const SONG_B = fxSong({ id: 'song_b', name: 'Song B', source: 'C:\\Music\\Song B.wav' });
const SONG_C = fxSong({ id: 'song_c', name: 'Song C', source: 'C:\\Music\\Song C.wav' });

type Gate = NonNullable<ShowRoute['gate']>;
/** a GATE as the context reader gives it: ON·BEAT's own, on the song's grid, opening */
const gate = (over: Partial<Gate> = {}): Gate => ({ clock: 'song', carries: 'edges', label: 'every beat · ¼ beat · EDGES', implicit: true, canTrigger: true, problem: null, why: null, ...over });
/** X13: a gate with the engine's own word on it, as the context reader adds it */
const seen = (why: GateClosedWhy, over: Partial<Gate> = {}): Gate => gate({ ...over, why });
const onBeat = (over: Partial<ShowRoute> = {}) => fxRoute({ src: 'ON·BEAT', curve: 'on:beat', addr: '/beat', gate: gate(), ...over });
const deckHit = (sel: string, why: GateClosedWhy | null, over: Partial<ShowRoute> = {}) =>
  fxRoute({ src: 'DECK·HIT', curve: `deck:${sel}:hit`, addr: '/hit', gate: why ? seen(why, { clock: 'deck', label: 'each hit · 1 beat · EDGES · DECK 2\'s grid' }) : gate({ clock: 'deck' }), ...over });
/** Song One analysed (the fixture's), Song B in memory but not analysed */
const TWO: DeepPartial<ShowCtx> = { songs: { list: [fxSong(), SONG_B], data: { song_b: fxData({ analysed: false }) } } };

describe('the registry with BEAT GATES and LIVE OVERRIDE', () => {
  it('ROUTING 7, OUTPUTS 13, 122 in all (0.72.0 adds the sync lock and the BLENDER BRIDGE\'s 4, 0.43.0 adds BACKUP\'s 14, 0.48.2 lyrics-not-voice-timed, 0.50.0 DISGUISE BRIDGE\'s 3, 0.51.0 the SHOTZ BRIDGE\'s 2, 0.58.0 the FILLER slots\' 3); the new checks where their area lists them', () => {
    // (0.58.0: the FILLER slots' 3, one of them ROUTING's — after ROUTING_CHECKS' own)
    // 0.62.0: PROJECT's PulseNet BUNDLED not in this build; Strukture Timeline: the TOUCHDESIGNER BRIDGE's 9; 0.63.1 td-no-timecode; LIGHTACT API's one, OUTPUTS'
    expect(SHOW_CHECKS).toHaveLength(122);
    const count = (a: ShowArea) => SHOW_CHECKS.filter((d) => d.area === a).length;
    expect([count('ROUTING'), count('OUTPUTS')]).toEqual([7, 13]);
    expect(ROUTING_CHECKS.slice(-2).map((d) => d.id)).toEqual(['rt-gate-no-grid', 'rt-override-standing']);
    expect(OUTPUTS_CHECKS.map((d) => d.id).indexOf('out-midi-notes')).toBe(OUTPUTS_CHECKS.map((d) => d.id).indexOf('out-midi') + 1);
    expect(AREA_ORDER).toContain(def('rt-gate-no-grid').area);
  });

  it('their base severities and reads, and none is in use in a fresh show', () => {
    expect(def('rt-gate-no-grid')).toMatchObject({ area: 'ROUTING', severity: 'warning', reads: ['routes', 'songs', 'library'] });
    expect(def('rt-override-standing')).toMatchObject({ area: 'ROUTING', severity: 'warning', reads: ['routes', 'transport'] });
    expect(def('out-midi-notes')).toMatchObject({ area: 'OUTPUTS', severity: 'problem', reads: ['routes', 'midi', 'settings'], title: 'MIDI NOTE routes have no MIDI output — they play nothing' });
    for (const id of ['rt-gate-no-grid', 'rt-override-standing', 'out-midi-notes']) expect([id, def(id).gate(showCtx())]).toEqual([id, false]);
  });

  it('a fresh show reads OK through all 98', () => {
    const ev = evaluateShowChecks(SHOW_CHECKS, showCtx(), { mem: new Map(), acks: {} });
    expect(ev.failures).toEqual([]);
    expect(ev.notChecked).toEqual([]);
    expect(ev.items.filter((i) => i.state === 'counted')).toEqual([]);
    expect(verdictOf(ev.items)).toBe('OK');
  });

  it('never show a native text', () => {
    const c = show(nativeSentinels(), TWO, { transport: { blackout: true }, midi: { started: true, outputs: [], status: 'no MIDI inputs connected' }, machine: { gateEdges: { late: 2, skipped: 1, longestMs: 150 } } },
      routes(onBeat(), deckHit('2', 'deck-no-grid'), fxRoute({ override: 0.5 }), fxRoute({ kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 10' })));
    let fired = 0;
    for (const id of ['rt-gate-no-grid', 'rt-override-standing', 'out-midi-notes', 'sys-ui-stall']) {
      const r = result(id, c);
      if (r && r !== 'n/a' && !isSkip(r)) fired++;
      expect(JSON.stringify(r)).not.toContain(NATIVE_SENTINEL);
    }
    expect(fired).toBe(4);
  });

  it('the ROUTING "Checked:" line counts the gated routes and the overrides standing', () => {
    const line = (c: ShowCtx) => AREA_SUMMARIES(c).find((a) => a.area === 'ROUTING')!.what;
    expect(line(show())).toBe('0 routes on · 4 example routes from a new project are not judged — change one and it is');
    expect(line(show(routes(onBeat(), fxRoute({ kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 10', gate: gate({ carries: 'notes' }) }), fxRoute({ override: 0.25 })))))
      .toBe('3 routes on · 2 gated · 1 overridden · 4 example routes from a new project are not judged — change one and it is');
    // an OVERRIDE on an example route counts too
    expect(line(show({ routes: { all: factoryRoutes().map((r, i) => (i === 0 ? { ...r, override: 1 } : r)) } }))).toBe('0 routes on · 1 overridden · 4 example routes from a new project are not judged — change one and it is');
  });
});

describe('rt-gate-no-grid', () => {
  it('in use while a user route has a GATE something opens — on the song\'s grid or a deck\'s', () => {
    expect(result('rt-gate-no-grid', show(routes(fxRoute())))).toBe('n/a');
    expect(result('rt-gate-no-grid', show(routes(onBeat({ gate: gate({ canTrigger: false, problem: 'Nothing opens this GATE' }) }))))).toBe('n/a');
    expect(result('rt-gate-no-grid', show(routes(onBeat({ on: false }))))).toBe('n/a');
    expect(result('rt-gate-no-grid', show(routes(onBeat())))).toBeNull();
    expect(result('rt-gate-no-grid', show(routes(deckHit('2', null))))).toBeNull();
  });

  it('a SONG route on a song not analysed: a problem — it never opens before that song is analysed', () => {
    const r = onBeat({ songId: 'song_b', active: false });
    const f = finding('rt-gate-no-grid', show(TWO, routes(r)));
    expect([f.severity, f.title, f.reason]).toEqual(['problem', 'Beat gates wait for a song to be analysed', 'songs']);
    expect(f.detail).toBe('ON·BEAT → /beat opens on the song\'s beat grid, and Song B has not been analysed yet — there it stays closed and sends 0 or nothing. Activate it once to analyse it; a song without a BPM / BEAT GRID gates on the beats StruKture detected.');
    expect(f.subjects).toEqual([expect.objectContaining({ id: `route:${r.id}`, routeId: r.id, label: 'ON·BEAT → /beat', fix: expect.objectContaining({ label: 'SHOW ROUTE', show: { route: r.id }, mcp: `set_route {"id":"${r.id}"}` }) })]);
    expect(f.fix).toMatchObject({ label: 'SHOW ROUTE', show: { route: r.id } });
    expect(f.also).toMatchObject({ label: 'OPEN IN SET LIST', show: { setList: 'song_b' } });
    expect(f.also?.help).toMatch(/^Open Song B in SET LIST with its ⋯ menu — a click on the song makes it the active one/);
  });

  it('an every-song route meeting one song not analysed among analysed ones: a warning', () => {
    const f = finding('rt-gate-no-grid', show(TWO, routes(onBeat())));
    expect(f.severity).toBe('warning');
    expect(f.detail).toMatch(/^ON·BEAT → \/beat opens on the song's beat grid, and Song B has not been analysed yet/);
    // every song of the set list not analysed, in memory or in the song library: a problem
    const none = { songs: { list: [fxSong(), SONG_B], data: { [FX_SONG_ID]: fxData({ analysed: false }), song_b: fxData({ analysed: false }) } }, library: { cached: { [FX_SONG_ID]: false } } };
    const all = finding('rt-gate-no-grid', show(none, routes(onBeat())));
    expect(all.severity).toBe('problem');
    expect(all.detail).toContain('and Song One and Song B have not been analysed yet — there it stays closed and sends 0 or nothing. Activate them once to analyse them;');
    // a song with no data in memory at all is not analysed either
    expect(finding('rt-gate-no-grid', show({ songs: { list: [fxSong(), SONG_C] } }, routes(onBeat()))).detail).toContain('and Song C has not been analysed yet');
  });

  it('several routes: counted and named once each; one subject per route', () => {
    const a = onBeat(), b = fxRoute({ src: 'AN·ENERGY', addr: '/energy', gate: gate({ carries: 'stream' }) }), c = onBeat({ addr: '/beat2' });
    const f = finding('rt-gate-no-grid', show(TWO, routes(a, b, c)));
    expect(f.detail).toMatch(/^3 gated routes \(ON·BEAT and AN·ENERGY\) open on the song's beat grid, and Song B has not been analysed yet — there they stay closed and send 0 or nothing\. Activate it once/);
    expect(f.subjects?.map((s) => s.routeId)).toEqual([a.id, b.id, c.id]);
  });

  it('an every-song route with an empty set list: a problem, nothing to open in', () => {
    const f = finding('rt-gate-no-grid', show({ songs: { list: [] } }, routes(onBeat())));
    expect([f.severity, f.reason]).toEqual(['problem', 'empty']);
    expect(f.detail).toBe('ON·BEAT → /beat opens on the song\'s beat grid, but the set list has no song, so it stays closed.');
    expect(f.also).toBeUndefined();
  });

  it('nothing when every song in a route\'s scope is analysed, or while the others decode, are analysed by an import, or have no audio', () => {
    expect(result('rt-gate-no-grid', show(routes(onBeat())))).toBeNull();
    expect(result('rt-gate-no-grid', show({ songs: { list: [fxSong(), SONG_B], data: { song_b: fxData() } } }, routes(onBeat())))).toBeNull();
    // a SONG route of the analysed song: the other song is not its
    expect(result('rt-gate-no-grid', show(TWO, routes(onBeat({ songId: FX_SONG_ID }))))).toBeNull();
    for (const over of [{ loading: true }, { analyzing: true }, { missing: true }]) {
      expect([over, result('rt-gate-no-grid', show({ songs: { list: [fxSong(), { ...SONG_B, ...over }], data: { song_b: fxData({ analysed: false }) } } }, routes(onBeat())))]).toEqual([over, null]);
    }
  });

  it('a song whose analysis is stored in the song library is analysed — in memory or not, it reads back when it starts', () => {
    // Song B's analysis is in the library, not read into memory yet (only the active song is at open; warmSetList keeps 8)
    const stored = { library: { cached: { song_b: true } } };
    expect(result('rt-gate-no-grid', show(TWO, stored, routes(onBeat({ songId: 'song_b', active: false }))))).toBeNull();
    expect(result('rt-gate-no-grid', show(TWO, stored, routes(onBeat())))).toBeNull();
    // the stored one counts as analysed for the every-song route's problem too: one song in the library makes it a warning
    const none = { songs: { list: [fxSong(), SONG_B], data: { [FX_SONG_ID]: fxData({ analysed: false }), song_b: fxData({ analysed: false }) } } };
    const f = finding('rt-gate-no-grid', show(none, routes(onBeat())));
    expect([f.severity, f.detail]).toEqual(['warning', expect.stringContaining('and Song B has not been analysed yet')]);
    expect(f.detail).not.toContain('Song One');
  });

  it('the song library not read yet: NOT CHECKED while a song with a fingerprint waits — its analysis may be stored there', () => {
    const s = skipped('rt-gate-no-grid', show(TWO, { library: { scanned: false } }, routes(onBeat())));
    expect(s.skip).toBe('the song library has not been read yet — press CHECK NOW');
    // a song without a fingerprint has no library record to wait for
    const plain = { songs: { list: [fxSong(), { ...SONG_B, fingerprint: false }], data: { song_b: fxData({ analysed: false }) } }, library: { scanned: false } };
    expect(finding('rt-gate-no-grid', show(plain, routes(onBeat()))).detail).toContain('and Song B has not been analysed yet');
    expect(def('rt-gate-no-grid').needs).toEqual(['library']);
  });

  it('a deck-clock GATE never waits for a song: its deck\'s grid is its own', () => {
    expect(result('rt-gate-no-grid', show(TWO, routes(deckHit('2', null))))).toBeNull();
    expect(result('rt-gate-no-grid', show({ songs: { list: [] } }, routes(deckHit('2', null))))).toBeNull();
    // the deck merely stopped: its gate is closed for that, not for a grid
    expect(result('rt-gate-no-grid', show(routes(deckHit('2', 'deck-stopped'))))).toBeNull();
  });

  it('X13: a deck-clock GATE whose deck plays a track with no beat grid — a warning of its own, DECK VIEWER beside it', () => {
    const r = deckHit('2', 'deck-no-grid');
    const f = finding('rt-gate-no-grid', show(routes(r)));
    expect([f.severity, f.title, f.reason]).toEqual(['warning', 'Beat gates wait for a deck\'s beat grid', 'deck']);
    expect(f.detail).toBe('DECK·HIT → /hit opens on a deck\'s beat grid, but DECK 2 plays a track with no beat grid — there it stays closed and sends 0 or nothing. DECK VIEWER shows the beat lines StruKture reads: a track rekordbox has not analysed has none, and DECK SYNC reads them only once it has joined the DJ network.');
    expect(f.subjects?.map((s) => s.routeId)).toEqual([r.id]);
    expect(f.also).toMatchObject({ label: 'OPEN DECK VIEWER', show: { panel: 'deckviewer' } });
    // the followed deck and MIX by their names; two decks, two routes
    const two = finding('rt-gate-no-grid', show(routes(deckHit('f', 'deck-no-grid'), deckHit('21', 'deck-no-grid', { curve: 'deckess:21:onset', src: 'DECK·ONSET' }))));
    expect(two.detail).toMatch(/^2 gated routes \(DECK·HIT and DECK·ONSET\) open on a deck's beat grid, but the followed deck and MIX play a track with no beat grid — there they stay closed and send 0 or nothing\./);
  });

  it('a song not analysed and a deck with no grid: one finding, both said, the worst decides', () => {
    const f = finding('rt-gate-no-grid', show(TWO, routes(onBeat({ songId: 'song_b' }), deckHit('3', 'deck-no-grid'))));
    expect([f.severity, f.title, f.reason]).toEqual(['problem', 'Beat gates wait for a song to be analysed and a deck\'s beat grid', 'songs,deck']);
    expect(f.detail).toContain('has not been analysed yet');
    expect(f.detail).toContain('but DECK 3 plays a track with no beat grid');
    expect(f.subjects).toHaveLength(2);
    expect(f.also?.label).toBe('OPEN IN SET LIST');
  });
});

describe('rt-override-standing', () => {
  const ovr = (over: Partial<ShowRoute> = {}) => fxRoute({ addr: '/x', override: 0.5, ...over });
  const RELEASE_HOW = 'An OVERRIDE is never saved — it was set in this session — and lasts until it is released: double-click the value in ROUTING, ✕ RELEASE under its row, or PANIC.';

  it('in use while any route is overridden — an example route too, an OVERRIDE is always a press', () => {
    expect(result('rt-override-standing', show(routes(fxRoute())))).toBe('n/a');
    const all = factoryRoutes().map((r, i) => (i === 0 ? { ...r, override: 1 } : r));
    const example = show({ routes: { all } });
    expect(example.routes.userOn).toEqual([]);
    const f = finding('rt-override-standing', example);
    expect(f.subjects?.map((s) => s.routeId)).toEqual([all[0].id]);
    // an OVERRIDE of 0 is an OVERRIDE
    expect(result('rt-override-standing', show(routes(ovr({ override: 0 }))))).not.toBe('n/a');
  });

  it('one route: a warning naming it, how it is released, and that it is never saved', () => {
    const r = ovr();
    const f = finding('rt-override-standing', show(routes(r)));
    expect([f.severity, f.title]).toEqual(['warning', 'A route is overridden — it sends a value set by hand']);
    expect(f.detail).toBe(`AN·ENERGY → /x sends a value set by hand (OVERRIDE) instead of its source. ${RELEASE_HOW}`);
    expect(f.subjects).toEqual([{ id: `route:${r.id}`, label: 'AN·ENERGY → /x', routeId: r.id, fix: f.fix }]);
    // D9: an OVERRIDE is never called a pin or a hold
    expect(JSON.stringify(f)).not.toMatch(/\b(pin|pinned|hold|held)\b/i);
  });

  it('SHOW ROUTE never releases it: no action, the MCP hint is set_route_override with null', () => {
    const r = ovr();
    const f = finding('rt-override-standing', show(routes(r)));
    expect(f.fix).toEqual({
      label: 'SHOW ROUTE', show: { route: r.id }, mcp: `set_route_override {"id":"${r.id}","value":null}`,
      help: 'Open ROUTING and flash the overridden row — ✕ RELEASE under it lets the route follow its source again. SHOW CHECK never releases an OVERRIDE for you.',
    });
    expect(f.fix?.act).toBeUndefined();
    for (const s of f.subjects ?? []) expect(s.fix?.act).toBeUndefined();
  });

  it('BLACKOUT on: it says BLACKOUT sends 0 over it for now and gives it back', () => {
    const f = finding('rt-override-standing', show({ transport: { blackout: true } }, routes(ovr())));
    expect(f.detail).toBe(`AN·ENERGY → /x sends a value set by hand (OVERRIDE) instead of its source — BLACKOUT sends 0 over it for now, and it comes back when BLACKOUT is switched off. ${RELEASE_HOW}`);
    const two = finding('rt-override-standing', show({ transport: { blackout: true } }, routes(ovr(), ovr({ src: 'ON·BEAT', addr: '/b' }))));
    expect(two.detail).toContain(' — BLACKOUT sends 0 over them for now, and they come back when BLACKOUT is switched off.');
  });

  it('several: counted in the title, one subject each, the first one\'s SHOW ROUTE', () => {
    const a = ovr(), b = ovr({ src: 'ON·BEAT', addr: '/b', songId: FX_SONG_ID }), c = ovr({ kind: 'DMX', addr: 'Art-Net U1 · Ch 4' });
    const f = finding('rt-override-standing', show(routes(a, b, c)));
    expect(f.title).toBe('3 routes are overridden — they send values set by hand');
    expect(f.detail).toBe(`AN·ENERGY → /x, ON·BEAT → /b and AN·ENERGY → Art-Net U1 · Ch 4 send values set by hand (OVERRIDE) instead of their sources. ${RELEASE_HOW}`);
    expect(f.subjects?.map((s) => s.routeId)).toEqual([a.id, b.id, c.id]);
    expect(f.fix?.show).toEqual({ route: a.id });
  });

  it('X12: no grace — counted on the first pass, and it stands while any OVERRIDE does', () => {
    expect(def('rt-override-standing').graceMs).toBeUndefined();
    expect(def('rt-override-standing').holdMs).toBeUndefined();
    const items = evaluateShowChecks([def('rt-override-standing')], show(routes(ovr())), { mem: new Map(), acks: {} }).items;
    expect(items.map((i) => [i.id, i.state])).toEqual([['rt-override-standing', 'counted']]);
    expect(verdictOf(items)).toBe('NEEDS ATTENTION');
  });
});

describe('out-midi-notes', () => {
  const note = (over: Partial<ShowRoute> = {}) => fxRoute({ src: 'AN·KICK', curve: 'kick', kind: 'MIDI', target: 'Drums', addr: 'MIDI NOTE 36 · ch 10', ...over });
  const notesOn = (...over: DeepPartial<ShowCtx>[]) => show(routes(note()), ...over);
  const started = (outputs: string[], status = 'no MIDI inputs connected') => ({ midi: { started: true, outputs, status } });

  it('in use while a user route plays MIDI NOTEs — a CC route, or a NOTE address that does not parse, is not one', () => {
    expect(note().midiNote).toEqual({ note: 36, ch: 9 });
    expect(result('out-midi-notes', show())).toBe('n/a');
    expect(result('out-midi-notes', show(routes(fxRoute({ kind: 'MIDI' }))))).toBe('n/a');
    expect(result('out-midi-notes', show(routes(note({ addr: 'MIDI NOTE 200 · ch 1' }))))).toBe('n/a');
    expect(result('out-midi-notes', show(routes(note({ on: false }))))).toBe('n/a');
  });

  it('NOT CHECKED until MIDI starts (START MIDI), and while its ports are still opening', () => {
    const s = skipped('out-midi-notes', notesOn());
    expect(s.skip).toBe('MIDI ports are listed once MIDI starts');
    expect(s.fix).toMatchObject({ label: 'START MIDI', act: 'midi-start' });
    expect(skipped('out-midi-notes', notesOn(started([], 'requesting MIDI access…'))).skip).toBe('MIDI is still opening its ports — CHECK NOW in a moment');
  });

  it('MIDI access denied, or no Web MIDI: a problem', () => {
    const f = finding('out-midi-notes', notesOn(started(['Port A'], 'MIDI access denied')));
    expect([f.severity, f.title, f.reason]).toEqual(['problem', 'MIDI NOTE routes have no MIDI output — they play nothing', 'access']);
    expect(f.detail).toBe('1 MIDI NOTE route is on, but MIDI access was denied, so no note goes out.');
    expect(f.fix).toMatchObject({ label: 'OPEN SETTINGS › MIDI', show: { settings: 'midi' } });
    expect(finding('out-midi-notes', notesOn(started([], 'Web MIDI unavailable in this browser'))).detail).toBe('1 MIDI NOTE route is on, but this browser has no Web MIDI, so no note goes out.');
  });

  it('no MIDI output at all (X6): a problem', () => {
    const f = finding('out-midi-notes', notesOn(started([])));
    expect([f.severity, f.reason]).toEqual(['problem', 'none']);
    expect(f.detail).toBe('1 MIDI NOTE route is on, but no MIDI output exists, so no note goes out — connect the interface or make a virtual MIDI port.');
  });

  it('Output device None (or never chosen): a problem — notes never go to the first port', () => {
    for (const midiOut of ['None', '']) {
      const f = finding('out-midi-notes', notesOn(started(['Port A']), { S: { midiOut } }));
      expect([midiOut, f.severity, f.reason]).toEqual([midiOut, 'problem', 'unset']);
      expect(f.detail).toBe('1 MIDI NOTE route is on, but Settings › MIDI › Output device is None — notes never go to a port you did not choose, so it plays nothing. Pick the port the instrument or desk listens on.');
    }
    const two = finding('out-midi-notes', show(routes(note(), note({ addr: 'MIDI NOTE 38 · ch 10' })), started(['Port A'])));
    expect(two.detail).toBe('2 MIDI NOTE routes are on, but Settings › MIDI › Output device is None — notes never go to a port you did not choose, so they play nothing. Pick the port the instrument or desk listens on.');
  });

  it('the chosen port not connected: a problem', () => {
    const f = finding('out-midi-notes', notesOn(started(['Port A']), { S: { midiOut: 'Drum Box' } }));
    expect([f.severity, f.reason]).toEqual(['problem', 'missing']);
    expect(f.detail).toBe('1 MIDI NOTE route is on, but Drum Box is not connected — no note goes out until it is.');
  });

  it('nothing when the chosen port is connected', () => {
    expect(result('out-midi-notes', notesOn(started(['Port A', 'Drum Box']), { S: { midiOut: 'Drum Box' } }))).toBeNull();
  });

  it("CUE OUT's MIDI notes count too, alone or beside the routes [0.64.0]", () => {
    const cues = (midiOut: string, ...over: Parameters<typeof show>) => show(started(['Port A']), ...over, { S: { cueMidiOn: true, midiOut } });
    const alone = finding('out-midi-notes', cues('None'));
    expect(alone).toMatchObject({ reason: 'unset', title: 'CUE OUT\'s MIDI notes have no MIDI output — they play nothing' });
    expect(alone.detail).toBe('CUE OUT\'s MIDI notes are on, but Settings › MIDI › Output device is None — notes never go to a port you did not choose, so they play nothing. Pick the port the instrument or desk listens on.');
    expect(finding('out-midi-notes', cues('Desk')).detail).toBe('CUE OUT\'s MIDI notes are on, but Desk is not connected — no note goes out until it is.');
    const both = finding('out-midi-notes', cues('None', routes(note())));
    expect(both.title).toBe('MIDI NOTE routes have no MIDI output — they play nothing');
    expect(both.detail).toContain('1 MIDI NOTE route and CUE OUT\'s MIDI notes are on, but Settings › MIDI › Output device is None');
    expect(both.detail).toContain('so they play nothing');
    expect(result('out-midi-notes', cues('Port A'))).toBeNull();
  });
});

describe('out-midi counts the CC routes only', () => {
  const started = (outputs: string[]) => ({ midi: { started: true, outputs, status: 'no MIDI inputs connected' } });

  it('a MIDI NOTE route alone — parsed or not — is not out-midi\'s', () => {
    expect(result('out-midi', show(routes(fxRoute({ kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 10' }))))).toBe('n/a');
    expect(result('out-midi', show(routes(fxRoute({ kind: 'MIDI', addr: 'MIDI NOTE 200' }))))).toBe('n/a');
    // a CC route with no CC is still a CC route (rt-routes-send-nothing says it sends nothing)
    expect(result('out-midi', show(routes(fxRoute({ kind: 'MIDI', addr: 'MIDI ch 1' }))))).not.toBe('n/a');
  });

  it('beside a CC route it counts only the CC route, and None with one port stays its own (the CC falls back to that port)', () => {
    const c = show(routes(fxRoute({ kind: 'MIDI' }), fxRoute({ kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 10' })), started([]));
    expect(finding('out-midi', c).detail).toBe('1 MIDI route is on, but no MIDI output exists, so the CCs go nowhere — connect the interface or make a virtual MIDI port.');
    const one = show(routes(fxRoute({ kind: 'MIDI' }), fxRoute({ kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 10' })), started(['Port A']));
    expect(result('out-midi', one)).toBeNull();
    expect(finding('out-midi-notes', one).reason).toBe('unset');
  });
});

describe('rt-routes-send-nothing: GATE and MIDI NOTE reasons', () => {
  it('a MIDI address with neither a CC nor a NOTE 0–127 · ch 1–16', () => {
    for (const addr of ['MIDI ch 1', 'MIDI NOTE 200 · ch 1', 'MIDI NOTE 36 · ch 17']) {
      expect([addr, finding('rt-routes-send-nothing', show(routes(fxRoute({ kind: 'MIDI', addr })))).detail]).toEqual([addr, expect.stringContaining('— no CC or NOTE 0–127 · ch 1–16 in its address')]);
    }
  });

  it('a MIDI NOTE route whose GATE nothing opens: no note ever', () => {
    const r = fxRoute({ kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 10', gate: gate({ carries: 'notes', canTrigger: false, problem: 'A MIDI NOTE route plays one note per GATE opening — AN·ENERGY has no beats or hits of its own: set a GATE with a REPEAT.' }) });
    expect(finding('rt-routes-send-nothing', show(routes(r))).detail).toBe('This route looks live in ROUTING but nothing leaves for it: AN·ENERGY — a MIDI NOTE route plays one note per GATE opening, and nothing opens its GATE. What it drives stays where it is.');
  });

  it('an OSC, DMX or MIDI CC route whose GATE never opens, with why', () => {
    const problem = 'Nothing opens this GATE: AN·ENERGY has no beats or hits of its own — switch REPEAT on to open it every N beats or bars.';
    const r = fxRoute({ gate: gate({ carries: 'stream', implicit: false, canTrigger: false, problem }) });
    expect(finding('rt-routes-send-nothing', show(routes(r))).detail).toContain(`AN·ENERGY — its GATE never opens — ${problem}`);
    const d = fxRoute({ kind: 'DMX', gate: gate({ carries: 'level', implicit: false, canTrigger: false, problem }) });
    expect(finding('rt-routes-send-nothing', show(routes(d))).detail).toContain('its GATE never opens');
    // a MIDI CC route too: its GATE never lets the source through again (it streams CC 0)
    const cc = fxRoute({ kind: 'MIDI', addr: 'MIDI CC 20 · ch 1', gate: gate({ carries: 'stream', implicit: false, canTrigger: false, problem }) });
    expect(finding('rt-routes-send-nothing', show(routes(cc))).detail).toContain(`AN·ENERGY — its GATE never opens — ${problem}`);
  });

  it('a GATE that never opens, said by SEND: STREAM (a MIDI CC route\'s too) and a DMX level stream 0, so the receiver sits at 0; EDGES send nothing [S5]', () => {
    const problem = 'Nothing opens this GATE: AN·ENERGY has no beats or hits of its own — switch REPEAT on to open it every N beats or bars.';
    const why = `AN·ENERGY — its GATE never opens — ${problem}`;
    const dead = (carries: 'stream' | 'level' | 'edges', over: Partial<ShowRoute> = {}) => fxRoute({ ...over, gate: gate({ carries, implicit: false, canTrigger: false, problem }) });
    for (const r of [dead('stream'), dead('level', { kind: 'DMX' }), dead('stream', { kind: 'MIDI', addr: 'MIDI CC 20 · ch 1' })]) {
      const f = finding('rt-routes-send-nothing', show(routes(r)));
      expect([r.kind, f.title, f.detail]).toEqual([r.kind, '1 route sends only 0', `This route looks live in ROUTING but streams only 0: ${why}. What it drives sits at 0.`]);
    }
    const edges = finding('rt-routes-send-nothing', show(routes(dead('edges'))));
    expect([edges.title, edges.detail]).toEqual(['1 route sends nothing', `This route looks live in ROUTING but nothing leaves for it: ${why}. What it drives stays where it is.`]);
    const both = finding('rt-routes-send-nothing', show(routes(dead('edges'), dead('stream'))));
    expect([both.title, both.detail]).toEqual(['2 routes send nothing or only 0', `This route looks live in ROUTING but nothing leaves for it: ${why}. What it drives stays where it is. This route looks live in ROUTING but streams only 0: ${why}. What it drives sits at 0.`]);
  });

  it('nothing for gated routes something opens', () => {
    expect(result('rt-routes-send-nothing', show(routes(onBeat(), fxRoute({ kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 10', gate: gate({ carries: 'notes' }) }))))).toBeNull();
  });
});

describe('sys-ui-stall: gate edges a stalled frame sent late or skipped (X31)', () => {
  type Pause = ShowCtx['machine']['pauses'][number];
  const pause = (ms: number, ago = 5000): Pause => ({ at: FX_PERF - ago, ms, playing: true, cause: '', label: '' });
  const pauses = (...ps: Pause[]): DeepPartial<ShowCtx> => ({ machine: { pauses: ps, longestMs: Math.max(0, ...ps.map((p) => p.ms)) } });
  const edges = (late: number, skipped: number, longestMs: number): DeepPartial<ShowCtx> => ({ machine: { gateEdges: { late, skipped, longestMs } } });
  const toWall = () => routes(fxRoute({ target: 'Wall' }));
  const END = ' The music keeps playing. Close programs the show does not need, and leave big edits — a long KEYFRAMES lane, opening a project — for between songs.';
  const HOLD = 'While it pauses, routes without their own RATE send nothing: the lights and video that follow them hold, then jump';

  it('none in the window: nothing, and no gate sentence beside the pauses', () => {
    expect(result('sys-ui-stall', show(toWall()))).toBeNull();
    expect(finding('sys-ui-stall', show(toWall(), pauses(pause(600)))).detail).not.toContain('BEAT GATES');
  });

  it('below every stall threshold, any late or skipped edge is a warning of its own', () => {
    const f = finding('sys-ui-stall', show(toWall(), edges(3, 1, 180)));
    expect([f.severity, f.title, f.reason]).toEqual(['warning', 'Beat gates went out late while the show ran', 'gates']);
    expect(f.detail).toBe(`In the last minute StruKture drew a frame up to 180 ms after the one before while the show ran, and BEAT GATES in ROUTING sent 3 openings late and skipped 1 opening: a gate opens and closes on the frame its beat falls in, so what those routes drive came in late or not at all.${END}`);
    expect(f.fix).toMatchObject({ label: 'GUIDE', show: { guide: 'machine-health' } });
    expect(finding('sys-ui-stall', show(toWall(), edges(1, 0, 120))).detail).toContain('BEAT GATES in ROUTING sent 1 opening late: a gate opens and closes on the frame its beat falls in, so what those routes drive came in late.');
    expect(finding('sys-ui-stall', show(toWall(), edges(0, 2, 400))).detail).toContain('BEAT GATES in ROUTING skipped 2 openings: a gate');
    // two short pauses alone are nothing; with a late edge, the edge is said
    expect(result('sys-ui-stall', show(toWall(), pauses(pause(300), pause(320))))).toBeNull();
    expect(finding('sys-ui-stall', show(toWall(), pauses(pause(300), pause(320)), edges(1, 0, 320))).reason).toBe('gates');
  });

  it('with the pauses: the gate sentence after the RATE one, the pauses decide the rest', () => {
    const f = finding('sys-ui-stall', show(toWall(), pauses(pause(300), pause(320), pause(450)), edges(2, 1, 450)));
    expect([f.severity, f.title, f.reason]).toEqual(['warning', 'StruKture paused while the show was running', 'pauses']);
    expect(f.detail).toBe(`In the last minute StruKture paused 3 times while the show ran — the longest for 450 ms. ${HOLD}. BEAT GATES in ROUTING sent 2 openings late (up to 450 ms) and skipped 1 opening.${END}`);
    const live = finding('sys-ui-stall', show(toWall(), { routes: { streaming: true }, transport: { playing: true } }, pauses(pause(1200, 4000), pause(1500, 20_000)), edges(0, 3, 1500)));
    expect([live.severity, live.reason]).toEqual(['problem', 'long']);
    expect(live.detail).toContain(' BEAT GATES in ROUTING skipped 3 openings. The music keeps playing.');
  });

  it('the title carries no number', () => {
    expect(finding('sys-ui-stall', show(toWall(), edges(3, 1, 180))).title).not.toMatch(/\d/);
  });
});
