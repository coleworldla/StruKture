import { describe, expect, it } from 'vitest';
import {
  hexToReaperColor, isReaperCsv, isStruKtureRpp, parseReaperCsv, parseReaperFile, parseRpp, reaperColorToHex, reaperCsv, reaperTempoPoints, reaperTime,
  ReaperFileError, rppQuote, rppSourceType, tokenizeRppLine, writeRpp, type RppWrite,
} from './reaper';
import { buildMarkerMidi } from './midiFile';

/** the refusal a call throws, by its code */
function refusal(fn: () => unknown): { code: string; message: string } {
  try { fn(); } catch (e) { if (e instanceof ReaperFileError) return { code: e.code, message: e.message }; throw e; }
  throw new Error('no refusal');
}

const RPP = (body: string, build = '7.20/win64') => `<REAPER_PROJECT 0.1 "${build}" 1724271990\n${body}\n>\n`;

describe('the .rpp tokenizer (WDL LineParser)', () => {
  it('splits on whitespace and drops the quotes of a quoted token', () => {
    const t = tokenizeRppLine('MARKER 1 12.5 "Verse 1" 0 0 1 B {3BE13CEA-CBC3-4837-95BD-E22CF180CE02} 0');
    expect(t).toHaveLength(10);
    expect(t[3]).toBe('Verse 1');
    expect(t[8]).toBe('{3BE13CEA-CBC3-4837-95BD-E22CF180CE02}');
  });
  it('a name holding double quotes comes in single quotes, one holding both in backticks; a plain name unquoted', () => {
    expect(tokenizeRppLine(`MARKER 2 3 'say "hi"' 0`)[3]).toBe('say "hi"');
    expect(tokenizeRppLine('MARKER 3 4 `it\'s "x"` 0')[3]).toBe('it\'s "x"');
    expect(tokenizeRppLine('  MARKER 1 12 =END 8 0 1 R {G} 0')).toEqual(['MARKER', '1', '12', '=END', '8', '0', '1', 'R', '{G}', '0']);
    expect(tokenizeRppLine('NAME ""')).toEqual(['NAME', '']);
    expect(tokenizeRppLine('\tPT 0\t120 1')).toEqual(['PT', '0', '120', '1']);
  });
});

