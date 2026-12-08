/**
 * Ableton Live Sets [0.53.0] — a Live Set (.als: gzip-compressed XML) read for what StruKture takes from it: the
 * arrangement's locators, the main track's tempo and time signature, every track's arrangement clips (MIDI notes, clip
 * names, audio clips' files) and automation envelopes with the parameter each one moves. Pure: no stores. What a song
 * takes from it is engine/abletonPlan.ts; applying it, engine/abletonImport.ts.
 *
 * Where the format comes from — a set saved by Live 12.4.16 (MinorVersion 12.0_12402, checked 2026-11-04); (A) marks
 * what that set does not show and is still unverified:
 *  - Every time is in beats (quarter notes) of the arrangement, 0 at its start, whatever the time signature.
 *  - Locators: LiveSet › Locators › Locators › Locator (Id) with Time and Name, in the order they were made (not by time).
 *  - Tempo: MainTrack (MasterTrack before Live 12, A) › DeviceChain › Mixer › Tempo › Manual, and its automation — the
 *    main track's AutomationEnvelope whose EnvelopeTarget › PointeeId is the Tempo's AutomationTarget Id: FloatEvent Time
 *    (beats) / Value (BPM). The first event, at Time -63072000, is the value before the first breakpoint; two events at
 *    one time are a jump; between two breakpoints the tempo runs in a straight line over the beats (A: a ramp's exact
 *    shape — what a bounce of the ramp would show).
 *  - Time signature: Mixer › TimeSignature › Manual, an EnumEvent value: numerator (v % 99) + 1, denominator
 *    2^floor(v / 99) — 201 is 4/4 (A: every other value).
 *  - An arrangement clip (…MainSequencer › ClipTimeable or Sample › ArrangerAutomation › Events › MidiClip / AudioClip):
 *    CurrentStart … CurrentEnd in the arrangement (Time = CurrentStart); Loop › LoopStart / LoopEnd / StartRelative /
 *    LoopOn. Loop off plays LoopStart … LoopEnd over CurrentStart … CurrentEnd (every unlooped clip of the set has
 *    StartRelative 0 — A: one that has not); loop on starts at LoopStart + StartRelative and wraps at LoopEnd. A clip with
 *    Disabled true does not play. Clips in session slots and take lanes are not the arrangement and are not read.
 *  - Notes: Notes › KeyTracks › KeyTrack › Notes › MidiNoteEvent (Time and Duration in the clip's beats, Velocity,
 *    IsEnabled false = deactivated), then the KeyTrack's MidiKey.
 *  - A parameter: the element holding Manual, MidiControllerRange (Min, Max) and AutomationTarget (Id); a track's
 *    AutomationEnvelope points at it by PointeeId. Its device is the element under a Devices list (UserName when the user
 *    named it); a plug-in's parameter is PluginFloatParameter › ParameterName; a rack's macro, MacroDisplayNames.<n>.
 *    Automation events with CurveControl1X … attributes are curved (Live 11+): StruKture draws them straight (A).
 */

export class AlsFileError extends Error {
  constructor(public code: string, message: string) { super(message); this.name = 'AlsFileError'; }
}

