import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// (the settings and the app store first: the engine's import cycles load in the app's order)
import { defaultSettings, useSettings } from '@/settings/settings';
import { useApp } from '@/store/app';
import { allSongData, E, setActiveSong, songDataFor } from './state';
import { setMappings } from './routing';
import {
  duration, isScrubbing, pause, play, playheadOffset, scrubEnd, scrubMove, scrubStart, seekTo, setLoopIn, setLoopOut, setLoopRange, toggleLoop, togglePlay,
  transportGuardWhy, useTransport, withJumpCause,
} from './clock';
import { closeTempoEditor, fillerGridRefusal, openTempoEditor, setSongTempoMap, useTempo } from './tempo';
import { alignGridToKick, setGridOffset } from './gridNudge';
import { cueRefusedForFiller, generateCues } from './cues';
import { importReaper } from './reaperImport';
import {
  activeFillerEntry, fillerAnalysis, fillerIsActiveEntry, fillerRunning, fillerStoppedPlayRefused, fillerTick, FILLER_LOOP_REFUSED, FILLER_PLAY_REFUSED,
  FILLER_SEEK_REFUSED, resetFillersForTest,
} from './fillers';
import { addFiller, removeFiller, setFillerValue, startFiller, updateFiller } from './fillerEdits';
import { kfJumpSection, kfRangeStep } from './kfView';
import { handleMcpRequest } from './mcp';
import { FILLER_MIDI_PREFIX, setMidiMap, useMidi } from './midi';
import { setMoods } from './moods';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { newTransportApp } from '@/settings/transportPresets';
import { logEntries } from '@/log/log';
import type { Analysis } from './analysis';

/**
 * FILLER [0.58.0] — what a filler as the active entry (running, or stopped by PANIC) keeps off the transport: PLAY, the
 * operator's seeks and scrubs, the loop points (clock.ts's guard, installed by engine/fillers.ts), each refusal one LOG
 * line folded while it repeats; KEYFRAMES PgUp / PgDn move only the view; the MCP says why as an error. DECK SYNC's, TC
 * FOLLOW's and BACKUP's re-seeks are never kept off, and a song plays, seeks and loops as before with fillers in the set
 * list. Also: a LOOP or BPM change keeps the transport bar's length the loop's, REMOVE forgets the filler's learned MIDI
 * button, and a Notch layer cleared logs that there is none.
 */
let nowMs = 1000;
beforeEach(() => {
  nowMs = 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
  setFileStore(new MemoryFileStore());
  useSettings.getState().replace(defaultSettings());
  useApp.setState({ songs: [], activeSong: 0, ready: true, midiLearn: null });
  allSongData().clear();
  setActiveSong(null);
  resetFillersForTest();
  setMappings([]);
  setMoods([]);
  setMidiMap({});
  useTransport.setState({ playing: false, dur: 60, loopA: null, loopB: null, loopOn: false });
  withJumpCause('deck', () => seekTo(0));
});
afterEach(() => { pause(); vi.restoreAllMocks(); });

/** a song with an analysis the engine holds (set active by hand: no audio to decode in a test) */
function song(id = 'song_a', name = 'Night Drive'): void {
  useApp.getState().addSong({ id, name, dur: 20, bpm: 120, nEv: 0, source: `C:\\Music\\${name}.wav` }, { activate: false });
  songDataFor(id).analysis = fillerAnalysis({ bars: 10, bpm: 120 }) as Analysis;   // any analysis: 20 s at 120 BPM
}
function activateSongByHand(id: string): void {
  setActiveSong(id);
  useApp.setState({ activeSong: useApp.getState().songs.findIndex((s) => s.id === id) });
}
const lastLogId = () => logEntries().at(-1)?.id ?? 0;
const msgsSince = (mark: number) => logEntries().filter((e) => e.id > mark).map((e) => e.msg);
const posRev = () => useTransport.getState().posRev;
/** a press on a 100 px wide strip at x (scrubStart's own reading of the element) */
function press(x: number): PointerEvent {
  const el = document.createElement('div');
  el.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 10, right: 100, bottom: 10, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
  return { currentTarget: el, clientX: x, pointerId: 1 } as unknown as PointerEvent;
}
async function panicNow(): Promise<void> {
  const { panic } = await import('./perform');
  panic();
}
/** the contract's texts (C2, C3, C4), as the LOG and the MCP give them */
const PLAY_RUNNING = 'a FILLER is running on the live beat — it has no song to play; pick a song in the SET LIST to play it';
const playStopped = (name: string) => `"${name}" is a FILLER — it has no song to play: click it to start it again, or pick a song in the SET LIST`;
const SEEK = 'a FILLER plays on the live beat and has no playhead to move';
const LOOP = 'a FILLER loops its own LOOP bars (its ⋯); loop points belong to songs';
const CUE = 'a FILLER has no cues; CUE CALLER calls the songs\' cues';
const mcp = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await handleMcpRequest('tools/call', { name, arguments: args })) as { content: { text: string }[]; isError: boolean };
  return { error: r.isError, text: r.content[0].text };
};

