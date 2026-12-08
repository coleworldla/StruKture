/**
 * [0.48.0] Lyric Visualizer.dfx's project text: the Notch-saved template with only SPEC.md's values changed
 * (notch/examples/lyric_visualizer/dfx/), in the encodings Notch Builder 1.0.2.30 was measured to read. The examples are
 * the Notch project's: song 1 is "Low Tide 26 6.1" (262.154 s, 1572923 ticks, a 44.1 kHz stereo .aif).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { dfxAttr, dfxBytes, dfxMember, dfxProp, dfxTicks, lyricDfxScript, type LyricDfxSong } from './lyricsDfx';

const TEMPLATE = readFileSync(resolve(process.cwd(), '..', 'notch', 'examples', 'lyric_visualizer', 'dfx', 'template', 'Demolition.script'), 'latin1');
const LV = 'C:\\Users\\you\\Documents\\StruKture\\Songs\\Low Tide 26 6.1\\Lyric Visualizer';
const SONG1: LyricDfxSong = {
  title: 'Low Tide 26 6.1', seconds: 262.15385487528346, sampleRate: 44100, channels: 2,
  csvPath: `${LV}\\Low Tide 26 6.1 words.csv`, scenePath: `${LV}\\StruKture Lyrics Scene.js`,
  audioPath: 'C:\\Users\\you\\Music\\Low Tide 26 6.1.aif',
};
const effects = (x: string) => [...x.matchAll(/<Effect [^>]*name="([^"]*)"/g)].map((m) => m[1]);
const prop = (x: string, name: string) => [...x.matchAll(new RegExp(`<PRP name="${name}" [^>]*value="([^"]*)"`, 'g'))].map((m) => m[1]);

describe('the encodings Notch reads', () => {
  it('ticks: 6000 a second, rounded down — what Notch counts from the audio', () => {
    expect(dfxTicks(262.15385487528346)).toBe(1572923);
    expect(dfxTicks(243.25224489795917)).toBe(1459513);
    expect(dfxTicks(20)).toBe(120000);
  });

  it('a composition name: UTF-8 bytes, a double quote as a right double quote (a raw one ends the name), controls as spaces', () => {
    expect(dfxAttr('Night Drive')).toBe('Night Drive');
    expect(dfxAttr('Tést & <x> \'q\'')).toBe('T\xc3\xa9st & <x> \'q\'');
    expect(dfxAttr('say "hi"\tnow')).toBe('say \xe2\x80\x9dhi\xe2\x80\x9d now');
  });

  it('a property value: ASCII as it is but a double quote (byte 0xA2); anything else 0xFE and UTF-16 hex', () => {
    expect(dfxProp('C:\\a & b\'s.csv')).toBe('C:\\a & b\'s.csv');
    expect(dfxProp('say "hi"')).toBe('say \xa2hi\xa2');
    expect(dfxProp('C:\\Tést')).toBe('\xfe0043003a005c005400e900730074');      // SPEC.md's example, as Builder wrote it
  });

  it('a resource\'s zip member: no drive, forward slashes, only ASCII letters lowered', () => {
    expect(dfxMember('C:\\Users\\you\\Documents\\StruKture\\Songs\\X\\Lyric Visualizer\\X words.csv'))
      .toBe('users/you/documents/strukture/songs/x/lyric visualizer/x words.csv');
    expect(dfxMember('C:\\Ünï\\A.WAV')).toBe('Ünï/a.wav');
  });
});

describe('the song\'s Demolition.script', () => {
  const x = lyricDfxScript(SONG1);

  it('keeps every node of the template, in its order — Notch reads them in order', () => {
    expect(effects(x)).toEqual(effects(TEMPLATE));
    expect(effects(x)).toEqual(['Untitled Composition', 'Javascript Node', 'Lyrics Renderer', 'Lyrics Camera', 'Lyrics Light', 'LYRIC WORD',
      'LYRIC LINE', 'LYRIC NEXT', 'LYRIC SCENE region', 'LYRIC TEXT region', 'Song Audio', 'STRUKTURE region']);
  });

  it('the composition is the song: its name, and it and every timed node exactly the song\'s length (the Regions keep 3000)', () => {
    expect(x).toContain('<Layer name="Low Tide 26 6.1"');
    expect(x.match(/<Segment start="0" end="1572923"/g)).toHaveLength(10);
    expect(x.match(/<Segment start="0" end="3000"/g)).toHaveLength(3);
    expect(x).not.toContain('end="1578000"');
  });

  it('points the three resources at the song\'s files, with the audio\'s facts', () => {
    expect(prop(x, 'Filename')).toEqual([SONG1.csvPath, SONG1.scenePath, SONG1.audioPath]);
    expect([prop(x, 'Duration'), prop(x, 'Sample Rate'), prop(x, 'Channels')]).toEqual([['1572923'], ['44100'], ['2']]);
  });

  it('names the CSV in the LYRIC TEXT box, saves no lyric text and flat (unextruded) letters', () => {
    expect(x).toContain('Written every frame from Low Tide 26 6.1 words.csv: WORD, LINE, NEXT and LIVE (the line only while it is sung). Restyle them freely.');
    expect(prop(x, 'Text String')).toEqual(['', '', '']);
    expect(prop(x, 'Extrude')).toEqual(['0', '0', '0']);
  });

  it('makes the LYRIC TEXT box a row taller for LYRIC LIVE, which the scene script makes under LYRIC NEXT (1131 + 80)', () => {
    expect(x).toMatch(/name="LYRIC TEXT region"[^>]*rect="2043 871 2459 1345"/);
    expect(x).toMatch(/name="LYRIC NEXT"[^>]*rect="2143 1131 2359 1165"/);
  });

  it('changes nothing else', () => {
    const plain = (s: string) => s.replace(/(<PRP name="(?:Filename|Duration|Sample Rate|Channels|Text String|Extrude|Notes)" [^>]*value=")[^"]*"/g, '$1"')
      .replace(/<Segment start="0" end="\d+"/g, '<Segment start="0" end=""').replace(/rect="2043 871 2459 \d+"/, 'rect=""');
    expect(plain(x)).toBe(plain(TEMPLATE));
    expect(dfxBytes(x)).toHaveLength(x.length);
  });

  it('another song: a quote in its title, an accent in its paths, a mono cache at 48 kHz', () => {
    const lv = 'C:\\Users\\José\\Songs\\Ça "va"\\Lyric Visualizer';
    const y = lyricDfxScript({ title: 'Ça "va"', seconds: 188.2351666, sampleRate: 48000, channels: 1,
      csvPath: `${lv}\\Ça va words.csv`, scenePath: `${lv}\\StruKture Lyrics Scene.js`, audioPath: 'C:\\Users\\José\\Songs\\Ça "va"\\cache\\music-right-16.wav' });
    expect(y).toContain('<Layer name="\xc3\x87a \xe2\x80\x9dva\xe2\x80\x9d"');
    expect(y.match(/<Segment start="0" end="1129410"/g)).toHaveLength(10);
    expect(prop(y, 'Filename').every((v) => v.startsWith('\xfe'))).toBe(true);
    expect(y).toContain('Written every frame from the song\'s words CSV:');                  // the notes stay ASCII
    expect([prop(y, 'Sample Rate'), prop(y, 'Channels')]).toEqual([['48000'], ['1']]);
  });
});
