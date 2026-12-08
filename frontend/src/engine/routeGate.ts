/**
 * BEAT GATES [0.42.0] — when a ROUTING route opens and closes on the beat: its GATE (LENGTH in beats or bars, REPEAT every
 * N beats or bars with STARTING ON, SEND STREAM or EDGES), what opens it (the ON· sources, the hits and notes of the
 * sources that have them, a rising live pulse, else only a REPEAT), and the words ROUTING, the MCP and SHOW CHECK use for
 * it. Pure: type-only imports, no store, no clock — the MIDI NOTE address grammar lives here so noteOut.ts, routing.ts and
 * the edge engine read one rule, deck keys are parsed as text, and a plugin lane's kind comes from an injected lookup.
 */
import type { Mapping } from './routing';
import type { DeckSel } from './deckWave';

/** BEAT GATES [0.42.0]: when a route opens and closes on the beat. Frozen; validation is the copy boundary. */
export type GateUnit = 'beat' | 'bar';                 // a bar is 4 beats (D3)
export interface GateSpan { readonly n: number; readonly unit: GateUnit }
export type GateLength = GateSpan | 'drawn';           // 'drawn' = each SIGNAL NOTE's own length (NOTE· lanes only)
export interface GateRepeat { readonly every: GateSpan; readonly offsetBeats: number }   // STARTING ON = offsetBeats + 1
export type GateSend = 'stream' | 'edges';
export interface RouteGate {
  readonly version: 1;
  /** off keeps the settings; the route then plays as if it had no GATE of its own (RESPONSE's ENABLED) */
  readonly enabled: boolean;
  readonly length: GateLength;
  /** null = the source opens it (ON· line, AN·KICK / LYRIC·WORD / DECK·HIT hit, NOTE· note, a live pulse's rise) */
  readonly repeat: GateRepeat | null;
  /** ignored for MIDI NOTE routes (notes) and DMX routes (a level) */
  readonly send: GateSend;
}

export const GATE_LIMITS = {
  lengthMinBeats: 1 / 16, lengthMaxBeats: 256, lengthStepBeats: 1 / 16,   // 1/16 beat … 64 bars
  everyMinBeats: 1 / 4, everyMaxBeats: 64, everyStepBeats: 1 / 4,          // sixteenths up to 64 beats
  everyMinBars: 1, everyMaxBars: 64,                                       // whole bars
  offsetStepBeats: 1 / 4,
} as const;
export const spanBeats = (s: GateSpan): number => s.n * (s.unit === 'bar' ? 4 : 1);

// ---------- the ON· sources ----------

export const ON_PREFIX = 'on:';
export type OnKind = 'beat' | 'bar' | 'phrase' | 'section';
export const ON_SOURCES: readonly { v: `on:${OnKind}`; kind: OnKind; name: string; color: string; group: 'song triggers' }[] = [
  { v: 'on:beat', kind: 'beat', name: 'ON·BEAT', color: '#6ee7b7', group: 'song triggers' },
  { v: 'on:bar', kind: 'bar', name: 'ON·BAR', color: '#b48cff', group: 'song triggers' },
  { v: 'on:phrase', kind: 'phrase', name: 'ON·PHRASE', color: '#7dd8ff', group: 'song triggers' },
  { v: 'on:section', kind: 'section', name: 'ON·SECTION', color: '#ff4d8f', group: 'song triggers' },
];
const ON_KINDS = new Set<string>(ON_SOURCES.map((s) => s.kind));
export function onKindOf(curve: string): OnKind | null {
  if (!curve.startsWith(ON_PREFIX)) return null;
  const k = curve.slice(ON_PREFIX.length);
  return ON_KINDS.has(k) ? (k as OnKind) : null;
}

// ---------- MIDI NOTE addresses (D6) ----------

