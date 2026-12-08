/**
 * A song cut elsewhere than a locator [0.56.0], planned on __fixtures__/live12-mini.als (120 BPM to beat 32, so beat 6
 * is 3 s; ALPHA at beat 8 = 4 s, HIT 24, BETA 40, ALPHA x BETA 72, STOP 88 and 96): its start at a beat of the set, Live's
 * bars, a typed start, the found start put on the beat, where FIND IN SET listens, and the sections of set-list songs
 * from the same set laid on the set's timeline.
 */
import { describe, expect, it } from 'vitest';
import { alsClock } from './ableton';
import {
  ALS_PARTS, cuesForStretch, defaultSectionsFrom, findRegion, liveBarBeat, parseSetStart, planAbletonImport, sanitizeAbletonOrigin, sectionsFromSongs,
  sectionTrackOf, setSignature, snapToBeat, startLabel, stretchAt, stretchFor, type SectionSource,
} from './abletonPlan';
import { fixtureSet } from './__fixtures__/liveSet';
import type { Analysis, Section } from './analysis';

const fakeA = (dur: number) => ({ dur, beatDur: 0.5, bpm: 120, C: { energy: new Float32Array(Math.ceil(dur * 30)).fill(0.5) }, sections: [] }) as unknown as Analysis;
const sec = (name: string, start: number, end: number, color = '#7dd8ff'): Section => ({ name, start, end, e: 0.5, color });
let k = 0;
const newId = () => `c${++k}`;

describe('Live\'s bars and a typed start', () => {
  it('reads a beat as Live\'s bar . beat . sixteenth, and the rest past a sixteenth in beats', async () => {
    const set = await fixtureSet();
    expect(liveBarBeat(set, 0)).toBe('1.1.1');
    expect(liveBarBeat(set, 6)).toBe('2.3.1');
    expect(liveBarBeat(set, 6.25)).toBe('2.3.2');
    expect(liveBarBeat(set, 6.3)).toBe('2.3.2 +0.050');
    expect(liveBarBeat({ meter: { num: 6, den: 8 } }, 3.5)).toBe('2.2.1');
    // Live's third field is a sixteenth whatever the time signature: two to an eighth-note beat
    expect(liveBarBeat({ meter: { num: 6, den: 8 } }, 3.25)).toBe('2.1.2');
    expect(set.meters).toEqual([{ beat: 0, num: 4, den: 4 }]);
  });

  it('counts bars through the set\'s time signature changes, both ways', async () => {
    const set = { ...(await fixtureSet()), meters: [{ beat: 0, num: 4, den: 4 }, { beat: 8, num: 3, den: 4 }, { beat: 14, num: 6, den: 8 }] };
    const clock = alsClock(set.tempo);
    expect(liveBarBeat(set, 8)).toBe('3.1.1');
    expect(liveBarBeat(set, 11)).toBe('4.1.1');
    expect(liveBarBeat(set, 13)).toBe('4.3.1');
    expect(liveBarBeat(set, 14.75)).toBe('5.2.2');
    expect(parseSetStart(set, clock, '4.1.1')).toEqual({ ok: true, beat: 11 });
    expect(parseSetStart(set, clock, '5.2.2')).toEqual({ ok: true, beat: 14.75 });
    expect(parseSetStart(set, clock, '4.4.1')).toMatchObject({ ok: false, why: expect.stringMatching(/3\/4: beats 1–3/) });
    expect(parseSetStart(set, clock, '5.1.3')).toMatchObject({ ok: false, why: expect.stringMatching(/sixteenths 1–2/) });
  });

  it('takes a bar, a bar and beat, a sixteenth, or a time of the set — and says why it cannot read the rest', async () => {
    const set = await fixtureSet();
    const clock = alsClock(set.tempo);
    expect(parseSetStart(set, clock, '2.3.1')).toEqual({ ok: true, beat: 6 });
    expect(parseSetStart(set, clock, 'bar 2')).toEqual({ ok: true, beat: 4 });
    expect(parseSetStart(set, clock, '2.3.3')).toEqual({ ok: true, beat: 6.5 });
    expect(parseSetStart(set, clock, '0:03.000')).toEqual({ ok: true, beat: 6 });
    expect(parseSetStart(set, clock, '3 s')).toEqual({ ok: true, beat: 6 });
    // past the ramp and the jump: the set's time through its own tempo
    const late = parseSetStart(set, clock, '0:40');
    expect(late.ok && clock.sec(late.beat)).toBeCloseTo(40, 5);
    expect(parseSetStart(set, clock, '2.5').ok).toBe(false);
    expect(parseSetStart(set, clock, 'soon')).toMatchObject({ ok: false, why: expect.stringMatching(/not a bar/) });
    expect(parseSetStart(set, clock, '')).toMatchObject({ ok: false });
  });
});

