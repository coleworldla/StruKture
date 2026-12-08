import { beforeEach, describe, expect, it, vi } from 'vitest';
import { handleMcpRequest } from './mcp';
import { E, setActiveSong, songDataFor } from './state';
import { autoAddress, collectOutputs, frameIndex, mappings, routeSends, routeVal, setMappings, type Mapping } from './routing';
import { clearHistory } from './notes';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { useSettings } from '@/settings/settings';
import { logEntries } from '@/log/log';
import { hasPanel } from '@/dock/tree';
import { useViewFocus } from './viewFocus';
import { emptyReuseLibrary, setDeviceReuseLibrary, setProjectReuseLibrary } from './reuseLibraryStore';
import type { Analysis } from './analysis';

/**
 * 0.31.0, the TouchDesigner workflow findings of POPtober (item 4): get_route_values, ALL LEVEL, FOLLOW THE MODEL keeping
 * the LOG in view, and show / FOLLOW pointing at a ROUTING row or a saved move.
 */
function fakeAnalysis(dur = 20): Analysis {
  const n = dur * 30;
  const ramp = new Float32Array(n).map((_v, i) => i / (n - 1));
  const flat = new Float32Array(n).fill(0.5);
  const C = { full: ramp, low: flat, bass: flat, mid: flat, high: flat, pitch: flat, energy: ramp, brightness: flat, vocal: flat, density: flat };
  return { dur, sr: 44100, C, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: new Float32Array(n), bpm: 120, beatDur: 0.5, beats: Array.from({ length: 40 }, (_v, i) => i * 0.5), downbeats: Array.from({ length: 10 }, (_v, i) => i * 2), events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [{ start: 0, end: 10, e: 0.5, name: 'Intro' }, { start: 10, end: 20, e: 0.8, name: 'Drop' }], bassNotes: [], totalBeats: 40 } as unknown as Analysis;
}
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await handleMcpRequest('tools/call', { name, arguments: args })) as { content: { text: string }[]; isError: boolean };
  return { isError: r.isError, value: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) };
};
const isOpen = (key: Parameters<typeof hasPanel>[1]) => { const d = useApp.getState().dock; return !!d.floats[key] || hasPanel(d.layout, key); };
const route = (id: string, o: Partial<Mapping> = {}): Mapping => ({ id, src: 'AN·ENERGY', curve: 'energy', color: '#fff', target: 'TouchDesigner', addr: '/strukture/TD/an_energy', kind: 'OSC', on: true, addrAuto: true, songId: null, ...o });

const settings0 = useSettings.getState().set;
let songId = '';
beforeEach(() => {
  clearHistory();
  useApp.setState({ songs: [], activeSong: 0 });
  useApp.getState().choosePreset('STUDIO');
  usePrefs.setState({ mcpDev: false, mcpFollow: false });
  useSettings.setState({ set: { ...settings0, dests: [{ on: true, name: 'TouchDesigner', host: '127.0.0.1', port: '9000' }, { on: true, name: 'Resolume Arena', host: '127.0.0.1', port: '7000' }] } });
  const i = useApp.getState().addSong({ name: 'STRATA_TC_01150000', dur: 20, bpm: 120, nEv: 0, source: 'C:/Music/Strata.wav' });
  const song = useApp.getState().songs[i];
  songId = song.id;
  songDataFor(song.id).analysis = fakeAnalysis();
  songDataFor(song.id).kfTracks = [{ id: 'kt1', name: 'Beam', addr: '', color: '#fff', smooth: true, keys: [[0, 0], [10, 1]] }];
  setActiveSong(song.id);
  E.cues.length = 0;
  setMappings([]);
  routeSends.clear();
  setProjectReuseLibrary(emptyReuseLibrary()); setDeviceReuseLibrary(emptyReuseLibrary());
  useViewFocus.setState({ library: null, route: null });
});

describe('get_route_values [0.31.0]', () => {
  it('says what each route of the active song carries now, what it last sent, how long ago and how often', async () => {
    setMappings([route('r1'), route('r2', { curve: 'phase:bar', src: 'PHASE·BAR', addr: '/strukture/TD/phase_bar', argType: 'i' }), route('r3', { songId: 'song_other', addr: '/x' }), route('r4', { on: false })]);
    let r = (await call('get_route_values')).value;
    expect(r).toMatchObject({ playing: false, streaming: false, blackout: false });
    expect(r.routes.map((x: { id: string }) => x.id)).toEqual(['r1', 'r2', 'r4']);                     // the active song's (r3 is another song's)
    const t = r.positionSec;
    expect(r.routes[0]).toMatchObject({ input: routeVal('energy', t, frameIndex(t)), sent: null, sentMsAgo: null, sends: 0 });
    expect(r.routes[0].value).toBe(r.routes[0].input);
    expect(Number.isInteger(r.routes[1].value)).toBe(true);                                             // an INT route as it would leave
    expect(r.routes[2]).toMatchObject({ on: false, value: null });                                      // off: carries nothing
    collectOutputs(4, frameIndex(4), { natOsc: false, blackout: false, at: performance.now() - 50 });   // a send tick
    r = (await call('get_route_values', { id: 'r1' })).value;
    expect(r.routes).toHaveLength(1);
    expect(r.routes[0].sends).toBe(1);
    expect(r.routes[0].sent).toBe(routeVal('energy', 4, frameIndex(4)));
    expect(r.routes[0].sentMsAgo).toBeGreaterThanOrEqual(45);
    expect((await call('get_route_values', { all: true })).value.routes).toHaveLength(4);
    expect((await call('get_route_values', { id: 'nope' })).isError).toBe(true);
    expect((await call('get_route_values', { route: 'r1' })).value).toMatch(/unknown argument: route/);
  });
});

