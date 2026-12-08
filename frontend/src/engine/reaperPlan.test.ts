import { describe, expect, it } from 'vitest';
import { planReaperExport, planReaperImport, songTimeMap } from './reaperPlan';
import { energyOver as sectionsEnergyOver, minSectionLen } from './sections';
import { SECCOLORS, type Analysis } from './analysis';
import type { Cue } from './state';
import type { ReaperFile, ReaperMark, ReaperRegion } from './reaper';
import { cueFrom, cueOwnedByUser } from './cueOrigin';

function fakeAnalysis(dur = 20): Analysis {
  const n = dur * 30;
  const energy = new Float32Array(n).map((_, i) => (i < n / 2 ? 0.2 : 0.8));
  const C = { full: energy, low: energy, bass: energy, mid: energy, high: energy, pitch: energy, energy, brightness: energy, vocal: energy, density: energy };
  const beats = Array.from({ length: dur * 2 }, (_, i) => i * 0.5);
  return {
    dur, sr: 44100, C, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: new Float32Array(n), bpm: 120, beatDur: 0.5, beats, downbeats: beats.filter((_, i) => i % 4 === 0),
    events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [], totalBeats: dur * 2,
  } as Analysis;
}

const rpp = (markers: ReaperMark[], regions: ReaperRegion[] = []): ReaperFile => ({ format: 'rpp', markers, regions, items: [], timing: 'the project timeline', notes: [] });
const mid = (markers: ReaperMark[]): ReaperFile => ({ format: 'mid', markers, regions: [], items: [], timing: 'the file\'s own tempo map', notes: [] });
function ids() { let n = 0; return () => `cue_${++n}`; }
const identity = (p: number) => p;
const plan = (cues: Cue[], file: ReaperFile, more: Partial<Parameters<typeof planReaperImport>[0]> = {}) => planReaperImport({ cues, file, map: identity, dur: 200, A: null, newId: ids(), ...more });

const FIRST: ReaperMark[] = [
  { num: 1, name: 'Intro hit', pos: 12.4 },
  { num: 2, name: 'Blue', pos: 20, color: '#7dd8ff' },        // VIDEO's colour
  { num: 3, name: 'Swapped', pos: 25, color: '#ffd87d' },     // VIDEO's colour with R and B swapped (REAPER on the other system)
  { num: 4, name: 'Pink', pos: 30, color: '#ff007f' },
  { num: 5, name: 'LX · Blinders', pos: 40 },
];