describe('the stretch from a beat', () => {
  it('starts at the beat, says where it is against the locators, and is the locator\'s stretch on a locator', async () => {
    const set = await fixtureSet();
    const clock = alsClock(set.tempo);
    const st = stretchAt(set, clock, 6, 40);
    expect(st).toMatchObject({ locator: null, startBeat: 6, label: 'bar 2.3.1 (1.00 s before ALPHA)' });
    expect(st.startSec).toBeCloseTo(3, 9);
    expect(st.endSec).toBeCloseTo(43, 9);
    expect(stretchAt(set, clock, 8, 40)).toMatchObject({ locator: { name: 'ALPHA' }, label: 'ALPHA' });
    expect(startLabel(set, clock, 200)).toMatch(/s after STOP\)$/);
    expect(() => stretchFor(set, clock, { locatorId: '', startBeat: null }, 40)).toThrow(/no start is chosen/);
    expect(() => stretchFor(set, clock, { locatorId: '', startBeat: -2 }, 40)).toThrow(/at or after its 0:00/);
  });

  it('makes the song\'s own locator a cue: a file cut a bar before it opens with the song before\'s tail', async () => {
    const set = await fixtureSet();
    const clock = alsClock(set.tempo);
    const st = stretchAt(set, clock, 6, 40);
    const p = cuesForStretch(set, clock, st, { dur: 40, cues: [], newId });
    expect(p.marks.map((m) => [m.name, m.songSec])).toEqual([['ALPHA', 1], ['HIT', 9], ['BETA', expect.any(Number)], ['ALPHA x BETA', expect.any(Number)]]);
  });

  it('plans every part from the beat: no "check the bounce" warning, the TC offset from the beat\'s time', async () => {
    const set = await fixtureSet();
    const plan = planAbletonImport(set, { locatorId: '', startBeat: 6, parts: ALS_PARTS, tcStart: '01:00:00:00', sectionsTrackId: sectionTrackOf(set)!.id, noteTrackIds: [], autoTrackIds: [] }, { dur: 20, fps: '25', A: fakeA(20), cues: [], sectionsEdited: false, timing: { beatDur: 0.5 }, newId });
    expect(plan.stretch.locator).toBeNull();
    expect(plan.tcOffset).toBe('01:00:03:00');
    expect(plan.notesOut.some((n) => /check that the bounce/.test(n))).toBe(false);
    // the arrangement's Intro clip (beats 8–16) starts a second in
    expect(plan.sections!.sections![0]).toMatchObject({ name: 'GAP' });
    expect(plan.sections!.sections!.find((x) => x.name === 'Intro')!.start).toBeCloseTo(1, 6);
    // the tempo map's Beat 1 is the set's bar line (beat 4, a second before the song's 0:00)
    expect(plan.tempo!.map![0]).toMatchObject({ start: 0, bpm: 120, anchor: -1 });
  });
});

describe('a found start on the set\'s beat', () => {
  it('moves to the nearest whole beat within 15 ms, and stays as heard further off', async () => {
    const clock = alsClock((await fixtureSet()).tempo);
    expect(snapToBeat(clock, 3.004)).toMatchObject({ beat: 6, snapped: true });
    expect(snapToBeat(clock, 3.004).by).toBeCloseTo(-0.004, 9);
    expect(snapToBeat(clock, 2.99).sec).toBeCloseTo(3, 9);
    expect(snapToBeat(clock, 3.05)).toMatchObject({ snapped: false, by: 0, sec: 3.05 });
  });
});

describe('where FIND IN SET listens', () => {
  it('from the locator before the one the name matches to the song\'s length past it; the whole set with none', async () => {
    const set = await fixtureSet();
    const clock = alsClock(set.tempo);
    // (the locator before ALPHA x BETA is BETA, 19 s before it: the stretch starts half a minute before the locator)
    const r = findRegion(set, clock, { name: '02_00 Alpha x Beta (Live)', dur: 30 });
    expect(r.around?.name).toBe('ALPHA x BETA');
    expect(r.from).toBeCloseTo(clock.sec(72) - 30, 6);
    expect(r.to).toBeCloseTo(clock.sec(72) + 60, 6);
    // a locator further on: from 10 s before the one before it
    const far = { ...set, locators: [...set.locators, { id: '50', beat: 300, name: 'FAR' }] };
    expect(findRegion(far, clock, { name: 'Far', dur: 30 }).from).toBeCloseTo(clock.sec(96) - 10, 6);
    const near = findRegion(set, clock, { name: 'whatever', dur: 30, near: '1' });
    expect(near.around?.name).toBe('ALPHA');
    expect(near.from).toBe(0);
    const whole = findRegion(set, clock, { name: 'Gamma', dur: 30 });
    expect(whole).toMatchObject({ from: 0, around: null });
    expect(whole.to).toBeGreaterThan(clock.sec(56));
  });
});

