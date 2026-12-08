/**
 * KEYFRAMES typed entry [0.24.0] — the BEAT and VALUE fields of the key inspector and the right-click KEY dialog, and
 * the inspector's MOVE and VALUES for several keys. Text fields (a number input reports '' for +0.1, 33|2 or 1:02.35):
 *  - a time is written and read in the TIME ▾ format (BEATS · BAR.BEAT · SECONDS · TC, prefs.timeFormat) — a plain
 *    number means that format's number; +x / −x move by beats; bar|beat, m:ss and hh:mm:ss:ff read the same in all four
 *    (engine/songTime.ts has the grammar);
 *  - a value takes n, =n, +x, −x, *x, /x, i (invert), and n% as hundredths.
 * Enter applies and gives the focus back (so the next ↑ nudges the key, not the field). Esc restores the text and
 * stops there — the window's Esc must not also drop the selection or close the dialog. A click elsewhere applies an
 * absolute entry but DROPS a relative one (+ − * / i), saying so: a stray click must never move keys by a step.
 * ↑ / ↓ step the text being typed (a time by `step` beats, a value by 0.01; Shift ×10) — nothing is applied until Enter,
 * and a time steps from the exact position the run of presses reached, not from the rounded text it wrote: with SNAP, a
 * key steps as ← → step it — on a GRID line from stored line to stored line (a triplet GRID too, one ↑ Enter at a time),
 * off one keeping its thousandths from the line nearest it — and a run that comes back to where it began applies nothing.
 * MOVE's run steps the block as → does: it stops where the block's last key reaches the song's end (its first the start)
 * — the block read once a run, as → reads it, never at every press.
 * The text typed so far lives in a ref as well as in state: Enter commits, then blurs, and the blur (fired before React
 * renders again) must see that nothing is pending. Callers key a field by the key it edits (drawKf.keyIdentity), so
 * text typed for one key never lands on the next one clicked. The caller decides what an entry does and compares the
 * RESULT with what is there: an entry that changes nothing (+0, *1, the same value) takes no undo step.
 */
import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { E } from '@/engine/state';
import { gridSnapBeat } from '@/engine/kfSnap';
import { kfFieldLabel, kfParseTime, kfTimeCtx, kfTimeText } from '@/engine/kfTime';
import { parseValueEntry, type TimeEntry, type TimeFormat, type ValueEntry } from '@/engine/songTime';
import { log } from '@/log/log';

export type TimeEntryOk = Extract<TimeEntry, { ok: true }>;
export type ValueEntryOk = Extract<ValueEntry, { ok: true }>;

const r3 = (x: number) => Math.round(x * 1000) / 1000;
/** A run of ↑ / ↓ whose steps add up to this little is back where it began. */
const NO_STEP = 1e-9;
/** A relative step as the field writes it back: +0.5, -1.25. */
const signed = (x: number) => `${x < 0 ? '-' : '+'}${r3(Math.abs(x))}`;

/** What a plain number means in each format — the fields' titles say it. */
const PLAIN: Record<TimeFormat, string> = {
  beats: 'a plain number is a beat (130.5)',
  barbeat: 'a plain number is bar.beat.thousandths (33 · 33.2 · 33.2.500)',
  seconds: 'a plain number is seconds of the song',
  tc: 'a plain number is seconds of the song',
};
/** The width a time takes in each format (TC is the longest: 00:01:02:10). */
const TIME_W: Record<TimeFormat, number> = { beats: 56, barbeat: 64, seconds: 64, tc: 76 };

/**
 * A stretch of song time as a caption says it: 'beats 6–18' | 'bars 2.3.000–5.3.000' | '0:03.000–0:09.000' |
 * 'TC 00:00:03:00–00:00:09:00' (`sep` ' → ' for a segment's two ends). Plain beats with no song.
 */
export function timeSpan(a: number, b: number, fmt: TimeFormat, sep = '–'): string {
  if (!kfTimeCtx()) return `beats ${r3(a)}${sep}${r3(b)}`;
  const both = `${kfTimeText(a, fmt)}${sep}${kfTimeText(b, fmt)}`;
  switch (fmt) {
    case 'barbeat': return `bars ${both}`;
    case 'seconds': return both;
    case 'tc': return `TC ${both}`;
    default: return `beats ${both}`;
  }
}

