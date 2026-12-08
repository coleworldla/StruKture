import { beforeEach, describe, expect, it } from 'vitest';
import { kfB2x, kfClamp, kfGeom, kfGeomFor, kfHit, kfScrollRows, kfSetZoom, kfUi, kfX2b, keysInRect, trackOfKey, type KfGeom } from './drawKf';
import { groupLanes, patchGroup } from './parameterGroups';
import { addKeyAtPlayhead, copyKeys, cutKeys, deleteKeys, hasClipKeys, pasteKeysAt, snapKeyBeat, bakeFromAnalysis } from './keyframes';
import { undo } from './notes';
import { E, setActiveSong, songDataFor } from './state';
import { useApp } from '@/store/app';
import type { Analysis } from './analysis';
import { applyTempoMap } from './tempoMap';

function fakeAnalysis(): Analysis {
  const n = 600;
  const flat = new Float32Array(n).fill(0.5);
  const C = { full: flat, low: flat, bass: flat, mid: flat, high: flat, pitch: flat, energy: flat, brightness: flat, vocal: flat, density: flat };
  return { dur: 20, sr: 44100, C, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: new Float32Array(n), bpm: 120, beatDur: 0.5, beats: [0], downbeats: [0], events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [], totalBeats: 40 } as Analysis;
}

// a 400 × 216 canvas with a 16 px ruler: two lanes of 100 px. Built from the live rows, like the panel does.
let g: KfGeom;

beforeEach(() => {
  const i = useApp.getState().addSong({ name: 'K', dur: 20, bpm: 120, nEv: 0, source: '' });
  const song = useApp.getState().songs[i];
  const d = songDataFor(song.id);
  d.analysis = fakeAnalysis();
  d.kfTracks = [
    { id: 'kt1', name: 'A', addr: '', color: '#fff', smooth: true, keys: [[0, 0], [20, 1], [40, 0]] },
    { id: 'kt2', name: 'B', addr: '', color: '#fff', smooth: true, keys: [[10, 0.5]] },
  ];
  setActiveSong(song.id);
  kfUi.multi = new Set();
  kfUi.keySel = null;
  g = kfGeomFor(400, 216, 16);
});

describe('keyframe editor view', () => {
  it('maps beats to pixels under zoom and pan, clamping the offset to the song', () => {
    E.kfZoom = 1; E.kfOff = 0;
    expect(kfB2x(20, g)).toBe(200);                                  // 40 beats over 400 px
    expect(kfX2b(300, g)).toBe(30);
    kfSetZoom(2, 20, 200, g);                                         // zoom ×2 keeping beat 20 under x=200
    expect(E.kfZoom).toBe(2);
    expect(kfB2x(20, g)).toBeCloseTo(200);
    expect(kfX2b(0, g)).toBeCloseTo(10);                              // left edge now beat 10
    E.kfOff = 999; kfClamp();
    expect(E.kfOff).toBe(20);                                         // cannot scroll past the end
    kfSetZoom(0.2, undefined, undefined, g);
    expect(E.kfZoom).toBe(1);                                         // never below ×1
    expect(E.kfOff).toBe(0);
  });

  it('F adds a key at the playhead at the track value, snaps, and never duplicates', () => {
    const tr = E.kfTracks[0];
    const r = addKeyAtPlayhead(tr, 5.13, true);                        // 10.26 beats → 10.5 snapped
    expect(r?.added).toBe(true);
    expect(r?.key[0]).toBe(10.5);
    expect(r?.key[1]).toBeCloseTo(0.5, 1);                             // on the ramp 0 → 1 over 20 beats
    // (ONE key ON the smooth curve, the two halves in the shapes that best keep it — 0.23.1)
    expect(tr.keys[r!.index]).toBe(r!.key);
    expect(tr.keys.map((k) => k[0])).toEqual([0, 10.5, 20, 40]);
    const again = addKeyAtPlayhead(tr, 5.2, true);
    expect(again?.added).toBe(false);                                  // existing key within a tenth of a beat is selected instead
    expect(tr.keys).toHaveLength(4);
    const empty = E.kfTracks[1];
    empty.keys = [];
    expect(addKeyAtPlayhead(empty, 1, false)?.key).toEqual([2, 0.5, 'smooth']);  // empty track → 0.5, with the lane's default spelled out
    expect(undo()).toBe(true);
    expect(E.kfTracks[1].keys).toEqual([]);
  });

  it('marquee picks keys across tracks by their canvas position; Delete removes the selection', () => {
    E.kfZoom = 1; E.kfOff = 0;
    // keys: A@0 (x0,y bottom), A@20 (x200, top), A@40 (x400, bottom); B@10 (x100, mid of row 2)
    const picked = keysInRect(90, 16, 210, 216, g);
    expect(picked.map((k) => k[0])).toEqual([20, 10]);
    expect(trackOfKey(picked[1])?.id).toBe('kt2');
    kfUi.multi = new Set(picked);
    expect(deleteKeys(kfUi.multi)).toBe(2);
    expect(E.kfTracks[0].keys.map((k) => k[0])).toEqual([0, 40]);
    expect(E.kfTracks[1].keys).toEqual([]);
    expect(undo()).toBe(true);
    expect(E.kfTracks[0].keys).toHaveLength(3);
    expect(E.kfTracks[1].keys).toHaveLength(1);
  });
});