describe('C1: the active entry is a filler — running, or stopped by PANIC', () => {
  it('a running filler; the filler PANIC stopped (its row stays the set list\'s active one); never a song', async () => {
    song();
    activateSongByHand('song_a');
    const f = addFiller('FILLER CHILL');
    expect(fillerIsActiveEntry()).toBe(false);
    for (const a of ['PLAY', 'SEEK', 'SCRUB', 'LOOP IN', 'LOOP OUT', 'LOOP'] as const) expect(transportGuardWhy(a)).toBeNull();
    await startFiller(f.id);
    expect(activeFillerEntry()).toMatchObject({ song: { id: f.id }, running: true });
    expect([FILLER_PLAY_REFUSED, FILLER_SEEK_REFUSED, FILLER_LOOP_REFUSED, fillerStoppedPlayRefused('FILLER CHILL')]).toEqual([PLAY_RUNNING, SEEK, LOOP, playStopped('FILLER CHILL')]);
    await panicNow();
    expect(fillerRunning()).toBe(false);
    expect(E.songId).toBeNull();
    expect(activeFillerEntry()).toMatchObject({ song: { id: f.id }, running: false });
    activateSongByHand('song_a');
    expect(fillerIsActiveEntry()).toBe(false);
  });
});

describe('C2: PLAY while the active entry is a filler', () => {
  it('running: refused — Space, ▶ and the MCP\'s play — with the one existing LOG line, folded while it repeats', async () => {
    const f = addFiller();
    await startFiller(f.id);
    const mark = lastLogId();
    play();
    togglePlay();
    play();
    expect(useTransport.getState().playing).toBe(false);
    const lines = msgsSince(mark);
    expect(lines).toEqual([`${PLAY_RUNNING} ×3`]);
  });

  it('stopped by PANIC: refused too, with its name — no silent clock runs over its loop under its name', async () => {
    const f = addFiller('FILLER CHILL');
    await startFiller(f.id);
    await panicNow();
    const mark = lastLogId();
    togglePlay();
    play();
    expect(useTransport.getState().playing).toBe(false);
    expect(msgsSince(mark)).toEqual([`${playStopped('FILLER CHILL')} ×2`]);
  });
});

describe('C3: the operator\'s seeks while the active entry is a filler', () => {
  it('a seek (the operator\'s: "locate") and a scrub are ignored with one LOG line; the transport sends no seek', async () => {
    const f = addFiller();
    await startFiller(f.id);
    const rev = posRev();
    const mark = lastLogId();
    seekTo(5);
    scrubStart(press(50), (px, r) => (px / r.width) * duration());
    scrubEnd();
    expect(isScrubbing()).toBe(false);
    expect(playheadOffset()).toBe(0);
    expect(posRev()).toBe(rev);
    expect(msgsSince(mark)).toEqual([`${SEEK} ×2`]);
  });

  it('DECK SYNC\'s ("deck"), TC FOLLOW\'s ("chase") and BACKUP\'s ("mirror", "takeover") re-seeks are never kept off', async () => {
    const f = addFiller('FILLER LONG', 'ui', { bars: 16, bpm: 120 });   // 32 s of loop: room for the seeks
    await startFiller(f.id);
    const mark = lastLogId();
    withJumpCause('deck', () => seekTo(3));
    expect(playheadOffset()).toBe(3);
    withJumpCause('chase', () => seekTo(4));
    expect(playheadOffset()).toBe(4);
    withJumpCause('mirror', () => seekTo(5));
    expect(playheadOffset()).toBe(5);
    withJumpCause('takeover', () => seekTo(6));
    expect(playheadOffset()).toBe(6);
    expect(msgsSince(mark).filter((m) => m.startsWith(SEEK))).toEqual([]);
  });

  it('stopped by PANIC: still ignored', async () => {
    const f = addFiller();
    await startFiller(f.id);
    await panicNow();
    const mark = lastLogId();
    seekTo(2);
    expect(playheadOffset()).toBe(0);
    expect(msgsSince(mark)).toEqual([SEEK]);
  });
});

