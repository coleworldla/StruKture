/**
 * The Live Set reader [0.53.0] on __fixtures__/live12-mini.als — a small set in the shape Live 12.4 writes (made up):
 * six locators out of time order, a tempo with a ramp (beats 32 → 40, 120 → 160 BPM) and a jump at beat 40 (160 → 100),
 * a sections track, a looped clip that starts inside its loop, deactivated clips and notes, a session clip and a take
 * lane that are not the arrangement, and automation on the mixer, a device, a rack macro and a plug-in.
 */
import { describe, expect, it } from 'vitest';
import { alsClock, alsText, AlsFileError, liveNoteName, meterOf, parseAls, placeClipNotes, unescapeXml } from './ableton';
import { fixtureBytes, fixtureSet, RAMP_SEC as ramp } from './__fixtures__/liveSet';

async function refusal(p: Promise<unknown> | (() => unknown)): Promise<AlsFileError> {
  try { await (typeof p === 'function' ? p() : p); } catch (e) { if (e instanceof AlsFileError) return e; throw e; }
  throw new Error('not refused');
}

describe('alsText', () => {
  it('unpacks a gzipped set, takes plain XML as it is, and refuses anything else', async () => {
    expect((await alsText(fixtureBytes())).startsWith('<?xml')).toBe(true);
    expect(await alsText(new TextEncoder().encode('<?xml version="1.0"?><Ableton/>'))).toBe('<?xml version="1.0"?><Ableton/>');
    expect((await refusal(alsText(new TextEncoder().encode('MThd not a set')))).code).toBe('A1');
    // gzip's magic, then garbage: no set
    expect((await refusal(alsText(new Uint8Array([0x1f, 0x8b, 8, 0, 1, 2, 3, 4, 5, 6, 7, 8])))).code).toBe('A1');
  });
});

