import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Drawer, relinkFor } from './Drawer';
import { allSongData, E, setActiveSong, songDataFor, type RealStems } from '@/engine/state';
import * as songs from '@/engine/songs';
import type { Analysis } from '@/engine/analysis';
import { useApp } from '@/store/app';
import { clearHistory } from '@/engine/notes';
import { flushSongRecords } from '@/engine/libraryStore';
import { MemoryFileStore } from '@/persist/fsMemory';
import { setFileStore } from '@/persist/fs';
import { logEntries } from '@/log/log';
import { auditHoverHelp } from './hoverHelpContent';

// a dropped audio file goes to the import queue: stood in for, so nothing is decoded here
const queued = vi.hoisted(() => ({ items: [] as { name: string }[] }));
vi.mock('@/engine/importQueue', async (orig) => ({
  ...(await orig<typeof import('@/engine/importQueue')>()),
  queueImports: async (items: { name: string }[]) => { queued.items.push(...items); },
}));

// jsdom's Blob reads through FileReader only; a browser's (and the app's WebView) has text()
if (!Blob.prototype.text) {
  Blob.prototype.text = function text(this: Blob) {
    return new Promise<string>((resolve) => { const fr = new FileReader(); fr.onload = () => resolve(String(fr.result)); fr.readAsText(this); });
  };
}

/** a drop from the desktop: files only, no set-list row being dragged */
function dropFiles(el: Element, files: File[]): void {
  const event = new MouseEvent('drop', { bubbles: true, cancelable: true });
  const transfer = { types: ['Files'], files, getData: () => '', setData: () => undefined };
  Object.defineProperty(event, 'dataTransfer', { value: transfer });
  el.dispatchEvent(event);
}

let host: HTMLDivElement;
let root: Root;

function restoredStems(channel?: string): RealStems {
  return {
    jobId: 'saved-separation', dir: '/saved/stems', backend: 'Demucs', model: 'htdemucs', channel,
    files: Object.fromEntries(['drums', 'bass', 'vocals', 'other'].map((key) => [key, { path: `/saved/stems/${key}.wav` }])),
    buffers: {}, curves: {},
  };
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  allSongData().clear();
  useApp.setState({ songs: [], drawer: true, activeSong: 0, songMenu: 1, ready: false });
  useApp.getState().addSong({ id: 'active', name: 'Active', dur: 30, bpm: null, nEv: null, source: '' }, { activate: false });
  useApp.getState().addSong({ id: 'restored', name: 'Restored', dur: 30, bpm: null, nEv: null, source: '', channel: 'right' }, { activate: false });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount()); host.remove();
  vi.unstubAllGlobals();
});

function status(): HTMLElement {
  act(() => root.render(<Drawer />));
  const row = [...host.querySelectorAll('.act')].find((el) => el.querySelector('.nm2')?.textContent === 'Create stems');
  return row!.querySelector<HTMLElement>('.stt')!;
}

describe('saved stem status in the set list', () => {
  it('shows DONE for a restored, inactive song before its audio or stems are decoded', () => {
    const data = songDataFor('restored');
    data.stems = restoredStems('right');
    expect(useApp.getState().songs[1].jobs.stems).toBe('—');
    expect(data.buffer).toBeNull();
    expect(data.stems.buffers).toEqual({});
    expect(status().textContent).toBe('DONE');
    expect(status().style.color).toBe('rgb(110, 231, 183)');
  });

  it('keeps a channel mismatch visible until matching stems exist', () => {
    songDataFor('restored').stems = restoredStems();
    expect(status().textContent).toBe('REDO · CHANNEL');
    act(() => useApp.getState().updateSong(1, { channel: undefined }));
    expect(status().textContent).toBe('DONE');
  });

  it('shows RUNNING while replacing saved stems, then DONE after completion', () => {
    songDataFor('restored').stems = restoredStems('right');
    useApp.getState().setJob(1, 'stems', 'RUNNING…');
    expect(status().textContent).toBe('RUNNING…');
    act(() => useApp.getState().setJob(1, 'stems', 'DONE'));
    expect(status().textContent).toBe('DONE');
  });

  it('does not infer completion without a saved stem path', () => {
    expect(status().textContent).toBe('—');
    songDataFor('restored').stems = { ...restoredStems('right'), files: { vocals: { path: ' ' } } };
    expect(status().textContent).toBe('—');
  });
});

