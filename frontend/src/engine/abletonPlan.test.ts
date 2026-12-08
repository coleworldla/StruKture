/**
 * What a song takes from a Live Set [0.53.0], planned on __fixtures__/live12-mini.als: the song "Alpha" is a 40 s bounce
 * from the ALPHA locator (beat 8, 4 s into the set) — over the ramp (beats 32 → 40) and the jump at beat 40.
 */
import { describe, expect, it } from 'vitest';
import { alsClock, type AlsSet } from './ableton';
import { automationForStretch, cuesForStretch, matchLocator, nameWords, notesForStretch, planAbletonImport, sectionsForStretch, sectionTrackOf, songStretch, tcOffsetFor, tempoForStretch, tracksInStretch, ALS_PARTS } from './abletonPlan';
import { secondsToBeat } from './tempoMap';
import { fixtureSet, RAMP_SEC } from './__fixtures__/liveSet';
import type { Analysis } from './analysis';
import type { Cue } from './state';

const DUR = 40;
const fakeA = (dur = DUR) => ({ dur, beatDur: 0.5, C: { energy: new Float32Array(Math.ceil(dur * 50)).fill(0.5) }, sections: [] }) as unknown as Analysis;
async function alpha(dur = DUR): Promise<{ set: AlsSet; clock: ReturnType<typeof alsClock>; st: ReturnType<typeof songStretch> }> {
  const set = await fixtureSet();
  const clock = alsClock(set.tempo);
  return { set, clock, st: songStretch(set, clock, set.locators.find((l) => l.name === 'ALPHA')!, dur) };
}
let k = 0;
const newId = () => `c${++k}`;

describe('matchLocator', () => {
  it('finds the song\'s locator by its words, the most specific first, and leaves two equal ones to the user', async () => {
    const { locators } = await fixtureSet();
    expect(matchLocator(locators, 'Alpha')).toMatchObject({ how: 'name', locator: { id: '1' } });
    expect(matchLocator(locators, 'alpha.wav').locator?.id).toBe('1');
    // the track number, the artist and the version are other words of the song's name; "x" joins two titles
    expect(matchLocator(locators, '01 - Band - Alpha x Beta (Live)')).toMatchObject({ how: 'words', locator: { name: 'ALPHA x BETA' } });
    expect(matchLocator(locators, 'Band - Beta')).toMatchObject({ how: 'words', locator: { id: '3' } });
    expect(matchLocator(locators, 'Stop')).toMatchObject({ how: 'name', locator: null, tied: [{ id: '5' }, { id: '6' }] });
    expect(matchLocator(locators, 'Gamma')).toEqual({ locator: null, how: null, tied: [] });
    expect(nameWords('3 - Mara Vell, Juno Hale - Paper Moons (Flip).wav')).toEqual(['mara', 'vell', 'juno', 'hale', 'paper', 'moons', 'flip']);
  });
});

describe('the stretch', () => {
  it('starts at the locator and runs on for the song\'s length; the next locator says how far the set runs to it', async () => {
    const { st } = await alpha();
    expect(st.startBeat).toBe(8);
    expect(st.startSec).toBeCloseTo(4, 9);
    expect(st.endSec).toBeCloseTo(44, 9);
    expect(st.endBeat).toBeCloseTo(72 + (44 - (16 + RAMP_SEC + 19.2)) / 0.6, 9);
    // (HIT, BETA and ALPHA x BETA are inside the song — its cues; the next song's locator is the first at its end)
    expect(st.next!.name).toBe('STOP');
    expect(st.next!.sec).toBeCloseTo(40.8 + RAMP_SEC, 9);
    const fits = songStretch((await alpha()).set, (await alpha()).clock, st.locator!, 40.8 + RAMP_SEC);
    expect(fits.next!.sec).toBeCloseTo(40.8 + RAMP_SEC, 9);
  });

  it('an Ableton cue goes out to REAPER numbered, and keeps its origin (the next set import finds it)', async () => {
    const { planReaperExport } = await import('./reaperPlan');
    const cue: Cue = { id: 'a1', t: 8, name: 'HIT', dept: 'general', notes: '', src: { kind: 'ableton', key: 'loc:2', ms: 8000, name: 'HIT', dept: 'general' } };
    const mine: Cue = { id: 'm1', t: 9, name: 'Mine', dept: 'lighting', notes: '' };
    const r = planReaperExport([cue, mine]);
    expect(r.markers.map((m) => [m.cue.id, m.num])).toEqual([['a1', 1], ['m1', 2]]);
    expect([...r.stamp.keys()]).toEqual(['m1']);
  });
});

