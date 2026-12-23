/**
 * The hand on the color picker [0.65.0]. Stopped, a press and its drag change the selected color key, or set one at the
 * playhead. Playing with REC on, they record. Playing with REC off, they write nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cancelKfGestures, kfUi, selectKeys } from './drawKf';
import { alphaShown, cancelColor, colorPicked, colorShown, frameColor, handOn, keyColorHere, moveColor, pressColor, releaseColor, typeColor, useColorRec } from './kfColorHand';
import { addColorParameter, colorAt, colorKeys, colorLanes, type Rgb } from './kfColor';
import { followHeld, kfGestureHeld } from './kfView';
import { undo, undoDepth } from './notes';
import { allSongData, E, setActiveSong, songDataFor, type KfPoint, type ParameterGroup } from './state';
import { refreshKeyframes, sampleKeys, trackValueAt } from './keyframes';
import { useTransport } from './clock';
import { patchGroup } from './parameterGroups';
import { useApp } from '@/store/app';
import type { Analysis } from './analysis';

// the clock, in seconds: what is heard and where the playhead is (a beat is half a second); the wall in ms beside it
const clock = vi.hoisted(() => ({ heard: 0, head: 0, wall: 0, moving: false }));
vi.mock('./handTimed', async (o) => ({ ...(await o<typeof import('./handTimed')>()), handTimedPos: () => clock.heard }));
vi.mock('./fillers', async (o) => ({ ...(await o<typeof import('./fillers')>()), engineNow: () => clock.head }));
// the songs whose library record is due to be written
const records = vi.hoisted(() => [] as string[]);
vi.mock('./libraryStore', async (o) => ({ ...(await o<typeof import('./libraryStore')>()), scheduleSongRecordWrite: (id: string) => { records.push(id); } }));
/** The song at a beat, `ms` of wall time later (by default the time it takes to play there). */
function at(beat: number, ms?: number) {
  const sec = beat / 2;
  clock.wall += ms ?? Math.max(0, (sec - clock.heard) * 1000);
  clock.heard = sec; clock.head = sec;
}
const moving = () => clock.moving;
const RED: Rgb = [1, 0, 0], BLUE: Rgb = [0, 0, 1], GREEN: Rgb = [0, 1, 0];

let g: ParameterGroup;
const keysNow = () => colorKeys(g).map((k) => [k.beat, ...k.rgb]);
const setKeys = (r: KfPoint[], gr: KfPoint[], b: KfPoint[]) => { colorLanes(g).forEach((t, i) => { t.keys = [r, gr, b][i].map((k) => [...k] as KfPoint); }); refreshKeyframes(); };

beforeEach(() => {
  vi.spyOn(performance, 'now').mockImplementation(() => clock.wall);
  Object.assign(clock, { heard: 0, head: 0, wall: 1000, moving: false });
  allSongData().clear(); setActiveSong(null);
  const d = songDataFor('song_a');
  d.kfTracks = []; d.paramGroups = []; d.kfGroups = [];
  d.analysis = { beatDur: 0.5, dur: 60, totalBeats: 120, beats: [], downbeats: [], sections: [] } as unknown as Analysis;
  setActiveSong('song_a');
  useApp.setState({ kfSnap: true, kfMenu: null });
  useTransport.setState({ playing: false, loopOn: false, loopA: null, loopB: null });
  useColorRec.setState({ on: false });
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.color = null;
  g = addColorParameter()!;
});
afterEach(() => { releaseColor(); vi.restoreAllMocks(); });