/** The time grammar, for a field's title. */
export function timeGrammar(fmt: TimeFormat): string {
  return `${PLAIN[fmt]} · +x / −x move by beats · 33|2 is bar 33 beat 2 · 1:02.35 is m:ss · 00:01:02:10 is a timecode · ↑ ↓ step it (Shift ×10) · Enter applies, Esc restores`;
}
const VALUE_GRAMMAR = 'n or =n sets it · +x / −x add · *x / /x scale · i inverts · 50% is 0.5 · ↑ ↓ step it by 0.01 (Shift 0.1) · Enter applies, Esc restores';

/** The pending text, in a ref too: an Enter's own blur must see it gone before React renders again. */
function usePending() {
  const [text, setState] = useState<string | null>(null);
  const ref = useRef<string | null>(null);
  const set = (t: string | null) => { ref.current = t; setState(t); };
  return { text, ref, set };
}

/** The keys every entry field shares: Enter applies, Esc restores (and stops there), ↑ ↓ step the pending text. */
function onFieldKey(e: KeyboardEvent<HTMLInputElement>, commit: () => void, restore: () => void, step: (dir: 1 | -1, shift: boolean) => void) {
  if (e.key === 'Enter') { e.preventDefault(); commit(); e.currentTarget.blur(); return; }
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); restore(); e.currentTarget.blur(); return; }
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); step(e.key === 'ArrowUp' ? 1 : -1, e.shiftKey); }
}

function Field({ label, title, value, width, disabled, onText, onBlur, onKeyDown }: { label: ReactNode; title: string; value: string; width: number; disabled?: boolean; onText: (t: string) => void; onBlur: () => void; onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => void }) {
  return (
    <label className="kfm-num" title={title}>
      <span>{label}</span>
      <input type="text" spellCheck={false} autoComplete="off" value={value} disabled={disabled} style={{ width }}
        onChange={(e) => onText(e.target.value)} onBlur={onBlur} onKeyDown={onKeyDown} />
    </label>
  );
}

/**
 * A time: shows `beat` in the TIME format (its label BEAT / BAR.BEAT / TIME / TC unless `label` says otherwise) and
 * hands the typed entry — absolute (raw beats: the caller rounds, clamps and says so) or relative — and the text to
 * `onCommit`. Off while no song is loaded (a bar, a timecode or seconds mean nothing without one). `span`, for a field
 * that moves a block from its first key (the inspector's MOVE): the first and last beat of every key the entry moves,
 * read once a run of ↑ / ↓ (the keys cannot move before Enter) — the run stops where the block stops, not where `beat`
 * alone would.
 */
