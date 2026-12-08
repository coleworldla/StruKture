import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { KfEasePad, EaseFields } from '@/shell/KfEasePad';
import { placePopover, usePopoverDismiss } from './EditorVisibility';
/**
 * KEYFRAMES key inspector — one strip under the editor, always there (a strip that came and went
 * would move the canvas under a press). One key: its lane, its time (BEAT / BAR.BEAT / TIME / TC as
 * TIME ▾ says) and VALUE to type, the interpolation of the segment leaving it and its bend. Several:
 * what they span, MOVE (a time or a step to move them all by) and VALUES (set, add, scale or invert
 * them all), the interpolation of the segments between them. None: what the editor's gestures are.
 * [0.24.0] Typed entry (shell/KfEntryField.tsx): every change is one undo step, an entry that changes
 * nothing takes none. It renders for a Ctrl-A of a 200k-key lane too: nothing here is quadratic or
 * spreads the selection into a call's arguments.
 */
import { useApp } from '@/store/app';
import { E, type KfPoint } from '@/engine/state';
import { invertValues, keyOrder, keysByTrack, keyStarts, INTERP_MODES, keyMode, modeTargetsFor, nudgeKeys, offsetValues, setKeyValue, setSegmentModes, sortKeepingOrder, type KeyStart } from '@/engine/kfEdit';
import { keyIdentity, kfUi, selectedKeys, useKfSelection } from '@/engine/drawKf';
import { findTrack, useKeyframes } from '@/engine/keyframes';
import { totalBeats } from '@/engine/notes';
import { kfFieldLabel, kfTimeLog } from '@/engine/kfTime';
import { applyValueEntry } from '@/engine/songTime';
import { usePrefs } from '@/persist/prefs';
import { log } from '@/log/log';
import { BendSlider, SPLINE_TITLE, splineSelection, commitKeyTime, commitKeyValue, cutsLeft, edit, keyLanes, timeFieldStep, withLinked } from '@/shell/KfMenus';
import { TimeField, timeSpan, ValueField, type TimeEntryOk, type ValueEntryOk } from '@/shell/KfEntryField';

const HINT = '← → nudge by the grid · ↑ ↓ value · 1–5 interpolation · Ctrl+↑↓ bend · right-click for more';
const r3 = (x: number) => Math.round(x * 1000) / 1000;
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/**
 * The block MOVE moves: the keys and their LINKed partners (withLinked, as the arrows take them), where each starts, and
 * the first and last of those beats — null when no lane holds any of them. moveKeysBy clamps its step by lo / hi and the
 * MOVE field stops its run of ↑ / ↓ by the same two, so the text never reads a place the block cannot take. (One pass —
 * never Math.min(...starts): a spread of 200k arguments overflows the call stack.)
 */
function moveBlock(keys: readonly KfPoint[]): { moving: KfPoint[]; starts: KeyStart[]; lo: number; hi: number } | null {
  const moving = withLinked(keys);
  const starts = keyStarts(moving);
  if (!starts.length) return null;
  let lo = Infinity, hi = -Infinity;
  for (const s of starts) { if (s.b < lo) lo = s.b; if (s.b > hi) hi = s.b; }
  return { moving, starts, lo, hi };
}

/**
 * MOVE for several keys: an absolute entry moves the first of them there, a relative one moves them by that many
 * beats — all of them, their LINKed partners too, as the arrows move them (nudgeKeys from where they are, the lanes
 * sorted keeping each cut's order), kept inside the song and said so when it had to stop them. A step that would stack
 * a third key on one beat moves nothing and says where. One undo step; none when nothing moves. The clamp is said
 * AFTER the move and only when keys moved: logged first, it claimed a move the third-on-beat refusal then took back.
 * Keys the clamp leaves where they are stay, and the log says that instead.
 */