describe('tempoForStretch', () => {
  it('lays steady tempo as one range and a ramp as one range a beat, with Beat 1 on Live\'s bars — every beat lands where Live plays it', async () => {
    const { set, clock, st } = await alpha();
    const t = tempoForStretch(set, clock, st, DUR);
    expect(t.why).toBeNull();
    expect(t.ramps).toBe(1);
    expect(t.stepBeats).toBe(1);
    const map = t.map!;
    expect(map).toHaveLength(1 + 8 + 1);
    expect(map[0]).toEqual({ start: 0, bpm: 120, anchor: 0 });
    // the first step of the ramp: beat 32 → 33 at its mean tempo, Beat 1 a beat before it (bar 9 starts at beat 32)
    expect(map[1].start).toBeCloseTo(12, 6);
    expect(map[1].bpm).toBeCloseTo(60 / (12 * Math.log(125 / 120)), 5);
    expect(map[1].anchor).toBeCloseTo(12, 6);
    expect(map[2].anchor).toBeCloseTo(map[2].start - 60 / map[2].bpm, 6);
    expect(map[9]).toMatchObject({ bpm: 100 });
    expect(map[9].start).toBeCloseTo(12 + RAMP_SEC, 6);
    expect(map[9].anchor).toBeCloseTo(12 + RAMP_SEC, 6);
    // StruKture's beats are the set's, from the locator
    for (let b = 8; b <= 80; b++) expect(secondsToBeat({ beatDur: 0.5, tempoMap: map }, clock.sec(b) - st.startSec)).toBeCloseTo(b - 8, 5);
    expect(t.notes).toEqual(['1 tempo ramp laid as a step a beat, so every beat lands where Live plays it']);
  });

  it('a song inside one tempo is one range; one off a bar line has Beat 1 before it', async () => {
    const { set, clock } = await alpha();
    const hit = songStretch(set, clock, set.locators.find((l) => l.name === 'HIT')!, 3);
    expect(tempoForStretch(set, clock, hit, 3).map).toEqual([{ start: 0, bpm: 120, anchor: 0 }]);
    const off = songStretch(set, clock, { id: 'x', beat: 9, name: 'X' }, 3);
    expect(tempoForStretch(set, clock, off, 3).map).toEqual([{ start: 0, bpm: 120, anchor: -0.5 }]);
  });

  it('leaves a tempo StruKture cannot hold, and coarsens a long ramp past 512 ranges', async () => {
    const { set } = await alpha();
    const slow: AlsSet = { ...set, tempo: [{ beat: 0, bpm: 25 }] };
    const c1 = alsClock(slow.tempo);
    expect(tempoForStretch(slow, c1, songStretch(slow, c1, { id: 'a', beat: 0, name: 'A' }, 10), 10).why).toBe('the set\'s tempo is 25 BPM at its start — StruKture\'s tempo map takes 30–300 BPM');
    const long: AlsSet = { ...set, tempo: [{ beat: 0, bpm: 60 }, { beat: 1200, bpm: 180 }] };
    const c2 = alsClock(long.tempo);
    const st2 = songStretch(long, c2, { id: 'a', beat: 0, name: 'A' }, c2.sec(1200));
    const t2 = tempoForStretch(long, c2, st2, c2.sec(1200));
    expect(t2.stepBeats).toBe(4);
    expect(t2.map!.length).toBeLessThanOrEqual(512);
  });

  it('says when the set is not in 4/4', async () => {
    const { set, clock, st } = await alpha();
    expect(tempoForStretch({ ...set, meter: { num: 3, den: 4 } }, clock, st, DUR).notes).toContain('the set is in 3/4 — StruKture\'s grid counts 4 beats a bar, so its bar lines are the set\'s only where they meet');
  });
});

