import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bootMcp, handleMcpRequest, mcpConfigSnippets, MCP_STATUS_MIN_MS, refreshMcpStatus, resetGatewayEventsForTest, scheduleMcpStatus, toolList, useMcp } from './mcp';
import { rate, seekTo, useTransport } from './clock';
import { E, setActiveSong, songDataFor } from './state';
import { addMapping, DEFAULT_MAPPINGS, mappings, setMappings, setRouteArgType, setRouteScope, updateMapping, type Mapping } from './routing';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { useSettings } from '@/settings/settings';
import { logEntries } from '@/log/log';
import type { Analysis } from './analysis';
import { applyTempoMap } from './tempoMap';
import { noteSongSwitch } from './transportReading';
import { undoDepth } from './notes';

function fakeAnalysis(): Analysis {
  const n = 600;
  const flat = new Float32Array(n).fill(0.5);
  const C = { full: flat, low: flat, bass: flat, mid: flat, high: flat, pitch: flat, energy: flat, brightness: flat, vocal: flat, density: flat };
  return { dur: 20, sr: 44100, C, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: new Float32Array(n), bpm: 120, beatDur: 0.5, beats: [0, 0.5], downbeats: [0], events: { KICK: [1], SNARE: [], HAT: [] }, allEvents: [], sections: [{ start: 0, end: 10, e: 0.5, name: 'Intro' }, { start: 10, end: 20, e: 0.8, name: 'Drop' }], bassNotes: [], totalBeats: 40 } as unknown as Analysis;
}

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await handleMcpRequest('tools/call', { name, arguments: args })) as { content: { text: string }[]; isError: boolean };
  return { ...r, value: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) };
};

beforeEach(() => {
  useApp.setState({ songs: [], activeSong: 0 });
  usePrefs.setState({ mcpDev: false });
  useMcp.setState({ recent: [], pythonPath: '', scriptPath: '' });
  const i = useApp.getState().addSong({ name: 'Paper Moons', dur: 20, bpm: 120, nEv: 0, source: '' });
  const song = useApp.getState().songs[i];
  const d = songDataFor(song.id);
  d.analysis = fakeAnalysis();
  d.kfTracks = [{ id: 'kt1', name: 'Beam', addr: '', color: '#fff', smooth: true, keys: [[0, 0], [10, 1]] }];
  setActiveSong(song.id);
  E.cues.length = 0; E.notes.length = 0;
});