export function TimeField({ label, beat, step, onCommit, title, span }: { label?: string; beat: number; step: number; onCommit: (e: TimeEntryOk, text: string) => void; title?: string; span?: () => readonly [number, number] | null }) {
  const fmt = usePrefs((s) => s.timeFormat);
  const p = usePending();
  // The run of ↑ / ↓ being typed: the entry it started from (the field's own position, or the text typed before the
  // first press), the beats its presses add up to, what its last press wrote and the exact entry behind that. The text
  // is only as fine as the format writes it (1/1000 beat, a millisecond, a frame): read back at each press, a ⅓ step
  // drifted (60.333, 60.666, 60.999) and a TC step landed on the frame the label rounds to (60.533 for 60.5). So while
  // the text is still what the run wrote, each press is laid from the start of the run — as the arrow keys lay theirs —
  // and Enter takes the exact entry; a run whose steps add up to nothing is exactly where it began. `blk` is the `span`
  // the run read — undefined until a press needs it — kept for the rest of the run (see stepBy).
  const run = useRef<{ from: TimeEntryOk; total: number; text: string; e: TimeEntryOk; blk?: readonly [number, number] | null } | null>(null);
  const ctx = kfTimeCtx();
  const lab = label ?? kfFieldLabel(fmt);
  const shown = kfTimeText(beat, fmt);
  const end = ctx ? ctx.A.totalBeats : Infinity;
  const commit = (blur: boolean) => {
    const t = p.ref.current;
    const s = run.current;
    run.current = null;
    if (t == null) return;
    p.set(null);
    let e: TimeEntry;
    if (s && s.text === t) {
      e = s.e;                                                     // the text the run wrote: its exact entry, not the text read back
      // back at the field's own position (↑ then ↓): untouched — a key off the 1/1000 grid (TRANSFER WORK leaves them)
      // would be rounded onto it with an undo step. (Not the text: a TC or SECONDS step finer than a frame writes the
      // text shown while its exact beat is another.)
      if (e.kind === 'abs' && Math.abs(e.beat - beat) < NO_STEP) return;
    } else {
      // untouched (or typed back as shown): nothing — a SECONDS or TC label read back is only as fine as it is written
      if (!t.trim() || t.trim() === shown) return;
      e = kfParseTime(t, fmt);
    }
    if (!e.ok) { log('warn', 'keyframes', `${lab}: "${t.trim()}" — ${e.reason}`); return; }
    if (blur && e.kind === 'rel') { log('info', 'keyframes', `"${t.trim()}" not applied — Enter applies an entry that starts with + − * / or i`); return; }
    onCommit(e, t.trim());
  };
  /**
   * Where a run `total` beats from `from` lands. A relative entry adds it to its beats. An absolute one with SNAP (the
   * step is the GRID division, timeFieldStep) moves as the arrow keys move one key (useKeyboard's gridPlaced): `ref` is
   * the grid line nearest the start, T the line nearest ref + total (kfSnap.gridSnapBeat — the tempo map's own lines,
   * triplets included), and the start moves by the difference of the two lines as stored, r3(T) − r3(ref), a whole
   * number of thousandths. A start stored on a line (its 1/1000-beat rounding: 60.333 for 60⅓, 12.063 for 12 1/16)
   * lands on the stored lines — ↑ Enter ↑ Enter goes 60.667, 61, never 60.666, 60.999 — and a start off them keeps its
   * thousandths from the stored line nearest it (12.062 on 1/16 goes 12.124, 12.187; 12.2 on ⅓ goes 12.534, 12.867,
   * 13.2), so ↑ Enter and → put a key on the same beat, a run of ↑ then Enter where a run of → does — the arrows' known
   * limit near halfway between two lines included. (Judged ON a line within half a thousandth of the exact line, as the
   * arrows once were, 12.062 went to 12.125 here and to 12.124 by →.) SNAP off, or a line the tempo map puts behind the
   * step — or less than a thousandth on as stored: the plain step, whole. Kept inside the song — with a `span` (`block`
   * reads it, once a run), where the block's first and last key both stay in it; `clamped` when that stopped it.
   */
  const land = (from: TimeEntryOk, total: number, block: () => readonly [number, number] | null): { e: TimeEntryOk; clamped: boolean } => {
    if (Math.abs(total) < NO_STEP) return { e: from, clamped: false };
    if (from.kind === 'rel') return { e: { ok: true, kind: 'rel', delta: from.delta + total }, clamped: false };
    // where the place can go: the song — or, moving a block, as far as keeps its first key after the start and its last
    // before the end, as the arrows clamp a run (total within −lo … end − hi). Clamped for the field's own beat alone, a
    // block near the end kept adding steps its last key could not take: the text read places the block never reached,
    // moveKeysBy clamped the entry, and ↑ ↑ ↓ Enter landed a whole beat from where → → ← put it
    const blk = block();
    const min = blk ? beat - blk[0] : 0;
    const max = blk ? beat + (end - blk[1]) : end;
    let to = from.beat + total;
    // past the song's start or end: stopped there, before any snapping — an anchored tempo map draws no line outside the
    // song, so a snap there would land on an in-song line and hide the overshoot in the run (dead presses on the way back)
    if (to < min || to > max) return { e: { ok: true, kind: 'abs', beat: Math.max(min, Math.min(max, to)) }, clamped: true };
    if (useApp.getState().kfSnap) {
      const ref = gridSnapBeat(E.A, from.beat, step);
      const T = gridSnapBeat(E.A, ref + total, step);
      const delta = r3(T) - r3(ref);
      // (to the thousandth, where → puts the key and as it is stored: a start on the 1/1000 grid only loses the float's
      // noise, and the caller rounds an entry the same way)
      // A place that would carry a key past the song's start or end takes the plain step, as → does (gridPlaced refuses
      // it): clamped to the end instead, a key near an end off the beat went a thousandth past the song, where → put it.
      // A block's first and last key are judged where the place puts them, to the thousandth, as gridPlaced judges each
      // key — judged for the first key alone, 190.4 and 199.4 on ⅓ took 190.734 and the last key went to 199.734, past
      // an end at 199.7336
      const g = r3(from.beat + delta);
      const inSong = blk ? r3(blk[0] + (g - beat)) >= 0 && r3(blk[1] + (g - beat)) <= end : g >= 0 && g <= end;
      // (a place taken is in the song key by key: it is not clamped again — at a thousandth's rounding from an end the
      // bound itself can sit a float's noise short of it)
      if ((T - ref) * total > 0 && Math.round(delta * 1000) * total > 0 && inSong) return { e: { ok: true, kind: 'abs', beat: g }, clamped: false };
    }
    return { e: { ok: true, kind: 'abs', beat: to }, clamped: false };
  };
  const stepBy = (dir: 1 | -1, shift: boolean) => {
    const d = dir * step * (shift ? 10 : 1);
    const t = p.ref.current;
    const s = run.current;
    let from: TimeEntryOk, total = d;
    // The block the run moves (`span`) is read once a run — at the first press whose place needs it — and kept for the
    // rest of the run, as the arrows keep a run's keys and starts. Read at every press, each ↑ cost a whole withLinked +
    // keyStarts over the selection: 50–60 ms a press on a Ctrl-A of 200k keys, 10 s on a LINKed pair keyed densely
    // (40k keys), where a press had cost a millisecond — and a held ↑ queued its repeats. Nothing applies until Enter, so
    // the keys cannot move under a run; a run starts again, and reads it again, when the text is typed over, after Esc
    // or Enter. (A relative run never needs it.)
    let blk = s && s.text === t ? s.blk : undefined;
    if (s && s.text === t) { from = s.from; total = s.total + d; }
    else if (t == null || !t.trim()) from = { ok: true, kind: 'abs', beat };
    else {
      const e = kfParseTime(t, fmt);
      if (!e.ok) return;                                           // (what cannot be read is not stepped: Enter says why)
      from = e;
    }
    const { e: next, clamped } = land(from, total, () => (blk === undefined ? (blk = span?.() ?? null) : blk));
    // stopped at the song's start or end (a block: where its first or last key reaches it): the run starts again there
    // — the next press away from it moves at once, laid from the grid line nearest that stop. (So ↑ ↓ ↓ on a block whose
    // last key is less than a step from the end lands two steps below its reach — 190 and 199.2 on GRID 1 go to 188.8
    // and 198 — where → ← ← clamps the run's total and keeps its start, 189 and 198.2. One key does the same from 199.2,
    // and that single-key rule stands.)
    if (clamped) { from = next; total = 0; }
    const text = next.kind === 'rel' ? signed(next.delta) : kfTimeText(r3(next.beat), fmt);
    run.current = { from, total, text, e: next, blk };
    p.set(text);
  };
  const restore = () => { run.current = null; p.set(null); };
  return (
    <Field label={lab} value={p.text ?? shown} width={TIME_W[fmt]} disabled={!ctx}
      title={`${title ?? 'the time'} — ${timeGrammar(fmt)}`}
      onText={p.set} onBlur={() => commit(true)}
      onKeyDown={(e) => onFieldKey(e, () => commit(false), restore, stepBy)} />
  );
}