describe('parseRpp', () => {
  it('reads markers and region pairs, whichever line of a region REAPER wrote first', () => {
    const f = parseRpp(RPP([
      '  TEMPO 128 4 4',
      '  MARKER 1 12.5 "Verse 1" 0 0 1 B {A} 0',
      '  MARKER 1 10 "INTRO" 1 0 1 R {B} 0',
      '  MARKER 1 40 "" 1',
      '  MARKER 2 90 "" 1',
      '  MARKER 2 60 "DROP" 1',
      '  MARKER 3 61',
    ].join('\n')));
    expect(f.format).toBe('rpp');
    expect(f.bpm).toBe(128);
    expect(f.platform).toBe('win');
    expect(f.markers).toEqual([{ num: 1, name: 'Verse 1', pos: 12.5 }, { num: 3, name: '', pos: 61 }]);
    expect(f.regions).toEqual([{ num: 1, name: 'INTRO', start: 10, end: 40 }, { num: 2, name: 'DROP', start: 60, end: 90 }]);
    expect(f.notes).toEqual([]);
  });

  it('a region with no end line runs to the song end, with a note', () => {
    const f = parseRpp(RPP('  MARKER 4 100 "OUTRO" 1'));
    expect(f.regions).toEqual([{ num: 4, name: 'OUTRO', start: 100, end: Infinity }]);
    expect(f.notes).toEqual(['region R4 "OUTRO" has no end — it runs to the next region']);
  });

  it('REAPER\'s =START / =END render markers are not cues', () => {
    const f = parseRpp(RPP('  MARKER 1 12 =END 8 0 1 R {G} 0\n  MARKER 2 3 "Hit" 0'));
    expect(f.markers).toEqual([{ num: 2, name: 'Hit', pos: 3 }]);
    expect(f.notes[0]).toMatch(/^REAPER's =END marker/);
  });

  it('marker colours by the byte order of the system that saved the project', () => {
    expect(hexToReaperColor('#ff0000', 'win')).toBe(16777471);
    expect(hexToReaperColor('#ff0000', 'swell')).toBe(33488896);
    expect(reaperColorToHex(16777471, 'win')).toBe('#ff0000');
    expect(reaperColorToHex(33488896, 'swell')).toBe('#ff0000');
    expect(reaperColorToHex(255, 'win')).toBeUndefined();   // no custom-colour bit: REAPER's default
    expect(hexToReaperColor('red', 'win')).toBe(0);
    const win = parseRpp(RPP('  MARKER 1 1 "A" 0 16777471'));
    const mac = parseRpp(RPP('  MARKER 1 1 "A" 0 33488896', '6.0/macOS-arm64'));
    expect(mac.platform).toBe('swell');
    expect(win.markers[0].color).toBe('#ff0000');
    expect(mac.markers[0].color).toBe('#ff0000');
  });

  it('reads the items: position, length, offset, rate, the active take, a section source\'s start and the innermost file', () => {
    const f = parseRpp(RPP([
      '  <TRACK {T}',
      '    NAME "Song"',
      '    <ITEM',
      '      POSITION 2.5',
      '      LENGTH 200',
      '      SOFFS 1 0',
      '      PLAYRATE 1 1 0 -1 0 0.0025',
      '      NAME "take 1"',
      '      <SOURCE WAVE',
      '        FILE "C:\\Audio\\Old Take.wav"',
      '      >',
      '      TAKE SEL',
      '      NAME "take 2"',
      '      SOFFS 0.5',
      '      PLAYRATE 2 1 0 -1 0 0.0025',
      '      <SOURCE SECTION',
      '        LENGTH 100',
      '        STARTPOS 3.25',
      '        <SOURCE FLAC',
      '          FILE "/Users/me/Show Song.flac"',
      '        >',
      '      >',
      '    >',
      '  >',
    ].join('\n')));
    expect(f.items).toEqual([{ file: '/Users/me/Show Song.flac', position: 2.5, length: 200, soffs: 0.5, playrate: 2, startpos: 3.25 }]);
  });

  it('a take without its own offset plays from the item\'s; the first take when none is selected', () => {
    const f = parseRpp(RPP('  <TRACK\n    <ITEM\n      POSITION 4\n      SOFFS 2\n      <SOURCE MP3\n        FILE "a.mp3"\n      >\n      TAKE\n      <SOURCE WAVE\n        FILE "b.wav"\n      >\n    >\n  >'));
    expect(f.items).toEqual([{ file: 'a.mp3', position: 4, length: 0, soffs: 2, playrate: 1, startpos: 0 }]);
  });

  it('refuses a file that is not a REAPER project', () => {
    expect(refusal(() => parseRpp('<PROJECT 1\n>'))).toEqual({ code: 'R1', message: 'it is not a REAPER project — its first line is not <REAPER_PROJECT' });
    expect(parseRpp('\uFEFF\n' + RPP('  MARKER 1 1 "A" 0')).markers).toHaveLength(1);
  });
});

describe('writeRpp', () => {
  const base: RppWrite = {
    songName: 'Show Song', audioName: 'Show Song.wav', audioPath: 'C:\\Audio\\Show Song.wav', dur: 210.5,
    tempo: { points: [{ t: 0, bpm: 128 }], bpm: 128 },
    markers: [{ num: 1, t: 12.4, name: 'Intro hit', color: '#ff007f' }, { num: 2, t: 30, name: 'say "hi"' }, { num: 3, t: 40, name: 'it\'s "x"' }, { num: 4, t: 50, name: 'a"b\'c`d' }, { num: 5, t: 60, name: 'tick`s' }],
    regions: [{ num: 1, start: 0, end: 30, name: 'INTRO', color: '#7dd8ff' }, { num: 2, start: 30, end: 210.5, name: 'DROP' }],
    platform: 'win', now: 1700000000,
  };

  it('round-trips names with spaces and every quote, colours, regions and the item', () => {
    const text = writeRpp(base);
    const f = parseRpp(text);
    expect(f.markers.map((m) => m.name)).toEqual(['Intro hit', 'say "hi"', 'it\'s "x"', 'a"b\'c\'d', 'tick`s']);
    expect(f.markers[0]).toEqual({ num: 1, name: 'Intro hit', pos: 12.4, color: '#ff007f' });
    expect(f.regions).toEqual([{ num: 1, name: 'INTRO', start: 0, end: 30, color: '#7dd8ff' }, { num: 2, name: 'DROP', start: 30, end: 210.5 }]);
    expect(f.items).toEqual([{ file: 'C:\\Audio\\Show Song.wav', position: 0, length: 210.5, soffs: 0, playrate: 1, startpos: 0 }]);
    expect(f.bpm).toBe(128);
    expect(text.startsWith('<REAPER_PROJECT 0.1 "6.0/win64" 1700000000\n')).toBe(true);
  });

  it('a region\'s two lines are consecutive and come before a marker at the same time', () => {
    const lines = writeRpp(base).split('\n').filter((l) => l.trim().startsWith('MARKER'));
    expect(lines[0]).toBe(`  MARKER 1 0 "INTRO" 1 ${hexToReaperColor('#7dd8ff', 'win')}`);
    expect(lines[1]).toBe('  MARKER 1 30 "" 1');
    expect(lines[2]).toBe(`  MARKER 1 12.4 "Intro hit" 0 ${hexToReaperColor('#ff007f', 'win')}`);
    expect(lines[3]).toBe('  MARKER 2 30 "DROP" 1 0');
    expect(lines[4]).toBe('  MARKER 2 210.5 "" 1');
    expect(lines[5]).toBe('  MARKER 2 30 \'say "hi"\' 0 0');
  });

  it('TEMPOENVEX only with more than one point; CHANMODE for one channel; SOURCE by extension', () => {
    expect(writeRpp(base)).not.toContain('TEMPOENVEX');
    const tempo = writeRpp({ ...base, tempo: { points: [{ t: 0, bpm: 110.344828 }, { t: 2.175, bpm: 128 }], bpm: 128 } });
    expect(tempo).toContain('  TEMPO 128 4 4\n  <TEMPOENVEX\n');
    expect(tempo).toContain('    PT 0 110.344828 1\n    PT 2.175 128 1\n  >');
    expect(writeRpp(base)).not.toContain('CHANMODE');
    expect(writeRpp({ ...base, channel: 'left' })).toContain('      CHANMODE 3\n');
    expect(writeRpp({ ...base, channel: 'right' })).toContain('      CHANMODE 4\n');
    expect(writeRpp({ ...base, audioPath: '/m/a.mp3' })).toContain('<SOURCE MP3\n        FILE "/m/a.mp3"');
    expect(['a.wav', 'a.AIFF', 'a.mp3', 'a.flac', 'a.ogg', 'a.m4a', 'a.xyz'].map(rppSourceType)).toEqual(['WAVE', 'WAVE', 'MP3', 'FLAC', 'VORBIS', 'VIDEO', 'WAVE']);
    expect(writeRpp({ ...base, platform: 'swell' })).toContain('"6.0/macOS-arm64"');
  });

  it('quotes as REAPER does', () => {
    expect(rppQuote('a b')).toBe('"a b"');
    expect(rppQuote('a "b"')).toBe('\'a "b"\'');
    expect(rppQuote('it\'s "b"')).toBe('`it\'s "b"`');
    expect(rppQuote('a"b\'c`d')).toBe('`a"b\'c\'d`');
    expect(rppQuote('two\nlines')).toBe('"two lines"');
  });
});

describe('REAPER\'s marker / region CSV', () => {
  it('tells REAPER\'s list from a cue sheet or a running order', () => {
    expect(isReaperCsv('#,Name,Start,End,Length\nM1,A,0:01.000,,\n')).toBe(true);
    expect(isReaperCsv('\uFEFF#\tName\tStart\tEnd\tLength\tColor\n')).toBe(true);
    expect(isReaperCsv('"#","TC","Time","Department","Name","Notes"\n"1","00:00:01:00","0:01.00","GENERAL","A",""\n')).toBe(false);
    expect(isReaperCsv('#,Title,Artist\n1,Song A,X\n')).toBe(false);
    expect(isReaperCsv('Song A\nSong B\n')).toBe(false);
  });

  it('a running order headed #, Name, Start (with rows 1, 2 …) is a running order, as before 0.40.0 [0.40.0 review, 33/41]', () => {
    expect(isReaperCsv('#,Name,Start\n1,Beta,0:00\n2,Alpha,3:20\n')).toBe(false);
    expect(isReaperCsv('#,Name,Start,Duration\n1,Intro,20:00,3:30\n')).toBe(false);
    expect(isReaperCsv('#,Name,Start,End,Length\n1,Intro,20:00,20:03,0:03\n')).toBe(false);
    // REAPER's: an M / R row anywhere; REAPER's own header with no rows at all
    expect(isReaperCsv('#,Name,Start\nX,odd,1\nR1,Verse,0:01.000\n')).toBe(true);
    expect(isReaperCsv('#,Name,Start,End,Length\n')).toBe(true);
    expect(isReaperCsv('#,Name,Start\n')).toBe(false);
    // its header with no marker or region row is a list with none (R9), not "not a REAPER list" (R2)
    expect(refusal(() => parseReaperFile('m.csv', '#,Name,Start,End,Length\nX,odd,1,,\n')).code).toBe('R9');
  });

  it('Measures.Beats anywhere in the list is refused as Measures.Beats, and seconds that could all be bar.beat are refused, never guessed [34, round 2 R3]', () => {
    // REAPER's minimal Measures.Beats drops a zero beat fraction: 17.1 on the beat, 5.1.50 off it
    expect(refusal(() => parseReaperCsv('#,Name,Start\nM1,A,17.1\nM2,B,5.1.50\n')).code).toBe('R3');
    expect(refusal(() => parseReaperCsv('#,Name,Start,End,Length\nR1,A,17.1,21.1.50,\n')).code).toBe('R3');
    // a list whose markers all sit on beats: 17.1 is bar 17 or 17.1 s — StruKture cannot tell, so it places nothing
    expect(refusal(() => parseReaperCsv('#,Name,Start,End,Length\nM1,Drop,17.1,,\nM2,Out,33.3,,\n'))).toEqual({
      code: 'R3',
      message: 'its times could be seconds or Measures.Beats ("17.1" is 17.1 s, or bar 17 beat 1), and StruKture cannot tell which — in REAPER\'s Region/Marker Manager set the time format to Minutes:Seconds (or Hours:Minutes:Seconds:Frames) and export again',
    });
    // three decimals (REAPER's seconds) or a beat that cannot be one (.0, .05): seconds
    expect(parseReaperCsv('#,Name,Start\nM1,A,17.100\n').markers[0].pos).toBe(17.1);
    expect(parseReaperCsv('#,Name,Start\nM1,A,17.0\nM2,B,3.25\n').markers.map((m) => m.pos)).toEqual([17, 3.25]);
  });

  it('reads markers and regions in Minutes:Seconds, with hours, and in decimal seconds', () => {
    const f = parseReaperCsv('#,Name,Start,End,Length\nM1,MarkerName,0:03.500\nR1,RegionName,0:07.000,0:11.000,0:04.000\nM2,Late,1:02:03.456,,\n');
    expect(f.markers).toEqual([{ num: 1, name: 'MarkerName', pos: 3.5 }, { num: 2, name: 'Late', pos: 3723.456 }]);
    expect(f.regions).toEqual([{ num: 1, name: 'RegionName', start: 7, end: 11 }]);
    expect(f.timing).toBe('Minutes:Seconds');
    expect(f.songTime).toBeUndefined();
    const s = parseReaperCsv('#,Name,Start,End,Length\nM1,A,3.250,,\nR1,B,4.500,9.750,5.250\n');
    expect(s.markers[0].pos).toBe(3.25);
    expect(s.regions[0]).toEqual({ num: 1, name: 'B', start: 4.5, end: 9.75 });
    expect(s.timing).toBe('seconds');
  });

  it('reads Hours:Minutes:Seconds:Frames against the song\'s TC offset, as song time', () => {
    const f = parseReaperCsv('#,Name,Start,End,Length\nM1,Ten,01:00:10:00,,\nM2,Early,00:59:59:00,,\n', { fps: '30', tcOffset: '01:00:00:00' });
    expect(f.markers[0].pos).toBeCloseTo(10, 9);
    expect(f.markers[1].pos).toBeCloseTo(-1, 9);
    expect(f.songTime).toBe(true);
    expect(f.fps).toBe('30');
    expect(f.timing).toBe('H:M:S:F at 30 fps against the TC offset 01:00:00:00');
  });

  it('refuses a frame past the frame rate, Measures.Beats, samples, mixed formats and a cell that is no time', () => {
    expect(refusal(() => parseReaperCsv('#,Name,Start\nM1,A,01:00:10:30\n', { fps: '30', tcOffset: '01:00:00:00' }))).toEqual({ code: 'R6b', message: 'row 2: "01:00:10:30" has frame 30, past the 30 fps of Settings › TIMECODE — export it at that frame rate, set the frame rate first, or import the .rpp' });
    expect(refusal(() => parseReaperCsv('#,Name,Start\nM1,A,5.1.00\n'))).toEqual({ code: 'R3', message: 'its times are Measures.Beats, which StruKture cannot place without REAPER\'s tempo — in REAPER\'s Region/Marker Manager set the time format to Minutes:Seconds (or Hours:Minutes:Seconds:Frames) and export again' });
    expect(refusal(() => parseReaperCsv('#,Name,Start\nM1,A,529200\n')).code).toBe('R4');
    expect(refusal(() => parseReaperCsv('#,Name,Start\nM1,A,0:01.000\nM2,B,3.5\n'))).toEqual({ code: 'R5', message: 'its Start column mixes time formats (row 3: "3.5")' });
    expect(refusal(() => parseReaperCsv('#,Name,Start\nM1,A,soon\n'))).toEqual({ code: 'R6', message: 'row 2: "soon" is not a time' });
    expect(refusal(() => parseReaperCsv('Name,Start\nA,1\n')).code).toBe('R2');
  });

  it('an empty End takes Start + Length, else the song end; quoted commas, a BOM, tabs, semicolons and colours', () => {
    const f = parseReaperCsv('\uFEFF#,Name,Start,End,Length,Color\nR1,"Verse, part 1",0:10.000,,0:05.000,FF007F\nR2,Open,0:20.000,,,\nX,not a row,1,,\n');
    expect(f.regions).toEqual([{ num: 1, name: 'Verse, part 1', start: 10, end: 15, color: '#ff007f' }, { num: 2, name: 'Open', start: 20, end: Infinity }]);
    expect(f.notes).toEqual(['1 row was not a marker or region']);
    const tab = parseReaperCsv('#\tName\tStart\tEnd\tLength\nM1\tA, B\t0:01.000\t\t\n');
    expect(tab.markers).toEqual([{ num: 1, name: 'A, B', pos: 1 }]);
    const semi = parseReaperCsv('#;Name;Start;End;Length\nM7;C;0:02.500;;\n');
    expect(semi.markers).toEqual([{ num: 7, name: 'C', pos: 2.5 }]);
  });

  it('reaperCsv → parseReaperCsv gives the markers and regions back', () => {
    const text = reaperCsv({ markers: [{ num: 3, t: 12.4, name: 'Hit, big' }, { num: 9001, t: 30, name: 'say "hi"' }], regions: [{ num: 1, start: 0, end: 30, name: 'INTRO' }, { num: 2, start: 30, end: 3723.5, name: 'LONG' }] });
    expect(text.split('\n')[0]).toBe('#,Name,Start,End,Length');
    expect(text).toContain('R2,LONG,0:30.000,1:02:03.500,1:01:33.500\nM9001,"say ""hi""",0:30.000,,');
    const f = parseReaperCsv(text);
    expect(f.markers).toEqual([{ num: 3, name: 'Hit, big', pos: 12.4 }, { num: 9001, name: 'say "hi"', pos: 30 }]);
    expect(f.regions).toEqual([{ num: 1, name: 'INTRO', start: 0, end: 30 }, { num: 2, name: 'LONG', start: 30, end: 3723.5 }]);
  });

  it('times in whole milliseconds', () => {
    expect(reaperTime(0)).toBe('0:00.000');
    expect(reaperTime(83.4567)).toBe('1:23.457');
    expect(reaperTime(3723.5)).toBe('1:02:03.500');
  });
});

describe('reaperTempoPoints — bars meet the song\'s downbeats from bar 2', () => {
  it('no lead-in when the first downbeat is at 0', () => {
    expect(reaperTempoPoints({ beatDur: 60 / 128, firstDownbeat: 0 })).toEqual({ points: [{ t: 0, bpm: 128 }], bpm: 128, leadIn: null });
  });
  it('a first downbeat at 0.3 s at 128 BPM: a 2.175 s lead-in bar', () => {
    const r = reaperTempoPoints({ beatDur: 60 / 128, firstDownbeat: 0.3 });
    expect(r.leadIn).toBe(2.175);
    expect(r.points).toEqual([{ t: 0, bpm: 110.344828 }, { t: 2.175, bpm: 128 }]);
  });
  it('a first downbeat past half a bar is the lead-in itself', () => {
    expect(reaperTempoPoints({ beatDur: 60 / 128, firstDownbeat: 1.2 }).leadIn).toBe(1.2);
  });
  it('the tempo map\'s own anchor; no lead-in when its second range starts too early', () => {
    const map = [{ start: 0, bpm: 120, anchor: 0.5 }, { start: 60, bpm: 140 }];
    expect(reaperTempoPoints({ tempoMap: map, beatDur: 0.4, firstDownbeat: 9 })).toEqual({ points: [{ t: 0, bpm: 96 }, { t: 2.5, bpm: 120 }, { t: 60, bpm: 140 }], bpm: 120, leadIn: 2.5 });
    expect(reaperTempoPoints({ tempoMap: [{ start: 0, bpm: 120, anchor: 0.5 }, { start: 2, bpm: 140 }] })).toEqual({ points: [{ t: 0, bpm: 120 }, { t: 2, bpm: 140 }], bpm: 120, leadIn: null });
  });
  it('no analysis: 120 BPM and no tempo', () => {
    expect(reaperTempoPoints({})).toEqual({ points: [{ t: 0, bpm: 120 }], bpm: null, leadIn: null });
  });
});

describe('parseReaperFile', () => {
  it('reads by extension and refuses what it cannot read', () => {
    expect(parseReaperFile('Show.RPP', RPP('  MARKER 1 1 "A" 0')).format).toBe('rpp');
    expect(parseReaperFile('m.txt', '#,Name,Start\nM1,A,0:01.000\n').format).toBe('csv');
    expect(refusal(() => parseReaperFile('m.tsv', '#\tName\tStart\nM1\tA\t0:01.000\n'))).toEqual({ code: 'R16', message: 'StruKture reads REAPER markers from a .rpp, a .csv / .txt or a .mid' });
    expect(refusal(() => parseReaperFile('e.rpp', RPP('  TEMPO 120 4 4')))).toEqual({ code: 'R9', message: 'it has no markers or regions' });
    const many = Array.from({ length: 2001 }, (_, i) => `  MARKER ${i + 1} ${i} "m" 0`).join('\n');
    expect(refusal(() => parseReaperFile('big.rpp', RPP(many)))).toEqual({ code: 'R10a', message: 'it has 2001 markers — at most 2000 go into one song' });
    const regions = Array.from({ length: 501 }, (_, i) => `  MARKER ${i + 1} ${i} "r" 1\n  MARKER ${i + 1} ${i + 0.5} "" 1`).join('\n');
    expect(refusal(() => parseReaperFile('big.rpp', RPP(regions))).code).toBe('R10b');
  });

  it('StruKture\'s own .mid back: its tempo is the song\'s, not the lead-in bar\'s [0.40.0 review, 37]', () => {
    const tempo = reaperTempoPoints({ beatDur: 0.5, firstDownbeat: 0.3 });
    expect(tempo.points[0].bpm).not.toBe(120);
    const bytes = buildMarkerMidi({ name: 'Show Song', tempo: tempo.points, sections: [{ t: 0, name: 'INTRO' }], cues: [{ t: 10, name: 'Hit' }] });
    expect(parseReaperFile('Show Song markers.mid', bytes).bpm).toBeCloseTo(120, 3);
    // a .mid with one tempo, or a first tempo that holds more than one bar: that first one
    expect(parseReaperFile('a.mid', buildMarkerMidi({ name: 'a', tempo: [{ t: 0, bpm: 96 }], sections: [], cues: [{ t: 1, name: 'x' }] })).bpm).toBeCloseTo(96, 3);
    expect(parseReaperFile('b.mid', buildMarkerMidi({ name: 'b', tempo: [{ t: 0, bpm: 100 }, { t: 30, bpm: 120 }], sections: [], cues: [{ t: 1, name: 'x' }] })).bpm).toBeCloseTo(100, 3);
  });
});

describe('isStruKtureRpp — a project TO REAPER wrote, or one REAPER saved [0.40.0 review, 9]', () => {
  const ours: RppWrite = { songName: 'S', audioName: 's.wav', audioPath: 'C:\\s.wav', dur: 10, tempo: { points: [{ t: 0, bpm: 96 }, { t: 2.5, bpm: 120 }], bpm: 120 }, markers: [{ num: 1, t: 1, name: 'A' }], regions: [{ num: 1, start: 0, end: 10, name: 'R' }], platform: 'win', now: 1 };
  it('tells them apart', () => {
    expect(isStruKtureRpp(writeRpp(ours))).toBe(true);
    expect(isStruKtureRpp(writeRpp({ ...ours, platform: 'swell', channel: 'left' }).replace(/\n/g, '\r\n'))).toBe(true);
    // REAPER's save: its own build and lines StruKture never writes
    expect(isStruKtureRpp(RPP('  MARKER 1 1 "A" 0'))).toBe(false);
    expect(isStruKtureRpp(writeRpp(ours).replace('  RIPPLE 0', '  RIPPLE 0\n  SAMPLERATE 48000 0 0'))).toBe(false);
    expect(isStruKtureRpp('')).toBe(false);
  });
});