export interface MidiNoteAddr { note: number; ch: number }          // ch 0-based, as parseMidiAddr
/** Loose (X4): any address with the word NOTE is a MIDI NOTE address — it never sends a CC, parsed or not. */
export function isMidiNoteAddr(addr: string): boolean {
  return /\bnote\b/i.test(addr);
}
/** "MIDI NOTE 36 · ch 10" → {36, 9}; no channel → ch 1. Note outside 0–127 or channel outside 1–16 → null (never clamped). */
export function parseMidiNoteAddr(addr: string): MidiNoteAddr | null {
  // (every digit of the channel: "ch 100" is channel 100, out of range — never channel 1)
  const m = /\bnote\s*(\d{1,3})\b(?:\D*?\bch\s*(\d+))?/i.exec(addr);
  if (!m) return null;
  const note = Number(m[1]), ch1 = m[2] === undefined ? 1 : Number(m[2]);
  return note >= 0 && note <= 127 && ch1 >= 1 && ch1 <= 16 ? { note, ch: ch1 - 1 } : null;
}
/** the channel an address names, 0-based, while it is 1–16 — what is left of a NOTE address that does not parse ("MIDI NOTE C1 · ch 10" → 9) */
export function midiAddrChannel(addr: string): number | null {
  const m = /\bch\s*(\d+)/i.exec(addr);
  const ch1 = m ? Number(m[1]) : 0;
  return ch1 >= 1 && ch1 <= 16 ? ch1 - 1 : null;
}
/** `MIDI NOTE 36 · ch 10` (ch1 = the channel counted from 1) */
export function formatMidiNoteAddr(note: number, ch1: number): string {
  return `MIDI NOTE ${note} · ch ${ch1}`;
}

// ---------- source families ----------

/** a plugin lane's kind by its key (analyzers.ts analyzerLane); routing.ts injects it — unknown lanes are levels */
export type PluginLaneKind = 'level' | 'hit' | 'pulse';
let laneKindOf: (key: string) => PluginLaneKind = () => 'level';
export function setPluginLaneKind(fn: ((key: string) => PluginLaneKind) | null): void {
  laneKindOf = fn ?? (() => 'level');
}
/** an ext: lane's kind as the injected lookup tells it ('level' for anything else) */
export function pluginLaneKind(curve: string): PluginLaneKind {
  if (!curve.startsWith('ext:')) return 'level';
  try { return laneKindOf(curve); } catch { return 'level'; }
}

/** `deck:<sel>:<feature>` / `deckess:<sel>:<id>` as text: the selector ('f' or a player) and the feature */
function deckKey(curve: string): { ess: boolean; sel: DeckSel; feature: string } | null {
  const ess = curve.startsWith('deckess:');
  if (!ess && !curve.startsWith('deck:')) return null;
  const [sel, feature] = curve.slice(ess ? 8 : 5).split(':');
  if (!feature) return null;
  if (sel === 'f') return { ess, sel: 'f', feature };
  const n = Number(sel);
  return Number.isInteger(n) && n > 0 ? { ess, sel: n, feature } : null;
}

/**
 * The live pulses (X7): a source that flashes on its own events with no list to read them from — ESS·ONSET, ESS·BEAT,
 * RT·onset and a plugin's hit and pulse lanes (DECK n·BEAT PULSE and ONSET have lists: events since 0.45.0, sourceFamily). Their GATE opens on the frame
 * the sampled value crosses RISE_OPEN upward (latched: it opens again only after the value fell below RISE_REARM), with
 * the sampled value — the edge engine's `{ kind: 'rise' }` trigger.
 */
export const RISE_OPEN = 0.5;
export const RISE_REARM = 0.25;
export type RiseWhat = 'onset' | 'beat' | 'hit' | 'pulse';
export function livePulseOf(curve: string): RiseWhat | null {
  if (curve === 'ess:onset' || curve === 'rt:onset') return 'onset';
  if (curve === 'ess:beat') return 'beat';
  const d = deckKey(curve);
  if (d?.ess && (d.feature === 'onset' || d.feature === 'beat')) return d.feature;
  const k = pluginLaneKind(curve);
  return k === 'level' ? null : k;
}
export function isLivePulseSource(curve: string): boolean {
  return livePulseOf(curve) !== null;
}

