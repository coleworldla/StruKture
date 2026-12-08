/**
 * FILLER [0.58.0], found on the dev page: what reads "now" for the active entry reads a running filler's place in its loop,
 * not the stopped transport — an OVERRIDE grabbed on a ROUTING row starts at the OUT the row shows, with no jump to the
 * loop's first value. (KEYFRAMES' "at the playhead" menu items and pastes read the same engineNow.)
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// (the settings and the app store first: the engine's import cycles load in the app's order)
import { defaultSettings, useSettings } from '@/settings/settings';
import { useApp } from '@/store/app';
import { allSongData, setActiveSong, songDataFor } from '@/engine/state';
import { addMapping, setMappings } from '@/engine/routing';
import { now } from '@/engine/clock';
import { routeOverrideOf } from '@/engine/gateRuntime';
import { routeOverrides } from '@/engine/routeOverride';
import { resetFillersForTest } from '@/engine/fillers';
import { addFiller, startFiller } from '@/engine/fillerEdits';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { RouteReadout } from './RouteOverride';

let host: HTMLDivElement, root: Root;
let ms = 1000;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  ms = 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => ms);
  setFileStore(new MemoryFileStore());
  useSettings.getState().replace(defaultSettings());
  useApp.setState({ songs: [], activeSong: 0, ready: true });
  allSongData().clear();
  setActiveSong(null);
  resetFillersForTest();
  setMappings([]);
  routeOverrides.clear();
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount()); host.remove();
  routeOverrides.clear(); setMappings([]);
  vi.unstubAllGlobals(); vi.restoreAllMocks();
});

describe('a running filler\'s loop is "now"', () => {
  it('an OVERRIDE grabbed on a row starts at the OUT the row shows — where the loop is, not its first value', async () => {
    const f = addFiller('FILLER RAMP', 'ui', { bars: 1, bpm: 120 });
    const lane = songDataFor(f.id).kfTracks[0];
    lane.smooth = false;
    lane.keys = [[0, 0], [4, 1]];   // a one-bar ramp, straight
    await startFiller(f.id);
    const m = addMapping(f.id, { source: { v: `kf:${lane.id}`, name: 'KEY·Track 1', color: '#7dd8ff' } });
    ms += 1500;   // three beats at 120 BPM: three quarters up the ramp
    act(() => root.render(<RouteReadout m={m} cg={null} ovr={null} />));
    const el = host.querySelector('.rt-response-readout')!;
    act(() => { el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true })); });
    expect(routeOverrideOf(m.id)).toBeCloseTo(0.75, 3);
    expect(now()).toBe(0);   // the transport never moved
  });
});
