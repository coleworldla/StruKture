/**
 * KEYFRAMES' color picker [0.65.0]: a band over the lanes, there while a parameter with its COLOR STRIP on is selected.
 * It shows the selected color key — or the color at the playhead — and what a press on it writes is engine/kfColorHand's:
 * stopped, the selected color key or a new one at the playhead; playing with REC on, a take; playing with REC off, nothing.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { E, type ParameterGroup } from '@/engine/state';
import { alphaLane, hasStrip, hexToRgb, hsvToRgb, keysOfColors, liftForHue, rgbToHex, rgbToHsv, setColorKeyMode, trueColor, type ChannelValue, type ColorKey, type Hsv, type Rgb } from '@/engine/kfColor';
import { alphaShown, colorPicked, colorPickedMode, colorShown, frameColor, handOn, keyColorHere, moveColor, pressColor, releaseColor, typeColor, typedFor, useColorRec } from '@/engine/kfColorHand';
import { kfRevealParameter, kfUi, pruneKfSelection, useKfSelection } from '@/engine/drawKf';
import { deleteKeys, refreshKeyframes, useKeyframes } from '@/engine/keyframes';
import { findGroup, ownerOfTrack } from '@/engine/parameterGroups';
import { laneLocked } from '@/engine/kfGroups';
import { applyValueEntry } from '@/engine/songTime';
import { registerFrameHook } from '@/engine/tick';
import { ValueField } from '@/shell/KfEntryField';
import { log } from '@/log/log';

// ---------- when the band comes and goes ----------

/** How long after the last press on the lanes a second one may still make it a double-click (Windows' own interval). */
const QUIET_MS = 500;

/**
 * The parameter the picker is for: the selected lane's, when its strip is on. The band pushes the lanes down (and lets
 * them up again), so it never comes or goes under a hand at work on them: a drag held there, or the second click of a
 * double-click, would land on another lane. It waits for that hand to be off; asked for anywhere else it is there at once.
 */
export function usePickerGroup(kfSel: string | null): ParameterGroup | null {
  const owner = kfSel ? ownerOfTrack(kfSel)?.group : undefined;
  const want = owner && hasStrip(owner) ? owner.id : null;
  const [shown, setShown] = useState<string | null>(null);
  const lanes = useRef({ down: false, at: -Infinity });
  const [asks, setAsks] = useState(0);
  /** the band is due to come or go: only then does a release render the panel again (kfCurveLabRedraw.test.tsx counts) */
  const due = useRef(false);
  due.current = want !== shown;
  useEffect(() => {
    const on = (e: Event) => {
      const el = e.target instanceof Element ? e.target : null;
      lanes.current.down = !!el?.closest('.kf-body') && !el.closest('.kf-gbtn, [data-strip]');
      if (lanes.current.down) lanes.current.at = performance.now();
    };
    const off = (e: Event) => {
      // (caught on its way down, a text field losing the focus is a blur too: only the window's own lets go of the pointer)
      if (!lanes.current.down || (e.type === 'blur' && e.target instanceof Element)) return;
      lanes.current = { down: false, at: performance.now() };
      if (due.current) setAsks((n) => n + 1);
    };
    window.addEventListener('pointerdown', on, true);
    for (const t of ['pointerup', 'pointercancel', 'blur']) window.addEventListener(t, off, true);
    return () => {
      window.removeEventListener('pointerdown', on, true);
      for (const t of ['pointerup', 'pointercancel', 'blur']) window.removeEventListener(t, off, true);
    };
  }, []);
  useEffect(() => {
    if (want === shown) return;
    if (want && shown) { setShown(want); return; }                    // (one color to another: nothing moves)
    if (lanes.current.down) return;                                   // (its release asks again)
    const wait = lanes.current.at + QUIET_MS - performance.now();
    if (wait <= 0) { setShown(want); return; }
    const timer = setTimeout(() => setShown(want), wait);
    return () => clearTimeout(timer);
  }, [want, shown, asks]);
  const g = shown ? findGroup(want ?? shown) : undefined;
  // (its strip switched off, or the parameter gone, while the band waits to go: there is nothing left to show)
  return g && hasStrip(g) ? g : null;
}

// ---------- what it shows ----------

interface View { rgb: Rgb; hsv: Hsv; alpha: number | null; picked: ColorKey[]; how: 'blend' | 'hold' | 'mixed' | null; hand: ReturnType<typeof handOn>; moves: boolean }

