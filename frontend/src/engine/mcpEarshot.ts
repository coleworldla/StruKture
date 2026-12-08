/**
 * EARSHOT over MCP [0.46.0]: a model hears songs, stems, sections and audio files through earshot
 * (github.com/Leonxlnx/earshot, MIT) — what a stretch sounds like in words, how well a description fits it, where the
 * moments are, a listening transcript, an annotated picture, exact loudness — and helps the operator make sense of it.
 *
 * The app's part is what it knows: whether the operator lets models hear (Settings › MCP › EARSHOT), the song's file,
 * its stems, its sections, the side its music is on (timecode on the other). A tool answers with a listen order
 * ({ earshot: { op, args, sides, label, wait } }) that the bundled MCP server (Helpers/strukture_mcp.py) hears with
 * strukture_earshot.py in the stem engine's Python — the models stay loaded for the session — and logs as an EARSHOT
 * line once it has heard it. The call itself is the usual mcp LOG line (mcp.ts). Times are song seconds throughout.
 */
import type { McpTool } from './mcp';
import { bool, num, obj, only, str } from './mcpArgs';
import { resolveSongRef } from './songRef';
import { songDataFor } from './state';
import { useStemEngine } from './stemEngine';
import { usePrefs } from '@/persist/prefs';
import type { Section } from './analysis';

/** Whether the operator lets models hear (Settings › MCP › EARSHOT). */
export const earshotOn = (): boolean => usePrefs.getState().earshot === true;

/** Why the earshot_* listening tools are left out of the tool list and refused now, or null when they work. */
export function earshotGate(): string | null {
  return earshotOn() ? null : 'EARSHOT is off — the operator switches it on in Settings › MCP › EARSHOT (earshot_status says more)';
}

/** What earshot can decode here: soundfile's formats without ffmpeg, the rest with it (strukture_earshot.py). */
export const EARSHOT_FILE_EXTS = ['.wav', '.wave', '.aif', '.aiff', '.aifc', '.flac', '.ogg', '.oga', '.opus', '.mp3', '.m4a', '.aac', '.wma', '.mp4', '.mov', '.m4v', '.webm', '.mkv'];
/** under the 60 s a client such as Codex gives a tool call by default: a longer listen comes back as a job */
const MAX_WAIT_S = 55;

/** One thing to hear: a file, the side of it to hear ('left' / 'right' for a song with timecode on the other), a span. */
export interface HeardSource { path: string; side: 'left' | 'right' | null; start: number | null; end: number | null; label: string }

const SOURCE_KEYS = ['song', 'stem', 'section', 'from', 'to', 'file'];

const SOURCE_PROPS = {
  song: str('song id or name; default the active song'),
  stem: str('"mix" (default: the song as it plays — its music side when it has timecode on the other) or one of its stems: drums, bass, vocals, other … (Create stems first)'),
  section: { anyOf: [{ type: 'string' }, { type: 'number' }], description: 'hear one section: its name as get_song lists it (CHORUS 2) or its number (1 = the first)' },
  from: num('start, song seconds (default the start)'),
  to: num('end, song seconds (default the end)'),
  file: str('instead of a song: the absolute path of an audio file on this computer — WAV, AIFF, FLAC, OGG and MP3 always; m4a, aac and video need ffmpeg on PATH'),
};
const WAIT = num(`seconds to wait for the answer (default 45, at most ${MAX_WAIT_S}): a listen that takes longer comes back as a job to collect with earshot_result`);
const FULL = bool('the complete JSON instead of the compact one');

const clock = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;

function seconds(v: unknown, name: string): number | null {
  if (v === undefined || v === null) return null;
  const n = typeof v === 'number' ? v : Number.NaN;
  if (!Number.isFinite(n) || n < 0) throw new Error(`${name} must be a number of seconds, 0 or more`);
  return n;
}

const isAbsolute = (p: string) => /^[a-zA-Z]:[\\/]/.test(p) || p.startsWith('\\\\') || p.startsWith('/');

/** The sections a song plays by: the operator's edits, else the analysis'. */
function sectionsOf(songId: string): Section[] {
  const d = songDataFor(songId);
  return d.sections || d.analysis?.sections || [];
}

