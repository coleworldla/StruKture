import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EssentiaPanel } from './Essentia';
import { useApp, type Song } from '@/store/app';
import { defaultSettings, useSettings } from '@/settings/settings';
import { ESSENTIA_DEFAULTS, normalizeEssentia } from '@/settings/essentiaConfig';
import { ESS_FEATURES, resetEssentiaForTest, setEssSongForTest, songFromFile, useEssentia, type EssSongFile } from '@/engine/essentia';
import { auditHoverHelp } from '@/shell/hoverHelpContent';

let host: HTMLDivElement;
let root: Root;

const song: Song = { id: 'song_a', name: 'Night Drive', dur: 10, bpm: 124, nEv: null, tcOffset: '00:00:00:00', source: 'C:\\Show\\Night Drive.wav', jobs: { stems: '—', analyze: '—', midi: '—', cues: '—' } };

const file: EssSongFile = {
  format: 'strukture-essentia', version: 1, essentia: '2.1-beta6-dev', tag: '', settings: { onsetMethod: 'hfc', keyProfile: 'edma' },
  source: { path: song.source, channel: 'left', sampleRate: 48000, duration: 10 },
  bpm: 124.02, bpmConfidence: 0.83, beats: [0.5, 0.98], onsets: [0.5], key: 'F#', scale: 'minor', keyStrength: 0.71,
  loudness: { integrated: -8.4, range: 5.5, peak: 0.98 },
  curves: { fps: 10, names: ['momentary', 'flux'], values: [[-10, -9, -8], [1, 2, 3]] },
};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  resetEssentiaForTest();
  try { localStorage.removeItem('strukture.essentia.mode'); } catch { /* none */ }
  useSettings.setState({ set: { ...defaultSettings(), essentia: { ...ESSENTIA_DEFAULTS } } });
  useApp.setState({ songs: [song], activeSong: 0 });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  resetEssentiaForTest();
  vi.unstubAllGlobals();
});

