/**
 * DECK· sources [0.34.2] — the decks' waveforms as audio-reactive values for ROUTING, read from what DECK VIEWER draws
 * (deckVisual.ts): a CDJ-3000's 3-band waveform, an NXS2's colour or an older player's mono columns, or — for a deck
 * playing a set-list song the player sent no waveform for, and for the decks DECK SYNC › MIX hears (Serato, Traktor,
 * turntables) — StruKture's own analysis of the song. No audio input: the value at each deck's playhead, at its pitch.
 *
 *   DECK·LOW / MID / HIGH   the waveform's bands at the playhead (0–1)
 *   DECK·LEVEL              its height
 *   DECK·HIT                a pulse on every hit (a jump in the low band, else the height), fading in 0.25 s
 *   DECK·BEAT / DECK·BAR    0→1 through each beat / bar of the track's grid (rekordbox's, or the analysis')
 *
 * DECK· is the deck DECK SYNC follows (FOLLOW's choice: ON AIR, MASTER, PLAYER or MIX — even with FOLLOW off), and
 * every deck on the network has its own (DECK 2·LOW, MIX·LOW …). A paused deck, or one a DJM reports off air, sends 0
 * (its BEAT and BAR keep their place). AHEAD (DECK VIEWER) reads the waveform that much later in the track, to make up
 * for a projector's or an LED processor's delay.
 */
import { useSettings } from '@/settings/settings';
import { normalizeDeckSync } from '@/settings/deckSyncConfig';
import { useApp } from '@/store/app';
import { deckLabel, isMixPlayer, pickDeck, type DeckMatch, type DjDeck } from './deckMatch';
import { followPlayer, useDeckSync } from './deckSync';
import { loadPlayerVisual, loadSongVisual, visualFor, type DeckVisual } from './deckVisual';

export type DeckFeature = 'low' | 'mid' | 'high' | 'level' | 'hit' | 'beat' | 'bar';
/** 'f' = the deck DECK SYNC follows; else a player number (1–6, MIX 21, MIX 2 22) */
export type DeckSel = 'f' | number;

export const DECK_FEATURES: readonly { f: DeckFeature; label: string; color: string }[] = [
  { f: 'low', label: 'LOW', color: '#ff5c33' },
  { f: 'mid', label: 'MID', color: '#ffc94d' },
  { f: 'high', label: 'HIGH', color: '#7dd8ff' },
  { f: 'level', label: 'LEVEL', color: '#ff4d8f' },
  { f: 'hit', label: 'HIT', color: '#e8eaf0' },
  { f: 'beat', label: 'BEAT', color: '#6ee7b7' },
  { f: 'bar', label: 'BAR', color: '#b48cff' },
];
const FEATURES = new Set<string>(DECK_FEATURES.map((x) => x.f));

export const DECK_PREFIX = 'deck:';
export const deckSourceKey = (sel: DeckSel, f: DeckFeature): string => `${DECK_PREFIX}${sel}:${f}`;

export function parseDeckSource(key: string): { sel: DeckSel; feature: DeckFeature } | null {
  if (!key.startsWith(DECK_PREFIX)) return null;
  const [sel, feature] = key.slice(DECK_PREFIX.length).split(':');
  if (!FEATURES.has(feature)) return null;
  if (sel === 'f') return { sel: 'f', feature: feature as DeckFeature };
  const n = Number(sel);
  return Number.isInteger(n) && n > 0 ? { sel: n, feature: feature as DeckFeature } : null;
}

/** DECK·LOW for the followed deck; DECK 2·LOW, MIX·LOW, MIX 2·LOW for one deck. */
export function deckSourceName(sel: DeckSel, f: DeckFeature): string {
  const label = DECK_FEATURES.find((x) => x.f === f)?.label ?? f.toUpperCase();
  if (sel === 'f') return `DECK·${label}`;
  return isMixPlayer(sel) ? `${deckLabel(sel)}·${label}` : `DECK ${sel}·${label}`;
}

/** The address part of an automatic route: deck_low, deck2_low, deck_mix_low, deck_mix2_low. */
export function deckSourceSlug(key: string): string {
  const p = parseDeckSource(key);
  if (!p) return 'deck';
  const who = p.sel === 'f' ? '' : isMixPlayer(p.sel) ? `_${deckLabel(p.sel).toLowerCase().replace(/\s+/g, '')}` : String(p.sel);
  return `deck${who}_${p.feature}`;
}