export interface AlsLocator { id: string; beat: number; name: string }
export interface AlsTempoPoint { beat: number; bpm: number }
/** a note where it plays in the arrangement (beats), after the clip's start, loop and end */
export interface AlsNote { beat: number; dur: number; key: number; vel: number }
export interface AlsMidiClip { name: string; start: number; end: number; disabled: boolean; notes: AlsNote[]; color: number | null }
export interface AlsAudioClip {
  name: string; start: number; end: number;
  /** the file's path as the set saved it (another computer's, often) */
  file: string;
  /** its path from the set's own folder (Samples/Imported/…) — where it is next to the .als [0.54.0] */
  rel: string;
  disabled: boolean;
  /** [0.54.0] warped: content in beats, its file second at each warp marker; unwarped: content in the file's seconds */
  warped: boolean;
  warp: { sec: number; beat: number }[];
  ls: number; le: number; sr: number; loop: boolean;
  /** the clip's own gain (SampleVolume, linear) */
  gain: number;
}
export interface AlsEvent { beat: number; value: number; curved?: boolean }
export interface AlsParam {
  id: string;
  /** 'Volume' · 'Chain Selector' · 'Filter Frequency' · a plug-in's own name for it · a macro's name */
  name: string;
  /** 'Mixer' · 'Auto Filter' · the name the user gave the device · a plug-in's name */
  device: string;
  kind: 'float' | 'bool' | 'enum';
  min: number;
  max: number;
  manual: number;
}
export interface AlsEnvelope { target: string; param: AlsParam | null; events: AlsEvent[] }
export type AlsTrackKind = 'midi' | 'audio' | 'group' | 'return' | 'main';
/** a track's mixer as the set holds it [0.54.0]: its Track On (and the automation target that switches it), volume, pan */
export interface AlsMixer { on: boolean; onTarget: string; volume: number; pan: number; /** soloed in the set (SoloSink) */ solo: boolean }
export interface AlsTrack {
  id: string; kind: AlsTrackKind; name: string; group: string | null; midiClips: AlsMidiClip[]; audioClips: AlsAudioClip[]; envelopes: AlsEnvelope[];
  /** where its audio goes [0.54.0]: 'AudioOut/Main', 'AudioOut/GroupTrack' (its group), 'AudioOut/External/…' (hardware) … */
  out: string;
  mixer: AlsMixer;
}
export interface AlsSet {
  /** 'Ableton Live 12.4.16' */
  creator: string;
  /** '12.0_12402' (the root's MinorVersion) */
  version: string;
  locators: AlsLocator[];
  /** the tempo's breakpoints in order (the first one, before the first real breakpoint, at its very early beat) */
  tempo: AlsTempoPoint[];
  meter: { num: number; den: number };
  /** time signature changes in the arrangement (StruKture's grid counts 4 beats a bar) */
  meterChanges: number;
  /** [0.56.0] the time signatures where they start (beats), the first at 0 — Live's bars are counted through them */
  meters?: { beat: number; num: number; den: number }[];
  /** every track but the main one, in the set's order */
  tracks: AlsTrack[];
  /** the main track's own automation (its tempo and time signature are `tempo` and `meter`) */
  main: AlsTrack;
  notes: string[];
}

/** a decompressed set larger than this is refused (the 26-song set it was built on is 38 MB of XML) */
export const MAX_XML_BYTES = 512 * 1024 * 1024;

// ---------- bytes → text ----------

/** A Live Set's XML: gunzipped (Live always writes one compressed), or as it is when it is XML already. */
export async function alsText(bytes: Uint8Array): Promise<string> {
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    if (typeof DecompressionStream !== 'function') throw new AlsFileError('A5', 'this StruKture cannot decompress it (no DecompressionStream)');
    // (a copy on its own ArrayBuffer: what the stream's types take)
    const own = new Uint8Array(bytes.length);
    own.set(bytes);
    const stream = new ReadableStream<BufferSource>({ start(c) { c.enqueue(own); c.close(); } }).pipeThrough(new DecompressionStream('gzip'));
    const reader = stream.getReader();
    const parts: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > MAX_XML_BYTES) { void reader.cancel(); throw new AlsFileError('A4', `it unpacks to more than ${MAX_XML_BYTES / 1048576} MB — no Live Set is that large`); }
        parts.push(value);
      }
    } catch (e) {
      if (e instanceof AlsFileError) throw e;
      throw new AlsFileError('A1', `it could not be unpacked (${(e as Error).message}) — is it a Live Set Live saved?`);
    }
    const all = new Uint8Array(size);
    let at = 0;
    for (const p of parts) { all.set(p, at); at += p.length; }
    return new TextDecoder('utf-8').decode(all);
  }
  const head = new TextDecoder('utf-8').decode(bytes.subarray(0, 256)).replace(/^﻿/, '').trimStart();
  if (head.startsWith('<?xml') || head.startsWith('<Ableton')) return new TextDecoder('utf-8').decode(bytes);
  throw new AlsFileError('A1', 'it is not an Ableton Live Set — a .als is compressed XML that Live writes');
}

// ---------- the tag scanner ----------

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export function unescapeXml(s: string): string {
  if (!s.includes('&')) return s;
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e: string) => {
    if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) ? String.fromCodePoint(n) : m; }
    return ENT[e.toLowerCase()] ?? m;
  });
}

/** an attribute of a tag's raw attribute text, unescaped; undefined when the tag has none */
function attr(raw: string, name: string): string | undefined {
  const k = raw.indexOf(` ${name}="`);
  if (k < 0) return undefined;
  const from = k + name.length + 3;
  const to = raw.indexOf('"', from);
  return to < 0 ? undefined : unescapeXml(raw.slice(from, to));
}

/**
 * Every tag of the XML in order: open (with its raw attribute text and whether it closes itself) and close. Comments,
 * the declaration and processing instructions are skipped. Live writes attributes only (no text between tags).
 */
