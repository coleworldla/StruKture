/**
 * The COLOR STRIP on the KEYFRAMES canvas [0.65.0]: a parameter's header drawn as the color it plays, a swatch on every
 * color key (kfColor: the R, G and B keys on one beat). Where the swatches sit, which one a point is on, and the drawing
 * — for drawKf, which hands over its row and its view; nothing here reads the canvas or the selection for itself.
 */
import type { KfPoint, ParameterGroup } from './state';
import { CUT_UNIT_BEATS } from './kfEdit';
import { colorAt, colorKeyMode, colorKeys, colorLanes, stripPixels, type ColorKey } from './kfColor';
// (a leaf: read while this module loads, when kfColor may not have run yet)
import { trueColor } from './colorMath';

/** The strip's part of the view: how wide it is, the beats it shows, and where a beat falls. */
export interface StripView { w: number; from: number; to: number; b2x: (beat: number) => number; x2b: (x: number) => number }

/** A swatch, in canvas px: its middle, and the line its key's beat is on. `side`: −1 / 1 the two sides of a cut, 0 alone. */
export interface Swatch { key: ColorKey; x: number; line: number; side: -1 | 0 | 1 }

/** Half a swatch, and how far from its middle a press still takes it. */
export const SWATCH_R = 7;
const SWATCH_HIT = 10;
/** One color key to this many px at most: closer than that they are neither drawn nor picked (the hover says to zoom in). */
const SWATCH_MIN_PX = 3;

/** Top and bottom of the swatches in a strip row. */
export const swatchBand = (top: number, h: number): [number, number] => [top + h - 6 - 2 * SWATCH_R, top + h - 6];

/** The swatches on screen, in order; null when there are too many to tell apart. */
export function swatchesIn(g: ParameterGroup, v: StripView): Swatch[] | null {
  const pad = Math.abs(v.x2b(2 * SWATCH_R + 2) - v.x2b(0));
  const lo = v.from - pad, hi = v.to + pad;
  for (const tr of colorLanes(g)) if (countBetween(tr.keys, lo, hi) > v.w / SWATCH_MIN_PX) return null;
  const keys = colorKeys(g, lo, hi);
  const out: Swatch[] = [];
  for (let i = 0; i < keys.length; i++) {
    const pair = i + 1 < keys.length && keys[i + 1].beat - keys[i].beat < CUT_UNIT_BEATS;
    const line = v.b2x(keys[i].beat);
    // a key right at an edge of the view (beat 0, the song's end) is shown whole, its line where it is
    const room = pair ? 2 * SWATCH_R + 2 : SWATCH_R + 1;
    const at = line >= -0.5 && line <= v.w + 0.5 ? Math.max(room, Math.min(v.w - room, line)) : line;
    if (!pair) { out.push({ key: keys[i], x: at, line, side: 0 }); continue; }
    out.push({ key: keys[i], x: at - SWATCH_R - 1, line, side: -1 }, { key: keys[i + 1], x: at + SWATCH_R + 1, line: v.b2x(keys[i + 1].beat), side: 1 });
    i++;
  }
  return out;
}

function countBetween(keys: readonly KfPoint[], lo: number, hi: number): number {
  const at = (b: number) => { let i = 0, j = keys.length; while (i < j) { const m = (i + j) >> 1; if (keys[m][0] < b) i = m + 1; else j = m; } return i; };
  return at(hi) - at(lo);
}

/** The swatch a point across the strip takes: the nearest within reach. */
export function swatchAt(swatches: readonly Swatch[], px: number): Swatch | null {
  let best: Swatch | null = null;
  for (const s of swatches) if (Math.abs(s.x - px) <= SWATCH_HIT && (!best || Math.abs(s.x - px) < Math.abs(best.x - px))) best = s;
  return best;
}

const WHITE = trueColor([1, 1, 1]), BLACK = trueColor([0, 0, 0]), PICKED = trueColor([1, 0.79, 0.3]);

/** One px high and as wide as the lanes: the strip's colors as bytes, so no skin maps them and a frame costs a blit. */
let line: HTMLCanvasElement | null = null;

