import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyTransfer, bestSource, chooseSource, closeTransfer, nameAffinity, openTransfer, setAlignRunner, setManualOffset, setTransferOption, toggleLane, transferSources, useSongTransfer } from './songTransferStore';
import { E, setActiveSong, songDataFor } from './state';
import { useApp } from '@/store/app';
import { undo } from './notes';
import type { Alignment } from './songAlign';
import type { Analysis } from './analysis';
import type { KfPoint } from './state';

const BEAT = 60 / 138.5;
const OFFSET = 745299 / 48000;                       // what the show's real re-cut measured

const analysis = (dur: number, tempoMap?: { start: number; bpm: number; anchor?: number }[]): Analysis =>
  ({ dur, sr: 48000, bpm: 138.5, beatDur: BEAT, flux: new Float32Array(Math.round(dur * 30)), beats: [], downbeats: [], totalBeats: Math.round(dur / BEAT), sections: [], events: {}, allEvents: [], bassNotes: [], C: {}, pitchData: new Float32Array(0), wpk: new Float32Array(0), ...(tempoMap ? { tempoMap } : {}) }) as unknown as Analysis;

const buffer = (dur: number) => ({ sampleRate: 48000, duration: dur, numberOfChannels: 1, length: Math.round(dur * 48000), getChannelData: () => new Float32Array(16) }) as unknown as AudioBuffer;

const lane = (id: string, name: string, keys: KfPoint[]) => ({ id, name, addr: '', color: '#7dd8ff', smooth: true, keys });

const scripted = (o: Partial<Alignment> = {}): Alignment => ({
  offset: OFFSET, peak: 1, spread: 0, windows: [{ at: 4, offset: OFFSET, peak: 1 }, { at: 40, offset: OFFSET, peak: 1 }, { at: 90, offset: OFFSET, peak: 1 }],
  matched: 3, unmatched: [], sameMaster: true, disagrees: false, from: 'samples', note: 'The same master.', ...o,
});

let asked: { guess?: number }[] = [];

let oldId = '', freshId = '';

beforeEach(() => {
  asked = [];
  setAlignRunner(async (req) => { asked.push({ guess: req.guess }); return scripted(req.guess !== undefined ? { offset: req.guess, from: 'manual' } : {}); });
  closeTransfer();
  useApp.setState({ songs: [], activeSong: 0 });

  const i = useApp.getState().addSong({ name: 'UNDERCURRENTS_TC_05300000', dur: 146.763, bpm: 138.5, nEv: 0, source: '' });
  oldId = useApp.getState().songs[i].id;
  const od = songDataFor(oldId);
  od.analysis = analysis(146.763, [{ start: 0, bpm: 138.95, anchor: 2.766667 }]);
  od.tempoMap = [{ start: 0, bpm: 138.95, anchor: 2.766667 }];
  od.buffer = buffer(146.763);
  od.kfTracks = [
    lane('kt_a', 'Content Opacity', [[0, 0], [20, 1], [120, 1, 'stepped'], [120.5, 0]]),
    lane('kt_b', 'invert', [[60, 0], [60.001, 1, 'stepped']]),
  ];
  od.paramGroups = [{ id: 'pg1', label: 'invert', kind: 'float', linkKeyEdits: false, components: [{ id: 'pc1', label: '', scalarTrackId: 'kt_b', units: '', authoredRange: [0, 1], constantValue: 0, notchBinding: { blockSha256: 'b'.repeat(64), compositionGuid: 'G', propertyUniqueId: 'Value::A', componentIndex: 0 } }] }];
  od.notchProfiles = [{ source: { fileName: 'Mara_Vell.dfxdll', sha256: 'n'.repeat(64) } } as never];
  od.cues = [{ id: 'c1', t: 5, name: 'early', dept: 'lighting', notes: '' }, { id: 'c2', t: 100, name: 'drop', dept: 'lighting', notes: '' }];

  const j = useApp.getState().addSong({ name: 'UNDERCURRENTS_NORTHLINE', dur: 131.236, bpm: 138.5, nEv: 0, source: '' });
  freshId = useApp.getState().songs[j].id;
  const fd = songDataFor(freshId);
  fd.analysis = analysis(131.236);
  fd.buffer = buffer(131.236);
  fd.kfTracks = [lane('kt1', '', [])];
  setActiveSong(freshId);
});