describe('with the song stopped', () => {
  it('a press sets a color key at the playhead, the drag changes it, the release selects it: one undo step', () => {
    at(8);
    const depth = undoDepth();
    expect(pressColor(g.id, RED, moving)).toBe(true);
    moveColor([0.5, 0.5, 0]);
    moveColor(BLUE);
    expect(keysNow()).toEqual([[8, 0, 0, 1]]);
    releaseColor();
    expect(undoDepth()).toBe(depth + 1);
    expect([...kfUi.multi].map((k) => k[0])).toEqual([8, 8, 8]);
    expect(handOn()).toBeNull();
  });

  it('the next press then changes that same key, though the playhead has moved on', () => {
    at(8); pressColor(g.id, RED, moving); releaseColor();
    at(20); pressColor(g.id, BLUE, moving); releaseColor();
    expect(keysNow()).toEqual([[8, 0, 0, 1]]);
  });

  it('a red key selected on its own lane is its color key: the picker changes all three', () => {
    setKeys([[4, 1]], [[4, 0]], [[4, 0]]);
    kfUi.keySel = { trId: colorLanes(g)[0].id, i: 0, key: colorLanes(g)[0].keys[0] };
    at(30); pressColor(g.id, GREEN, moving); releaseColor();
    expect(keysNow()).toEqual([[4, 0, 1, 0]]);
  });

  it('is a held gesture: edits, saves and FOLLOW wait for it, and Ctrl+Z takes it back', () => {
    at(8);
    const depth = undoDepth();
    pressColor(g.id, RED, moving);
    expect(kfGestureHeld()).toBe(true);
    expect(followHeld()).toBe(true);
    expect(cancelColor()).toBe(true);
    expect(kfGestureHeld()).toBe(false);
    expect(keysNow()).toEqual([]);
    expect(undoDepth()).toBe(depth);
    moveColor(BLUE); releaseColor();                                    // (the pointer is still down: nothing more is written)
    expect(keysNow()).toEqual([]);
  });

  it('a song switch lets go of it and keeps what was picked', () => {
    at(8); pressColor(g.id, RED, moving);
    const lanes = colorLanes(g);
    setActiveSong('song_b');
    expect(kfUi.color).toBeNull();
    expect(lanes.map((t) => t.keys.map((k) => k[1]))).toEqual([[1], [0], [0]]);
    moveColor(BLUE);
    expect(lanes[2].keys[0][1]).toBe(0);
  });

  it('play started under the hand: the drag goes on with the key it began on', () => {
    at(8); pressColor(g.id, RED, moving);
    clock.moving = true; at(9); frameColor(); moveColor(BLUE); at(10); frameColor();
    releaseColor();
    expect(keysNow()).toEqual([[8, 0, 0, 1]]);
  });
});

describe('while it plays, REC off', () => {
  it('a drag writes nothing and takes no step — a selected color key included', () => {
    setKeys([[4, 1]], [[4, 0]], [[4, 0]]);
    selectKeys(colorKeys(g)[0].keys as KfPoint[]);
    clock.moving = true; at(6);
    const depth = undoDepth();
    pressColor(g.id, BLUE, moving); at(7); frameColor(); moveColor(GREEN); releaseColor();
    expect(keysNow()).toEqual([[4, 1, 0, 0]]);
    expect(undoDepth()).toBe(depth);
  });
});

