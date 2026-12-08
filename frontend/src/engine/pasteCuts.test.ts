/**
 * 0.23.1 A1 — a paste keeps what was copied: a hold-then-cut, a key-on-key cut and a 1/32 strobe
 * land whole (0.23.0 let every pasted key erase the keys pasted just before it within 0.05 beat),
 * the keys the lane already had near a pasted key still go, nothing piles up on the song's end,
 * and what comes back is only keys a lane really holds.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { copyKeys, pasteKeysAt } from './keyframes';
import { undo, undoDepth } from './notes';
import { sampleKeys } from './parameterEvaluation';
import { E, setActiveSong, songDataFor, type KfPoint, type KfTrack } from './state';
import { useApp } from '@/store/app';
import { logEntries } from '@/log/log';
import type { Analysis } from './analysis';

function fakeAnalysis(): Analysis {
  const n = 600;
  const flat = new Float32Array(n).fill(0.5);
  const C = { full: flat, low: flat, bass: flat, mid: flat, high: flat, pitch: flat, energy: flat, brightness: flat, vocal: flat, density: flat };
  return { dur: 20, sr: 44100, C, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: new Float32Array(n), bpm: 120, beatDur: 0.5, beats: [0], downbeats: [0], events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [], totalBeats: 40 } as Analysis;
}

const lane = (id: string, keys: KfPoint[], smooth = true): KfTrack => ({ id, name: id.toUpperCase(), addr: '', color: '#fff', smooth, keys });
const held = (p: KfPoint) => E.kfTracks.some((t) => t.keys.includes(p));
/** at most two keys on one beat, sorted */
function sane(keys: readonly KfPoint[]) {
  for (let i = 1; i < keys.length; i++) expect(keys[i][0]).toBeGreaterThanOrEqual(keys[i - 1][0]);
  for (let i = 2; i < keys.length; i++) expect(keys[i][0] === keys[i - 1][0] && keys[i][0] === keys[i - 2][0]).toBe(false);
}

beforeEach(() => {
  useApp.setState({ songs: [], activeSong: 0 });
  const i = useApp.getState().addSong({ name: 'Paste', dur: 20, bpm: 120, nEv: 0, source: '' });
  const song = useApp.getState().songs[i];
  const d = songDataFor(song.id);
  d.analysis = fakeAnalysis();
  d.kfTracks = [lane('src', []), lane('dst', [])];
  d.paramGroups = [];
  setActiveSong(song.id);
});

const src = () => E.kfTracks[0];
const dst = () => E.kfTracks[1];