describe('sectionsForStretch', () => {
  it('takes the named clips of the sections track: one name back to back is one section, deactivated clips none, the rest GAP', async () => {
    const { set, clock, st } = await alpha();
    expect(sectionTrackOf(set)?.name).toBe('arrangement');
    const s = sectionsForStretch(sectionTrackOf(set), clock, st, { dur: DUR, A: fakeA(), cues: [], sectionsEdited: false });
    expect(s.why).toBeNull();
    expect(s.regions).toBe(4);
    expect(s.joined).toBe(1);
    expect(s.gaps).toBe(2);
    expect(s.sections!.map((x) => [x.name, Number(x.start.toFixed(3)), Number(x.end.toFixed(3))])).toEqual([
      ['Intro', 0, 4], ['Verse & Hook', 4, 8], ['Chorus', 8, 12], ['GAP', 12, Number((12 + RAMP_SEC).toFixed(3))],
      ['Outro', Number((12 + RAMP_SEC).toFixed(3)), Number((12 + RAMP_SEC + 9.6).toFixed(3))], ['GAP', Number((12 + RAMP_SEC + 9.6).toFixed(3)), 40],
    ]);
  });

  it('says why when there is no track, no clip in the song, or no analysis', async () => {
    const { set, clock, st } = await alpha();
    expect(sectionsForStretch(null, clock, st, { dur: DUR, A: fakeA(), cues: [], sectionsEdited: false }).why).toMatch(/no sections track/);
    const late = songStretch(set, clock, set.locators.find((l) => l.name === 'STOP')!, 4);
    expect(sectionsForStretch(sectionTrackOf(set), clock, late, { dur: 4, A: fakeA(4), cues: [], sectionsEdited: false }).why).toBe('no named clip of arrangement plays in the song');
    expect(sectionsForStretch(sectionTrackOf(set), clock, st, { dur: DUR, A: null, cues: [], sectionsEdited: false }).why).toBe('it is not analysed yet — load it, then import again');
  });
});

describe('cuesForStretch', () => {
  it('makes a cue of every other locator in the song, and updates them in place on the next import', async () => {
    const { set, clock, st } = await alpha();
    const p = cuesForStretch(set, clock, st, { dur: DUR, cues: [], newId });
    expect(p.added).toBe(3);
    expect(p.cues.map((c) => [c.name, Number(c.t.toFixed(3)), c.src])).toEqual([
      ['HIT', 8, { kind: 'ableton', key: 'loc:2', ms: 8000, name: 'HIT', dept: 'general' }],
      ['BETA', Number((12 + RAMP_SEC).toFixed(3)), { kind: 'ableton', key: 'loc:3', ms: Math.round((12 + RAMP_SEC) * 1000), name: 'BETA', dept: 'general' }],
      ['ALPHA x BETA', Number((12 + RAMP_SEC + 19.2).toFixed(3)), expect.objectContaining({ key: 'loc:4' })],
    ]);
    // again: as they were
    const again = cuesForStretch(set, clock, st, { dur: DUR, cues: p.cues, newId });
    expect(again).toMatchObject({ added: 0, updated: 0, unchanged: 3, removed: 0 });
    expect(again.cues).toEqual(p.cues);
    // the user renamed one and nudged another: both stay theirs; Live moving a locator moves its cue
    const mine = p.cues.map((c) => (c.name === 'HIT' ? { ...c, name: 'Big hit' } : c.name === 'BETA' ? { ...c, t: c.t + 0.1 } : c));
    const moved: AlsSet = { ...set, locators: set.locators.map((l) => (l.name === 'ALPHA x BETA' ? { ...l, beat: 70 } : l)) };
    const third = cuesForStretch(moved, clock, st, { dur: DUR, cues: mine, newId });
    expect(third.cues.map((c) => c.name)).toEqual(['Big hit', 'BETA', 'ALPHA x BETA']);
    expect(third.cues[1].t).toBeCloseTo(12 + RAMP_SEC + 0.1, 9);
    expect(third.cues[2].t).toBeCloseTo(12 + RAMP_SEC + 18, 9);
    expect(third).toMatchObject({ updated: 1, unchanged: 2 });
  });

  it('removes a cue whose locator left the song, keeps one the user gave notes, and never adds one the song already has', async () => {
    const { set, clock, st } = await alpha();
    const p = cuesForStretch(set, clock, st, { dur: DUR, cues: [], newId });
    const noted = p.cues.map((c) => (c.name === 'BETA' ? { ...c, notes: 'spot on' } : c));
    const gone: AlsSet = { ...set, locators: set.locators.filter((l) => l.name !== 'HIT' && l.name !== 'BETA') };
    const r = cuesForStretch(gone, clock, st, { dur: DUR, cues: noted, newId });
    expect(r).toMatchObject({ removed: 1, keptUser: 1 });
    expect(r.cues.map((c) => c.name)).toEqual(['BETA', 'ALPHA x BETA']);
    const own: Cue = { id: 'own', t: 8, name: 'hit', dept: 'lighting', notes: '' };
    expect(cuesForStretch(set, clock, st, { dur: DUR, cues: [own], newId })).toMatchObject({ added: 2, alreadyHere: 1 });
  });
});

describe('tcOffsetFor', () => {
  it('is the LTC\'s start plus the locator\'s time, to the frame', () => {
    expect(tcOffsetFor(4, '01:00:00:00', '25')).toBe('01:00:04:00');
    expect(tcOffsetFor(260.5, '01:00:00:00', '30')).toBe('01:04:20:15');
    expect(tcOffsetFor(529.08, '01:00:00:00', '30')).toBe('01:08:49:02');
    expect(tcOffsetFor(100, '00:00:00:00', '24')).toBe('00:01:40:00');
  });
});

