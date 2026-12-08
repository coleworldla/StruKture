import { bpmAt, secondsToBeat, validateTempoMap, type TempoRange } from './tempoMap';

/** Phase references remain valid when a range is split, shortened or moved. */
export function fitTempoAnchors(rows: TempoRange[], _dur: number): TempoRange[] {
  return rows.map((r) => ({ ...r })).sort((a, b) => a.start - b.start);
}

/** Replace only [In, Out); restore the prior tempo and beat phase after Out. */
export function mergeTempoSpan(rows: TempoRange[], replacements: TempoRange[], start: number, end: number, dur: number): TempoRange[] {
  const old = validateTempoMap(rows, dur);
  if (!Number.isFinite(start + end) || start < 0 || end > dur || start >= end) throw new Error('Choose In before Out, inside the song.');
  if (!replacements.length) throw new Error('Select at least one suggested marker.');
  if (replacements.some((r) => !Number.isFinite(r.start) || r.start < start || r.start >= end)) throw new Error('Suggested markers must be inside In/Out.');
  const timing = { beatDur: 60 / old[0].bpm, tempoMap: old };
  const activeAt = (time: number) => [...old].reverse().find((r) => r.start <= time)!;
  // A legacy range uses global cumulative phase. Express its prior bar phase as
  // an audio-time reference, extrapolated using only that range's own BPM.
  const referenceAt = (r: TempoRange, time: number) => {
    if (r.anchor !== undefined) return r.anchor;
    const phase = ((secondsToBeat(timing, time) % 4) + 4) % 4;
    const anchor = time - phase * 60 / r.bpm;
    return Math.abs(anchor) < 1e-9 ? 0 : anchor;
  };
  const next = [...old.filter((r) => r.start < start || r.start >= end), ...replacements.map((r) => ({ ...r }))];
  // Deselecting the first suggestion keeps the original In tempo until the
  // first chosen marker, including when In coincides with an existing change.
  if (!next.some((r) => r.start === start)) {
    const prior = activeAt(start);
    next.push({ start, bpm: prior.bpm, anchor: referenceAt(prior, start) });
  }
  if (end < dur && !old.some((r) => r.start === end)) {
    const prior = activeAt(end);
    next.push({ start: end, bpm: bpmAt(timing, end), anchor: referenceAt(prior, end) });
  }
  // Existing explicit references preserve phase automatically. Legacy ranges
  // after Out need references because cumulative coordinates changed inside it.
  for (const r of next) if (r.start >= end && r.anchor === undefined) r.anchor = referenceAt(r, r.start);
  return validateTempoMap(fitTempoAnchors(next, dur), dur);
}