describe('while it plays, REC on', () => {
  beforeEach(() => { useColorRec.setState({ on: true }); clock.moving = true; });

  it('records the color at the playhead, frame by frame, and plays it at once', () => {
    at(4);
    const depth = undoDepth();
    pressColor(g.id, RED, moving);
    at(4.5); frameColor();
    expect(colorAt(g, 4.5)).toEqual([1, 0, 0]);
    moveColor(BLUE);
    expect(colorAt(g, 4.5)).toEqual([0, 0, 1]);
    at(8); frameColor();
    releaseColor();
    expect(colorAt(g, 4.2)[0]).toBeGreaterThan(0);
    expect(colorAt(g, 8)).toEqual([0, 0, 1]);
    expect(undoDepth()).toBe(depth + 1);
    expect(kfUi.multi.size).toBe(0);
    undo(); g = E.paramGroups[0];
    expect(keysNow()).toEqual([]);
  });

  it('routes send the color under the hand, never the old one the playhead has just come to', () => {
    const dense = Array.from({ length: 400 }, (_, i) => [i / 20, i % 2] as KfPoint);
    setKeys(dense, dense, dense);
    const [r, , b] = colorLanes(g);
    at(4); pressColor(g.id, RED, moving);
    for (let f = 0; f < 60; f++) {
      at(4 + f / 30);                                                  // (a send comes before the frame's own sample, or between two frames)
      expect([trackValueAt(r, clock.head), trackValueAt(b, clock.head + 0.01)]).toEqual([1, 0]);
      frameColor();
    }
    moveColor(BLUE);
    expect([trackValueAt(r, clock.head), trackValueAt(b, clock.head)]).toEqual([0, 1]);
    releaseColor();
    expect(trackValueAt(r, 9)).toBe(sampleKeys(r.keys, 18, r.smooth));  // (let go: the keys again)
  });

  it.each([['Ctrl+Z', () => { cancelColor(); }], ['a song switch', () => { setActiveSong('song_b'); setActiveSong('song_a'); }], ['the song stopped', () => { clock.moving = false; frameColor(); }]])('%s ends that too: the lanes play their keys', (_n, end) => {
    setKeys([[0, 0.5]], [[0, 0.5]], [[0, 0.5]]);
    at(4); pressColor(g.id, RED, moving); at(5); frameColor();
    end();
    expect(trackValueAt(colorLanes(g)[0], 0.5)).toBe(0.5);
  });

  it('a loop going round is recorded from its IN to its OUT', () => {
    useTransport.setState({ playing: true, loopOn: true, loopA: 8, loopB: 16 });      // (beats 16 – 32)
    setKeys([[0, 0, 'stepped'], [16, 0, 'stepped'], [16, 1, 'stepped']], [[0, 0]], [[0, 0]]);
    at(30); pressColor(g.id, BLUE, moving);
    at(31.98); frameColor();
    at(32.024); frameColor();                                          // (a frame sees the playhead past the OUT before it goes round)
    at(16.04, 16); frameColor();
    at(20); frameColor(); releaseColor();
    expect(colorAt(g, 16.01)).toEqual([0, 0, 1]);
    expect(colorAt(g, 31.99)).toEqual([0, 0, 1]);
    expect(colorAt(g, 32.001)).toEqual([1, 0, 0]);
    expect(colorAt(g, 15.99)).toEqual([0, 0, 0]);
  });

  it('the clock\'s own jitter inside a very short loop is not the loop going round', () => {
    useTransport.setState({ playing: true, loopOn: true, loopA: 8, loopB: 8.2 });     // (beats 16 – 16.4)
    at(16.2); pressColor(g.id, BLUE, moving);
    at(16.3); frameColor(); at(16.28, 16); frameColor(); at(16.34); frameColor(); releaseColor();
    expect(keysNow().map((k) => k[0])).toEqual([16.2, 16.34]);
  });

  it('a song switch saves the song it was made in', () => {
    useApp.setState({ songs: [{ id: 'song_a' }, { id: 'song_b' }] as never });
    at(4); pressColor(g.id, RED, moving); at(8); frameColor();
    records.length = 0;
    setActiveSong('song_b');
    expect(records).toContain('song_a');
  });

  it('FOLLOW goes on turning the page under it; the edit keys still wait', () => {
    at(4); pressColor(g.id, RED, moving);
    expect(kfGestureHeld()).toBe(true);
    expect(followHeld()).toBe(false);
  });

  it('a held color with the hand still is two keys, however long', () => {
    at(4); pressColor(g.id, RED, moving);
    for (let b = 4; b <= 40; b += 0.05) { at(b); frameColor(); }
    releaseColor();
    expect(colorKeys(g)).toHaveLength(2);
  });

  it('the song stopped under the hand: the take ends there and nothing more is written until the next press', () => {
    at(4); pressColor(g.id, RED, moving);
    at(6); frameColor();
    clock.moving = false; frameColor();
    moveColor(BLUE); at(9); frameColor();
    expect(kfUi.color).toBeNull();
    releaseColor();
    expect(keysNow()).toEqual([[4, 1, 0, 0], [6, 1, 0, 0]]);
    pressColor(g.id, BLUE, moving); releaseColor();
    expect(keysNow().at(-1)).toEqual([9, 0, 0, 1]);
  });

  it('a seek forward under the hand starts a new pass: the keys it jumped over stay', () => {
    setKeys([[20, 0.5]], [[20, 0.5]], [[20, 0.5]]);
    at(4); pressColor(g.id, RED, moving);
    at(6); frameColor();
    at(30, 16); frameColor();                                          // 24 beats in 16 ms
    at(32); frameColor();
    releaseColor();
    expect(keysNow()).toContainEqual([20, 0.5, 0.5, 0.5]);
    expect(colorAt(g, 5)).toEqual([1, 0, 0]);
    expect(colorAt(g, 31)).toEqual([1, 0, 0]);
  });

  it('a stutter — a frame that comes late — is not a seek: the take goes on through it', () => {
    setKeys([[20, 0.5]], [[20, 0.5]], [[20, 0.5]]);
    at(4); pressColor(g.id, RED, moving);
    at(24); frameColor();                                              // (ten seconds with no frame: the window was covered)
    releaseColor();
    expect(colorKeys(g).some((k) => k.beat === 20)).toBe(false);
  });

  it('REC turned off under the hand ends the take', () => {
    at(4); pressColor(g.id, RED, moving); at(6); frameColor();
    useColorRec.setState({ on: false }); at(8); frameColor();
    releaseColor();
    expect(keysNow().map((k) => k[0])).toEqual([4, 6]);
  });

  it('Ctrl+Z under the hand takes the whole take back', () => {
    setKeys([[5, 0.5]], [[5, 0.5]], [[5, 0.5]]);
    const depth = undoDepth();
    at(4); pressColor(g.id, RED, moving); at(8); frameColor();
    expect(cancelColor()).toBe(true);
    expect(keysNow()).toEqual([[5, 0.5, 0.5, 0.5]]);
    expect(undoDepth()).toBe(depth);
  });

  it('a song switch keeps the take in the song it was made in', () => {
    at(4); pressColor(g.id, RED, moving); at(8); frameColor();
    const lanes = colorLanes(g);
    setActiveSong('song_b');
    at(1); frameColor(); moveColor(BLUE); releaseColor();
    expect(lanes[0].keys.map((k) => [k[0], k[1]])).toEqual([[4, 1], [8, 1]]);
    expect(lanes[2].keys.every((k) => k[1] === 0)).toBe(true);
  });

  it('alpha records on its own lane alone', () => {
    at(4); pressColor(g.id, [0.5], moving, true); at(6); frameColor(); releaseColor();
    const a = E.kfTracks.find((t) => t.id === g.components[3].scalarTrackId)!;
    expect(a.keys.map((k) => [k[0], k[1]])).toEqual([[4, 0.5], [6, 0.5]]);
    expect(keysNow()).toEqual([]);
  });
});