/** A value 0–1 as a field shows it: 0.620, or a range 0.200–0.800 (several keys). */
export function valueText(value: number | readonly [number, number]): string {
  if (typeof value === 'number') return value.toFixed(3);
  return value[0] === value[1] ? value[0].toFixed(3) : `${value[0].toFixed(3)}–${value[1].toFixed(3)}`;
}

/**
 * A value: shows `value` (or a range of them) and hands the typed entry — set, add, multiply, divide or invert — and
 * the text to `onCommit`; applyValueEntry clamps and rounds it for each key.
 */
export function ValueField({ label, value, onCommit, title }: { label?: string; value: number | [number, number]; onCommit: (e: ValueEntryOk, text: string) => void; title?: string }) {
  const p = usePending();
  const lab = label ?? 'VALUE';
  const shown = valueText(value);
  const one = typeof value === 'number' ? value : value[0] === value[1] ? value[0] : null;
  const commit = (blur: boolean) => {
    const t = p.ref.current;
    if (t == null) return;
    p.set(null);
    if (!t.trim() || t.trim() === shown) return;
    const e = parseValueEntry(t);
    if (!e.ok) { log('warn', 'keyframes', `${lab}: "${t.trim()}" — ${e.reason}`); return; }
    if (blur && e.relative) { log('info', 'keyframes', `"${t.trim()}" not applied — Enter applies an entry that starts with + − * / or i`); return; }
    onCommit(e, t.trim());
  };
  const stepBy = (dir: 1 | -1, shift: boolean) => {
    const d = dir * (shift ? 0.1 : 0.01);
    const set = (v: number) => r3(Math.max(0, Math.min(1, v))).toFixed(3);
    const t = p.ref.current;
    // a range of values steps as an offset (+0.01): setting them all would flatten them
    if (t == null || !t.trim()) { p.set(one == null ? signed(d) : set(one + d)); return; }
    const e = parseValueEntry(t);
    if (!e.ok) return;
    if (e.op === 'set') p.set(set(e.x + d));
    else if (e.op === 'add') p.set(signed(e.x + d));
    // (a multiplier, a divisor or an inversion has no step of its own)
  };
  return (
    <Field label={lab} value={p.text ?? shown} width={typeof value === 'number' || one != null ? 56 : 96}
      title={`${title ?? 'the value, 0–1'} — ${VALUE_GRAMMAR}`}
      onText={p.set} onBlur={() => commit(true)}
      onKeyDown={(e) => onFieldKey(e, () => commit(false), () => p.set(null), stepBy)} />
  );
}

