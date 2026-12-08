import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { beginMoveDrag, cancelMoveDrag, registerMoveDropTarget, useMoveDrag, type MoveDropTarget } from './moveDrag';
import { MoveDragOverlay } from './MoveDragOverlay';
import { captureMove } from '@/engine/movesLibrary';
import { prepareMoveForSong } from '@/engine/reuseLibraryActions';
import { allSongData, E, setActiveSong, songDataFor, type KfTrack } from '@/engine/state';
import { useApp } from '@/store/app';
import { clearHistory, undo, undoDepth } from '@/engine/notes';
import type { SavedMove } from '@/engine/reuseTypes';
import { getMovePreset } from '@/engine/movePresets';
import { useKfMoveDropTarget } from '@/panels/kfMoveDrop';
import * as drawKf from '@/engine/drawKf';

let root: Root, host: HTMLDivElement, dest: HTMLDivElement, unregister: () => void, move: SavedMove, songId: string;
const lane = (id: string): KfTrack => ({ id, name: id, addr: '', color: '#fff', smooth: false, keys: [[0, 0.4], [80, 0.4]] });
const event = (name: string, x: number, y = 30) => new MouseEvent(name, { clientX: x, clientY: y, bubbles: true, cancelable: true, button: 0 });
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); allSongData().clear(); clearHistory();
  useApp.setState({ songs: [], activeSong: 0, kfSnap: false });
  const i = useApp.getState().addSong({ name: 'Drag', dur: 40, bpm: 120, nEv: 0, source: '' }); songId = useApp.getState().songs[i].id;
  const d = songDataFor(songId); d.kfTracks = [lane('a')]; d.analysis = { dur: 40, beatDur: 0.5, totalBeats: 80, beats: [], downbeats: [], sections: [] } as never; setActiveSong(songId);
  const source = lane('a'); source.keys = [[0, 0.1], [4, 0.9]];
  const clip = captureMove({ songId, songEnd: 80, tracks: [source], groups: [] }, { kind: 'range', from: 0, to: 4, trackIds: ['a'] }); if ('refused' in clip) throw new Error(clip.refused);
  move = { id: 'm', version: 1, name: 'Saved phrase', createdAt: 1, updatedAt: 1, clip };
  host = document.createElement('div'); dest = document.createElement('div'); document.body.append(host, dest); root = createRoot(host);
  vi.spyOn(dest, 'getBoundingClientRect').mockReturnValue({ left: 20, top: 0, right: 400, bottom: 100, width: 380, height: 100 } as DOMRect);
  const target: MoveDropTarget = { el: () => dest, prepare: (m) => prepareMoveForSong(songId, m, { kind: 'playhead', beat: 16 }), leave: () => {} };
  unregister = registerMoveDropTarget(target);
  act(() => root.render(<MoveDragOverlay />));
});
afterEach(() => { act(() => { cancelMoveDrag(); useMoveDrag.setState({ pending: null }); root.unmount(); }); unregister(); host.remove(); dest.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
function start() { act(() => beginMoveDrag(move, { button: 0, clientX: 0, clientY: 30, currentTarget: host })); }
function dispatch(name: string, x: number) { act(() => window.dispatchEvent(event(name, x))); }
function CanvasTarget() { const ref = useRef<HTMLCanvasElement>(null); useKfMoveDropTarget(ref); return <canvas ref={ref} />; }
function actualCanvasTarget() {
  unregister();
  act(() => root.render(<><CanvasTarget /><MoveDragOverlay /></>));
  vi.spyOn(host.querySelector('canvas')!, 'getBoundingClientRect').mockReturnValue({ left: 20, top: 0, right: 400, bottom: 100, width: 380, height: 100 } as DOMRect);
  vi.spyOn(drawKf, 'kfHit').mockReturnValue({ tr: E.kfTracks[0], ri: 0, bi: 0, y0: 0, rowH: 100, g: {} } as drawKf.KfHit);
  vi.spyOn(drawKf, 'kfX2b').mockReturnValue(16);
}
describe('saved move drag preview', () => {
  it('carries a detached role map through the actual canvas drop, with one undo and unchanged preset', () => {
    const preset = getMovePreset('builtin:move:circle-look')!.move, original = JSON.stringify(preset);
    E.kfTracks = preset.clip.lanes.map((_, i) => lane(`custom-${i}`)); songDataFor(songId).kfTracks = E.kfTracks;
    actualCanvasTarget();
    const trackMap = Object.fromEntries(preset.clip.lanes.map((l, i) => [l.id, `custom-${i}`]));
    const expected = { ...trackMap }, before = JSON.stringify(E.kfTracks);
    act(() => beginMoveDrag(preset, { button: 0, clientX: 0, clientY: 30, currentTarget: host }, trackMap));
    trackMap[preset.clip.lanes[0].id] = 'changed-after-pointerdown';
    dispatch('pointermove', 40); dispatch('pointerup', 40);
    const prepared = useMoveDrag.getState().pending!;
    expect(prepared.plan.trackMap).toEqual(expected); expect(prepared.plan.placement.trackMap).toEqual(expected);
    expect(prepared.plan.unplaced).toEqual([]); expect(prepared.plan.writes).toHaveLength(3);
    expect(JSON.stringify(E.kfTracks)).toBe(before); expect(undoDepth()).toBe(0);
    const apply = [...document.body.querySelectorAll('button')].find(b => b.textContent === 'PLACE MOVE')!;
    act(() => { apply.dispatchEvent(event('pointerdown', 40)); apply.click(); });
    expect(undoDepth()).toBe(1); expect(JSON.stringify(E.kfTracks)).not.toBe(before);
    act(() => { undo(); }); expect(JSON.stringify(E.kfTracks)).toBe(before);
    expect(JSON.stringify(preset)).toBe(original);
  });
  it('keeps scalar drops targeted at the hovered lane even if a source map was supplied', () => {
    E.kfTracks.push(lane('other')); actualCanvasTarget();
    act(() => beginMoveDrag(move, { button: 0, clientX: 0, clientY: 30, currentTarget: host }, { [move.clip.lanes[0].id]: 'other' }));
    dispatch('pointermove', 40); dispatch('pointerup', 40);
    const prepared = useMoveDrag.getState().pending!;
    expect(prepared.plan.trackMap).toEqual({ [move.clip.lanes[0].id]: 'a' });
    expect(prepared.plan.writes.map(w => w.id)).toEqual(['a']); expect(undoDepth()).toBe(0);
  });
  it('a click under the threshold does not create a placement', () => {
    start(); dispatch('pointermove', 2); dispatch('pointerup', 2);
    expect(useMoveDrag.getState().pending).toBeNull(); expect(undoDepth()).toBe(0);
  });
  it('release opens a cost preview and only PLACE MOVE creates one undo step', () => {
    start(); dispatch('pointermove', 40); expect(document.body.textContent).toContain('Saved phrase'); dispatch('pointerup', 40);
    expect(undoDepth()).toBe(0); expect(document.body.textContent).toContain('EXPORT COST');
    const apply = [...document.body.querySelectorAll('button')].find((b) => b.textContent === 'PLACE MOVE')!;
    act(() => { apply.dispatchEvent(event('pointerdown', 40)); apply.click(); }); expect(undoDepth()).toBe(1); expect(useMoveDrag.getState().pending).toBeNull();
  });
  it('Escape and song switches cancel without mutation', () => {
    const before = JSON.stringify(E.kfTracks);
    start(); dispatch('pointermove', 40);
    act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    expect(useMoveDrag.getState().move).toBeNull(); expect(JSON.stringify(E.kfTracks)).toBe(before);
    start(); dispatch('pointermove', 40); act(() => setActiveSong(null));
    expect(useMoveDrag.getState().move).toBeNull(); expect(useMoveDrag.getState().pending).toBeNull(); expect(undoDepth()).toBe(0);
  });
});