/** 'on' | 'hits' (kick, lyric:word, deck:<sel>:hit) | 'notes' (sn:<i>) | 'pulse' (a live pulse, X7) | 'level' (everything else) */
export type SourceFamily = 'on' | 'hits' | 'notes' | 'pulse' | 'level';
export function sourceFamily(curve: string): SourceFamily {
  if (onKindOf(curve)) return 'on';
  if (curve === 'kick' || curve === 'lyric:word') return 'hits';
  const d = deckKey(curve);
  if (d && !d.ess && d.feature === 'hit') return 'hits';
  // [0.45.0] a deck's ESSENTIA beats and onsets come from fixed lists (the song's analysis, else the player's grid and
  // hits): opened on them as events, so the deck clock fires the beat a PLAY starts on and never one a jump skipped
  if (d?.ess && (d.feature === 'beat' || d.feature === 'onset')) return 'hits';
  if (/^sn:\d+$/.test(curve)) return 'notes';
  if (livePulseOf(curve)) return 'pulse';
  return 'level';
}
/** pulse-like sources: their editor draft starts on EDGES (D5) — the ON· sources, the hits and the live pulses */
export function isEventLikeSource(curve: string): boolean {
  const f = sourceFamily(curve);
  return f === 'on' || f === 'hits' || f === 'pulse';
}

export type GateClock = { kind: 'song' } | { kind: 'deck'; sel: DeckSel };
const SONG_CLOCK: GateClock = Object.freeze({ kind: 'song' });
/** D2: deck:<sel>:* and deckess:<sel>:* follow that deck; everything else the song (no Link or ESS LIVE clock in 0.42.0) */
export function gateClockOf(curve: string): GateClock {
  const d = deckKey(curve);
  return d ? { kind: 'deck', sel: d.sel } : SONG_CLOCK;
}
/** `the followed deck` · `DECK 2` · `MIX` · `MIX 2` (deckMatch.ts deckLabel, read as text: no import) */
export function gateDeckName(sel: DeckSel): string {
  return sel === 'f' ? 'the followed deck' : sel === 21 ? 'MIX' : sel === 22 ? 'MIX 2' : `DECK ${sel}`;
}

// ---------- the compiled gate ----------

export type GateTrigger =
  | { kind: OnKind }
  | { kind: 'repeat'; unit: GateUnit; every: number; offsetBeats: number; periodBeats: number }
  | { kind: 'events'; list: 'kick' | 'words' | 'deckHits' | 'notes'; lane?: number }
  /** a deck's ESSENTIA beats or onsets (DECK n·BEAT PULSE, DECK n·ONSET) [0.45.0] */
  | { kind: 'events'; list: 'deckEss'; what: 'beat' | 'onset'; sel: DeckSel }
  /** a live pulse's rise (X7): opens as the sampled value crosses RISE_OPEN upward, re-arms below RISE_REARM */
  | { kind: 'rise'; what: RiseWhat };
export type GateCarries = 'stream' | 'edges' | 'notes' | 'level';
export interface CompiledGate {
  readonly gate: RouteGate;          // the effective gate: the route's own enabled one, else its implicit one
  readonly implicit: boolean;        // no enabled gate of its own
  readonly trigger: GateTrigger | null;   // null = nothing opens it
  readonly problem: string | null;   // why nothing opens it, in the UI's words
  readonly lenBeats: number | 'drawn';
  readonly clamped: boolean;         // LENGTH was cut to the REPEAT period (D7)
  /** what an opening carries before RESPONSE: 1 (ON·), the event's level (a hit, a note, a live pulse), or the live input */
  readonly carry: 'one' | 'event' | 'live';
  readonly carries: GateCarries;     // MIDI NOTE address → 'notes', DMX → 'level', else gate.send
  readonly clock: GateClock;
  readonly label: string;            // gateLabel()
}

// ---------- validation (§1.1.1) ----------