describe('sections from set-list songs of the same set', () => {
  const songA: SectionSource = { songId: 'a', name: 'ALPHA', startSec: 4, dur: 20, atLocator: true, sections: [sec('INTRO', 0, 10, '#ff4d8f'), sec('VERSE', 10, 20)] };
  const cutB: SectionSource = { songId: 'b', name: '01 Before', startSec: 0, dur: 30, atLocator: false, sections: [sec('TAIL', 0, 30, '#ffc94d')] };

  it('lays them on the set\'s timeline and cuts them to the song — the song at a locator wins, the one cut elsewhere fills', async () => {
    const set = await fixtureSet();
    const st = stretchAt(set, alsClock(set.tempo), 6, 25);
    const p = sectionsFromSongs([cutB, songA], st, { dur: 25, A: fakeA(25), cues: [], sectionsEdited: false });
    expect(p.why).toBeNull();
    expect(p.sections!.map((x) => [x.name, Number(x.start.toFixed(3)), Number(x.end.toFixed(3))])).toEqual([['TAIL', 0, 1], ['INTRO', 1, 11], ['VERSE', 11, 21], ['TAIL', 21, 25]]);
    // names and colours as they are
    expect(p.sections!.find((x) => x.name === 'INTRO')!.color).toBe('#ff4d8f');
    expect(p.from).toEqual([{ name: 'ALPHA', count: 2 }, { name: '01 Before', count: 2 }]);
  });

  it('two songs of the set over one moment: the one that started last is the one playing there', async () => {
    const set = await fixtureSet();
    const st = stretchAt(set, alsClock(set.tempo), 6, 25);
    const longA: SectionSource = { ...songA, dur: 40, sections: [sec('LONG', 0, 40)] };
    const next: SectionSource = { songId: 'n', name: 'NEXT', startSec: 14, dur: 30, atLocator: true, sections: [sec('NEXT', 0, 30)] };
    const p = sectionsFromSongs([longA, next], st, { dur: 25, A: fakeA(25), cues: [], sectionsEdited: false });
    // (the second before LONG starts is nobody's: GAP)
    expect(p.sections!.map((x) => x.name)).toEqual(['GAP', 'LONG', 'NEXT']);
    expect(p.sections![2].start).toBeCloseTo(11, 6);
  });

  it('leaves the song itself out, and says why when nothing covers it', async () => {
    const set = await fixtureSet();
    const st = stretchAt(set, alsClock(set.tempo), 200, 10);
    expect(sectionsFromSongs([songA], st, { dur: 10, A: fakeA(10), cues: [], sectionsEdited: false }).why).toMatch(/covers the song's stretch/);
    expect(sectionsFromSongs([songA], st, { dur: 10, A: fakeA(10), cues: [], sectionsEdited: false, songId: 'a' }).why).toMatch(/no set-list song came from this set/);
  });

  it('are the default only where the set has no section clips in the song', async () => {
    const set = await fixtureSet();
    const clock = alsClock(set.tempo);
    const track = sectionTrackOf(set);
    expect(defaultSectionsFrom(track, stretchAt(set, clock, 6, 20), [songA])).toBe('clips');
    // past the Outro clip (beats 40–56) there are no section clips
    const late = stretchAt(set, clock, 60, 8);
    expect(defaultSectionsFrom(track, late, [songA])).toBe('clips');
    expect(defaultSectionsFrom(track, late, [{ ...songA, startSec: late.startSec - 2 }])).toBe('songs');
    expect(defaultSectionsFrom(track, late, [{ ...songA, startSec: late.startSec - 2 }], 'a')).toBe('clips');
    // and the plan takes them when asked
    const plan = planAbletonImport(set, { locatorId: '', startBeat: 60, parts: ['sections'], sectionsFrom: 'songs', tcStart: '01:00:00:00', sectionsTrackId: track!.id, noteTrackIds: [], autoTrackIds: [] }, { dur: 8, fps: '25', A: fakeA(8), cues: [], sectionsEdited: false, timing: { beatDur: 0.5 }, newId, sectionSources: [{ ...songA, startSec: late.startSec - 2 }] });
    // (its INTRO runs to 8 s in, the song's end; its VERSE is past it)
    expect(plan.sections!.sections!.map((x) => [x.name, x.start, x.end])).toEqual([['INTRO', 0, 8]]);
  });
});

describe('where a song sits in its set', () => {
  it('signs the set\'s arrangement: a copy with locators added or another tempo is the same set, a clip moved is not', async () => {
    const set = await fixtureSet();
    const copy = { ...set, locators: [...set.locators, { id: '99', beat: 12, name: 'MD CUE' }] };
    expect(setSignature(copy)).toBe(setSignature(set));
    // saved again at another tempo: the same clips where they were — the same set
    expect(setSignature({ ...set, tempo: set.tempo.map((p, i) => (i === 1 ? { ...p, bpm: p.bpm + 1 } : p)) } as typeof set)).toBe(setSignature(set));
    // another show at the same tempo (a clip somewhere else) is not
    const moved = { ...set, tracks: set.tracks.map((t) => (t.midiClips.length ? { ...t, midiClips: t.midiClips.map((c, j) => (j === 0 ? { ...c, start: c.start + 1 } : c)) } : t)) };
    expect(setSignature(moved)).not.toBe(setSignature(set));
    expect(sanitizeAbletonOrigin({ set: 'Show.als', sig: 'x', startBeat: 6, startSec: 3, at: 'beat' })).toEqual({ set: 'Show.als', sig: 'x', startBeat: 6, startSec: 3, at: 'beat' });
    expect(sanitizeAbletonOrigin({ set: 'Show.als', startBeat: 6 })).toBeUndefined();
  });
});