describe('typed colors and KEY', () => {
  it('a typed color sets the selected color key — while it plays too: it was asked for by name', () => {
    setKeys([[4, 1]], [[4, 0]], [[4, 0]]);
    selectKeys(colorKeys(g)[0].keys as KfPoint[]);
    clock.moving = true; at(6);
    typeColor(g.id, BLUE);
    expect(keysNow()).toEqual([[4, 0, 0, 1]]);
  });

  it('KEY keys the color playing at the playhead, and selects it', () => {
    setKeys([[0, 1, 'linear'], [8, 0]], [[0, 0, 'linear'], [8, 1]], [[0, 0], [8, 0]]);
    at(4); keyColorHere(g.id);
    expect(keysNow()[1]).toEqual([4, 0.5, 0.5, 0]);
    expect(colorPicked(g).map((k) => k.beat)).toEqual([4]);
  });

  it('KEY with a half-keyed beat selected keys the channels it lacks, wherever the playhead is', () => {
    setKeys([[0, 1], [4, 0.5], [8, 0]], [[0, 0], [8, 1]], [[0, 0], [8, 0]]);
    selectKeys([colorLanes(g)[0].keys[1]]);
    at(20); keyColorHere(g.id);
    expect(colorKeys(g).map((k) => [k.beat, k.full])).toEqual([[0, true], [4, true], [8, true]]);
  });
});

describe('F, and what a selection costs', () => {
  it('at the playhead it is, a half-keyed beat selected or not', () => {
    setKeys([[0, 1], [4, 0.5], [8, 0]], [[0, 0], [8, 1]], [[0, 0], [8, 0]]);
    selectKeys([colorLanes(g)[0].keys[1]]);
    at(6); keyColorHere(g.id, true);
    expect(colorKeys(g).map((k) => [k.beat, k.full])).toEqual([[0, true], [4, false], [6, true], [8, true]]);
  });

  it('the selected color keys are read again only when the keys or the selection changed', () => {
    setKeys([[4, 1], [8, 0]], [[4, 0], [8, 1]], [[4, 0], [8, 0]]);
    selectKeys(colorKeys(g).flatMap((k) => k.keys) as KfPoint[]);
    const was = colorPicked(g);
    expect(colorPicked(g)).toBe(was);
    colorLanes(g)[1].keys[0][1] = 0.5;                                 // (a drag on a lane writes into the key, with no edit until it lets go)
    expect(colorShown(g)).toEqual([1, 0.5, 0]);
    selectKeys(colorKeys(g)[1].keys as KfPoint[]);
    expect(colorPicked(g).map((k) => k.beat)).toEqual([8]);
    colorLanes(g).forEach((t) => { t.keys = t.keys.slice(0, 1); });
    expect(colorPicked(g)).toEqual([]);
  });

  it('alpha shows the side of a cut it would change', () => {
    const a = E.kfTracks.find((t) => t.id === g.components[3].scalarTrackId)!;
    a.keys = [[4, 0.2], [4, 0.9]];
    setKeys([[4, 1]], [[4, 0]], [[4, 0]]);
    selectKeys(colorKeys(g)[0].keys as KfPoint[]);
    expect(alphaShown(g)).toBe(0.9);
  });
});

describe('the color the picker shows', () => {
  it('the hand\'s, else the selected color key\'s, else the one at the playhead', () => {
    setKeys([[0, 1, 'stepped'], [8, 0]], [[0, 0, 'stepped'], [8, 1]], [[0, 0], [8, 0]]);
    at(2);
    expect(colorShown(g)).toEqual([1, 0, 0]);
    selectKeys(colorKeys(g)[1].keys as KfPoint[]);
    expect(colorShown(g)).toEqual([0, 1, 0]);
    pressColor(g.id, BLUE, moving);
    expect(colorShown(g)).toEqual([0, 0, 1]);
  });
});

describe('refused', () => {
  it('a strip turned off, or a LOCKED group: a press takes nothing', () => {
    patchGroup(g.id, { colorStrip: undefined }, false);
    expect(pressColor(g.id, RED, moving)).toBe(false);
    expect(kfUi.color).toBeNull();
  });
  it('an undo with nothing held has nothing to take back here', () => {
    expect(cancelColor()).toBe(false);
    expect(cancelKfGestures()).toBe(false);
  });
});
