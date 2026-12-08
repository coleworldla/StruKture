/**
 * DECK VIEWER's beat bar and phrases [0.37.0]: where a deck is in its bar and its phrase, read off the track's beat grid
 * at the playhead (so it moves with the scrolling waveform, not with the network's beat packets).
 *
 * The phrases are rekordbox's own phrase analysis — Intro, Up, Down, Chorus, Verse, Bridge, Outro — which the player
 * serves with the track (PSSI). A phrase starts on a beat of the grid (counted from 1) and runs to the next one; a track
 * analysed without phrases counts 16-bar phrases from its first downbeat instead.
 */

/** A phrase's family: its colour, whatever its number (Intro 1 / Intro 2, Verse 1 … Verse 6). */
export type PhraseFamily = 'intro' | 'verse' | 'up' | 'down' | 'chorus' | 'bridge' | 'outro' | 'phrase';

export interface DeckPhrase {
  /** rekordbox's name: "Intro 1", "Up 2", "Chorus", "Verse 3" … */
  label: string;
  family: PhraseFamily;
  kind: number;
  /** the beat it starts on and the beat the next starts on (grid beats, counted from 1) */
  startBeat: number;
  endBeat: number;
  /** seconds, from the grid */
  start: number;
  end: number;
  /** where its fill-in starts (seconds), or null */
  fillAt: number | null;
}

export interface PhraseReply {
  mood?: number;
  bank?: number;
  endBeat?: number;
  list?: { beat: number; kind: number; label: string; fill?: number; beatFill?: number }[];
}

/** Phrase colours, close to rekordbox's own (a family's colour, whatever the mood). */
export const PHRASE_COLOURS: Record<PhraseFamily, string> = {
  intro: '#7dd8ff',
  verse: '#b48cff',
  up: '#ffc94d',
  down: '#5b9bd5',
  chorus: '#ff4d8f',
  bridge: '#6ee7b7',
  outro: '#8a90a0',
  phrase: '#a8aec0',
};

export function phraseFamily(label: string): PhraseFamily {
  const l = label.toLowerCase();
  for (const f of ['intro', 'verse', 'up', 'down', 'chorus', 'bridge', 'outro'] as const) if (l.startsWith(f)) return f;
  return 'phrase';
}

/** A grid beat's time (counted from 1); past the grid, run on at its last beat length. */
export function beatTime(beats: readonly number[], beat: number, durationSec: number): number {
  if (!beats.length) return 0;
  const i = Math.round(beat) - 1;
  if (i < 0) return beats[0];
  if (i < beats.length) return beats[i];
  const step = beats.length > 1 ? beats[beats.length - 1] - beats[beats.length - 2] : 0.5;
  return Math.min(durationSec || Infinity, beats[beats.length - 1] + (i - beats.length + 1) * step);
}

/** The phrases of a track, in seconds along its grid; [] when the player sent none. */
export function phrasesFrom(reply: PhraseReply | null | undefined, beats: readonly number[], durationSec: number): DeckPhrase[] {
  const list = (reply?.list ?? []).filter((p) => Number.isFinite(p.beat) && p.beat >= 1).sort((a, b) => a.beat - b.beat);
  if (!list.length || !beats.length) return [];
  const lastBeat = reply?.endBeat && reply.endBeat > list[list.length - 1].beat ? reply.endBeat : beats.length + 1;
  return list.map((p, i) => {
    const endBeat = i + 1 < list.length ? list[i + 1].beat : lastBeat;
    return {
      label: p.label || 'Phrase',
      family: phraseFamily(p.label || ''),
      kind: p.kind,
      startBeat: p.beat,
      endBeat,
      start: beatTime(beats, p.beat, durationSec),
      end: endBeat > beats.length ? durationSec || beatTime(beats, endBeat, durationSec) : beatTime(beats, endBeat, durationSec),
      fillAt: p.fill && p.beatFill ? beatTime(beats, p.beatFill, durationSec) : null,
    };
  });
}

