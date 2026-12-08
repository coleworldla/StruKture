import { describe, expect, it } from 'vitest';
import { readMidi, ReaperFileError } from './midiRead';
import { buildMarkerMidi } from './midiFile';
import { parseReaperFile } from './reaper';

const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u16 = (n: number) => [(n >>> 8) & 255, n & 255];
const header = (format: number, tracks: number, division: number) => [0x4d, 0x54, 0x68, 0x64, ...u32(6), ...u16(format), ...u16(tracks), ...u16(division)];
const track = (body: number[]) => [0x4d, 0x54, 0x72, 0x6b, ...u32(body.length), ...body];
const meta = (type: number, data: number[]) => [0xff, type, data.length, ...data];
const ascii = (s: string) => Array.from(s).map((c) => c.charCodeAt(0));
const EOT = [0, 0xff, 0x2f, 0];
const tempo = (bpm: number) => { const us = Math.round(60e6 / bpm); return meta(0x51, [(us >>> 16) & 255, (us >>> 8) & 255, us & 255]); };

function code(fn: () => unknown): string {
  try { fn(); } catch (e) { if (e instanceof ReaperFileError) return e.code; throw e; }
  return '';
}

describe('readMidi', () => {
  it('reads back what the REAPER export writes: cues and sections within 1 ms over a two-range tempo map, UTF-8 names', () => {
    const tempoPts = [{ t: 0, bpm: 110.344828 }, { t: 2.175, bpm: 128 }];
    const cues = [{ t: 0.5, name: 'Intro hit' }, { t: 12.4, name: 'Café · LX' }, { t: 123.456, name: 'PYRO · Flames 🔥' }];
    const sections = [{ t: 0, name: 'INTRO' }, { t: 2.175, name: 'VERSE' }, { t: 64.3, name: 'DROP' }];
    const m = readMidi(buildMarkerMidi({ name: 'Show Song', tempo: tempoPts, sections, cues }));
    expect(m.format).toBe(0);
    expect(m.tracks).toBe(1);
    expect(m.division).toEqual({ ppq: 960 });
    expect(m.tempos.map((x) => Number(x.bpm.toFixed(2)))).toEqual([110.34, 128]);
    const got = (type: number) => m.metas.filter((x) => x.type === type);
    expect(got(7).map((x) => x.text)).toEqual(cues.map((c) => c.name));
    expect(got(6).map((x) => x.text)).toEqual(sections.map((s) => s.name));
    got(7).forEach((x, k) => expect(Math.abs(x.sec - cues[k].t)).toBeLessThan(0.001));
    got(6).forEach((x, k) => expect(Math.abs(x.sec - sections[k].t)).toBeLessThan(0.001));
    expect(m.textEvents).toBe(1);   // the track name
    expect(m.notes).toEqual([]);
  });

  it('a name that is not UTF-8 is read as Windows-1252', () => {
    const m = readMidi(Uint8Array.from([...header(0, 1, 480), ...track([0, ...meta(0x07, [0x43, 0x61, 0x66, 0xe9]), ...EOT])]));
    expect(m.metas[0].text).toBe('Café');
  });

  it('walks running status and a sysex to the markers after them', () => {
    // a note on, a second one 240 ticks later in running status, a sysex, a note off, a program and a pressure change
    const body = [0, 0x90, 60, 100, 0x81, 0x70, 62, 100, 0, 0xf0, 3, 1, 2, 0xf7, 0, 0x80, 60, 0, 0, 0xc0, 5, 0, 0xd0, 7, 0, ...meta(0x06, ascii('VERSE')), ...EOT];
    const m = readMidi(Uint8Array.from([...header(0, 1, 480), ...track(body)]));
    // 240 ticks at 120 BPM = 0.25 s
    expect(m.metas).toEqual([{ sec: 0.25, type: 6, text: 'VERSE', track: 1 }]);
    expect(m.notes).toEqual([]);
  });

  it('a format 1 file: the tempo in the first track places the markers of the second', () => {
    const t0 = track([0, ...tempo(60), ...EOT]);
    const t1 = track([0x83, 0x60, ...meta(0x07, ascii('Hit')), ...EOT]);   // 480 ticks
    const m = readMidi(Uint8Array.from([...header(1, 2, 480), ...t0, ...t1]));
    expect(m.format).toBe(1);
    expect(m.tracks).toBe(2);
    expect(m.metas).toEqual([{ sec: 1, type: 7, text: 'Hit', track: 2 }]);
    expect(m.tempos).toEqual([{ sec: 0, bpm: 60 }]);
  });

  it('a SMPTE division (25 fps, 40 ticks a frame) places by ticks alone', () => {
    const div = ((-25 & 0xff) << 8) | 40;
    const m = readMidi(Uint8Array.from([...header(0, 1, div), ...track([0x83, 0x68, ...meta(0x07, ascii('A')), ...EOT])]));   // 488 ticks
    expect(m.division).toEqual({ fps: 25, tpf: 40 });
    expect(m.metas[0].sec).toBeCloseTo(488 / 1000, 9);
  });

  it('refuses a format 2 file and a file that is not MIDI', () => {
    expect(code(() => readMidi(Uint8Array.from([...header(2, 1, 480), ...track(EOT)])))).toBe('R8');
    expect(code(() => readMidi(new TextEncoder().encode('<REAPER_PROJECT 0.1')))).toBe('R7');
  });

  it('a track cut short ends there with a note — what was read before it stays', () => {
    const body = [0, ...meta(0x07, ascii('Kept')), 0, 0xff, 0x07, 10, 0x41];
    const bytes = Uint8Array.from([...header(0, 1, 480), 0x4d, 0x54, 0x72, 0x6b, ...u32(body.length + 20), ...body]);
    const m = readMidi(bytes);
    expect(m.metas.map((x) => x.text)).toEqual(['Kept']);
    expect(m.notes).toEqual(['track 1 is cut short']);
  });

  it('the SMPTE offset is reported, not applied', () => {
    const m = readMidi(Uint8Array.from([...header(0, 1, 480), ...track([0, ...meta(0x54, [0x61, 0, 0, 0, 0]), 0, ...meta(0x07, ascii('A')), ...EOT])]));
    expect(m.smpteOffset).toBe('01:00:00:00');
    expect(m.notes).toEqual(['the file\'s SMPTE offset 01:00:00:00 was not applied']);
    expect(m.metas[0].sec).toBe(0);
  });
});