describe('C4: loop points while the active entry is a filler', () => {
  it('I, O, L and a span loop (lyric, section, MCP) are refused with one LOG line; the song\'s loop stays as it was', async () => {
    const f = addFiller();
    await startFiller(f.id);
    const mark = lastLogId();
    setLoopIn(1);
    setLoopOut(2);
    toggleLoop();
    setLoopRange(1, 3);
    expect(useTransport.getState()).toMatchObject({ loopA: null, loopB: null, loopOn: false });
    expect(msgsSince(mark)).toEqual([`${LOOP} ×4`]);
  });
});

describe('songs are unaffected — a filler in the set list, a song the active entry', () => {
  it('PLAY, a seek, a scrub and the loop points work as before; nothing is refused', async () => {
    song();
    addFiller();
    activateSongByHand('song_a');
    useTransport.setState({ dur: 20 });
    const mark = lastLogId();
    seekTo(5);
    expect(playheadOffset()).toBe(5);
    scrubStart(press(50), (px, r) => (px / r.width) * duration());
    expect(playheadOffset()).toBe(10);
    scrubEnd();
    setLoopIn(2);
    setLoopOut(4);
    expect(useTransport.getState()).toMatchObject({ loopA: 2, loopB: 4, loopOn: true });
    toggleLoop();
    expect(useTransport.getState().loopOn).toBe(false);
    setLoopRange(6, 8);
    expect(useTransport.getState()).toMatchObject({ loopA: 6, loopB: 8, loopOn: true });
    play();
    expect(useTransport.getState().playing).toBe(true);
    pause();
    expect(msgsSince(mark).some((m) => m.includes('FILLER'))).toBe(false);
  });

  it('after the filler, back on the song: everything is the song\'s again', async () => {
    song();
    activateSongByHand('song_a');
    const f = addFiller();
    await startFiller(f.id);
    activateSongByHand('song_a');   // the engine takes the song (a set-list click, once its audio is in)
    expect(fillerRunning()).toBe(false);
    useTransport.setState({ dur: 20 });
    seekTo(7);
    expect(playheadOffset()).toBe(7);
    play();
    expect(useTransport.getState().playing).toBe(true);
  });
});

describe('C6: KEYFRAMES PgUp / PgDn and Shift-PgUp / Shift-PgDn while a filler runs move only the view', () => {
  it('no seek, no "playhead ›" LOG line — as while playing', async () => {
    const f = addFiller('FILLER LOOP', 'ui', { bars: 4, bpm: 120 });   // 16 beats, one section LOOP
    await startFiller(f.id);
    nowMs += 3000;   // six beats in
    fillerTick(nowMs);
    E.kfZoom = 4; E.kfOff = 8;   // four beats in view, from beat 8
    const rev = posRev();
    const mark = lastLogId();
    expect(kfJumpSection(-1)).toBe(true);
    expect(E.kfOff).toBe(0);
    expect(kfJumpSection(1)).toBe(false);
    E.kfOff = 8;
    expect(kfRangeStep(-1)).toBe(true);
    expect(E.kfOff).toBe(0);
    E.kfZoom = 1; E.kfOff = 0;
    expect(kfJumpSection(-1)).toBe(false);
    expect(playheadOffset()).toBe(0);
    expect(posRev()).toBe(rev);
    const lines = msgsSince(mark);
    expect(lines.some((m) => m.includes('playhead ›'))).toBe(false);
    expect(lines.some((m) => m.startsWith(SEEK))).toBe(false);
    expect(lines).toContain('view › LOOP · bar 1 (the playhead plays on)');
    expect(lines).toContain('no section after this');
    expect(lines.some((m) => /^range · .* · view › bar 1 \(the playhead plays on\)$/.test(m))).toBe(true);
    expect(lines).toContain('the whole loop is in view — while a FILLER runs PgUp / PgDn only move the view (the playhead plays on)');
  });
});