describe('parseAls', () => {
  it('reads the version, the locators (as the set keeps them) and the tempo breakpoints in order — a jump keeps Live\'s order', async () => {
    const set = await fixtureSet();
    expect(set.creator).toBe('Ableton Live 12.4.16');
    expect(set.version).toBe('12.0_12402');
    expect(set.locators).toEqual([
      { id: '3', beat: 40, name: 'BETA' }, { id: '1', beat: 8, name: 'ALPHA' }, { id: '2', beat: 24, name: 'HIT' },
      { id: '4', beat: 72, name: 'ALPHA x BETA' }, { id: '5', beat: 88, name: 'STOP' }, { id: '6', beat: 96, name: 'STOP' },
    ]);
    expect(set.tempo).toEqual([{ beat: -63072000, bpm: 120 }, { beat: 0, bpm: 120 }, { beat: 32, bpm: 120 }, { beat: 40, bpm: 160 }, { beat: 40, bpm: 100 }]);
    expect(set.meter).toEqual({ num: 4, den: 4 });
    expect(set.meterChanges).toBe(0);
    expect(set.notes).toEqual(['1 automation point is curved in Live — StruKture draws that segment straight']);
  });

  it('reads the tracks in order, the main one apart, names unescaped', async () => {
    const set = await fixtureSet();
    expect(set.tracks.map((t) => [t.id, t.kind, t.name])).toEqual([['10', 'midi', 'arrangement'], ['11', 'midi', 'Cues'], ['12', 'audio', 'REFS'], ['13', 'midi', 'FX <Main>'], ['14', 'return', 'A-VERB'], ['15', 'group', 'STEMS'], ['16', 'audio', 'Stem'], ['17', 'audio', 'CLICK']]);
    // where each one's audio goes, and its mixer [0.54.0]
    expect(set.tracks.map((t) => t.out)).toEqual(['', '', 'AudioOut/Main', '', '', 'AudioOut/Main', 'AudioOut/GroupTrack', 'AudioOut/External/S2']);
    expect(set.tracks[2].mixer).toEqual({ on: true, onTarget: '502', volume: 0.5, pan: 0, solo: false });
    expect(set.tracks[6]).toMatchObject({ group: '15', mixer: { on: true, onTarget: '660', volume: 1, pan: -0.5 } });
    expect(set.main.kind).toBe('main');
    // the main track's tempo and time signature are the set's tempo and meter, not lanes
    expect(set.main.envelopes).toEqual([]);
  });

  it('reads the arrangement\'s clips only — not a session slot\'s, not a take lane\'s', async () => {
    const set = await fixtureSet();
    const arr = set.tracks[0];
    expect(arr.midiClips.map((c) => [c.name, c.start, c.end, c.disabled])).toEqual([
      ['Intro', 8, 16, false], ['Verse & Hook', 16, 24, false], ['Chorus', 24, 28, false], ['chorus', 28, 32, false], ['Old idea', 32, 36, true], ['Outro', 40, 56, false],
    ]);
    expect(arr.midiClips[0].color).toBe(16);
    const refs = set.tracks[2];
    expect(refs.audioClips).toEqual([{ name: 'Alpha REF', start: 8, end: 40, file: '/Users/someone/Music/Show Project/Samples/Imported/Alpha REF.wav', rel: 'Samples/Imported/Alpha REF.wav', disabled: false, warped: true, warp: [{ sec: 0, beat: 0 }, { sec: 16, beat: 32 }], ls: 0, le: 32, sr: 0, loop: false, gain: 0.8 }]);
    expect(set.tracks[6].audioClips[0]).toMatchObject({ warped: false, ls: 1, le: 5, rel: 'Samples/Imported/Stem.wav' });
  });

  it('places a looped clip\'s notes where they play: from LoopStart + StartRelative, then round the loop; deactivated notes and clips play none', async () => {
    const set = await fixtureSet();
    const cues = set.tracks[1];
    expect(cues.midiClips[0].notes.map((n) => [n.beat, n.key, n.dur, n.vel])).toEqual([
      [8.25, 64, 0.5, 127], [9, 60, 0.5, 100], [10.25, 64, 0.5, 127], [11, 60, 0.5, 100], [12.25, 64, 0.5, 127], [13, 60, 0.5, 100], [14.25, 64, 0.5, 127], [15, 60, 0.5, 100],
    ]);
    expect(cues.midiClips[1]).toMatchObject({ disabled: true, notes: [] });
  });

  it('names each automated parameter: the mixer\'s, a device\'s, a rack macro by the name the rack gives it (written after it), a plug-in\'s own', async () => {
    const set = await fixtureSet();
    const p = (track: number) => set.tracks[track].envelopes.map((e) => ({ target: e.target, ...e.param, events: e.events.length }));
    expect(p(2)).toEqual([{ target: '500', id: '500', name: 'Volume', device: 'Mixer', kind: 'float', min: 0.0003162277571, max: 1.99526238, manual: 0.5, events: 5 }]);
    expect(p(3)).toEqual([
      { target: '600', id: '600', name: 'Filter Frequency', device: 'Auto Filter', kind: 'float', min: 19.9999981, max: 19999.9961, manual: 19999.9961, events: 3 },
      { target: '601', id: '601', name: 'Brightness', device: 'MY RACK', kind: 'float', min: 0, max: 127, manual: 64, events: 1 },
      { target: '602', id: '602', name: 'Track On', device: 'Mixer', kind: 'bool', min: 0, max: 1, manual: 1, events: 5 },
      { target: '603', id: '603', name: 'Size', device: 'Shimmer Verb', kind: 'float', min: 0, max: 1, manual: 0.25, events: 3 },
    ]);
    // a bool's events read 1 / 0; a curved point is marked
    expect(set.tracks[3].envelopes[2].events.map((e) => e.value)).toEqual([1, 1, 0, 0, 1]);
    expect(set.tracks[3].envelopes[0].events[2].curved).toBe(true);
    // a clip's own envelope (ClipEnvelope) is no track automation
    expect(set.tracks[1].envelopes).toEqual([]);
  });

  it('refuses XML that is not a Live Set, or is cut short or damaged', async () => {
    expect((await refusal(() => parseAls('<?xml version="1.0"?><Project><LiveSet/></Project>'))).code).toBe('A2');
    expect((await refusal(() => parseAls('<?xml version="1.0"?><Ableton Creator="x"></Ableton>'))).code).toBe('A2');
    expect((await refusal(() => parseAls('<Ableton><LiveSet><Tracks></LiveSet></Ableton>'))).message).toBe('its XML is damaged — </LiveSet> closes <Tracks>');
    expect((await refusal(() => parseAls('<Ableton><LiveSet><Tracks>'))).code).toBe('A3');
  });

  it('takes a set with no tempo automation at the tempo it is at, and a quoted ">" in a name', () => {
    const set = parseAls('<Ableton Creator="Ableton Live 11.3.4" MinorVersion="11.0_11300"><LiveSet><Tracks/><MasterTrack><DeviceChain><Mixer><Tempo><Manual Value="128" /><AutomationTarget Id="8" /></Tempo></Mixer></DeviceChain><AutomationEnvelopes><Envelopes/></AutomationEnvelopes></MasterTrack>'
      + '<Locators><Locators><Locator Id="1"><Time Value="4" /><Name Value="A > B" /></Locator></Locators></Locators></LiveSet></Ableton>');
    expect(set.tempo).toEqual([{ beat: 0, bpm: 128 }]);
    expect(set.locators[0].name).toBe('A > B');
    expect(alsClock(set.tempo).sec(4)).toBeCloseTo(1.875, 9);
  });
});