// ---------- the waveform at a position (pure) ----------

export interface WaveSample { low: number; mid: number; high: number; level: number }
const SILENT: WaveSample = { low: 0, mid: 0, high: 0, level: 0 };

/**
 * The visual's bands at `pos` seconds: the mean of the columns within ±`halfWindow` s (at least the one under the
 * playhead). 3-band and analysis visuals carry low / mid / high; a colour column is rekordbox's RGB waveform (red the
 * bass, green the mids, blue the highs) times its height; a mono column's whiteness is its share of highs.
 */
export function sampleWave(v: DeckVisual | null, pos: number, halfWindow = 0.02): WaveSample {
  if (!v || !v.n || !Number.isFinite(pos) || pos < 0 || pos >= v.n / v.perSecond) return SILENT;
  const a = Math.max(0, Math.floor((pos - halfWindow) * v.perSecond));
  const z = Math.min(v.n - 1, Math.max(a, Math.floor((pos + halfWindow) * v.perSecond)));
  const out = { low: 0, mid: 0, high: 0, level: 0 };
  for (let i = a; i <= z; i++) {
    const h = v.height[i];
    out.level += h;
    if (v.low && v.mid && v.high) { out.low += v.low[i]; out.mid += v.mid[i]; out.high += v.high[i]; }
    else if (v.style === 'color' && v.r && v.g && v.b) { out.low += v.r[i] * h; out.mid += v.g[i] * h; out.high += v.b[i] * h; }
    else {
      // mono: whiteness 0.12…1 over blue (decodePlayerVisual) → the share of highs
      const w = v.r ? Math.max(0, Math.min(1, (v.r[i] - 0.12) / 0.88)) : 0.5;
      out.low += h * (1 - w); out.mid += h; out.high += h * w;
    }
  }
  const n = z - a + 1;
  return { low: out.low / n, mid: out.mid / n, high: out.high / n, level: out.level / n };
}

export interface WaveHit { t: number; w: number }
const hitCache = new WeakMap<DeckVisual, WaveHit[]>();

/**
 * Where the track hits: a column whose low band (else height) jumps above the mean of the 0.1 s before it — by at least
 * 0.12 and by a third of the track's typical jump — and is the top of its 50 ms; hits at least 0.12 s apart. The jump
 * (0–1) is the hit's weight. Worked out once per visual.
 */
export function waveHits(v: DeckVisual): WaveHit[] {
  const cached = hitCache.get(v);
  if (cached) return cached;
  const x = v.low ?? v.height;
  const back = Math.max(1, Math.round(0.1 * v.perSecond));
  const near = Math.max(1, Math.round(0.025 * v.perSecond));
  const gap = 0.12 * v.perSecond;
  const rise = new Float32Array(v.n);
  let sum = 0;
  for (let i = 0; i < v.n; i++) {
    if (i >= back) { rise[i] = Math.max(0, x[i] - sum / back); sum -= x[i - back]; }
    sum += x[i];
  }
  const positive = Array.from(rise).filter((r) => r > 0.02).sort((p, q) => p - q);
  const typical = positive.length ? positive[Math.floor(positive.length * 0.9)] : 0;
  const thr = Math.max(0.12, typical / 3);
  const out: WaveHit[] = [];
  let last = -Infinity;
  for (let i = back; i < v.n; i++) {
    if (rise[i] < thr || i - last < gap) continue;
    let top = true;
    for (let k = Math.max(0, i - near); k <= Math.min(v.n - 1, i + near) && top; k++) if (rise[k] > rise[i] || (rise[k] === rise[i] && k < i)) top = false;
    if (!top) continue;
    out.push({ t: i / v.perSecond, w: Math.min(1, rise[i] / Math.max(thr * 2, 0.3)) });
    last = i;
  }
  hitCache.set(v, out);
  return out;
}

/** The last hit at or before `pos`, fading to 0 over `decay` s. */
export function hitPulse(hits: readonly WaveHit[], pos: number, decay = 0.25): number {
  let lo = 0, hi = hits.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (hits[mid].t <= pos) lo = mid + 1; else hi = mid; }
  const h = hits[lo - 1];
  if (!h) return 0;
  const dt = pos - h.t;
  return dt < decay ? h.w * (1 - dt / decay) : 0;
}