/** The band of color a parameter plays across the view. */
export function drawStripBand(x: CanvasRenderingContext2D, g: ParameterGroup, top: number, h: number, v: StripView): void {
  const w = Math.max(1, Math.round(v.w));
  line ??= document.createElement('canvas');
  if (line.width !== w || line.height !== 1) { line.width = w; line.height = 1; }
  const c = line.getContext('2d');
  if (!c) return;
  const px = c.createImageData(w, 1);
  if (!px) return;                                                    // (a canvas that only records)
  px.data.set(stripPixels(g, w, (i) => v.x2b(i + 0.5)));
  c.putImageData(px, 0, 0);
  const smooth = x.imageSmoothingEnabled;
  x.imageSmoothingEnabled = false;                                    // (a cut is a straight edge)
  x.drawImage(line, 0, 0, w, 1, 0, top, v.w, h);
  x.imageSmoothingEnabled = smooth;
}

/** Which of these swatches is selected: every key it has on the lanes is. */
export const swatchPicked = (s: Swatch, picked: (k: KfPoint) => boolean) => s.key.keys.every((k) => !k || picked(k));

/**
 * A swatch: the line of its beat down the strip, then the color — hollow where only some channels have a key there — with
 * a small bar after it while it HOLDs. Outlined dark and light, so it reads on any color; yellow when selected.
 */
export function drawSwatch(x: CanvasRenderingContext2D, g: ParameterGroup, s: Swatch, top: number, h: number, picked: boolean, hover: boolean): void {
  const [y0, y1] = swatchBand(top, h);
  const r = SWATCH_R + (hover ? 1 : 0), cy = (y0 + y1) / 2;
  x.save();
  if (s.side !== 1) {
    x.globalAlpha = 0.6; x.fillStyle = BLACK; x.fillRect(Math.round(s.line) - 1, top, 1, h);
    x.fillStyle = WHITE; x.globalAlpha = 0.5; x.fillRect(Math.round(s.line), top, 1, h);
    x.globalAlpha = 1;
  }
  const size = s.key.full ? r : r - 2;
  if (s.key.full) { x.fillStyle = trueColor(s.key.rgb); x.fillRect(s.x - size, cy - size, size * 2, size * 2); }
  x.strokeStyle = BLACK; x.lineWidth = picked || hover ? 5 : 3.5; x.globalAlpha = 0.6; x.strokeRect(s.x - size, cy - size, size * 2, size * 2);
  x.globalAlpha = 1;
  if (!s.key.full) x.setLineDash([3, 2]);
  x.strokeStyle = picked ? PICKED : WHITE; x.lineWidth = picked ? 3 : hover ? 2.5 : 1.5; x.strokeRect(s.x - size, cy - size, size * 2, size * 2);
  x.setLineDash([]);
  if (s.side !== -1 && colorKeyMode(g, s.key) === 'hold') {
    x.fillStyle = BLACK; x.globalAlpha = 0.6; x.fillRect(s.x + size + 2, cy - 2, 11, 4);
    x.fillStyle = WHITE; x.globalAlpha = 1; x.fillRect(s.x + size + 3, cy - 1, 9, 2);
  }
  x.restore();
}

/** The color key a double-click would add: dashed, in the color playing there. */
export function drawSwatchGhost(x: CanvasRenderingContext2D, g: ParameterGroup, beat: number, top: number, h: number, v: StripView): void {
  const [y0, y1] = swatchBand(top, h);
  const cx = v.b2x(beat), cy = (y0 + y1) / 2;
  x.save();
  x.fillStyle = trueColor(colorAt(g, beat)); x.fillRect(cx - SWATCH_R, cy - SWATCH_R, SWATCH_R * 2, SWATCH_R * 2);
  x.strokeStyle = BLACK; x.globalAlpha = 0.6; x.lineWidth = 3.5; x.strokeRect(cx - SWATCH_R, cy - SWATCH_R, SWATCH_R * 2, SWATCH_R * 2);
  x.strokeStyle = WHITE; x.globalAlpha = 1; x.lineWidth = 1.5; x.setLineDash([3, 3]); x.strokeRect(cx - SWATCH_R, cy - SWATCH_R, SWATCH_R * 2, SWATCH_R * 2);
  x.restore();
}
