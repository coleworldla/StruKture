/**
 * Skins [0.36.0]: DARK (StruKture as it always was), MIDDAY (a true mid grey, dark text) and LIGHT (near white, dark
 * text), per device, from Settings › LOOK.
 *
 * Every colour in the app is written once, as it looks in DARK, and a skin maps it at the edge:
 * - CSS writes `var(--k-<hex>)` (a colour's own name: #0e0f13 is --k-0e0f13), and a text colour (`color:`) `var(--t-<hex>)`;
 *   the skin sets each of those on :root;
 * - inline React styles do the same through the JSX runtime (theme/skinJsx), so their colours follow a switch at once;
 * - canvases map each colour they are handed (theme/canvasSkin) — text by the text rule — so the drawers keep their DARK
 *   colours in their code.
 *
 * The map works on a colour's brightness (its luma). Greys and dark tints move along the skin's curve, keeping their tint —
 * LIGHT and MIDDAY turn the near-black surfaces near white or mid grey and the light text near black; MIDDAY also drops
 * the greys' faint blue, so it is a plain grey. Bright, saturated accents keep their colour as fills (LIGHT darkens the
 * pale ones so they read on white). Text has its own rule: dark text stays dark — in DARK it only ever sits on an accent
 * (a lit button, a chip) — and accent-coloured text is darkened enough to read on the skin's surfaces. Translucent black
 * (shadows, scrims) stays black.
 */
import { create } from 'zustand';
import { LS } from '@/persist/local';

export type Skin = 'dark' | 'midday' | 'light';
/** a colour as a surface, a fill or a line ('fill'), or as text ('text') */
export type ColourRole = 'fill' | 'text';

export const SKINS: readonly { id: Skin; label: string; title: string }[] = [
  { id: 'dark', label: 'DARK', title: 'Near-black surfaces, light text — StruKture as it always was; for a dark venue or a booth' },
  { id: 'midday', label: 'MIDDAY', title: 'Mid-grey surfaces, dark text — between DARK and LIGHT, for a lit room or a daytime rehearsal' },
  { id: 'light', label: 'LIGHT', title: 'Near-white surfaces, dark text — for daylight, an office or a bright stage' },
];

const isSkin = (v: unknown): v is Skin => v === 'dark' || v === 'midday' || v === 'light';

function readSkin(): Skin {
  try { const v = localStorage.getItem(LS.skin); return isSkin(v) ? v : 'dark'; } catch { return 'dark'; }
}

export const useSkin = create<{ skin: Skin; rev: number }>(() => ({ skin: readSkin(), rev: 0 }));

/** The skin now. */
export const skinNow = (): Skin => useSkin.getState().skin;
/** Counts skin changes: a cache of something drawn keys on it. */
export const skinRev = (): number => useSkin.getState().rev;

// ---------- the map

/** Neutral luma in (DARK) → out, piecewise linear; the points sit on the design tokens' greys (theme/tokens.ts). */
const CURVES: Record<Exclude<Skin, 'dark'>, readonly (readonly [number, number])[]> = {
  //            black      deepest        body           panel          canvas        border        ctl border    hover border  hint           muted          tertiary      secondary     primary       white
  midday: [[0, 0.82], [0.035, 0.73], [0.047, 0.715], [0.059, 0.7], [0.074, 0.685], [0.12, 0.64], [0.163, 0.585], [0.245, 0.5], [0.362, 0.3], [0.563, 0.2], [0.68, 0.15], [0.795, 0.1], [0.917, 0.045], [1, 0.02]],
  light: [[0, 1], [0.035, 0.975], [0.047, 0.965], [0.059, 0.95], [0.074, 0.935], [0.12, 0.875], [0.163, 0.82], [0.245, 0.72], [0.362, 0.52], [0.563, 0.38], [0.68, 0.3], [0.795, 0.22], [0.917, 0.12], [1, 0.05]],
};

/** How bright an accent may be in a skin: LIGHT darkens the pale ones (fills and text), MIDDAY darkens accent text only. */
const ACCENT_MAX: Record<Exclude<Skin, 'dark'>, Record<ColourRole, number>> = {
  midday: { fill: 1, text: 0.18 },
  light: { fill: 0.38, text: 0.38 },
};

/** dark text — darker than this — stays as it is: in DARK it only ever sits on an accent */
const DARK_TEXT = 0.1;