export function moveKeysBy(keys: readonly KfPoint[], first: number, e: TimeEntryOk, text: string): void {
  const fmt = usePrefs.getState().timeFormat;
  const want = r3(e.kind === 'abs' ? r3(e.beat) - first : e.delta);
  const blk = moveBlock(keys);
  if (!blk) return;
  const { moving, starts, lo, hi } = blk;
  const lanes = keysByTrack(E.kfTracks, moving).map((x) => x.tr);
  const order = keyOrder(lanes);
  const end = totalBeats();
  const d = r3(Math.max(-lo, Math.min(end - hi, want)));
  const past = d === want ? '' : `${text} would carry them past the song's ${want < 0 ? 'start' : 'end'}`;
  if (!d) {
    if (past) log('info', 'keyframes', `the ${moving.length} keys stay — ${past}`);
    return;
  }
  let stacked = '';
  const refused = (tr: { name: string }, beat: number) => { stacked = `${kfTimeLog(beat, fmt)} of ${tr.name.trim() || 'the lane'}`; };
  const moved = edit(`moved ${plural(moving.length, 'key')} by ${d > 0 ? '+' : '−'}${Math.abs(d)} beat${Math.abs(d) === 1 ? '' : 's'}`, () => {
    const n = nudgeKeys(E.kfTracks, starts, d, 0, end, refused);
    if (n) sortKeepingOrder(lanes, order);
    return n;
  });
  if (stacked) log('info', 'keyframes', `the ${moving.length} keys stay: that step would put a third key on ${stacked} (a beat holds at most two — a cut)`);
  else if (moved && past) log('info', 'keyframes', `the keys move by ${d > 0 ? '+' : '−'}${Math.abs(d)} beat${Math.abs(d) === 1 ? '' : 's'} — ${past}`);
}

/**
 * VALUES for several keys: `=n` sets every one, `+x` / `−x` add (each clamped on its own), `*x` / `/x` scale each about
 * 0, `i` inverts each. One undo step; none when no key's value changes.
 */
export function setValuesBy(keys: readonly KfPoint[], e: ValueEntryOk, text: string): void {
  if (!keys.some((k) => applyValueEntry(k[1], e) !== k[1])) return;
  edit(`values ${text} · ${plural(keys.length, 'key')}`, () => {
    if (e.op === 'add') return offsetValues(keys, e.x);
    if (e.op === 'invert') return invertValues(keys);
    let n = 0;
    for (const k of keys) if (setKeyValue(k, applyValueEntry(k[1], e))) n++;
    return n;
  });
}