export type SlopeEntry = { ok: true; op: 'set' | 'add'; x: number; relative: boolean };
export function parseSlopeEntry(text: string): SlopeEntry | { ok: false; reason: string } {
  const t = text.trim().replace(/−/g, '-');
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(t) || !Number.isFinite(Number(t))) return { ok: false, reason: 'enter a slope 0–3, or +x / −x to add' };
  const relative = /^[+-]/.test(t);
  return { ok: true, op: relative ? 'add' : 'set', x: relative ? Number(t) : Math.max(0, Math.min(3, Number(t))), relative };
}

export function SlopeField({ label, value, onCommit, title }: { label: string; value: number | null; onCommit: (v: SlopeEntry, text: string) => void; title?: string }) {
  const p = usePending(), shown = value == null ? '–' : value.toFixed(2);
  const commit = (blur: boolean) => {
    const t = p.ref.current; p.set(null);
    if (t == null || !t.trim() || t.trim() === shown) return;
    const e = parseSlopeEntry(t);
    if (!e.ok) { log('warn', 'keyframes', `${label}: ${e.reason}`); return; }
    if (blur && e.relative) { log('info', 'keyframes', `"${t.trim()}" not applied — Enter applies a relative slope`); return; }
    onCommit(e, t.trim());
  };
  const stepBy = (dir: 1 | -1, shift: boolean) => {
    const d = dir * (shift ? 0.25 : 0.05), t = p.ref.current;
    const e = t?.trim() ? parseSlopeEntry(t) : value == null ? { ok: true as const, op: 'add' as const, x: 0 } : { ok: true as const, op: 'set' as const, x: value };
    if (!e.ok) return;
    p.set(e.op === 'add' ? signed(e.x + d) : String(r3(Math.max(0, Math.min(3, e.x + d)))));
  };
  return <Field label={label} value={p.text ?? shown} width={40} title={`${title ?? 'the end slope, 0–3'} — +x / −x add · ↑ ↓ 0.05 (Shift 0.25) · Enter applies, Esc restores`}
    onText={p.set} onBlur={() => commit(true)} onKeyDown={e => onFieldKey(e, () => commit(false), () => p.set(null), stepBy)} />;
}