describe('a .mid through parseReaperFile', () => {
  it('cue points become markers; markers become regions, each to the next one', () => {
    const bytes = buildMarkerMidi({ name: 'S', tempo: [{ t: 0, bpm: 120 }], sections: [{ t: 0, name: 'INTRO' }, { t: 10, name: 'DROP' }], cues: [{ t: 4, name: 'Hit' }] });
    const f = parseReaperFile('S markers.mid', bytes);
    expect(f.format).toBe('mid');
    expect(f.bpm).toBe(120);
    expect(f.markers).toEqual([{ name: 'Hit', pos: 4 }]);
    expect(f.regions).toEqual([{ name: 'INTRO', start: 0, end: 10 }, { name: 'DROP', start: 10, end: Infinity }]);
    expect(f.timing).toBe('the file\'s own tempo map');
  });
  it('a .mid with text events only is refused with what it has', () => {
    const bytes = Uint8Array.from([...header(0, 1, 480), ...track([0, ...meta(0x01, ascii('hello')), 0, ...meta(0x05, ascii('la')), ...EOT])]);
    expect(code(() => parseReaperFile('t.mid', bytes))).toBe('R9b');
    try { parseReaperFile('t.mid', bytes); } catch (e) { expect((e as Error).message).toBe('it has no marker or cue-point events (it has 2 text events — StruKture reads markers and cue points only)'); }
  });
});