const r6 = (x: number): number => Math.round(x * 1e6) / 1e6;
const multipleOf = (x: number, step: number): boolean => Math.abs(x / step - Math.round(x / step)) < 1e-9;
const isPlain = (v: unknown): v is Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const p = Object.getPrototypeOf(v);
  return p === Object.prototype || p === null;
};
const isUnit = (u: unknown): u is GateUnit => u === 'beat' || u === 'bar';
/** every gate validateRouteGate made: restoreMappings passes these through as they are (and the compile cache keeps them) */
const validated = new WeakSet<object>();
export function isValidatedGate(g: unknown): g is RouteGate {
  return !!g && typeof g === 'object' && validated.has(g);
}

export function validateRouteGate(value: unknown): { ok: true; gate: RouteGate } | { ok: false; error: string } {
  if (!isPlain(value)) return { ok: false, error: 'GATE needs an object' };
  if (value.version !== 1) return { ok: false, error: 'Unsupported GATE version' };
  if (typeof value.enabled !== 'boolean') return { ok: false, error: 'GATE ENABLED is true or false' };
  let length: GateLength;
  const L = value.length;
  if (L === 'drawn') length = 'drawn';
  else {
    if (!isPlain(L) || !isUnit(L.unit) || typeof L.n !== 'number' || !Number.isFinite(L.n)) return { ok: false, error: 'GATE LENGTH is a number of beats or bars, or "drawn"' };
    const n = r6(L.n), beats = n * (L.unit === 'bar' ? 4 : 1);
    if (beats < GATE_LIMITS.lengthMinBeats - 1e-9 || beats > GATE_LIMITS.lengthMaxBeats + 1e-9 || !multipleOf(beats, GATE_LIMITS.lengthStepBeats)) return { ok: false, error: 'GATE LENGTH runs from 1/16 beat to 64 bars, in steps of 1/16 beat' };
    length = Object.freeze({ n, unit: L.unit });
  }
  let repeat: GateRepeat | null = null;
  const R = value.repeat;
  if (R !== null) {
    if (!isPlain(R) || !isPlain(R.every) || !isUnit(R.every.unit) || typeof R.every.n !== 'number' || typeof R.offsetBeats !== 'number') return { ok: false, error: 'GATE REPEAT is {every:{n, unit}, offsetBeats} or null' };
    const unit = R.every.unit, n = r6(R.every.n);
    const everyOk = unit === 'beat'
      ? Number.isFinite(n) && n >= GATE_LIMITS.everyMinBeats - 1e-9 && n <= GATE_LIMITS.everyMaxBeats + 1e-9 && multipleOf(n, GATE_LIMITS.everyStepBeats)
      : Number.isInteger(n) && n >= GATE_LIMITS.everyMinBars && n <= GATE_LIMITS.everyMaxBars;
    if (!everyOk) return { ok: false, error: 'GATE REPEAT EVERY is ¼ beat to 64 beats in quarter beats, or 1 to 64 whole bars' };
    const period = n * (unit === 'bar' ? 4 : 1);
    const off = Number.isFinite(R.offsetBeats) ? r6(R.offsetBeats) : NaN;
    if (!Number.isFinite(off) || off < 0 || off >= period - 1e-9 || !multipleOf(off, GATE_LIMITS.offsetStepBeats)) return { ok: false, error: 'GATE STARTING ON is a beat inside the REPEAT, in quarter beats' };
    repeat = Object.freeze({ every: Object.freeze({ n, unit }), offsetBeats: off });
  }
  if (value.send !== 'stream' && value.send !== 'edges') return { ok: false, error: 'GATE SEND is stream or edges' };
  const gate: RouteGate = Object.freeze({ version: 1, enabled: value.enabled, length, repeat, send: value.send });
  validated.add(gate);
  return { ok: true, gate };
}

/** a gate made here (always valid): frozen and known to restoreMappings */
function made(g: { enabled?: boolean; length: GateLength; repeat?: GateRepeat | null; send: GateSend }): RouteGate {
  const r = validateRouteGate({ version: 1, enabled: g.enabled ?? true, length: g.length, repeat: g.repeat ?? null, send: g.send });
  if (!r.ok) throw new Error(r.error);
  return r.gate;
}
const beats = (n: number): GateSpan => ({ n, unit: 'beat' });

// ---------- source problems (§1.1.2) ----------