function sectionByRef(ref: unknown, sections: Section[], song: string): { s: Section; n: number } {
  if (!sections.length) throw new Error(`"${song}" has no sections yet — analyse it first, or give from / to`);
  const list = () => sections.map((s, k) => `${k + 1} ${s.name || '(unnamed)'} ${clock(s.start)}`).join(', ');
  const q = String(ref ?? '').trim();
  if (/^\d+$/.test(q)) {
    const n = Number(q);
    if (n >= 1 && n <= sections.length) return { s: sections[n - 1], n };
    throw new Error(`"${song}" has ${sections.length} sections — ${list()}`);
  }
  const lower = q.toLowerCase();
  const exact = sections.findIndex((s) => s.name.toLowerCase() === lower);
  if (exact >= 0) return { s: sections[exact], n: exact + 1 };
  const hits = sections.map((s, k) => ({ s, n: k + 1 })).filter((x) => lower && x.s.name.toLowerCase().includes(lower));
  if (hits.length === 1) return hits[0];
  throw new Error(hits.length ? `section "${q}" matches ${hits.length} — give its number: ${list()}` : `no section "${q}" in "${song}" — ${list()}`);
}

/** A song, stem, section or file named by a tool's arguments, as the MCP server will hear it. Throws what is missing. */
export function resolveHeard(a: Record<string, unknown>): HeardSource {
  if (a.section !== undefined && (a.from !== undefined || a.to !== undefined)) throw new Error('give section or from / to, not both');
  let start = seconds(a.from, 'from');
  let end = seconds(a.to, 'to');
  if (start !== null && end !== null && end <= start) throw new Error('to must be after from');
  const span = () => (start !== null || end !== null ? ` · ${clock(start ?? 0)}–${end !== null ? clock(end) : 'end'}` : '');
  if (a.file !== undefined) {
    if (a.song !== undefined || a.stem !== undefined || a.section !== undefined) throw new Error('give file or song (with stem / section), not both');
    const path = typeof a.file === 'string' ? a.file.trim().replace(/^"|"$/g, '') : '';
    if (!path || !isAbsolute(path)) throw new Error('file must be the absolute path of an audio file on this computer');
    const ext = (path.match(/\.[^.\\/]+$/)?.[0] ?? '').toLowerCase();
    if (!EARSHOT_FILE_EXTS.includes(ext)) throw new Error(`file must be audio (${EARSHOT_FILE_EXTS.join(' ')}), not ${ext || 'a file without an extension'}`);
    return { path, side: null, start, end, label: `file "${path.split(/[\\/]/).pop()}"${span()}` };
  }
  const { song } = resolveSongRef(a.song);
  if (song.missing) throw new Error(`the audio of "${song.name}" is missing — Relink audio… in the set list`);
  if (!song.source || /^(blob|https?|data):/i.test(song.source)) throw new Error('EARSHOT hears files on disk: it runs in the desktop app');
  let path = song.source;
  let side: 'left' | 'right' | null = song.channel === 'left' || song.channel === 'right' ? song.channel : null;
  let what = '';
  const stem = a.stem === undefined ? 'mix' : String(a.stem).trim().toLowerCase();
  if (stem !== 'mix') {
    const stems = songDataFor(song.id).stems;
    const files = stems?.files ?? {};
    const keys = Object.keys(files);
    if (!keys.length) throw new Error(`"${song.name}" has no stems — Create stems first (set list › ⋯ › Create stems)`);
    const key = keys.find((k) => k.toLowerCase() === stem);
    if (!key) throw new Error(`no stem "${stem}" — "${song.name}" has ${keys.join(', ')} (or mix)`);
    path = files[key].path;
    // stems separated from the music side carry no timecode; ones made from the stereo file before the song's channel
    // was set still do, on the same side as the song's
    if (stems?.channel) side = null;
    what = ` · ${key}`;
  }
  if (a.section !== undefined) {
    const { s, n } = sectionByRef(a.section, sectionsOf(song.id), song.name);
    start = s.start; end = s.end;
    what += ` · ${s.name || `section ${n}`} (${clock(s.start)}–${clock(s.end)})`;
    return { path, side, start, end, label: `"${song.name}"${what}` };
  }
  return { path, side, start, end, label: `"${song.name}"${what}${span()}` };
}