describe('the MCP\'s transport tool says a refusal as an error, never a success', () => {
  it('running: play, seek, stop and loop give the reason; pause is no refusal', async () => {
    const f = addFiller();
    await startFiller(f.id);
    expect(await mcp('transport', { action: 'play' })).toEqual({ error: true, text: PLAY_RUNNING });
    expect(await mcp('transport', { action: 'seek', t: 4 })).toEqual({ error: true, text: SEEK });
    expect(await mcp('transport', { action: 'stop' })).toEqual({ error: true, text: SEEK });
    expect(await mcp('transport', { action: 'loop', a: 1, b: 2 })).toEqual({ error: true, text: LOOP });
    expect((await mcp('transport', { action: 'pause' })).error).toBe(false);
    expect(useTransport.getState()).toMatchObject({ playing: false, loopA: null, loopB: null });
    expect(playheadOffset()).toBe(0);
  });

  it('stopped by PANIC: play says why (not "no analysed song is active")', async () => {
    const f = addFiller('FILLER CHILL');
    await startFiller(f.id);
    await panicNow();
    expect(await mcp('transport', { action: 'play' })).toEqual({ error: true, text: playStopped('FILLER CHILL') });
  });

  it('a song: seek and play as before', async () => {
    song();
    addFiller();
    activateSongByHand('song_a');
    useTransport.setState({ dur: 20 });
    expect((await mcp('transport', { action: 'seek', t: 4 })).error).toBe(false);
    expect(playheadOffset()).toBe(4);
    expect((await mcp('transport', { action: 'play' })).error).toBe(false);
    expect(useTransport.getState().playing).toBe(true);
  });
});

describe('C14: BPM / BEAT GRID over the MCP while the active entry is a filler', () => {
  it('set_tempo_map, set_grid_offset and align_grid are refused with the reason — running, and stopped by PANIC', async () => {
    const f = addFiller('FILLER CHILL');
    await startFiller(f.id);
    const why = '"FILLER CHILL" is a FILLER — it has no beat grid: its tempo is the BPM in its ⋯ and the live beat it follows';
    expect(await mcp('set_tempo_map', { ranges: [{ start: 0, bpm: 100 }] })).toEqual({ error: true, text: why });
    expect(await mcp('set_grid_offset', { offsetBeats: 0.5 })).toEqual({ error: true, text: why });
    expect(await mcp('align_grid', { t: 1 })).toEqual({ error: true, text: why });
    expect(E.A?.tempoMap).toBeUndefined();
    await panicNow();
    expect(await mcp('set_grid_offset', { offsetBeats: 0.5 })).toEqual({ error: true, text: why });
  });
});

describe('C15: LOOP or BPM changed while a filler runs — the transport bar\'s length follows', () => {
  it('its "/ length" is the loop\'s at the start and after each change; a filler not running leaves it alone', async () => {
    const f = addFiller('FILLER CHILL', 'ui', { bars: 4, bpm: 120 });
    const g = addFiller('FILLER PEAK', 'ui', { bars: 4, bpm: 120 });
    await startFiller(f.id);
    expect(duration()).toBeCloseTo(8, 9);
    updateFiller(f.id, { bars: 8 });
    expect(duration()).toBeCloseTo(16, 9);
    updateFiller(f.id, { bpm: 60 });
    expect(duration()).toBeCloseTo(32, 9);
    updateFiller(g.id, { bars: 1 });
    expect(duration()).toBeCloseTo(32, 9);
  });
});

describe('C12: REMOVE forgets the filler\'s learned MIDI button', () => {
  it('its binding goes (and a learn armed for it), the others stay; the removal\'s LOG line names it', async () => {
    const f = addFiller('FILLER CHILL');
    const g = addFiller('FILLER PEAK');
    setMidiMap({
      [FILLER_MIDI_PREFIX + f.id]: { type: 'note', ch: 9, note: 36 },
      [FILLER_MIDI_PREFIX + g.id]: { type: 'cc', ch: 0, cc: 20 },
      'filler:song': { type: 'note', ch: 9, note: 37 },
    });
    useApp.getState().setMidiLearn(FILLER_MIDI_PREFIX + f.id);
    const mark = lastLogId();
    expect(await removeFiller(f.id)).toBe(true);
    expect(Object.keys(useMidi.getState().map).sort()).toEqual([FILLER_MIDI_PREFIX + g.id, 'filler:song'].sort());
    expect(useApp.getState().midiLearn).toBeNull();
    expect(msgsSince(mark)).toContain('"FILLER CHILL" removed with its MIDI button N36·10');
    expect(await removeFiller(g.id)).toBe(true);
    expect(Object.keys(useMidi.getState().map)).toEqual(['filler:song']);
  });
});

describe('a Notch layer cleared in a filler\'s CUE', () => {
  it('logs the layer — "none" when cleared — not "its name"; a {song} value still falls back to the name', () => {
    const f = addFiller('FILLER CHILL');
    const notch = { ...newTransportApp('Notch', 'notch', '127.0.0.1', '9001', true), id: 'tapp_n', perSong: true };
    const la = { ...newTransportApp('LightAct', 'lightact', '127.0.0.1', '9002', true), id: 'tapp_l', perSong: true };
    useSettings.getState().update('transportApps', [notch, la]);
    const mark = lastLogId();
    setFillerValue(f.id, 'tapp_n', '3');
    setFillerValue(f.id, 'tapp_n', '');
    setFillerValue(f.id, 'tapp_l', '');
    expect(msgsSince(mark)).toEqual([
      'Notch · FILLER "FILLER CHILL" layer → 3',
      'Notch · FILLER "FILLER CHILL" layer → none',
      'LightAct · FILLER "FILLER CHILL" value → its name',
    ]);
  });
});