function scanXml(xml: string, open: (tag: string, raw: string, self: boolean) => void, close: (tag: string) => void): void {
  // (a quoted attribute value may hold a ">")
  const re = /<(\/?)([A-Za-z_][\w.:-]*)((?:[^>"]|"[^"]*")*)>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<![^>]*>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) {
    const tag = m[2];
    if (!tag) continue;
    if (m[1]) { close(tag); continue; }
    const rest = m[3];
    const self = rest.endsWith('/');
    open(tag, self ? rest.slice(0, -1) : rest, self);
  }
}

// ---------- the set ----------

const TRACK_KIND: Record<string, AlsTrackKind> = { MidiTrack: 'midi', AudioTrack: 'audio', GroupTrack: 'group', ReturnTrack: 'return' };
const DEVICE_NAMES: Record<string, string> = {
  InstrumentGroupDevice: 'Instrument Rack', AudioEffectGroupDevice: 'Audio Effect Rack', MidiEffectGroupDevice: 'MIDI Effect Rack',
  DrumGroupDevice: 'Drum Rack', Eq8: 'EQ Eight', Eq3: 'EQ Three', AutoFilter: 'Auto Filter', AutoFilter2: 'Auto Filter', AutoPan: 'Auto Pan', AutoPan2: 'Auto Pan', StereoGain: 'Utility',
  GlueCompressor: 'Glue Compressor', Compressor2: 'Compressor', Reverb: 'Reverb', Delay: 'Delay', PingPongDelay: 'Ping Pong Delay',
  Saturator: 'Saturator', MxDeviceAudioEffect: 'Max Audio Effect', MxDeviceMidiEffect: 'Max MIDI Effect', MxDeviceInstrument: 'Max Instrument',
  OriginalSimpler: 'Simpler', MultiSampler: 'Sampler', InstrumentVector: 'Wavetable', Operator: 'Operator', Drift: 'Drift',
};
/** 'Filter_Frequency' → 'Filter Frequency', 'DryWet' → 'Dry Wet' */
const spaced = (tag: string) => tag.replace(/_/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/\s+/g, ' ').trim();
const MIXER_PARAMS: Record<string, string> = { Speaker: 'Track On', Volume: 'Volume', Pan: 'Pan', CrossFadeState: 'Crossfade', SplitStereoPanL: 'Pan L', SplitStereoPanR: 'Pan R' };
const SEND = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

interface DevRec { tag: string; user: string; plug: string; macros: Map<number, string> }
interface ParamFrame { manual?: string; min?: string; max?: string; target?: string; pname?: string }
interface ClipRec { kind: 'midi' | 'audio'; time: number; cs: number; ce: number; ls: number; le: number; sr: number; loop: boolean; name: string; disabled: boolean; color: number | null; file: string; rel: string; warped: boolean; warp: { sec: number; beat: number }[]; gain: number; raw: { t: number; d: number; v: number; key: number }[] }
interface Frame {
  tag: string;
  track?: AlsTrack;
  dev?: DevRec;
  mixer?: boolean;
  sendIdx?: number;
  sends?: number;
  param?: ParamFrame;
  loc?: AlsLocator;
  env?: AlsEnvelope;
  clip?: ClipRec;
  kt?: { notes: { t: number; d: number; v: number }[]; key: number };
  /** under the clip's SampleRef › FileRef */
  fileRef?: boolean;
}

const num = (s: string | undefined) => { const v = s == null ? NaN : Number(s); return Number.isFinite(v) ? v : NaN; };

/** Live's time signature enum → numerator / denominator (201 → 4/4) */
export function meterOf(v: number): { num: number; den: number } {
  if (!Number.isFinite(v) || v < 0) return { num: 4, den: 4 };
  return { num: (Math.round(v) % 99) + 1, den: 2 ** Math.floor(Math.round(v) / 99) };
}

/**
 * A clip's notes where they play in the arrangement: each note of the clip's content mapped through the clip's start,
 * loop and end, cut at the clip's end and (looped) at the loop's end. Deactivated notes are not in `raw`.
 */
export function placeClipNotes(c: Pick<ClipRec, 'cs' | 'ce' | 'ls' | 'le' | 'sr' | 'loop' | 'raw'>): AlsNote[] {
  const out: AlsNote[] = [];
  const span = c.ce - c.cs;
  if (!(span > 0)) return out;
  if (!c.loop) {
    for (const n of c.raw) {
      const b = c.cs + (n.t - c.ls);
      if (b < c.cs - 1e-9 || b >= c.ce - 1e-9) continue;
      out.push({ beat: b, dur: Math.min(n.d, c.ce - b), key: n.key, vel: n.v });
    }
  } else {
    const L = c.le - c.ls;
    if (!(L > 0)) return out;
    // the first pass plays from LoopStart + StartRelative (before LoopStart when StartRelative is negative) to LoopEnd
    for (const n of c.raw) {
      const p = n.t - c.ls;
      if (p < c.sr - 1e-9 || p >= L - 1e-9) continue;
      const b = c.cs + (p - c.sr);
      if (b >= c.ce - 1e-9) continue;
      out.push({ beat: b, dur: Math.min(n.d, L - p, c.ce - b), key: n.key, vel: n.v });
    }
    // then the loop again and again from LoopStart until the clip ends
    for (let k = 1; ; k++) {
      const base = c.cs + (L - c.sr) + (k - 1) * L;
      if (base >= c.ce - 1e-9 || k > 100000) break;
      for (const n of c.raw) {
        const p = n.t - c.ls;
        if (p < -1e-9 || p >= L - 1e-9) continue;
        const b = base + p;
        if (b >= c.ce - 1e-9) continue;
        out.push({ beat: b, dur: Math.min(n.d, L - p, c.ce - b), key: n.key, vel: n.v });
      }
    }
  }
  return out.filter((n) => n.dur > 1e-6).sort((a, b) => a.beat - b.beat || a.key - b.key);
}

const newTrack = (id: string, kind: AlsTrackKind, name: string): AlsTrack => ({ id, kind, name, group: null, midiClips: [], audioClips: [], envelopes: [], out: '', mixer: { on: true, onTarget: '', volume: 1, pan: 0, solo: false } });

/** A Live Set's XML → what StruKture reads of it. Throws AlsFileError when it is not one. */
export function parseAls(xml: string): AlsSet {
  const stack: Frame[] = [];
  let creator = '', version = '', sawLiveSet = false;
  const locators: AlsLocator[] = [];
  const tracks: AlsTrack[] = [];
  let main: AlsTrack | null = null;
  const params = new Map<string, AlsParam>();
  let tempoTarget = '', meterTarget = '', tempoManual = NaN, meterManual = NaN;
  const notes: string[] = [];
  const macros: { rec: AlsParam; dev: DevRec; n: number }[] = [];
  let curved = 0;
  const top = (k = 1) => stack[stack.length - k];
  const nearest = <K extends keyof Frame>(key: K): Frame | undefined => { for (let i = stack.length - 1; i >= 0; i--) if (stack[i][key] !== undefined) return stack[i]; return undefined; };

  const closeFrame = (f: Frame) => {
    if (f.loc) { if (Number.isFinite(f.loc.beat)) locators.push(f.loc); return; }
    if (f.param?.target) {
      const p = f.param;
      const track = nearest('track')?.track ?? null;
      const devFrame = nearest('dev');
      const mixer = !!nearest('mixer');
      const send = nearest('sendIdx')?.sendIdx;
      let name: string;
      let device: string;
      if (f.tag === 'ParameterValue' && p.pname == null) {
        // a plug-in's parameter: its name is the PluginFloatParameter's ParameterName (the frame above)
        name = top()?.param?.pname ?? 'Parameter';
      } else if (p.pname != null) name = p.pname;
      else if (/^MacroControls\.\d+$/.test(f.tag)) name = `Macro ${Number(f.tag.split('.')[1]) + 1}`;
      else if (f.tag === 'Send' && send != null) name = `Send ${SEND[send] ?? send + 1}`;
      else if (f.tag === 'On') name = 'On';
      else name = (mixer && !devFrame ? MIXER_PARAMS[f.tag] : undefined) ?? spaced(f.tag);
      if (devFrame?.dev) {
        const d = devFrame.dev;
        device = d.user.trim() || d.plug.trim() || DEVICE_NAMES[d.tag] || spaced(d.tag.replace(/Device$/, ''));
      } else device = mixer ? 'Mixer' : '';
      const manualRaw = p.manual ?? '';
      const isBool = manualRaw === 'true' || manualRaw === 'false';
      const min = num(p.min), max = num(p.max);
      const kind: AlsParam['kind'] = isBool ? 'bool' : 'float';
      const rec: AlsParam = { id: p.target!, name, device, kind, min: isBool ? 0 : Number.isFinite(min) ? min : 0, max: isBool ? 1 : Number.isFinite(max) ? max : NaN, manual: isBool ? (manualRaw === 'true' ? 1 : 0) : num(manualRaw) };
      params.set(rec.id, rec);
      // a rack's macro takes the name its rack gives it (MacroDisplayNames may come after the macro: named at the end)
      if (/^MacroControls\.\d+$/.test(f.tag) && devFrame?.dev) macros.push({ rec, dev: devFrame.dev, n: Number(f.tag.split('.')[1]) });
      if (track && mixer && !devFrame && send == null) {
        if (f.tag === 'Speaker') { track.mixer.on = rec.manual !== 0; track.mixer.onTarget = rec.id; }
        else if (f.tag === 'Volume' && Number.isFinite(rec.manual)) track.mixer.volume = rec.manual;
        else if (f.tag === 'Pan' && Number.isFinite(rec.manual)) track.mixer.pan = rec.manual;
      }
      if (track === main && main) {
        if (f.tag === 'Tempo' && mixer) { tempoTarget = rec.id; tempoManual = rec.manual; }
        else if (f.tag === 'TimeSignature' && mixer) { meterTarget = rec.id; meterManual = rec.manual; }
      }
      return;
    }
    if (f.kt) {
      const clip = nearest('clip')?.clip;
      if (clip && Number.isFinite(f.kt.key)) for (const n of f.kt.notes) clip.raw.push({ ...n, key: f.kt.key });
      return;
    }
    if (f.clip) {
      const c = f.clip;
      const track = nearest('track')?.track;
      if (!track || !Number.isFinite(c.cs) || !Number.isFinite(c.ce)) return;
      if (c.kind === 'midi') track.midiClips.push({ name: c.name, start: c.cs, end: c.ce, disabled: c.disabled, color: c.color, notes: c.disabled ? [] : placeClipNotes(c) });
      else track.audioClips.push({ name: c.name, start: c.cs, end: c.ce, file: c.file, rel: c.rel, disabled: c.disabled, warped: c.warped, warp: c.warp.sort((a, b) => a.beat - b.beat), ls: c.ls, le: c.le, sr: c.sr, loop: c.loop, gain: c.gain });
      return;
    }
    if (f.env) { const track = nearest('track')?.track; if (track && f.env.target) track.envelopes.push(f.env); return; }
  };

  scanXml(xml, (tag, raw, self) => {
    const P = top();
    const f: Frame = { tag };
    if (!P) {
      if (tag !== 'Ableton') throw new AlsFileError('A2', `it is not an Ableton Live Set — its XML starts with <${tag}>, not <Ableton>`);
      creator = attr(raw, 'Creator') ?? '';
      version = attr(raw, 'MinorVersion') ?? '';
    } else {
      const G = top(2);
      const ptag = P.tag;
      if (tag === 'LiveSet' && ptag === 'Ableton') sawLiveSet = true;
      // locators
      else if (tag === 'Locator' && ptag === 'Locators' && G?.tag === 'Locators') f.loc = { id: attr(raw, 'Id') ?? '', beat: NaN, name: '' };
      else if (P.loc && tag === 'Time') P.loc.beat = num(attr(raw, 'Value'));
      else if (P.loc && tag === 'Name') P.loc.name = attr(raw, 'Value') ?? '';
      // tracks
      else if (TRACK_KIND[tag] && ptag === 'Tracks') { f.track = newTrack(attr(raw, 'Id') ?? '', TRACK_KIND[tag], ''); tracks.push(f.track); }
      else if ((tag === 'MainTrack' || tag === 'MasterTrack') && ptag === 'LiveSet') { f.track = newTrack('main', 'main', 'Main'); main = f.track; }
      // where the track's audio goes: its own DeviceChain's AudioOutputRouting (not a rack chain's)
      else if (tag === 'Target' && ptag === 'AudioOutputRouting' && G?.tag === 'DeviceChain' && top(3)?.track) top(3)!.track!.out = attr(raw, 'Value') ?? ''
      // soloed in the set: Live's main output then plays the soloed tracks only
      else if (tag === 'SoloSink' && P.mixer && G?.tag === 'DeviceChain' && top(3)?.track) top(3)!.track!.mixer.solo = attr(raw, 'Value') === 'true'
      else if (tag === 'EffectiveName' && ptag === 'Name' && G?.track) G.track.name = attr(raw, 'Value') ?? '';
      else if (tag === 'UserName' && ptag === 'Name' && G?.track && !G.track.name) G.track.name = attr(raw, 'Value') ?? '';
      else if (tag === 'TrackGroupId' && P.track) { const g = attr(raw, 'Value'); P.track.group = g && g !== '-1' ? g : null; }
      // devices and the mixer
      else if (ptag === 'Devices') f.dev = { tag, user: '', plug: '', macros: new Map() };
      else if (tag === 'UserName' && P.dev) P.dev.user = attr(raw, 'Value') ?? '';
      else if (tag === 'PlugName' || (tag === 'Name' && (ptag === 'Vst3PluginInfo' || ptag === 'AuPluginInfo'))) { const d = nearest('dev')?.dev; if (d && !d.plug) d.plug = attr(raw, 'Value') ?? ''; }
      else if (/^MacroDisplayNames\.\d+$/.test(tag) && P.dev) P.dev.macros.set(Number(tag.split('.')[1]), attr(raw, 'Value') ?? '');
      else if (tag === 'Mixer' && ptag === 'DeviceChain' && G?.track) f.mixer = true;
      else if (tag === 'Sends' && P.mixer) f.sends = 0;
      else if (tag === 'TrackSendHolder' && P.sends !== undefined) f.sendIdx = P.sends++;
      // parameters: Manual, MidiControllerRange › Min / Max, AutomationTarget
      else if (tag === 'Manual') { if (!P.param) P.param = {}; P.param.manual = attr(raw, 'Value'); }
      else if ((tag === 'Min' || tag === 'Max') && ptag === 'MidiControllerRange' && G) { if (!G.param) G.param = {}; G.param[tag === 'Min' ? 'min' : 'max'] = attr(raw, 'Value'); }
      else if (tag === 'AutomationTarget') { const id = attr(raw, 'Id'); if (id) { if (!P.param) P.param = {}; P.param.target = id; } }
      else if (tag === 'ParameterName' && ptag === 'PluginFloatParameter') { if (!P.param) P.param = {}; P.param.pname = attr(raw, 'Value') ?? ''; }
      // automation envelopes (a track's; a clip's own envelopes are ClipEnvelope and not read)
      else if (tag === 'AutomationEnvelope' && ptag === 'Envelopes' && G?.tag === 'AutomationEnvelopes') f.env = { target: '', param: null, events: [] };
      else if (tag === 'PointeeId' && ptag === 'EnvelopeTarget' && G?.env) G.env.target = attr(raw, 'Value') ?? '';
      else if ((tag === 'FloatEvent' || tag === 'BoolEvent' || tag === 'EnumEvent') && ptag === 'Events' && G?.tag === 'Automation' && top(3)?.env) {
        const v = attr(raw, 'Value');
        const value = v === 'true' ? 1 : v === 'false' ? 0 : num(v);
        const beat = num(attr(raw, 'Time'));
        const isCurved = raw.includes('CurveControl1X=');
        if (isCurved) curved++;
        if (Number.isFinite(beat) && Number.isFinite(value)) top(3)!.env!.events.push({ beat, value, ...(isCurved && { curved: true }) });
      }
      // arrangement clips
      else if ((tag === 'MidiClip' || tag === 'AudioClip') && ptag === 'Events' && G?.tag === 'ArrangerAutomation') {
        const t = num(attr(raw, 'Time'));
        f.clip = { kind: tag === 'MidiClip' ? 'midi' : 'audio', time: t, cs: t, ce: NaN, ls: 0, le: NaN, sr: 0, loop: false, name: '', disabled: false, color: null, file: '', rel: '', warped: true, warp: [], gain: 1, raw: [] };
      }
      else if (P.clip) {
        const c = P.clip;
        if (tag === 'CurrentStart') c.cs = num(attr(raw, 'Value'));
        else if (tag === 'CurrentEnd') c.ce = num(attr(raw, 'Value'));
        else if (tag === 'Name') c.name = attr(raw, 'Value') ?? '';
        else if (tag === 'Disabled') c.disabled = attr(raw, 'Value') === 'true';
        else if (tag === 'IsWarped') c.warped = attr(raw, 'Value') !== 'false';
        else if (tag === 'SampleVolume') { const v = num(attr(raw, 'Value')); if (v >= 0) c.gain = v; }
        else if (tag === 'Color' || tag === 'ColorIndex') { const v = num(attr(raw, 'Value')); if (Number.isFinite(v)) c.color = v; }
      }
      else if (ptag === 'Loop' && G?.clip) {
        const c = G.clip;
        const v = attr(raw, 'Value');
        if (tag === 'LoopStart') c.ls = num(v);
        else if (tag === 'LoopEnd') c.le = num(v);
        else if (tag === 'StartRelative') c.sr = num(v) || 0;
        else if (tag === 'LoopOn') c.loop = v === 'true';
      }
      else if (tag === 'KeyTrack' && ptag === 'KeyTracks') f.kt = { notes: [], key: NaN };
      else if (tag === 'MidiNoteEvent' && ptag === 'Notes' && G?.kt) {
        if (attr(raw, 'IsEnabled') !== 'false') {
          const t = num(attr(raw, 'Time')), d = num(attr(raw, 'Duration')), v = num(attr(raw, 'Velocity'));
          if (Number.isFinite(t) && d > 0) G.kt.notes.push({ t, d, v: Number.isFinite(v) ? v : 100 });
        }
      }
      else if (tag === 'MidiKey' && P.kt) P.kt.key = num(attr(raw, 'Value'));
      else if (tag === 'WarpMarker' && ptag === 'WarpMarkers' && G?.clip) {
        const sec = num(attr(raw, 'SecTime')), beat = num(attr(raw, 'BeatTime'));
        if (Number.isFinite(sec) && Number.isFinite(beat)) G.clip.warp.push({ sec, beat });
      }
      else if (tag === 'FileRef' && ptag === 'SampleRef' && G?.clip) f.fileRef = true;
      else if (P.fileRef && (tag === 'Path' || tag === 'RelativePath')) {
        const c = nearest('clip')?.clip;
        const v = attr(raw, 'Value') ?? '';
        if (c && v && tag === 'RelativePath') c.rel = v;
        if (c && v && (tag === 'Path' || !c.file)) c.file = v;
      }
    }
    if (self) closeFrame(f); else stack.push(f);
  }, (tag) => {
    const f = stack.pop();
    if (!f || f.tag !== tag) throw new AlsFileError('A3', `its XML is damaged — </${tag}> closes <${f?.tag ?? 'nothing'}>`);
    closeFrame(f);
  });
  if (stack.length) throw new AlsFileError('A3', `its XML ends inside <${stack[stack.length - 1].tag}> — the file is cut short`);
  if (!sawLiveSet) throw new AlsFileError('A2', 'it is not an Ableton Live Set — it has no LiveSet');
  for (const m of macros) { const given = m.dev.macros.get(m.n)?.trim(); if (given) m.rec.name = given; }
  const mainTrack: AlsTrack = main ?? newTrack('main', 'main', 'Main');
  // the tempo: the main track's tempo automation, else the tempo the set is at
  const tEnv = mainTrack.envelopes.find((e) => e.target === tempoTarget && tempoTarget);
  let tempo: AlsTempoPoint[] = tEnv ? tEnv.events.map((e) => ({ beat: e.beat, bpm: e.value })).filter((p) => p.bpm > 0) : [];
  if (!tempo.length && tempoManual > 0) tempo = [{ beat: 0, bpm: tempoManual }];
  if (!tempo.length) { tempo = [{ beat: 0, bpm: 120 }]; notes.push('it has no tempo StruKture can read — 120 BPM assumed'); }
  // stable: two breakpoints at one beat (a jump) keep the order Live wrote them in
  tempo = tempo.map((p, i) => ({ p, i })).sort((a, b) => a.p.beat - b.p.beat || a.i - b.i).map((x) => x.p);
  const mEnv = mainTrack.envelopes.find((e) => e.target === meterTarget && meterTarget);
  const meterValues = mEnv?.events.map((e) => e.value) ?? [];
  const meter = meterOf(meterValues[0] ?? meterManual);
  const meterChanges = meterValues.filter((v, i) => i > 0 && v !== meterValues[i - 1]).length;
  const meters: { beat: number; num: number; den: number }[] = [];
  for (const e of mEnv?.events.slice().sort((a, b) => a.beat - b.beat) ?? []) {
    const m = meterOf(e.value);
    const beat = Math.max(0, e.beat < BEFORE_ALL ? 0 : e.beat);
    const last = meters[meters.length - 1];
    if (last && last.num === m.num && last.den === m.den) continue;
    if (last && Math.abs(last.beat - beat) < 1e-9) meters[meters.length - 1] = { beat, ...m };
    else meters.push({ beat, ...m });
  }
  if (!meters.length || meters[0].beat > 1e-9) meters.unshift({ beat: 0, ...meter });
  mainTrack.envelopes = mainTrack.envelopes.filter((e) => e !== tEnv && e !== mEnv);
  // sends are named by the return track they feed (Send A → the first return track)
  const returns = tracks.filter((t) => t.kind === 'return');
  for (const t of [...tracks, mainTrack]) {
    for (const e of t.envelopes) {
      const p = params.get(e.target) ?? null;
      if (p && /^Send [A-Z]$/.test(p.name)) { const r = returns[SEND.indexOf(p.name.slice(5))]; if (r?.name) p.name = `Send ${p.name.slice(5)} (${r.name})`; }
      if (p && !Number.isFinite(p.max)) {
        // no range given (an enum, A): the envelope's own largest value
        p.kind = 'enum';
        p.max = Math.max(1, ...e.events.map((x) => x.value).filter((v) => v < 1e9));
      }
      e.param = p;
    }
  }
  if (curved) notes.push(`${curved} automation point${curved === 1 ? ' is' : 's are'} curved in Live — StruKture draws ${curved === 1 ? 'that segment' : 'those segments'} straight`);
  return { creator, version, locators, tempo, meter, meterChanges, meters, tracks, main: mainTrack, notes };
}

// ---------- the tempo clock ----------

/** an event this early is Live's value before the first breakpoint, not a breakpoint of its own */
const BEFORE_ALL = -1e6;

export interface AlsClock {
  /** seconds from the arrangement's start (beat 0) to `beat` — negative before it */
  sec(beat: number): number;
  /** the beat at `sec` seconds from the arrangement's start */
  beat(sec: number): number;
  /** the tempo at `beat` (after a jump at that beat: the tempo it jumps to) */
  bpm(beat: number): number;
  /** where the tempo ramps: [from, to] beats of each breakpoint pair whose tempos differ */
  ramps: [number, number][];
  /** every beat the tempo changes at — a breakpoint, a jump — in order (a piece of audio straight in seconds is cut there) */
  breaks: number[];
}

/**
 * Beats ↔ seconds through the set's tempo: between two breakpoints the BPM runs in a straight line over the beats,
 * so the seconds of a ramp are 60 / k · ln(bpm(b) / bpm(a)) (k the BPM per beat); a jump takes no time; before the first
 * real breakpoint the tempo is the value Live keeps for before it.
 */
export function alsClock(points: readonly AlsTempoPoint[]): AlsClock {
  const pts = points.length ? points.map((p) => ({ beat: p.beat, bpm: p.bpm })) : [{ beat: 0, bpm: 120 }];
  // Live's value before the first breakpoint holds steady up to it: counted from there (or from 0), not from 63 million
  // beats back, so no second is lost to rounding
  if (pts[0].beat < BEFORE_ALL) pts[0].beat = Math.min(0, pts[1]?.beat ?? 0);
  const n = pts.length;
  // a segment i runs from pts[i] to pts[i + 1]; its slope (0 for one from Live's early value, or between equal tempos)
  const early = points.length > 0 && points[0].beat < BEFORE_ALL;
  const slope = (i: number) => {
    const a = pts[i], b = pts[i + 1];
    if (!b || (i === 0 && early) || !(b.beat > a.beat)) return 0;
    return (b.bpm - a.bpm) / (b.beat - a.beat);
  };
  const segSec = (i: number, from: number, to: number) => {
    const a = pts[i];
    const k = slope(i);
    if (Math.abs(k) < 1e-12) return (to - from) * 60 / a.bpm;
    const vf = a.bpm + k * (from - a.beat), vt = a.bpm + k * (to - a.beat);
    return 60 / k * Math.log(vt / vf);
  };
  // the seconds at each breakpoint, counted from the first one
  const at = new Float64Array(n);
  for (let i = 1; i < n; i++) at[i] = at[i - 1] + (pts[i].beat > pts[i - 1].beat ? segSec(i - 1, pts[i - 1].beat, pts[i].beat) : 0);
  /** the last breakpoint at or before `beat` (the later of a jump) */
  const segOf = (beat: number) => {
    let lo = 0, hi = n - 1;
    if (beat < pts[0].beat) return -1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (pts[mid].beat <= beat) lo = mid; else hi = mid - 1; }
    return lo;
  };
  const abs = (beat: number) => {
    const i = segOf(beat);
    if (i < 0) return (beat - pts[0].beat) * 60 / pts[0].bpm;
    return at[i] + segSec(i, pts[i].beat, beat);
  };
  const zero = abs(0);
  const bpm = (beat: number) => {
    const i = segOf(beat);
    if (i < 0) return pts[0].bpm;
    return pts[i].bpm + slope(i) * (beat - pts[i].beat);
  };
  const beatAt = (sec: number) => {
    const s = sec + zero;
    if (s < 0) return pts[0].beat + s * pts[0].bpm / 60;
    let lo = 0, hi = n - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (at[mid] <= s) lo = mid; else hi = mid - 1; }
    // the later breakpoint of a jump (no time between them)
    while (lo + 1 < n && at[lo + 1] <= s && pts[lo + 1].beat === pts[lo].beat) lo++;
    const a = pts[lo];
    const k = slope(lo);
    const ds = s - at[lo];
    if (Math.abs(k) < 1e-12) return a.beat + ds * a.bpm / 60;
    const v = a.bpm * Math.exp(k * ds / 60);
    return a.beat + (v - a.bpm) / k;
  };
  const ramps: [number, number][] = [];
  for (let i = 0; i + 1 < n; i++) if (Math.abs(slope(i)) > 1e-12) ramps.push([pts[i].beat, pts[i + 1].beat]);
  const breaks = [...new Set(pts.slice(early ? 1 : 0).map((p) => p.beat))].sort((a, b) => a - b);
  return { sec: (b) => abs(b) - zero, beat: beatAt, bpm, ramps, breaks };
}

/** Live's note names: C3 is MIDI note 60 (as Live's piano roll labels it) */
const NN = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const liveNoteName = (key: number) => `${NN[((Math.round(key) % 12) + 12) % 12]}${Math.floor(Math.round(key) / 12) - 2}`;