describe('alsClock', () => {
  it('turns beats into seconds through steady tempo, a straight-line ramp and a jump — and back', async () => {
    const c = alsClock((await fixtureSet()).tempo);
    expect(c.sec(0)).toBe(0);
    expect(c.sec(8)).toBeCloseTo(4, 9);
    expect(c.sec(32)).toBeCloseTo(16, 9);
    expect(c.sec(36)).toBeCloseTo(16 + 12 * Math.log(140 / 120), 9);
    expect(c.sec(40)).toBeCloseTo(16 + ramp, 9);
    expect(c.sec(72)).toBeCloseTo(16 + ramp + 32 * 0.6, 9);
    expect(c.sec(-4)).toBeCloseTo(-2, 9);
    for (const b of [0, 8, 31.5, 32, 33.3, 39.99, 40, 40.01, 72, 200]) expect(c.beat(c.sec(b))).toBeCloseTo(b, 8);
    expect(c.bpm(36)).toBeCloseTo(140, 9);
    expect(c.bpm(39.999)).toBeCloseTo(160, 2);
    expect(c.bpm(40)).toBe(100);
    expect(c.ramps).toEqual([[32, 40]]);
  });
});

describe('helpers', () => {
  it('meterOf, liveNoteName, unescapeXml and a clip with its loop off', () => {
    expect(meterOf(201)).toEqual({ num: 4, den: 4 });
    expect(meterOf(200)).toEqual({ num: 3, den: 4 });
    expect(meterOf(302)).toEqual({ num: 6, den: 8 });
    expect([liveNoteName(60), liveNoteName(36), liveNoteName(61), liveNoteName(0)]).toEqual(['C3', 'C1', 'C#3', 'C-2']);
    expect(unescapeXml('Verse &amp; Hook &lt;3 &#233;&#x41;')).toBe('Verse & Hook <3 éA');
    // loop off: LoopStart … LoopEnd plays over CurrentStart … CurrentEnd; a note past the clip's end is cut there
    expect(placeClipNotes({ cs: 100, ce: 104, ls: 2, le: 6, sr: 0, loop: false, raw: [{ t: 1, d: 1, v: 90, key: 40 }, { t: 2, d: 1, v: 90, key: 41 }, { t: 5.5, d: 2, v: 90, key: 42 }] }))
      .toEqual([{ beat: 100, dur: 1, key: 41, vel: 90 }, { beat: 103.5, dur: 0.5, key: 42, vel: 90 }]);
  });
});