const isNoteRoute = (m: Pick<Mapping, 'kind' | 'addr'>): boolean => m.kind === 'MIDI' && isMidiNoteAddr(m.addr);

function problemOf(g: RouteGate, m: Pick<Mapping, 'curve' | 'src' | 'kind' | 'addr'>, implicit: boolean): string {
  const fam = sourceFamily(m.curve);
  if (fam === 'level' && !g.repeat) {
    return implicit && isNoteRoute(m)
      ? `A MIDI NOTE route plays one note per GATE opening — ${m.src} has no beats or hits of its own: set a GATE with a REPEAT.`
      : `Nothing opens this GATE: ${m.src} has no beats or hits of its own — switch REPEAT on to open it every N beats or bars.`;
  }
  if (g.repeat && onKindOf(m.curve) === 'section') return 'ON·SECTION opens at each section start and takes no REPEAT — ON·BEAT or ON·BAR with a REPEAT opens on the grid.';
  if (g.length === 'drawn' && !(fam === 'notes' && !g.repeat)) return 'AS DRAWN is each SIGNAL NOTE\'s own length — for a NOTE· lane with REPEAT off.';
  return '';
}

/** '' = fits. Used by setRouteGate, set_route, add_route and the editor (APPLY refuses a non-empty one on an enabled gate). */
export function gateSourceProblem(g: RouteGate, m: Pick<Mapping, 'curve' | 'src' | 'kind' | 'addr'>): string {
  return problemOf(g, m, false);
}

// ---------- implicit gates and the editor draft (§1.1.3) ----------

const G_QUARTER_EDGES = made({ length: beats(1 / 4), send: 'edges' });
const G_BEAT_EDGES = made({ length: beats(1), send: 'edges' });
const G_DRAWN = made({ length: 'drawn', send: 'edges' });

/** the gate a route plays without one of its own (null = ungated): only the ON· sources and MIDI NOTE routes have one */
export function implicitGate(m: Pick<Mapping, 'curve' | 'kind' | 'addr'>): RouteGate | null {
  const fam = sourceFamily(m.curve);
  if (fam === 'on') return onKindOf(m.curve) === 'beat' ? G_QUARTER_EDGES : G_BEAT_EDGES;
  if (!isNoteRoute(m)) return null;                     // every 0.41 route plays as it did (golden test)
  if (fam === 'hits' || fam === 'pulse') return G_QUARTER_EDGES;
  if (fam === 'notes') return G_DRAWN;
  return G_BEAT_EDGES;                                  // a level source: a gate nothing opens (problem row 4)
}

/** what the GATE editor opens with on a route with no gate of its own */
export function newGateDraft(m: Pick<Mapping, 'curve' | 'kind' | 'addr'> & { gate?: RouteGate }): RouteGate {
  if (m.gate) return m.gate;
  const imp = implicitGate(m);
  const fam = sourceFamily(m.curve);
  if (imp && !(fam === 'level')) return imp;
  if (fam === 'hits' || fam === 'pulse') return isNoteRoute(m) ? G_QUARTER_EDGES : G_BEAT_EDGES;
  if (fam === 'notes') return G_DRAWN;
  return made({ length: beats(1 / 2), repeat: { every: beats(1), offsetBeats: 0 }, send: isEventLikeSource(m.curve) ? 'edges' : 'stream' });
}

// ---------- words ----------

const GLYPH: Record<number, string> = { 2: '⅛', 4: '¼', 6: '⅜', 8: '½', 10: '⅝', 12: '¾', 14: '⅞' };
/** 1.5 → '1½', 0.25 → '¼', 3 → '3', 1/16 → '1/16', 1 3/16 → '1 3/16' (sixteenths) */
export function numText(x: number): string {
  const s = Math.round(x * 16);
  const w = Math.floor(s / 16), f = s - w * 16;
  if (!f) return String(w);
  const frac = GLYPH[f] ?? `${f}/16`;
  return w ? (GLYPH[f] ? `${w}${frac}` : `${w} ${frac}`) : frac;
}
const beatsText = (b: number): string => `${numText(b)} ${b > 1 + 1e-9 ? 'beats' : 'beat'}`;
/**
 * '1/16 beat', '⅛ beat', '¼ beat', '½ beat', '¾ beat', '1 beat', '1½ beats', '2 beats', '1 bar', '2 bars', 'as drawn'; a
 * number is beats, and so is a bar length off the sixteenths of a bar (1 bar and 1/16 beat → '4 1/16 beats', never '1 bar')
 */