describe('ESSENTIA panel', () => {
  it('shows a meter for every feature in its group, the spectrum and the chroma', () => {
    act(() => root.render(<EssentiaPanel />));
    const labels = [...host.querySelectorAll('.ess-label')].map((e) => e.textContent);
    expect(labels).toEqual(ESS_FEATURES.filter((f) => !f.id.startsWith('chroma')).map((f) => f.label));
    expect([...host.querySelectorAll('.ess-gh')].map((e) => e.textContent)).toEqual(['SPECTRAL', 'TONAL', 'RHYTHM', 'LOUDNESS']);
    expect(host.querySelectorAll('.ess-cell')).toHaveLength(12);
    expect(host.querySelector('.ess-spec canvas')).not.toBeNull();
    // in a browser there is no Essentia: the panel says where it runs
    expect(host.textContent).toContain('ESSENTIA runs in the desktop app');
    act(() => useEssentia.setState({ available: true, status: '' }));
    expect(host.textContent).toContain('LISTEN is off');
  });

  it('LISTEN switches the live analysis in the project settings', () => {
    act(() => root.render(<EssentiaPanel />));
    const listen = host.querySelector('.ess-listen') as HTMLElement;
    act(() => listen.click());
    expect(normalizeEssentia(useSettings.getState().set.essentia).listen).toBe(false);   // not without Essentia
    act(() => useEssentia.setState({ available: true, status: '' }));
    act(() => listen.click());
    expect(normalizeEssentia(useSettings.getState().set.essentia).listen).toBe(true);
    act(() => listen.click());
    expect(normalizeEssentia(useSettings.getState().set.essentia).listen).toBe(false);
  });

  it('SONG offers ANALYZE SONG, then shows what Essentia found', () => {
    act(() => root.render(<EssentiaPanel />));
    const song = [...host.querySelectorAll('.tc-follow')].find((e) => e.textContent === 'SONG') as HTMLElement;
    act(() => song.click());
    expect(host.textContent).toContain('ANALYZE SONG');
    expect(host.textContent).toContain('Not analysed yet');
    act(() => setEssSongForTest('song_a', songFromFile(file)));
    expect(host.textContent).toContain('ANALYZE AGAIN');
    const facts = host.querySelector('.ess-facts')?.textContent ?? '';
    expect(facts).toContain('124.0 BPM');
    expect(facts).toContain('83 %');
    expect(facts).toContain('F# minor');
    expect(facts).toContain('-8.4 LUFS');
    expect(facts).toContain('LRA 5.5 LU');
    expect(facts).toContain('EDMA');
    expect(facts).toContain('LEFT CHANNEL');
    expect(host.querySelector('.ess-song-canvas')).not.toBeNull();
  });

  it('settings change the project\'s ESSENTIA settings', () => {
    act(() => root.render(<EssentiaPanel />));
    const complex = [...host.querySelectorAll('.tc-follow')].find((e) => e.textContent === 'COMPLEX') as HTMLElement;
    act(() => complex.click());
    expect(normalizeEssentia(useSettings.getState().set.essentia).onsetMethod).toBe('complex');
  });

  it('always shows the DECKS row: DECK SYNC off, waiting for decks, then each deck as it comes online', async () => {
    const { useDeckSync } = await import('@/engine/deckSync');
    const { DECK_SYNC_DEFAULTS } = await import('@/settings/deckSyncConfig');
    useDeckSync.setState({ snap: null, matches: {}, following: 0 });
    act(() => root.render(<EssentiaPanel />));
    const row = () => host.querySelector('.ess-decks')?.textContent ?? '';
    expect(row()).toContain('DECK SYNC is off');
    const on = [...host.querySelectorAll('.ess-decks button')].find((b) => b.textContent === 'SWITCH DECK SYNC ON') as HTMLButtonElement;
    act(() => on.click());
    expect(useSettings.getState().set.deckSync.on).toBe(true);
    expect(row()).toContain('desktop app');                                  // a browser has no Pro DJ Link
    act(() => useSettings.setState((s) => ({ set: { ...s.set, deckSync: { ...DECK_SYNC_DEFAULTS, on: true } } })));
    act(() => useDeckSync.setState({
      snap: { decks: [{ player: 2, playing: true, onAir: true, track: {} }], mixerPresent: false } as never,
      matches: { 2: { i: 0, score: 1, how: 'linked' } },
    }));
    expect(row()).toContain('DECK 2');
    expect(row()).toContain('Night Drive · not analysed');
    act(() => setEssSongForTest('song_a', songFromFile(file)));
    expect(host.querySelector('.ess-deck.ok')?.textContent).toContain('Night Drive');
    act(() => useDeckSync.setState({ snap: null, matches: {} }));
  });

  it('DECKS shows each deck\'s sources and where they come from; PLAYER FALLBACK switches the player\'s off', async () => {
    const { useDeckSync } = await import('@/engine/deckSync');
    const { DECK_SYNC_DEFAULTS } = await import('@/settings/deckSyncConfig');
    useSettings.setState((s) => ({ set: { ...s.set, deckSync: { ...DECK_SYNC_DEFAULTS, on: true } } }));
    useDeckSync.setState({
      snap: { decks: [
        { player: 2, playing: true, onAir: true, effectiveBpm: 140, pitchPercent: 0, positionSec: 10, track: { title: 'Lights Keep Flashing', key: '4A' } },
        { player: 3, playing: true, onAir: true, effectiveBpm: 124, pitchPercent: 0, positionSec: 1, track: { title: 'Night Drive', key: '' } },
      ], mixerPresent: false } as never,
      matches: { 3: { i: 0, score: 1, how: 'linked' } }, snapAt: performance.now(),
    });
    setEssSongForTest('song_a', songFromFile(file));
    act(() => root.render(<EssentiaPanel />));
    act(() => ([...host.querySelectorAll('.tc-follow')].find((e) => e.textContent === 'DECKS') as HTMLElement).click());
    const cards = [...host.querySelectorAll('.ess-deckgrid > .ess-group')];
    expect(cards).toHaveLength(2);
    expect(cards.map((c) => c.querySelector('.ess-src')?.textContent)).toEqual(['PLAYER', 'ESSENTIA']);
    expect([...cards[0].querySelectorAll('.ess-label')].map((e) => e.textContent)).toContain('BEAT PULSE');
    expect(host.querySelector('.ess-decks')?.textContent).toContain('not in the set list · from the player');
    expect(auditHoverHelp(host).map((x) => `${x.help.title}: ${x.help.description}`)).toEqual([]);
    const fallback = [...host.querySelectorAll('.tc-follow')].find((e) => e.textContent === 'PLAYER FALLBACK') as HTMLElement;
    expect(fallback.classList.contains('on')).toBe(true);
    act(() => fallback.click());
    expect(normalizeEssentia(useSettings.getState().set.essentia).deckFallback).toBe(false);
    expect([...host.querySelectorAll('.ess-src')].map((e) => e.textContent)).toEqual(['NOTHING YET', 'ESSENTIA']);
    act(() => useDeckSync.setState({ snap: null, matches: {} }));
  });

  it('every control says what it does', () => {
    act(() => root.render(<EssentiaPanel />));
    expect(auditHoverHelp(host).map((x) => `${x.help.title}: ${x.help.description}`)).toEqual([]);
  });
});