/** 0 on a grid line, rising to 1 just before the next (0 before the first line or past the last). */
export function gridPhase(times: readonly number[], pos: number): number {
  let lo = 0, hi = times.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (times[mid] <= pos) lo = mid + 1; else hi = mid; }
  const a = times[lo - 1], b = times[lo];
  if (a === undefined || b === undefined || b <= a) return 0;
  return (pos - a) / (b - a);
}

/** One feature of a deck at `pos`; `audible` false (paused, off air) silences the waveform, the grid keeps its place. */
export function deckFeatureValue(v: DeckVisual | null, feature: DeckFeature, pos: number, audible: boolean): number {
  if (!v) return 0;
  if (feature === 'beat') return gridPhase(v.beats, pos);
  if (feature === 'bar') return gridPhase(v.bars, pos);
  if (!audible) return 0;
  if (feature === 'hit') return hitPulse(waveHits(v), pos);
  return sampleWave(v, pos)[feature];
}

// ---------- the live decks ----------

/** The deck's playhead now: the snapshot's, run on at the deck's pitch while it plays. */
export function deckPositionNow(d: Pick<DjDeck, 'positionSec' | 'playing' | 'pitchPercent' | 'positionKnown' | 'seenAgeMs'>, snapAt: number, nowMs: number): number {
  if (!d.playing || d.positionKnown === false || (d.seenAgeMs ?? 0) > 1000) return d.positionSec;
  return d.positionSec + (Math.max(0, nowMs - snapAt) / 1000) * (1 + d.pitchPercent / 100);
}

/** The set-list song a deck plays (a MIX deck's own song). */
export function deckSongId(d: DjDeck, match: DeckMatch | null | undefined): string | null {
  if (d.mix?.songId) return d.mix.songId;
  if (d.test?.songId) return d.test.songId;
  return match ? useApp.getState().songs[match.i]?.id ?? null : null;
}

/** Which visual a deck draws: the player's own waveform, else StruKture's analysis of its set-list song. */
export function deckVisualKey(d: DjDeck, songId: string | null): string | null {
  if (d.track.trackKey && visualFor(d.track.trackKey)) return d.track.trackKey;
  if (songId && visualFor(`song:${songId}`)) return `song:${songId}`;
  return null;
}

/**
 * Fetch what each deck can show — the player's waveform once its details are in, else its song's analysis — so DECK
 * VIEWER and the DECK· routes have it whether or not the panel is open. A fetch that found nothing waits 10 s before
 * it is asked again (a player without a waveform is not asked every snapshot).
 */
const tried = new Map<string, number>();
export function ensureDeckVisuals(decks: readonly DjDeck[], matches: Record<number, DeckMatch | null>, nowMs = Date.now()): void {
  for (const d of decks) {
    const songId = deckSongId(d, matches[d.player]);
    const want = d.track.trackKey && d.track.waveform ? d.track.trackKey : songId ? `song:${songId}` : '';
    if (!want || visualFor(want)) continue;
    if (nowMs - (tried.get(want) ?? -Infinity) < 10_000) continue;
    tried.set(want, nowMs);
    if (want === d.track.trackKey) void loadPlayerVisual(d.player, want);
    else if (songId) void loadSongVisual(songId);
  }
}

/**
 * The deck DECK· reads while FOLLOW is off, kept from one read to the next so DECK· holds a deck as FOLLOW does: in a
 * blend (both decks on air and playing) it stays with the track that was playing until that deck stops or its fader
 * closes [0.34.3] - 0.34.2 picked afresh each time and jumped to the incoming deck the moment its fader opened.
 */
let heldDeck = 0;

/** The deck a selector names: DECK SYNC's followed deck (FOLLOW's choice even while FOLLOW is off), or a player. */
export function deckForSel(sel: DeckSel): DjDeck | null {
  const { snap, following } = useDeckSync.getState();
  const decks = snap?.decks ?? [];
  if (sel !== 'f') return decks.find((d) => d.player === sel) ?? null;
  if (following) { heldDeck = following; return decks.find((d) => d.player === following) ?? null; }
  const c = normalizeDeckSync(useSettings.getState().set.deckSync);
  const d = pickDeck(decks, c.mode, followPlayer(c), heldDeck);
  heldDeck = d?.player ?? 0;
  return d;
}