describe('planReaperImport — cues', () => {
  it('a first import: new cues with their REAPER origin, departments from a name prefix or a department\'s colour', () => {
    const p = plan([], rpp(FIRST));
    expect(p.added).toBe(5);
    expect(p.cues[0]).toEqual({ id: 'cue_1', t: 12.4, name: 'Intro hit', dept: 'general', notes: '', src: { kind: 'reaper', key: 'm1', ms: 12400, name: 'Intro hit', dept: 'general' } });
    expect(p.cues.map((c) => [c.name, c.dept, c.color ?? null])).toEqual([['Intro hit', 'general', null], ['Blue', 'video', null], ['Swapped', 'video', null], ['Pink', 'general', '#ff007f'], ['LX · Blinders', 'lighting', null]]);
    expect(p.cues.map((c) => c.id)).toEqual(['cue_1', 'cue_2', 'cue_3', 'cue_4', 'cue_5']);
    expect(p.firstChangedId).toBe('cue_1');
    expect(p.marks.map((m) => m.action)).toEqual(['new', 'new', 'new', 'new', 'new']);
  });

  it('CAMERA [0.61.5]: a CAM · or CAMERA · name, or CAMERA\'s colour (either way round), is a camera cue — VIDEO stays VIDEO', () => {
    const p = plan([], rpp([
      { num: 1, name: 'CAM · Handheld to the pit', pos: 5 },
      { num: 2, name: 'Camera: wide on the dancers', pos: 6 },
      { num: 3, name: 'Tight on Juno', pos: 7, color: '#ff6ad5' },
      { num: 4, name: 'Swapped tight', pos: 8, color: '#d56aff' },
      { num: 5, name: 'VID · Wall to stars', pos: 9 },
      { num: 6, name: 'Cameo', pos: 10 },
    ]));
    expect(p.cues.map((c) => [c.name, c.dept, c.color ?? null])).toEqual([
      ['CAM · Handheld to the pit', 'camera', null], ['Camera: wide on the dancers', 'camera', null], ['Tight on Juno', 'camera', null],
      ['Swapped tight', 'camera', null], ['VID · Wall to stars', 'video', null], ['Cameo', 'general', null],
    ]);
  });

  it('the same file again changes nothing: the very same cues', () => {
    const first = plan([], rpp(FIRST)).cues;
    const again = plan(first, rpp(FIRST));
    expect(again).toMatchObject({ added: 0, updated: 0, removed: 0, unchanged: 5 });
    again.cues.forEach((c, i) => expect(c).toBe(first[i]));
    expect(again.firstChangedId).toBeUndefined();
    expect(again.marks.every((m) => m.action === 'same')).toBe(true);
  });

  it('a marker REAPER moved updates its cue in place — id, department and notes kept', () => {
    const first = plan([], rpp(FIRST)).cues;
    first[0] = { ...first[0], dept: 'video', notes: 'roll the clip' };
    const moved = FIRST.map((m) => (m.num === 1 ? { ...m, pos: 15 } : m));
    const p = plan(first, rpp(moved));
    expect(p.updated).toBe(1);
    const c = p.cues.find((x) => x.id === 'cue_1')!;
    expect(c).toMatchObject({ t: 15, dept: 'video', notes: 'roll the clip', src: { key: 'm1', ms: 15000, dept: 'general' } });
    expect(p.moved).toEqual([{ id: 'cue_1', name: 'Intro hit', from: 12.4, to: 15 }]);
  });

  it('a cue the user nudged keeps its time while REAPER has not moved the marker; a name the user gave stays', () => {
    const first = plan([], rpp(FIRST)).cues;
    first[0] = { ...first[0], t: 12.6, name: 'My hit' };
    const p = plan(first, rpp(FIRST));
    expect(p.cues[0]).toMatchObject({ id: 'cue_1', t: 12.6, name: 'My hit' });
    expect(p.updated).toBe(0);
    const renamed = plan(first, rpp(FIRST.map((m) => (m.num === 1 ? { ...m, name: 'Intro HIT 2' } : m))));
    expect(renamed.cues[0]).toMatchObject({ name: 'My hit', src: { name: 'Intro HIT 2' } });
  });

  it('a marker deleted in REAPER takes its cue — unless the user gave it notes or another department, or an export only numbered it', () => {
    const first = plan([], rpp(FIRST)).cues;
    first[1] = { ...first[1], notes: 'cam 2' };
    first[2] = { ...first[2], dept: 'pyro' };
    const link: Cue = { id: 'mine', t: 70, name: 'Mine', dept: 'stage', notes: '', src: { kind: 'reaper', key: 'm9' } };
    const p = plan([...first, link], rpp(FIRST.filter((m) => m.num === 1)));
    expect(p).toMatchObject({ removed: 2, keptUser: 2, keptLinked: 1, unchanged: 1 });
    expect(p.removedNames).toEqual(['Pink', 'LX · Blinders']);
    expect(p.removedIds).toEqual(['cue_4', 'cue_5']);
    expect(p.cues.map((c) => c.id)).toEqual(['cue_1', 'cue_2', 'cue_3', 'mine']);
  });

  it('a number REAPER gave another marker far away is not the old cue: a new cue, and the note says so', () => {
    const old: Cue = { id: 'c5', t: 10, name: 'confetti', dept: 'general', notes: '', src: { kind: 'reaper', key: 'm5', ms: 10000, name: 'confetti', dept: 'general' } };
    const p = plan([old], rpp([{ num: 5, name: 'flames', pos: 100 }]));
    expect(p).toMatchObject({ added: 1, removed: 1 });
    expect(p.numberRenamed).toEqual(['M5 now names "flames" (was "confetti") — added as a new cue']);
    // the same number with the same name, or within 2 s, is the old cue
    expect(plan([old], rpp([{ num: 5, name: 'Confetti ', pos: 50 }])).updated).toBe(1);
    expect(plan([old], rpp([{ num: 5, name: 'other', pos: 11.5 }])).updated).toBe(1);
  });

  it('a .mid (no numbers) finds a numbered cue by its name within 2 s, and keeps its number; not beyond 2 s', () => {
    const first = plan([], rpp(FIRST)).cues;
    const near = plan(first, mid([{ name: 'intro  HIT', pos: 13.9 }]));
    expect(near.updated).toBe(1);
    expect(near.cues.find((c) => c.id === 'cue_1')!.src).toMatchObject({ key: 'm1', ms: 13900 });
    const far = plan(first, mid([{ name: 'Intro hit', pos: 14.5 }]), { newId: () => 'new' });
    expect(far.added).toBe(1);
    expect(far.removedIds).toContain('cue_1');
    expect(far.cues.find((c) => c.id === 'new')!.src).toMatchObject({ key: 'n:intro hit', ms: 14500 });
  });

  it('a PYRO cue point added early does not move the notes of the later ones (no pairing by count)', () => {
    const first = plan([], mid([{ name: 'PYRO · Flames', pos: 30 }, { name: 'PYRO · Flames', pos: 60 }])).cues;
    expect(first.map((c) => c.src!.key)).toEqual(['n:pyro · flames', 'n:pyro · flames.2']);
    first[0] = { ...first[0], notes: 'safety A' };
    first[1] = { ...first[1], notes: 'safety B' };
    const p = plan(first, mid([{ name: 'PYRO · Flames', pos: 10 }, { name: 'PYRO · Flames', pos: 30 }, { name: 'PYRO · Flames', pos: 60 }]));
    expect(p.added).toBe(1);
    expect(p.cues.map((c) => [c.t, c.notes])).toEqual([[10, ''], [30, 'safety A'], [60, 'safety B']]);
    expect(p.cues[0].dept).toBe('pyro');
  });

  it('a marker that is already one of the song\'s own cues (an adopted rekordbox cue exported as M9001) is not added again', () => {
    const rb: Cue = { id: 'rb1', t: 61, name: 'Drop', dept: 'general', notes: '', color: '#ff007f', src: { kind: 'rb', key: 'hot:A', ms: 61000, trimMs: 0, name: 'Drop', dept: 'general' } };
    const p = plan([rb], rpp([{ num: 9001, name: 'Drop', pos: 61.001 }]));
    expect(p).toMatchObject({ added: 0, alreadyHere: 1 });
    expect(p.cues).toEqual([rb]);
    expect(p.marks[0].action).toBe('already here');
  });

  it('no markers leaves the cues as they are; markers outside the song are counted, within 1 ms clamped', () => {
    const own: Cue = { id: 'own', t: 5, name: 'Mine', dept: 'general', notes: '' };
    const p = plan([own], rpp([], [{ num: 1, name: 'A', start: 0, end: 10 }]));
    expect(p.cues).toEqual([own]);
    expect(p.added + p.updated + p.removed).toBe(0);
    const q = plan([], rpp([{ num: 1, name: 'late', pos: 300 }, { num: 2, name: 'end', pos: 200.0005 }, { num: 3, name: 'start', pos: -0.0005 }]));
    expect(q.outside).toBe(1);
    expect(q.cues.map((c) => c.t)).toEqual([0, 200]);
    expect(q.markersInside).toBe(2);
    expect(q.marks.find((m) => m.name === 'late')).toEqual({ num: 1, name: 'late', songSec: null, action: 'outside' });
  });

  it('the note\'s first three cues, numbered', () => {
    expect(plan([], rpp(FIRST)).firstThree).toEqual(['M1 "Intro hit" → 0:12.40', 'M2 "Blue" → 0:20.00', 'M3 "Swapped" → 0:25.00']);
    expect(plan([], mid([{ name: 'Gerbs', pos: 1 }])).firstThree).toEqual(['cue point "Gerbs" → 0:01.00']);
  });
});