describe('ALL LEVEL: every-song routes as deep as song routes [0.31.0]', () => {
  it('set_destination allLevel moves the automatic addresses of the ALL routes to that destination, and only those', async () => {
    setMappings([
      route('all1', { addr: '/strukture/TD/an_energy' }),
      route('song1', { songId, addr: '/strukture/TD/strata/an_energy' }),
      route('typed', { addr: '/beam/intensity', addrAuto: false }),
      route('res', { target: 'Resolume Arena', addr: '/strukture/resolume/an_energy' }),
    ]);
    const r = await call('set_destination', { destination: 'TouchDesigner', allLevel: 'All' });
    expect(r.isError, String(r.value)).toBe(false);
    expect(r.value.destination.allLevel).toBe('all');
    expect(r.value.movedRoutes).toEqual([{ id: 'all1', from: '/strukture/TD/an_energy', to: '/strukture/TD/all/an_energy' }]);
    const addr = Object.fromEntries(mappings().map((m) => [m.id, m.addr]));
    expect(addr).toEqual({ all1: '/strukture/TD/all/an_energy', song1: '/strukture/TD/strata/an_energy', typed: '/beam/intensity', res: '/strukture/resolume/an_energy' });
    expect(logEntries().some((e) => e.src === 'routing' && /TouchDesigner · ALL LEVEL "all".*1 automatic address moved \(mcp\)/.test(e.msg))).toBe(true);
    // a new ALL route takes the level at once; get_settings reports it
    expect(autoAddress({ curve: 'phase:bar', src: 'PHASE·BAR', target: 'TouchDesigner', songId: null })).toBe('/strukture/TD/all/phase_bar');
    expect((await call('get_settings')).value.osc.destinations[0].allLevel).toBe('all');
    // cleared: back to two levels
    expect((await call('set_destination', { destination: 'TouchDesigner', allLevel: '' })).value.movedRoutes).toEqual([{ id: 'all1', from: '/strukture/TD/all/an_energy', to: '/strukture/TD/an_energy' }]);
    // one level only
    expect((await call('set_destination', { destination: 'TouchDesigner', allLevel: 'a/b' })).value).toMatch(/one address level/);
    expect((await call('set_destination', { destination: 'TouchDesigner', allLevel: 3 })).isError).toBe(true);
  });
});

describe('FOLLOW THE MODEL keeps the LOG in view and points at the row or move a write made [0.31.0]', () => {
  it('a read opens no LOG; a write opens a closed LOG small in the corner; a read polled again moves nothing [0.41.0]', async () => {
    usePrefs.setState({ mcpFollow: true });
    expect(isOpen('log')).toBe(false);
    await call('get_transport');
    await new Promise((r) => setTimeout(r, 20));
    expect(isOpen('log')).toBe(false);                                                                  // a read never opens it
    await call('add_cue', { t: 2, name: 'x' });
    await vi.waitFor(() => expect(isOpen('log') && isOpen('cuesheet')).toBe(true));
    await new Promise((r) => setTimeout(r, 20));
    const f = useApp.getState().dock.floats.log!;
    expect(f.w).toBeLessThanOrEqual(460); expect(f.h).toBeLessThanOrEqual(240);
    const z = useApp.getState().dock.zTop;
    for (let k = 0; k < 5; k++) await call('get_transport');
    await new Promise((r) => setTimeout(r, 20));
    expect(useApp.getState().dock.zTop).toBe(z);                                                        // nothing churns
  });
  it('off, it opens nothing', async () => {
    await call('get_transport'); await call('add_cue', { t: 2, name: 'x' });
    await new Promise((r) => setTimeout(r, 20));
    expect(isOpen('log')).toBe(false);
  });
  it('set_route flashes its ROUTING row; save_move selects the move in its collection', async () => {
    usePrefs.setState({ mcpFollow: true });
    setMappings([route('r1')]);
    await call('set_route', { id: 'r1', on: false });
    await vi.waitFor(() => expect(useViewFocus.getState().route).toEqual({ id: 'r1' }));
    expect(isOpen('routing')).toBe(true);
    const saved = (await call('save_move', { name: 'Rise', from: 0, to: 4, libraryScope: 'device' })).value;
    await vi.waitFor(() => expect(useViewFocus.getState().library).toEqual({ tab: 'moves', collection: 'device', id: saved.moveId }));
    expect(isOpen('library')).toBe(true);
  });
});