describe('notesForStretch', () => {
  it('makes a lane a key (Live\'s names) in song beats on the tempo the song will have', async () => {
    const { set, clock, st } = await alpha();
    const map = tempoForStretch(set, clock, st, DUR).map!;
    const lanes = notesForStretch(set, clock, st, { dur: DUR, trackIds: ['11'], timing: { beatDur: 0.5, tempoMap: map } });
    expect(lanes.map((l) => [l.name, l.key, l.notes.length])).toEqual([['LIVE·Cues·C3', 60, 4], ['LIVE·Cues·E3', 64, 4]]);
    expect(lanes[0].notes.map((n) => n.start)).toEqual([1, 3, 5, 7]);
    expect(lanes[1].notes[0]).toEqual({ start: 0.25, full: expect.closeTo(0.5, 6), label: 'E3', velocity: 1 });
    expect(lanes[0].notes[0].velocity).toBe(0.79);
  });

  it('makes one lane of a track with more than 12 keys in the song', async () => {
    const { set, clock, st } = await alpha();
    const many: AlsSet = { ...set, tracks: set.tracks.map((t) => (t.id === '11' ? { ...t, midiClips: [{ name: '', start: 8, end: 24, disabled: false, color: null, notes: Array.from({ length: 13 }, (_, i) => ({ beat: 8 + i, dur: 0.5, key: 48 + i, vel: 100 })) }] } : t)) };
    const lanes = notesForStretch(many, clock, st, { dur: DUR, trackIds: ['11'], timing: { beatDur: 0.5 } });
    expect(lanes.map((l) => [l.name, l.notes.length])).toEqual([['LIVE·Cues', 13]]);
  });
});

describe('automationForStretch', () => {
  it('scales each envelope to 0–1 over its range, keeps a jump as two keys on one beat, steps an on / off parameter, and leaves a flat one out', async () => {
    const { set, clock, st } = await alpha();
    const map = tempoForStretch(set, clock, st, DUR).map!;
    const { lanes, flat } = automationForStretch(set, clock, st, { dur: DUR, trackIds: ['12', '13'], timing: { beatDur: 0.5, tempoMap: map } });
    expect(flat).toBe(1);
    expect(lanes.map((l) => [l.name, l.fromLive])).toEqual([
      ['LIVE·REFS·Mixer Volume', '12:500'], ['LIVE·FX <Main>·Auto Filter Filter Frequency', '13:600'], ['LIVE·FX <Main>·Mixer Track On', '13:602'], ['LIVE·FX <Main>·Shimmer Verb Size', '13:603'],
    ]);
    const end = lanes[0].keys.at(-1)![0];
    const vol = (v: number) => Number(((v - 0.0003162277571) / (1.99526238 - 0.0003162277571)).toFixed(3));
    expect(lanes[0].keys).toEqual([[0, vol(1), 'linear'], [4, vol(1), 'linear'], [12, vol(0.5), 'linear'], [22, vol(0.5), 'linear'], [22, vol(1), 'linear'], [end, vol(1), 'linear']]);
    expect(end).toBeCloseTo(st.endBeat - 8, 3);
    expect(lanes[1].keys.map((x) => [x[0], x[1]])).toEqual([[0, 0], [2, 0], [12, 1], [end, 1]]);
    expect(lanes[2].keys).toEqual([[0, 1, 'stepped'], [4, 1, 'stepped'], [4, 0, 'stepped'], [6, 0, 'stepped'], [6, 1, 'stepped'], [end, 1, 'stepped']]);
    expect(lanes[3].keys.map((x) => [x[0], x[1]])).toEqual([[0, 0], [8, 1], [end, 1]]);
  });
});