describe('planReaperImport — the round trip keeps what is the user\'s [0.40.0 review]', () => {
  // TO REAPER stamps the user's own cues: an export link (no ms), with the name the file gives the marker
  const linkOf = (c: Cue, key: string): Cue => ({ ...c, src: { kind: 'reaper', key, name: c.name } });
  const screen: Cue = { id: 'c1', t: 10, name: 'Screen 2', dept: 'video', notes: '' };
  const blinders: Cue = { id: 'c2', t: 30, name: 'Blinders', dept: 'general', notes: '' };

  it('a cue the user placed is paired by its number and stays theirs: never REAPER\'s, never removed afterwards [1]', () => {
    const back = plan([linkOf(screen, 'm1'), linkOf(blinders, 'm2')], rpp([{ num: 1, name: 'Screen 2', pos: 10 }, { num: 2, name: 'Blinders', pos: 30 }]));
    expect(back.added).toBe(0);
    for (const c of back.cues) {
      expect(cueFrom(c)).toBeNull();
      expect(c.src).toMatchObject({ kind: 'reaper', own: true });
      expect(c.src!.dept).toBeUndefined();
    }
    // the programmer deletes M1 in REAPER: the user's cue stays
    const gone = plan(back.cues, rpp([{ num: 2, name: 'Blinders', pos: 30 }]));
    expect(gone).toMatchObject({ removed: 0, keptLinked: 1 });
    expect(gone.cues.map((c) => c.id)).toEqual(['c1', 'c2']);
  });

  it('a crew CSV with other markers removes none of the user\'s round-tripped cues [11]', () => {
    const back = plan([linkOf(blinders, 'm1'), linkOf({ ...blinders, id: 'c3', t: 60, name: 'Drop' }, 'm2')], rpp([{ num: 1, name: 'Blinders', pos: 30 }, { num: 2, name: 'Drop', pos: 60 }])).cues;
    const crew = plan(back, { format: 'csv', markers: [{ num: 1, name: 'Smoke', pos: 90 }], regions: [], items: [], timing: 'Minutes:Seconds', notes: [] });
    expect(crew).toMatchObject({ added: 1, removed: 0, keptLinked: 2 });
    expect(crew.cues.map((c) => c.name)).toEqual(['Blinders', 'Drop', 'Smoke']);
  });

  it('REAPER moving or renaming the user\'s cue updates it; a rename the user made since the export stays', () => {
    const moved = plan([linkOf(screen, 'm1')], rpp([{ num: 1, name: 'Screen 2 wide', pos: 11 }]));
    expect(moved.cues[0]).toMatchObject({ id: 'c1', t: 11, name: 'Screen 2 wide', dept: 'video' });
    const renamedHere: Cue = { ...linkOf(screen, 'm1'), name: 'Screen two' };
    expect(plan([renamedHere], rpp([{ num: 1, name: 'Screen 2', pos: 10 }])).cues[0].name).toBe('Screen two');
  });

  it('a REAPER cue the user renamed stays theirs after its name went out and came back, and is found by that name [1]', () => {
    const hit: Cue = { id: 'h', t: 12, name: 'Big Hit', dept: 'general', notes: '', src: { kind: 'reaper', key: 'm1', ms: 12000, name: 'Hit', dept: 'general' } };
    // TO REAPER wrote the user's name; FROM REAPER reads it back
    const back = plan([hit], rpp([{ num: 1, name: 'Big Hit', pos: 12 }]));
    expect(cueOwnedByUser(back.cues[0])).toBe(true);
    // the programmer deletes it: kept as the user's
    expect(plan(back.cues, rpp([{ num: 2, name: 'Other', pos: 50 }]))).toMatchObject({ removed: 0, keptUser: 1 });
    // REAPER moved it far, with the user's name on it: the same cue, not a new one
    const far = plan([hit], rpp([{ num: 1, name: 'Big Hit', pos: 40 }]));
    expect(far).toMatchObject({ added: 0, updated: 1 });
    expect(far.cues[0]).toMatchObject({ id: 'h', t: 40 });
  });

  it('the first import back of StruKture\'s own export: its rounding is no move, nor a LightAct warning [38]', () => {
    const own: Cue = { id: 'o', t: 10.1234567891, name: 'Drop', dept: 'general', notes: '' };
    const rppBack = plan([linkOf(own, 'm1')], rpp([{ num: 1, name: 'Drop', pos: 10.123457 }]));
    expect(rppBack).toMatchObject({ updated: 0, unchanged: 1, moved: [] });
    expect(rppBack.cues[0].t).toBe(10.1234567891);
    const exact: Cue = { id: 'e', t: 42.0004, name: 'Out', dept: 'general', notes: '' };
    const csvBack = plan([linkOf(exact, 'm2')], { format: 'csv', markers: [{ num: 2, name: 'Out', pos: 42 }], regions: [], items: [], timing: 'Minutes:Seconds', notes: [] });
    expect(csvBack).toMatchObject({ updated: 0, moved: [] });
    expect(csvBack.cues[0].t).toBe(42.0004);
  });

  it('a marker REAPER renamed and moved: the move names the old name too, which a LightAct trigger copied [15]', () => {
    const drop: Cue = { id: 'd', t: 10, name: 'Drop', dept: 'general', notes: '', src: { kind: 'reaper', key: 'm1', ms: 10000, name: 'Drop', dept: 'general' } };
    const p = plan([drop], rpp([{ num: 1, name: 'Big Drop', pos: 11.5 }]));
    expect(p.moved).toEqual([{ id: 'd', name: 'Big Drop', from: 10, to: 11.5, was: 'Drop' }]);
  });
});