describe('the other ways in while a filler is the active entry [0.58.0 review]', () => {
  it('a scrub begun on a song and let go after a filler started (a MIDI pad, DECK SYNC, the MCP): no play under the filler, no seek', async () => {
    for (const playing of [true, false]) {
      resetFillersForTest();
      useApp.setState({ songs: [], activeSong: 0 });
      song();
      activateSongByHand('song_a');
      if (playing) play();
      const f = addFiller();
      scrubStart(press(25), (px, r) => (px / r.width) * duration());
      expect(isScrubbing()).toBe(true);
      await startFiller(f.id);
      const rev = posRev(), mark = lastLogId();
      scrubMove({ clientX: 60 } as PointerEvent);
      scrubEnd();
      expect([playing, isScrubbing(), useTransport.getState().playing, posRev()]).toEqual([playing, false, false, rev]);
      expect(msgsSince(mark).filter((m) => m.startsWith('play @'))).toEqual([]);
    }
  });

  it('the beat grid: every opener of BPM / BEAT GRID and WAVEFORM\'s grid moves are refused with the reason, running and after PANIC', async () => {
    const f = addFiller('FILLER CHILL');
    await startFiller(f.id);
    const why = '"FILLER CHILL" is a FILLER — it has no beat grid: its tempo is the BPM in its ⋯ and the live beat it follows';
    const map = JSON.stringify(E.A!.tempoMap ?? null);
    const mark = lastLogId();
    openTempoEditor(1);
    openTempoEditor();
    expect(useTempo.getState().open).toBe(false);
    expect(msgsSince(mark)).toEqual([`${why} ×2`]);                       // one line, folded while it repeats
    expect(() => setGridOffset(-1 / 16)).toThrow(why);
    expect(() => alignGridToKick(0.5)).toThrow(why);
    expect(() => setSongTempoMap([{ start: 0, bpm: 128 }])).toThrow(why);
    expect(JSON.stringify(E.A!.tempoMap ?? null)).toBe(map);
    await panicNow();
    expect(fillerGridRefusal()).toBe(why);
    song();
    activateSongByHand('song_a');
    expect(fillerGridRefusal()).toBeNull();
    openTempoEditor();
    expect(useTempo.getState().open).toBe(true);
    closeTempoEditor();
  });

  it('cues: M\'s refusal holds for CUE SHEET\'s + MARK, TIMELINE\'s double-click and the MCP\'s add_cue; a song takes them', async () => {
    const f = addFiller();
    await startFiller(f.id);
    const mark = lastLogId();
    expect(cueRefusedForFiller()).toBe(true);
    useApp.getState().addCueAt(1);
    expect(generateCues()).toBe(false);                                   // CUE SHEET › GENERATE: not four cues on the LOOP
    expect(E.cues).toEqual([]);
    expect(msgsSince(mark)).toEqual([`${CUE} ×3`]);                      // + MARK's ask, TIMELINE's, GENERATE's: one line, folded
    // a REAPER file's markers (CUE SHEET › FROM REAPER, the MCP's import_reaper): refused before the file is read
    await expect(importReaper(f.id, 'show.csv', '#,Name,Start\nM1,Drop,0:02.000\n')).rejects.toThrow('"FILLER 1" is a FILLER — it takes no cues or sections from a file; import into a song');
    expect(E.cues).toEqual([]);
    expect(await mcp('add_cue', { t: 1, name: 'drop' })).toEqual({ error: true, text: CUE });
    await panicNow();
    expect(await mcp('add_cue', { t: 1, name: 'drop' })).toEqual({ error: true, text: CUE });
    song();
    activateSongByHand('song_a');
    expect(cueRefusedForFiller()).toBe(false);
    expect((await mcp('add_cue', { t: 1, name: 'drop' })).error).toBe(false);
    expect(E.cues.map((c) => c.name)).toEqual(['drop']);
  });

  it('the MCP\'s transport says how to go back to a song after PANIC — activate_song, not start_filler {back: true}', async () => {
    const tool = (await import('./mcp')).TOOLS.find((t) => t.name === 'transport')!;
    expect(tool.description).toContain('activate_song goes back to a song (while the filler runs, start_filler {back: true} does too)');
  });
});
