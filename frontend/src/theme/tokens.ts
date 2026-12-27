/**
 * StruKture design tokens — the single source of truth for colour, type,
 * spacing, radius and shadow. Values come from design_handoff/README.md
 * ("Design Tokens"). DOM styling consumes them as CSS custom properties
 * (see applyTokens), canvas code imports the constants directly.
 */
import { skinVar } from './skin';

export const color = {
  bg: {
    deepest: '#08090b',
    body: '#0b0c0f',
    waveform: '#0d1018',
    panel: '#0e0f13',
    canvas: '#121318',
    header: '#14161c', // header / field
    selected: '#171922', // selected row
    control: '#1a1d25',
    border: '#1c1f27',
    hover: '#1e2029',
    raised: '#23262f',
    controlBorder: '#262a35',
    disabled: '#2a2e3a',
    hoverBorder: '#3a3f4d',
    waveGrey: '#3d4250',
  },
  text: {
    primary: '#e8eaf0',
    secondary: '#c6cbd8',
    tertiary: '#a8aec0',
    muted: '#8a90a0',
    hint: '#575d6d',
  },
  accent: {
    base: '#ff4d8f',
    hover: '#ff77aa',
    a14: '#ff4d8f14',
    a22: '#ff4d8f22',
    a33: '#ff4d8f33',
    a55: '#ff4d8f55',
  },
  status: {
    ok: '#6ee7b7',
    okBright: '#7cff6b',
    warn: '#ffc94d',
    error: '#f36f7c',
    info: '#7dd8ff',
    infoBright: '#4dc9ff',
  },
} as const;

/** Lane / analysis palette, in the order the spec lists it. */
export const lanePalette = [
  '#ff5c33', '#ff8a3d', '#ffc94d', '#6ee7b7', '#7dd8ff', '#e8a94e', '#b48cff', '#ff4d8f',
] as const;

/** Colours handed to lanes added beyond the defaults. */
export const extraLanePalette = ['#5b9bd5', '#6fcf97', '#9b7ed9', '#e88da3'] as const;

/** Cue-sheet department colours. */
export const deptColor = {
  video: '#7dd8ff',
  lighting: '#ffc94d',
  audio: '#6ee7b7',
  pyro: '#ff5c33',
  laser: '#b48cff',
  stage: '#ff8a3d',
  general: '#a8aec0',
  camera: '#ff6ad5',
} as const;

export const font = {
  ui: '"Manrope", system-ui, -apple-system, "Segoe UI", sans-serif',
  mono: '"Red Hat Mono", "SFMono-Regular", Consolas, monospace',
} as const;

export const type = {
  /** Panel titles: Manrope 800 10px, .12em, uppercase */
  title: { size: 10, weight: 800, tracking: '.12em' },
  label: { size: 10.5, weight: 600 },
  body: { size: 10.5, weight: 400 },
  readout: { size: 11, weight: 500 }, // Red Hat Mono
  hint: { size: 8.5, weight: 400, tracking: '.08em' }, // Red Hat Mono
  min: 8,
} as const;

export const space = { 1: 2, 2: 4, 3: 6, 4: 8, 5: 10, 6: 12, 7: 14 } as const;

export const size = {
  topBar: 40,
  panelHeader: 26,
  laneRow: 34,
  laneRowCollapsed: 12,
  divider: 4,
  playhead: 1.5,
  scrollbar: 6,
  iconButton: 19,
  drawer: 232,
  timelineLaneList: 110,
  notesLaneColumn: 110,
  kfTrackList: 132,
  curveSourceList: 92,
  settingsRail: 172,
  settingsW: 880,
  settingsH: 620,
  infoCard: 260,
  logo: 22,
} as const;

export const radius = { control: 4, card: 6, dropHint: 6, logo: 5 } as const;

export const shadow = {
  menu: '0 14px 36px #000000aa',
  midiLearn: (c: string) => `inset 3px 0 0 ${c}`,
} as const;

export const motion = { fade: '120ms' } as const;

/** Waveform colour schemes (Settings › LOOK): low, mid and high. Only the waveforms change. Settings › LOOK also offers
 * SECTIONS (engine/wavePaint.ts), which paints each section in its own colour [0.62.1]. A scheme's
 * three must be told apart at a glance: every waveform shows its lows, mids and highs by them [0.67.2]. */
export const waveformSchemes: Record<string, [number[], number[], number[]]> = {
  'Rekordbox Classic': [[40, 120, 255], [235, 170, 70], [240, 245, 255]],
  'Signal Pink': [[255, 77, 143], [255, 201, 77], [232, 234, 240]],
  Ice: [[36, 84, 214], [84, 206, 255], [244, 250, 255]],
  Heat: [[214, 32, 32], [255, 140, 40], [255, 232, 140]],
  Mono: [[120, 126, 140], [160, 166, 180], [232, 234, 240]],
  Neon: [[0, 255, 170], [255, 40, 200], [235, 255, 248]],
  Sunset: [[255, 84, 64], [255, 170, 60], [255, 236, 190]],
  Ocean: [[0, 136, 255], [0, 224, 230], [215, 248, 255]],
  Ultraviolet: [[150, 80, 255], [255, 80, 220], [242, 228, 255]],
  Gold: [[255, 176, 32], [255, 214, 90], [255, 246, 214]],
  'Fire & Ice': [[255, 72, 48], [80, 200, 255], [240, 250, 255]],
};

/** The scheme that paints each section in its own colour (engine/wavePaint.ts) [0.62.1]. */
export const SECTIONS_SCHEME = 'Sections';

/** The choices Settings › LOOK offers, SECTIONS last. */
export function waveSchemeNames(): string[] {
  return [...Object.keys(waveformSchemes), SECTIONS_SCHEME];
}

/** Flatten a nested token object into --kebab-case CSS variable pairs. */
function flatten(prefix: string, obj: Record<string, unknown>, out: [string, string][]) {
  for (const [k, v] of Object.entries(obj)) {
    const name = `${prefix}-${k.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())}`;
    if (v && typeof v === 'object' && !Array.isArray(v)) flatten(name, v as Record<string, unknown>, out);
    else if (typeof v === 'string') out.push([name, v]);
    else if (typeof v === 'number') out.push([name, `${v}px`]);
  }
}

/** Install every token as a CSS custom property on :root. Call once at startup, after installSkin: a colour is set as its
 * skin token (var(--k-…)), so --c-*, --lane-* and --dept-* follow Settings › LOOK › Skin [0.36.0]. */
export function applyTokens(root: HTMLElement = document.documentElement) {
  const pairs: [string, string][] = [];
  flatten('--c', color, pairs);
  flatten('--font', font, pairs);
  flatten('--size', size, pairs);
  flatten('--radius', radius, pairs);
  pairs.push(['--shadow-menu', shadow.menu]);
  pairs.push(['--motion-fade', motion.fade]);
  lanePalette.forEach((c, i) => pairs.push([`--lane-${i}`, c]));
  Object.entries(deptColor).forEach(([k, v]) => pairs.push([`--dept-${k}`, v]));
  const fixed = /^--(size|font|radius|motion|shadow)/;
  for (const [k, v] of pairs) root.style.setProperty(k, fixed.test(k) ? v : skinVar(v, k.startsWith('--c-text') ? 'text' : 'fill'));
}