describe('TRANSFER WORK FROM ANOTHER SONG — the store [0.22.9]', () => {
  it('opens on the song the name says the work came from, with every lane ticked', async () => {
    expect(nameAffinity('UNDERCURRENTS_NORTHLINE', 'UNDERCURRENTS_TC_05300000')).toBe(13);
    expect(nameAffinity('HAZY SUN_NORTHLINE', 'FATHOM_TC_01450000')).toBe(0);
    expect(transferSources().map((s) => s.name)).toEqual(['UNDERCURRENTS_TC_05300000']);
    expect(bestSource()).toBe(oldId);
    openTransfer();
    await Promise.resolve(); await Promise.resolve();
    const s = useSongTransfer.getState();
    expect(s.open).toBe(true);
    expect(s.sourceId).toBe(oldId);
    expect(s.lanes).toEqual(['kt_a', 'kt_b']);
  });

  it('shows what would travel before anything is written, and writes nothing until TRANSFER', async () => {
    openTransfer();
    await chooseSource(oldId);
    const plan = useSongTransfer.getState().plan!;
    expect(plan.lanes.map((l) => [l.name, l.keysOut, l.droppedBefore])).toEqual([['Content Opacity', 3, 2], ['invert', 2, 0]]);
    expect(E.kfTracks.map((t) => t.name)).toEqual(['']);                       // the song is untouched so far
    expect(E.paramGroups).toEqual([]);
  });

  it('TRANSFER puts the lanes, the parameters and the tempo map in, in one undo step', async () => {
    openTransfer();
    await chooseSource(oldId);
    applyTransfer();
    expect(E.kfTracks.map((t) => t.name)).toEqual(['Content Opacity', 'invert']);
    expect(E.kfTracks[1].keys.map((k) => k[2])).toEqual([undefined, 'stepped']);
    // the key that was at 120 beats of the old song is at the same instant of music here
    const A = E.A!;
    const was = 120 * 60 / 138.95;
    const now = E.kfTracks[0].keys.find((k) => k[2] === 'stepped')![0] * 60 / 138.95;
    expect(now).toBeCloseTo(was - OFFSET, 6);
    expect(A.tempoMap).toEqual([{ start: 0, bpm: 138.95, anchor: expect.any(Number) }]);
    expect(E.paramGroups[0].components[0].notchBinding!.propertyUniqueId).toBe('Value::A');
    expect(E.paramGroups[0].components[0].scalarTrackId).toBe(E.kfTracks[1].id);
    expect((songDataFor(freshId).notchProfiles ?? []).map((p) => p.source.fileName)).toEqual(['Mara_Vell.dfxdll']);
    expect(E.cues).toEqual([]);                                                // cues are not taken unless asked
    expect(useSongTransfer.getState().done).toMatchObject({ lanes: 2, keys: 5 });

    undo();
    expect(E.kfTracks.map((t) => t.name)).toEqual(['']);
    expect(E.paramGroups).toEqual([]);
    expect(E.A!.tempoMap).toBeUndefined();
  });

  it('a lane left unticked stays behind, and its parameter with it', async () => {
    openTransfer();
    await chooseSource(oldId);
    toggleLane('kt_b', false);
    applyTransfer();
    expect(E.kfTracks.map((t) => t.name)).toEqual(['Content Opacity']);
    expect(E.paramGroups).toEqual([]);
  });

  it('cues travel when they are asked for, and the one inside the cut is left behind', async () => {
    openTransfer();
    await chooseSource(oldId);
    setTransferOption({ takeCues: true });
    expect(useSongTransfer.getState().plan!.droppedCues).toBe(1);
    applyTransfer();
    expect(E.cues.map((c) => c.name)).toEqual(['drop']);
    expect(E.cues[0].t).toBeCloseTo(100 - OFFSET, 6);
  });

  it('an offset typed by hand is measured again, not taken on trust', async () => {
    openTransfer();
    await chooseSource(oldId);
    asked = [];
    await setManualOffset(12.5);
    expect(asked).toEqual([{ guess: 12.5 }]);
    expect(useSongTransfer.getState().alignment).toMatchObject({ offset: 12.5, from: 'manual' });
    expect(useSongTransfer.getState().plan!.cutSeconds).toBeCloseTo(12.5, 6);
  });

  it('when the two recordings do not line up, the plan is still shown and the warning is the headline', async () => {
    setAlignRunner(async () => scripted({ sameMaster: false, disagrees: true, matched: 4, unmatched: [{ at: 2, offset: 0, peak: 0.05 }], note: 'These two do not line up the same way all through: …' }));
    openTransfer();
    await chooseSource(oldId);
    const s = useSongTransfer.getState();
    expect(s.alignment!.disagrees).toBe(true);
    expect(s.plan).not.toBeNull();                                             // the user may still look, and still decide
    expect(E.kfTracks.map((t) => t.name)).toEqual(['']);
  });

  it('goes into the song it was lined up for: with another one open by now nothing is written, and it is lined up for that one [0.64.0]', async () => {
    openTransfer();
    await chooseSource(oldId);
    const k = useApp.getState().addSong({ name: 'LOW TIDE', dur: 90, bpm: 120, nEv: 0, source: '' });
    const other = useApp.getState().songs[k].id;
    Object.assign(songDataFor(other), { analysis: analysis(90), buffer: buffer(90), kfTracks: [lane('kt_low', 'Low', [[4, 1]])] });
    setActiveSong(other);                                                       // TC FOLLOW moved on while the dialog was open
    asked = [];
    applyTransfer();
    expect(songDataFor(other).kfTracks.map((t) => t.name)).toEqual(['Low']);
    expect(songDataFor(freshId).kfTracks.map((t) => t.name)).toEqual(['']);
    expect(useSongTransfer.getState()).toMatchObject({ done: null, plan: null });
    await vi.waitFor(() => expect(useSongTransfer.getState().plan).not.toBeNull());
    expect(asked).toHaveLength(1);
    expect(useSongTransfer.getState()).toMatchObject({ targetId: other, busy: '' });
    applyTransfer();                                                            // seen, and wanted here
    expect(songDataFor(other).kfTracks.map((t) => t.name)).toEqual(['Low', 'Content Opacity', 'invert']);
  });

  it('a measurement that ends after the song changed is not taken for the new one [0.64.0]', async () => {
    let measured: () => void = () => {};
    setAlignRunner(async () => { await new Promise<void>((r) => { measured = r; }); return scripted(); });
    openTransfer();
    const choosing = chooseSource(oldId);
    const k = useApp.getState().addSong({ name: 'LOW TIDE', dur: 90, bpm: 120, nEv: 0, source: '' });
    Object.assign(songDataFor(useApp.getState().songs[k].id), { analysis: analysis(90), buffer: buffer(90) });
    setActiveSong(useApp.getState().songs[k].id);
    measured();
    await choosing;
    applyTransfer();
    expect(E.kfTracks.filter((t) => t.keys.length)).toEqual([]);
    expect(useSongTransfer.getState().done).toBeNull();
  });

  it('takes the lanes as they are at TRANSFER, not as they were when it was planned [0.64.0]', async () => {
    openTransfer();
    await chooseSource(oldId);
    songDataFor(oldId).kfTracks[0].keys.push([130, 0.5]);
    E.kfTracks.push(lane('kt_new', 'Drawn meanwhile', [[8, 1]]));
    applyTransfer();
    expect(E.kfTracks.map((t) => t.name)).toEqual(expect.arrayContaining(['Drawn meanwhile', 'Content Opacity', 'invert']));
    expect(E.kfTracks.find((t) => t.name === 'Content Opacity')!.keys.at(-1)![1]).toBe(0.5);
  });

  it('a song with no keys is never offered as a source', () => {
    songDataFor(oldId).kfTracks = [lane('kt_a', 'empty', [])];
    expect(transferSources()).toEqual([]);
    expect(bestSource()).toBeNull();
  });
});