export function gateSpanText(l: GateLength | number): string {
  if (l === 'drawn') return 'as drawn';
  if (typeof l === 'number') return beatsText(l);
  if (l.unit !== 'bar') return beatsText(l.n);
  return Math.abs(l.n * 16 - Math.round(l.n * 16)) < 1e-9 ? `${numText(l.n)} ${l.n > 1 + 1e-9 ? 'bars' : 'bar'}` : beatsText(l.n * 4);
}

const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;
/** what opens a gate, as ROUTING and the MCP say it (§1.1.4) */
export function opensWords(t: GateTrigger | null, _srcName = ''): string {
  if (!t) return 'nothing';
  switch (t.kind) {
    case 'beat': return 'every beat';
    case 'bar': return 'every bar';
    case 'phrase': return 'every phrase (8 bars)';
    case 'section': return 'each section start';
    case 'events': return t.list === 'kick' ? 'each kick' : t.list === 'words' ? 'each sung word' : t.list === 'deckHits' ? 'each hit' : t.list === 'deckEss' ? (t.what === 'beat' ? 'each beat pulse' : 'each onset') : 'each note';
    case 'rise': return t.what === 'beat' ? 'each beat pulse' : `each ${t.what}`;
    case 'repeat': {
      const E = t.every, O = t.offsetBeats;
      if (t.unit === 'beat') {
        if (near(E, 1) && near(O, 0)) return 'every beat';
        if (near(E, 1) && near(O, 0.5)) return 'every beat, on the and';
        if (near(E, 2) && (near(O, 0) || near(O, 1))) return `every 2 beats — ${near(O, 0) ? 'on the 1 and the 3' : 'on the 2 and the 4'}`;
        if (near(E, 4) && [0, 1, 2, 3].some((o) => near(O, o))) return `every 4 beats — on the ${Math.round(O) + 1}`;
        if (near(E, 0.5) && near(O, 0)) return 'every ½ beat (eighths)';
        if (near(E, 0.25) && near(O, 0)) return 'every ¼ beat (sixteenths)';
        return `every ${gateSpanText(E)}${O ? `, ${gateSpanText(O)} after the line` : ''}`;
      }
      const N = E;
      if (N === 1) return `every bar — on the ${numText(O + 1)}`;
      const base = N === 2 ? 'every 2 bars — bars 1, 3, 5 …' : N === 4 ? 'every 4 bars — bars 1, 5, 9 …' : `every ${N} bars from bar 1`;
      return O ? `${base}, ${gateSpanText(O)} in` : base;
    }
  }
}

const CARRIES_WORD: Record<GateCarries, string> = { stream: 'STREAM', edges: 'EDGES', notes: 'NOTES', level: 'LEVEL' };
/** `every beat · ¼ beat · EDGES`, `each note · as drawn · NOTES`, `… · DECK 2's grid`, `… (cut to the REPEAT)`, `never opens — …` */
export function gateLabel(c: Omit<CompiledGate, 'label'>, srcName: string, deckName?: string): string {
  if (!c.trigger) return `never opens — ${c.problem ?? `${srcName} has no beats or hits of its own`}`;
  // in the LENGTH's own unit: 1 bar stays '1 bar', a cut one too when it comes to whole bars
  const own = c.gate.length;
  const len = c.lenBeats === 'drawn' ? 'as drawn'
    : own !== 'drawn' && !c.clamped ? gateSpanText(own)
    : own !== 'drawn' && own.unit === 'bar' && near(c.lenBeats % 4, 0) ? gateSpanText({ n: c.lenBeats / 4, unit: 'bar' }) : gateSpanText(c.lenBeats);
  const deck = c.clock.kind === 'deck' ? ` · ${deckName ?? gateDeckName(c.clock.sel)}'s grid` : '';
  return `${opensWords(c.trigger, srcName)} · ${len} · ${CARRIES_WORD[c.carries]}${deck}${c.clamped ? ' (cut to the REPEAT)' : ''}`;
}

