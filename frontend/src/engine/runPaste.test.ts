/**
 * 0.25.0 — RUN PASTE. Ctrl-V of keys and "Duplicate at the playhead" paste the keys that were neighbours in their
 * lane as ONE run: every lane key from 0.05 beat before a run to 0.05 beat after it goes (0.24 kept the lane's keys
 * between the pasted ones, and a copied phrase came out interleaved with what was under it). Picks with keys left out
 * between them paste as separate runs, and nothing between those goes; a one-key paste is exactly 0.24's. A range
 * clip pastes ONCE at the insert beat. One undo step each; clipInfo keeps its shape for both kinds of clip.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { clipInfo, copyKeys, copyRange, duplicateRunAt, hasClipKeys, hasRangeClip, pasteKeysAt, rangeClipInfo, visibleRangeLanes } from './keyframes';
import { clearHistory, undo, undoDepth } from './notes';
import { mergeIncoming } from './kfEdit';
import { sampleKeys } from './parameterEvaluation';
import { allSongData, E, setActiveSong, songDataFor, type KfPoint, type KfTrack } from './state';
import type { Analysis } from './analysis';
import { useApp } from '@/store/app';
import { clearLog, logEntries } from '@/log/log';

function analysis(): Analysis {
  const f = new Float32Array(10).fill(0.5);
  return { dur: 60, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 120, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [] } as Analysis;
}
const lane = (id: string, keys: KfPoint[], smooth = false): KfTrack => ({ id, name: id.toUpperCase(), addr: '', color: '#fff', smooth, keys });
const src = () => E.kfTracks[0];
const dst = () => E.kfTracks[1];
const beats = (tr: KfTrack) => tr.keys.map((k) => k[0]);
const held = (p: KfPoint) => E.kfTracks.some((t) => t.keys.includes(p));

beforeEach(() => {
  clearHistory();
  clearLog();
  allSongData().clear();
  useApp.setState({ songs: [] });
  const d = songDataFor('runs');
  d.analysis = analysis();
  d.kfTracks = [lane('src', []), lane('dst', [])];
  d.paramGroups = [];
  setActiveSong('runs');
});

describe('Ctrl-V pastes runs', () => {
  it('a contiguous copied run over a lane with a key between the pasted keys: that key goes', () => {
    src().keys = [[4, 0.2, 'linear'], [6, 0.8, 'linear'], [8, 0.4]];
    dst().keys = [[1, 0.3, 'linear'], [21, 0.9, 'linear'], [23, 0.1, 'linear'], [30, 0.5]];
    copyKeys(src().keys);
    const pasted = pasteKeysAt(20, dst(), false);
    expect(beats(dst())).toEqual([1, 20, 22, 24, 30]);
    expect(pasted).toHaveLength(3);
    expect(pasted.every(held)).toBe(true);
    for (let x = 20; x <= 24; x += 0.25) expect(sampleKeys(dst().keys, x, false)).toBe(sampleKeys(src().keys, x - 16, false));
  });

  it('scattered Ctrl-click picks 64 beats apart paste as two runs: nothing between them goes', () => {
    src().keys = [[4, 0.2, 'linear'], [10, 0.5, 'linear'], [40, 0.6, 'linear'], [68, 0.9, 'linear'], [70, 0.1]];
    dst().keys = [[0, 0.3, 'linear'], [12, 0.4, 'linear'], [40, 0.7, 'linear'], [73.97, 0.2, 'linear'], [76, 0.8, 'linear'], [100, 0.5]];
    copyKeys([src().keys[0], src().keys[3]]);                         // 4 and 68: the keys between them are not copied
    const depth = undoDepth();
    const pasted = pasteKeysAt(10, dst(), false);
    expect(pasted.map((k) => k[0])).toEqual([10, 74]);
    expect(beats(dst())).toEqual([0, 10, 12, 40, 74, 76, 100]);       // 12, 40 and 76 stay; 73.97 was within 0.05 of 74
    expect(undoDepth()).toBe(depth + 1);
  });

  it('a one-key paste behaves as 0.24 did, the 0.05 boundary included', () => {
    src().keys = [[4, 0.6, 'linear'], [9, 0.2]];
    const lanes: KfPoint[] = [[19.95, 0.1, 'linear'], [19.96, 0.2, 'linear'], [20.04, 0.3, 'linear'], [20.05, 0.4, 'linear'], [30, 0.5]];
    dst().keys = lanes.map((k) => [...k] as KfPoint);
    copyKeys([src().keys[0]]);
    pasteKeysAt(20, dst(), false);
    const want = mergeIncoming(lanes, [[20, 0.6, 'linear']]);
    expect(dst().keys.map((k) => [k[0], k[1]])).toEqual(want.map((k) => [k[0], k[1]]));
    expect(beats(dst())).toEqual([19.95, 20, 20.05, 30]);
  });

  it('a range clip pastes ONCE at the insert beat, onto the lanes of its ids; the lanes around it play on', () => {
    src().keys = [[0, 0.1, 'linear'], [16, 0.2, 'linear'], [20, 0.9, 'linear'], [24, 0.3, 'linear'], [40, 0.6]];
    const before = src().keys.slice();
    expect(copyRange({ from: 16, to: 24, label: 'bars 5–6', section: false }, [src()], true)).toBe(1);
    expect(hasRangeClip()).toBe(true);
    const depth = undoDepth();
    const pasted = pasteKeysAt(60.3, undefined, true);                 // SNAP: the insert grid puts it on 60.5
    expect(undoDepth()).toBe(depth + 1);
    expect(pasted.length).toBeGreaterThan(0);
    expect(pasted.every(held)).toBe(true);
    const k = src().keys;
    for (let x = 60.6; x < 68.5; x += 0.3) expect(Math.abs(sampleKeys(k, x, false) - sampleKeys(before, x - 44.5, false))).toBeLessThan(1e-12);
    for (let x = 0; x < 60.5; x += 0.7) expect(sampleKeys(k, x, false)).toBe(sampleKeys(before, x, false));
    expect(logEntries().some((e) => e.msg.startsWith('undo') === false && /^range bars 5–6 pasted @/.test(e.msg))).toBe(true);
  });
});

describe('Duplicate at the playhead', () => {
  it('duplicateRunAt replaces the run span in ONE step labelled duplicate · n keys, and does not select', () => {
    src().keys = [[4, 0.2, 'linear'], [6, 0.8, 'linear'], [8, 0.4, 'linear'], [21, 0.9, 'linear'], [23, 0.1, 'linear'], [40, 0.5]];
    const depth = undoDepth();
    const made = duplicateRunAt(src().keys.slice(0, 3), 20);
    expect(made.map((k) => k[0])).toEqual([20, 22, 24]);
    expect(made.every(held)).toBe(true);
    expect(beats(src())).toEqual([4, 6, 8, 20, 22, 24, 40]);
    expect(undoDepth()).toBe(depth + 1);
    clearLog();
    undo();
    expect(logEntries().some((e) => e.msg.startsWith('undo · duplicate · 3 keys'))).toBe(true);
    expect(beats(src())).toEqual([4, 6, 8, 21, 23, 40]);
  });

  it('keys picked apart duplicate as separate runs; a copy past the song\'s end is left out and logged', () => {
    src().keys = [[4, 0.2, 'linear'], [6, 0.8, 'linear'], [8, 0.4, 'linear'], [60, 0.5, 'linear'], [100, 0.3, 'linear'], [110, 0.7]];
    const picks = [src().keys[0], src().keys[2]];                     // 4 and 8, not the 6 between them
    const made = duplicateRunAt(picks, 58);
    expect(made.map((k) => k[0])).toEqual([58, 62]);
    expect(beats(src())).toEqual([4, 6, 8, 58, 60, 62, 100, 110]);    // 60 lies between the two runs: it stays
    const late = duplicateRunAt([src().keys[6], src().keys[7]], 115);
    expect(late.map((k) => k[0])).toEqual([115]);
    expect(logEntries().some((e) => /1 key past the song's end left out/.test(e.msg))).toBe(true);
  });

  it('a full-digit bend duplicates exactly as it plays: bend:0.12345678 is not rounded to bend:0.123', () => {
    // (0.24 duplicateKeysAt copied the mode as it was; a duplicate is no KEY-clipboard copy, so it keeps every digit)
    src().keys = [[0, 0.1, 'bend:0.12345678'], [4, 0.9, 'linear'], [8, 0.2]];
    const made = duplicateRunAt(src().keys.slice(0, 2), 20);
    expect(made.map((k) => [...k])).toEqual([[20, 0.1, 'bend:0.12345678'], [24, 0.9, 'linear']]);
    for (let x = 20; x <= 24; x += 0.125) expect(sampleKeys(src().keys, x, false), `at ${x}`).toBe(sampleKeys(src().keys, x - 20, false));
  });

  it('every duplicate says how it plays: a mode-less key gets its lane default, a malformed one linear, the last key of a lane its kind', () => {
    src().smooth = true;
    src().keys = [[0, 0.1], [4, 0.9, 'foo'], [8, 0.2, 'easein']];
    const made = duplicateRunAt(src().keys, 20);
    expect(made.map((k) => k[2])).toEqual(['smooth', 'linear', 'easein']);
  });
});

describe('the clipboard\'s shape', () => {
  it('clipInfo keeps { keys, tracks } for copied keys and for a range clip', () => {
    src().keys = [[4, 0.2, 'linear'], [8, 0.4]];
    dst().keys = [[4, 0.5, 'linear'], [8, 0.1]];
    copyKeys([...src().keys, dst().keys[0]]);
    expect(clipInfo()).toEqual({ keys: 3, tracks: 2 });
    expect(hasClipKeys()).toBe(true);
    expect(hasRangeClip()).toBe(false);
    expect(rangeClipInfo()).toBeNull();
    copyRange({ from: 2, to: 10, label: 'bars 1–3', section: false }, visibleRangeLanes(), false);
    expect(clipInfo()).toEqual({ keys: rangeClipInfo()!.keys, tracks: 2 });
    expect(Object.keys(clipInfo()!)).toEqual(['keys', 'tracks']);
  });
});
