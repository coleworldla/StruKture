/**
 * 0.23.1 R1.3 — A MULTI-LANE PASTE INTO ANOTHER SONG KEEPS ITS LANES APART. Lane ids are random per
 * song, so a clip copied from several lanes and pasted into any other song found none of them and
 * fell back onto ONE lane: capStacks then made cuts between DIFFERENT lanes' values — a sawtooth that
 * was neither lane. Now each source lane goes to the lane of the same id, else the lane of the same
 * name (trimmed, exact) in this song, else — for one source lane only, the first unmatched in the
 * clip's lane order — the target lane; any further unmatched lanes are left out and named in the log.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { copyKeys, pasteKeysAt } from './keyframes';
import { undo, undoDepth } from './notes';
import { allSongData, E, setActiveSong, songDataFor, type KfPoint, type KfTrack } from './state';
import { useApp } from '@/store/app';
import { clearLog, logEntries } from '@/log/log';
import type { Analysis } from './analysis';

const A = () => ({ beatDur: 0.5, dur: 60, totalBeats: 120, beats: [], downbeats: [], sections: [] }) as unknown as Analysis;
const lane = (id: string, name: string, keys: KfPoint[] = []): KfTrack => ({ id, name, addr: '', color: '#fff', smooth: true, keys });
const values = (tr: KfTrack) => tr.keys.map((k) => [k[0], k[1]]);
const byName = (name: string) => E.kfTracks.find((t) => t.name === name)!;
const warned = (re: RegExp) => logEntries().some((e) => e.src === 'keyframes' && re.test(e.msg));

/** Song A (active) with Red and Green — and Blue when asked — copied whole; then song B, with `lanesB`, made active. */
function copyFromA(withBlue: boolean, lanesB: KfTrack[]) {
  clearLog();
  useApp.setState({ songs: [], activeSong: 0 });
  allSongData().clear();
  const a = songDataFor('song_a');
  a.analysis = A();
  a.paramGroups = [];
  a.kfTracks = [lane('ktRed', 'Red', [[4, 0.1, 'linear'], [8, 0.2, 'linear'], [12, 0.3]]), lane('ktGreen', 'Green', [[4, 0.5, 'linear'], [8, 0.6, 'linear'], [12, 0.7]])];
  if (withBlue) a.kfTracks.push(lane('ktBlue', 'Blue', [[4, 0.9, 'linear'], [12, 1]]));
  setActiveSong('song_a');
  copyKeys(E.kfTracks.flatMap((t) => t.keys));
  const b = songDataFor('song_b');
  b.analysis = A();
  b.paramGroups = [];
  b.kfTracks = lanesB;
  setActiveSong('song_b');
}

beforeEach(() => copyFromA(false, [lane('kt42', 'X')]));

describe('R1.3: a multi-lane paste into another song', () => {
  it('the review case: Red and Green onto a song with neither — Red lands on the target, Green is left out and named, nothing is stacked', () => {
    const x = byName('X');
    const depth = undoDepth();
    const pasted = pasteKeysAt(10, x, false);
    expect(values(x)).toEqual([[10, 0.1], [14, 0.2], [18, 0.3]]);    // 0.23.0: [[10,0.1],[10,0.5],[14,0.2],[14,0.6],…] — a sawtooth
    expect(pasted).toEqual(x.keys);
    expect(undoDepth()).toBe(depth + 1);
    expect(warned(/^1 lane had no lane of the same name here: Green/)).toBe(true);
    undo();
    expect(E.kfTracks[0].keys).toEqual([]);
  });

  it('each source lane finds the lane of the same name, whatever its id — the target is left alone', () => {
    copyFromA(false, [lane('kt7', 'X', [[1, 0.4]]), lane('kt8', 'Green'), lane('kt9', 'Red')]);
    pasteKeysAt(20, byName('X'), false);
    expect(values(byName('Red'))).toEqual([[20, 0.1], [24, 0.2], [28, 0.3]]);
    expect(values(byName('Green'))).toEqual([[20, 0.5], [24, 0.6], [28, 0.7]]);
    expect(values(byName('X'))).toEqual([[1, 0.4]]);
  });

  it('names match trimmed and exactly; the one lane without a match goes onto the target', () => {
    copyFromA(false, [lane('kt7', 'X'), lane('kt8', ' Green '), lane('kt9', 'red')]);
    pasteKeysAt(0, byName('X'), false);
    expect(values(byName(' Green '))).toEqual([[0, 0.5], [4, 0.6], [8, 0.7]]);
    expect(values(byName('X'))).toEqual([[0, 0.1], [4, 0.2], [8, 0.3]]);   // Red had no lane called exactly that: the first unmatched, onto the target
    expect(byName('red').keys).toEqual([]);
  });

  it('a second and third unmatched lane are left out, named in the log, never stacked onto the target', () => {
    copyFromA(true, [lane('kt42', 'X')]);
    const x = byName('X');
    pasteKeysAt(10, x, false);
    expect(values(x)).toEqual([[10, 0.1], [14, 0.2], [18, 0.3]]);
    expect(warned(/^2 lanes had no lane of the same name here: Green, Blue/)).toBe(true);
  });

  it('a target that already takes a lane by name takes no other: the unmatched lane is left out', () => {
    copyFromA(false, [lane('kt42', 'Red')]);
    const red = byName('Red');
    pasteKeysAt(10, red, false);
    expect(values(red)).toEqual([[10, 0.1], [14, 0.2], [18, 0.3]]);
    expect(warned(/^1 lane had no lane of the same name here: Green/)).toBe(true);
  });

  it('in the song it was copied from every lane goes back to itself by id, even renamed', () => {
    useApp.setState({ songs: [], activeSong: 0 });
    allSongData().clear();
    const a = songDataFor('song_a');
    a.analysis = A();
    a.paramGroups = [];
    a.kfTracks = [lane('ktRed', 'Red', [[4, 0.1, 'linear'], [8, 0.2]]), lane('ktGreen', 'Green', [[4, 0.5, 'linear'], [8, 0.6]]), lane('ktX', 'X')];
    setActiveSong('song_a');
    copyKeys([...E.kfTracks[0].keys, ...E.kfTracks[1].keys]);
    E.kfTracks[0].name = 'Crimson';
    pasteKeysAt(20, E.kfTracks[2], false);
    expect(values(E.kfTracks[0])).toEqual([[4, 0.1], [8, 0.2], [20, 0.1], [24, 0.2]]);
    expect(values(E.kfTracks[1])).toEqual([[4, 0.5], [8, 0.6], [20, 0.5], [24, 0.6]]);
    expect(E.kfTracks[2].keys).toEqual([]);
  });

  it('with no target and no lane of the same name nothing lands: no undo step, the lanes named', () => {
    const depth = undoDepth();
    expect(pasteKeysAt(10, undefined, false)).toEqual([]);
    expect(undoDepth()).toBe(depth);
    expect(warned(/^2 lanes had no lane of the same name here: Red, Green/)).toBe(true);
  });
});