// ---------- compile (§1.1.4) ----------

export function compileGate(m: Pick<Mapping, 'gate' | 'curve' | 'src' | 'kind' | 'addr'>): CompiledGate | null {
  const own = m.gate?.enabled ? m.gate : null;
  const g = own ?? implicitGate(m);
  if (!g) return null;
  const fam = sourceFamily(m.curve);
  const onKind = onKindOf(m.curve);
  let trigger: GateTrigger | null;
  if (g.repeat && !(fam === 'on' && onKind === 'section')) {
    const r = g.repeat;
    trigger = { kind: 'repeat', unit: r.every.unit, every: r.every.n, offsetBeats: r.offsetBeats, periodBeats: spanBeats(r.every) };
  } else if (fam === 'on') trigger = { kind: onKind! };
  else if (fam === 'hits') {
    const d = deckKey(m.curve);
    trigger = d?.ess ? { kind: 'events', list: 'deckEss', what: d.feature === 'beat' ? 'beat' : 'onset', sel: d.sel }
      : { kind: 'events', list: m.curve === 'kick' ? 'kick' : m.curve === 'lyric:word' ? 'words' : 'deckHits' };
  }
  else if (fam === 'notes') trigger = { kind: 'events', list: 'notes', lane: Number(m.curve.slice(3)) };
  else if (fam === 'pulse') trigger = { kind: 'rise', what: livePulseOf(m.curve)! };
  else trigger = null;
  const carry = fam === 'on' ? 'one' : trigger && (trigger.kind === 'events' || trigger.kind === 'rise') ? 'event' : 'live';
  let len: number | 'drawn' = g.length === 'drawn' ? (fam === 'notes' && !g.repeat ? 'drawn' : 1) : spanBeats(g.length);
  const period = !trigger ? null : trigger.kind === 'repeat' ? trigger.periodBeats : trigger.kind === 'beat' ? 1 : trigger.kind === 'bar' ? 4 : trigger.kind === 'phrase' ? 32 : null;
  const clamped = period != null && len !== 'drawn' && len > period + 1e-9;
  if (clamped) len = period!;
  const carries: GateCarries = isNoteRoute(m) ? 'notes' : m.kind === 'DMX' ? 'level' : g.send;
  const problem = trigger ? null : problemOf(g, m, !own) || null;
  const base = { gate: g, implicit: !own, trigger, problem, lenBeats: len, clamped, carry, carries, clock: gateClockOf(m.curve) } as const;
  return Object.freeze({ ...base, label: gateLabel(base, m.src) });
}

/** open windows over `bars` bars of a steady 4/4 grid, in beats from bar 1's downbeat — the editor's preview strip */
export function gatePreview(c: CompiledGate, bars = 2): { windows: { from: number; to: number }[]; caption: string } {
  const total = 4 * bars, t = c.trigger, len = c.lenBeats;
  const caption = opensWords(t);
  if (!t) return { windows: [], caption };
  if (len === 'drawn') return { windows: [], caption: 'each note for its own length' };
  if (t.kind === 'section') return { windows: [], caption: 'opens at each section start' };
  if (t.kind === 'events' || t.kind === 'rise') return { windows: [], caption: `opens on ${caption}` };
  const starts: number[] = [];
  if (t.kind === 'beat') for (let k = 0; k < total; k++) starts.push(k);
  else if (t.kind === 'bar') for (let g = 0; g < bars; g++) starts.push(4 * g);
  else if (t.kind === 'phrase') starts.push(0);
  else if (t.kind === 'repeat') for (let s = t.offsetBeats; s < total - 1e-9; s += t.periodBeats) starts.push(s);
  return { windows: starts.map((from) => ({ from, to: Math.min(total, from + len) })), caption };
}
