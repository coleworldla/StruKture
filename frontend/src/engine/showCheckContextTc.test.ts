import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readShowContext, resetShowContextForTest } from './showCheckContext';
import { resetTcHealthForTest, useTcHealth, type TcOutHealth, type TcOutId } from './tcHealth';
import { DEFAULT_ENGINES, useTimecode } from './timecode';
import { setDeckSyncEngaged } from './deckSyncState';
import { useDeckSync, type DjSnapshot } from './deckSync';
import { defaultSettings, useSettings } from '@/settings/settings';
import { useApp } from '@/store/app';
import { useProject } from './projectStore';
import { NATIVE_SENTINEL } from './showChecks/fixtures';

/**
 * 0.40.0 SHOW CHECK's context reads the TIMECODE OUT dots (tcHealthSummary, by import()) and DECK SYNC's pitch: what
 * tc-out-in-sync and tc-out-deck-pitch judge. Plain words only — a host's error text never reaches a reason.
 */
const opts = { deep: false, operator: false, hidden: false };
const NAMES: Record<TcOutId, TcOutHealth['name']> = { ltc: 'LTC', mtc: 'MTC', artnet: 'ART-NET' };
const output = (id: TcOutId, over: Partial<TcOutHealth> = {}): TcOutHealth => ({
  id, name: NAMES[id], hidden: false, on: true, clock: id === 'ltc' ? 'page' : 'generator',
  sync: { state: 'ok', label: 'in step', help: 'In step.', errMs: 4, since: performance.now() - 1000, rttMs: 6, measured: 'model' },
  speed: { state: 'ok', label: '×1.00', help: '×1.00.', rate: 1 }, realigns: [], reseeks: [], reason: '', lastRealign: '', ...over,
});

beforeEach(() => {
  delete window.__JUCE__;
  resetShowContextForTest();
  resetTcHealthForTest();
  setDeckSyncEngaged(false);
  useDeckSync.setState({ snap: null, following: 0 });
  useSettings.getState().replace(defaultSettings());
  useTimecode.setState({ engines: DEFAULT_ENGINES(), out: null });
  useApp.setState({ songs: [], activeSong: 0, ready: true });
  useProject.setState({ booted: true, started: true, loading: false, path: 'C:\\Shows\\R.struk', name: 'R', dirty: false, savedAt: Date.now(), lastSaveError: '', lastSaveErrorAt: 0 });
});
afterEach(() => { delete window.__JUCE__; setDeckSyncEngaged(false); });

describe('readShowContext — the TIMECODE OUT dots [0.40.0]', () => {
  it('reads each output as the dots show it: MTC red for as long as it has been', async () => {
    useTcHealth.setState({
      outputs: {
        ltc: output('ltc', { on: false, sync: { ...output('ltc').sync, state: 'off', label: 'off' } }),
        mtc: output('mtc', { sync: { ...output('mtc').sync, state: 'bad', label: 'nothing sent', since: performance.now() - 4000 }, reason: 'has sent nothing for 4 s', realigns: [performance.now() - 2000] }),
        artnet: output('artnet', { on: false, sync: { ...output('artnet').sync, state: 'off', label: 'off' } }),
      },
      sampledAt: performance.now(), rev: 1, info: { native: true, playing: true, rate: 1, fps: '30', hold: true, gen: 0 },
    });
    const c = await readShowContext(opts);
    expect(c.failed.timecode).toBeUndefined();
    expect(c.tc.health.map((o) => o.id)).toEqual(['ltc', 'mtc', 'artnet']);
    expect(c.tc.health[1]).toMatchObject({ id: 'mtc', what: 'MTC out', sync: 'bad', label: 'nothing sent', reason: 'has sent nothing for 4 s', realigns60: 1 });
    expect(c.tc.health[1].badForMs).toBeGreaterThanOrEqual(0);
  });

  it('the followed deck\'s pitch while DECK SYNC drives, null otherwise', async () => {
    useDeckSync.setState({ snap: { decks: [{ player: 1, pitchPercent: -0.8, track: {} }, { player: 2, pitchPercent: 1.5, track: {} }] } as unknown as DjSnapshot, following: 2 });
    expect((await readShowContext(opts)).transport.followPitchPercent).toBeNull();
    setDeckSyncEngaged(true);
    expect((await readShowContext(opts)).transport.followPitchPercent).toBe(1.5);
  });

  it('a host\'s error text never reaches a reason: an MTC out that fails reads "fails to send"', async () => {
    window.__JUCE__ = { backend: { emitEvent: vi.fn(), addEventListener: vi.fn(), invoke: vi.fn(() => ({})) } };
    useSettings.getState().replace({ ...defaultSettings(), mtcOut: 'Port A' });
    useTimecode.setState({ out: { engine: 0, timecode: '', mtc: { state: 'error', sentCount: 0, lastError: NATIVE_SENTINEL, lastSentAgeMs: null }, artnet: null } });
    const c = await readShowContext(opts);
    const mtc = c.tc.health.find((o) => o.id === 'mtc')!;
    expect(mtc).toMatchObject({ on: true, hidden: false, sync: 'bad', label: 'error', reason: 'fails to send' });
    expect(JSON.stringify(c.tc.health)).not.toContain(NATIVE_SENTINEL);
  });
});