describe('planAbletonImport', () => {
  it('plans every part, and says when the song is neither as long as the set runs to the next locator nor ends with its music', async () => {
    const set = await fixtureSet();
    const plan = planAbletonImport(set, { locatorId: '1', parts: [...ALS_PARTS], tcStart: '01:00:00:00', sectionsTrackId: '10', noteTrackIds: ['11'], autoTrackIds: ['12', '13'] },
      { dur: DUR, fps: '25', A: fakeA(), cues: [], sectionsEdited: false, timing: { beatDur: 0.5 }, newId });
    expect(plan.tempo?.map).toHaveLength(10);
    expect(plan.sections?.sections).toHaveLength(6);
    expect(plan.cues?.added).toBe(3);
    expect(plan.tcOffset).toBe('01:00:04:00');
    expect(plan.notes).toHaveLength(2);
    expect(plan.automation?.lanes).toHaveLength(4);
    // 40 s, 4.25 s short of STOP: past the set's music (REFS to beat 40, 15.45 s in) and past BETA, the locator at its end
    expect(plan.notesOut).toEqual([
      '1 automation point is curved in Live — StruKture draws that segment straight',
      '1 tempo ramp laid as a step a beat, so every beat lands where Live plays it',
      `the song is 40.00 s long, and the set runs ${(40.8 + RAMP_SEC).toFixed(2)} s from ALPHA to STOP — check that the bounce starts at ALPHA`,
    ]);
    const tc = { locatorId: '1', parts: ['tc'] as const, tcStart: '01:00:00:00', sectionsTrackId: null, noteTrackIds: [], autoTrackIds: [] };
    const input = { fps: '25', A: null, cues: [], sectionsEdited: false, timing: { beatDur: 0.5 }, newId };
    // a bounce as long as the set runs to the next song: no warning
    const fit = planAbletonImport(set, tc, { ...input, dur: 40.8 + RAMP_SEC });
    expect(fit.notesOut).toEqual(['1 automation point is curved in Live — StruKture draws that segment straight']);
    // one that stops before the set's music does, and short of the next locator: the warning
    const short = planAbletonImport(set, tc, { ...input, dur: 10 });
    expect(short.notesOut).toEqual([
      '1 automation point is curved in Live — StruKture draws that segment straight',
      `the song is 10.00 s long, and the set runs ${(12 + RAMP_SEC).toFixed(2)} s from ALPHA to BETA — check that the bounce starts at ALPHA`,
    ]);
    // REFS cut to beat 29 (10.5 s in), the next locator BETA 15.45 s in: within a second of the music's end is a bounce of it
    const cut = { ...set, tracks: set.tracks.map((x) => (x.name === 'REFS' ? { ...x, audioClips: x.audioClips.map((c) => ({ ...c, end: 29 })) } : x)) };
    expect(planAbletonImport(cut, tc, { ...input, dur: 9.6 }).notesOut).toHaveLength(1);
    expect(planAbletonImport(cut, tc, { ...input, dur: 9.4 }).notesOut.at(-1)).toBe(`the song is 9.40 s long, and the set runs ${(12 + RAMP_SEC).toFixed(2)} s from ALPHA to BETA — check that the bounce starts at ALPHA`);
    // a song IMPORT A LIVE SET rendered from one track is checked against that track's music: CLICK alone runs to 40
    expect(planAbletonImport(cut, { ...tc, audio: '17' }, { ...input, dur: 9.6 }).notesOut).toHaveLength(2);
    expect(planAbletonImport(cut, { ...tc, audio: '17' }, { ...input, dur: 12 + RAMP_SEC }).notesOut).toHaveLength(1);
    // only what is asked
    const some = planAbletonImport(set, { locatorId: '1', parts: ['tc'], tcStart: '10:00:00:00', sectionsTrackId: null, noteTrackIds: [], autoTrackIds: [] }, { dur: DUR, fps: '25', A: null, cues: [], sectionsEdited: false, timing: { beatDur: 0.5 }, newId });
    expect(some).toMatchObject({ tempo: null, sections: null, cues: null, notes: null, automation: null, tcOffset: '10:00:04:00' });
    expect(() => planAbletonImport(set, { locatorId: '99', parts: ['tc'], tcStart: '', sectionsTrackId: null, noteTrackIds: [], autoTrackIds: [] }, { dur: DUR, fps: '25', A: null, cues: [], sectionsEdited: false, timing: { beatDur: 0.5 }, newId })).toThrow('the set has no locator "99"');
  });

  it('tracksInStretch lists the tracks with notes, named clips or changing automation in the song', async () => {
    const { set, st } = await alpha();
    expect(tracksInStretch(set, st)).toEqual([
      { id: '10', name: 'arrangement', kind: 'midi', notes: 0, namedClips: 5, envelopes: 0 },
      { id: '11', name: 'Cues', kind: 'midi', notes: 8, namedClips: 0, envelopes: 0 },
      { id: '12', name: 'REFS', kind: 'audio', notes: 0, namedClips: 0, envelopes: 1 },
      { id: '13', name: 'FX <Main>', kind: 'midi', notes: 0, namedClips: 0, envelopes: 3 },
      { id: '16', name: 'Stem', kind: 'audio', notes: 0, namedClips: 0, envelopes: 1 },
    ]);
  });
});