/** test hook: forget the deck DECK· held */
export function resetHeldDeckForTest(): void { heldDeck = 0; }

/** Where a deck is now, as the DECK· sources read it [0.42.0: shared with BEAT GATES' deck clock]. */
export interface DeckPlayhead {
  d: DjDeck;
  /** what it draws (its waveform and grid); null = nothing yet */
  v: DeckVisual | null;
  vKey: string | null;
  /** its playhead now, run on at its pitch — AHEAD (DECK VIEWER) included while it plays */
  pos: number;
  /** the AHEAD in `pos` (s): DECK VIEWER's while it plays, else 0 */
  aheadSec: number;
  /** playing and heard (on air, or no mixer to say) */
  audible: boolean;
  /** when DECK SYNC's snapshot it reads came (performance.now() ms) */
  at: number;
  /**
   * a CDJ-3000's last jump [0.42.0] (DjJump), its packet's arrival put on the page's clock (performance.now() ms: the
   * snapshot's arrival less the packet's age) — null for a player without position packets
   */
  jump: { seq: number; fromSec: number; toSec: number; at: number } | null;
  /**
   * BEAT GATES' deck clock on it [0.42.0] — DECK· itself reads the status (above), but for a gate's opening on this clock
   * (deckSourceValOn): whether the clock plays (deckClockPlays),
   * its playhead then (a CDJ-3000's last position packet, run on at its pitch while the clock plays; AHEAD included while it
   * plays), that AHEAD, and heard (playing on air, or no mixer to say)
   */
  clock: { playing: boolean; pos: number; aheadSec: number; audible: boolean };
  /**
   * a CDJ-3000's motion [0.42.0] (DjDeck.moving): its position packets move on, since when (the page's clock), and where
   * its last one put it (track s) — null for a player without them
   */
  motion: { moving: boolean; since: number; pkt: number } | null;
}

/**
 * Whether BEAT GATES' deck clock plays a deck [0.42.0] — only the clock: DECK· reads the status. A CDJ-3000 whose position
 * packets say whether it moves (DjDeck.moving) plays as the newer of its status's last change and its packets' says: a
 * PAUSE or a PLAY its status tells at once, packets that start moving after its last PAUSED status (a PLAY not told yet),
 * packets that stand after its last PLAYING one (a CUE, a PAUSE not told yet: within one packet) — a host that tells no
 * status change (playChangeAgeMs absent), as its packets say. Never while its newest packet is a told jump's own: whether
 * the deck plays on from where it landed or stands there (a CUE) the next packet tells. Any other deck as its status says.
 */
export function deckClockPlays(d: Pick<DjDeck, 'playing' | 'precise' | 'moving' | 'motionAgeMs' | 'playChangeAgeMs' | 'jump' | 'positionAgeMs'>): boolean {
  if (!d.precise || typeof d.moving !== 'boolean') return d.playing;
  const j = d.jump;
  if (j && j.seq > 0 && j.ageMs != null && d.positionAgeMs != null && Math.abs(j.ageMs - d.positionAgeMs) < 0.5) return false;
  // the newer change wins: a smaller age (none: never, or an older host)
  const statusAge = d.playChangeAgeMs ?? Infinity, motionAge = d.motionAgeMs ?? Infinity;
  return statusAge < motionAge ? d.playing : d.moving;
}