const css = trueColor;
const WHITE = css([1, 1, 1]), BLACK = css([0, 0, 0]);
/** the square's two gradients and the bars', mixed in sRGB as the values are (a CSS gradient of color() mixes in Oklab) */
const HUES = `linear-gradient(to bottom in srgb, ${[0, 1, 2, 3, 4, 5, 6].map((i) => css(hsvToRgb({ h: i / 6, s: 1, v: 1 }))).join(', ')})`;
const THUMB = { borderColor: WHITE, boxShadow: `0 0 0 1px ${BLACK}` };
/** The STRIP switch's own little strip. */
export const STRIP_ICON = `linear-gradient(to right in srgb, ${css([1, 0.3, 0.55])}, ${css([1, 0.79, 0.3])}, ${css([0.43, 0.9, 0.72])}, ${css([0.49, 0.85, 1])})`;

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** What a press on the picker does now, in a line. */
function noteOf(v: View, rec: boolean, locked: boolean): string {
  if (locked) return 'LOCKED — unlock its group to edit';
  if (!E.A) return 'analyse the song first';
  if (v.hand === 'take') return 'recording at the playhead';
  if (v.moves) return rec ? 'press and drag: records at the playhead' : 'playing with REC off: a drag writes nothing';
  if (v.picked.length > 1) return `changes the ${plural(v.picked.length, 'selected color key')}`;
  return v.picked.length ? 'changes the selected color key' : 'sets a color key at the playhead';
}