describe('show {route} / show {move} [0.31.0]', () => {
  it('points at a route or a saved move, and refuses one that is not there', async () => {
    setMappings([route('r1'), route('r9', { songId: 'song_other' })]);
    const r = (await call('show', { route: 'r1' })).value;
    expect(r.route).toBe('r1'); expect(useViewFocus.getState().route).toEqual({ id: 'r1' }); expect(isOpen('routing')).toBe(true);
    expect((await call('show', { route: 'r9' })).value.notes.join(' ')).toMatch(/another song/);
    expect((await call('show', { route: 'nope' })).value).toMatch(/no route/);
    const builtin = (await call('get_moves', { libraryScope: 'builtin' })).value.moves[0].id;
    expect((await call('show', { move: builtin })).value.move).toEqual({ tab: 'moves', collection: 'builtin', id: builtin });
    expect((await call('show', { move: 'move_nope' })).value).toMatch(/no move/);
  });
});

describe('the beat grid over MCP: set_grid_offset, align_grid, gridConfidence [0.31.0]', () => {
  // kicks every beat, 0.15 s (0.3 beat at 120 BPM) after the grid's lines
  const kicks = () => Array.from({ length: 38 }, (_, i) => ({ t: 0.15 + i * 0.5, dur: 0.1, intensity: 0.8, curve: [] }));

  it('get_song and get_analysis say how well the grid lines up with the kicks, and what would put it on them', async () => {
    E.A!.events.KICK = kicks();
    const s = (await call('get_song')).value;
    expect(s.gridConfidence).toMatchObject({ score: 0, kicks: 38, offsetBeats: 0.3, suggestedOffsetBeats: 0.3, resolution: 'frames' });
    expect(s.gridConfidence.consistency).toBeGreaterThan(0.99);
    expect(s.gridConfidence.offsetMs).toBeCloseTo(150, 0);
    expect(s.gridOffsetBeats).toBe(0);
    expect((await call('get_analysis', { from: 0, to: 2 })).value.gridConfidence.score).toBe(0);
  });

  it('set_grid_offset moves the grid onto them — one undo step, a LOG line, WAVEFORM in view — and refuses what it cannot do', async () => {
    E.A!.events.KICK = kicks();
    usePrefs.setState({ mcpFollow: true });
    const r = await call('set_grid_offset', { offsetBeats: 0.3 });
    expect(r.isError, String(r.value)).toBe(false);
    expect(r.value).toMatchObject({ offsetBeats: 0.3, createdGrid: true, gridOffsetBeats: 0.3 });
    expect(r.value.gridConfidence.score).toBe(1);
    expect(E.A!.beats.some((b) => Math.abs(b - 4.15) < 1e-9)).toBe(true);
    expect(logEntries().some((e) => e.src === 'tempo' && /grid moved \+0\.300 beat \(\+150\.0 ms\) · STRATA_TC_01150000 — .* \(mcp\)/.test(e.msg))).toBe(true);
    await vi.waitFor(() => expect(isOpen('waveform')).toBe(true));
    expect((await call('get_song')).value.gridOffsetBeats).toBeCloseTo(0.3, 9);
    expect((await call('set_grid_offset', { offsetBeats: 0 })).value).toMatch(/stays where it is/);
    expect((await call('set_grid_offset', { offsetBeats: '0.3' })).isError).toBe(true);
    expect((await call('set_grid_offset', { offsetBeats: 1, beats: 2 })).value).toMatch(/unknown argument: beats/);
  });

  it('align_grid puts the line on the kick near t (bar: as beat 1) and refuses a time with no kick', async () => {
    E.A!.events.KICK = kicks();
    const r = await call('align_grid', { t: 6.1 });
    expect(r.isError, String(r.value)).toBe(false);
    expect(r.value).toMatchObject({ kickSec: 6.15, fromAudio: false, bar: false, changed: true, offsetBeats: expect.closeTo(0.3, 9) });
    const b = await call('align_grid', { t: 7.15, bar: true });
    expect(b.value).toMatchObject({ bar: true, changed: true });
    expect(routeVal('phase:bar', 7.15, frameIndex(7.15))).toBeLessThan(1e-6);                          // that kick is beat 1 now
    E.A!.events.KICK = [];
    expect((await call('align_grid', { t: 3 })).value).toMatch(/no kick within half a beat/);
    expect((await call('align_grid', { t: 3, bar: 'yes' })).isError).toBe(true);
  });
});