/** The deck a selector names, its visual and its playhead now (null when DECK SYNC has no such deck). */
export function deckPlayhead(sel: DeckSel, nowMs = performance.now()): DeckPlayhead | null {
  const d = deckForSel(sel);
  if (!d) return null;
  const { snap, snapAt, matches } = useDeckSync.getState();
  const vKey = deckVisualKey(d, deckSongId(d, matches[d.player]));
  const v = (vKey ? visualFor(vKey) : null) ?? null;
  const waveAheadSec = normalizeDeckSync(useSettings.getState().set.deckSync).waveAheadMs / 1000;
  const aheadSec = d.playing ? waveAheadSec : 0;
  const pos = deckPositionNow(d, snapAt, nowMs) + aheadSec;
  const heard = !!d.mix || !snap?.mixerPresent || d.onAir;
  const audible = d.playing && heard;
  const j = d.precise ? d.jump : null;
  const jump = j && Number.isFinite(j.seq) ? { seq: j.seq, fromSec: j.fromSec, toSec: j.toSec, at: snapAt - (j.ageMs ?? 0) } : null;
  // BEAT GATES' deck clock: a CDJ-3000 whose packets say whether it moves plays as deckClockPlays says, from its last packet
  // (DECK SYNC's word runs that on only while the status says PLAYING); any other deck as DECK· reads it
  let motion: DeckPlayhead['motion'] = null;
  let clock: DeckPlayhead['clock'] = { playing: d.playing, pos, aheadSec, audible };
  if (d.precise && typeof d.moving === 'boolean') {
    const rate = 1 + (Number.isFinite(d.pitchPercent) ? d.pitchPercent : 0) / 100;
    const ageMs = Math.max(0, d.positionAgeMs ?? 0);
    motion = { moving: d.moving, since: snapAt - Math.max(0, d.motionAgeMs ?? 0), pkt: d.positionSec - (d.playing ? (ageMs / 1000) * rate : 0) };
    const playing = deckClockPlays(d);
    const ahead = playing ? waveAheadSec : 0;
    clock = { playing, pos: deckPositionNow({ ...d, positionSec: motion.pkt, playing }, snapAt - ageMs, nowMs) + ahead, aheadSec: ahead, audible: playing && heard };
  }
  return { d, v, vKey, pos, aheadSec, audible, at: snapAt, jump, clock, motion };
}

/** A DECK· source's value now (0 when the deck, its waveform or DECK SYNC is not there). */
export function deckSourceVal(key: string, nowMs = performance.now()): number {
  const p = parseDeckSource(key);
  if (!p) return 0;
  const h = deckPlayhead(p.sel, nowMs);
  if (!h || !h.v) return 0;
  return deckFeatureValue(h.v, p.feature, h.pos, h.audible);
}

/** BEAT GATES' deck clock on a deck in one frame [0.42.0]: the deck (its selector), what it draws, the clock's playhead (AHEAD included) and whether it is heard */
export interface DeckClockReading { sel: DeckSel; v: DeckVisual | null; pos: number; audible: boolean }

/**
 * A DECK· source's value as BEAT GATES' deck clock has its deck [0.42.0] — what an opening of a DECK· route on its own deck's
 * grid carries: at the clock's playhead, heard as the clock plays the deck. A CDJ-3000's clock plays from its first moving
 * position packet, while its status can tell the PLAY up to 200 ms later: read at the status (deckSourceVal), the beat the
 * PLAY opens would carry 0 and an EDGES or NOTE route would send nothing for it. null when `key` is no DECK· source of that
 * deck. Every other read of DECK· (deckSourceVal: ROUTING's stream, the meters, an ungated route) keeps to the status.
 */
export function deckSourceValOn(key: string, c: DeckClockReading): number | null {
  const p = parseDeckSource(key);
  if (!p || p.sel !== c.sel) return null;
  return deckFeatureValue(c.v, p.feature, c.pos, c.audible);
}

/**
 * A deck plays on DECK SYNC now (heard within the last two seconds): ROUTING streams for the DECK· sources [0.35.1] —
 * before, with FOLLOW off and StruKture's own transport stopped, nothing else made the routes send.
 */
export function decksPlaying(): boolean {
  return (useDeckSync.getState().snap?.decks ?? []).some((d) => d.playing && (d.seenAgeMs ?? 0) < 2000);
}

export interface DeckRouteSource { v: string; name: string; color: string; group: string }

/** ROUTING's DECK· sources: the followed deck's always, each deck DECK SYNC sees now under its own name. */
export function deckRouteSources(): DeckRouteSource[] {
  const out: DeckRouteSource[] = DECK_FEATURES.map((x) => ({ v: deckSourceKey('f', x.f), name: deckSourceName('f', x.f), color: x.color, group: 'deck waveform' }));
  for (const d of useDeckSync.getState().snap?.decks ?? [])
    for (const x of DECK_FEATURES) out.push({ v: deckSourceKey(d.player, x.f), name: deckSourceName(d.player, x.f), color: x.color, group: 'deck waveform' });
  return out;
}

// the waveforms follow the decks whether or not DECK VIEWER is open
useDeckSync.subscribe((s, p) => { if (s.snap && s.snap !== p.snap) ensureDeckVisuals(s.snap.decks ?? [], s.matches); });