function waitArg(v: unknown): number | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > MAX_WAIT_S) throw new Error(`wait must be 0 – ${MAX_WAIT_S} seconds`);
  return v;
}

/** Refuse a listen EARSHOT could not run: the operator's switch off, or earshot known not to be installed (measure needs
 *  no models: earshot installed without them still measures). */
function readyToHear(op = ''): void {
  const gate = earshotGate();
  if (gate) throw new Error(gate);
  const se = useStemEngine.getState();
  const metersOnly = op === 'measure' && se.earshotState === 'missing' && !!se.earshot?.version;
  if ((se.earshotState === 'missing' && !metersOnly) || se.earshotState === 'error') {
    throw new Error(`EARSHOT is not installed (${se.earshotMessage || se.earshotState}) — the operator installs it in Settings › MCP › INSTALL EARSHOT`);
  }
  if (se.earshotState === 'installing') throw new Error('EARSHOT is still installing — Settings › MCP shows its progress');
}

/** A listen order for one source: earshot's arguments for `op`, the side to hear, the LOG label. */
function hearOne(op: string, a: Record<string, unknown>, extra: string[], args: (src: HeardSource) => Record<string, unknown>) {
  only(a, [...SOURCE_KEYS, ...extra, 'wait', 'full']);
  readyToHear(op);
  const src = resolveHeard(a);
  const wait = waitArg(a.wait);
  if (a.full !== undefined && typeof a.full !== 'boolean') throw new Error('full must be true or false');
  return {
    earshot: {
      op, label: src.label, ...(wait !== undefined && { wait }), sides: { path: src.side },
      args: { path: src.path, start: src.start, end: src.end, ...args(src), ...(a.full === true && { full: true }) },
    },
  };
}

function text(v: unknown, name: string, max = 300): string {
  if (typeof v !== 'string' || !v.trim()) throw new Error(`${name}: a plain description of the sound, e.g. "a distorted 808 sub bass"`);
  return v.trim().slice(0, max);
}

const choice = <T extends string>(v: unknown, name: string, list: readonly T[], dflt: T): T => {
  if (v === undefined) return dflt;
  if (!list.includes(v as T)) throw new Error(`${name}: one of ${list.join(', ')}`);
  return v as T;
};

const count = (v: unknown, name: string, lo: number, hi: number): number | undefined => {
  if (v === undefined) return undefined;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < lo || v > hi) throw new Error(`${name}: a whole number ${lo} – ${hi}`);
  return v;
};

const HEAR_NOTE = 'Hears the active song unless song / stem / section / from / to / file say otherwise. ';

