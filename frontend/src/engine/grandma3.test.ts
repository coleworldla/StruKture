import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MA3_FIRST_SEQUENCE, ma3Lua, ma3Name, ma3Sequences, ma3Xml, type Ma3Song } from './grandma3';
import { setCustomCueTypes } from './cueTypes';
import type { Cue } from './state';

/** TO GRANDMA3 [0.59.0]: the show's cues as a grandMA3 plugin — one sequence a cue type, names safe for the command line. */
const cue = (t: number, name: string, dept: string): Cue => ({ id: `${name}${t}`, t, name, dept, notes: '' });
const songs: Ma3Song[] = [
  { name: 'Opener', tcOffset: '01:00:00:00', cues: [cue(30, 'Chorus hit', 'lighting'), cue(10, 'Intro look', 'lighting'), cue(30, 'Gerbs', 'pyro')] },
  { name: 'Punt', tcOffset: '', filler: true, cues: [cue(1, 'never', 'lighting')] },
  { name: 'Second "song"', tcOffset: '01:04:00:00', cues: [cue(5, 'Wash', 'lighting'), cue(50, 'Jets', 'x-co2'), cue(20, '', 'video')] },
];

beforeEach(() => setCustomCueTypes([{ id: 'x-co2', name: 'CO2', color: '#4dd0e1' }]));
afterEach(() => setCustomCueTypes([]));

describe('the sequences', () => {
  it('one a cue type that has cues, in the show\'s type order; fillers left out', () => {
    expect(ma3Sequences(songs, '30').map((s) => `${s.name}:${s.cues.length}`)).toEqual(['SK VIDEO:1', 'SK LIGHTING:3', 'SK PYRO:1', 'SK CO2:1']);
  });
  it('every cue of the type, song by song, each song\'s in time order, named with its song and its timecode', () => {
    expect(ma3Sequences(songs, '30')[1].cues).toEqual([
      'Intro look · Opener · 01:00:10:00', 'Chorus hit · Opener · 01:00:30:00', 'Wash · Second song · 01:04:05:00',
    ]);
  });
  it('a cue with no name is still a cue', () => {
    expect(ma3Sequences(songs, '30')[0].cues).toEqual(['Cue · Second song · 01:04:20:00']);
  });
  it('a long cue name is cut before the song and the timecode, which the operator reads the cue by [0.64.0]', () => {
    const long = 'Every wash up on the downbeat while the followspots pick the singer up stage left and the haze builds';
    const [seq] = ma3Sequences([{ name: 'Glass Harbor', tcOffset: '01:00:00:00', cues: [cue(30, long, 'lighting')] }], '30');
    expect(seq.cues[0].length).toBeGreaterThan(90);
    expect(seq.cues[0].length).toBeLessThanOrEqual(96);
    expect(seq.cues[0].endsWith('… · Glass Harbor · 01:00:30:00')).toBe(true);
    expect(seq.cues[0].startsWith('Every wash up on the downbeat')).toBe(true);
    // a song name as long: both are cut, the timecode never
    const [both] = ma3Sequences([{ name: 'Night Signal '.repeat(12), tcOffset: '01:00:00:00', cues: [cue(30, long, 'lighting')] }], '30');
    expect(both.cues[0].length).toBeLessThanOrEqual(96);
    expect(both.cues[0]).toMatch(/^Every wash .*… · Night Signal .*… · 01:00:30:00$/);
    // exactly as long as the desk takes: nothing is cut
    const fits = 'x'.repeat(96 - ' · Glass Harbor · 01:00:30:00'.length);
    expect(ma3Sequences([{ name: 'Glass Harbor', tcOffset: '01:00:00:00', cues: [cue(30, fits, 'lighting')] }], '30')[0].cues[0]).toBe(`${fits} · Glass Harbor · 01:00:30:00`);
  });
  it('a show with no cues gives no sequence', () => {
    expect(ma3Sequences([{ name: 'A', tcOffset: '', cues: [] }], '30')).toEqual([]);
  });
});

describe('a name on the desk', () => {
  it('has no quote (it would end the command\'s name), no control character, and an end', () => {
    expect(ma3Name('Say "go"\tnow\n')).toBe('Say go now');
    expect(ma3Name('x'.repeat(300))).toHaveLength(96);
  });
});

describe('the plugin', () => {
  const text = () => ma3Lua('Summer "Tour"', ma3Sequences(songs, '30'), '10 Nov 2026');

  it('lists every sequence and cue as Lua strings, and ends as grandMA3\'s own plugins do', () => {
    expect(text()).toContain('  { name = "SK LIGHTING", cues = {\n    "Intro look · Opener · 01:00:10:00",\n    "Chorus hit · Opener · 01:00:30:00",\n    "Wash · Second song · 01:04:05:00",\n  } },');
    expect(text().trimEnd().endsWith('return Main')).toBe(true);
    expect(text()).toContain('local function Main(display_handle, argument)');
  });

  it('builds with the calls grandMA3\'s shipped plugins use, in their order', () => {
    const t = text();
    const order = ['Cmd("Store Sequence " .. number .. " /nc")', 'DataPool().Sequences:Ptr(number)', 'seq:Resize(0)', 'coroutine.yield()', 'seq.Name = s.name', 'Cmd("store " .. seq:ToAddr() .. " cue " .. c .. \' "\' .. s.cues[c] .. \'" /NC\')'];
    const at = order.map((o) => t.indexOf(o));
    expect(at.every((i) => i > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it('never writes over a sequence: it looks for a free block, says which, and builds nothing without a yes', () => {
    const t = text();
    expect(t).toContain(`local FIRST = ${MA3_FIRST_SEQUENCE}`);
    expect(t).toContain('if DataPool().Sequences:Ptr(base + i - 1) ~= nil then free = false end');
    expect(t.indexOf('if not Confirm(TITLE, "Build "')).toBeLessThan(t.indexOf('Cmd("Store Sequence "'));
    expect(t).toContain('with 6 cues in all?');
  });

  it('no string in it can end early: every quote in a name is gone before it is written', () => {
    const body = text().split('local SEQUENCES = {')[1].split('\n}\nlocal FIRST')[0];
    for (const line of body.split('\n').filter((l) => l.startsWith('    "'))) expect(line).toMatch(/^ {4}"[^"\\]*",$/);
    expect(text().split('\n')[0]).toBe('-- StruKture cue lists for grandMA3 — Summer Tour — 10 Nov 2026');
  });

  it('the .xml is grandMA3\'s example plugin\'s shape: a UserPlugin with the .lua beside it, by file name', () => {
    expect(ma3Xml('StruKture cues Tour & co', 'StruKture cues Tour.lua')).toBe(
      '<?xml version="1.0" encoding="UTF-8"?>\n<GMA3 DataVersion="0.8.84.0">\n    <UserPlugin Name="StruKture cues Tour &amp; co" Version="0.0.0.0">\n        <ComponentLua Name="StruKture cues Tour" FileName="StruKture cues Tour.lua" />\n    </UserPlugin>\n</GMA3>\n');
  });
});
