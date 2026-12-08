import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryFileStore } from '@/persist/fsMemory';
import { setFileStore } from '@/persist/fs';
import { usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { logEntries } from '@/log/log';
import { allSongData, cueSigOf, E, setActiveSong, songDataFor, type Cue } from './state';
import { clearHistory, pushUndo, redo, runUndoTransaction, undo, undoDepth } from './notes';
import { useTransport } from './clock';
import { useProject } from './projectStore';
import { flushSongRecords, heldBackWhy, libraryIndex, pendingSongRecords, useLibrary, writeSongRecord, type UnreadableRecord } from './libraryStore';
import { useCueNote } from './cues';
import type { Analysis } from './analysis';

const state = vi.hoisted(() => ({
  cache: new Map<string, unknown>(),
  held: new Map<string, unknown[]>(),
  streaming: false,
  native: false,
  pick: '',
  calls: [] as string[],
  /** the host's fsVolumes answer */
  volumes: null as unknown,
  /** runs as the library index answers (the transport may start meanwhile) */
  onIndex: null as null | (() => void),
}));

// a song's analysis in the song library's cache only (no audio decoded) — and nothing loaded for it
vi.mock('./songAnalysisLookup', async (orig) => {
  const real = await orig<typeof import('./songAnalysisLookup')>();
  return { analysisForSong: async (id: string) => (state.cache.get(id) as Analysis | undefined) ?? real.analysisForSong(id) };
});
vi.mock('./libraryStore', async (orig) => {
  const real = await orig<typeof import('./libraryStore')>();
  return {
    ...real,
    heldBackFor: (id: string) => (state.held.get(id) as UnreadableRecord[] | undefined) ?? real.heldBackFor(id),
    libraryIndex: async (force?: boolean) => { const r = await real.libraryIndex(force); state.onIndex?.(); return r; },
  };
});
vi.mock('./routing', async (orig) => ({ ...(await orig<typeof import('./routing')>()), routingStreaming: () => state.streaming }));
vi.mock('@/bridge/juce', async (orig) => {
  const real = await orig<typeof import('@/bridge/juce')>();
  return {
    ...real,
    isNative: () => state.native,
    hasNativeFunction: (name: string) => state.native || real.hasNativeFunction(name),
    invoke: async (name: string, args: unknown[] = []) => {
      if (!state.native) return real.invoke(name, args);
      state.calls.push(name);
      if (name === 'pickSaveFile') return state.pick;
      if (name === 'fsVolumes') return typeof state.volumes === 'function' ? (state.volumes as (a: unknown[]) => unknown)(args) : state.volumes;
      return { ok: true };
    },
  };
});

import { exportReaper, importReaper, importReaperPath, previewReaper } from './reaperImport';
import { ReaperFileError } from './reaper';

function fakeAnalysis(dur = 20): Analysis {
  const n = dur * 30;
  const energy = new Float32Array(n).map((_, i) => (i < n / 2 ? 0.2 : 0.8));
  const C = { full: energy, low: energy, bass: energy, mid: energy, high: energy, pitch: energy, energy, brightness: energy, vocal: energy, density: energy };
  const beats = Array.from({ length: dur * 2 }, (_, i) => i * 0.5);
  return {
    dur, sr: 44100, C, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: new Float32Array(n), bpm: 120, beatDur: 0.5, beats, downbeats: beats.filter((_, i) => i % 4 === 0),
    events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [],
    sections: [{ start: 0, end: 8, e: 0.2, name: 'INTRO', color: '#7dd8ff' }, { start: 8, end: 14, e: 0.8, name: 'DROP', color: '#ff4d8f' }, { start: 14, end: 20, e: 0.5, name: 'OUTRO', color: '#ffc94d' }],
    bassNotes: [], totalBeats: dur * 2,
  } as Analysis;
}

const A_ID = 'song_aaaaaaaaaaaa';
const B_ID = 'song_bbbbbbbbbbbb';
const FP = (c: string) => ({ sha256: c.repeat(64), size: 1000, durationSec: 20 });
const RPP = (lines: string[]) => ['<REAPER_PROJECT 0.1 "7.20/win64" 1724271990', '  TEMPO 120 4 4', ...lines,
  '  <TRACK', '    <ITEM', '      POSITION 0', '      LENGTH 20', '      <SOURCE WAVE', '        FILE "C:\\Audio\\Show Song.wav"', '      >', '    >', '  >', '>'].join('\n');
const SHOW = RPP(['  MARKER 1 2 "Hit" 0', '  MARKER 2 9 "Drop" 0', '  MARKER 1 0 "VERSE" 1', '  MARKER 1 10 "" 1', '  MARKER 2 10 "CHORUS" 1', '  MARKER 2 20 "" 1']);
const own = (): Cue => ({ id: 'mine', t: 5, name: 'Mine', dept: 'lighting', notes: '' });
const reaperLines = () => logEntries().filter((e) => e.src === 'reaper');
const lastReaper = () => reaperLines().at(-1)!;

async function refusalOf(p: Promise<unknown>): Promise<ReaperFileError> {
  try { await p; } catch (e) { if (e instanceof ReaperFileError) return e; throw e; }
  throw new Error('not refused');
}

let disk: MemoryFileStore;
beforeEach(() => {
  clearHistory();
  disk = new MemoryFileStore();
  setFileStore(disk);
  usePrefs.setState({ home: '/Users/test/Documents/StruKture', recent: [], lastProject: '' });
  useLibrary.setState({ entries: [], scannedAt: 0 });
  allSongData().clear();
  state.cache.clear(); state.held.clear(); state.streaming = false; state.native = false; state.pick = ''; state.calls.length = 0; state.volumes = null; state.onIndex = null;
  useTransport.setState({ playing: false });
  useApp.setState({ songs: [], activeSong: 0, cueCards: [] });
  useApp.getState().addSong({ id: A_ID, name: 'Show Song', dur: 20, bpm: 120, nEv: 0, source: 'C:\\Audio\\Show Song.wav', fingerprint: FP('a') }, { activate: false });
  useApp.getState().addSong({ id: B_ID, name: 'Other Song', dur: 20, bpm: 120, nEv: 0, source: 'C:\\Audio\\Other Song.wav', fingerprint: FP('b') }, { activate: false });
  songDataFor(A_ID).analysis = fakeAnalysis();
  songDataFor(A_ID).cues = [own()];
  songDataFor(B_ID).analysis = fakeAnalysis();
  setActiveSong(A_ID);
  useApp.setState({ activeSong: 0 });
  useProject.setState({ dirty: false });
});

afterEach(async () => {
  await flushSongRecords();
  setFileStore(null);
});

describe('importReaper into the active song', () => {
  it('replaces the cues and the sections in one undo step; undo gives them back exactly, redo applies them again', async () => {
    const A = songDataFor(A_ID).analysis!;
    const sectionsArray = A.sections;
    const before = JSON.stringify(A.sections);
    const depth = undoDepth();
    const r = await importReaper(A_ID, 'show.rpp', SHOW);
    expect(r).toMatchObject({ songId: A_ID, song: 'Show Song', active: true, changed: true, format: 'rpp', cues: { added: 2, total: 3 }, sections: { count: 2, gaps: 0, overlapped: 0 } });
    expect(E.cues.map((c) => c.name)).toEqual(['Hit', 'Mine', 'Drop']);
    expect(A.sections).toBe(sectionsArray);
    expect(A.sections.map((s) => [s.name, s.start, s.end])).toEqual([['VERSE', 0, 10], ['CHORUS', 10, 20]]);
    expect(songDataFor(A_ID).sectionsEdited).toBe(true);
    expect(songDataFor(A_ID).sections).toBe(A.sections);
    expect(useProject.getState().dirty).toBe(true);
    expect(undoDepth()).toBe(depth + 1);
    expect(lastReaper()).toMatchObject({ level: 'info', msg: '"Show Song" · from show.rpp · 2 cues (2 new) · 2 sections from 2 regions · item "Show Song.wav" at 0:00.00 · cue 01 is now 02 — export the CSV again for the crew · Ctrl+Z undoes it' });
    expect(r.firstCueId).toBe(E.cues[0].id);

    expect(undo()).toBe(true);
    expect(E.cues).toEqual([own()]);
    expect(JSON.stringify(A.sections)).toBe(before);
    expect(A.sections).toBe(sectionsArray);
    expect(!!songDataFor(A_ID).sectionsEdited).toBe(false);
    expect(songDataFor(A_ID).sections).toBeUndefined();
    expect(logEntries().at(-1)!.msg).toMatch(/^undo · REAPER import "show\.rpp"/);

    expect(redo()).toBe(true);
    expect(E.cues.map((c) => c.name)).toEqual(['Hit', 'Mine', 'Drop']);
    expect(A.sections.map((s) => s.name)).toEqual(['VERSE', 'CHORUS']);
  });

  it('the song that is playing is refused and nothing changes — with whilePlaying it is imported', async () => {
    useTransport.setState({ playing: true });
    const e = await refusalOf(importReaper(A_ID, 'show.rpp', SHOW));
    expect(e.code).toBe('R17');
    expect(E.cues).toEqual([own()]);
    expect(lastReaper()).toMatchObject({ level: 'warn', msg: '"Show Song" · show.rpp not imported — it is the song that is playing — stop first, or import into another song; the playing song\'s cues and sections do not change mid-song' });
    expect(useCueNote.getState().note).toMatchObject({ songId: A_ID, warn: true });
    const r = await importReaper(A_ID, 'show.rpp', SHOW, { whilePlaying: true, by: 'mcp' });
    expect(r.changed).toBe(true);
    expect(lastReaper().msg).toMatch(/ \(mcp\)$/);
  });

  it('an identical import again takes no step and says nothing changed', async () => {
    await importReaper(A_ID, 'show.rpp', SHOW);
    const depth = undoDepth();
    const r = await importReaper(A_ID, 'show.rpp', SHOW);
    expect(r.changed).toBe(false);
    expect(undoDepth()).toBe(depth);
    expect(lastReaper()).toMatchObject({ level: 'info', msg: '"Show Song" · from show.rpp · nothing changed — the song already has these cues and sections' });
  });

  it('a CSV whose seconds could all be Measures.Beats is refused, nothing placed [0.40.0 review, 34 / round 2 R3]', async () => {
    const e = await refusalOf(importReaper(A_ID, 'show markers.csv', '#,Name,Start,End,Length\nM1,Drop,17.1,,\n', { by: 'mcp' }));
    expect(e.code).toBe('R3');
    expect(E.cues).toEqual([own()]);
    expect(lastReaper()).toMatchObject({ level: 'warn', msg: '"Show Song" · show markers.csv not imported — its times could be seconds or Measures.Beats ("17.1" is 17.1 s, or bar 17 beat 1), and StruKture cannot tell which — in REAPER\'s Region/Marker Manager set the time format to Minutes:Seconds (or Hours:Minutes:Seconds:Frames) and export again (mcp)' });
  });

  it('a whole-show project: the next song\'s markers are left out and the LOG line says why [0.40.0 review, 12]', async () => {
    const show = ['<REAPER_PROJECT 0.1 "7.20/win64" 1724271990', '  MARKER 1 2 "Hit" 0', '  MARKER 2 15 "PYRO · Flames" 0',
      '  <TRACK', '    <ITEM', '      POSITION 0', '      LENGTH 12', '      <SOURCE WAVE', '        FILE "C:\\Audio\\Show Song.wav"', '      >', '    >',
      '    <ITEM', '      POSITION 12', '      LENGTH 200', '      <SOURCE WAVE', '        FILE "C:\\Audio\\Next Song.wav"', '      >', '    >', '  >', '>'].join('\n');
    const r = await importReaper(A_ID, 'show.rpp', show);
    expect(E.cues.map((c) => c.name)).toEqual(['Hit', 'Mine']);
    expect(r.cues.outside).toBe(1);
    expect(lastReaper().level).toBe('warn');
    expect(lastReaper().msg).toContain('1 outside the song left out (1 outside the item that plays it — another song\'s)');
  });

  it('get_reaper_file says which markers are another song\'s, and why, as the import\'s LOG line would [round 2 R13]', async () => {
    const show = ['<REAPER_PROJECT 0.1 "7.20/win64" 1724271990', '  MARKER 1 2 "Hit" 0', '  MARKER 2 15 "PYRO · Flames" 0',
      '  <TRACK', '    <ITEM', '      POSITION 0', '      LENGTH 12', '      <SOURCE WAVE', '        FILE "C:\\Audio\\Show Song.wav"', '      >', '    >', '  >', '>'].join('\n');
    await disk.writeText('/in/show.rpp', show);
    const p = await previewReaper(A_ID, '/in/show.rpp');
    expect(p.anotherSong).toEqual({ outsideItem: 1, toNext: null, fromPrev: null });
    expect(p.markers.map((m) => [m.name, m.action])).toEqual([['Hit', 'new'], ['PYRO · Flames', 'another song']]);
    expect(p.notes).toContain('1 outside the song left out (1 outside the item that plays it — another song\'s)');
    expect(E.cues).toEqual([own()]);
  });

  it('a DJ mix: the next set-list song\'s PYRO goes to that song only, and both LOG lines say why [round 2 R2]', async () => {
    const mix = ['<REAPER_PROJECT 0.1 "7.20/win64" 1724271990', '  MARKER 1 2 "Hit" 0', '  MARKER 2 15 "PYRO · Flames" 0',
      '  <TRACK', '    <ITEM', '      POSITION 0', '      LENGTH 20', '      <SOURCE WAVE', '        FILE "C:\\Audio\\Show Song.wav"', '      >', '    >',
      '    <ITEM', '      POSITION 12', '      LENGTH 20', '      <SOURCE WAVE', '        FILE "C:\\Audio\\Other Song.wav"', '      >', '    >', '  >', '>'].join('\n');
    const r = await importReaper(A_ID, 'mix.rpp', mix);
    expect(E.cues.map((c) => c.name)).toEqual(['Hit', 'Mine']);
    expect(r.anotherSong.toNext).toEqual([{ n: 1, name: 'Other Song.wav' }]);
    expect(lastReaper().level).toBe('warn');
    expect(lastReaper().msg).toContain('1 outside the song left out (1 where "Other Song.wav" plays over it — that song\'s, its item starts later)');
    const o = await importReaper(B_ID, 'mix.rpp', mix);
    expect(songDataFor(B_ID).cues.map((c) => [c.name, c.t])).toEqual([['PYRO · Flames', 3]]);
    expect(o.anotherSong.fromPrev).toEqual({ n: 1, name: 'Show Song.wav' });
    expect(lastReaper().msg).toContain('1 where "Show Song.wav" still plays taken as this song\'s — it starts later');
  });

  it('a CSV after a .rpp whose song item sits at 0:04: the cue the .rpp placed keeps its nudge, and the LOG says what the list could not move [round 2 R12]', async () => {
    const at4 = ['<REAPER_PROJECT 0.1 "7.20/win64" 1724271990', '  MARKER 1 14 "Hit" 0',
      '  <TRACK', '    <ITEM', '      POSITION 4', '      LENGTH 20', '      <SOURCE WAVE', '        FILE "C:\\Audio\\Show Song.wav"', '      >', '    >', '  >', '>'].join('\n');
    await importReaper(A_ID, 'show.rpp', at4);
    const hit = E.cues.find((c) => c.name === 'Hit')!;
    expect(hit.t).toBe(10);
    hit.t = 10.2;
    // the programmer sends the marker list only, with M1 moved a second later in the project
    const r = await importReaper(A_ID, 'show markers.csv', '#,Name,Start,End,Length\nM1,Hit,0:15.000,,\n');
    expect(r).toMatchObject({ changed: false, cues: { timesKept: 1, updated: 0 } });
    expect(E.cues.find((c) => c.name === 'Hit')!.t).toBe(10.2);
    expect(lastReaper().level).toBe('warn');
    expect(lastReaper().msg).toBe('"Show Song" · from show markers.csv · nothing changed — the song already has these cues and sections · 1 cue placed by the .rpp left where it is — this file cannot tell where the song\'s item is, and it does not start at REAPER\'s 0:00 (import the .rpp to move it)');
  });

  it('a CSV is read from REAPER\'s 0:00: a warning that says so, and the first three cues in the note', async () => {
    await importReaper(A_ID, 'show markers.csv', '#,Name,Start,End,Length\nM1,Intro hit,0:01.000,,\nM2,B,0:02.000,,\nM3,C,0:03.000,,\nM4,D,0:04.000,,\n');
    expect(lastReaper().level).toBe('warn');
    expect(lastReaper().msg).toContain('times read as if REAPER\'s 0:00 is the song\'s start — check one cue');
    expect(lastReaper().msg).toContain('no regions — the sections were left as they are');
    expect(useCueNote.getState().note!.lines.slice(0, 3)).toEqual(['M1 "Intro hit" → 0:01.00', 'M2 "B" → 0:02.00', 'M3 "C" → 0:03.00']);
  });

  it('three cues REAPER no longer has: removed, named in the note, their cards closed', async () => {
    const four = RPP(['  MARKER 1 1 "A" 0', '  MARKER 2 2 "B" 0', '  MARKER 3 3 "C" 0', '  MARKER 4 4 "D" 0']);
    await importReaper(A_ID, 'show.rpp', four);
    const gone = E.cues.find((c) => c.name === 'C')!.id;
    useApp.getState().openCueCard(gone);
    E.cueSel = gone;
    await importReaper(A_ID, 'show.rpp', RPP(['  MARKER 1 1 "A" 0']));
    expect(E.cues.map((c) => c.name)).toEqual(['A', 'Mine']);
    expect(useCueNote.getState().note!.lines).toContain('Removed: "B", "C", "D"');
    expect(lastReaper().level).toBe('warn');
    expect(useApp.getState().cueCards.some((c) => c.id === gone)).toBe(false);
    expect(E.cueSel).toBeNull();
  });

  it('a file on a network share is refused while the show streams', async () => {
    state.streaming = true;
    const e = await refusalOf(importReaperPath(A_ID, '\\\\server\\show\\show.rpp'));
    expect(e.code).toBe('R18');
    expect(lastReaper().msg).toBe('"Show Song" · show.rpp not imported — it is on a network share and the show is streaming — copy it to this computer first (a share that answers slowly would hold up every output)');
  });

  it('the song started while the library index was read: refused, nothing changes mid-song [0.40.0 review, 35]', async () => {
    state.onIndex = () => useTransport.setState({ playing: true });
    const e = await refusalOf(importReaper(A_ID, 'show.rpp', SHOW));
    expect(e.code).toBe('R17');
    expect(E.cues).toEqual([own()]);
    expect(songDataFor(A_ID).sectionsEdited).toBeFalsy();
  });

  it('a mapped network drive or a Mac network volume is refused while the show streams, through the host\'s drive check [0.40.0 review, 36]', async () => {
    state.native = true;
    state.streaming = true;
    await disk.writeText('Z:\\Show\\show.rpp', SHOW);
    state.volumes = { ok: true, volumes: [{ path: 'Z:\\Show\\show.rpp', present: true, root: 'Z:\\', kind: 'network' }] };
    expect((await refusalOf(importReaperPath(A_ID, 'Z:\\Show\\show.rpp'))).code).toBe('R18');
    expect((await refusalOf(importReaperPath(A_ID, '/Volumes/NAS/show.rpp'))).code).toBe('R18');
    // a drive the host could not check (its checks all wait on drives that do not answer) is refused, saying so
    state.volumes = { ok: false, error: 'busy' };
    const busy = await refusalOf(importReaperPath(A_ID, 'Z:\\Show\\show.rpp'));
    expect(busy.code).toBe('R18');
    expect(busy.message).toBe('its drive could not be checked — StruKture\'s drive checks are all waiting on a drive that does not answer, and the show is streaming — import it when the show is stopped');
    expect(E.cues).toEqual([own()]);
    // a drive of this computer is read
    state.volumes = { ok: true, volumes: [{ path: 'Z:\\Show\\show.rpp', present: true, root: 'Z:\\', kind: 'fixed' }] };
    expect((await importReaperPath(A_ID, 'Z:\\Show\\show.rpp')).cues.added).toBe(2);
  });

  it('a drive that does not answer holds one host check, however often it is imported from; a local file is not told it did not answer [round 2 R10]', async () => {
    state.native = true;
    state.streaming = true;
    await disk.writeText('C:\\Shows\\show.rpp', SHOW);
    let answerZ: (v: unknown) => void = () => undefined;
    const stuck = new Promise((resolve) => { answerZ = resolve; });
    const asked: string[] = [];
    // Z: (the NAS) never answers; the host's two checks are then both taken, so C: is answered 'busy'
    state.volumes = (args: unknown[]) => {
      const path = (args[0] as string[])[0];
      asked.push(path);
      return path.startsWith('Z:') ? stuck : { ok: false, error: 'busy' };
    };
    vi.useFakeTimers();
    try {
      for (let k = 0; k < 2; k++) {
        const p = refusalOf(importReaperPath(A_ID, 'Z:\\Show\\song markers.csv'));
        await vi.advanceTimersByTimeAsync(1600);
        const e = await p;
        expect(e.code).toBe('R18');
        expect(e.message).toContain('did not answer the check in 1.5 s');
      }
      // the second import from Z: waited on the first check: one host thread for that drive, not one per import
      expect(asked.filter((x) => x.startsWith('Z:'))).toHaveLength(1);
      // copied to this computer as the refusal said: refused only because the host could not check, saying so
      const local = await refusalOf(importReaperPath(A_ID, 'C:\\Shows\\show.rpp'));
      expect(local.message).not.toContain('did not answer the check');
      expect(local.message).toContain('import it when the show is stopped');
      expect(E.cues).toEqual([own()]);
    } finally {
      vi.useRealTimers();
      answerZ({ ok: true, volumes: [{ present: true, kind: 'network' }] });
      await stuck;
    }
  });

  it('a folder whose drive check hangs (a link to the NAS) does not refuse a file in another folder on that letter [round 3 S10]', async () => {
    state.native = true;
    state.streaming = true;
    await disk.writeText('C:\\Users\\fx\\Desktop\\show.rpp', SHOW);
    let answer: (v: unknown) => void = () => undefined;
    const stuck = new Promise((resolve) => { answer = resolve; });
    // C:\Shows is a directory link to the NAS, whose check hangs; the Desktop is on this computer
    const asked: string[] = [];
    state.volumes = (args: unknown[]) => {
      const path = (args[0] as string[])[0];
      asked.push(path);
      return path.startsWith('C:\\Shows\\') ? stuck : { ok: true, volumes: [{ path, present: true, root: 'C:\\', kind: 'fixed' }] };
    };
    try {
      vi.useFakeTimers();
      const p = refusalOf(importReaperPath(A_ID, 'C:\\Shows\\song markers.csv'));
      await vi.advanceTimersByTimeAsync(1600);
      expect((await p).message).toContain('did not answer the check in 1.5 s');
      vi.useRealTimers();
      // the file on this computer is asked about on its own, and imported
      const r = await importReaperPath(A_ID, 'C:\\Users\\fx\\Desktop\\show.rpp');
      expect(r.cues.added).toBe(2);
      expect(asked).toEqual(['C:\\Shows\\song markers.csv', 'C:\\Users\\fx\\Desktop\\show.rpp']);
    } finally {
      vi.useRealTimers();
      answer({ ok: true, volumes: [{ present: true, kind: 'network' }] });
      await stuck;
    }
  });

  it('a path on this computer is read from disk', async () => {
    await disk.writeText('/in/show.rpp', SHOW);
    const r = await importReaperPath(A_ID, '/in/show.rpp');
    expect(r.cues.added).toBe(2);
  });
});

describe('importReaper into a song that is not active', () => {
  it('its own data changes, the active song does not; undo waits until that song is active', async () => {
    const r = await importReaper(B_ID, 'other.rpp', RPP(['  MARKER 1 3 "Hit" 0', '  MARKER 1 0 "A" 1', '  MARKER 1 20 "" 1']));
    expect(r.active).toBe(false);
    expect(songDataFor(B_ID).cues.map((c) => c.name)).toEqual(['Hit']);
    expect(songDataFor(B_ID).analysis!.sections.map((s) => s.name)).toEqual(['A']);
    expect(E.songId).toBe(A_ID);
    expect(E.cues).toEqual([own()]);
    expect(pendingSongRecords()).toBeGreaterThan(0);
    expect(lastReaper().msg).toContain('no item plays Other Song.wav — times read from the project start');
    expect(lastReaper().level).toBe('warn');
    expect(undo()).toBe(false);
    expect(songDataFor(B_ID).cues).toHaveLength(1);
    setActiveSong(B_ID);
    expect(undo()).toBe(true);
    expect(songDataFor(B_ID).cues).toEqual([]);
  });

  it('with only the song library\'s cached analysis: its sections are the song\'s own copy, and nothing is loaded', async () => {
    songDataFor(B_ID).analysis = null;
    state.cache.set(B_ID, fakeAnalysis());
    const r = await importReaper(B_ID, 'other.rpp', RPP(['  MARKER 1 0 "A" 1', '  MARKER 1 12 "" 1']));
    expect(r.sections).toEqual({ count: 2, gaps: 1, overlapped: 0 });
    expect(songDataFor(B_ID).sections!.map((s) => s.name)).toEqual(['A', 'GAP']);
    expect(songDataFor(B_ID).analysis).toBeNull();
    expect(useApp.getState().activeSong).toBe(0);
    expect(E.songId).toBe(A_ID);
  });

  it('undone once the song is loaded: its sections are its analysis\' own again, not REAPER\'s [0.40.0 review, 14]', async () => {
    songDataFor(B_ID).analysis = null;
    state.cache.set(B_ID, fakeAnalysis());
    await importReaper(B_ID, 'other.rpp', RPP(['  MARKER 1 0 "A" 1', '  MARKER 1 12 "" 1']));
    // the song loads (undo waits for that): its analysis, and its own sections laid over it as songs.ts does
    const d = songDataFor(B_ID);
    const A = fakeAnalysis();
    d.analysis = A;
    A.sections.length = 0; A.sections.push(...d.sections!); d.sections = A.sections;
    setActiveSong(B_ID);
    expect(A.sections.map((s) => s.name)).toEqual(['A', 'GAP']);
    expect(undo()).toBe(true);
    expect(A.sections.map((s) => s.name)).toEqual(['INTRO', 'DROP', 'OUTRO']);
    expect(d.sections).toBeUndefined();
    expect(!!d.sectionsEdited).toBe(false);
    expect(redo()).toBe(true);
    expect(A.sections.map((s) => s.name)).toEqual(['A', 'GAP']);
  });

  it('with no analysis anywhere: the cues come in, the regions are left with why', async () => {
    songDataFor(B_ID).analysis = null;
    const r = await importReaper(B_ID, 'other.rpp', RPP(['  MARKER 1 3 "Hit" 0', '  MARKER 1 0 "A" 1', '  MARKER 1 12 "" 1']));
    expect(r.sections).toBeNull();
    expect(songDataFor(B_ID).cues).toHaveLength(1);
    expect(songDataFor(B_ID).sections).toBeUndefined();
    expect(lastReaper().msg).toContain('regions left — it is not analysed yet — load it in SET LIST, then import again');
  });

  it('a song the library holds back is refused, saying why', async () => {
    const held: UnreadableRecord[] = [{ recordPath: '/Users/test/Documents/StruKture/Songs/Other Song/song.json', dir: '/Users/test/Documents/StruKture/Songs/Other Song', name: 'Other Song', reason: 'it is locked by another program' }];
    state.held.set(B_ID, held);
    const e = await refusalOf(importReaper(B_ID, 'other.rpp', SHOW));
    expect(e.code).toBe('R12');
    expect(songDataFor(B_ID).cues).toEqual([]);
    expect(lastReaper().level).toBe('warn');
    expect(lastReaper().msg).toContain(heldBackWhy(held));
    expect(lastReaper().msg).toContain('make it readable, then import again');
  });
});

describe('exportReaper', () => {
  async function withLibraryFolder(): Promise<string> {
    expect(await writeSongRecord(A_ID)).not.toBeNull();
    await libraryIndex(true);
    return '/Users/test/Documents/StruKture/Songs/Show Song/Reaper';
  }

  it('writes the .rpp, the CSV and the .mid into the song\'s Reaper folder and numbers the cues — no undo step', async () => {
    const dir = await withLibraryFolder();
    const depth = undoDepth();
    const r = (await exportReaper(A_ID, { platform: 'win', now: 1 }))!;
    expect(r.files).toEqual([{ format: 'rpp', path: `${dir}/Show Song.rpp` }, { format: 'csv', path: `${dir}/Show Song markers.csv` }, { format: 'mid', path: `${dir}/Show Song markers.mid` }]);
    expect(r).toMatchObject({ songId: A_ID, folder: dir, markers: 1, regions: 3, bpm: 120, leadInSec: null, linked: 1 });
    expect(await disk.readText(`${dir}/Show Song.rpp`)).toContain('  MARKER 1 5 "Mine" 0 ');
    expect(await disk.readText(`${dir}/Show Song markers.csv`)).toContain('M1,Mine,0:05.000,,');
    expect((await disk.readBinary(`${dir}/Show Song markers.mid`))[0]).toBe(0x4d);
    expect(E.cues[0].src).toEqual({ kind: 'reaper', key: 'm1', name: 'Mine' });
    expect(undoDepth()).toBe(depth);
    expect(lastReaper()).toMatchObject({ level: 'info', msg: `"Show Song" · REAPER files → ${dir} · Show Song.rpp, Show Song markers.csv, Show Song markers.mid · 1 marker, 3 regions · 120 BPM · 1 cue numbered M1 so importing the file back updates them · marker colours in this computer's byte order (Windows) — REAPER on the other system shows them swapped` });
    // a second export keeps the first .rpp as .bak, and the numbered cue keeps its number
    await exportReaper(A_ID, { platform: 'win', now: 2 });
    expect((await disk.stat(`${dir}/Show Song.rpp.bak`)).exists).toBe(true);
    expect(lastReaper().msg).toContain('the previous Show Song.rpp kept as Show Song.rpp.bak');
    expect(lastReaper().msg).not.toContain('numbered');
    // the file back: the exported cue is updated in place, not added again
    const back = await importReaper(A_ID, 'Show Song.rpp', await disk.readText(`${dir}/Show Song.rpp`));
    expect(back.cues).toMatchObject({ added: 0, unchanged: 1 });
    expect(E.cues).toHaveLength(1);
  });

  it('TO REAPER again never loses the project REAPER saved: each one is kept under its own number [0.40.0 review, 9]', async () => {
    const dir = await withLibraryFolder();
    const rpp = `${dir}/Show Song.rpp`;
    await exportReaper(A_ID, { platform: 'win', now: 1 });
    // the programmer opens it in REAPER, adds tracks and FX, saves
    const saved1 = SHOW.replace('  TEMPO 120 4 4', '  TEMPO 120 4 4\n  SAMPLERATE 48000 0 0\n  <TRACK\n    NAME "Pyro clicks"\n    <FXCHAIN\n    >\n  >');
    await disk.writeText(rpp, saved1);
    const r = (await exportReaper(A_ID, { platform: 'win', now: 2 }))!;
    expect(r.reaperKept).toBe(`${dir}/Show Song backup 1.rpp`);
    expect(await disk.readText(`${dir}/Show Song backup 1.rpp`)).toBe(saved1);
    expect(await disk.readText(rpp)).toContain('"6.0/win64"');
    expect(lastReaper().msg).toContain('the Show Song.rpp REAPER saved is kept as Show Song backup 1.rpp — open it in REAPER to go on with that work');
    // saved in REAPER again, and exported again: the first backup stays as it was, the new one takes the next number
    const saved2 = saved1.replace('Pyro clicks', 'Pyro clicks 2');
    await disk.writeText(rpp, saved2);
    await exportReaper(A_ID, { platform: 'win', now: 3 });
    expect(await disk.readText(`${dir}/Show Song backup 1.rpp`)).toBe(saved1);
    expect(await disk.readText(`${dir}/Show Song backup 2.rpp`)).toBe(saved2);
    // StruKture's own file over StruKture's own: the single .bak as before, no new number
    const r3 = (await exportReaper(A_ID, { platform: 'win', now: 4 }))!;
    expect(r3.reaperKept).toBeNull();
    expect((await disk.stat(`${dir}/Show Song backup 3.rpp`)).exists).toBe(false);
    expect((await disk.stat(`${dir}/Show Song.rpp.bak`)).exists).toBe(true);
  });

  it('a marker CSV the crew edited is kept under its own number and survives later exports; StruKture\'s own keeps one .bak [round 2 R11]', async () => {
    const dir = await withLibraryFolder();
    const csv = `${dir}/Show Song markers.csv`;
    await exportReaper(A_ID, { platform: 'win', formats: ['csv'] });
    await exportReaper(A_ID, { platform: 'win', formats: ['csv'] });
    expect((await disk.stat(`${csv}.bak`)).exists).toBe(false);
    // the programmer re-exports the list from REAPER over it, with their edits
    const crew = '#,Name,Start,End,Length\nM1,Crew edit,0:05.000,,\n';
    await disk.writeText(csv, crew);
    const r = (await exportReaper(A_ID, { platform: 'win', formats: ['csv'] }))!;
    expect(r.csvKept).toBe(`${dir}/Show Song markers backup 1.csv`);
    expect(await disk.readText(`${dir}/Show Song markers backup 1.csv`)).toBe(crew);
    expect(lastReaper().msg).toContain('the Show Song markers.csv there is not one StruKture wrote since it started (REAPER\'s, the crew\'s, or an earlier run\'s export) — kept as Show Song markers backup 1.csv');
    // a cue nudged, TO REAPER again: StruKture's own previous list goes to the .bak, the crew's list stays
    const before = await disk.readText(csv);
    E.cues[0].t = 6;
    const r2 = (await exportReaper(A_ID, { platform: 'win', formats: ['csv'] }))!;
    expect(r2.csvKept).toBeNull();
    expect(await disk.readText(`${csv}.bak`)).toBe(before);
    expect(await disk.readText(`${dir}/Show Song markers backup 1.csv`)).toBe(crew);
    expect((await disk.stat(`${dir}/Show Song markers backup 2.csv`)).exists).toBe(false);
    expect(lastReaper().msg).toContain('the previous Show Song markers.csv kept as Show Song markers.csv.bak');
  });

  it('on the host, which writes CRLF line ends, TO REAPER again knows its own CSV: no numbered copy of it, the one .bak when a cue moved, no blame in the LOG [round 3 S1/S7]', async () => {
    // the host's store: JUCE's replaceWithText writes every \n as \r\n, and a read hands the bytes back as they are
    class HostLineEnds extends MemoryFileStore {
      override async writeText(path: string, text: string, backup = false): Promise<void> { return super.writeText(path, text.replace(/\r?\n/g, '\r\n'), backup); }
    }
    disk = new HostLineEnds();
    setFileStore(disk);
    const dir = await withLibraryFolder();
    const csv = `${dir}/Show Song markers.csv`;
    const backup1 = `${dir}/Show Song markers backup 1.csv`;
    await exportReaper(A_ID, { platform: 'win', formats: ['csv'] });
    expect(await disk.readText(csv)).toContain('\r\n');
    // nothing changed: nothing kept
    const again = (await exportReaper(A_ID, { platform: 'win', formats: ['csv'] }))!;
    expect(again.csvKept).toBeNull();
    expect((await disk.stat(backup1)).exists).toBe(false);
    expect((await disk.stat(`${csv}.bak`)).exists).toBe(false);
    // the list saved again with a byte-order mark and trailing spaces, no edit: still StruKture's own
    await disk.writeText(csv, `\uFEFF${(await disk.readText(csv)).replace(/\r\n/g, '  \n')}`);
    expect((await exportReaper(A_ID, { platform: 'win', formats: ['csv'] }))!.csvKept).toBeNull();
    // a cue nudged: StruKture's previous list goes to the one .bak, and the LOG says so
    E.cues[0].t = 6;
    const moved = (await exportReaper(A_ID, { platform: 'win', formats: ['csv'] }))!;
    expect(moved.csvKept).toBeNull();
    expect((await disk.stat(backup1)).exists).toBe(false);
    expect((await disk.stat(`${csv}.bak`)).exists).toBe(true);
    expect(lastReaper().msg).toContain('the previous Show Song markers.csv kept as Show Song markers.csv.bak');
    expect(lastReaper().msg).not.toContain('not one StruKture wrote');
    // the crew's edit is still kept under its own number
    await disk.writeText(csv, '#,Name,Start,End,Length\nM1,Crew edit,0:06.000,,\n');
    expect((await exportReaper(A_ID, { platform: 'win', formats: ['csv'] }))!.csvKept).toBe(backup1);
  });

  it('no library folder: a person is asked where to save; a model is refused (E1)', async () => {
    state.native = true;
    state.pick = '/picked/My Show.rpp';
    const r = (await exportReaper(A_ID, { dialog: true, platform: 'swell', now: 1 }))!;
    expect(state.calls).toContain('pickSaveFile');
    expect(r.files.map((f) => f.path)).toEqual(['/picked/My Show.rpp', '/picked/My Show markers.csv', '/picked/My Show markers.mid']);
    expect(await disk.readText('/picked/My Show.rpp')).toContain('"6.0/macOS-arm64"');
    state.pick = '';
    expect(await exportReaper(A_ID, { dialog: true })).toBeNull();
    expect(lastReaper().msg).toBe('"Show Song" · REAPER export cancelled');
    const e = await refusalOf(exportReaper(A_ID, { by: 'mcp' }));
    expect(e.code).toBe('E1');
    expect(lastReaper()).toMatchObject({ level: 'warn', msg: '"Show Song" has no song library folder yet — use Export for REAPER in its ⋯ menu (it asks where to save), or let the library write its record first (mcp)' });
  });

  it('an undo across TO REAPER keeps the numbers: the programmer\'s edited file updates the same cues [0.40.0 review, 13/16]', async () => {
    const dir = await withLibraryFolder();
    songDataFor(A_ID).cues = E.cues = [own(), { id: 'drop', t: 10, name: 'Drop', dept: 'general', notes: '' }];
    // any step taken before the export, then the export, then Ctrl+Z
    await importReaper(A_ID, 'regions.rpp', RPP(['  MARKER 1 0 "VERSE" 1', '  MARKER 1 20 "" 1']));
    await exportReaper(A_ID, { platform: 'win', now: 1 });
    expect(E.cues.map((c) => c.src?.key)).toEqual(['m1', 'm2']);
    expect(undo()).toBe(true);
    expect(E.cues.map((c) => c.src?.key)).toEqual(['m1', 'm2']);
    expect(redo()).toBe(true);
    expect(E.cues.map((c) => c.src?.key)).toEqual(['m1', 'm2']);
    // the programmer moves M2 "Drop" from 0:10 to 0:11 and saves: the cue moves, nothing is added
    const edited = (await disk.readText(`${dir}/Show Song.rpp`)).replace('MARKER 2 10 "Drop"', 'MARKER 2 11 "Drop"');
    const back = await importReaper(A_ID, 'Show Song.rpp', edited);
    expect(back.cues).toMatchObject({ added: 0, updated: 1 });
    expect(E.cues.map((c) => [c.name, c.t])).toEqual([['Mine', 5], ['Drop', 11]]);
  });

  it('an undo across TO REAPER keeps the number it gave a repeated marker: the moved marker updates that cue, and the import is still undone [round 2 R1]', async () => {
    const dir = await withLibraryFolder();
    // the crew's CSV uses M5 twice: Verse's key is m5.2
    await importReaper(A_ID, 'crew markers.csv', '#,Name,Start,End,Length\nM5,Intro,0:03.000,,\nM5,Verse,0:07.000,,\n');
    const verse = E.cues.find((c) => c.name === 'Verse')!;
    expect(verse.src!.key).toBe('m5.2');
    // any step, then TO REAPER, then Ctrl+Z on that step
    pushUndo({ label: 'rename cue' });
    E.cues.find((c) => c.id === 'mine')!.name = 'Mine!';
    await exportReaper(A_ID, { platform: 'win', formats: ['csv'] });
    const written = await disk.readText(`${dir}/Show Song markers.csv`);
    expect(written).toContain('M7,Verse,0:07.000,,');
    expect(undo()).toBe(true);
    expect(E.cues.find((c) => c.id === 'mine')!.name).toBe('Mine');
    expect(E.cues.find((c) => c.id === verse.id)!.src).toMatchObject({ key: 'm5.2', link: 'm7' });
    // the programmer moves M7 "Verse" from 0:07 to 0:12.5: the same cue moves (its id kept), nothing added or removed
    const back = await importReaper(A_ID, 'Show Song markers.csv', written.replace('M7,Verse,0:07.000,,', 'M7,Verse,0:12.500,,'));
    expect(back.cues).toMatchObject({ added: 0, updated: 1, removed: 0 });
    expect(E.cues.map((c) => [c.name, c.t])).toEqual([['Intro', 3], ['Mine', 5], ['Verse', 12.5]]);
    expect(E.cues.find((c) => c.name === 'Verse')!.id).toBe(verse.id);
  });

  it('the number TO REAPER gave a repeated marker is no edit: the import before it is still undone [round 2 R1]', async () => {
    await withLibraryFolder();
    await importReaper(A_ID, 'crew markers.csv', '#,Name,Start,End,Length\nM5,Intro,0:03.000,,\nM5,Verse,0:07.000,,\n');
    await exportReaper(A_ID, { platform: 'win', formats: ['csv'] });
    expect(E.cues.find((c) => c.name === 'Verse')!.src).toMatchObject({ key: 'm5.2', link: 'm7' });
    expect(undo()).toBe(true);
    expect(E.cues.map((c) => c.name)).toEqual(['Mine']);
  });

  it('a step taken before an export\'s numbering is still undone after it (X4)', async () => {
    await withLibraryFolder();
    const r = runUndoTransaction({
      label: 'adopt', songIds: [A_ID],
      capture: () => E.cues.map((c) => ({ ...c })),
      restore: (s) => { for (const c of s) { const live = E.cues.find((x) => x.id === c.id); if (live) live.name = c.name; } },
      signature: () => JSON.stringify(E.cues.map(cueSigOf)),
      apply: () => { E.cues[0].name = 'Adopted'; },
    });
    expect(r.changed).toBe(true);
    await exportReaper(A_ID, { platform: 'win', formats: ['rpp'] });
    expect(E.cues[0].src).toEqual({ kind: 'reaper', key: 'm1', name: 'Adopted' });
    expect(undo()).toBe(true);
    expect(E.cues[0].name).toBe('Mine');
  });
});