export function KfInspector() {
  useKfSelection((s) => s.rev);
  useKeyframes((s) => s.rev);
  // (the time fields and the span read the TIME format, the ↑ ↓ step the GRID and SNAP)
  const fmt = usePrefs((s) => s.timeFormat);
  usePrefs((s) => s.kfGrid);
  useApp((s) => s.kfSnap);
  const kfDraw = useApp((s) => s.kfDraw);
  const keys = selectedKeys();
  const lanes = keysByTrack(E.kfTracks, keys);

  if (!keys.length || !lanes.length) {
    return (
      <div className="kf-insp dim">
        {kfDraw
          ? '✎ DRAW — drag across a lane to draw its curve · the ruler still scrubs · D or Esc: back to editing'
          : 'no key selected · click a key · shift-drag = select · Alt-drag a curve = bend it · ✎ DRAW = pencil · right-click = menu'}
      </div>
    );
  }

  // the segments the keys 1–5 and Ctrl+↑ / Ctrl+↓ act on (kfEdit.modeTargetsFor) — the glyphs are titled as those keys and
  // do what they do: on a key of a cut, the segment LEAVING the cut (or arriving, when the cut ends the lane), never the
  // 1/1000-beat jump — on segmentStartsFor, Ease In · 4 eased the jump and nothing on screen changed, the lit glyph was
  // the jump's mode and the BEND slider bent the jump. The cuts' jumps are left alone and counted in the undo label
  const { segs, cuts } = modeTargetsFor(E.kfTracks, keys);
  const tr = lanes[0].tr;
  const where = keyLanes(segs);
  const modes = new Set(segs.map((k) => keyMode(k, where.get(k)?.tr ?? tr)));
  const shared = modes.size === 1 ? [...modes][0] : null;
  const glyphs = (
    <span className="kf-insp-glyphs" title={`the interpolation of the segment(s)${cutsLeft(cuts)}`}>
      {INTERP_MODES.map((m, i) => (
        <span key={m.mode} className={`kf-insp-g${shared === m.mode ? ' on' : ''}${segs.length ? '' : ' off'}`} title={`${m.label} · ${i + 1}`}
          onClick={() => { if (segs.length) edit(`${m.label.toLowerCase()} · ${plural(segs.length, 'segment')}${cutsLeft(cuts)}`, () => setSegmentModes(segs, m.mode)); }}>{m.glyph}</span>
      ))}
    </span>
  );
  const step = timeFieldStep();

  if (keys.length === 1) {
    const key = keys[0];
    const lane = findTrack(tr.id);
    return (
      <div className="kf-insp">
        <span className="kf-insp-lane" style={{ color: tr.color }}>{(tr.name.trim() || 'lane').toUpperCase()}</span>
        {/* keyed by the key they are typed for: text typed for one key never lands on the next one clicked */}
        <TimeField key={`b${keyIdentity(key)}`} beat={key[0]} step={step} title="the key's time"
          onCommit={(e, text) => commitKeyTime(tr, key, e, text)} />
        <ValueField key={`v${keyIdentity(key)}`} value={key[1]} title="the key's value, 0–1"
          onCommit={(e) => commitKeyValue(key, e)} />
        {glyphs}
        <button className="kf-insp-act" title={SPLINE_TITLE} onClick={() => splineSelection(keys)}>SPLINE</button>
        {lane && <BendSlider segs={segs} tr={tr} className="kf-insp-bend" />}
        <InspectorEase key={keys.map(keyIdentity).join('-')} segs={segs} tr={tr} />
        <span className="kf-insp-hint">{HINT}</span>
      </div>
    );
  }

  // (one pass each — never Math.min(...keys): a spread of 200k arguments overflows the call stack)
  let b0 = Infinity, b1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const k of keys) { if (k[0] < b0) b0 = k[0]; if (k[0] > b1) b1 = k[0]; if (k[1] < v0) v0 = k[1]; if (k[1] > v1) v1 = k[1]; }
  // typed text belongs to the selection it was typed for: another selection is another field
  const sel = `${keyIdentity(keys[0])}-${keys.length}`;
  return (
    <div className="kf-insp">
      <span className="kf-insp-lane">{keys.length} KEYS · {lanes.length} LANE{lanes.length === 1 ? '' : 'S'}</span>
      <span className="kf-insp-dim">{timeSpan(b0, b1, fmt)}</span>
      {/* ↑ / ↓ step the block as → / ← do: the run stops where its last key reaches the song's end (or its first the
          start), LINKed partners counted — read at a run's first press and kept for the run, not here (a Ctrl-A of 200k
          keys renders without it) and not at every press (a whole withLinked + keyStarts a press: 10 s on 40k LINKed keys) */}
      <TimeField key={`m${sel}`} label={`MOVE ${kfFieldLabel(fmt)}`} beat={b0} step={step}
        title="where the first of them goes, or +x / −x beats to move them all by (their LINKed partners too)"
        span={() => { const blk = moveBlock(keys); return blk && [blk.lo, blk.hi]; }}
        onCommit={(e, text) => moveKeysBy(keys, b0, e, text)} />
      <ValueField key={`v${sel}`} label="VALUES" value={[v0, v1]} title="=n sets them all, +x / −x adds, *x / /x scales, i inverts"
        onCommit={(e, text) => setValuesBy(keys, e, text)} />
      {glyphs}
      <button className="kf-insp-act" title={SPLINE_TITLE} onClick={() => splineSelection(keys)}>SPLINE</button>
      <BendSlider segs={segs} tr={tr} className="kf-insp-bend" />
      <InspectorEase key={sel} segs={segs} tr={tr} />
      <span className="kf-insp-hint">{HINT}</span>
    </div>
  );
}

function InspectorEase({ segs, tr }: { segs: KfPoint[]; tr: import('@/engine/state').KfTrack }) {
  const [anchor, setAnchor] = useState<{ left: number; top: number; bottom: number } | null>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null), menu = useRef<HTMLDivElement>(null);
  const close = () => { setAnchor(null); setPosition(null); };
  usePopoverDismiss(!!anchor, menu, button, close, () => !!kfUi.slider);
  useLayoutEffect(() => {
    if (anchor && menu.current) { const rect = menu.current.getBoundingClientRect(); setPosition(placePopover(anchor, rect.width, rect.height)); }
  }, [anchor]);
  return <><EaseFields segs={segs} tr={tr} />
    <button ref={button} className="kf-insp-act" title="EASE PAD — edit both end slopes" aria-expanded={!!anchor} onClick={() => { if (anchor) close(); else { const r = button.current!.getBoundingClientRect(); setAnchor({ left: r.left, top: r.top, bottom: r.bottom }); } }}>◲ PAD</button>
    {anchor && createPortal(<div ref={menu} className="kf-ease-popover" role="group" aria-label="Ease pad popover" style={position ?? { left: 0, top: 0, visibility: 'hidden' }}><KfEasePad segs={segs} tr={tr} compact /></div>, document.body)}
  </>;
}
