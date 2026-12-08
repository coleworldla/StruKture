/**
 * FILLER [0.58.0], MOVE LIBRARY on a filler: PLAYHEAD is the running filler's place in its loop (as KEYFRAMES draws it),
 * SECTION falls back to the filler's one LOOP after a song's later section, a filler PANIC stopped takes no preview and no
 * placement (start it first), a copy the loop cuts short is said in the preview, SAME PLACE's skip names the section a
 * saved move came from, and Rotating says where REPEAT keeps it turning.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// (the settings and the app store first: the engine's import cycles load in the app's order)
import { defaultSettings, useSettings } from '@/settings/settings';
import { useApp } from '@/store/app';
import { allSongData, E, setActiveSong, songDataFor, type KfTrack } from '@/engine/state';
import { setMappings } from '@/engine/routing';
import { setMoods } from '@/engine/moods';
import { now } from '@/engine/clock';
import { FILLER_BARS, fillerAnalysis, fillerRunning, resetFillersForTest } from '@/engine/fillers';
import { addFiller, startFiller } from '@/engine/fillerEdits';
import { panic } from '@/engine/perform';
import { clearHistory, undoDepth } from '@/engine/notes';
import { emptyReuseLibrary, setProjectReuseLibrary } from '@/engine/reuseLibraryStore';
import { captureMove } from '@/engine/movesLibrary';
import { getMovePreset } from '@/engine/movePresets';
import { sampleKeys } from '@/engine/parameterEvaluation';
import type { SavedMove } from '@/engine/reuseTypes';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { LibraryPanel } from './Library';

let host: HTMLDivElement, root: Root;
let ms = 1000;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  ms = 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => ms);
  setFileStore(new MemoryFileStore());
  useSettings.getState().replace(defaultSettings());
  clearHistory(); allSongData().clear(); localStorage.clear();
  setProjectReuseLibrary(emptyReuseLibrary());
  useApp.setState({ songs: [], activeSong: 0, kfSel: null, kfSnap: false, ready: true });
  setActiveSong(null);
  resetFillersForTest();
  setMappings([]); setMoods([]);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount()); host.remove();
  vi.unstubAllGlobals(); vi.restoreAllMocks();
});

const mount = () => act(() => root.render(<LibraryPanel />));
function click(text: string) { const b = [...host.querySelectorAll('button')].find((x) => x.textContent === text); if (!b) throw new Error(`Missing ${text}: ${host.textContent}`); act(() => b.click()); }
function choose(label: string, value: string) { const s = host.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!; act(() => { s.value = value; s.dispatchEvent(new Event('change', { bubbles: true })); }); }
function pick(name: string) { const b = [...host.querySelectorAll<HTMLButtonElement>('.reuse-entry')].find((x) => x.querySelector('b')?.textContent === name); if (!b) throw new Error(`Missing entry ${name}`); act(() => b.click()); }
const message = () => host.querySelector('.reuse-message')?.textContent ?? '';
const said = '"FILLER 1" is stopped — start it first (click it in the SET LIST): a FILLER’s lanes are in KEYFRAMES only while it runs.';
const previewText = () => host.querySelector('.reuse-preview')?.textContent ?? null;
async function runFiller(bars: number) {
  const f = addFiller('FILLER 1', 'ui', { bars, bpm: 120 });
  await act(async () => { await startFiller(f.id); });
  expect(E.songId).toBe(f.id);
  return f;
}

describe('MOVE LIBRARY on a running filler [0.58.0]', () => {
  it('PLAYHEAD is where the filler is in its loop: a 4-bar filler at 120 BPM, 5 s in, takes the move at beat 10', async () => {
    const f = await runFiller(4);
    ms += 5000;                                                    // ten beats at 120 BPM, inside the 16-beat loop
    mount(); pick('Linear open');                                  // a one-bar ramp from 0 to 1, on the selected lane (kt1)
    click('PREVIEW'); click('PLACE MOVE');
    expect(message()).toBe('Saved.');
    const keys = songDataFor(f.id).kfTracks[0].keys;
    expect(sampleKeys(keys, 10, false)).toBeCloseTo(0, 9);
    expect(sampleKeys(keys, 12, false)).toBeCloseTo(0.5, 9);       // the ramp's middle: beat 12, not beat 2
    expect(sampleKeys(keys, 2, false)).toBeCloseTo(0, 9);
    expect(now()).toBe(0);                                         // the stopped transport never moved
  });

  it('PLAYHEAD with SNAP on, in the loop’s last half beat: the loop’s start, where it wraps — never "no room left in the song"', async () => {
    const f = await runFiller(1);                                  // 4 beats at 120 BPM
    useApp.setState({ kfSnap: true });                             // GRID ½ BEAT: 3.8 beats snaps to 4, the loop's end
    ms += 1900;
    mount(); pick('Linear open');
    click('PREVIEW');
    expect(message()).toBe('');                                    // it read "There is less than 0.02 beat left in the song."
    expect(previewText()).toContain('1 lane · 1 placement');
    click('PLACE MOVE');
    expect(message()).toBe('Saved.');
    const keys = songDataFor(f.id).kfTracks[0].keys;
    expect(sampleKeys(keys, 0, false)).toBeCloseTo(0, 9);
    expect(sampleKeys(keys, 2, false)).toBeCloseTo(0.5, 9);        // the ramp from the loop's start
  });

  it('SECTION after a song’s third section is the filler’s LOOP: shown, previewed and placed', async () => {
    useApp.getState().addSong({ id: 'song', name: 'Night Drive', dur: 32, bpm: 120, source: 'night.wav', nEv: 0 });
    const d = songDataFor('song');
    const A = fillerAnalysis({ bars: 16, bpm: 120 });              // a 64-beat timing for the song
    A.sections = [{ start: 0, end: 8, e: 0, name: 'INTRO', color: '#fff' }, { start: 8, end: 16, e: 0, name: 'VERSE', color: '#fff' }, { start: 16, end: 32, e: 0, name: 'CHORUS', color: '#fff' }];
    d.analysis = A; d.kfTracks = [{ id: 'a', name: 'a', addr: '', color: '#fff', smooth: false, keys: [] }];
    setActiveSong('song'); useApp.setState({ activeSong: 0, kfSel: 'a' });
    mount(); pick('Linear open');
    choose('Move destination', 'section'); choose('Destination section', '2');
    click('PREVIEW'); expect(previewText()).toContain('1 lane · 1 placement'); click('CANCEL');
    const f = addFiller('FILLER 1', 'ui', { bars: 4, bpm: 120 });
    await act(async () => { await startFiller(f.id); });
    pick('Linear open');                                           // a new entry starts with nothing selected
    const sel = host.querySelector<HTMLSelectElement>('select[aria-label="Destination section"]')!;
    expect([sel.value, [...sel.options].map((o) => o.textContent)]).toEqual(['0', ['LOOP']]);
    click('PREVIEW');
    expect(message()).toBe('');                                    // it read "No matching section exists in this song."
    expect(previewText()).toContain('1 lane · 1 placement');
    click('PLACE MOVE');
    expect(sampleKeys(songDataFor(f.id).kfTracks[0].keys, 2, false)).toBeCloseTo(0.5, 9);
    expect(d.kfTracks[0].keys).toEqual([]);                        // the song's CHORUS is untouched
  });

  it('a filler PANIC stopped takes no preview and no placement — start it first; started again, it takes the move', async () => {
    const f = await runFiller(4);
    mount(); pick('Linear open');
    click('PREVIEW'); expect(previewText()).toContain('1 lane · 1 placement');
    act(() => { panic(); });
    const app = useApp.getState();
    expect(fillerRunning()).toBe(false); expect(app.songs[app.activeSong].id).toBe(f.id);   // the row stays the active one
    expect(previewText()).toBeNull();                              // the preview made while it ran went with it, PLACE MOVE too
    expect([...host.querySelectorAll('button')].some((b) => b.textContent === 'PLACE MOVE')).toBe(false);
    const before = JSON.stringify(songDataFor(f.id).kfTracks);
    click('PREVIEW');
    expect(message()).toBe(said); expect(previewText()).toBeNull();
    expect(host.textContent).toContain(said);                      // DESTINATION LANES says it too, not "Add a lane in KEYFRAMES"
    expect(host.textContent).not.toContain('Add a lane in KEYFRAMES');
    choose('Move destination', 'section'); click('PREVIEW'); expect(message()).toBe(said);
    expect(JSON.stringify(songDataFor(f.id).kfTracks)).toBe(before); expect(undoDepth()).toBe(0);
    await act(async () => { await startFiller(f.id); });
    pick('Linear open'); click('PREVIEW'); click('PLACE MOVE');
    expect(message()).toBe('Saved.'); expect(undoDepth()).toBe(1);
    expect(sampleKeys(songDataFor(f.id).kfTracks[0].keys, 2, false)).toBeCloseTo(0.5, 9);
  });

  it('SNAPSHOTS on a filler PANIC stopped: COMPARE says start it first; RESTORE on a COMPARE made while it ran writes nothing', async () => {
    const f = await runFiller(4);
    E.kfTracks[0].keys = [[0, 0], [4, 1]];
    mount(); click('SNAPSHOTS');
    const name = host.querySelector<HTMLInputElement>('input[aria-label="Saved work name"]')!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => { setValue.call(name, 'snap A'); name.dispatchEvent(new Event('input', { bubbles: true })); });
    click('TAKE SNAPSHOT');
    E.kfTracks[0].keys = [[0, 1], [4, 0]];
    click('COMPARE');
    expect(previewText()).not.toBeNull();
    const restore = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'RESTORE')!;
    const before = JSON.stringify(songDataFor(f.id).kfTracks), depth = undoDepth();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);   // (React notes the update outside act)
    panic();                                                       // not yet drawn: RESTORE is the one the COMPARE put there
    act(() => restore.click());
    expect(JSON.stringify(songDataFor(f.id).kfTracks)).toBe(before); expect(undoDepth()).toBe(depth);
    expect(message()).toBe(said);
    click('COMPARE');
    expect(message()).toBe(said); expect(previewText()).toBeNull();
  });

  it('PLACE MOVE on a preview made while it ran, pressed before the panel has drawn the stop, is refused too', async () => {
    const f = await runFiller(4);
    mount(); pick('Linear open'); click('PREVIEW');
    const place = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'PLACE MOVE')!;
    const before = JSON.stringify(songDataFor(f.id).kfTracks);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);   // (React notes the update outside act)
    panic();                                                       // not yet drawn: the button is the one the preview put there
    act(() => place.click());
    expect(fillerRunning()).toBe(false);
    expect(JSON.stringify(songDataFor(f.id).kfTracks)).toBe(before); expect(undoDepth()).toBe(0);
    expect(message()).toBe(said);
  });

  it('a copy the loop cuts short is said in the preview: REPEAT’s last turn of Rotating, a ramp placed two beats before the loop’s end', async () => {
    await runFiller(4);                                            // 16 beats: Rotating's 10-beat turns go 0–10, then 10–16
    mount(); pick('Rotating');
    choose('Move destination', 'section'); choose('Move repetition', 'repeat');
    click('PREVIEW');
    expect(previewText()).toContain('Cut by the loop: only 6 of the move’s 10 beats play before the loop starts again.');
    click('CANCEL'); choose('Move repetition', 'once'); pick('Linear open');
    click('PREVIEW');                                              // a whole bar at the loop's start: nothing to say
    expect(previewText()).not.toContain('Cut by the loop');
    click('CANCEL'); choose('Move destination', 'playhead');
    ms += 7000;                                                    // 14 beats in
    click('PREVIEW');
    expect(previewText()).toContain('Cut by the loop: only 2 of the move’s 4 beats play before the loop starts again.');
    click('PLACE MOVE');
    expect(message()).toBe('Saved. Cut by the loop: only 2 of the move’s 4 beats play before the loop starts again.');
    // a one-beat move: one beat, and what is left of it plays
    pick('Needle tap');
    ms += 800;                                                     // 15.6 beats in
    click('PREVIEW');
    expect(previewText()).toContain('Cut by the loop: only 0.4 of the move’s 1 beat plays before the loop starts again.');
  });

  it('a song’s own end says nothing new: REPEAT’s last turn cut by the song is as it was', () => {
    useApp.getState().addSong({ id: 'song', name: 'Night Drive', dur: 32, bpm: 120, source: 'night.wav', nEv: 0 });
    const d = songDataFor('song');
    d.analysis = fillerAnalysis({ bars: 4, bpm: 120 });            // a 16-beat song, one section
    d.kfTracks = [{ id: 'a', name: 'a', addr: '', color: '#fff', smooth: false, keys: [] }];
    setActiveSong('song'); useApp.setState({ activeSong: 0, kfSel: 'a' });
    mount(); pick('Rotating');
    choose('Move destination', 'section'); choose('Move repetition', 'repeat');
    click('PREVIEW');
    expect(previewText()).toContain('1 lane · 2 placements');
    expect(previewText()).not.toContain('Cut by the loop');
  });

  it('SAME PLACE past the LOOP’s end names the section the move was saved from', async () => {
    // a one-bar move saved from bar 5 of a song's CHORUS: 16 beats into it, past a 4-bar loop
    const A = fillerAnalysis({ bars: 16, bpm: 120 });
    A.sections = [{ start: 0, end: 32, e: 0, name: 'CHORUS', color: '#fff' }];
    const src: KfTrack = { id: 'x', name: 'x', addr: '', color: '#fff', smooth: false, keys: [[16, 0], [20, 1]] };
    const clip = captureMove({ songId: 's', tracks: [src], groups: [], songEnd: 64, analysis: A }, { kind: 'range', from: 16, to: 20, trackIds: ['x'] });
    if ('refused' in clip) throw new Error(clip.refused);
    expect(clip.frame.sectionOffset).toBe(16);
    const move: SavedMove = { id: 'deep', version: 1, name: 'Deep cut', createdAt: 1, updatedAt: 1, clip };
    setProjectReuseLibrary({ schema: 1, moves: [move], templates: [] });
    await runFiller(4);
    mount(); choose('Library scope', 'project'); pick('Deep cut');
    choose('Target for x', 'kt1'); choose('Move destination', 'section');
    click('PREVIEW');
    expect(previewText()).toContain('0 lanes · 0 placements');
    expect(previewText()).toContain('LOOP is too short for bar 5 of the section the move was saved from');
    expect(previewText()).not.toContain('undefined');
  });

  it('Rotating says REPEAT keeps it turning only through a multiple of 10 beats, which no FILLER loop is — and Linear with REPEAT tiles one', async () => {
    const d = getMovePreset('builtin:move:anim-rotating')!.description;
    expect(d).not.toContain('Place it with REPEAT to keep turning.');
    expect(d).toContain('REPEAT keeps it turning through a section a multiple of 10 beats long');
    expect(d).toContain('A FILLER loops 4 to 64 beats, never a multiple of 10: there Linear with REPEAT turns once a bar');
    // what it says holds: the loops are 4 to 64 beats, none a multiple of Rotating's 10, every one whole bars of Linear's one
    expect([Math.min(...FILLER_BARS) * 4, Math.max(...FILLER_BARS) * 4]).toEqual([4, 64]);
    for (const bars of FILLER_BARS) expect((bars * 4) % 10).not.toBe(0);
    expect(getMovePreset('builtin:move:anim-rotating')!.move.clip.frame.to).toBe(10);
    expect(getMovePreset('builtin:move:linear')!.move.clip.frame.to).toBe(4);
    await runFiller(4);
    mount(); pick('Linear'); choose('Move destination', 'section'); choose('Move repetition', 'repeat');
    click('PREVIEW');
    expect(previewText()).toContain('1 lane · 4 placements'); expect(previewText()).not.toContain('Cut by the loop');
  });
});