describe('planReaperImport — song time through the item [0.40.0 review]', () => {
  const item = (position: number, more: Partial<ReaperFile['items'][number]> = {}) => ({ file: 'C:\\Audio\\Show Song.wav', position, length: 20, soffs: 0, playrate: 1, startpos: 0, ...more });
  const project = (markers: ReaperMark[], items: ReaperFile['items'], regions: ReaperRegion[] = []): ReaperFile => ({ ...rpp(markers, regions), items });
  const through = (cues: Cue[], file: ReaperFile, A: Analysis | null = null) => {
    const tm = songTimeMap(file, 'Show Song.wav');
    return planReaperImport({ cues, file, map: tm.map, dur: 20, A, newId: ids(), ...(tm.spans && { spans: tm.spans }), ...(tm.item && { item: tm.item }) });
  };

  it('moving the song\'s item in REAPER moves its cues; moving item and markers together (Insert time) does not [10]', () => {
    const first = through([], project([{ num: 1, name: 'Hit', pos: 12 }], [item(10)])).cues;
    expect(first[0].t).toBe(2);
    // the item nudged to 10.5 s, the marker left at 12 s: the hit is now 1.5 s into the song
    const nudged = through(first, project([{ num: 1, name: 'Hit', pos: 12 }], [item(10.5)]));
    expect(nudged.cues[0].t).toBe(1.5);
    expect(nudged.updated).toBe(1);
    // a StruKture nudge stays when REAPER inserts time before both
    const mine = [{ ...first[0], t: 2.2 }];
    const inserted = through(mine, project([{ num: 1, name: 'Hit', pos: 17 }], [item(15)]));
    expect(inserted.cues[0].t).toBe(2.2);
    expect(inserted.updated).toBe(0);
  });

  it('a whole-show project: the next song\'s markers and regions are left out, said as another song\'s [12]', () => {
    const show = project(
      [{ num: 1, name: 'Hit', pos: 2 }, { num: 2, name: 'PYRO · Flames', pos: 15 }],
      [item(0, { length: 12 }), { ...item(12), file: 'C:\\Audio\\Other Song.wav' }],
      [{ num: 1, name: 'VERSE', start: 0, end: 12 }, { num: 2, name: 'NEXT SONG', start: 12, end: 30 }],
    );
    const p = through([], show, fakeAnalysis(20));
    expect(p.cues.map((c) => [c.name, c.t])).toEqual([['Hit', 2]]);
    expect(p).toMatchObject({ outside: 1, regionsOutside: 1, outsideItem: 2 });
    expect(p.sections!.map((s) => s.name)).toEqual(['VERSE', 'GAP']);
    // an item that starts 5 s into its file: the previous song's marker before it stays out
    const trimmed = through([], project([{ num: 1, name: 'Before', pos: 7 }, { num: 2, name: 'In', pos: 12 }], [item(10, { soffs: 5, length: 15 })]));
    expect(trimmed.cues.map((c) => c.name)).toEqual(['In']);
    // an item split in two plays on: both halves are the song
    const split = through([], project([{ num: 1, name: 'A', pos: 3 }, { num: 2, name: 'B', pos: 15 }], [item(0, { length: 10 }), item(10, { length: 10, soffs: 10 })]));
    expect(split.cues.map((c) => c.name)).toEqual(['A', 'B']);
  });

  it('a DJ mix: from where the next set-list song\'s item starts over this one, its markers and regions are that song\'s, and that song takes them [round 2 R2]', () => {
    const mix = project(
      [{ num: 1, name: 'Hit', pos: 2 }, { num: 4, name: 'Riser hit', pos: 6 }, { num: 2, name: 'PYRO · Flames', pos: 15 }, { num: 3, name: 'Late', pos: 30 }],
      [item(0, { length: 20 }), { ...item(12, { length: 200 }), file: 'C:\\Audio\\Other Song.wav' }, { ...item(5, { length: 3 }), file: 'C:\\FX\\riser.wav' }],
      [{ num: 1, name: 'VERSE', start: 0, end: 16 }, { num: 2, name: 'NEXT', start: 14, end: 18 }],
    );
    const tm = songTimeMap(mix, 'Show Song.wav', ['Other Song.wav', 'C:\\Audio\\Third.wav']);
    expect(tm.next).toEqual([{ at: 12, until: 212, name: 'Other Song.wav' }]);
    const p = planReaperImport({ cues: [], file: mix, map: tm.map, dur: 20, A: fakeAnalysis(20), newId: ids(), spans: tm.spans, next: tm.next });
    // the riser sample is no song: the marker over it stays this song's; the PYRO is the next song's only
    expect(p.cues.map((c) => c.name)).toEqual(['Hit', 'Riser hit']);
    expect(p.toNext).toEqual([{ n: 2, name: 'Other Song.wav' }]);
    expect(p.marks.map((m) => [m.name, m.action])).toEqual([['Hit', 'new'], ['Riser hit', 'new'], ['PYRO · Flames', 'another song'], ['Late', 'outside']]);
    expect(p.sections!.map((s) => [s.name, s.start, s.end])).toEqual([['VERSE', 0, 12], ['GAP', 12, 20]]);
    // without the set list's other songs nothing is cut
    expect(songTimeMap(mix, 'Show Song.wav').next).toBeUndefined();
    // the next song: the markers in the crossfade are its own, said
    const tm2 = songTimeMap(mix, 'Other Song.wav', ['Show Song.wav']);
    expect(tm2.prev).toEqual({ until: 20, name: 'Show Song.wav' });
    const q = planReaperImport({ cues: [], file: mix, map: tm2.map, dur: 200, A: null, newId: ids(), spans: tm2.spans, prev: tm2.prev });
    expect(q.cues.map((c) => [c.name, c.t])).toEqual([['PYRO · Flames', 3], ['Late', 18]]);
    expect(q.fromPrev).toEqual({ n: 1, name: 'Show Song.wav' });
  });

  it('a CSV of a project whose song item is off 0:00 never moves the cues the .rpp placed, nor their nudges, and counts what it would have moved [round 2 R12]', () => {
    const first = through([], project([{ num: 1, name: 'Hit', pos: 14 }], [item(4)])).cues;
    expect(first[0]).toMatchObject({ t: 10, src: { ms: 10000, pos: 14000 } });
    const nudged = [{ ...first[0], t: 10.2 }];
    const csv = (pos: number): ReaperFile => ({ format: 'csv', markers: [{ num: 1, name: 'Hit', pos }], regions: [], items: [], timing: 'Minutes:Seconds', notes: [] });
    // the programmer sends only the marker list (REAPER's project times): the nudge stays
    const same = plan(nudged, csv(14));
    expect(same).toMatchObject({ updated: 0, unchanged: 1, timesKept: 0, moved: [] });
    expect(same.cues[0]).toBe(nudged[0]);
    // the list moved the marker: it cannot say where in the song — left, with the .rpp's reading, and counted
    const moved = plan(nudged, csv(15));
    expect(moved).toMatchObject({ updated: 0, timesKept: 1, moved: [] });
    expect(moved.cues[0]).toMatchObject({ t: 10.2, src: { ms: 10000, pos: 14000 } });
    // the .rpp again places it: the marker 1 s later in the song
    expect(through(nudged, project([{ num: 1, name: 'Hit', pos: 15 }], [item(4)])).cues[0].t).toBe(11);
    // an item at 0:00 (StruKture's own export) reads the project's own times: a CSV of it still moves the cue
    const atZero = through([], project([{ num: 1, name: 'Hit', pos: 4 }], [item(0)])).cues;
    expect(atZero[0].src!.pos).toBeUndefined();
    expect(plan(atZero, csv(6)).cues[0].t).toBe(6);
  });

  const csvOf = (rows: ReaperMark[]): ReaperFile => ({ format: 'csv', markers: rows, regions: [], items: [], timing: 'Minutes:Seconds', notes: [] });

  it('a .rpp whose song item starts at 0:00 (the pre-roll removed, or StruKture\'s own export) places a cue an offset .rpp placed, and a CSV of it does too from then on [round 3 S8]', () => {
    const first = through([], project([{ num: 1, name: 'Hit', pos: 14 }], [item(4)])).cues;
    expect(first[0]).toMatchObject({ t: 10, src: { pos: 14000 } });
    // the programmer removes the pre-roll (the song's item at 0:00) and moves the hit to 0:12
    const atZero = through(first, project([{ num: 1, name: 'Hit', pos: 12 }], [item(0)]));
    expect(atZero).toMatchObject({ updated: 1, timesKept: 0 });
    expect(atZero.cues[0]).toMatchObject({ id: first[0].id, t: 12 });
    expect(atZero.cues[0].src!.pos).toBeUndefined();
    // the marker list of that project moves it too
    expect(plan(atZero.cues, csvOf([{ num: 1, name: 'Hit', pos: 13 }])).cues[0].t).toBe(13);
  });

  it('a .mid, or a CSV whose marker REAPER renamed, of a project whose song item is off 0:00 finds the cue the .rpp placed by REAPER\'s time — no second copy, the nudge kept [round 3 S2]', () => {
    const first = through([], project([{ num: 1, name: 'Hit', pos: 14 }, { num: 2, name: 'Drop', pos: 19 }], [item(4)])).cues;
    expect(first.map((c) => c.t)).toEqual([10, 15]);
    const nudged = [{ ...first[0], t: 10.2 }, first[1]];
    // the .mid's cue points have no number: they pair by name within 2 s of the marker's project time
    const m = plan(nudged, mid([{ name: 'Hit', pos: 14 }, { name: 'Drop', pos: 19 }]));
    expect(m).toMatchObject({ added: 0, removed: 0, unchanged: 2, timesKept: 0 });
    expect(m.cues.map((c) => [c.id, c.t])).toEqual([[first[0].id, 10.2], [first[1].id, 15]]);
    // a .mid that moved a cue point: left where it is, counted
    expect(plan(nudged, mid([{ name: 'Hit', pos: 15 }, { name: 'Drop', pos: 19 }]))).toMatchObject({ added: 0, removed: 0, timesKept: 1 });
    // REAPER renamed M1: the same cue takes the name, and stays where it is
    const renamed = plan(nudged, csvOf([{ num: 1, name: 'Big Hit', pos: 14 }, { num: 2, name: 'Drop', pos: 19 }]));
    expect(renamed).toMatchObject({ added: 0, removed: 0, updated: 1, numberRenamed: [] });
    expect(renamed.cues[0]).toMatchObject({ id: first[0].id, t: 10.2, name: 'Big Hit' });
  });

  it('a DJ mix: a set-list song laid over the middle of this one takes only what lies under its item, and this song\'s markers and regions after it stay this song\'s [round 3 S9]', () => {
    const songs = [item(0, { length: 20 }), { ...item(5, { length: 3 }), file: 'C:\\Audio\\Other Song.wav' }];
    const marks: ReaperMark[] = [{ num: 1, name: 'Hit', pos: 2 }, { num: 2, name: 'Acap hit', pos: 6 }, { num: 3, name: 'PYRO · Finale', pos: 15 }];
    const regions: ReaperRegion[] = [{ num: 1, name: 'VERSE', start: 0, end: 10 }, { num: 2, name: 'FINALE', start: 10, end: 20 }];
    const mix = project(marks, songs, regions);
    const tm = songTimeMap(mix, 'Show Song.wav', ['Other Song.wav']);
    const p = planReaperImport({ cues: [], file: mix, map: tm.map, dur: 20, A: fakeAnalysis(20), newId: ids(), spans: tm.spans, next: tm.next });
    expect(p.cues.map((c) => [c.name, c.t])).toEqual([['Hit', 2], ['PYRO · Finale', 15]]);
    expect(tm.next).toEqual([{ at: 5, until: 8, name: 'Other Song.wav' }]);
    expect(p.toNext).toEqual([{ n: 1, name: 'Other Song.wav' }]);
    expect(p.marks.map((m) => [m.name, m.action])).toEqual([['Hit', 'new'], ['Acap hit', 'another song'], ['PYRO · Finale', 'new']]);
    // the verse under the acapella is that song's; either side of it the verse is this song's, in one colour
    expect(p.sections!.map((s) => [s.name, s.start, s.end])).toEqual([['VERSE', 0, 5], ['GAP', 5, 8], ['VERSE', 8, 10], ['FINALE', 10, 20]]);
    expect(p.sections![2].color).toBe(p.sections![0].color);
    // the acapella's song takes the marker under its item and leaves the PYRO to the song that plays it
    const tm2 = songTimeMap(mix, 'Other Song.wav', ['Show Song.wav']);
    const q = planReaperImport({ cues: [], file: mix, map: tm2.map, dur: 20, A: null, newId: ids(), spans: tm2.spans, prev: tm2.prev });
    expect(q.cues.map((c) => [c.name, c.t])).toEqual([['Acap hit', 1]]);
    expect(q).toMatchObject({ outsideItem: 2, fromPrev: { n: 1, name: 'Show Song.wav' } });
    // a third set-list song crossfading in at 18 s: from there that song's, each named
    const three = project([...marks, { num: 4, name: 'Third in', pos: 19 }], [...songs, { ...item(18, { length: 30 }), file: 'C:\\Audio\\Third Song.wav' }]);
    const tm3 = songTimeMap(three, 'Show Song.wav', ['Other Song.wav', 'Third Song.wav']);
    const r = planReaperImport({ cues: [], file: three, map: tm3.map, dur: 20, A: null, newId: ids(), spans: tm3.spans, next: tm3.next });
    expect(r.cues.map((c) => c.name)).toEqual(['Hit', 'PYRO · Finale']);
    expect(r.toNext).toEqual([{ n: 1, name: 'Other Song.wav' }, { n: 1, name: 'Third Song.wav' }]);
  });
});