export const EARSHOT_TOOLS: McpTool[] = [
  {
    name: 'earshot_status',
    description: 'EARSHOT — whether you may hear audio here (Settings › MCP › EARSHOT, the operator\'s switch; off, the other earshot_* tools are not offered), whether earshot and its two listening models are installed, how files are decoded and, from the MCP server that hears, whether the models are loaded and this session\'s listen jobs. earshot is trustworthy on exact loudness (LUFS, true peak), timing and onsets, "is this the kind of sound X" on exposed sounds, finding moments and A/B differences; tags inside a busy mix, genre and mood are hints only; it hears no words (get_lyrics has them) and nothing above 14 kHz from its models. The first listen of a session loads the models (20 to 60 s).',
    inputSchema: obj({}),
    run: (a) => {
      only(a, []);
      const se = useStemEngine.getState();
      const p = se.earshot;
      const app = {
        on: earshotOn(), installed: p?.version ?? null, pinned: p?.pinned || '0.4.0', models: p?.models ?? false, missingModels: p?.missing ?? [],
        state: se.earshotState, message: se.earshotMessage || null, home: p?.home || se.earshotHome || null, decoder: p?.decoder || null,
        stemEngine: se.state, tools: EARSHOT_TOOLS.map((t) => t.name),
      };
      if (!app.on) return { ...app, hint: 'EARSHOT is off: ask the operator to switch it on in Settings › MCP › EARSHOT; the earshot_* tools then appear (reconnect the MCP client if its tool list is cached)' };
      return { earshot: { op: 'status', app } };
    },
  },
  {
    name: 'earshot_describe',
    description: `What does it sound like? earshot's calibrated tags per category (source, instrument, material, character …) with the closest alternative readings, AudioSet labels and key measurements, in one paragraph first. ${HEAR_NOTE}Use it first on anything unknown — a section, a stem, a sample the operator points at; describe a section or a stem rather than a whole busy mix.`,
    inputSchema: obj({ ...SOURCE_PROPS, top: num('tags per category, 1 – 30 (default 8)'), wait: WAIT, full: FULL }),
    gate: earshotGate,
    run: (a) => hearOne('describe', a, ['top'], () => ({ top: count(a.top, 'top', 1, 30) })),
  },
  {
    name: 'earshot_match',
    description: `How well a description fits the sound, calibrated: z (≥ 3 strong, 2.5 – 3 plausible, 2 – 2.5 weak, below 2 no match), a verdict, a forced choice among your alternatives and what else it could be. ${HEAR_NOTE}Use it to check one claim ("is there a distorted 808 under the drop?", "is this vocal a choir or one voice?"); give plausible alternatives so the choice means something.`,
    inputSchema: obj({ ...SOURCE_PROPS, query: str('a plain description of the sound itself, e.g. "a gated reverb snare"'), alts: { type: 'array', items: { type: 'string' }, description: '1 – 5 plausible alternatives that compete with the query' }, wait: WAIT, full: FULL }, ['query']),
    gate: earshotGate,
    run: (a) => hearOne('match', a, ['query', 'alts'], () => {
      const alts = a.alts === undefined ? undefined : Array.isArray(a.alts) && a.alts.length >= 1 && a.alts.length <= 5 ? a.alts.map((x, k) => text(x, `alts[${k}]`)) : (() => { throw new Error('alts: 1 – 5 descriptions'); })();
      return { query: text(a.query, 'query'), alts };
    }),
  },
  {
    name: 'earshot_find',
    description: `Find the moments that match a description inside a song, a stem or a section: the best segments with start and end (song seconds), z and verdict, best first. ${HEAR_NOTE}kind "event" finds hits (onset-based trims: a riser's crash, a vocal chop, a snare fill), "texture" finds stretches (a pad, a crowd, a breakdown), "auto" reads the query. Then put a cue or a key on what it found (add_cue, set_keyframes).`,
    inputSchema: obj({ ...SOURCE_PROPS, query: str('what to find, e.g. "a reversed cymbal swell" or "a vocal chop"'), top: num('segments, 1 – 50 (default 5)'), kind: str('auto (default) · event · texture'), wait: WAIT, full: FULL }, ['query']),
    gate: earshotGate,
    run: (a) => hearOne('find', a, ['query', 'top', 'kind'], () => ({ query: text(a.query, 'query'), top: count(a.top, 'top', 1, 50), kind: choice(a.kind, 'kind', ['auto', 'event', 'texture'] as const, 'auto') })),
  },
  {
    name: 'earshot_timeline',
    description: `Listen through a song (or a stem, a section, a span) from start to end: a listening transcript — events with time, level and tags, sections, the loudness curve, the beat grid earshot hears. ${HEAR_NOTE}A whole song at "normal" takes a minute or more on a laptop CPU, so it usually comes back as a job (earshot_result); "low" is faster, "high" tags every event (slow). Compare what it hears with the song's own sections and cues (get_song, get_cues).`,
    inputSchema: obj({ ...SOURCE_PROPS, detail: str('low · normal (default) · high'), wait: WAIT, full: FULL }),
    gate: earshotGate,
    run: (a) => hearOne('timeline', a, ['detail'], () => ({ detail: choice(a.detail, 'detail', ['low', 'normal', 'high'] as const, 'normal') })),
  },
  {
    name: 'earshot_sheet',
    description: `An annotated picture of the sound on one time axis — sections, labelled events, a spectrogram, the waveform with loudness, beats — returned as an image (and the PNG's path). ${HEAR_NOTE}Use it when you can read images: structure, density, drops and gaps at a glance; zoom with section or from / to. Built on the same listen as earshot_timeline.`,
    inputSchema: obj({ ...SOURCE_PROPS, detail: str('low · normal (default) · high'), image: bool('return the picture inline (default true)'), wait: WAIT, full: FULL }),
    gate: earshotGate,
    run: (a) => hearOne('sheet', a, ['detail', 'image'], () => {
      if (a.image !== undefined && typeof a.image !== 'boolean') throw new Error('image must be true or false');
      return { detail: choice(a.detail, 'detail', ['low', 'normal', 'high'] as const, 'normal'), include_image: a.image !== false };
    }),
  },
  {
    name: 'earshot_measure',
    description: `Exact meters, no models, fast: duration, integrated LUFS, true peak dBTP, loudness range, noise floor, clipped samples, attack / decay, brightness, bandwidth, band energy, onsets; music: true adds earshot's tempo, beats and key. ${HEAR_NOTE}These are measurements: trust them over any tag.`,
    inputSchema: obj({ ...SOURCE_PROPS, music: bool('also tempo, beats and key'), wait: WAIT, full: FULL }),
    gate: earshotGate,
    run: (a) => hearOne('measure', a, ['music'], () => {
      if (a.music !== undefined && typeof a.music !== 'boolean') throw new Error('music must be true or false');
      return { music: a.music === true || undefined };
    }),
  },
  {
    name: 'earshot_ab',
    description: 'A/B two sounds: which is closer to a description, and how they differ in measured terms (louder, brighter, longer decay …), in words. a and b each name a song, stem, section, span or file as the other earshot tools take them — CHORUS against CHORUS 2, the vocal stem against the mix, this song\'s drop against another song\'s.',
    inputSchema: obj({
      a: { type: 'object', properties: SOURCE_PROPS, additionalProperties: false, description: 'sound A: song / stem / section / from / to / file' },
      b: { type: 'object', properties: SOURCE_PROPS, additionalProperties: false, description: 'sound B: song / stem / section / from / to / file' },
      query: str('optional description both should match'), wait: WAIT, full: FULL,
    }, ['a', 'b']),
    gate: earshotGate,
    run: (a) => {
      only(a, ['a', 'b', 'query', 'wait', 'full']);
      readyToHear();
      const side = (v: unknown, name: string): HeardSource => {
        if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${name}: an object such as { "song": "…", "section": "CHORUS" }`);
        const o = v as Record<string, unknown>;
        only(o, SOURCE_KEYS);
        try { return resolveHeard(o); } catch (e) { throw new Error(`${name}: ${(e as Error).message}`); }
      };
      const A = side(a.a, 'a');
      const B = side(a.b, 'b');
      const wait = waitArg(a.wait);
      if (a.full !== undefined && typeof a.full !== 'boolean') throw new Error('full must be true or false');
      return {
        earshot: {
          op: 'ab', label: `${A.label} against ${B.label}`, ...(wait !== undefined && { wait }), sides: { a: A.side, b: B.side },
          args: { a: A.path, b: B.path, a_start: A.start, a_end: A.end, b_start: B.start, b_end: B.end, query: a.query === undefined ? undefined : text(a.query, 'query'), ...(a.full === true && { full: true }) },
        },
      };
    },
  },
  {
    name: 'earshot_result',
    description: 'Collect a listen that took longer than its call waited: the job number the earshot tool gave. Waits up to `wait` seconds (default 45) again; a job still running answers so once more. Jobs live as long as the MCP server that heard them.',
    inputSchema: obj({ job: num('the job number'), wait: WAIT }, ['job']),
    gate: earshotGate,
    run: (a) => {
      only(a, ['job', 'wait']);
      if (typeof a.job !== 'number' || !Number.isInteger(a.job) || a.job < 1) throw new Error('job must be the number the earshot tool gave');
      const wait = waitArg(a.wait);
      return { earshot: { op: 'result', job: a.job, ...(wait !== undefined && { wait }) } };
    },
  },
];
