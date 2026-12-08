/**
 * A song's mix planned from the Live Set [0.54.0], on __fixtures__/live12-mini.als: REFS (out to Main at 0.5, a warped
 * clip 8–40 at 120 BPM with clip gain 0.8, across the tempo ramp 32 → 40), Stem (in the group STEMS at 0.5, unwarped
 * from 1 s of its file, panned left, off from beat 12 to 14) and CLICK (out to hardware).
 */
import { describe, expect, it } from 'vitest';
import { alsClock, type AlsAudioClip } from './ableton';
import { clipSegments, mainRouteBlock, musicEndBeat, nearSet, onIntervals, planSongMix, resolveSources, warpSec } from './abletonRender';
import { join } from '@/persist/paths';
import { fixtureSet, RAMP_SEC } from './__fixtures__/liveSet';

describe('what Live\'s main output plays', () => {
  it('a track reaches it directly or through its groups; one out to hardware does not', async () => {
    const set = await fixtureSet();
    const t = (name: string) => set.tracks.find((x) => x.name === name)!;
    expect(mainRouteBlock(set, t('REFS'))).toBeNull();
    expect(mainRouteBlock(set, t('Stem'))).toBeNull();
    expect(mainRouteBlock(set, t('CLICK'))).toBe('it goes out to hardware (S2)');
    expect(mainRouteBlock(set, { ...t('Stem'), group: '99' })).toBe('Stem goes to a group that is not there');
    expect(mainRouteBlock(set, { ...t('Stem'), out: 'AudioOut/Track.3' })).toBe('it goes to Track.3');
  });

  it('a track plays where its Track On and every group\'s above it are on', async () => {
    const set = await fixtureSet();
    const stem = set.tracks.find((x) => x.name === 'Stem')!;
    expect(onIntervals(set, stem, 8, 40)).toEqual([[8, 12], [14, 40]]);
    const off = { ...set, tracks: set.tracks.map((x) => (x.name === 'STEMS' ? { ...x, mixer: { ...x.mixer, on: false } } : x)) };
    expect(onIntervals(off, stem, 8, 40)).toEqual([]);
  });
});

describe('a clip\'s pieces', () => {
  it('a warped clip at its own tempo plays as recorded, faster through a ramp, its loop wrapping', async () => {
    const set = await fixtureSet();
    const clock = alsClock(set.tempo);
    const refs = set.tracks.find((x) => x.name === 'REFS')!.audioClips[0];
    const segs = clipSegments(refs, clock, 8, 40, clock.sec(8), clock.ramps);
    // 8 → 32 steady at the clip's own 120 BPM: one piece at rate 1
    expect(segs[0]).toEqual({ outStart: 0, outEnd: 12, srcStart: 0, rate: 1 });
    // then a piece a beat through the ramp, each half a second of the file in less time
    expect(segs).toHaveLength(1 + 8);
    expect(segs[1].srcStart).toBeCloseTo(12, 9);
    expect(segs[1].rate).toBeCloseTo(0.5 / (12 * Math.log(125 / 120)), 6);
    expect(segs.slice(1).every((g, i, a) => i === 0 || g.rate > a[i - 1].rate)).toBe(true);
    expect(segs.at(-1)!.outEnd).toBeCloseTo(12 + RAMP_SEC, 9);
    // a looped clip: the file from its loop start again at each wrap
    const loop: AlsAudioClip = { ...refs, start: 0, end: 8, ls: 0, le: 2, sr: 0, loop: true, warp: [{ sec: 0, beat: 0 }, { sec: 1, beat: 2 }] };
    expect(clipSegments(loop, clock, 0, 8, 0, [])).toEqual([0, 1, 2, 3].map((k) => ({ outStart: k, outEnd: k + 1, srcStart: 0, rate: 1 })));
    // started inside its loop (StartRelative 1 beat): the first pass from the middle
    expect(clipSegments({ ...loop, sr: 1 }, clock, 0, 3, 0, [])).toEqual([{ outStart: 0, outEnd: 0.5, srcStart: 0.5, rate: 1 }, { outStart: 0.5, outEnd: 1.5, srcStart: 0, rate: 1 }]);
  });

  it('a clip across a tempo jump is cut at the jump: each side at its own rate', async () => {
    const set = await fixtureSet();
    const refs = set.tracks.find((x) => x.name === 'REFS')!.audioClips[0];
    // 120 BPM, then 90 from beat 16 — no ramp between
    const clock = alsClock([{ beat: -63072000, bpm: 120 }, { beat: 0, bpm: 120 }, { beat: 16, bpm: 120 }, { beat: 16, bpm: 90 }]);
    expect(clock.breaks).toEqual([0, 16]);
    const clip = { ...refs, start: 0, end: 32, ls: 0, le: 32 };
    const segs = clipSegments(clip, clock, 0, 32, 0, clock.ramps);
    expect(segs).toHaveLength(2);
    expect(segs[0]).toEqual({ outStart: 0, outEnd: 8, srcStart: 0, rate: 1 });
    expect(segs[1].outStart).toBe(8);
    expect(segs[1].outEnd).toBeCloseTo(8 + 16 * 60 / 90, 9);
    expect(segs[1].srcStart).toBe(8);
    expect(segs[1].rate).toBeCloseTo(0.75, 9);
  });

  it('an unwarped looped clip wraps every loop length of the song\'s seconds, wherever that falls in beats', async () => {
    const set = await fixtureSet();
    const stem = set.tracks.find((x) => x.name === 'Stem')!.audioClips[0];
    const clock = alsClock(set.tempo);
    // loop 1 s … 2.5 s of the file (1.5 s), from beat 8 (4 s) for 4 s: wraps at 1.5 s and 3 s of the song
    const loop = { ...stem, start: 8, end: 16, ls: 1, le: 2.5, sr: 0, loop: true };
    const segs = clipSegments(loop, clock, 8, 16, clock.sec(8), clock.ramps);
    expect(segs.map((g) => [Number(g.outStart.toFixed(6)), Number(g.outEnd.toFixed(6)), Number(g.srcStart.toFixed(6)), g.rate])).toEqual([[0, 1.5, 1, 1], [1.5, 3, 1, 1], [3, 4, 1, 1]]);
  });

  it('warpSec: straight between markers, carried on past the ends', () => {
    const w = [{ sec: 1, beat: 0 }, { sec: 3, beat: 4 }, { sec: 4, beat: 6 }];
    expect([warpSec(w, -2), warpSec(w, 0), warpSec(w, 2), warpSec(w, 5), warpSec(w, 8)]).toEqual([0, 1, 2, 3.5, 5]);
  });
});