describe('MCP tools', () => {
  it('edits tempo ranges and converts second-based note placement through the map', async () => {
    const ranges = [{ start: 0, bpm: 120 }, { start: 10, bpm: 60 }];
    expect((await call('set_tempo_map', { ranges })).value.tempoMap).toEqual(ranges);
    expect((await call('get_song')).value.tempoMap).toEqual(ranges);
    expect((await call('add_note', { lane: 0, startSec: 15 })).value.startBeat).toBe(25);
    expect((await call('set_tempo_map', { ranges: [{ start: 0, bpm: -1 }] })).isError).toBe(true);
    expect(E.A!.tempoMap).toEqual(ranges);
    expect((await call('estimate_bpm_range', { start: 0, end: 1 })).value.bpm).toBeNull();
  });
  it('export_lyrics [0.47.0] says why it cannot write: arguments, no lyrics, the browser', async () => {
    expect((await call('export_lyrics', { song: 'Paper Moons', path: 'x' })).value).toMatch(/unknown argument: path/);
    expect((await call('export_lyrics', { files: 'frames' })).value).toMatch(/files must be both, words or lines/);
    expect((await call('export_lyrics')).value).toMatch(/"Paper Moons" has no lyrics yet — GET LYRICS/);
    songDataFor(useApp.getState().songs[0].id).lyrics = { v: 1, lang: 'en', engine: 'faster-whisper', model: 'base', createdAt: '', source: { stem: 'vocals', path: '', sha256: '' }, lines: [{ s: 1, e: 2, text: 'hi', words: [{ w: 'hi', s: 1, e: 2 }] }] };
    const r = await call('export_lyrics', { files: 'words' });
    expect(r.isError).toBe(true);
    expect(r.value).toMatch(/written by the desktop app/);
    expect(toolList().map((t) => t.name)).toContain('export_lyrics');
  });

  it('lists show tools, and developer tools only when the preference allows', async () => {
    const list = (await handleMcpRequest('tools/list', undefined)) as { tools: { name: string; inputSchema: unknown }[] };
    const names = list.tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['get_project', 'get_song', 'get_lyrics', 'add_cue', 'add_note', 'set_keyframes', 'transport', 'get_routes', 'add_route', 'remove_route', 'get_show_check',
      'get_decks', 'adopt_cues', 'get_reaper_file', 'import_reaper', 'export_reaper', 'get_timecode_health',
      'unreal_status', 'unreal_inspect', 'unreal_link_lanes', 'unreal_live', 'unreal_bake', 'unreal_open', 'set_mood', 'set_tempo', 'set_route_override',
      // BACKUP STRUKTURE [0.43.0]: the pair is read only
      'get_backup_status']));
    expect(names).not.toContain('dev_eval');
    usePrefs.setState({ mcpDev: true });
    expect(toolList().map((t) => t.name)).toContain('dev_eval');
    expect((await handleMcpRequest('ping', undefined)) as { ok: boolean }).toMatchObject({ ok: true });
  });

  it('get_routes reports the OSC type each route sends: "f" by default, "i" once INT is chosen, null for MIDI / DMX', async () => {
    setMappings(DEFAULT_MAPPINGS());
    let routes = (await call('get_routes')).value as { id: string; kind: string; argType: string | null }[];
    expect(routes.filter((r) => r.kind === 'OSC').every((r) => r.argType === 'f')).toBe(true);
    expect(routes.filter((r) => r.kind !== 'OSC').every((r) => r.argType === null)).toBe(true);
    const osc = routes.find((r) => r.kind === 'OSC')!;
    setRouteArgType(osc.id, 'i');
    routes = (await call('get_routes')).value;
    expect(routes.find((r) => r.id === osc.id)!.argType).toBe('i');
  });

  it('set_route re-points a route at another lane — keeping its address when asked — and get_routes says when a source is gone [0.19.1]', async () => {
    setMappings(DEFAULT_MAPPINGS());
    E.kfTracks.push({ id: 'kt9', name: 'cut_threshold', addr: '', color: '#0ff', smooth: true, keys: [[0, 1]] });
    const made = addMapping();
    updateMapping(made.id, { curve: 'kf:kt1', src: 'KEY·Beam' });
    type Row = { id: string; sourceKey: string; source: string; sourceMissing: boolean; addr: string; addrAuto: boolean; on: boolean; argType: string | null };
    const row = async () => ((await call('get_routes')).value as Row[]).find((r) => r.id === made.id)!;
    const before = await row();
    expect(before).toMatchObject({ sourceKey: 'kf:kt1', sourceMissing: false, addrAuto: true });
    expect(before.addr).toMatch(/key_beam$/);

    // the old lane goes: the route is reported missing
    E.kfTracks.splice(E.kfTracks.findIndex((t) => t.id === 'kt1'), 1);
    expect((await row()).sourceMissing).toBe(true);

    // by name, keeping the address the receiver listens on
    const kept = (await call('set_route', { id: made.id, source: 'KEY·cut_threshold', keepAddress: true })).value as Row;
    expect(kept).toMatchObject({ sourceKey: 'kf:kt9', source: 'KEY·cut_threshold', sourceMissing: false, addr: before.addr, addrAuto: false });

    // by key, the address following; on / argType in the same call
    await call('set_route', { id: made.id, addr: '/x' });
    const flipped = (await call('set_route', { id: made.id, source: 'rt:energy', on: false, argType: 'i' })).value as Row;
    expect(flipped).toMatchObject({ sourceKey: 'rt:energy', addr: '/x', on: false, argType: 'i' });

    expect((await call('set_route', { id: 'nope', on: true })).isError).toBe(true);
    expect((await call('set_route', { id: made.id, source: 'kf:gone' })).isError).toBe(true);
    expect((await row()).sourceKey).toBe('rt:energy');
  });

  describe('add_route / remove_route [0.29.0]', () => {
    const dests = useSettings.getState().set.dests;
    beforeEach(() => {
      setMappings([]);
      useSettings.setState((s) => ({ set: { ...s.set, dests: [{ on: true, name: 'TouchDesigner', host: '127.0.0.1', port: '9000' }, { on: true, name: 'Notch', host: '127.0.0.1', port: '9001' }] } }));
      return () => useSettings.setState((s) => ({ set: { ...s.set, dests } }));
    });
    // the show's own line (routing); every call also writes an `mcp` line of its own [0.29.0]
    const lastLog = () => logEntries().filter((e) => e.src !== 'mcp').at(-1)!;
    const stored = (id: string) => mappings().find((m) => m.id === id)!;
    const withoutId = ({ id: _id, ...rest }: Mapping) => rest;

    it('makes the row + ROUTE makes — SONG on the active song, automatic address, on, FLOAT — and get_routes reports it the same', async () => {
      const songId = useApp.getState().songs[0].id;
      const r = await call('add_route');
      expect(r.isError).toBe(false);
      expect(r.value).toMatchObject({ source: 'AN·ENERGY', sourceKey: 'energy', kind: 'OSC', target: 'TouchDesigner', addr: '/strukture/TD/papermoons/an_energy', addrAuto: true, argType: 'f', on: true, song: songId, scope: 'song', active: true, response: null, sourceMissing: false });
      expect(r.value.note).toBeUndefined();
      expect(lastLog()).toMatchObject({ src: 'routing', msg: 'route added · AN·ENERGY → /strukture/TD/papermoons/an_energy · this song only (mcp)' });
      expect((await call('get_routes')).value).toEqual([r.value]);
      // the very route + ROUTE makes, but for its id — and the LOG tells the two apart
      const ui = addMapping();
      expect(withoutId(stored(r.value.id))).toEqual(withoutId(ui));
      expect(lastLog().msg).toBe('route added · AN·ENERGY → /strukture/TD/papermoons/an_energy · this song only');
    });

    it('scope "all" is what the ALL chip makes of a route; a typed address stays as typed', async () => {
      const song = (await call('add_route', { source: 'AN·BASS' })).value;
      setRouteScope(song.id, null);                                        // the chip
      const all = (await call('add_route', { source: 'AN·BASS', scope: 'all' })).value;
      expect(all).toMatchObject({ song: null, scope: 'all', addr: '/strukture/TD/an_bass', addrAuto: true });
      expect(withoutId(stored(all.id))).toEqual(withoutId(stored(song.id)));
      expect(lastLog().msg).toBe('route added · AN·BASS → /strukture/TD/an_bass · every song (mcp)');

      const typed = (await call('add_route', { addr: '/td/energy', argType: 'i', on: false })).value;
      expect(typed).toMatchObject({ addr: '/td/energy', addrAuto: false, argType: 'i', on: false, scope: 'song' });
      expect((await call('add_route', { addr: 'td/energy' })).isError).toBe(true);
    });

    it('takes a keyframe lane of the active song by key or name, and refuses an unknown source, argument or kind', async () => {
      const kf = (await call('add_route', { source: 'kf:kt1', target: 'Notch' })).value;
      expect(kf).toMatchObject({ sourceKey: 'kf:kt1', source: 'KEY·Beam', target: 'Notch', addr: '/strukture/notch/papermoons/key_beam' });
      expect((await call('add_route', { source: 'key·beam' })).value.sourceKey).toBe('kf:kt1');
      const before = mappings().length;
      const gone = await call('add_route', { source: 'kf:nope' });
      expect(gone.isError).toBe(true);
      expect(gone.value).toMatch(/get_keyframes/);
      expect((await call('add_route', { source: 'AN·NOTHING' })).isError).toBe(true);
      expect((await call('add_route', { bogus: 1 })).value).toBe('unknown route argument: bogus');
      expect((await call('add_route', { kind: 'MIDI' })).value).toMatch(/^add_route makes OSC and MIDI NOTE routes \(asked for "MIDI"\)/);   // [0.42.0]
      expect((await call('add_route', { scope: 'set' })).isError).toBe(true);
      expect(mappings().length).toBe(before);                              // nothing half-made
    });

    it('validates response as set_route does', async () => {
      const response = { version: 1, enabled: true, shape: { kind: 'ease', mode: 'smooth' }, min: 0.1, max: 0.9, invert: false, deadband: 0.2 };
      const r = (await call('add_route', { response })).value;
      expect(r.response).toMatchObject({ enabled: true, min: 0.1, max: 0.9, deadband: 0.2 });
      expect((await call('set_route', { id: r.id, response })).value.response).toEqual(r.response);
      const bad = { ...response, min: 0.9, max: 0.1 };
      const refused = await call('add_route', { response: bad });
      expect(refused.isError).toBe(true);
      expect(refused.value).toBe((await call('set_route', { id: r.id, response: bad })).value);
      expect(mappings().length).toBe(1);
    });

    it('says when the target has no enabled destination of its name, and needs a song for a SONG route', async () => {
      const r = (await call('add_route', { target: 'Unreal Engine' })).value;
      expect(r.target).toBe('Unreal Engine');
      expect(r.note).toMatch(/first enabled one, "TouchDesigner"/);
      expect(r.note).toMatch(/"Notch"/);
      setActiveSong(null);
      expect((await call('add_route')).value).toMatch(/activate_song/);
      expect((await call('add_route', { scope: 'all' })).value).toMatchObject({ scope: 'all', song: null });
    });

    it('remove_route removes a route as ✕ does and the LOG keeps what it was', async () => {
      const r = (await call('add_route', { source: 'kf:kt1' })).value;
      const removed = await call('remove_route', { id: r.id });
      expect(removed.value).toEqual({ removed: r });
      expect(mappings().some((m) => m.id === r.id)).toBe(false);
      expect(lastLog()).toMatchObject({ src: 'routing', msg: `route removed · KEY·Beam → ${r.addr} (TouchDesigner) (mcp)` });
      const unknown = await call('remove_route', { id: r.id });
      expect(unknown.isError).toBe(true);
      expect(unknown.value).toMatch(/get_routes/);
      expect((await call('remove_route', { id: 'x', also: 1 })).isError).toBe(true);
    });

    it('duplicate_route copies a route as ⧉ does — a DMX route to more fixtures by a channel step, logged', async () => {
      const r = (await call('add_route', { source: 'kf:kt1' })).value;
      const osc = (await call('duplicate_route', { id: r.id, copies: 2 })).value;
      expect(osc.copies.map((c: { addr: string }) => c.addr)).toEqual([r.addr, r.addr]);   // OSC copies keep the address
      expect(osc.copies.every((c: { source: string; target: string }) => c.source === 'KEY·Beam' && c.target === 'TouchDesigner')).toBe(true);
      const ids = mappings().map((m) => m.id);
      expect(ids.slice(ids.indexOf(r.id), ids.indexOf(r.id) + 3)).toEqual([r.id, ...osc.copies.map((c: { id: string }) => c.id)]);   // right after the original
      setMappings(mappings().map((m) => (m.id === r.id ? { ...m, kind: 'DMX', addr: 'Art-Net U1 · Ch 1', addrAuto: false } : m)));
      const dmx = (await call('duplicate_route', { id: r.id, copies: 3, step: 4 })).value;
      expect(dmx.copies.map((c: { addr: string }) => c.addr)).toEqual(['Art-Net U1 · Ch 5', 'Art-Net U1 · Ch 9', 'Art-Net U1 · Ch 13']);
      expect(dmx).toMatchObject({ clashes: 0, beyond: 0 });
      expect(lastLog()).toMatchObject({ src: 'routing', msg: 'route duplicated · KEY·Beam ×3 → Art-Net U1 · Ch 5 … Art-Net U1 · Ch 13 (mcp)' });
      expect((await call('duplicate_route', { id: r.id, copies: 0 })).isError).toBe(true);
      expect((await call('duplicate_route', { id: osc.copies[0].id, step: 4 })).isError).toBe(true);   // step is DMX only
      expect((await call('duplicate_route', { id: 'nope' })).value).toMatch(/get_routes/);
    });
  });

  it('reads the project and the song analysis', async () => {
    const p = await call('get_project');
    expect(p.isError).toBe(false);
    expect(p.value.songs.length).toBe(1);
    expect(p.value.activeSong).toBe(useApp.getState().songs[0].id);
    const s = await call('get_song', { song: 'paper' });
    expect(s.value.bpm).toBe(120);
    expect(s.value.sections.map((x: { name: string }) => x.name)).toEqual(['Intro', 'Drop']);
    expect(s.value.energyCurve.length).toBe(64);
    expect((await call('get_song', { song: 'nope' })).isError).toBe(true);
    expect((await call('get_song', { song: 'paper', bpm: 1 })).isError).toBe(true);                 // unknown argument
  });

  it('get_song gives the beat length and BPM exactly, and the audio file it was imported from [0.31.0]', async () => {
    const id = useApp.getState().songs[0].id;
    const A = songDataFor(id).analysis!;
    const was = A.beatDur;
    A.beatDur = 60 / 144;                                                                            // Yosemite: 0.41666…, which r3 made 0.417
    try {
      const s = (await call('get_song')).value;
      expect(s.beatDur).toBe(60 / 144);
      expect(s.bpmExact).toBe(144);
      expect(s.audioPath).toBe(useApp.getState().songs[0].source || null);
      // seconds → lane beats with the rounded length drifted 0.17 beat by beat 211; the exact one does not
      expect(Math.abs((211 * (60 / 144)) / s.beatDur - 211)).toBeLessThan(1e-9);
    } finally { A.beatDur = was; }
  });

  it('on a song with a BPM / BEAT GRID, get_song gives the grid\'s beat length - what the lanes run at - not the detected one [0.31.0]', async () => {
    const id = useApp.getState().songs[0].id;
    const A = songDataFor(id).analysis!;
    const was = { beatDur: A.beatDur, tempoMap: A.tempoMap };
    A.beatDur = 60 / 143.9;                                                                         // detected
    A.tempoMap = [{ start: 0, bpm: 144 }];                                                           // the grid the lanes run on
    try {
      const s = (await call('get_song')).value;
      expect(s.beatDur).toBe(60 / 144);
      expect(s.bpmExact).toBe(144);
      expect(s.detectedBeatDur).toBe(60 / 143.9);
    } finally { A.beatDur = was.beatDur; A.tempoMap = was.tempoMap; }
  });

  it('get_song reports a song that is not active on its saved BPM / BEAT GRID, not the raw analysis, and leaves the song alone [0.24.2]', async () => {
    // (the saved grid is put on a song's analysis only when the song is activated: FATHOM, saved at 180 BPM with Beat 1 at
    // 2.133 s over a 120 BPM analysis, read tempoMap null, currentBpm 120 and the raw beat count until it was opened)
    const map = [{ start: 0, bpm: 180, anchor: 2.1333333333333333 }];
    const j = useApp.getState().addSong({ name: 'Fathom', dur: 20, bpm: 120, nEv: 0, source: '' }, { activate: false });
    const other = useApp.getState().songs[j];
    const d = songDataFor(other.id);
    d.analysis = fakeAnalysis();
    d.tempoMap = map.map((r) => ({ ...r }));
    const raw = { tempoMap: d.analysis.tempoMap, beats: [...d.analysis.beats], downbeats: [...d.analysis.downbeats], totalBeats: d.analysis.totalBeats };
    const before = (await call('get_song', { song: 'Fathom' })).value;
    expect(before.active).toBe(false);
    expect(before.tempoMap).toEqual(map);
    expect(before.currentBpm).toBe(180);
    // the very numbers the song reports once it is activated (activateSong puts the saved map on its analysis)
    const played = { ...fakeAnalysis() } as Analysis;
    applyTempoMap(played, map);
    expect(before.beats).toBe(played.beats.length);
    expect(before.downbeats).toBe(played.downbeats.length);
    expect(before.beats).not.toBe(raw.beats.length);
    // read only: the song's own analysis is untouched until it is activated
    expect(d.analysis.tempoMap).toBe(raw.tempoMap);
    expect(d.analysis.beats).toEqual(raw.beats);
    expect(d.analysis.downbeats).toEqual(raw.downbeats);
    expect(d.analysis.totalBeats).toBe(raw.totalBeats);
    // and activated, it says the same
    applyTempoMap(d.analysis, d.tempoMap);
    setActiveSong(other.id);
    useApp.setState({ activeSong: j });
    const after = (await call('get_song', { song: 'Fathom' })).value;
    expect(after.active).toBe(true);
    for (const k of ['tempoMap', 'currentBpm', 'beats', 'downbeats']) expect(after[k]).toEqual(before[k]);
  });

  it('get_song names the saved grid of a song not analysed yet [0.24.2]', async () => {
    const j = useApp.getState().addSong({ name: 'Later', dur: 20, bpm: 120, nEv: 0, source: '' }, { activate: false });
    const d = songDataFor(useApp.getState().songs[j].id);
    d.analysis = null;
    d.tempoMap = [{ start: 0, bpm: 96 }];
    const s = (await call('get_song', { song: 'Later' })).value;
    expect(s.analysed).toBe(false);
    expect(s.tempoMap).toEqual([{ start: 0, bpm: 96 }]);
  });

  it('adds and deletes cues and notes on the active song', async () => {
    const c = await call('add_cue', { t: 12.5, name: 'Drop hit', dept: 'lighting' });
    expect(c.isError).toBe(false);
    expect(E.cues.length).toBe(1);
    expect((await call('get_cues')).value[0]).toMatchObject({ t: 12.5, name: 'Drop hit', dept: 'lighting' });
    expect((await call('delete_cue', { id: c.value.id })).value).toEqual({ deleted: c.value.id });
    expect(E.cues.length).toBe(0);
    const n = await call('add_note', { lane: 0, startSec: 5, durBeats: 4, label: 'Strobe', velocity: 1 });
    expect(n.isError).toBe(false);
    expect(n.value).toMatchObject({ lane: 0, startBeat: 10, durBeats: 4, label: 'Strobe' });
    expect((await call('get_notes')).value.length).toBe(1);
    expect((await call('delete_note', { id: n.value.id })).isError).toBe(false);
    expect(E.notes.length).toBe(0);
  });

  it('refuses a note no lane shows, one without a length or a start, and changes nothing [0.64.0]', async () => {
    const last = E.lanes.length - 1;
    const wrong: [Record<string, unknown>, RegExp][] = [
      [{ startBeat: 4 }, /^lane must be a number \(a whole number from 0 to/], [{ lane: last + 1, startBeat: 4 }, new RegExp(`^lane must be a whole number from 0 to ${last}`)], [{ lane: -1, startBeat: 4 }, /^lane/], [{ lane: 0.5, startBeat: 4 }, /^lane/],
      [{ lane: 0 }, /^startBeat or startSec is needed/], [{ lane: 0, startBeat: 'four' }, /^startBeat must be a number/], [{ lane: 0, startSec: null }, /^startBeat or startSec is needed/], [{ lane: 'drums', startBeat: 4 }, /^lane must be a number/],
      [{ lane: 0, startBeat: 4, durBeats: 0 }, /^durBeats must be above 0/], [{ lane: 0, startBeat: 4, durBeats: -2 }, /^durBeats/], [{ lane: 0, startBeat: 4, velocity: 'loud' }, /^velocity must be a number/],
    ];
    const steps = undoDepth();
    for (const [args, says] of wrong) {
      const r = await call('add_note', args);
      expect(r.isError, JSON.stringify(args)).toBe(true);
      expect(r.value).toMatch(says);
    }
    expect(E.notes).toEqual([]);
    expect(undoDepth()).toBe(steps);
    expect((await call('add_note', { lane: last, startBeat: 4 })).value).toMatchObject({ lane: last, startBeat: 4, durBeats: 2 });
    // a client that fills what it leaves out with null, or sends numbers as text
    expect((await call('add_note', { lane: String(last), startBeat: '6', startSec: null, durBeats: null, velocity: null, label: null })).value).toMatchObject({ lane: last, startBeat: 6, durBeats: 2 });
    // a cue without a time
    const c = await call('add_cue', { name: 'Drop hit' });
    expect(c.isError).toBe(true);
    expect(c.value).toMatch(/^t must be a number/);
    expect(E.cues).toEqual([]);
  });

  it('seek without a time and loop without both points are refused, the playhead and the loop left as they were [0.64.0]', async () => {
    const wasDur = useTransport.getState().dur;
    useTransport.setState({ dur: 20, loopOn: false, loopA: null, loopB: null });
    seekTo(5);
    for (const [args, says] of [
      [{ action: 'seek' }, /^t must be a number/], [{ action: 'seek', t: 'the drop' }, /^t must be a number/],
      [{ action: 'loop', b: 8 }, /^a must be a number/], [{ action: 'loop', a: 4 }, /^b must be a number/],
      // under what a loop can be, or past the song's end (20 s)
      [{ action: 'loop', a: 4, b: 4.01 }, /at least 0\.05 s/], [{ action: 'loop', a: 30, b: 40 }, /at least 0\.05 s/],
    ] as [Record<string, unknown>, RegExp][]) {
      const r = await call('transport', args);
      expect(r.isError, JSON.stringify(args)).toBe(true);
      expect(r.value).toMatch(says);
    }
    expect((await call('get_transport')).value.positionSec).toBe(5);
    expect(useTransport.getState()).toMatchObject({ loopOn: false, loopA: null, loopB: null });
    expect((await call('transport', { action: 'loop', a: 4, b: 8 })).isError).toBe(false);
    expect(useTransport.getState()).toMatchObject({ loopOn: true, loopA: 4, loopB: 8 });
    useTransport.setState({ dur: wasDur, loopOn: false, loopA: null, loopB: null });
  });

  it('writes keyframes onto an existing or new track', async () => {
    const r = await call('set_keyframes', { track: 'Beam', keys: [[10, 0.2], [20, 0.9]] });
    expect(r.value).toMatchObject({ track: 'kt1', keys: 3 }); // key at 10 replaced, 20 added, 0 kept
    const r2 = await call('set_keyframes', { track: 'Strobe', keys: [[0, 1], [4, 0]], replace: true });
    expect(r2.value.name).toBe('Strobe');
    const kf = await call('get_keyframes');
    expect(kf.value.length).toBe(2);
    expect(kf.value[1].keys).toEqual([[0, 1, 'smooth'], [4, 0]]);   // the mode spelled out: a new lane's keys play smooth
  });

  it('drives the transport and records recent calls', async () => {
    const r = await call('transport', { action: 'seek', t: 5 });
    expect(r.value.positionSec).toBe(5);
    expect((await call('get_transport')).value.positionSec).toBe(5);
    expect((await call('transport', { action: 'teleport' })).isError).toBe(true);
    expect((await call('nope')).isError).toBe(true);
    const recent = useMcp.getState().recent;
    expect(recent[0].tool).toBe('nope');
    expect(recent.some((x) => x.tool === 'transport' && x.ok)).toBe(true);
    expect((await call('dev_state')).isError).toBe(true); // developer tools off
    usePrefs.setState({ mcpDev: true });
    expect((await call('dev_state')).value.songId).toBe(useApp.getState().songs[0].id);
  });

  it('get_transport is one reading of the clock: full precision, the heard position, the wall clock, the exact rate [0.41.0]', async () => {
    seekTo(5.0004);
    const t = (await call('get_transport')).value;
    expect(t).toMatchObject({ playing: false, positionSec: 5.0004, heardSec: 5.0004, rate: rate(), rateV: 100, loop: null, song: useApp.getState().songs[0].id, songName: 'Paper Moons' });
    expect(Math.abs(t.wallSec - Date.now() / 1000)).toBeLessThan(1);
    expect(t.durationSec).toBe(useTransport.getState().dur);
    useTransport.setState({ loopOn: true, loopA: 2, loopB: null });
    expect((await call('get_transport')).value.loop).toBeNull();          // a loop with one end is no loop
    useTransport.setState({ loopB: 8 });
    expect((await call('get_transport')).value.loop).toEqual({ a: 2, b: 8 });
    useTransport.setState({ loopOn: false, loopA: null, loopB: null });
    expect((await call('get_transport', { song: 'x' })).value).toBe('unknown argument: song');
    expect((await call('get_transport')).value.loading).toBe(false);
    seekTo(0);
  });

  it('get_transport during a song switch names the song the position and the duration are, loading — never the previous song beside them [0.41.0]', async () => {
    const before = useApp.getState().songs[0];
    const j = useApp.getState().addSong({ name: 'Next Up', dur: 30, bpm: 120, nEv: 0, source: '' }, { activate: false });
    const next = useApp.getState().songs[j];
    const dur = useTransport.getState().dur;
    noteSongSwitch(next.id);                                              // what activateSong does before it resets the playhead
    seekTo(0);
    useTransport.setState({ dur: 30 });                                   // the next song's audio in the clock
    expect((await call('get_transport')).value).toMatchObject({ song: next.id, songName: 'Next Up', positionSec: 0, durationSec: 30, loading: true });
    expect(E.songId).toBe(before.id);                                     // the engine still holds the song before it
    setActiveSong(next.id);
    expect((await call('get_transport')).value).toMatchObject({ song: next.id, songName: 'Next Up', loading: false });
    useTransport.setState({ dur });
  });

  it('get_keyframes says the name as shown, the name as stored and what a key without a mode plays [0.41.0]', async () => {
    E.kfTracks.push({ id: 'kt2', name: '', addr: '', color: '#fff', smooth: false, keys: [[0, 1]] });
    const rows = (await call('get_keyframes')).value;
    expect(rows[0]).toMatchObject({ id: 'kt1', index: 0, name: 'Beam', storedName: 'Beam', smooth: true });
    expect(rows[1]).toMatchObject({ id: 'kt2', index: 1, name: 'Track 2', storedName: '', smooth: false, keys: [[0, 1]] });
  });

  it('get_song gives beatDurAt0: the lanes\' beat at 0 s, the first range of a tempo map [0.41.0]', async () => {
    const A = songDataFor(useApp.getState().songs[0].id).analysis!;
    const was = A.tempoMap;
    A.tempoMap = [{ start: 0, bpm: 144 }, { start: 10, bpm: 100 }];
    try {
      const s = (await call('get_song')).value;
      expect(s.beatDurAt0).toBe(60 / 144);
      expect(s.beatDurAt0).toBe(s.beatDur);
    } finally { A.tempoMap = was; }
    expect((await call('get_song')).value.beatDurAt0).toBe(0.5);
  });

  it('a poller\'s reads are recorded once a second per caller and tool; writes always [0.41.0]', async () => {
    const caller = { id: '41', name: 'Coalesce test' };
    const req = (name: string, args: Record<string, unknown> = {}) => handleMcpRequest('tools/call', { name, arguments: args }, caller);
    await req('get_cues'); await req('get_cues'); await req('get_cues');
    expect(useMcp.getState().recent.filter((r) => r.tool === 'get_cues')).toHaveLength(1);
    await req('get_notes');
    expect(useMcp.getState().recent.filter((r) => r.tool === 'get_notes')).toHaveLength(1);
    await req('add_cue', { t: 1, name: 'a' }); await req('add_cue', { t: 2, name: 'b' });
    expect(useMcp.getState().recent.filter((r) => r.tool === 'add_cue')).toHaveLength(2);
    await handleMcpRequest('tools/call', { name: 'get_cues', arguments: {} }, { id: '42', name: 'Another client' });
    expect(useMcp.getState().recent.filter((r) => r.tool === 'get_cues')).toHaveLength(2);
    // a refusal is always recorded
    await req('get_song', { song: 'nope' }); await req('get_song', { song: 'nope' });
    expect(useMcp.getState().recent.filter((r) => r.tool === 'get_song' && !r.ok)).toHaveLength(2);
  });

  it('a read with quiet: true is the read without it; quiet must be true or false [0.41.0]', async () => {
    expect((await call('get_cues', { quiet: true })).isError).toBe(false);
    expect((await call('get_transport', { quiet: true })).value).toMatchObject({ playing: false });
    expect((await call('get_transport', { quiet: 'yes' })).value).toBe('quiet must be true or false');
  });

  it('builds config snippets for Claude Desktop, Claude Code and Codex', () => {
    useMcp.setState({ pythonPath: 'C:\\venv\\python.exe', scriptPath: 'C:\\App\\Helpers\\strukture_mcp.py' });
    const s = mcpConfigSnippets(false);
    expect(JSON.parse(s.desktopJson).mcpServers.strukture.args).toEqual(['C:\\App\\Helpers\\strukture_mcp.py']);
    expect(s.claudeCode).toBe('claude mcp add strukture -- C:\\venv\\python.exe C:\\App\\Helpers\\strukture_mcp.py');
    expect(s.codexCli).toBe('codex mcp add strukture -- C:\\venv\\python.exe C:\\App\\Helpers\\strukture_mcp.py');
    expect(s.codexToml).toBe('[mcp_servers.strukture]\ncommand = "C:\\\\venv\\\\python.exe"\nargs = ["C:\\\\App\\\\Helpers\\\\strukture_mcp.py"]');
  });

  it('quotes Windows paths with spaces and includes the developer checkout in every config', () => {
    useMcp.setState({ pythonPath: 'C:\\Users\\Show User\\python.exe', scriptPath: 'C:\\Program Files\\StruKture\\Helpers\\strukture_mcp.py' });
    const s = mcpConfigSnippets(true, 'C:\\Show Work\\STRUKTURE');
    expect(JSON.parse(s.desktopJson).mcpServers['strukture-dev']).toEqual({
      command: 'C:\\Users\\Show User\\python.exe', args: ['C:\\Program Files\\StruKture\\Helpers\\strukture_mcp.py', '--dev', '--repo', 'C:\\Show Work\\STRUKTURE'],
    });
    expect(s.command).toBe('"C:\\Users\\Show User\\python.exe" "C:\\Program Files\\StruKture\\Helpers\\strukture_mcp.py" --dev --repo "C:\\Show Work\\STRUKTURE"');
    expect(s.claudeCode).toBe(`claude mcp add strukture-dev -- ${s.command}`);
    expect(s.codexCli).toBe(`codex mcp add strukture-dev -- ${s.command}`);
    expect(s.codexToml).toBe('[mcp_servers.strukture-dev]\ncommand = "C:\\\\Users\\\\Show User\\\\python.exe"\nargs = ["C:\\\\Program Files\\\\StruKture\\\\Helpers\\\\strukture_mcp.py", "--dev", "--repo", "C:\\\\Show Work\\\\STRUKTURE"]');
    const show = mcpConfigSnippets();
    expect(show.codexCli).toBe('codex mcp add strukture -- "C:\\Users\\Show User\\python.exe" "C:\\Program Files\\StruKture\\Helpers\\strukture_mcp.py"');
    expect(show.codexToml).not.toContain('--dev');
  });

  it('provides fallback commands and a replaceable developer repo path before native status loads', () => {
    const s = mcpConfigSnippets();
    expect(s.codexToml).toBe('[mcp_servers.strukture]\ncommand = "python"\nargs = ["strukture_mcp.py"]');
    expect(s.codexCli).toBe('codex mcp add strukture -- python strukture_mcp.py');
    expect(mcpConfigSnippets(true).codexCli).toBe('codex mcp add strukture-dev -- python strukture_mcp.py --dev --repo C:\\path\\to\\STRUKTURE');
  });
});