describe('a file dropped on a song row', () => {
  it('an audio file dropped on row 3 is added to the set and does not move the first song', () => {
    useApp.getState().addSong({ id: 'third', name: 'Third', dur: 30, bpm: null, nEv: null, source: '' }, { activate: false });
    queued.items.length = 0;
    act(() => root.render(<Drawer />));
    const rows = host.querySelectorAll('.song');
    act(() => dropFiles(rows[2].querySelector('.row')!, [new File(['x'], 'New Song.wav', { type: 'audio/wav' })]));
    expect(useApp.getState().songs.map((s) => s.id)).toEqual(['active', 'restored', 'third']);
    expect(queued.items.map((x) => x.name)).toEqual(['New Song']);
  });
});

describe('the REAPER round trip in SET LIST [0.40.0]', () => {
  beforeEach(() => { clearHistory(); setFileStore(new MemoryFileStore()); });
  afterEach(async () => { await flushSongRecords(); setFileStore(null); });
  const CSV = '#,Name,Start,End,Length\nM1,Hit,0:02.000,,\nM2,Drop,0:09.000,,\n';
  const reaperLog = () => logEntries().filter((e) => e.src === 'reaper');

  it('the song menu has Import from REAPER… and Export for REAPER, each saying what it does; every control has its own help', () => {
    act(() => root.render(<Drawer />));
    const act2 = (name: string) => [...host.querySelectorAll<HTMLElement>('.act')].find((el) => el.querySelector('.nm2')?.textContent === name)!;
    expect(act2('Import from REAPER…').dataset.help).toBe('Pick a REAPER project (.rpp), a marker / region CSV from REAPER\'s Region/Marker Manager (Minutes:Seconds or Hours:Minutes:Seconds:Frames) or a .mid, and bring it into Restored: markers become cues, regions become its sections. Importing the same file again updates those cues instead of adding copies; cues you placed, and cues you named or gave a department or notes, stay. Not while Restored is the song playing. One undo step. Dropping the file on this row does the same.');
    expect(act2('Export for REAPER').dataset.help).toBe('Write Restored\'s cues as REAPER markers and its sections as regions — a REAPER project (.rpp) with the song\'s audio at 0:00 and its tempo, a marker / region CSV and a .mid — into the song\'s Reaper folder, then show the folder. With no library folder yet, it asks where to save.');
    expect(act2('Import from REAPER…').querySelector('.stt')!.textContent).toBe('');
    expect(auditHoverHelp(host)).toEqual([]);
  });

  it('a REAPER marker CSV dropped on row 2 goes into song 2 — and the set list keeps its order', async () => {
    act(() => root.render(<Drawer />));
    const row2 = host.querySelectorAll('.song')[1];
    expect((row2 as HTMLElement).dataset.songId).toBe('restored');
    await act(async () => {
      dropFiles(row2.querySelector('.nm')!, [new File([CSV], 'show markers.csv', { type: 'text/csv' })]);
      await vi.waitFor(() => expect(songDataFor('restored').cues).toHaveLength(2));
    });
    expect(songDataFor('restored').cues.map((c) => c.name)).toEqual(['Hit', 'Drop']);
    expect(songDataFor('active').cues).toEqual([]);
    expect(useApp.getState().songs.map((s) => s.id)).toEqual(['active', 'restored']);
    expect(reaperLog().at(-1)!.msg).toMatch(/^"Restored" · from show markers\.csv · 2 cues \(2 new\)/);
    const imp = [...host.querySelectorAll('.song')[1].querySelectorAll('.act')].find((el) => el.querySelector('.nm2')?.textContent === 'Import from REAPER…')!;
    expect(imp.querySelector('.stt')!.textContent).toBe('2 cues');
  });

  it('dropped on the list but on no song\'s row: nothing is imported, and the LOG says where to drop it', async () => {
    act(() => root.render(<Drawer />));
    const before = reaperLog().length;
    await act(async () => {
      dropFiles(host.querySelector('.list')!, [new File([CSV], 'show markers.csv', { type: 'text/csv' }), new File(['x'], 'b.rpp')]);
      await vi.waitFor(() => expect(reaperLog().length).toBe(before + 1));
    });
    expect(reaperLog().at(-1)).toMatchObject({ level: 'warn', msg: 'drop the REAPER file on the song\'s row — show markers.csv went into no song' });
    expect(songDataFor('active').cues).toEqual([]);
    expect(songDataFor('restored').cues).toEqual([]);
    expect(useApp.getState().songs.map((s) => s.id)).toEqual(['active', 'restored']);
  });

  it('two REAPER files on one row: the first goes in, the LOG says the other was left; a running order beside them still reorders', async () => {
    act(() => root.render(<Drawer />));
    await act(async () => {
      dropFiles(host.querySelectorAll('.song')[0].querySelector('.row')!, [
        new File([CSV], 'show markers.csv'), new File(['x'], 'other.rpp'), new File(['title\nRestored\nActive\n'], 'order.txt'),
      ]);
      await vi.waitFor(() => expect(songDataFor('active').cues).toHaveLength(2));
    });
    expect(reaperLog().some((e) => e.level === 'warn' && e.msg === 'one REAPER file at a time — imported show markers.csv, left 1 other')).toBe(true);
    expect(useApp.getState().songs.map((s) => s.id)).toEqual(['restored', 'active']);
  });
});

