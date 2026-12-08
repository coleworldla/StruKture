/**
 * Inline styles in the skin [0.36.0]: the JSX runtime (skinJsx, vite.config.ts › jsxImportSource) hands every DOM element's props
 * through here, and each colour in its `style` — '#262a35', `${lane.color}14`, '1px solid #3a3f4d' — becomes its skin
 * token, var(--k-…) (var(--t-…) for `color`, the text), so a skin switch reaches it through CSS at once, with no
 * re-render. SVG's fill / stroke / stop-color attributes take no var(), so a colour there moves into the style.
 * Components' props pass untouched; so does everything before the skin is installed (the tests).
 */
import { parseColour, skinInstalled, skinVarsIn, type ColourRole } from './skin';

const mayHoldColour = (v: unknown): v is string => typeof v === 'string' && (v.includes('#') || v.includes('rgb') || v.includes('hsl'));

const SVG_PAINT: Record<string, string> = { fill: 'fill', stroke: 'stroke', stopColor: 'stopColor', floodColor: 'floodColor' };
/** the style keys that colour text */
const TEXT_KEYS = new Set(['color', 'caretColor', 'WebkitTextFillColor']);

/** A plain (grey) background, not an accent: dark text on it is not text on a lit button, so it turns with the surface. */
function onGrey(style: Record<string, unknown>): boolean {
  const bg = style.background ?? style.backgroundColor;
  const c = typeof bg === 'string' ? parseColour(bg) : null;
  return !!c && c.a >= 0.5 && Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b) < 0.12;
}

/** Text keeps the text rule (dark text stays dark, on an accent) — but dark text on a grey background turns with it. */
function roleOf(key: string, value: string, grey: boolean): ColourRole {
  if (!TEXT_KEYS.has(key)) return 'fill';
  if (!grey) return 'text';
  const c = parseColour(value);
  return c && 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b < 0.1 ? 'fill' : 'text';
}

export function skinProps(type: unknown, props: unknown): unknown {
  if (typeof type !== 'string' || !props || typeof props !== 'object' || !skinInstalled()) return props;
  const p = props as Record<string, unknown>;
  let out: Record<string, unknown> | null = null;
  const style = p.style as Record<string, unknown> | undefined;
  if (style && typeof style === 'object') {
    let next: Record<string, unknown> | null = null;
    const grey = onGrey(style);
    for (const k in style) {
      const v = style[k];
      if (mayHoldColour(v)) {
        const s = skinVarsIn(v, roleOf(k, v, grey));
        if (s !== v) { next ??= { ...style }; next[k] = s; }
      }
    }
    if (next) { out = { ...p, style: next }; }
  }
  for (const attr in SVG_PAINT) {
    const v = p[attr];
    if (mayHoldColour(v)) {
      const s = skinVarsIn(v);
      if (s !== v) {
        out ??= { ...p };
        out.style = { ...(out.style as Record<string, unknown> | undefined), [SVG_PAINT[attr]]: s };
        delete out[attr];
      }
    }
  }
  return out ?? props;
}

/** Hand the JSX runtime (skinJsx) this hook — once, at startup, after installSkin. */
export function installSkinProps(): void {
  (globalThis as { __struktureSkinProps?: typeof skinProps }).__struktureSkinProps = skinProps;
}
