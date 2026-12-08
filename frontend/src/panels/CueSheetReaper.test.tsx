import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CueSheetExtras, CueSheetPanel } from './CueSheet';
import { useApp, type Song } from '@/store/app';
import { allSongData, E, setActiveSong, songDataFor } from '@/engine/state';
import { clearCueNote } from '@/engine/cues';
import { clearHistory } from '@/engine/notes';
import { useTransport } from '@/engine/clock';
import { MemoryFileStore } from '@/persist/fsMemory';
import { setFileStore } from '@/persist/fs';
import { flushSongRecords } from '@/engine/libraryStore';
import { auditHoverHelp, resolveHoverHelp } from '@/shell/hoverHelpContent';
import type { Analysis } from '@/engine/analysis';

/** CUE SHEET › FROM REAPER / TO REAPER [0.40.0] */
let host: HTMLDivElement;
let root: Root;
const SONG = 'song_cuereaper001';
const song = (): Song => ({ id: SONG, name: 'Cue Song', dur: 200, bpm: 124, nEv: null, tcOffset: '00:00:00:00', source: 'C:\\Show\\Cue Song.wav', jobs: { stems: '—', analyze: '—', midi: '—', cues: '—' } });
const analysis = () => ({ dur: 200, beats: [], downbeats: [], sections: [], events: { KICK: [], SNARE: [], HAT: [] } }) as unknown as Analysis;
// jsdom's Blob reads through FileReader only; a browser's (and the app's WebView) has text()
if (!Blob.prototype.text) {
  Blob.prototype.text = function text(this: Blob) {
    return new Promise<string>((resolve) => { const fr = new FileReader(); fr.onload = () => resolve(String(fr.result)); fr.readAsText(this); });
  };
}
const button = (text: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === text)!;

function render(): void {
  songDataFor(SONG).analysis = analysis();
  setActiveSong(SONG);
  act(() => root.render(<div className="panel" data-panel-key="cuesheet"><CueSheetExtras /><CueSheetPanel /></div>));
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  clearHistory();
  setFileStore(new MemoryFileStore());
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  allSongData().clear();
  useTransport.setState({ playing: false });
  useApp.setState({ songs: [song()], activeSong: 0, ready: true, cueFilter: null, cueQuery: '' });
  clearCueNote();
});

afterEach(async () => {
  act(() => root.unmount());
  host.remove();
  setActiveSong(null);
  allSongData().clear();
  clearCueNote();
  useTransport.setState({ playing: false });
  await flushSongRecords();
  setFileStore(null);
  vi.unstubAllGlobals();
});

describe('CUE SHEET › FROM REAPER / TO REAPER', () => {
  it('both buttons say what they do; every control of the panel has its own help', () => {
    render();
    expect(resolveHoverHelp(button('FROM REAPER'))!.description).toBe('Bring a REAPER project\'s markers and regions into this song — pick a .rpp, a marker / region CSV from REAPER\'s Region/Marker Manager (Minutes:Seconds or Hours:Minutes:Seconds:Frames) or a .mid. Markers become cues, regions become the song\'s sections. Importing the same file again updates those cues instead of adding copies; cues you placed, named or gave a department or notes stay. One undo step.');
    expect(resolveHoverHelp(button('TO REAPER'))!.description).toBe('Write this song\'s cues as REAPER markers and its sections as regions — a .rpp project with the song\'s audio and tempo, a marker / region CSV and a .mid — into the song\'s Reaper folder, and show the folder.');
    expect(button('FROM REAPER').disabled).toBe(false);
    expect(auditHoverHelp(host)).toEqual([]);
  });

  it('FROM REAPER is off while this song plays, and says why', () => {
    render();
    act(() => useTransport.setState({ playing: true }));
    const b = button('FROM REAPER');
    expect(b.disabled).toBe(true);
    const help = resolveHoverHelp(b)!;
    expect(help.disabled).toBe(true);
    expect(help.description).toMatch(/^FROM REAPER brings a REAPER project's markers in — not now: this is the song that is playing/);
    expect(auditHoverHelp(host)).toEqual([]);
  });

  it('a file picked here comes in as cues; the note shows, and ✕ hides it', async () => {
    render();
    const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    expect(input.accept).toBe('.rpp,.csv,.txt,.mid,.midi');
    const file = new File(['#,Name,Start,End,Length\nM1,Hit,0:12.000,,\n'], 'show markers.csv', { type: 'text/csv' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await vi.waitFor(() => expect(E.cues).toHaveLength(1));
    });
    expect(host.querySelector('.cs-note')).not.toBeNull();
    expect(E.cues.map((c) => c.name)).toEqual(['Hit']);
    expect(host.querySelector('.cs-note')!.textContent).toContain('"Cue Song" · from show markers.csv · 1 cue (1 new)');
    expect(host.querySelector('.cs-note')!.classList.contains('warn')).toBe(true);
    expect(auditHoverHelp(host)).toEqual([]);
    act(() => (host.querySelector('.cs-note-x') as HTMLElement).click());
    expect(host.querySelector('.cs-note')).toBeNull();
  });
});