export function KfColorPicker({ group, moving }: { group: ParameterGroup; moving: () => boolean }) {
  useKeyframes((s) => s.rev);
  useKfSelection((s) => s.rev);
  const rec = useColorRec((s) => s.on);
  const locked = laneLocked(group.components[0].scalarTrackId);
  /** the hue and saturation last shown: black and grey have none of their own, and the thumbs stay where they were */
  const kept = useRef<Hsv>({ h: 0, s: 0, v: 0 });
  /** the color under the hand, as picked: read back from the keys (1/1000) the thumbs would creep */
  const mine = useRef<Hsv | null>(null);
  const live = useRef({ group, moving });
  live.current = { group, moving };

  const read = useCallback((): View => {
    const { group: g, moving: m } = live.current;
    const picked = colorPicked(g);
    const rgb = colorShown(g, picked);
    const hand = handOn();
    const hsv = mine.current && (hand === 'edit' || hand === 'take') ? mine.current : rgbToHsv(rgb, kept.current);
    kept.current = hsv;
    return { rgb, hsv, alpha: alphaShown(g, picked), picked, how: colorPickedMode(g), hand, moves: m() };
  }, []);
  const [, setFrame] = useState(0);
  const v = read();
  const drawn = useRef('');
  const signature = (x: View) => `${x.rgb.join()}|${x.alpha}|${x.picked.length}|${x.how}|${x.hand}|${x.moves}`;
  drawn.current = signature(v);
  // the playhead moves under it, and a take goes on under a hand that rests: read every frame, rendered when it changed
  useEffect(() => {
    registerFrameHook('kfColorPicker', () => { frameColor(); if (signature(read()) !== drawn.current) setFrame((n) => n + 1); });
    return () => registerFrameHook('kfColorPicker', null);
  }, [read]);

  // the band has just taken its room from the lanes: the strip it keys stays in sight
  useLayoutEffect(() => { if (kfRevealParameter(live.current.group.id)) refreshKeyframes(); }, []);

  // ---------- the hand ----------
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);
  /** A press on the square or a bar: `at` turns where the pointer is (0–1 each way, kept inside) into values. */
  const hold = (e: ReactPointerEvent<HTMLElement>, at: (x: number, y: number) => number[], alpha = false) => {
    if (e.button !== 0) return;
    e.preventDefault();                                               // (no text selection, no focus taken from the lanes' keys)
    (document.activeElement as HTMLElement | null)?.blur?.();
    stop.current?.();
    const el = e.currentTarget, r = el.getBoundingClientRect();
    const unit = (n: number) => Math.max(0, Math.min(1, n));
    const values = (x: number, y: number) => at(unit((x - r.left) / Math.max(1, r.width)), unit((y - r.top) / Math.max(1, r.height)));
    if (!pressColor(group.id, values(e.clientX, e.clientY), moving, alpha, e.timeStamp)) { mine.current = null; return; }
    const move = (ev: PointerEvent) => {
      if (ev.pointerType && ev.buttons === 0) { end(); return; }      // (a release the window never saw)
      moveColor(values(ev.clientX, ev.clientY), ev.timeStamp);
      setFrame((n) => n + 1);
    };
    const end = () => {
      window.removeEventListener('pointermove', move);
      for (const t of ['pointerup', 'pointercancel', 'blur']) window.removeEventListener(t, end);
      stop.current = null;
      mine.current = null;
      releaseColor();
      setFrame((n) => n + 1);
    };
    window.addEventListener('pointermove', move);
    for (const t of ['pointerup', 'pointercancel', 'blur']) window.addEventListener(t, end);
    stop.current = end;
    try { el.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
    setFrame((n) => n + 1);
  };
  const colorOf = (c: Hsv): number[] => { mine.current = c; return hsvToRgb(c); };
  const square = (e: ReactPointerEvent<HTMLElement>) => { const h = kept.current.h; hold(e, (x, y) => colorOf({ h, s: x, v: 1 - y })); };
  const hue = (e: ReactPointerEvent<HTMLElement>) => { const from = kept.current; hold(e, (_x, y) => colorOf(liftForHue({ ...from, h: Math.min(0.9999, y) }))); };
  const alphaBar = (e: ReactPointerEvent<HTMLElement>) => { mine.current = null; hold(e, (_x, y) => [1 - y], true); };

  /** what the text being typed is for, from its first letter: a click that moves on before it is set drops it */
  const typing = useRef<string | null>(null);
  const place = () => typedFor(group, moving());
  const typed = (values: readonly ChannelValue[], alpha = false) => {
    const was = typing.current;
    typing.current = null;
    if (was !== null && was !== place()) { log('info', 'keyframes', `${label} · the typed value was for another place: not set — press Enter before you move on`); return; }
    typeColor(group.id, values, alpha);
  };
  const typingKey = (key: string) => { if (!/^(Enter|Escape|Tab|Shift|Control|Alt|Meta)$/.test(key)) typing.current ??= place(); };
  const how = v.how === 'hold' ? 'HOLD' : v.how === 'mixed' ? 'MIXED' : 'BLEND';
  const none = !v.picked.length;
  const label = group.label.trim() || 'color';

  return (
    <div className={`kf-color${locked ? ' locked' : ''}`} data-kf-color={group.id}>
      <div className="kf-color-side">
        <div className="kf-color-name">{label}</div>
        <CBtn className={`kf-rec${rec ? ' on' : ''}${v.hand === 'take' ? ' taking' : ''}`} pressed={rec} title={rec ? 'Stop recording colors' : 'Record colors while it plays'}
          help={rec
            ? 'REC is on. While the song plays or chases timecode, hold the pointer down in the picker and move it: the color is keyed at the playhead as you go, over the keys that were there, and goes out through live routes at once. Let go and the take is tidied into as few color keys as say the same — one undo step. Click to turn it off.'
            : 'Turn REC on, play the song, then hold the pointer down in the picker and move it: the color is keyed at the playhead as you go, over the keys that were there. While REC is off, a drag in the picker writes nothing to a playing song. It is always off when StruKture starts.'}
          onClick={() => { useColorRec.setState({ on: !rec }); log('info', 'keyframes', `color picker · REC ${rec ? 'off' : 'on — play, then drag in the picker'}`); }}>● REC</CBtn>
        <div className="kf-color-note">{noteOf(v, rec, locked)}</div>
      </div>
      <div className="kf-color-sv" data-help-title="Saturation and brightness" aria-label="Saturation and brightness"
        data-help={`Press or drag: saturation across, brightness up. Stopped, it changes the selected color key of ${label}, or sets one at the playhead; playing with REC on, it records. One undo step a drag; Ctrl+Z while you hold it takes the drag back.`}
        style={{ background: `linear-gradient(to top in srgb, ${BLACK}, color(srgb 0 0 0 / 0)), linear-gradient(to right in srgb, ${WHITE}, ${css(hsvToRgb({ h: v.hsv.h, s: 1, v: 1 }))})` }}
        onPointerDown={square}>
        <i className="kf-color-dot" style={{ left: `${v.hsv.s * 100}%`, top: `${(1 - v.hsv.v) * 100}%`, background: css(v.rgb), ...THUMB }} />
      </div>
      <div className="kf-color-hue" data-help-title="Hue" aria-label="Hue"
        data-help="Press or drag up and down for the hue; saturation and brightness stay. On black, white or a grey, which have no hue to turn, it gives the full color."
        style={{ background: HUES }} onPointerDown={hue}>
        <i className="kf-color-bar" style={{ top: `${v.hsv.h * 100}%`, ...THUMB }} />
      </div>
      {v.alpha !== null && (
        <div className="kf-color-alpha" data-help-title="Alpha" aria-label="Alpha"
          data-help={`Press or drag for ${alphaLane(group)?.name.trim() || 'the alpha lane'}. Alpha keeps keys of its own: they are written only when you move this bar, never by picking a color.`}
          style={{ background: `linear-gradient(to top in srgb, ${BLACK}, ${css(v.rgb)})` }} onPointerDown={alphaBar}>
          <i className="kf-color-bar" style={{ top: `${(1 - v.alpha) * 100}%`, ...THUMB }} />
        </div>
      )}
      <div className="kf-color-vals" onFocus={() => { typing.current = null; }} onChange={() => { typing.current ??= place(); }} onKeyDownCapture={(e) => typingKey(e.key)}>
        <div className="kf-color-line">
          <span className="kf-color-now" style={{ background: css(v.rgb) }} />
          <HexField value={rgbToHex(v.rgb)} onColor={(c) => typed(c)} />
        </div>
        <div className="kf-color-line">
          {(['R', 'G', 'B'] as const).map((c, i) => <ValueField key={c} label={group.components[i].label.trim().slice(0, 2) || c} value={v.rgb[i]} title={`${c}, 0–1 — on the selected color keys, else on one at the playhead`} onCommit={(en) => typed([0, 1, 2].map((ch) => (ch === i ? (x: number) => applyValueEntry(x, en) : null)))} />)}
          {v.alpha !== null && <ValueField label={group.components[3].label.trim().slice(0, 2) || 'A'} value={v.alpha} title="alpha, 0–1 — keyed on its own lane" onCommit={(en) => typed([(x) => applyValueEntry(x, en)], true)} />}
        </div>
        <div className="kf-color-line">
          <CBtn title="Key this color" help={`Set a color key at the playhead, at the color ${label} plays there — it goes on playing as it did. With a half-keyed beat selected (a hollow marker), key the channels it lacks instead. One undo step.`} onClick={() => keyColorHere(group.id)}>KEY</CBtn>
          <CBtn off={none} title={none ? 'Blend or hold' : v.how === 'hold' ? 'Blend into the next color' : 'Hold until the next color'}
            help={none ? 'Select a color key first: this switches it between blending into the next color and holding until it.' : v.how === 'hold' ? 'The selected color key holds until the next one. Click to blend into it instead. One undo step.' : 'The selected color key blends into the next one. Click to hold it until then, for a hard change. One undo step.'}
            onClick={() => { setColorKeyMode(group.id, v.picked, v.how === 'hold' ? 'blend' : 'hold'); }}>{how}</CBtn>
          <CBtn off={none || locked} className="danger" title="Delete the color key" help={none ? 'Select a color key first: this removes its red, green and blue keys.' : `Remove the ${plural(v.picked.length, 'selected color key')} — the red, green and blue keys together; alpha keeps its own. One undo step.`}
            onClick={() => { deleteKeys(keysOfColors(v.picked)); kfUi.multi = new Set(); kfUi.keySel = null; pruneKfSelection(); }}>DELETE</CBtn>
        </div>
      </div>
    </div>
  );
}