describe('planSongMix', () => {
  it('mixes every audio track heard, at its gains, where it is on', async () => {
    const set = await fixtureSet();
    const plan = planSongMix(set, 8, 40);
    expect(plan.duration).toBeCloseTo(12 + RAMP_SEC, 9);
    expect(plan.tracks).toEqual(['REFS', 'Stem']);
    expect(plan.silent).toEqual([{ track: 'CLICK', why: 'it goes out to hardware (S2)' }]);
    const refs = plan.sources.find((s) => s.track === 'REFS')!;
    expect([refs.gainL, refs.gainR]).toEqual([0.4, 0.4]);
    expect(refs.rel).toBe('Samples/Imported/Alpha REF.wav');
    const stem = plan.sources.find((s) => s.track === 'Stem')!;
    // in a group at 0.5, panned half left; unwarped from 1 s of its file, off for beats 12 – 14
    expect([stem.gainL, stem.gainR]).toEqual([0.5, 0.25]);
    expect(stem.segments).toEqual([{ outStart: 0, outEnd: 2, srcStart: 1, rate: 1 }, { outStart: 3, outEnd: 4, srcStart: 4, rate: 1 }]);
    expect(plan.notes).toEqual(['1 unwarped clip plays at its file\'s own speed', '1 MIDI track with notes in the song — instruments are not rendered, so it is not in the mix']);
    // one track alone, whatever its routing
    expect(planSongMix(set, 8, 40, '17').tracks).toEqual(['CLICK']);
  });

  it('a set saved with a track soloed mixes what Live plays: the soloed tracks; a one-marker warped clip is left out', async () => {
    const set = await fixtureSet();
    const soloed = { ...set, tracks: set.tracks.map((x) => (x.name === 'STEMS' ? { ...x, mixer: { ...x.mixer, solo: true } } : x)) };
    const plan = planSongMix(soloed, 8, 40);
    expect(plan.tracks).toEqual(['Stem']);
    expect(plan.silent).toContainEqual({ track: 'REFS', why: 'another track is soloed in the set' });
    expect(plan.notes).toContain('a track is soloed in the set — the mix is what Live\'s main output plays: the soloed tracks');
    const oneMarker = { ...set, tracks: set.tracks.map((x) => (x.name === 'REFS' ? { ...x, audioClips: x.audioClips.map((c) => ({ ...c, warp: c.warp.slice(0, 1) })) } : x)) };
    const p2 = planSongMix(oneMarker, 8, 40);
    expect(p2.tracks).toEqual(['Stem']);
    expect(p2.notes).toContain('1 warped clip has one warp marker, so no tempo of its own in the set — left out of the mix');
  });

  it('where a stretch\'s music ends: the bar after the last piece heard — Track On and the routing count, nothing heard is null [0.56.0]', async () => {
    const set = await fixtureSet();
    expect(planSongMix(set, 8, 40).lastBeat).toBe(40);
    expect(planSongMix(set, 40, 72).lastBeat).toBeNull();
    expect(musicEndBeat(set, 40, 72)).toBeNull();
    // REFS cut to beat 29: the bar after it is beat 32 (4/4 from the arrangement's start) — 30 in 3/4
    const cut = { ...set, tracks: set.tracks.map((x) => (x.name === 'REFS' ? { ...x, audioClips: x.audioClips.map((c) => ({ ...c, end: 29 })) } : x)) };
    expect(planSongMix(cut, 8, 40).lastBeat).toBe(29);
    expect(musicEndBeat(cut, 8, 40)).toBe(32);
    expect(musicEndBeat({ ...cut, meter: { num: 3, den: 4 } }, 8, 40)).toBe(30);
    // a clip that ends on a bar line ends there, a float hair either side of it too; a few thousandths over, the next bar
    expect(musicEndBeat(set, 8, 88)).toBe(40);
    const refsTo = (end: number) => ({ ...set, tracks: set.tracks.map((x) => (x.name === 'REFS' ? { ...x, audioClips: x.audioClips.map((c) => ({ ...c, end })) } : x)) });
    expect(musicEndBeat(refsTo(39.999994536713), 8, 88)).toBe(40);
    expect(musicEndBeat(refsTo(40.0005), 8, 88)).toBe(40);
    expect(musicEndBeat(refsTo(40.002), 8, 88)).toBe(44);
    // a set that changes time signature counts its bars from the song's locator: 3/4 from beat 8, REFS to 30 → 32
    expect(musicEndBeat({ ...refsTo(30), meter: { num: 3, den: 4 } }, 8, 88)).toBe(30);
    expect(musicEndBeat({ ...refsTo(30), meter: { num: 3, den: 4 }, meterChanges: 1 }, 8, 88)).toBe(32);
    // CLICK runs to 40 out to hardware: not the main mix's music — heard alone, it is
    const audioOnly = { ...cut, tracks: cut.tracks.filter((x) => x.kind !== 'midi' && x.name !== 'REFS') };
    expect(musicEndBeat(audioOnly, 8, 88)).toBe(16);
    expect(musicEndBeat(audioOnly, 8, 88, '17')).toBe(40);
    // Stem played to 13 but off (Track On) from 12: its music ends at 12
    const offEnd = { ...audioOnly, tracks: audioOnly.tracks.map((x) => (x.name === 'Stem' ? { ...x, audioClips: x.audioClips.map((c) => ({ ...c, end: 13 })) } : x)) };
    expect(planSongMix(offEnd, 8, 88).lastBeat).toBe(12);
  });

  it('the music ends with what Live plays there, rendered or not: a MIDI track\'s notes, a one-marker clip — and only what the main output hears [0.56.0]', async () => {
    const set = await fixtureSet();
    // Cues (MIDI, to the main output) plays notes 8 – 16; stretched to 20, its clip is the set's last music there
    const cuesTo20 = { ...set, tracks: set.tracks.filter((x) => x.name !== 'REFS').map((x) => (x.name === 'Cues' ? { ...x, midiClips: x.midiClips.map((c) => (c.disabled ? c : { ...c, end: 20 })) } : x)) };
    expect(planSongMix(cuesTo20, 8, 88).lastBeat).toBe(20);
    expect(planSongMix(cuesTo20, 8, 88).tracks).toEqual(['Stem']);
    // … not out to hardware, nor heard alone through one audio track
    const cuesOut = { ...cuesTo20, tracks: cuesTo20.tracks.map((x) => (x.name === 'Cues' ? { ...x, out: 'AudioOut/External/S3' } : x)) };
    expect(planSongMix(cuesOut, 8, 88).lastBeat).toBe(16);
    expect(planSongMix(cuesTo20, 8, 88, '16').lastBeat).toBe(16);
    // REFS's clip with one warp marker is left out of the mix, but Live plays it to 40
    const oneMarker = { ...set, tracks: set.tracks.map((x) => (x.name === 'REFS' ? { ...x, audioClips: x.audioClips.map((c) => ({ ...c, warp: c.warp.slice(0, 1) })) } : x)) };
    expect(planSongMix(oneMarker, 8, 88).tracks).toEqual(['Stem']);
    expect(planSongMix(oneMarker, 8, 88).lastBeat).toBe(40);
    // with STEMS soloed, Live's main output plays Stem alone: REFS and Cues are not its music
    const soloed = { ...cuesTo20, tracks: [...cuesTo20.tracks, set.tracks.find((x) => x.name === 'REFS')!].map((x) => (x.name === 'STEMS' ? { ...x, mixer: { ...x.mixer, solo: true } } : x)) };
    expect(planSongMix(soloed, 8, 88).lastBeat).toBe(16);
  });

  it('finds each file next to the set, else where the set saved it, and names the ones not there', async () => {
    const set = await fixtureSet();
    const plan = planSongMix(set, 8, 40);
    expect(nearSet('C:\\Shows\\Set Project', 'Samples/Imported/x.wav', join)).toBe('C:\\Shows\\Set Project\\Samples\\Imported\\x.wav');
    const there = new Set(['/shows/set/Samples/Imported/Alpha REF.wav']);
    const r = resolveSources(plan, '/shows/set', (p) => there.has(p), join);
    expect(r.sources.map((s) => s.path)).toEqual(['/shows/set/Samples/Imported/Alpha REF.wav']);
    expect(r.missing).toEqual(['Samples/Imported/Stem.wav']);
    const saved = resolveSources(plan, '/elsewhere', (p) => p.startsWith('/Users/someone'), join);
    expect(saved.sources.map((s) => s.path)).toEqual(['/Users/someone/Music/Show Project/Samples/Imported/Alpha REF.wav', '/Users/someone/Music/Show Project/Samples/Imported/Stem.wav']);
  });
});
