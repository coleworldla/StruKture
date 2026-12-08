/**
 * KEYFRAMES' moves and SIGNAL NOTES → lanes over MCP [0.59.5] — keyframe_move, notes_to_lanes, midi_to_notes: listed,
 * the same plans the panel writes (ONE undo step each, its LOG line), a preview that writes nothing, the span given as
 * beats / a section / the loop, the editor's range and selection never touched, and every refusal said plainly.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { handleMcpRequest } from './mcp';
import { kfUi } from './drawKf';
import { clearHistory, undo } from './notes';
import { allSongData, E, setActiveSong, songDataFor, type KfPoint, type KfTrack } from './state';
import { sampleKeys } from './parameterEvaluation';
import { useTransport } from './clock';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { clearLog, logEntries } from '@/log/log';
import type { Analysis, AnEvent, BassNote, Section } from './analysis';

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await handleMcpRequest('tools/call', { name, arguments: args })) as { content: { text: string }[]; isError: boolean };
  return { isError: r.isError, value: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) };
};

/** A section given in BEATS (120 BPM). INTRO 0–16, CHORUS 16–48, VERSE 48–64, CHORUS 2 64–96, CHORUS 3 96–120, OUTRO 120–160. */
const sec = (name: string, from: number, to: number): Section => ({ name, start: from / 2, end: to / 2, e: 0.5, color: '#fff' });
const hit = (t: number, intensity: number, dur = 0.12): AnEvent => ({ t, dur, intensity, curve: [] });
const bass = (t: number, midi: number, vel: number, dur = 0.45): BassNote => ({ t, midi, vel, dur, conf: 1 });
function analysis(): Analysis {
  const f = new Float32Array(10).fill(0.5);
  return {
    dur: 80, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 160, beats: [0], downbeats: [0], tempoMap: [{ start: 0, bpm: 120 }],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [hit(1, 0.9), hit(2, 0.5)], SNARE: [hit(1.5, 1, 0.4)], HAT: [] }, allEvents: [], bassNotes: [bass(1, 40, 127)],
    sections: [sec('INTRO', 0, 16), sec('CHORUS', 16, 48), sec('VERSE', 48, 64), sec('CHORUS 2', 64, 96), sec('CHORUS 3', 96, 120), sec('OUTRO', 120, 160)],
  } as unknown as Analysis;
}
const lin = (ks: [number, number][]): KfPoint[] => ks.map(([b, v], i): KfPoint => (i < ks.length - 1 ? [b, v, 'linear'] : [b, v]));
const lane = (id: string, keys: KfPoint[]): KfTrack => ({ id, name: id.toUpperCase(), addr: '', color: '#fff', smooth: false, keys });
const A0 = lin([[0, 0.1], [16, 0.2], [24, 0.9], [32, 0.3], [40, 0.7], [48, 0.4], [64, 0.5], [80, 0.2], [96, 0.6], [120, 0.3], [160, 0.5]]);
const B0 = lin([[0, 0.5], [16, 0.5], [20, 0.8], [28, 0.2], [36, 0.9], [44, 0.1], [48, 0.6], [70, 0.4], [100, 0.9], [160, 0.2]]);
const at = (id: string, beat: number) => sampleKeys(E.kfTracks.find((t) => t.id === id)!.keys, beat, false);

beforeEach(() => {
  clearHistory();
  clearLog();
  allSongData().clear();
  useApp.setState({ songs: [], activeSong: 0, kfSnap: true });
  const i = useApp.getState().addSong({ name: 'Fathom', dur: 80, bpm: 120, nEv: 0, source: '' });
  const id = useApp.getState().songs[i].id;
  const d = songDataFor(id);
  d.analysis = analysis();
  d.kfTracks = [lane('a', A0.map((k) => [...k] as KfPoint)), lane('b', B0.map((k) => [...k] as KfPoint))];
  d.paramGroups = [];
  d.notes = [];
  setActiveSong(id);
  E.lanes.length = 0; E.lanes.push({ name: 'Drums', color: '#fff' });
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.range = null;
  useTransport.setState({ loopA: null, loopB: null });
});

