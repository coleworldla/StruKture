/** DECK HISTORY [0.37.0]: the tracks grouped by day, search, KEPT ONLY, CLEAR (kept stay), AUTO CLEAR, SAVE's reasons. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DeckHistoryPanel } from './DeckHistory';
import { usePrefs } from '@/persist/prefs';
import { resetDeckHistoryForTest, useDeckHistory, type DeckHistoryEntry } from '@/engine/deckHistory';
import { auditHoverHelp } from '@/shell/hoverHelpContent';

let host: HTMLDivElement;
let root: Root;

const day = (d: number, h = 22) => new Date(2026, 9, d, h, 15).getTime();
const entry = (id: string, over: Partial<DeckHistoryEntry> = {}): DeckHistoryEntry => ({
  id, at: day(10), lastAt: day(10), playedSec: 200, player: 2, deck: 'DECK 2', title: id, artist: 'Artist', album: 'Album', genre: '', key: '8A', bpm: 124, durationSec: 300,
  trackKey: id, rekordboxId: 1, slot: 3, trackType: 1, sourcePlayer: 2, sourceIp: '192.168.1.22', filePath: '', art: null, songId: null, kept: false, savedPath: null, ...over,
});

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  resetDeckHistoryForTest();
  usePrefs.setState({ deckHistoryAutoClear: 'weekly' });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  resetDeckHistoryForTest();
  vi.unstubAllGlobals();
});

const titles = () => [...host.querySelectorAll('.dh-names b')].map((b) => b.textContent);
const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === text) as HTMLButtonElement;

describe('DECK HISTORY panel', () => {
  it('says how tracks get there before there are any', () => {
    useDeckHistory.setState({ loaded: true });
    act(() => root.render(<DeckHistoryPanel />));
    expect(host.textContent).toContain('on air for 12 seconds');
  });

  it('lists the tracks newest first, grouped by day, with their deck, key and tempo', () => {
    useDeckHistory.setState({ loaded: true, entries: [entry('Nightcall', { at: day(9) }), entry('Strobe', { at: day(10, 23), artist: 'deadmau5', key: '11B', bpm: 128 }), entry('Sandstorm', { at: day(10, 21) })] });
    act(() => root.render(<DeckHistoryPanel />));
    expect(titles()).toEqual(['Strobe', 'Sandstorm', 'Nightcall']);
    expect(host.querySelectorAll('.dh-day')).toHaveLength(2);
    expect(host.querySelector('.dh-row')!.textContent).toContain('11B');
    expect(host.querySelector('.dh-row')!.textContent).toContain('128.0');
    expect(host.textContent).toContain('3 tracks');
  });

  it('searches, shows the kept ones only, and CLEAR leaves the kept tracks unless asked for all', () => {
    useDeckHistory.setState({ loaded: true, entries: [entry('Nightcall', { artist: 'Kavinsky', kept: true }), entry('Strobe', { artist: 'deadmau5' }), entry('Sandstorm', { artist: 'Darude' })] });
    act(() => root.render(<DeckHistoryPanel />));
    const search = host.querySelector('.dh-search') as HTMLInputElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'kavinsky');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(titles()).toEqual(['Nightcall']);
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, '');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => ([...host.querySelectorAll('.tc-follow')].find((e) => e.textContent === '★ KEPT ONLY') as HTMLElement).click());
    expect(titles()).toEqual(['Nightcall']);
    act(() => ([...host.querySelectorAll('.tc-follow')].find((e) => e.textContent === '★ KEPT ONLY') as HTMLElement).click());
    act(() => button('CLEAR').click());
    expect(button('CLEAR 2')).toBeTruthy();
    expect(button('ALL 3')).toBeTruthy();
    act(() => button('CLEAR 2').click());
    expect(titles()).toEqual(['Nightcall']);
  });

  it('sets AUTO CLEAR for this computer', () => {
    useDeckHistory.setState({ loaded: true, entries: [entry('A')] });
    act(() => root.render(<DeckHistoryPanel />));
    const select = host.querySelector('.dh-auto select') as HTMLSelectElement;
    expect(select.value).toBe('weekly');
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, 'monthly');
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(usePrefs.getState().deckHistoryAutoClear).toBe('monthly');
  });

  it('marks a track kept, and says why SAVE is off (here: the browser)', () => {
    useDeckHistory.setState({ loaded: true, entries: [entry('A'), entry('B', { savedPath: 'C:\\StruKture\\Saved Tracks\\B.mp3', kept: true })] });
    act(() => root.render(<DeckHistoryPanel />));
    const rows = [...host.querySelectorAll('.dh-row')];
    const a = rows.find((r) => r.textContent?.includes('A'))!;
    act(() => (a.querySelector('.dh-keep') as HTMLElement).click());
    expect(useDeckHistory.getState().entries.find((e) => e.id === 'A')!.kept).toBe(true);
    const save = [...a.querySelectorAll('button')].find((b) => b.textContent?.includes('SAVE'))!;
    expect(save.disabled).toBe(true);
    expect(save.getAttribute('data-help')).toContain('desktop app');
    expect(rows.find((r) => r.textContent?.includes('B'))!.textContent).toContain('✓ SAVED');
  });

  it('gives every control specific hover help', () => {
    useDeckHistory.setState({ loaded: true, entries: [entry('A'), entry('B', { savedPath: 'C:\\x.mp3' })] });
    act(() => root.render(<DeckHistoryPanel />));
    expect(auditHoverHelp(host).map((x) => `${x.help.title}: ${x.help.description}`)).toEqual([]);
  });
});