describe('the set list\'s jobs and the song they were asked for [0.64.0]', () => {
  it('Generate cues on a song that did not load leaves the loaded song\'s cues alone', async () => {
    songDataFor('active').analysis = { dur: 30, sr: 48000, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: [0], downbeats: [0], sections: [{ name: 'Intro', start: 0, end: 30, e: 0.5 }], events: {}, allEvents: [] } as unknown as Analysis;
    setActiveSong('active');
    useApp.setState({ ready: true });
    try {
      act(() => root.render(<Drawer />));
      const row = [...host.querySelectorAll('.act')].find((el) => el.querySelector('.nm2')?.textContent === 'Generate cues') as HTMLElement;   // the menu of "Restored", which has no audio
      await act(async () => { row.click(); await new Promise((r) => setTimeout(r, 20)); });
      expect(E.songId).toBe('active');
      expect(E.cues).toEqual([]);
      expect(useApp.getState().songs.map((s) => s.jobs.cues)).toEqual(['—', '—']);
      expect(logEntries().at(-1)!.msg).toBe('"Restored" · no cues generated — it is not the loaded song');
    } finally { setActiveSong(null); }
  });

  it('Relink audio… (browser) goes to its song, wherever the set list has it by then', async () => {
    let decoded: () => void = () => undefined;
    const buffer = { numberOfChannels: 1, length: 10, sampleRate: 48000, duration: 44, getChannelData: () => new Float32Array(10) } as unknown as AudioBuffer;
    const decode = vi.spyOn(songs, 'decodeSong').mockImplementation(async () => { await new Promise<void>((r) => { decoded = r; }); return buffer; });
    const hash = vi.spyOn(songs, 'fingerprintBytes').mockResolvedValue({ sha256: 'e'.repeat(64), size: 4, durationSec: 44 });
    const activate = vi.spyOn(songs, 'activateSong').mockResolvedValue(undefined);
    const make = document.createElement.bind(document);
    let input: HTMLInputElement | null = null;
    const create = vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => { const el = make(tag); if (tag === 'input') input = el as HTMLInputElement; return el; }) as typeof document.createElement);
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:low-tide' }));
    try {
      await relinkFor(1);
      Object.defineProperty(input!, 'files', { value: [{ name: 'low-tide.wav', arrayBuffer: async () => new ArrayBuffer(4) }] });
      const done = (input!.onchange as unknown as () => Promise<void>)();
      await vi.waitFor(() => expect(decode).toHaveBeenCalled());
      useApp.getState().reorderSong(1, 0);
      decoded();
      await done;
      expect(useApp.getState().songs.map((s) => [s.id, s.source, s.dur])).toEqual([['restored', 'blob:low-tide', 44], ['active', '', 30]]);
      expect(activate).toHaveBeenCalledWith(0, { again: true });
      expect(allSongData().get('active')?.buffer ?? null).toBeNull();
    } finally { for (const m of [decode, hash, activate, create]) m.mockRestore(); }
  });
});