describe('keyframe_move', () => {
  it('is listed, with notes_to_lanes and midi_to_notes', async () => {
    const r = (await handleMcpRequest('tools/list', {})) as { tools: { name: string }[] };
    const names = r.tools.map((t) => t.name);
    for (const n of ['keyframe_move', 'notes_to_lanes', 'midi_to_notes']) expect(names).toContain(n);
  });

  it('freeze over a section by name: the section held on its first value — one undo step, the panel\'s LOG line, the editor\'s range untouched', async () => {
    const r = await call('keyframe_move', { move: 'freeze', lanes: ['A'], section: 'CHORUS' });
    expect(r.isError).toBe(false);
    expect([r.value.span, r.value.changed, r.value.lanes]).toEqual([{ from: 16, to: 48 }, 1, [{ lane: 'A', keys: E.kfTracks[0].keys.length }]]);
    for (const b of [16, 24, 32, 40, 47.9]) expect(at('a', b)).toBeCloseTo(0.2, 9);
    expect(at('a', 8)).toBeCloseTo(sampleKeys(A0, 8, false), 9);                         // outside the span: as it was
    expect(logEntries().some((e) => e.src === 'keyframes' && e.msg.startsWith('frozen · 1 lane'))).toBe(true);
    expect(kfUi.range).toBeNull();
    expect(undo()).toBe(true);
    expect(E.kfTracks[0].keys).toEqual(A0);
  });

  it('preview plans and writes nothing; repeat copies CHORUS onto the CHORUS family, named by section index', async () => {
    const p = await call('keyframe_move', { move: 'repeat', lanes: ['a'], section: 1, options: { align: 'same' }, preview: true });
    expect(p.isError).toBe(false);
    expect(p.value.preview).toBe(true);
    expect(p.value.families.find((f: { family: string }) => f.family === 'CHORUS').members.map((m: { index: number }) => m.index)).toEqual([1, 3, 4]);
    expect(p.value.lanes).toEqual([expect.objectContaining({ lane: 'A', keysBefore: A0.length })]);
    expect(E.kfTracks[0].keys).toEqual(A0);                                                // nothing written
    const r = await call('keyframe_move', { move: 'repeat', lanes: ['a'], section: 1, options: { align: 'same' } });
    expect(r.value.changed).toBe(1);
    // CHORUS 2 (64–96) now plays CHORUS (16–48): beat 64 + 8 is beat 24's 0.9
    expect(at('a', 72)).toBeCloseTo(0.9, 6);
    expect(at('a', 104)).toBeCloseTo(0.9, 6);                                              // CHORUS 3 too, cut at its end
  });

  it('chase: the second lane plays the first\'s keys a step later', async () => {
    const r = await call('keyframe_move', { move: 'chase', lanes: ['a', 'b'], from: 16, to: 48, options: { chaseStep: 2 } });
    expect(r.isError).toBe(false);
    expect(r.value.lanes.map((l: { lane: string }) => l.lane)).toEqual(['B']);
    expect(at('b', 26)).toBeCloseTo(sampleKeys(A0, 24, false), 6);
    expect(at('a', 24)).toBeCloseTo(0.9, 9);                                               // the source stays
  });

  it('loop over the loop\'s I → O', async () => {
    expect((await call('keyframe_move', { move: 'loop', lanes: ['a'], span: 'loop' })).value).toContain('set the loop first');
    useTransport.setState({ loopA: 8, loopB: 12 });                                         // seconds: beats 16–24
    const r = await call('keyframe_move', { move: 'loop', lanes: ['a'], span: 'loop', options: { loopUntil: 'times', loopTimes: 2 } });
    expect(r.isError).toBe(false);
    expect(r.value.span).toEqual({ from: 16, to: 24 });
    expect(at('a', 28)).toBeCloseTo(sampleKeys(A0, 20, false), 6);                         // the second copy
  });

  it('refuses plainly: a bad option, two spans, an unknown lane, a family the song does not have, a parameter for anything but chase', async () => {
    expect((await call('keyframe_move', { move: 'stutter', lanes: ['a'], from: 16, to: 48, options: { stutterTimes: 5 } })).value).toContain('stutterTimes');
    expect((await call('keyframe_move', { move: 'freeze', lanes: ['a'], from: 16, to: 48, section: 1 })).value).toContain('one way');
    expect((await call('keyframe_move', { move: 'freeze', lanes: ['zz'], section: 1 })).value).toContain('no lane "zz"');
    expect((await call('keyframe_move', { move: 'repeat', lanes: ['a'], section: 1, repeat: { family: 'BRIDGE' } })).value).toContain('no section family "BRIDGE"');
    expect((await call('keyframe_move', { move: 'freeze', parameter: 'POS', section: 1 })).value).toContain('parameter is for chase');
    expect((await call('keyframe_move', { move: 'spin', lanes: ['a'], section: 1 })).isError).toBe(true);
    expect(E.kfTracks[0].keys).toEqual(A0);
  });

  it('does not change the panel\'s own move options', async () => {
    const before = usePrefs.getState().kfMoves;
    await call('keyframe_move', { move: 'stutter', lanes: ['a'], from: 16, to: 48, options: { stutterTimes: 8, stutterSlice: 0.25 } });
    expect(usePrefs.getState().kfMoves).toEqual(before);
  });
});

describe('notes_to_lanes and midi_to_notes', () => {
  it('MIDI → NOTES, then the MIDI·KICK notes lane → a KEYFRAMES lane that remembers it; sending again replaces its keys', async () => {
    const m = await call('midi_to_notes');
    expect(m.isError).toBe(false);
    expect(m.value.made).toBe(4);
    expect(m.value.lanes.map((l: { name: string }) => l.name)).toEqual(['MIDI·KICK', 'MIDI·SNARE', 'MIDI·BASS']);
    const r = await call('notes_to_lanes', { lanes: ['MIDI·KICK'] });
    expect(r.isError).toBe(false);
    expect([r.value.made, r.value.replaced, r.value.lanes[0].name, r.value.lanes[0].from]).toEqual([1, 0, 'MIDI·KICK', 'MIDI·KICK']);
    expect((await call('notes_to_lanes', { lanes: ['midi·kick'] })).value.replaced).toBe(1);
    expect(E.kfTracks.filter((t) => t.fromNotes === 'MIDI·KICK')).toHaveLength(1);
  });

  it('all: every notes lane with notes; a lane that does not exist, or none named, is refused', async () => {
    await call('midi_to_notes');
    expect((await call('notes_to_lanes', { all: true })).value.lanes.map((l: { name: string }) => l.name)).toEqual(['MIDI·KICK', 'MIDI·SNARE', 'MIDI·BASS']);
    expect((await call('notes_to_lanes', { lanes: ['Pads'] })).value).toContain('no SIGNAL NOTES lane "Pads"');
    expect((await call('notes_to_lanes', {})).value).toContain('name the notes lanes');
  });
});