function curve(points: readonly (readonly [number, number])[], y: number): number {
  if (y <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    const [x1, y1] = points[i];
    if (y <= x1) { const [x0, y0] = points[i - 1]; return y0 + ((y - x0) / (x1 - x0)) * (y1 - y0); }
  }
  return points[points.length - 1][1];
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** An sRGB colour (0–1, alpha 0–1) in a skin, as a fill or as text. */
export function mapRgb(r: number, g: number, b: number, a: number, skin: Skin, role: ColourRole = 'fill'): [number, number, number] {
  if (skin === 'dark') return [r, g, b];
  const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  // translucent black: a shadow or a scrim, dark in every skin
  if (a < 1 && y < 0.03) return [r, g, b];
  if (role === 'text' && y < DARK_TEXT) return [r, g, b];
  const c = Math.max(r, g, b) - Math.min(r, g, b);
  // how much of an accent it is: saturated and not dark (a dark tint is a surface, it moves with the greys)
  const w = clamp01((c - 0.15) / 0.25) * clamp01((y - 0.18) / 0.17);
  const n = curve(CURVES[skin], y);
  // MIDDAY is a plain grey: the greys' faint blue (blue ≥ green ≥ red, barely saturated) goes; a tint of any other hue stays
  if (skin === 'midday' && c < 0.1 && b >= g && g >= r) return [n, n, n];
  const target = n * (1 - w) + Math.min(y, ACCENT_MAX[skin][role]) * w;
  const d = target - y;
  return [clamp01(r + d), clamp01(g + d), clamp01(b + d)];
}

const hex2 = (v: number) => Math.round(clamp01(v) * 255).toString(16).padStart(2, '0');

/** A colour as `rrggbb` or `rrggbbaa` (alpha below 1), or null when the text is no colour this map reads. */
export function parseColour(text: string): { r: number; g: number; b: number; a: number } | null {
  const s = text.trim().toLowerCase();
  if (s[0] === '#') {
    const h = s.slice(1);
    if (!/^[0-9a-f]+$/.test(h)) return null;
    if (h.length === 3 || h.length === 4) {
      const v = [...h].map((x) => parseInt(x + x, 16) / 255);
      return { r: v[0], g: v[1], b: v[2], a: h.length === 4 ? v[3] : 1 };
    }
    if (h.length === 6 || h.length === 8) {
      const v = [0, 2, 4, 6].map((i) => (i < h.length ? parseInt(h.slice(i, i + 2), 16) / 255 : 1));
      return { r: v[0], g: v[1], b: v[2], a: v[3] };
    }
    return null;
  }
  const fn = /^(rgba?|hsla?)\(([^)]*)\)$/.exec(s);
  if (fn) {
    const parts = fn[2].split(/[\s,/]+/).filter(Boolean);
    if (parts.length < 3) return null;
    const num = (p: string, scale: number) => (p.endsWith('%') ? parseFloat(p) / 100 : parseFloat(p) / scale);
    const a = parts[3] !== undefined ? num(parts[3], 1) : 1;
    if (fn[1].startsWith('rgb')) {
      const [r, g, b] = parts.slice(0, 3).map((p) => num(p, 255));
      return [r, g, b, a].every(Number.isFinite) ? { r, g, b, a } : null;
    }
    const h = (((parseFloat(parts[0]) % 360) + 360) % 360) / 360, sat = num(parts[1], 100), l = num(parts[2], 100);
    if (![h, sat, l, a].every(Number.isFinite)) return null;
    const q = l < 0.5 ? l * (1 + sat) : l + sat - l * sat, p = 2 * l - q;
    const t = (x: number) => { x = (x + 1) % 1; return x < 1 / 6 ? p + (q - p) * 6 * x : x < 1 / 2 ? q : x < 2 / 3 ? p + (q - p) * (2 / 3 - x) * 6 : p; };
    return { r: t(h + 1 / 3), g: t(h), b: t(h - 1 / 3), a };
  }
  if (s === 'white') return { r: 1, g: 1, b: 1, a: 1 };
  if (s === 'black') return { r: 0, g: 0, b: 0, a: 1 };
  return null;
}

/** A colour's key, as its token names it: `0e0f13`, `ff4d8f14`. */
export function colourKey(text: string): string | null {
  const c = parseColour(text);
  if (!c) return null;
  return hex2(c.r) + hex2(c.g) + hex2(c.b) + (c.a < 1 ? hex2(c.a) : '');
}

const memo: Record<`${Skin}:${ColourRole}`, Map<string, string>> = {
  'dark:fill': new Map(), 'dark:text': new Map(), 'midday:fill': new Map(), 'midday:text': new Map(), 'light:fill': new Map(), 'light:text': new Map(),
};

/** Any CSS colour as it looks in a skin, as a fill or as text (a colour this map does not read passes through). */
export function skinColour(text: string, skin: Skin = skinNow(), role: ColourRole = 'fill'): string {
  if (skin === 'dark') return text;
  const m = memo[`${skin}:${role}`];
  const hit = m.get(text);
  if (hit !== undefined) return hit;
  const c = parseColour(text);
  let out = text;
  if (c) {
    const [r, g, b] = mapRgb(c.r, c.g, c.b, c.a, skin, role);
    out = '#' + hex2(r) + hex2(g) + hex2(b) + (c.a < 1 ? hex2(c.a) : '');
  }
  if (m.size > 20000) m.clear();
  m.set(text, out);
  return out;
}