describe('dragging on the set list [0.64.2]', () => {
  const ROW = 50, STEP = 57;   // a row's height, and the next row's top: 7 px apart, as in the drawer
  const names = () => useApp.getState().songs.map((s) => s.name);
  const list = () => host.querySelector<HTMLElement>('.list')!;
  const rows = () => [...host.querySelectorAll<HTMLElement>('.song')];
  const lines = () => rows().map((r) => (r.classList.contains('over') ? 'above' : r.classList.contains('over-end') ? 'below' : '-')).join(' ');

  /** one drag event as the WebView sends it; true when something took it (preventDefault) */
  function drag(type: string, el: Element, transfer: object, y = 0, relatedTarget: Element | null = null): boolean {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY: y, relatedTarget });
    Object.defineProperty(event, 'dataTransfer', { value: transfer });
    act(() => { el.dispatchEvent(event); });
    return event.defaultPrevented;
  }
  const rowTransfer = (from: number) => ({ types: ['song/idx'], files: [], getData: () => String(from), setData: () => undefined });
  const fileTransfer = { types: ['Files'], files: [], getData: () => '', setData: () => undefined };

  beforeEach(() => {
    useApp.setState({ songs: [], activeSong: 0, songMenu: -1, songDragOver: null });
    for (const name of ['One', 'Two', 'Three']) useApp.getState().addSong({ id: name, name, dur: 30, bpm: null, nEv: null, source: '' }, { activate: false });
    act(() => root.render(<Drawer />));
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function rect(this: HTMLElement) {
      const i = rows().indexOf(this);
      return new DOMRect(0, Math.max(0, i) * STEP, 300, i < 0 ? 0 : ROW);
    });
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it('a file held over the list keeps its "drop to add" while the pointer crosses the rows, and loses it on leaving', () => {
    const [a, b] = [rows()[0].querySelector('.nm')!, rows()[0].querySelector('.sub')!];
    drag('dragover', a, fileTransfer);
    expect(host.querySelector('.imp.drop')).not.toBeNull();
    drag('dragleave', a, fileTransfer, 0, b);              // from the name to the line under it: still on the list
    expect(host.querySelector('.imp.drop')).not.toBeNull();
    drag('dragleave', b, fileTransfer, 0, null);           // out of the window
    expect(host.querySelector('.imp.drop')).toBeNull();
  });

  it('a row held over another keeps its line while the pointer crosses that row, and loses it on leaving or letting go elsewhere', () => {
    const [a, b] = [rows()[1].querySelector('.nm')!, rows()[1].querySelector('.sub')!];
    drag('dragover', a, rowTransfer(0), STEP + 10);
    expect(lines()).toBe('- above -');
    drag('dragleave', a, rowTransfer(0), STEP + 10, b);
    expect(lines()).toBe('- above -');
    drag('dragleave', b, rowTransfer(0), STEP + 10, document.body);
    expect(lines()).toBe('- - -');
    drag('dragover', a, rowTransfer(0), STEP + 10);
    drag('dragend', rows()[0], rowTransfer(0));            // Esc: no drop comes
    expect(lines()).toBe('- - -');
  });

  it('the line is where the song would go: above a row on its upper half, under it on its lower half, and under the last', () => {
    drag('dragover', rows()[1], rowTransfer(0), STEP + ROW - 5);
    expect(lines()).toBe('- - above');
    drag('dragover', rows()[2], rowTransfer(0), 2 * STEP + ROW - 5);
    expect(lines()).toBe('- - below');
    expect(drag('dragover', list(), rowTransfer(0), STEP - 3)).toBe(true);   // the space between two rows takes it too
    expect(lines()).toBe('- above -');
  });

  it('every step onto another part of a row takes the drag at once: no "not allowed" cursor, and a quick release still drops', () => {
    expect(drag('dragenter', rows()[1].querySelector('.nm')!, rowTransfer(0), STEP + ROW - 5)).toBe(true);
    expect(lines()).toBe('- - above');
    expect(drag('dragenter', rows()[1].querySelector('.sub')!, fileTransfer)).toBe(true);
    expect(host.querySelector('.imp.drop')).not.toBeNull();
  });

  it('a song goes one place down, to the end of the list, and back to the top', () => {
    drag('drop', rows()[1], rowTransfer(0), STEP + ROW - 5);
    expect(names()).toEqual(['Two', 'One', 'Three']);
    drag('drop', list(), rowTransfer(0), 3 * STEP + 20);
    expect(names()).toEqual(['One', 'Three', 'Two']);
    drag('drop', rows()[0], rowTransfer(2), 5);
    expect(names()).toEqual(['Two', 'One', 'Three']);
    expect(lines()).toBe('- - -');
  });
});
