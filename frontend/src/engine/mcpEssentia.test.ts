/**
 * ESSENTIA over MCP: essentia_status reads the panel's state, essentia_song_values hands over a song's curves scaled
 * as ROUTING reads them, essentia_settings changes the project's settings and refuses what it does not know, LISTEN
 * and ANALYZE SONG refuse where there is no Essentia, and FOLLOW THE MODEL opens the ESSENTIA panel.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handleMcpRequest, resetFollowReads } from './mcp';
import { setActiveSong } from './state';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { useSettings } from '@/settings/settings';
import { ESSENTIA_DEFAULTS, normalizeEssentia } from '@/settings/essentiaConfig';
import { hasPanel } from '@/dock/tree';
import { ESS_FEATURES, resetEssentiaForTest, setEssSongForTest, songFromFile, type EssSongFile } from './essentia';

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await handleMcpRequest('tools/call', { name, arguments: args })) as { content: { text: string }[]; isError: boolean };
  return { isError: r.isError, value: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) };
};
const isOpen = (key: Parameters<typeof hasPanel>[1]) => { const d = useApp.getState().dock; return !!d.floats[key] || hasPanel(d.layout, key); };

const file: EssSongFile = {
  format: 'strukture-essentia', version: 1, essentia: '2.1-beta6-dev', tag: '', settings: { onsetMethod: 'hfc', keyProfile: 'bgate' },
  source: { path: 'C:\\Music\\glow.wav', channel: 'stereo', sampleRate: 44100, duration: 10 },
  bpm: 128, bpmConfidence: 0.9, beats: [0.5, 0.97, 1.44, 5], onsets: [0.5, 1.0, 6], key: 'D', scale: 'major', keyStrength: 0.8,
  loudness: { integrated: -9.5, range: 4.2, peak: 0.95 },
  curves: { fps: 10, names: ['momentary', 'centroid'], values: [Array.from({ length: 100 }, (_, i) => -60 + (i * 60) / 99), Array.from({ length: 100 }, () => 894.4)] },
};

let songId = '';
beforeEach(() => {
  resetEssentiaForTest();
  useApp.setState({ songs: [], activeSong: 0 });
  useApp.getState().choosePreset('STUDIO');
  usePrefs.setState({ mcpFollow: false, mcpDev: false });
  useSettings.setState((s) => ({ set: { ...s.set, essentia: { ...ESSENTIA_DEFAULTS } } }));
  const i = useApp.getState().addSong({ name: 'Glow', dur: 10, bpm: 128, nEv: 0, source: 'C:\\Music\\glow.wav' });
  songId = useApp.getState().songs[i].id;
  setActiveSong(songId);
});
afterEach(() => resetEssentiaForTest());

describe('essentia_status', () => {
  it('says where Essentia runs, the settings, the active song\'s analysis and every ESS· source', async () => {
    let s = (await call('essentia_status')).value;
    expect(s.available).toBe(false);                                    // a browser: no Essentia
    expect(s.listen).toBe(false);
    expect(s.live).toBeNull();
    expect(s.song).toMatchObject({ id: songId, name: 'Glow', analysed: false });
    expect(s.sources).toHaveLength(ESS_FEATURES.length);
    expect(s.sources[0]).toEqual({ source: 'ess:centroid', name: 'ESS·CENTROID', group: 'spectral' });
    setEssSongForTest(songId, songFromFile(file));
    s = (await call('essentia_status')).value;
    expect(s.song).toMatchObject({ analysed: true, bpm: 128, key: 'D', scale: 'major', integratedLufs: -9.5, loudnessRangeLu: 4.2, beats: 4, onsets: 3, curves: ['momentary', 'centroid'] });
    expect((await call('essentia_status', { x: 1 })).isError).toBe(true);
  });
});

describe('essentia_song_values', () => {
  it('samples the curves as ROUTING reads them, with the beats and onsets of the span', async () => {
    setEssSongForTest(songId, songFromFile(file));
    const r = (await call('essentia_song_values', { features: ['momentary', 'centroid', 'onset'], from: 0.5, to: 1.5, step: 0.5 })).value;
    expect(r.times).toEqual([0.5, 1, 1.5]);
    expect(r.features.centroid.value[0]).toBeCloseTo(0.5, 3);            // 894 Hz: the log middle of 100 Hz – 8 kHz
    expect(r.features.centroid.unit).toBe('Hz');
    expect(r.features.onset.value).toEqual([1, 1, 0]);
    expect(r.beats).toEqual([0.5, 0.97, 1.44]);
    expect(r.onsets).toEqual([0.5, 1]);
    const all = (await call('essentia_song_values', { features: ['momentary'] })).value;
    expect(all.times.length).toBe(101);                                 // every curve frame across the song, and its end
    const capped = (await call('essentia_song_values', { features: ['momentary', 'centroid'], step: 0.0001 })).value;
    expect(capped.times.length).toBeLessThanOrEqual(2000);
  });

  it('refuses what it cannot do', async () => {
    expect((await call('essentia_song_values', { features: ['momentary'] })).value).toMatch(/no ESSENTIA analysis/);
    setEssSongForTest(songId, songFromFile(file));
    expect((await call('essentia_song_values', { features: ['nope'] })).value).toMatch(/unknown feature: nope/);
    expect((await call('essentia_song_values', { features: [] })).isError).toBe(true);
    expect((await call('essentia_song_values', { features: ['momentary'], from: 5, to: 2 })).value).toMatch(/to must be after from/);
    expect((await call('essentia_song_values', { features: ['momentary'], song: 'Nothing' })).value).toMatch(/no song "Nothing"/);
  });
});

describe('essentia_settings, LISTEN and ANALYZE SONG', () => {
  it('changes the project\'s settings and refuses an unknown method or profile', async () => {
    const r = (await call('essentia_settings', { onsetMethod: 'complex', keyProfile: 'edma', bpmMin: 100, bpmMax: 110, smoothMs: 80 })).value;
    expect(r).toMatchObject({ onsetMethod: 'complex', keyProfile: 'edma', bpmMin: 100, bpmMax: 120, smoothMs: 80 });
    expect(normalizeEssentia(useSettings.getState().set.essentia).onsetMethod).toBe('complex');
    expect((await call('essentia_settings', { onsetMethod: 'fft' })).value).toMatch(/onsetMethod: one of hfc/);
    expect((await call('essentia_settings', { keyProfile: 'major' })).value).toMatch(/keyProfile: one of bgate/);
    expect((await call('essentia_settings', { listen: true })).isError).toBe(true);
  });

  it('LISTEN and ANALYZE SONG need the desktop app', async () => {
    expect((await call('essentia_listen', { on: true })).value).toMatch(/desktop app/);
    expect(normalizeEssentia(useSettings.getState().set.essentia).listen).toBe(false);
    expect((await call('essentia_listen', { on: 'yes' })).isError).toBe(true);
    expect((await call('essentia_analyze_song')).value).toMatch(/desktop app/);
  });

  it('FOLLOW THE MODEL opens the ESSENTIA panel: the first read (never the LOG), and every change [0.41.0]', async () => {
    resetFollowReads();
    usePrefs.setState({ mcpFollow: true });
    expect(isOpen('essentia')).toBe(false);
    await call('essentia_status');
    await new Promise((r) => setTimeout(r, 30));
    expect(isOpen('essentia')).toBe(true);
    expect(isOpen('log')).toBe(false);
    // closed by the operator: polling the reads — essentia_settings without arguments is one — leaves it closed
    useApp.getState().closePanel('essentia');
    for (let k = 0; k < 2; k++) { await call('essentia_status'); await call('essentia_settings'); }
    await new Promise((r) => setTimeout(r, 30));
    expect(isOpen('essentia')).toBe(false);
    // a change opens it again
    await call('essentia_settings', { smoothMs: 100 });
    await new Promise((r) => setTimeout(r, 30));
    expect(isOpen('essentia')).toBe(true);
  });
});