describe('the gateway\'s status [0.41.0]', () => {
  let status: Record<string, unknown> = {};
  let reads = 0;
  beforeEach(() => {
    reads = 0;
    status = { running: true, port: 47410, token: 't', clients: 0, requests: 0, clientList: [] };
    window.__JUCE__ = { backend: { emitEvent: vi.fn(), addEventListener: vi.fn(), mcpStatus: () => { reads++; return status; } } };
    return () => { delete window.__JUCE__; };
  });

  it('is read at most once a second after requests: ten in 200 ms are at most two reads', async () => {
    await new Promise((r) => setTimeout(r, MCP_STATUS_MIN_MS + 20));       // the last read is a second old
    for (let k = 0; k < 10; k++) { scheduleMcpStatus(); await new Promise((r) => setTimeout(r, 20)); }
    expect(reads).toBeGreaterThanOrEqual(1);
    expect(reads).toBeLessThanOrEqual(2);
  });

  it('keeps the connections, and says once when a client that names itself connects and when it goes', async () => {
    const said = () => logEntries().filter((e) => e.src === 'mcp' && /^MCP — StruKture Link \(Unreal\)/.test(e.msg)).map((e) => e.msg);
    status = { ...status, clients: 2, clientList: [{ serial: 3, name: 'StruKture Link (Unreal)', requests: 40, inFlight: 0, connectedSec: 12.5, lastRequestAgoSec: 0.1 }, { serial: 9, name: '', requests: 1, inFlight: 1, connectedSec: 0.2, lastRequestAgoSec: null }] };
    await refreshMcpStatus(); await refreshMcpStatus();
    expect(useMcp.getState().clientList).toEqual([{ serial: 3, name: 'StruKture Link (Unreal)', requests: 40, inFlight: 0, connectedSec: 12.5, lastRequestAgoSec: 0.1 }, { serial: 9, name: '', requests: 1, inFlight: 1, connectedSec: 0.2, lastRequestAgoSec: null }]);
    expect(said()).toEqual(['MCP — StruKture Link (Unreal) connected (it keeps its connection open)']);
    status = { ...status, clients: 0, clientList: [] };
    await refreshMcpStatus();
    expect(said()).toEqual(['MCP — StruKture Link (Unreal) connected (it keeps its connection open)', 'MCP — StruKture Link (Unreal) disconnected']);
    expect(useMcp.getState().clientList).toEqual([]);
  });

  it('what the gateway refused goes to the LOG once each, in order; a push from the host makes the page read it at once', async () => {
    resetGatewayEventsForTest();
    const listeners = new Map<string, (p: unknown) => void>();
    const responds: unknown[][] = [];
    window.__JUCE__ = { backend: { emitEvent: vi.fn(), addEventListener: (name: string, cb: (p: unknown) => void) => { listeners.set(name, cb); return name; }, mcpStatus: () => { reads++; return status; }, mcpRespond: (...a: unknown[]) => { responds.push(a); return true; } } };
    usePrefs.setState({ mcpEnabled: false });
    const capText = 'MCP — refused a new connection: 32 are open already — close the MCP clients (model sessions) you no longer use';
    const bigText = 'MCP — connection 4 sent a request line over 1 MB — it was refused before it ran, and the connection closed';
    const said = () => logEntries().filter((e) => e.src === 'mcp' && (e.msg === capText || e.msg === bigText)).map((e) => `${e.level}:${e.msg}`);
    status = { ...status, events: [{ seq: 1, level: 'warn', text: capText }], eventSeq: 1 };
    await bootMcp();                                                       // it reads the status once
    await refreshMcpStatus();
    expect(said()).toEqual([`warn:${capText}`]);                           // once, though read twice
    status = { ...status, events: [{ seq: 1, level: 'warn', text: capText }, { seq: 2, level: 'warn', text: bigText }], eventSeq: 2 };
    const before = reads;
    listeners.get('strukture_mcp')!({ event: true });                     // McpGateway::onEvent
    await new Promise((r) => setTimeout(r, MCP_STATUS_MIN_MS + 50));
    expect(reads).toBeGreaterThan(before);
    expect(said()).toEqual([`warn:${capText}`, `warn:${bigText}`]);
    expect(responds).toEqual([]);                                          // the push is no request: nothing is answered
  });

  it('a named caller\'s calls carry its name in their LOG line', async () => {
    await handleMcpRequest('tools/call', { name: 'get_project', arguments: {} }, { id: '3', name: 'StruKture Link (Unreal)' });
    expect(logEntries().filter((e) => e.src === 'mcp').at(-1)!.msg).toMatch(/^get_project · \d+ ms — StruKture Link \(Unreal\)$/);
    await handleMcpRequest('tools/call', { name: 'add_cue', arguments: { t: 1, name: 'x' } }, { id: '17', name: '' });
    expect(logEntries().filter((e) => e.src === 'mcp').at(-1)!.msg).toMatch(/^add_cue .* · \d+ ms — client 17$/);
  });
});
