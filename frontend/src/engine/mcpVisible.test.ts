import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleMcpRequest, resetFollowReads, STANDBY_REFUSAL } from './mcp';
import { resetBackupGateForTest, setPageHolds } from './backupGate';
import { applyBackupStatus, resetBackupStoreForTest } from './backupStore';
import { fakeStatus, installBackupHost, uninstallBackupHost } from '@/test/backupTestKit';
import { E, setActiveSong, songDataFor } from './state';
import { mappings, routeSources, routeVal, setMappings, sourceSlug } from './routing';
import { clearHistory, undo } from './notes';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { useSettings } from '@/settings/settings';
import { clearLog, logEntries } from '@/log/log';
import { hasPanel } from '@/dock/tree';
import { useViewFocus } from './viewFocus';
import type { Analysis } from './analysis';

/**
 * 0.29.0: everything the MCP server does is visible in the app — a LOG line for every call, FOLLOW THE MODEL, `show` —
 * and the tools the TouchDesigner workflow findings asked for.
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
const mcpLines = () => logEntries().filter((e) => e.src === 'mcp');
const isOpen = (key: Parameters<typeof hasPanel>[1]) => { const d = useApp.getState().dock; return !!d.floats[key] || hasPanel(d.layout, key); };

const settings0 = useSettings.getState().set;
beforeEach(() => {
  clearHistory();
  useApp.setState({ songs: [], activeSong: 0 });
  useApp.getState().choosePreset('STUDIO');
  usePrefs.setState({ mcpDev: false, mcpFollow: false });
  useSettings.setState({ set: { ...settings0, dests: [{ on: true, name: 'TouchDesigner', host: '127.0.0.1', port: '9000' }] } });
  const i = useApp.getState().addSong({ name: 'Paper Moons', dur: 20, bpm: 120, nEv: 0, source: '' });
  const song = useApp.getState().songs[i];
  const d = songDataFor(song.id);
  d.analysis = fakeAnalysis();
  d.kfTracks = [{ id: 'kt1', name: 'Beam', addr: '', color: '#fff', smooth: true, keys: [[0, 0], [10, 1]] }, { id: 'kt2', name: 'Strobe', addr: '', color: '#0ff', smooth: true, keys: [[0, 1]] }];
  setActiveSong(song.id);
  useApp.setState({ kfSel: 'kt1' });
  E.cues.length = 0; E.notes.length = 0;
  setMappings([]);
});

describe('every MCP call is in the LOG', () => {
  it('a write, with every argument in the line\'s detail', async () => {
    const before = mcpLines().length;
    await call('add_cue', { t: 4, name: 'Hit' });
    const line = mcpLines().at(-1)!;
    expect(mcpLines()).toHaveLength(before + 1);
    expect(line).toMatchObject({ level: 'info', src: 'mcp' });
    expect(line.msg).toMatch(/^add_cue \{"t":4,"name":"Hit"\} · \d+ ms$/);
    expect(line.detail).toBe('{"t":4,"name":"Hit"}');
  });
  it('a refusal as a warning saying why, an unknown tool too', async () => {
    await call('add_route', { source: 'kf:nope' });
    expect(mcpLines().at(-1)).toMatchObject({ level: 'warn' });
    expect(mcpLines().at(-1)!.msg).toMatch(/^add_route .* · refused: no keyframe lane "nope"/);
    await call('teleport');
    expect(mcpLines().at(-1)!.msg).toBe('teleport · refused: unknown tool teleport');
  });
  it('a read polled again and again is one line counting the calls; the tool list too', async () => {
    const before = mcpLines().length;
    for (let k = 0; k < 3; k++) await call('get_transport');
    expect(mcpLines()).toHaveLength(before + 1);
    expect(mcpLines().at(-1)!.msg).toMatch(/^get_transport · \d+ ms ×3$/);
    await call('get_cues');
    expect(mcpLines()).toHaveLength(before + 2);
    await handleMcpRequest('tools/list', undefined);
    expect(mcpLines().at(-1)!.msg).toMatch(/^a model read the tool list \(\d+ tools\)$/);
  });
  it('a read stepping its arguments (a span paged, a frame after the last) is one line with the newest arguments; a refusal repeated too', async () => {
    const before = mcpLines().length;
    for (const from of [0, 2, 4]) await call('get_analysis', { curves: ['energy'], from, to: from + 2 });
    expect(mcpLines()).toHaveLength(before + 1);
    expect(mcpLines().at(-1)!.msg).toMatch(/^get_analysis \{"curves":\["energy"\],"from":4,"to":6\} · \d+ ms ×3$/);
    for (let k = 0; k < 3; k++) await call('get_song', { song: 'nope' });
    expect(mcpLines()).toHaveLength(before + 2);
    expect(mcpLines().at(-1)).toMatchObject({ level: 'warn' });
    expect(mcpLines().at(-1)!.msg).toMatch(/refused: no song matches "nope" ×3$/);
  });
  it('two reads polled in turn by one caller are two lines; two callers polling one read are a line each, named [0.41.0]', async () => {
    clearLog();
    const link = { id: '3', name: 'StruKture Link (Unreal)' }, td = { id: '5', name: 'TouchDesigner' };
    const as = (caller: typeof link, name: string) => handleMcpRequest('tools/call', { name, arguments: {} }, caller);
    for (let k = 0; k < 3; k++) { await as(link, 'get_transport'); await as(link, 'get_keyframes'); }
    expect(mcpLines().map((e) => e.msg.replace(/ · \d+ ms/, ''))).toEqual(['get_transport — StruKture Link (Unreal) ×3', 'get_keyframes — StruKture Link (Unreal) ×3']);
    clearLog();
    for (let k = 0; k < 2; k++) { await as(link, 'get_transport'); await as(td, 'get_transport'); }
    expect(mcpLines().map((e) => e.msg.replace(/ · \d+ ms/, ''))).toEqual(['get_transport — StruKture Link (Unreal) ×2', 'get_transport — TouchDesigner ×2']);
  });
  it('the log tool\'s own line is its record', async () => {
    const before = logEntries().length;
    await call('log', { message: 'day 3: building the lane' });
    expect(logEntries()).toHaveLength(before + 1);
    expect(logEntries().at(-1)).toMatchObject({ src: 'mcp', msg: 'day 3: building the lane' });
  });
});

describe('FOLLOW THE MODEL', () => {
  it('on: a cue a model adds is selected in CUE SHEET, opened for it; a lane it writes is selected in KEYFRAMES', async () => {
    usePrefs.setState({ mcpFollow: true });
    expect(isOpen('cuesheet')).toBe(false);
    const c = (await call('add_cue', { t: 4, name: 'Hit' })).value;
    await vi.waitFor(() => expect(isOpen('cuesheet')).toBe(true));
    expect(E.cueSel).toBe(c.id);
    await call('set_keyframes', { track: 'Strobe', keys: [[2, 0.5]] });
    await vi.waitFor(() => expect(useApp.getState().kfSel).toBe('kt2'));
    expect(isOpen('keyframes')).toBe(true);
  });
  it('keeps a maximised panel maximised: the panel it opens floats over it', async () => {
    usePrefs.setState({ mcpFollow: true });
    useApp.setState((s) => ({ dock: { ...s.dock, maxPanel: 'timeline' } }));
    await call('add_route');
    await vi.waitFor(() => expect(isOpen('routing')).toBe(true));
    expect(useApp.getState().dock.maxPanel).toBe('timeline');
    expect(useApp.getState().dock.floats.routing).toBeTruthy();
  });
  it('off: the work lands and the view stays as it is', async () => {
    await call('add_cue', { t: 4, name: 'Hit' });
    await new Promise((r) => setTimeout(r, 20));
    expect(isOpen('cuesheet')).toBe(false);
    expect(E.cueSel).toBeNull();
  });
  it('on: a read never opens a closed LOG, refused or not; a write does [0.41.0]', async () => {
    usePrefs.setState({ mcpFollow: true });
    for (const [name, args] of [['get_transport', {}], ['get_cues', {}], ['get_song', { song: 'nope' }], ['get_routes', {}]] as const) await call(name, args);
    await new Promise((r) => setTimeout(r, 20));
    expect(isOpen('log')).toBe(false);
    await call('add_cue', { t: 4, name: 'Hit' });
    await vi.waitFor(() => expect(isOpen('log')).toBe(true));
  });
  it('on: a read with quiet: true changes no view, not even a first read\'s panel; without it the first read opens its panel [0.41.0]', async () => {
    resetFollowReads();
    usePrefs.setState({ mcpFollow: true });
    const dock = JSON.stringify(useApp.getState().dock);
    for (let k = 0; k < 3; k++) await call('get_timecode_health', { quiet: true });
    await new Promise((r) => setTimeout(r, 20));
    expect(JSON.stringify(useApp.getState().dock)).toBe(dock);
    expect(mcpLines().at(-1)!.msg).toMatch(/^get_timecode_health · \d+ ms ×3$/);       // quiet is the client's flag: not in the line
    await call('get_timecode_health');
    await vi.waitFor(() => expect(isOpen('timecode')).toBe(true));
    expect(isOpen('log')).toBe(false);
  });
});

describe('BACKUP over MCP [0.43.0]', () => {
  afterEach(() => { resetBackupGateForTest(); resetBackupStoreForTest(); uninstallBackupHost(); useApp.getState().openSettings(false); });

  it('FOLLOW: a model\'s first read of get_backup_status opens Settings › BACKUP — once a session, never over Settings already on it', async () => {
    installBackupHost({ role: 'standby', designation: 'BACKUP' });
    applyBackupStatus(fakeStatus({ role: 'standby', designation: 'BACKUP' }));
    resetFollowReads();
    usePrefs.setState({ mcpFollow: true });
    await call('get_backup_status');
    await vi.waitFor(() => expect(useApp.getState()).toMatchObject({ settingsOpen: true, stTab: 'backup' }));
    expect(isOpen('log')).toBe(false);                                    // a read never opens the LOG
    useApp.getState().openSettings(false);
    await call('get_backup_status');
    await new Promise((r) => setTimeout(r, 20));
    expect(useApp.getState().settingsOpen).toBe(false);                   // polled again: nothing moves
    // a new session with Settings open on another tab: the first read turns it to BACKUP
    resetFollowReads();
    useApp.getState().setSettingsTab('look');
    useApp.getState().openSettings(true);
    await call('get_backup_status');
    await vi.waitFor(() => expect(useApp.getState()).toMatchObject({ settingsOpen: true, stTab: 'backup' }));
  });

  it('a write refused on a STANDBY is a warning line saying why, and opens the LOG with FOLLOW', async () => {
    installBackupHost({ role: 'standby', designation: 'BACKUP' });
    setPageHolds({}, 'standby', 3);
    usePrefs.setState({ mcpFollow: true });
    const r = await call('add_cue', { t: 4, name: 'Hit' });
    expect(r).toEqual({ isError: true, value: STANDBY_REFUSAL });
    expect(E.cues).toHaveLength(0);
    expect(mcpLines().at(-1)).toMatchObject({ level: 'warn', msg: `add_cue {"t":4,"name":"Hit"} · refused: ${STANDBY_REFUSAL}` });
    await vi.waitFor(() => expect(isOpen('log')).toBe(true));
  });
});

describe('LIVE OVERRIDE over MCP [0.42.0]', () => {
  it('set_route_override is one LOG line, a refusal a warning; FOLLOW flashes the row it overrode or released', async () => {
    const r = (await call('add_route')).value;
    const before = mcpLines().length;
    await call('set_route_override', { id: r.id, value: 0.5 });
    expect(mcpLines()).toHaveLength(before + 1);
    expect(mcpLines().at(-1)).toMatchObject({ level: 'info' });
    expect(mcpLines().at(-1)!.msg).toMatch(new RegExp(`^set_route_override \\{"id":"${r.id}","value":0.5\\} · \\d+ ms$`));
    await call('set_route_override', { id: r.id, value: 2 });
    expect(mcpLines()).toHaveLength(before + 2);
    expect(mcpLines().at(-1)).toMatchObject({ level: 'warn' });
    expect(mcpLines().at(-1)!.msg).toMatch(/ · refused: an OVERRIDE is a number from 0 to 1$/);
    usePrefs.setState({ mcpFollow: true });
    useViewFocus.setState({ route: null });
    await call('set_route_override', { id: r.id, value: null });
    await vi.waitFor(() => expect(useViewFocus.getState().route?.id).toBe(r.id));
    expect(isOpen('routing')).toBe(true);
  });
});

describe('show', () => {
  it('opens a panel by key or by its name, selects a lane, frames a span', async () => {
    const r = (await call('show', { panel: 'ROUTING' })).value;
    expect(r.opened).toEqual(['routing']);
    expect(isOpen('routing')).toBe(true);
    const lane = (await call('show', { lane: 'Strobe', fromBeat: 8, toBeat: 16 })).value;
    expect(lane).toMatchObject({ lane: 'kt2', framed: { fromBeat: 8, toBeat: 16, panel: 'keyframes' } });
    expect(useApp.getState().kfSel).toBe('kt2');
  });
  it('a span in seconds, a cue, the LOG filtered, a Settings tab', async () => {
    const c = (await call('add_cue', { t: 6, name: 'Drop hit' })).value;
    expect((await call('show', { cue: 'drop hit' })).value.cue).toBe(c.id);
    expect(E.cueSel).toBe(c.id);
    expect((await call('get_transport')).value.positionSec).toBe(0);     // selected, not sought: a seek reaches the transport apps
    expect((await call('show', { fromSec: 2, toSec: 4 })).value.framed).toMatchObject({ fromBeat: 4, toBeat: 8 });
    await call('show', { logFilter: 'mcp' });
    expect(useApp.getState().logQ).toBe('mcp');
    expect(isOpen('log')).toBe(true);
    await call('show', { settings: 'transport' });
    expect(useApp.getState()).toMatchObject({ settingsOpen: true, stTab: 'transport' });
    useApp.getState().openSettings(false);
  });
  it('refuses what it cannot show', async () => {
    expect((await call('show', {})).isError).toBe(true);
    expect((await call('show', { panel: 'nowhere' })).isError).toBe(true);
    expect((await call('show', { lane: 'nope' })).isError).toBe(true);
    expect((await call('show', { fromBeat: 4 })).isError).toBe(true);
    expect((await call('show', { fromBeat: 4, toBeat: 8, fromSec: 1 })).isError).toBe(true);
  });
});

describe('KEYFRAMES lanes: rename and delete', () => {
  it('rename_keyframe_track is one undo step and a LOG line; routes reading the lane are counted', async () => {
    await call('add_route', { source: 'kf:kt1' });
    const r = (await call('rename_keyframe_track', { track: 'Beam', name: 'd01_td_beam', address: '/td/beam' })).value;
    expect(r).toMatchObject({ id: 'kt1', name: 'd01_td_beam', address: '/td/beam', routes: 1 });
    expect(r.note).toMatch(/still say "Beam"/);
    expect(E.kfTracks[0]).toMatchObject({ name: 'd01_td_beam', addr: '/td/beam' });
    expect(logEntries().filter((e) => e.src === 'keyframes').at(-1)!.msg).toBe('lane renamed · Beam → d01_td_beam · address /td/beam (mcp)');
    expect(undo()).toBe(true);
    expect(E.kfTracks[0]).toMatchObject({ name: 'Beam', addr: '' });
    expect((await call('rename_keyframe_track', { track: 'Beam', name: 'Beam' })).value.unchanged).toBe(true);
    expect((await call('rename_keyframe_track', { track: 'nope', name: 'x' })).isError).toBe(true);
    expect((await call('rename_keyframe_track', { track: 'Beam', name: 'x', address: 'td' })).isError).toBe(true);
  });
  it('delete_keyframe_track deletes as the lane menu does — undo brings it back — and counts the routes left without a source', async () => {
    await call('add_route', { source: 'kf:kt2' });
    const r = (await call('delete_keyframe_track', { track: 'kt2' })).value;
    expect(r).toEqual({ deleted: { id: 'kt2', name: 'Strobe', keys: 1 }, routesMissing: 1 });
    expect(E.kfTracks.map((t) => t.id)).toEqual(['kt1']);
    expect(useApp.getState().kfSel).toBe('kt1');                         // the user's selection was another lane: kept
    expect((await call('get_routes')).value[0].sourceMissing).toBe(true);
    expect(undo()).toBe(true);
    expect(E.kfTracks.map((t) => t.id)).toEqual(['kt1', 'kt2']);
    expect((await call('delete_keyframe_track', {})).isError).toBe(true);
  });
});

describe('get_analysis', () => {
  it('reads the curves at full resolution, or a lower rate keeping each window\'s peak, with the grid inside the span', async () => {
    const all = (await call('get_analysis', { curves: ['energy'] })).value;
    expect(all).toMatchObject({ fps: 30, from: 0, to: 20, values: 600 });
    expect(all.curves.energy).toHaveLength(600);
    expect(all.curves.energy[599]).toBe(1);
    const part = (await call('get_analysis', { curves: ['energy', 'flux'], from: 2, to: 4, fps: 10 })).value;
    expect(part).toMatchObject({ fps: 10, from: 2, to: 4, values: 20 });
    expect(part.curves.energy[0]).toBe(Math.round((62 / 599) * 1000) / 1000);   // frames 60, 61, 62: the peak
    expect(part.beats).toEqual([2, 2.5, 3, 3.5]);
    expect(part.downbeats).toEqual([2]);
    expect(part.sections.map((s: { name: string }) => s.name)).toEqual(['Intro']);
    expect((await call('get_analysis')).value.values).toBe(600);
  });
  it('a long song read whole comes at the highest rate one call carries; asked for more, it refuses', async () => {
    songDataFor(E.songId!).analysis = fakeAnalysis(900);
    setActiveSong(null); setActiveSong(useApp.getState().songs[0].id);
    const whole = (await call('get_analysis')).value;
    expect(whole.fps).toBeLessThan(30);
    expect(whole.values * 8).toBeLessThanOrEqual(20000);
    expect(whole.curves.energy).toHaveLength(whole.values);
    const over = await call('get_analysis', { curves: ['energy'], fps: 30 });
    expect(over.isError).toBe(true);
    expect(over.value).toMatch(/27000 values × 1 curves = 27000, over 20000/);
  });
  it('span edges: 2.1 s ends on frame 63, a reversed span and unknown curves are refused', async () => {
    expect((await call('get_analysis', { curves: ['energy'], from: 2, to: 2.1 })).value.values).toBe(3);
    expect((await call('get_analysis', { from: 4, to: 2 })).isError).toBe(true);
    expect((await call('get_analysis', { curves: ['nope'] })).isError).toBe(true);
    expect((await call('get_analysis', { fps: 60 })).isError).toBe(true);
  });
});

describe('beat and bar phase as route sources', () => {
  it('ramps 0–1 over each beat and each 4-beat bar on the song grid, and add_route names them', async () => {
    expect(routeSources().filter((s) => s.v.startsWith('phase:')).map((s) => s.name)).toEqual(['PHASE·BEAT', 'PHASE·BAR']);
    expect(routeVal('phase:beat', 0.25, 0)).toBeCloseTo(0.5);
    expect(routeVal('phase:beat', 0.5, 0)).toBeCloseTo(0);
    expect(routeVal('phase:bar', 1, 0)).toBeCloseTo(0.5);
    expect(routeVal('phase:bar', 1.75, 0)).toBeCloseTo(0.875);
    expect(sourceSlug('phase:bar', 'PHASE·BAR')).toBe('phase_bar');
    const r = (await call('add_route', { source: 'PHASE·BAR', scope: 'all' })).value;
    expect(r).toMatchObject({ sourceKey: 'phase:bar', addr: '/strukture/TD/phase_bar' });
    expect(mappings()).toHaveLength(1);
  });
});

describe('Settings over MCP', () => {
  it('get_settings reads OSC & NETWORK and TRANSPORT', async () => {
    const s = (await call('get_settings')).value;
    expect(s.osc.destinations).toEqual([{ index: 0, name: 'TouchDesigner', on: true, host: '127.0.0.1', port: 9000, hostProblem: null, allLevel: '', rateHz: 0, effectiveRateHz: 15.2, timestamp: false }]);
    expect(s.osc).toMatchObject({ sendIntervalMs: 66, publishRealtimeLanes: false });
    expect(s.transport.apps.find((a: { id: string }) => a.id === 'tapp_td')).toMatchObject({ name: 'TouchDesigner', on: false, streamPosition: false });
  });
  it('set_setting changes one value as its row does, logged; refuses what the row would not take', async () => {
    expect((await call('set_setting', { key: 'sendIntervalMs', value: 33 })).value).toEqual({ key: 'sendIntervalMs', value: 33, previous: 66 });
    expect(useSettings.getState().set.oscMs).toBe(33);
    expect(logEntries().filter((e) => e.src === 'settings').at(-1)!.msg).toBe('Send interval → 33 ms (mcp)');
    await call('set_setting', { key: 'publishRealtimeLanes', value: true });
    expect(useSettings.getState().set.natOsc).toBe(true);
    expect((await call('set_setting', { key: 'sendIntervalMs', value: 5 })).isError).toBe(true);
    expect((await call('set_setting', { key: 'mirrorHost', value: '10.0.1' })).isError).toBe(true);
    expect((await call('set_setting', { key: 'oscMs', value: 33 })).isError).toBe(true);
  });
  it('Art-Net DMX OUT: get_settings reads universes / host / port, set_setting changes them as the rows do', async () => {
    expect((await call('get_settings')).value.artnet).toEqual({ universes: 1, portAddresses: ['U1 = 0:0:0'], host: '255.255.255.255', port: 6454, hostProblem: null });
    expect((await call('set_setting', { key: 'artnetUniverses', value: 4 })).value).toEqual({ key: 'artnetUniverses', value: 4, previous: 1 });
    expect(useSettings.getState().set.dmxUniverses).toBe(4);
    expect(logEntries().filter((e) => e.src === 'settings').at(-1)!.msg).toBe('Art-Net universes → 4 (mcp)');
    expect((await call('get_settings')).value.artnet.portAddresses).toEqual(['U1 = 0:0:0', 'U2 = 0:0:1', 'U3 = 0:0:2', 'U4 = 0:0:3']);
    await call('set_setting', { key: 'artnetHost', value: '127.0.0.1' });
    await call('set_setting', { key: 'artnetPort', value: 6455 });
    expect(useSettings.getState().set).toMatchObject({ dmxHost: '127.0.0.1', dmxPort: '6455' });
    expect((await call('set_setting', { key: 'artnetUniverses', value: 65 })).isError).toBe(true);
    expect((await call('set_setting', { key: 'artnetUniverses', value: 0 })).isError).toBe(true);
    expect((await call('set_setting', { key: 'artnetHost', value: '10.0' })).isError).toBe(true);
  });
  it('set_destination adds, changes and removes a destination', async () => {
    const added = (await call('set_destination', { name: 'TD rig', host: '127.0.0.1', port: 7000 })).value;
    expect(added).toMatchObject({ added: true, destination: { index: 1, name: 'TD rig', on: true, port: 7000 } });
    expect((await call('set_destination', { destination: 'td rig', on: false })).value.destination.on).toBe(false);
    expect((await call('set_destination', { name: 'TD rig', host: '127.0.0.1', port: 7000 })).isError).toBe(true);   // the name is taken
    expect((await call('set_destination', { destination: 1, host: 'not a host!' })).isError).toBe(true);
    await call('add_route', { target: 'TD rig' });
    const gone = (await call('set_destination', { destination: 'TD rig', remove: true })).value;
    expect(gone.removed.name).toBe('TD rig');
    expect(gone.note).toMatch(/1 route aimed at "TD rig"/);
    expect(useSettings.getState().set.dests).toHaveLength(1);
  });
  it('set_transport_app switches the TouchDesigner app on with STREAM POSITION and typed addresses', async () => {
    const r = (await call('set_transport_app', { app: 'TouchDesigner', on: true, streamPosition: true, addresses: { time: '/td/time', bpm: '' } })).value;
    expect(r.app).toMatchObject({ id: 'tapp_td', on: true, streamPosition: true });
    expect(r.app.addresses).toMatchObject({ time: '/td/time', bpm: '' });
    const app = useSettings.getState().set.transportApps.find((a) => a.id === 'tapp_td')!;
    expect(app).toMatchObject({ on: true, streamTime: true });
    expect(logEntries().filter((e) => e.src === 'transport').at(-1)!.msg).toMatch(/^TouchDesigner · on · 127\.0\.0\.1:9000 · stream position on · addresses time \/td\/time, bpm \(not sent\) \(mcp\)$/);
    expect((await call('set_transport_app', { app: 'nope', on: true })).isError).toBe(true);
    expect((await call('set_transport_app', { app: 'TouchDesigner', addresses: { jump: '/x' } })).isError).toBe(true);
    // LightAct over its own API: only on this computer, only a LightAct app — and a refusal changes nothing
    const was = JSON.stringify(useSettings.getState().set.transportApps);
    expect((await call('set_transport_app', { app: 'LightAct', on: true, host: '10.0.0.5', sendOver: 'api' })).isError).toBe(true);
    expect((await call('set_transport_app', { app: 'LA two', create: true, sendOver: 'api' })).isError).toBe(true);
    expect(JSON.stringify(useSettings.getState().set.transportApps)).toBe(was);
    expect((await call('set_transport_app', { app: 'LightAct', sendOver: 'api' })).isError).toBe(true);
    expect((await call('set_transport_app', { app: 'TouchDesigner', sendOver: 'api' })).isError).toBe(true);
    expect((await call('set_transport_app', { app: 'LightAct', host: '127.0.0.1', sendOver: 'api' })).value.app).toMatchObject({ sendOver: 'api', host: '127.0.0.1' });
    // STRUKTURE SYNC LOCK: only with the API, and in the LOG
    expect((await call('set_transport_app', { app: 'LightAct', syncLock: true })).value.app).toMatchObject({ syncLock: true });
    expect(logEntries().some((e) => /STRUKTURE SYNC LOCK on/.test(e.msg))).toBe(true);
    expect((await call('set_transport_app', { app: 'LightAct', syncLock: false })).value.app).toMatchObject({ syncLock: false });
    expect((await call('set_transport_app', { app: 'LightAct', sendOver: 'osc' })).value.app).toMatchObject({ sendOver: 'osc' });
    expect((await call('set_transport_app', { app: 'LightAct', syncLock: true })).isError).toBe(true);
    expect((await call('set_transport_app', { app: 'LightAct', sendOver: 'api', syncLock: true })).value.app).toMatchObject({ sendOver: 'api', syncLock: true });
    expect((await call('set_transport_app', { app: 'LightAct', sendOver: 'osc' })).value.app).toMatchObject({ sendOver: 'osc', syncLock: false });
    const made = (await call('set_transport_app', { app: 'TD rig', create: true, host: '127.0.0.1', port: 7001 })).value;
    expect(made).toMatchObject({ added: true, app: { name: 'TD rig', port: 7001, on: false } });
    expect((await call('set_transport_app', { app: 'TD rig', remove: true })).value.removed.name).toBe('TD rig');
    const apps = useSettings.getState().set.transportApps.length;
    expect((await call('set_transport_app', { app: 'x'.repeat(200), create: true })).isError).toBe(true);
    expect(useSettings.getState().set.transportApps).toHaveLength(apps);   // a refused name leaves no row behind
  });
});
