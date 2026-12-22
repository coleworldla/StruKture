/**
 * [0.48.0] "Lyric Visualizer.dfx" — the Notch twin of Lyric Visualizer.toe, one per song, written by LYRICS › CSV WORDS
 * beside the CSVs: the composition named after the song and exactly its length, the song's audio embedded on a Sound
 * Loader under the root, the lyric scene laid out in three titled Regions (STRUKTURE, LYRIC SCENE, LYRIC TEXT) and
 * StruKture Lyrics Scene.js playing the words CSV from frame 1.
 *
 * Notch can't be run to make one and a node's classId can't be invented, so it is a Notch-saved template with only values
 * changed. notch/examples/lyric_visualizer/dfx/ holds the template (template/Demolition.script, saved by Builder
 * 1.0.2.30), SPEC.md (every substitution and encoding, measured in Notch) and build_lyric_dfx.py, the reference this
 * follows — checked in Builder and NotchRenderNodeCLI on a stereo song and a timecode song. Never add, remove or reorder
 * an <Effect> block: Notch reads them in order, and every one after a removed block failed to load.
 *
 * A .dfx is a zip. The project XML goes in as bytes (Notch's own encodings are not UTF-8), the CSV and the Scene script
 * as the files just written (Notch runs the embedded copy, not the one on disk), the audio stored; the host's package
 * writer zips it beside its place and renames it in, so a half-written file never blocks the next export.
 */
import { exists, fs, join } from '@/persist/fs';
import { invoke } from '@/bridge/juce';
import type { Song } from '@/store/app';
import { songChannel } from './channel';
import { audioCacheFor, writeAudioCache } from './libraryStore';
import template from '../../../notch/examples/lyric_visualizer/dfx/template/Demolition.script?raw';

export const LYRIC_VISUALIZER_DFX = 'Lyric Visualizer.dfx';
const TICKS_PER_SECOND = 6000;
export const TEMPLATE_TICKS = 1578000;                            // the template's composition, on the Layer and nine nodes
const TEMPLATE_CSV_NAME = 'Low Tide 26 6.1 words.csv';      // named in the LYRIC TEXT box's notes
export const CSV = '6B320F1F-48BB-4214-99B5-FF01DEDA59BA', JS = '57B77EFD-BD3F-4E02-BEDD-C2B855089B73', AUDIO = '423E2EAE-BCC0-463A-8D5B-E7D2C2399C7C';

/** A song's length in Notch ticks, as Notch counts it from the audio: 6000 a second, rounded down. */
export const dfxTicks = (seconds: number): number => Math.floor(seconds * TICKS_PER_SECOND + 1e-6);

const latin1 = (bytes: Uint8Array): string => { let s = ''; for (const b of bytes) s += String.fromCharCode(b); return s; };
const ascii = (s: string): boolean => /^[\x00-\x7f]*$/.test(s);    // eslint-disable-line no-control-regex

/** The composition's name="…". Notch reads it raw up to the next double quote, as UTF-8, and decodes no entities, so a
 *  double quote becomes a right double quotation mark (U+201D) and a control character a space. One character per byte. */