describe('keyframe clipboard', () => {
  it('copies selected keys and pastes them at the playhead on the selected track, replacing keys at the same beat', () => {
    const [a, b] = E.kfTracks;
    kfUi.multi = new Set([a.keys[0], a.keys[1]]); // beats 0 and 20
    expect(copyKeys([...kfUi.multi])).toBe(2);
    expect(hasClipKeys()).toBe(true);
    const pasted = pasteKeysAt(10, b, false);
    expect(pasted.length).toBe(2);
    expect(b.keys.map((k) => k[0])).toEqual([10, 30]); // B's own key at 10 was replaced
    expect(b.keys.map((k) => k[1])).toEqual([0, 1]);
    expect(a.keys.length).toBe(3);
    undo();
    expect(E.kfTracks[1].keys.map((k) => k[0])).toEqual([10]);
  });

  it('pastes a multi-track copy back onto the tracks it came from, shifted, and snaps when asked', () => {
    const [a, b] = E.kfTracks;
    copyKeys([a.keys[1], b.keys[0]]); // A@20, B@10 → origin 10
    const pasted = pasteKeysAt(15.3, a, true); // snapped to 15.5 → delta 5.5
    expect(pasted.length).toBe(2);
    expect(b.keys.map((k) => k[0])).toEqual([10, 15.5]);
    expect(a.keys.map((k) => k[0])).toEqual([0, 20, 25.5, 40]);
  });

  it('cut copies then removes, and a whole track can be copied when nothing is selected', () => {
    const [a, b] = E.kfTracks;
    expect(cutKeys([a.keys[1]])).toBe(1);
    expect(a.keys.map((k) => k[0])).toEqual([0, 40]);
    expect(copyKeys([], b)).toBe(1);
    const pasted = pasteKeysAt(2, a, false);
    expect(pasted.length).toBe(1);
    expect(a.keys.map((k) => k[0])).toEqual([0, 2, 40]);
    expect(pasteKeysAt(5, undefined, false).length).toBe(1); // no target: falls back to the source track (B)
    expect(b.keys.map((k) => k[0])).toEqual([5, 10]);
  });
});


describe('keyframes with a re-anchored beat grid', () => {
  const anchorGrid = () => applyTempoMap(E.A!, [{ start: 0, bpm: 120, anchor: 0 }, { start: 10.2, bpm: 120, anchor: 10.2 }]);

  it('places playhead keys and editor snap positions on the marker half-beats', () => {
    anchorGrid();
    const tr = E.kfTracks[1]; tr.keys = [];
    expect(snapKeyBeat(20.58)).toBeCloseTo(20.4);
    expect(snapKeyBeat(20.72)).toBeCloseTo(20.9);
    expect(snapKeyBeat(20.58, false)).toBeCloseTo(20.58);
    expect(addKeyAtPlayhead(tr, 10.29, true)?.key[0]).toBeCloseTo(20.4);
    expect(addKeyAtPlayhead(tr, 10.36, true)?.key[0]).toBeCloseTo(20.9);
    expect(addKeyAtPlayhead(tr, 10.34, true)?.added).toBe(false);
  });

  it('snaps a clipboard origin while preserving authored key spacing across a marker', () => {
    anchorGrid();
    const [source, target] = E.kfTracks;
    source.keys = [[0, 0], [1.3, 1]]; target.keys = [];
    copyKeys(source.keys);
    const pasted = pasteKeysAt(20.55, target, true);
    expect(pasted.map((key) => key[0])).toEqual([20.4, 21.7]);
    expect(pasted[1][0] - pasted[0][0]).toBeCloseTo(1.3);
  });

  it('bakes analysis on every second local beat after the marker', () => {
    anchorGrid();
    const tr = E.kfTracks[0];
    bakeFromAnalysis(tr, 'ENERGY');
    expect(tr.keys.some((key) => Math.abs(key[0] - 20.4) < 1e-6)).toBe(true);
    expect(tr.keys.some((key) => Math.abs(key[0] - 22.4) < 1e-6)).toBe(true);
    expect(tr.keys.some((key) => Math.abs(key[0] - 22) < 1e-6)).toBe(false);
  });
});