describe('A1: a paste keeps its own keys', () => {
  it('a hold then a cut a thousandth of a beat long pastes as a hold then a cut, not a ramp', () => {
    src().keys = [[4, 0, 'linear'], [4.001, 1, 'linear'], [8, 1]];
    copyKeys(src().keys);
    const pasted = pasteKeysAt(20, dst(), false);
    expect(dst().keys).toEqual([[20, 0, 'linear'], [20.001, 1, 'linear'], [24, 1, 'smooth']]);
    expect(pasted).toHaveLength(3);
    expect(pasted.every(held)).toBe(true);
    expect(sampleKeys(dst().keys, 22, dst().smooth)).toBe(1);        // held at 1 after the cut, not half way up a ramp
  });

  it('a key-on-key cut pastes as two keys on one beat, arriving then leaving', () => {
    src().keys = [[4, 0, 'linear'], [4, 1, 'linear'], [8, 0.5, 'linear']];
    copyKeys(src().keys);
    const pasted = pasteKeysAt(10, dst(), false);
    expect(dst().keys.map((k) => [k[0], k[1]])).toEqual([[10, 0], [10, 1], [14, 0.5]]);
    expect(pasted.every(held)).toBe(true);
  });

  it('a cut picked leaving key first still pastes arriving then leaving', () => {
    src().keys = [[4, 0, 'linear'], [4, 1, 'linear'], [8, 0.5, 'linear']];
    copyKeys([src().keys[2], src().keys[1], src().keys[0]]);
    pasteKeysAt(10, dst(), false);
    expect(dst().keys.map((k) => [k[0], k[1]])).toEqual([[10, 0], [10, 1], [14, 0.5]]);
  });

  it('a 1/32-beat strobe pastes every key', () => {
    const strobe: KfPoint[] = [];
    for (let i = 0; i < 8; i++) strobe.push([Math.round((4 + i / 32) * 1000) / 1000, i % 2, 'stepped']);
    src().keys = strobe;
    copyKeys(src().keys);
    const pasted = pasteKeysAt(12, dst(), false);
    expect(pasted).toHaveLength(8);
    expect(dst().keys).toHaveLength(8);
    expect(dst().keys.map((k) => k[1])).toEqual([0, 1, 0, 1, 0, 1, 0, 1]);
    expect(pasted.every(held)).toBe(true);
  });

  it('the keys the lane already had near a pasted key still go; keys elsewhere stay; one undo step', () => {
    src().keys = [[4, 0, 'linear'], [4.001, 1, 'linear'], [8, 1]];
    dst().keys = [[1, 0.3], [20.03, 0.7], [22, 0.2], [23.97, 0.9], [30, 0.4]];
    copyKeys(src().keys);
    const depth = undoDepth();
    pasteKeysAt(20, dst(), false);
    expect(undoDepth()).toBe(depth + 1);
    // 0.25.0 run paste: 20–24 was ONE contiguous copied run, so the key at 22 inside it goes too (0.24 kept it, interleaved)
    expect(dst().keys.map((k) => k[0])).toEqual([1, 20, 20.001, 24, 30]);
    undo();
    expect(dst().keys.map((k) => k[0])).toEqual([1, 20.03, 22, 23.97, 30]);
  });

  it('keys that would land past the song\'s end are left out, counted in the log — never piled up on the last beat', () => {
    src().keys = [[0, 0, 'linear'], [4, 1, 'linear'], [8, 0, 'linear'], [12, 1, 'linear'], [16, 0.5]];
    copyKeys(src().keys);
    const pasted = pasteKeysAt(34, dst(), false);                    // the song is 40 beats: 34 and 38 land, 42, 46, 50 do not
    expect(dst().keys.map((k) => k[0])).toEqual([34, 38]);
    expect(pasted).toHaveLength(2);
    expect(pasted.every(held)).toBe(true);
    sane(dst().keys);
    expect(logEntries().some((e) => e.src === 'keyframes' && /3 keys? .*past the song/.test(e.msg))).toBe(true);
  });

  it('keys from several lanes with no lane of their own here never stack on one lane: the first goes onto the target, the rest are named (R1.3)', () => {
    E.kfTracks.push(lane('b', []), lane('c', []));
    const [a, , b, c] = E.kfTracks;
    a.keys = [[4, 0.1, 'linear'], [8, 0.2]];
    b.keys = [[4, 0.5, 'linear'], [8, 0.6]];
    c.keys = [[4, 0.9, 'linear'], [8, 1]];
    copyKeys([...a.keys, ...b.keys, ...c.keys]);
    const d = dst();
    E.kfTracks = [d];                                                // every lane the copy came from is gone, and none of their names is here
    const pasted = pasteKeysAt(10, d, false);
    sane(d.keys);
    expect(d.keys.map((k) => [k[0], k[1]])).toEqual([[10, 0.1], [14, 0.2]]);   // SRC's keys only — round 1 stacked all three lanes into cuts
    expect(pasted.every(held)).toBe(true);
    expect(pasted).toHaveLength(d.keys.length);
    expect(logEntries().some((e) => e.src === 'keyframes' && /^2 lanes had no lane of the same name here: B, C/.test(e.msg))).toBe(true);
  });
});