describe('planReaperImport — sections', () => {
  const A = fakeAnalysis(20);
  const secs = (regions: ReaperRegion[], more: Partial<Parameters<typeof planReaperImport>[0]> = {}) => planReaperImport({ cues: [], file: rpp([], regions), map: identity, dur: 20, A, newId: ids(), ...more });
  const shape = (p: ReturnType<typeof secs>) => p.sections!.map((s) => [s.name, s.start, s.end]);

  it('a leading hole of a section length or more is a GAP, so is the end', () => {
    expect(minSectionLen(A)).toBe(1);
    const p = secs([{ num: 1, name: 'VERSE', start: 3, end: 8 }]);
    expect(shape(p)).toEqual([['GAP', 0, 3], ['VERSE', 3, 8], ['GAP', 8, 20]]);
    expect(p.gaps).toBe(2);
    expect(p.sections![0].color).toBe('#a8aec0');
  });

  it('a tiny hole is absorbed by the section before it (or starts the first at 0)', () => {
    expect(shape(secs([{ num: 1, name: 'A', start: 0.4, end: 8 }, { num: 2, name: 'B', start: 8.5, end: 19.6 }]))).toEqual([['A', 0, 8.5], ['B', 8.5, 20]]);
  });

  it('an overlap cuts the one before; one nested inside another ends it there', () => {
    const o = secs([{ num: 1, name: 'A', start: 0, end: 10 }, { num: 2, name: 'B', start: 8, end: 20 }]);
    expect(shape(o)).toEqual([['A', 0, 8], ['B', 8, 20]]);
    expect(o.overlapped).toBe(1);
    expect(shape(secs([{ num: 1, name: 'OUTER', start: 0, end: 15 }, { num: 2, name: 'INNER', start: 5, end: 8 }]))).toEqual([['OUTER', 0, 5], ['INNER', 5, 8], ['GAP', 8, 20]]);
  });

  it('a region past the song end is clipped; one wholly outside is counted; two at one start keep the first', () => {
    const p = secs([{ num: 1, name: 'ALL', start: 0, end: 25 }, { num: 2, name: 'AFTER', start: 21, end: 30 }]);
    expect(shape(p)).toEqual([['ALL', 0, 20]]);
    expect(p.regionsOutside).toBe(1);
    const t = secs([{ num: 1, name: 'A', start: 0, end: 10 }, { num: 2, name: 'B', start: 0.0005, end: 12 }]);
    expect(shape(t)).toEqual([['A', 0, 10], ['GAP', 10, 20]]);
    expect(t.overlapped).toBe(1);
  });

  it('names, colours and energies: an unnamed region is REGION <n>, an uncoloured one takes the palette, e as SECTIONS measures it', () => {
    const p = secs([{ num: 1, name: 'INTRO', start: 0, end: 10, color: '#FF007F' }, { num: 2, name: '  ', start: 10, end: 20 }]);
    expect(p.sections!.map((s) => [s.name, s.color])).toEqual([['INTRO', '#ff007f'], ['REGION 2', SECCOLORS[1]]]);
    for (const s of p.sections!) expect(s.e).toBeCloseTo(sectionsEnergyOver(A, s.start, s.end), 9);
    expect(p.sections![0].e).toBeCloseTo(0.2, 6);
    expect(p.sections![1].e).toBeCloseTo(0.8, 6);
  });

  it('no analysis: no sections, and why; edited sections replaced are said', () => {
    const none = planReaperImport({ cues: [], file: rpp([], [{ num: 1, name: 'A', start: 0, end: 10 }]), map: identity, dur: 20, A: null, regionsWhy: 'it is not analysed yet — load it in SET LIST, then import again', newId: ids() });
    expect(none.sections).toBeNull();
    expect(none.regionsLeft).toBe('it is not analysed yet — load it in SET LIST, then import again');
    expect(none.regionsInside).toBe(1);
    expect(secs([{ num: 1, name: 'A', start: 0, end: 20 }], { sectionsEdited: true }).replacedEdited).toBe(true);
    const out = secs([{ num: 1, name: 'A', start: 30, end: 40 }]);
    expect(out).toMatchObject({ sections: null, regionsLeft: 'none of its regions is inside the song', regionsInside: 0, regionsOutside: 1 });
  });
});

