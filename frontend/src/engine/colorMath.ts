/**
 * Color numbers, every one 0–1 [0.65.0]: RGB, hue / saturation / brightness, hex, and a color as CSS. A leaf: it imports
 * nothing, so the canvas modules can use it while they load (the engine's modules import each other in a circle).
 */
export type Rgb = [number, number, number];
export interface Hsv { h: number; s: number; v: number }

const clamp01 = (v: number) => (v > 0 ? (v < 1 ? v : 1) : 0);
/** RGB as hue, saturation and brightness. A grey has no hue and black no saturation either: `keep` says which to show. */
export function rgbToHsv([r, g, b]: Rgb, keep?: Hsv): Hsv {
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  if (max <= 0) return { h: keep?.h ?? 0, s: keep?.s ?? 0, v: 0 };
  if (d <= 1e-9) return { h: keep?.h ?? 0, s: 0, v: max };
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: h / 6, s: d / max, v: max };
}

export function hsvToRgb({ h, s, v }: Hsv): Rgb {
  const f = (n: number) => { const k = (n + (h % 1) * 6) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
  return [f(5), f(3), f(1)];
}

/** The hue bar on black, white or a grey: there is no hue to turn, so the hue picked is shown in full. */
export function liftForHue(c: Hsv): Hsv {
  const none = c.s < 0.02 || c.v < 0.02;
  return none ? { h: c.h, s: 1, v: 1 } : c;
}

const byte = (v: number) => Math.round(clamp01(v) * 255);
export const rgbToHex = (c: Rgb): string => '#' + c.map((v) => byte(v).toString(16).padStart(2, '0')).join('');

/** `#rrggbb` or `#rgb`, with or without the #; null for anything else. */
export function hexToRgb(text: string): Rgb | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text.trim());
  if (!m) return null;
  const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as Rgb;
}

/**
 * A color as CSS and canvases take it, shown as it IS in every skin: the skins map the app's own hex and rgb() colors
 * (theme/skin.ts), and a color the song plays is not one of those.
 */
export const trueColor = (c: Rgb): string => `color(srgb ${c.map((v) => +clamp01(v).toFixed(4)).join(' ')})`;
