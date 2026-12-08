/**
 * Skins [0.36.0]: DARK is StruKture as it was; MIDDAY is a plain mid grey under dark text; LIGHT is near white under dark
 * text. Greys keep their order (reversed), accents keep their colour as fills, text keeps its contrast — dark text stays
 * dark (it sits on accents), accent text darkens to read on the skin's surfaces.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { color } from './tokens';
import { LS } from '@/persist/local';
import { applySkin, colourKey, installSkin, onSkinChange, parseColour, resetSkinForTest, setSkin, skinColour, skinNow, skinVar, skinVarsIn, tokenValue, useSkin, type Skin } from './skin';

const luma = (hex: string) => { const c = parseColour(hex)!; return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b; };
const lin = (v: number) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const lum = (hex: string) => { const c = parseColour(hex)!; return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b); };
const contrast = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

afterEach(() => { resetSkinForTest('dark'); try { localStorage.removeItem(LS.skin); } catch { /* none */ } });

describe('the map', () => {
  it('leaves DARK as it is', () => {
    for (const c of ['#0b0c0f', '#e8eaf0', '#ff4d8f14', 'rgba(255,255,255,.1)', 'hsl(120, 50%, 50%)']) expect(skinColour(c, 'dark')).toBe(c);
  });

  it('turns the surfaces near white in LIGHT and mid grey in MIDDAY, the text near black in both', () => {
    expect(luma(skinColour(color.bg.body, 'light'))).toBeGreaterThan(0.93);
    expect(luma(skinColour(color.text.primary, 'light', 'text'))).toBeLessThan(0.15);
    expect(luma(skinColour(color.bg.body, 'midday'))).toBeGreaterThan(0.65);
    expect(luma(skinColour(color.bg.body, 'midday'))).toBeLessThan(0.75);
    expect(luma(skinColour(color.text.primary, 'midday', 'text'))).toBeLessThan(0.08);
  });

  it('makes MIDDAY a plain grey — the greys lose their faint blue, a tint of another hue keeps it', () => {
    for (const g of [color.bg.body, color.bg.panel, color.bg.controlBorder, color.text.hint, color.text.primary]) {
      const c = parseColour(skinColour(g, 'midday'))!;
      expect(c.r).toBe(c.g);
      expect(c.g).toBe(c.b);
    }
    const pink = parseColour(skinColour('#2a1520', 'midday'))!;
    expect(pink.r).toBeGreaterThan(pink.g);
  });

  it('keeps the greys in order — reversed in MIDDAY and LIGHT — so depth still reads', () => {
    const greys = [color.bg.deepest, color.bg.body, color.bg.panel, color.bg.canvas, color.bg.control, color.bg.controlBorder, color.bg.hoverBorder, color.text.hint, color.text.muted, color.text.secondary, color.text.primary];
    const mid = greys.map((g) => luma(skinColour(g, 'midday')));
    const light = greys.map((g) => luma(skinColour(g, 'light')));
    for (let i = 1; i < greys.length; i++) { expect(mid[i]).toBeLessThan(mid[i - 1]); expect(light[i]).toBeLessThan(light[i - 1]); }
  });

  it('keeps text readable on the panels in every skin — at least as well as DARK does', () => {
    for (const skin of ['dark', 'midday', 'light'] as Skin[]) {
      const bg = skinColour(color.bg.panel, skin);
      expect(contrast(skinColour(color.text.primary, skin, 'text'), bg)).toBeGreaterThan(7);
      expect(contrast(skinColour(color.text.muted, skin, 'text'), bg)).toBeGreaterThan(4.5);
      expect(contrast(skinColour(color.text.hint, skin, 'text'), bg)).toBeGreaterThan(2.8);
    }
  });

  it('keeps an accent its colour — LIGHT darkens the pale ones to read on white', () => {
    const pink = parseColour(skinColour(color.accent.base, 'light'))!;
    expect(pink.r).toBeGreaterThan(pink.g);
    expect(pink.r).toBeGreaterThan(pink.b);
    const green = skinColour(color.status.ok, 'light');
    expect(contrast(green, skinColour(color.bg.panel, 'light'))).toBeGreaterThan(3.5);
    expect(skinColour(color.status.ok, 'midday')).toBe(color.status.ok);   // a fill keeps its colour on grey
  });

  it('keeps dark text dark (it sits on an accent) and darkens accent text to read on the surfaces', () => {
    for (const skin of ['midday', 'light'] as Skin[]) {
      expect(skinColour(color.bg.body, skin, 'text')).toBe(color.bg.body);              // a label on a lit button
      expect(contrast(color.bg.body, skinColour(color.accent.base, skin))).toBeGreaterThan(4);
      const accentText = skinColour(color.status.ok, skin, 'text');
      expect(contrast(accentText, skinColour(color.bg.panel, skin))).toBeGreaterThan(3.5);
    }
  });

  it('keeps a colour\'s alpha, and a shadow\'s black', () => {
    expect(skinColour('#ff4d8f14', 'light')).toMatch(/^#[0-9a-f]{6}14$/);
    expect(skinColour('#000000aa', 'light')).toBe('#000000aa');
    expect(skinColour('#000000aa', 'midday')).toBe('#000000aa');
    expect(luma(skinColour('#ffffff12', 'light').slice(0, 7))).toBeLessThan(0.1);   // a white overlay becomes a dark one
  });

  it('keeps a dark tint\'s tint', () => {
    const t = parseColour(skinColour('#2a1520', 'light'))!;                         // a dark pink surface → a pale pink one
    expect(t.r).toBeGreaterThan(t.g);
    expect(0.2126 * t.r + 0.7152 * t.g + 0.0722 * t.b).toBeGreaterThan(0.8);
  });
});

describe('colours as text', () => {
  it('reads hex, rgb(), hsl() and two names', () => {
    expect(parseColour('#abc')).toEqual({ r: 0xaa / 255, g: 0xbb / 255, b: 0xcc / 255, a: 1 });
    expect(parseColour('#ff4d8f80')?.a).toBeCloseTo(0x80 / 255, 6);
    expect(parseColour('rgba(255, 77, 143, 0.5)')).toEqual({ r: 1, g: 77 / 255, b: 143 / 255, a: 0.5 });
    expect(parseColour('rgb(255 0 0 / 50%)')).toEqual({ r: 1, g: 0, b: 0, a: 0.5 });
    const h = parseColour('hsl(0, 100%, 50%)')!;
    expect([h.r, h.g, h.b]).toEqual([1, 0, 0]);
    expect(parseColour('white')).toEqual({ r: 1, g: 1, b: 1, a: 1 });
    for (const bad of ['', 'transparent', 'url(#a)', '#12', 'var(--x)']) expect(parseColour(bad)).toBeNull();
  });

  it('names a colour by its hex — 6 digits, 8 with alpha', () => {
    expect(colourKey('#FFF')).toBe('ffffff');
    expect(colourKey('#ff4d8fff')).toBe('ff4d8f');
    expect(colourKey('rgba(255,77,143,0.08)')).toBe('ff4d8f14');
    expect(colourKey('nonsense')).toBeNull();
  });
});

describe('the tokens', () => {
  it('pass colours through until the skin is installed (the tests), then name them var(--k-…)', () => {
    expect(skinVar('#262a35')).toBe('#262a35');
    installSkin();
    expect(skinVar('#262a35')).toBe('var(--k-262a35)');
    expect(skinVar('transparent')).toBe('transparent');
    expect(skinVarsIn('1px solid #262a35')).toBe('1px solid var(--k-262a35)');
    expect(skinVarsIn('linear-gradient(#000, rgba(255,77,143,.5))')).toBe('linear-gradient(var(--k-000000), var(--k-ff4d8f80))');
    expect(skinVarsIn('url(#grad)')).toBe('url(#grad)');
    expect(skinVar('#e8eaf0', 'text')).toBe('var(--t-e8eaf0)');
    expect(skinVarsIn('#0b0c0f', 'text')).toBe('var(--t-0b0c0f)');
  });

  it('set every token on :root for the skin, follow a switch, remember it and say so', () => {
    installSkin();
    skinVar('#0b0c0f');
    skinVar('#0b0c0f', 'text');
    const heard: Skin[] = [];
    const off = onSkinChange((s) => heard.push(s));
    const root = document.documentElement;
    expect(root.style.getPropertyValue('--k-0b0c0f')).toBe('#0b0c0f');
    setSkin('light');
    expect(skinNow()).toBe('light');
    expect(root.dataset.skin).toBe('light');
    expect(root.style.getPropertyValue('--k-0b0c0f')).toBe(tokenValue('0b0c0f', 'light'));
    expect(root.style.getPropertyValue('--t-0b0c0f')).toBe('#0b0c0f');              // dark text stays dark
    expect(root.style.colorScheme).toBe('light');
    expect(localStorage.getItem(LS.skin)).toBe('light');
    const rev = useSkin.getState().rev;
    setSkin('light');                                                               // no change: nothing happens
    expect(useSkin.getState().rev).toBe(rev);
    setSkin('midday');
    expect(heard).toEqual(['light', 'midday']);
    off();
    setSkin('dark');
    applySkin();
    expect(root.style.getPropertyValue('--k-0b0c0f')).toBe('#0b0c0f');
    expect(heard).toEqual(['light', 'midday']);
  });
});