describe('planReaperExport', () => {
  it('REAPER cues keep their number, the rest take the next free one (stamped), rekordbox cues go out from 9001', () => {
    const c = (id: string, t: number, src?: Cue['src']): Cue => ({ id, t, name: id, dept: 'general', notes: '', ...(src && { src }) });
    const cues = [
      c('rb', 5, { kind: 'rb', key: 'hot:A', ms: 5000 }), c('m3', 1, { kind: 'reaper', key: 'm3', ms: 1000 }), c('own', 2),
      c('dup', 3, { kind: 'reaper', key: 'm3', ms: 3000 }), c('pt', 4, { kind: 'reaper', key: 'n:x', ms: 4000 }), c('link', 6, { kind: 'reaper', key: 'm7' }),
    ];
    const { markers, stamp } = planReaperExport(cues);
    expect(markers.map((m) => [m.cue.id, m.num])).toEqual([['m3', 3], ['own', 8], ['dup', 9], ['pt', 10], ['rb', 9001], ['link', 7]]);
    expect([...stamp]).toEqual([['own', 'm8'], ['dup', 'm9'], ['pt', 'm10']]);
  });
});

describe('songTimeMap', () => {
  it('a .rpp: the item that plays the song\'s file, its position, rate and offsets', () => {
    const file: ReaperFile = { ...rpp([{ num: 1, name: 'a', pos: 20 }]), items: [
      { file: 'C:\\Audio\\Show Song.wav', position: 30, length: 100, soffs: 0, playrate: 1, startpos: 0 },
      { file: '/Users/me/show song.WAV', position: 10, length: 100, soffs: 1, playrate: 2, startpos: 0.5 },
      { file: 'other.wav', position: 0, length: 100, soffs: 0, playrate: 1, startpos: 0 },
    ] };
    const m = songTimeMap(file, 'Show Song.wav');
    expect(m.map(20)).toBe(21.5);
    expect(m.base).toBe('item "show song.WAV" at 0:10.00 at 2×');
    expect(m.warn).toBe(false);
    expect(m.note).toBe('2 items play show song.WAV — times are read from the first one');
  });
  it('no item plays the song: project times, as a warning; a CSV or .mid is read from REAPER\'s 0:00, also a warning', () => {
    const none = songTimeMap(rpp([]), 'C:\\x\\Other.wav');
    expect(none).toMatchObject({ base: 'no item plays Other.wav — times read from the project start', warn: true });
    expect(none.map(12)).toBe(12);
    const csv: ReaperFile = { format: 'csv', markers: [], regions: [], items: [], timing: 'Minutes:Seconds', notes: [] };
    expect(songTimeMap(csv, 'a.wav')).toMatchObject({ base: 'times read as if REAPER\'s 0:00 is the song\'s start — check one cue', warn: true });
    expect(songTimeMap({ ...csv, songTime: true, timing: 'H:M:S:F at 30 fps against the TC offset 01:00:00:00' }, 'a.wav').base).toBe('H:M:S:F at 30 fps against the TC offset 01:00:00:00');
    expect(songTimeMap(mid([]), 'a.wav').warn).toBe(true);
  });
});
