/**
 * 0.25.0 wave 3 — PREVIEW EXPORT in the KEYFRAMES right-click dialog: LANE › 'Preview export…' opens KfPreviewBody on that
 * lane and starts a run of the export preview for the active song; PARAMETER › 'Preview export…' covers every component
 * in one run. '‹ back' returns to the dialog it came from; the RANGE dialog has no PREVIEW EXPORT (it previews lanes).
 * The bakes are stubbed (lightactPreview.runLanePreviews) — what is asked of them is what is checked.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/engine/lightactPreview', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/engine/lightactPreview')>();
  return { ...real, runLanePreviews: vi.fn() };
});

import { KfMenu } from './KfMenus';
import { cancelPreview, useKfPreview } from '@/engine/kfPreview';
import { runLanePreviews } from '@/engine/lightactPreview';
import { useLightAct } from '@/engine/lightactStore';
import { useMoods } from '@/engine/moods';
import { useRouting } from '@/engine/routing';
import { E, setActiveSong, songDataFor, type KfTrack, type ParameterGroup } from '@/engine/state';
import { kfUi } from '@/engine/drawKf';
import { refreshKeyframes } from '@/engine/keyframes';
import { useApp, type KfMenuState } from '@/store/app';
import type { Analysis } from '@/engine/analysis';

const lane = (id: string, name: string, keys: KfTrack['keys']): KfTrack => ({ id, name, addr: '', color: '#fff', smooth: true, keys });
const RGB: ParameterGroup = {
  id: 'rgb', label: 'COLOUR', kind: 'vec3', linkKeyEdits: false,
  components: [
    { id: 'cr', label: 'R', scalarTrackId: 'x', units: '', authoredRange: [0, 1], constantValue: 0 },
    { id: 'cg', label: 'G', scalarTrackId: 'y', units: '', authoredRange: [0, 1], constantValue: 0 },
    { id: 'cb', label: 'B', scalarTrackId: 'z', units: '', authoredRange: [0, 1], constantValue: 0 },
  ],
};
function analysis(): Analysis {
  const f = new Float32Array(10).fill(0.5);
  return {
    dur: 400, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 800, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [{ name: 'VERSE', start: 0, end: 200, e: 0.5, color: '#fff' }, { name: 'CHORUS', start: 200, end: 400, e: 0.5, color: '#fff' }],
  } as Analysis;
}

let songId = '';
const run = vi.mocked(runLanePreviews);
let root: Root | undefined;
let host: HTMLDivElement | undefined;

async function open(m: Partial<KfMenuState> & Pick<KfMenuState, 'target' | 'trId'>) {
  await act(async () => { useApp.getState().setKfMenu({ x: 40, y: 40, from: 'list', ...m }); });
}
const menu = () => useApp.getState().kfMenu;
const caption = () => document.querySelector('.kfmenu .cap')?.textContent ?? '';
const items = () => [...document.querySelectorAll<HTMLElement>('.kfmenu .item')].map((i) => i.textContent ?? '');
function item(text: string): HTMLElement {
  const found = [...document.querySelectorAll<HTMLElement>('.kfmenu .item')].find((i) => (i.textContent ?? '').includes(text));
  if (!found) throw new Error(`no item "${text}" in the dialog: ${items().join(' | ')}`);
  return found;
}
async function click(el: Element) { await act(async () => { (el as HTMLElement).click(); }); }

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  useApp.setState({ songs: [], activeSong: 0, kfMenu: null, kfSnap: true });
  useMoods.setState({ moods: [], rev: 0 });
  useRouting.setState({ mappings: [], rev: 0 });
  useLightAct.setState({ catalog: null, preset: null, reports: {}, sessions: {}, songId: null, skipped: [], rev: 0 });
  const i = useApp.getState().addSong({ name: 'Fathom', dur: 400, bpm: 120, nEv: 0, source: '' });
  songId = useApp.getState().songs[i].id;
  const d = songDataFor(songId);
  d.analysis = analysis();
  d.kfTracks = [lane('a', 'fade', [[0, 0.1], [4, 0.9, 'easeout'], [8, 0.2]]), lane('x', 'red', [[0, 0.2], [8, 0.4]]), lane('y', 'green', [[0, 0.3], [8, 0.6]]), lane('z', 'blue', [[0, 0.5]])];
  d.paramGroups = [structuredClone(RGB)];
  d.lightactPresets = [];
  setActiveSong(songId);
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.range = null;
  run.mockReset();
  run.mockImplementation((song, ids) => Promise.resolve(ids.map((trackId) => ({ songId: song, trackId, hash: `h:${trackId}`, estimate: true, sourceKeys: 3, ms: 1, targets: [] }))));
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root!.render(<KfMenu />); });
});
afterEach(() => {
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  useApp.setState({ kfMenu: null });
  cancelPreview();
  vi.unstubAllGlobals();
});

describe('LANE › Preview export…', () => {
  it('opens KfPreviewBody for that lane and runs the preview for the active song and the lane; \'‹ back\' returns to the LANE dialog', async () => {
    await open({ target: 'lane', trId: 'a' });
    const laneCap = caption();
    expect(run).not.toHaveBeenCalled();
    await click(item('Preview export…'));
    expect(menu()).toMatchObject({ target: 'lane', trId: 'a', sub: 'preview' });
    expect(caption()).toBe('PREVIEW EXPORT · FADE');
    expect(run.mock.calls.map((c) => [c[0], [...c[1]]])).toEqual([[songId, ['a']]]);
    expect(useKfPreview.getState().lanes.a?.status).toBe('done');
    expect(document.querySelector('.kfmenu [data-kfpv-lane="a"]')).not.toBeNull();
    await click(item('back'));
    expect(menu()?.sub).toBeUndefined();
    expect(caption()).toBe(laneCap);
  });

  it('a lane gone under the open body closes it (the LANE dialog\'s own check)', async () => {
    await open({ target: 'lane', trId: 'a', sub: 'preview' });
    expect(caption()).toBe('PREVIEW EXPORT · FADE');
    await act(async () => { E.kfTracks = E.kfTracks.filter((t) => t.id !== 'a'); songDataFor(songId).kfTracks = E.kfTracks; refreshKeyframes(); });
    expect(menu()).toBeNull();
  });
});

describe('PARAMETER › Preview export…', () => {
  it('covers every component in one run, listed lane by lane', async () => {
    await open({ target: 'parameter', trId: 'x', groupId: 'rgb' });
    expect(items().some((t) => t.includes('Chase across its components…'))).toBe(true);
    await click(item('Preview export…'));
    expect(menu()).toMatchObject({ target: 'parameter', sub: 'preview' });
    expect(caption()).toBe('PREVIEW EXPORT · RED · GREEN · BLUE');
    expect(run.mock.calls.map((c) => [c[0], [...c[1]]])).toEqual([[songId, ['x', 'y', 'z']]]);
    expect([...document.querySelectorAll('.kfmenu [data-kfpv-lane]')].map((e) => e.getAttribute('data-kfpv-lane'))).toEqual(['x', 'y', 'z']);
  });

  it('the RANGE dialog has no PREVIEW EXPORT: asked for one, it closes', async () => {
    await open({ target: 'range', trId: '', sub: 'preview' });
    expect(menu()).toBeNull();
    expect(run).not.toHaveBeenCalled();
  });
});