function CBtn({ className = '', off, pressed, title, help, onClick, children }: { className?: string; off?: boolean; pressed?: boolean; title: string; help: string; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className={`cbtn kf-cbtn ${className}${off ? ' off' : ''}`} aria-pressed={pressed} aria-disabled={off} data-help-title={title} data-help={help}
      onClick={(e: ReactMouseEvent<HTMLButtonElement>) => { if (e.detail > 0) e.currentTarget.blur(); if (!off) onClick(); }}>{children}</button>
  );
}

/** The color as hex: Enter sets it, and so does a click elsewhere that does not move on to another key or time; Esc puts the text back. */
function HexField({ value, onColor }: { value: string; onColor: (c: Rgb) => void }) {
  const [text, setText] = useState<string | null>(null);
  const typed = useRef<string | null>(null);                          // (Enter's own blur must see it gone before React renders again)
  const set = (t: string | null) => { typed.current = t; setText(t); };
  const commit = () => {
    const t = typed.current;
    set(null);
    if (t === null || !t.trim() || t.trim().toLowerCase() === value) return;
    const c = hexToRgb(t);
    if (c) onColor(c); else log('warn', 'keyframes', `"${t.trim()}" is not a color — type a hex one, #ff8800 or #f80`);
  };
  return (
    <label className="kfm-num kf-color-hex" data-help-title="Hex color" data-help="The color as hex. Type one (#ff8800, or #f80) and press Enter to set the selected color key, or one at the playhead. Esc puts it back.">
      <span>HEX</span>
      <input type="text" spellCheck={false} autoComplete="off" value={text ?? value} onChange={(e) => set(e.target.value)} onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); commit(); e.currentTarget.blur(); }
          else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); set(null); e.currentTarget.blur(); }
        }} />
    </label>
  );
}