/** The beats of the bar under `pos`, and where the playhead is among them. */
export interface BeatState {
  /** the beat under the playhead, counted from 1 along the grid (0: before the first) */
  beat: number;
  /** 1 – 4 (or the bar's length): the beat in its bar */
  beatInBar: number;
  beatsInBar: number;
  /** the bar, counted from 1 at the first downbeat (0: before it) */
  bar: number;
  /** 0 → 1 through the beat */
  phase: number;
  /** the phrase under the playhead (rekordbox's, else a 16-bar one) */
  phrase: { label: string; family: PhraseFamily; fromRekordbox: boolean } | null;
  /** the bar of the phrase (1 …) and its length in bars */
  phraseBar: number;
  phraseBars: number;
  /** beats to the next phrase, and its name */
  toNext: number;
  next: { label: string; family: PhraseFamily } | null;
  /** the phrase's fill-in is playing */
  inFill: boolean;
}

function lastAtOrBefore(xs: readonly number[], t: number): number {
  let lo = 0, hi = xs.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (xs[m] <= t) lo = m + 1; else hi = m; }
  return lo - 1;
}

/** Where `pos` is in the bar and the phrase of a track with this grid (and phrases); null without a grid. */
export function beatState(grid: { beats: readonly number[]; bars: readonly number[]; phrases?: readonly DeckPhrase[] } | null, pos: number): BeatState | null {
  if (!grid || grid.beats.length < 2 || !Number.isFinite(pos)) return null;
  const { beats, bars } = grid;
  const i = lastAtOrBefore(beats, pos);
  const beat = i + 1;
  const phase = i < 0 ? 0 : i + 1 < beats.length ? Math.min(1, (pos - beats[i]) / Math.max(1e-6, beats[i + 1] - beats[i])) : 0;
  const b = lastAtOrBefore(bars, pos);
  const barStart = b >= 0 ? lastAtOrBefore(beats, bars[b] + 1e-6) : -1;
  const nextBarBeat = b + 1 < bars.length ? lastAtOrBefore(beats, bars[b + 1] + 1e-6) : barStart + 4;
  const beatsInBar = barStart >= 0 ? Math.max(1, Math.min(16, nextBarBeat - barStart)) : 4;
  const beatInBar = barStart >= 0 && i >= barStart ? ((i - barStart) % beatsInBar) + 1 : i >= 0 ? (i % 4) + 1 : 0;
  const state: BeatState = { beat, beatInBar, beatsInBar, bar: b + 1, phase, phrase: null, phraseBar: 0, phraseBars: 0, toNext: 0, next: null, inFill: false };

  const phrases = grid.phrases ?? [];
  if (phrases.length && beat >= 1) {
    let k = -1;
    for (let j = 0; j < phrases.length; j++) if (phrases[j].startBeat <= beat) k = j; else break;
    if (k >= 0 && beat < phrases[k].endBeat) {
      const p = phrases[k];
      state.phrase = { label: p.label, family: p.family, fromRekordbox: true };
      state.phraseBar = Math.floor((beat - p.startBeat) / 4) + 1;
      state.phraseBars = Math.max(1, Math.round((p.endBeat - p.startBeat) / 4));
      state.toNext = p.endBeat - beat;
      const n = phrases[k + 1];
      state.next = n ? { label: n.label, family: n.family } : null;
      state.inFill = p.fillAt !== null && pos >= p.fillAt;
    } else if (k < 0) {
      // before the first phrase: counting down to it
      state.toNext = phrases[0].startBeat - beat;
      state.next = { label: phrases[0].label, family: phrases[0].family };
    }
    return state;
  }
  // no phrases from rekordbox: 16-bar phrases from the first downbeat
  if (state.bar >= 1) {
    const n = Math.floor((state.bar - 1) / 16);
    state.phrase = { label: `Phrase ${n + 1}`, family: 'phrase', fromRekordbox: false };
    state.phraseBar = ((state.bar - 1) % 16) + 1;
    state.phraseBars = 16;
    state.toNext = (16 - state.phraseBar) * beatsInBar + (beatsInBar - beatInBar) + 1;
    state.next = { label: `Phrase ${n + 2}`, family: 'phrase' };
  }
  return state;
}

/** Beats as bars.beats for a countdown: 9 beats → "2.1" (two bars and a beat), 4 → "1.0". */
export function barsBeats(beatsLeft: number, beatsInBar = 4): string {
  const n = Math.max(0, Math.round(beatsLeft));
  return `${Math.floor(n / beatsInBar)}.${n % beatsInBar}`;
}