export function dfxAttr(text: string): string {
  return latin1(new TextEncoder().encode(text.replace(/[\x00-\x1f\x7f]/g, ' ').replace(/"/g, String.fromCharCode(0x201d))));   // eslint-disable-line no-control-regex
}

/** A string property's value="…" (a Filename, a Region's notes), as Builder writes one: ASCII as it is but for a double
 *  quote, the byte 0xA2; with any other character, the byte 0xFE and each UTF-16 unit as four lower-case hex digits. */
export function dfxProp(text: string): string {
  if (ascii(text)) return text.replace(/"/g, '\xa2');
  let out = '\xfe';
  for (let i = 0; i < text.length; i++) out += text.charCodeAt(i).toString(16).padStart(4, '0');
  return out;
}

/** The zip member that holds a resource: its path without the drive, with forward slashes and ASCII letters lowered
 *  (Builder leaves the others as they are). Notch finds a resource's embedded copy by this name. */
export function dfxMember(path: string): string {
  return path.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '').replace(/^\/+/, '').replace(/[A-Z]/g, (c) => c.toLowerCase());
}

export interface LyricDfxSong {
  title: string;
  seconds: number;
  csvPath: string;
  scenePath: string;
  audioPath: string;
  sampleRate: number;
  channels: number;
}

/** The Notch-saved project both exports start from: the lyric visualizer's, and NOTCH BRIDGE's OSC project (notchOsc.ts). */
export const DFX_TEMPLATE: string = template;

/** Replace every match, and fail unless there were exactly `count`: a template that changed fails here, not in Notch. */
export function sub(x: string, re: RegExp, to: (m: string[]) => string, what: string, count = 1): string {
  let n = 0;
  const out = x.replace(re, (...m: unknown[]) => { n++; return to(m as string[]); });
  if (n !== count) throw new Error(`the Notch template changed: ${what} matched ${n} times, not ${count}`);
  return out;
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** One property of the template's only resource of this type. */
export function resourceProp(x: string, classId: string, prop: string, value: string): string {
  const m = new RegExp(`<Resource id="\\d+" classId="${classId}"[^>]*>[\\s\\S]*?</Resource>`).exec(x);
  if (!m) throw new Error(`the Notch template changed: it has no ${classId} resource`);
  const block = sub(m[0], new RegExp(`(<PRP name="${escapeRe(prop)}" [^>]*value=")[^"]*(")`, 'g'), ([, a, b]) => a + value + b, `the ${prop} of resource ${classId}`);
  return x.slice(0, m.index) + block + x.slice(m.index + m[0].length);
}

/** The song's Demolition.script, one character per byte: the template with SPEC.md's substitutions, in its order. */
export function lyricDfxScript(s: LyricDfxSong): string {
  const ticks = dfxTicks(s.seconds);
  let x = template;
  x = sub(x, /(<Layer name=")[^"]*(")/g, ([, a, b]) => a + dfxAttr(s.title) + b, 'the composition name');
  // the Layer and every node that spans it (the Regions keep their own 3000)
  x = sub(x, new RegExp(`(<Segment start="0" end=")${TEMPLATE_TICKS}(")`, 'g'), ([, a, b]) => a + ticks + b, 'the composition length', 10);
  // and a node's Time group, where Builder wrote one (this template has none)
  x = x.replace(new RegExp(`(<PRP name="Node Time" [^>]*value=")0,${TEMPLATE_TICKS}(")`, 'g'), (_m, a: string, b: string) => `${a}0,${ticks}${b}`)
    .replace(new RegExp(`(<PRP name="Duration \\(Timecode\\)" [^>]*value=")${TEMPLATE_TICKS}(")`, 'g'), (_m, a: string, b: string) => a + ticks + b)
    .replace(new RegExp(`(<PRP name="Duration \\(Frames\\)" [^>]*value=")${TEMPLATE_TICKS / 200}(")`, 'g'), (_m, a: string, b: string) => a + Math.floor(ticks / 200) + b);
  x = resourceProp(x, CSV, 'Filename', dfxProp(s.csvPath));
  x = resourceProp(x, JS, 'Filename', dfxProp(s.scenePath));
  x = resourceProp(x, AUDIO, 'Filename', dfxProp(s.audioPath));
  // Notch reads the audio's facts again from the file; these are what it shows while the audio is offline
  x = resourceProp(x, AUDIO, 'Duration', String(ticks));
  x = resourceProp(x, AUDIO, 'Sample Rate', String(Math.round(s.sampleRate)));
  x = resourceProp(x, AUDIO, 'Channels', String(s.channels));
  const csvName = s.csvPath.replace(/^.*[\\/]/, '');
  x = sub(x, new RegExp(escapeRe(`${TEMPLATE_CSV_NAME}:`), 'g'), () => `${ascii(csvName) && !csvName.includes('"') ? csvName : 'the song\'s words CSV'}:`, 'the LYRIC TEXT notes');
  // [0.48.1] LYRIC LIVE — the line only while it is sung. A node block can't be added, so the scene script makes it when
  // the project opens, under LYRIC NEXT; the LYRIC TEXT box grows a row to hold it and its notes name it
  x = sub(x, /(name="LYRIC TEXT region"[^>]*rect="2043 871 2459 )1265(")/g, ([, a, b]) => `${a}1345${b}`, 'the LYRIC TEXT box');
  x = sub(x, /: the word being sung, its line, the next line\. Restyle them freely\./g, () => ': WORD, LINE, NEXT and LIVE (the line only while it is sung). Restyle them freely.', 'the LYRIC TEXT notes\' list');
  // no lyric text saved: the script writes it on the first frame
  x = sub(x, /(<PRP name="Text String" [^>]*value=")[^"]*(")/g, ([, a, b]) => a + b, 'the saved lyric text', 3);
  // flat letters: extruded, an off-centre word shows its sides in the same unlit colour and looks bold
  x = sub(x, /(<PRP name="Extrude" [^>]*value=")\d(")/g, ([, a, b]) => `${a}0${b}`, 'the Text nodes\' Extrude', 3);
  return x;
}

/** One character per byte → the bytes. */
export function dfxBytes(script: string): Uint8Array {
  const out = new Uint8Array(script.length);
  for (let i = 0; i < script.length; i++) {
    const c = script.charCodeAt(i);
    if (c > 0xff) throw new Error(`the Notch project text holds U+${c.toString(16)} where a byte belongs`);
    out[i] = c;
  }
  return out;
}

/** What the song's project embeds: its music. A song with timecode on its other channel gets the music-only mono WAV
 *  StruKture caches in its folder (made first when it is missing) — never the original, whose other side is LTC. */
export async function lyricDfxAudio(song: Song): Promise<{ path: string; channels: number } | { why: string }> {
  if (songChannel(song) === 'stereo') {
    if (song.missing || !song.source || /^(blob|https?|data):/i.test(song.source)) return { why: 'its audio is missing — Relink audio… in the set list' };
    if (!(await exists(song.source))) return { why: `its audio is not at ${song.source}` };
    return { path: song.source, channels: 2 };
  }
  let cache = audioCacheFor(song);
  if (!cache && (await writeAudioCache(song.id))) cache = audioCacheFor(song);
  if (!cache || !(await exists(cache.path))) return { why: 'its music channel (without the timecode) could not be cached' };
  return { path: cache.path, channels: 1 };
}

export interface ZipEntry { name: string; src: string; level: number }

/** The host's package writer: zip beside `dest`, then rename into place. */
export async function zip(dest: string, entries: ZipEntry[]): Promise<number> {
  const started = await invoke<{ ok: boolean; jobId?: string; error?: string }>('packageCreateStart', [dest, entries]);
  if (!started?.ok || !started.jobId) throw new Error(started?.error || 'the zip job did not start');
  for (;;) {
    await new Promise((r) => setTimeout(r, 250));
    const st = await invoke<{ ok: boolean; state: string; error?: string; bytes?: number }>('packageJobStatus', [started.jobId]);
    if (!st?.ok) throw new Error(st?.error || 'the zip job was lost');
    if (st.state === 'done') return st.bytes ?? 0;
    if (st.state !== 'running') throw new Error(st.error || `the zip job ${st.state}`);
  }
}

/** Zip the song's Lyric Visualizer.dfx into its folder. The caller checks first that the folder has no .dfx (one there
 *  is the user's) and that the CSV and the Scene script are written. The bytes of the file. */
export async function writeLyricDfx(folder: string, s: LyricDfxSong): Promise<{ path: string; bytes: number }> {
  const path = join(folder, LYRIC_VISUALIZER_DFX);
  const script = join(folder, '.Lyric Visualizer.script.tmp');
  await fs().writeBinary(script, dfxBytes(lyricDfxScript(s)));
  try {
    const entries: ZipEntry[] = [
      { name: 'Demolition.script', src: script, level: 6 },
      { name: dfxMember(s.csvPath), src: s.csvPath, level: 6 },
      { name: dfxMember(s.scenePath), src: s.scenePath, level: 6 },
      { name: dfxMember(s.audioPath), src: s.audioPath, level: 0 },
    ];
    // Notch's analysis of the audio, when Notch made one beside it: without it Notch rebuilds it on load (~0.5 s)
    const fft = s.audioPath.replace(/\.[^.\\/]*$/, '') + '.fft';
    if (fft !== s.audioPath && (await exists(fft))) entries.push({ name: dfxMember(fft), src: fft, level: 0 });
    return { path, bytes: await zip(path, entries) };
  } finally {
    await fs().remove(script).catch(() => undefined);
  }
}