const PREFIX: Record<ColourRole, string> = { fill: 'k', text: 't' };

/** A token's value in a skin: `0e0f13` → `#f2f3f7` as a fill in LIGHT. */
export const tokenValue = (key: string, skin: Skin = skinNow(), role: ColourRole = 'fill'): string => skinColour('#' + key, skin, role);

// ---------- tokens: var(--k-<hex>) for fills, var(--t-<hex>) for text

/** every token named so far, as 'k:0e0f13' / 't:e8eaf0' */
const tokens = new Set<string>();
let installed = false;

function setToken(id: string): void {
  if (typeof document === 'undefined') return;
  const [p, key] = id.split(':');
  document.documentElement.style.setProperty(`--${p}-${key}`, tokenValue(key, skinNow(), p === 't' ? 'text' : 'fill'));
}

/**
 * A colour as its skin token — `var(--k-0e0f13)`, or `var(--t-e8eaf0)` as text — defined from then on in every skin (a
 * colour this map does not read, and every colour before the skin is installed — the tests — passes through).
 */
export function skinVar(text: string, role: ColourRole = 'fill'): string {
  if (!installed) return text;
  const key = colourKey(text);
  if (!key) return text;
  const id = `${PREFIX[role]}:${key}`;
  if (!tokens.has(id)) { tokens.add(id); setToken(id); }
  return `var(--${PREFIX[role]}-${key})`;
}

const COLOUR_IN_TEXT = /(url\([^)]*\))|#[0-9a-fA-F]{3,8}\b|(?:rgba?|hsla?)\([^)]*\)/g;
const textMemo: Record<ColourRole, Map<string, string>> = { fill: new Map(), text: new Map() };

/** Every colour in a CSS value (`1px solid #262a35`, a gradient …) as its skin token. */
export function skinVarsIn(text: string, role: ColourRole = 'fill'): string {
  const m = textMemo[role];
  const hit = m.get(text);
  if (hit !== undefined) return hit;
  const out = text.replace(COLOUR_IN_TEXT, (s, url: string | undefined) => (url ? s : skinVar(s, role)));
  if (m.size > 20000) m.clear();
  m.set(text, out);
  return out;
}

/** The tokens the stylesheets name (var(--k-…), var(--t-…)), so CSS has its colours before anything asks. */
function collectStylesheetTokens(): void {
  if (typeof document === 'undefined') return;
  for (const sheet of Array.from(document.styleSheets)) {
    let rules: CSSRuleList;
    try { rules = sheet.cssRules; } catch { continue; }
    for (const rule of Array.from(rules)) for (const m of rule.cssText.matchAll(/--([kt])-([0-9a-f]{6}(?:[0-9a-f]{2})?)\b/g)) tokens.add(`${m[1]}:${m[2]}`);
  }
}

const listeners = new Set<(skin: Skin) => void>();
/** Called after every skin change (a cache of something drawn drops it). */
export function onSkinChange(fn: (skin: Skin) => void): () => void { listeners.add(fn); return () => listeners.delete(fn); }

/** Write every token for the skin now, and the page's colour scheme (scrollbars, form controls). */
export function applySkin(): void {
  if (typeof document === 'undefined') return;
  collectStylesheetTokens();
  const skin = skinNow();
  const root = document.documentElement;
  for (const id of tokens) setToken(id);
  root.dataset.skin = skin;
  root.style.colorScheme = skin === 'dark' ? 'dark' : 'light';
}

/** Install the skin at startup: the tokens, a watch for stylesheets added later (the dev server's hot reload). */
export function installSkin(): void {
  if (installed || typeof document === 'undefined') return;
  installed = true;
  applySkin();
  if (typeof MutationObserver !== 'undefined') {
    new MutationObserver((records) => {
      if (records.some((r) => Array.from(r.addedNodes).some((n) => n.nodeName === 'STYLE' || n.nodeName === 'LINK'))) {
        const before = tokens.size;
        collectStylesheetTokens();
        if (tokens.size !== before) applySkin();
      }
    }).observe(document.head, { childList: true });
  }
}

/** Is the skin installed (the app, not a test)? */
export const skinInstalled = (): boolean => installed;

/** Settings › LOOK › Skin. */
export function setSkin(skin: Skin): void {
  if (!isSkin(skin) || skin === skinNow()) return;
  try { localStorage.setItem(LS.skin, skin); } catch { /* private */ }
  useSkin.setState((s) => ({ skin, rev: s.rev + 1 }));
  applySkin();
  for (const fn of listeners) { try { fn(skin); } catch { /* the rest still hear it */ } }
}

/** Test hook. */
export function resetSkinForTest(skin: Skin = 'dark'): void {
  useSkin.setState((s) => ({ skin, rev: s.rev + 1 }));
}