describe('grouped rows: one projection for drawing, hit testing, selection and scrolling', () => {
  const canvas = (w: number, h: number) => ({ getBoundingClientRect: () => ({ width: w, height: h, left: 0, top: 0 }) }) as unknown as HTMLCanvasElement;

  it('with no groups the lanes split the panel exactly as they always did', () => {
    expect(g.rows.map((r) => [r.kind, r.top, r.h])).toEqual([['track', 16, 100], ['track', 116, 100]]);
    expect(g.scrollMax).toBe(0);
    expect(keysInRect(90, 16, 210, 216, g).map((k) => k[0])).toEqual([20, 10]);
  });

  it('a header row is not a lane: a hit lands on the component under the pointer, by that row\'s own place and height', () => {
    E.kfTracks.push({ id: 'kt3', name: 'C', addr: '', color: '#fff', smooth: true, keys: [[30, 0.25]] });
    groupLanes({ kind: 'vec2', label: 'Card position', trackIds: ['kt3', 'kt1'], labels: ['X', 'Y'] });
    const c = canvas(400, 400);
    const geom = kfGeom(c)!;                                                  // the panel's own ruler height, whatever the BPM strip adds
    expect(geom.rows.map((r) => (r.kind === 'group' ? 'G' : r.kind === 'track' ? r.track.id : r.folder.id))).toEqual(['G', 'kt3', 'kt1', 'kt2']);   // the header sits where its first lane was, its lanes follow in component order
    const header = geom.rows[0];
    expect(header.h).toBe(22);
    expect(kfHit(200, header.top + 5, c)).toBeNull();
    const lane = geom.rows[2];                                                // kt1: keys at beats 0, 20, 40
    const keyX = kfB2x(20, geom), keyY = lane.top + 6;                        // value 1 sits 6 px under the row top
    const hit = kfHit(keyX, keyY + 2, c)!;
    expect([hit.tr.id, hit.bi, hit.y0, hit.rowH]).toEqual(['kt1', 1, lane.top, lane.h]);
    expect(kfHit(keyX, geom.rows[3].top + 40, c)!.tr.id).toBe('kt2');
    expect(kfHit(1, 100000, c)).toBeNull();                                   // under the last row
  });

  it('a collapsed parameter keeps its lanes out of the marquee until it is opened', () => {
    const grp = groupLanes({ kind: 'vec2', label: 'P', trackIds: ['kt1', 'kt2'] })!;
    expect(keysInRect(0, 0, 400, 400, kfGeomFor(400, 216, 16))).toHaveLength(4);
    patchGroup(grp.id, { collapsed: true }, false);
    const collapsed = kfGeomFor(400, 216, 16);
    expect(collapsed.rows.map((r) => r.kind)).toEqual(['group']);
    expect(collapsed.rows[0].h).toBe(200);                                     // a collapsed header is a full row: it draws its lanes overlaid
    expect(keysInRect(0, 0, 400, 400, collapsed)).toEqual([]);
  });

  it('rows never go under their minimum height: past that the list scrolls, clamped to its range', () => {
    for (let i = 0; i < 10; i++) E.kfTracks.push({ id: 'x' + i, name: 'L' + i, addr: '', color: '#fff', smooth: true, keys: [] });
    const many = kfGeomFor(400, 216, 16);
    expect(many.rows).toHaveLength(12);
    expect(many.rowH).toBe(46);
    expect(many.scrollMax).toBe(12 * 46 - 200);
    E.kfScrollY = 99999;
    expect(kfGeomFor(400, 216, 16).scrollY).toBe(many.scrollMax);
    E.kfScrollY = 46;
    const scrolled = kfGeomFor(400, 216, 16);
    expect(scrolled.rows[1].top).toBe(16);                                     // the second lane is now the first one under the ruler
    expect(kfScrollRows(10)).toBe(false);                                      // no canvas attached in a test: nothing to scroll
    E.kfScrollY = 0;
  });
});
