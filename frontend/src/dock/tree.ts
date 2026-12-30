/**
 * Split-dock tree — pure data + pure operations.
 *
 * Tree format (from the handoff): `{t:'s', d:'row'|'col', sz:[a,b,…], ch:[…]}`
 * for a split, `{t:'p', p:panelKey}` for a leaf. Sizes are percentages of the
 * parent along `d`. Layout is resolved to absolute percentage rects
 * (`walkLayout`) exactly as the prototype does; dividers are separate strips
 * centred on the split lines.
 *
 * Every operation returns new objects; nothing here mutates its input, so the
 * store can treat trees as immutable values.
 */

export type PanelKey =
  | 'timeline' | 'waveform' | 'notes' | 'curves' | 'keyframes' | 'stems' | 'analysis'
  | 'midi' | 'routing' | 'realtime' | 'live' | 'timecode' | 'perform' | 'cuesheet' | 'log' | 'generator' | 'moods' | 'lyrics' | 'settracker' | 'resolume' | 'resolumeBrowser' | 'resolumeTimeline' | 'ndi' | 'lightact' | 'library' | 'decksync' | 'deckviewer' | 'deckhistory' | 'guide' | 'notch' | 'unreal' | 'blender' | 'essentia' | 'showcheck' | 'cuecaller' | 'cuelanes' | 'disguise' | 'touchdesigner' | 'shotz' | 'stagedesign';

export const PANEL_NAMES: Record<PanelKey, string> = {
  timeline: 'TIMELINE', waveform: 'WAVEFORM', notes: 'SIGNAL NOTES', curves: 'CURVE LAB',
  keyframes: 'KEYFRAMES', stems: 'STEMS', analysis: 'ANALYSIS', midi: 'MIDI', routing: 'ROUTING',
  realtime: 'REALTIME', live: 'LIVE ANALYSIS', timecode: 'TIMECODE', perform: 'PERFORM', cuesheet: 'CUE SHEET', log: 'LOG',
  generator: 'GENERATOR', moods: 'MOODS', lyrics: 'LYRICS', settracker: 'SET TRACKER',
  // key kept from 0.17.35 (the RESOLUME panel) so saved layouts keep the panel; 0.17.36 merged it into OSC COMMANDS
  resolume: 'OSC COMMANDS',
  resolumeBrowser: 'RESOLUME BROWSER',
  resolumeTimeline: 'RESOLUME TIMELINE',
  ndi: 'NDI VIEWER',
  lightact: 'LIGHTACT BRIDGE',
  library: 'MOVE LIBRARY',
  decksync: 'DECK SYNC',
  deckviewer: 'DECK VIEWER',
  deckhistory: 'DECK HISTORY',
  guide: 'USER GUIDE',
  notch: 'NOTCH BRIDGE',
  // UNREAL BRIDGE [0.41.0]: Unreal Engine on this or another computer follows the lanes
  unreal: 'UNREAL BRIDGE',
  // BLENDER BRIDGE [0.72.0]: Blender on this or another computer follows the lanes
  blender: 'BLENDER BRIDGE',
  essentia: 'ESSENTIA',
  showcheck: 'SHOW CHECK',
  // CUE CALLER [0.45.0]: the active song's cues called — STANDBY, the countdown, GO
  cuecaller: 'CUE CALLER',
  // CUE LANES [0.59.0]: the song's cues as a lane a cue type — keys drop them, drags move and stretch them
  cuelanes: 'CUE LANES',
  // DISGUISE BRIDGE [0.50.0]: disguise Designer follows the lanes live and takes them baked as its own keys
  disguise: 'DISGUISE BRIDGE',
  // TOUCHDESIGNER BRIDGE: StruKture's lanes baked as scenes of the Strukture Timeline component, played from timecode
  touchdesigner: 'TOUCHDESIGNER BRIDGE',
  shotz: 'SHOTZ',
  // STAGE DESIGN: EZY Stage Design's fixture groups follow lanes; its finished DMX plays from here
  stagedesign: 'STAGE DESIGN',
};

export const PANEL_KEYS = Object.keys(PANEL_NAMES) as PanelKey[];

export type LeafNode = { t: 'p'; p: PanelKey };
export type SplitNode = { t: 's'; d: 'row' | 'col'; sz: number[]; ch: DockNode[] };
export type DockNode = LeafNode | SplitNode;
export type DockTree = DockNode | null;

export type Zone = 'left' | 'right' | 'top' | 'bottom' | 'center';

export interface Rect { l: number; t: number; w: number; h: number }

/** A divider between `ch[idx]` and `ch[idx+1]` of the split at `path`. */
export interface Divider {
  dir: 'row' | 'col';
  path: number[];
  idx: number;
  /** percentage position of the split line */
  x: number;
  y: number;
  /** percentage length of the strip */
  len: number;
  /** percentage extent of the parent along `dir` (for px → % conversion) */
  extent: number;
}

export interface LayoutInfo {
  rects: Partial<Record<PanelKey, Rect>>;
  divs: Divider[];
}

export interface FloatRect { x: number; y: number; w: number; h: number; z: number }
export type Floats = Partial<Record<PanelKey, FloatRect>>;

/** Factory layout presets (dock trees) — verbatim from the prototype. */
export const PRESETS: Record<string, DockNode> = {
  STUDIO: { t: 's', d: 'col', sz: [38, 62], ch: [{ t: 'p', p: 'timeline' }, { t: 's', d: 'row', sz: [55, 45], ch: [{ t: 'p', p: 'notes' }, { t: 'p', p: 'curves' }] }] },
  ANALYZE: { t: 's', d: 'col', sz: [36, 64], ch: [{ t: 'p', p: 'timeline' }, { t: 's', d: 'row', sz: [58, 42], ch: [{ t: 'p', p: 'analysis' }, { t: 's', d: 'col', sz: [50, 50], ch: [{ t: 'p', p: 'stems' }, { t: 'p', p: 'midi' }] }] }] },
  REALTIME: { t: 's', d: 'row', sz: [58, 42], ch: [{ t: 's', d: 'col', sz: [60, 40], ch: [{ t: 'p', p: 'live' }, { t: 'p', p: 'realtime' }] }, { t: 's', d: 'col', sz: [55, 45], ch: [{ t: 'p', p: 'routing' }, { t: 'p', p: 'timecode' }] }] },
  PERFORM: { t: 's', d: 'row', sz: [58, 42], ch: [{ t: 'p', p: 'perform' }, { t: 's', d: 'col', sz: [58, 42], ch: [{ t: 'p', p: 'settracker' }, { t: 'p', p: 'timecode' }] }] },
  KEYFRAMES: { t: 's', d: 'col', sz: [32, 68], ch: [{ t: 'p', p: 'timeline' }, { t: 's', d: 'row', sz: [60, 40], ch: [{ t: 'p', p: 'keyframes' }, { t: 's', d: 'col', sz: [56, 44], ch: [{ t: 'p', p: 'generator' }, { t: 'p', p: 'moods' }] }] }] },
  // [0.59.0] CUES: lay cues out and call them — CUE LANES over CUE SHEET and CUE CALLER, the TIMELINE on top
  CUES: { t: 's', d: 'col', sz: [28, 72], ch: [{ t: 'p', p: 'timeline' }, { t: 's', d: 'col', sz: [50, 50], ch: [{ t: 'p', p: 'cuelanes' }, { t: 's', d: 'row', sz: [58, 42], ch: [{ t: 'p', p: 'cuesheet' }, { t: 'p', p: 'cuecaller' }] }] }] },
  // [0.59.0] DJ: a DJ set at a glance — the decks with their show clocks, the set list against them, the timecode going out, the cues
  DJ: { t: 's', d: 'row', sz: [60, 40], ch: [{ t: 'p', p: 'deckviewer' }, { t: 's', d: 'col', sz: [36, 64], ch: [{ t: 'p', p: 'settracker' }, { t: 's', d: 'col', sz: [48, 52], ch: [{ t: 'p', p: 'timecode' }, { t: 'p', p: 'cuecaller' }] }] }] },
};

export const PRESET_ORDER = ['STUDIO', 'ANALYZE', 'KEYFRAMES', 'CUES', 'REALTIME', 'PERFORM', 'DJ'] as const;

export const MIN_SPLIT_PCT = 12;
export const FLOAT_MIN_W = 280;
export const FLOAT_MIN_H = 170;

export function clone<T>(o: T): T {
  return JSON.parse(JSON.stringify(o)) as T;
}

/** Round percentages to 1e-4 so float noise (100 × 0.62 = 62.00000000000001) never reaches CSS or tests. */
const r4 = (v: number) => Math.round(v * 1e4) / 1e4;

export function walkLayout(node: DockTree, rect: Rect, out: LayoutInfo, path: number[] = []): void {
  if (!node) return;
  if (node.t === 'p') { out.rects[node.p] = rect; return; }
  let off = 0;
  node.ch.forEach((ch, i) => {
    const frac = node.sz[i] / 100;
    const r: Rect = node.d === 'row'
      ? { l: r4(rect.l + rect.w * off), t: rect.t, w: r4(rect.w * frac), h: rect.h }
      : { l: rect.l, t: r4(rect.t + rect.h * off), w: rect.w, h: r4(rect.h * frac) };
    walkLayout(ch, r, out, [...path, i]);
    off += frac;
    if (i < node.ch.length - 1) {
      out.divs.push(node.d === 'row'
        ? { dir: 'row', path, idx: i, x: r4(rect.l + rect.w * off), y: rect.t, len: rect.h, extent: rect.w }
        : { dir: 'col', path, idx: i, x: rect.l, y: r4(rect.t + rect.h * off), len: rect.w, extent: rect.h });
    }
  });
}

export function layoutInfo(tree: DockTree): LayoutInfo {
  const out: LayoutInfo = { rects: {}, divs: [] };
  if (tree) walkLayout(tree, { l: 0, t: 0, w: 100, h: 100 }, out);
  return out;
}

export function removePanel(node: DockTree, p: PanelKey): DockTree {
  if (!node) return null;
  if (node.t === 'p') return node.p === p ? null : node;
  const ch: DockNode[] = [];
  const sz: number[] = [];
  node.ch.forEach((c, i) => {
    const r = removePanel(c, p);
    if (r) { ch.push(r); sz.push(node.sz[i]); }
  });
  if (ch.length === 0) return null;
  if (ch.length === 1) return ch[0];
  const tot = sz.reduce((a, b) => a + b, 0);
  return { ...node, ch, sz: sz.map((s) => (s / tot) * 100) };
}

export function hasPanel(node: DockTree, p: PanelKey): boolean {
  if (!node) return false;
  if (node.t === 'p') return node.p === p;
  return node.ch.some((c) => hasPanel(c, p));
}

export function panelsIn(node: DockTree, acc: PanelKey[] = []): PanelKey[] {
  if (!node) return acc;
  if (node.t === 'p') { acc.push(node.p); return acc; }
  node.ch.forEach((c) => panelsIn(c, acc));
  return acc;
}

export function replaceNode(node: DockTree, targetP: PanelKey, maker: (leaf: LeafNode) => DockNode): DockTree {
  if (!node) return null;
  if (node.t === 'p') return node.p === targetP ? maker(node) : node;
  return { ...node, ch: node.ch.map((c) => replaceNode(c, targetP, maker) as DockNode) };
}

function swapLeaves(node: DockTree, a: PanelKey, b: PanelKey): DockTree {
  if (!node) return node;
  if (node.t === 'p') {
    if (node.p === a) return { t: 'p', p: b };
    if (node.p === b) return { t: 'p', p: a };
    return node;
  }
  return { ...node, ch: node.ch.map((c) => swapLeaves(c, a, b) as DockNode) };
}

/** Get the split node at `path` (array of child indices from the root). */
export function nodeAt(tree: DockTree, path: number[]): DockNode | null {
  let n: DockNode | null = tree;
  for (const i of path) {
    if (!n || n.t !== 's') return null;
    n = n.ch[i] ?? null;
  }
  return n;
}

/** Return a new tree with the sizes of the split at `path` replaced. */
export function setSplitSizes(tree: DockTree, path: number[], sz: number[]): DockTree {
  if (!tree) return tree;
  if (path.length === 0) return tree.t === 's' ? { ...tree, sz: [...sz] } : tree;
  if (tree.t !== 's') return tree;
  const [head, ...rest] = path;
  return { ...tree, ch: tree.ch.map((c, i) => (i === head ? (setSplitSizes(c, rest, sz) as DockNode) : c)) };
}

/**
 * Divider drag: `dSz` is the pointer delta expressed in percent of the parent
 * extent. Both neighbours keep ≥ MIN_SPLIT_PCT, their sum is preserved.
 */
export function resizeSplit(tree: DockTree, div: Pick<Divider, 'path' | 'idx'>, a0: number, b0: number, dSz: number): DockTree {
  const node = nodeAt(tree, div.path);
  if (!node || node.t !== 's') return tree;
  const tot = a0 + b0;
  const a = Math.max(MIN_SPLIT_PCT, Math.min(tot - MIN_SPLIT_PCT, a0 + dSz));
  const sz = [...node.sz];
  sz[div.idx] = a;
  sz[div.idx + 1] = tot - a;
  return setSplitSizes(tree, div.path, sz);
}

export interface DockState {
  layout: DockTree;
  floats: Floats;
  maxPanel: PanelKey | null;
  zTop: number;
}

function withoutFloat(floats: Floats, key: PanelKey): Floats {
  const next = { ...floats };
  delete next[key];
  return next;
}

/** Drop `from` onto panel `target` at `zone` — prototype `dockPanel`. */
export function dockPanel(state: DockState, from: PanelKey, target: PanelKey, zone: Zone): DockState {
  if (from === target) return state;
  let { layout, floats, zTop } = state;
  const targetFloat = floats[target];
  if (targetFloat) {
    // dropping onto a floating panel: `from` becomes a float cascaded from it
    layout = removePanel(layout, from);
    floats = withoutFloat(floats, from);
    zTop += 1;
    floats = { ...floats, [from]: { x: targetFloat.x + 26, y: targetFloat.y + 26, w: targetFloat.w, h: targetFloat.h, z: zTop } };
    return { layout, floats, maxPanel: state.maxPanel, zTop };
  }
  const fOld = floats[from];
  const wasFloat = !!fOld;
  floats = withoutFloat(floats, from);
  if (zone === 'center') {
    if (!wasFloat && hasPanel(layout, from)) {
      layout = swapLeaves(layout, from, target);
    } else {
      if (wasFloat && fOld && hasPanel(layout, target)) {
        zTop += 1;
        floats = { ...floats, [target]: { x: fOld.x, y: fOld.y, w: fOld.w, h: fOld.h, z: zTop } };
      }
      layout = replaceNode(layout, target, () => ({ t: 'p', p: from }));
    }
  } else {
    layout = removePanel(layout, from);
    const pNode: LeafNode = { t: 'p', p: from };
    const mk = (tNode: DockNode): DockNode => {
      const d = zone === 'left' || zone === 'right' ? 'row' : 'col';
      const first = zone === 'left' || zone === 'top';
      return { t: 's', d, sz: [50, 50], ch: first ? [pNode, tNode] : [tNode, pNode] };
    };
    if (!layout) layout = pNode;
    else if (hasPanel(layout, target)) layout = replaceNode(layout, target, mk);
    else layout = { t: 's', d: 'row', sz: [60, 40], ch: [layout, pNode] };
  }
  return { layout, floats, maxPanel: null, zTop };
}

/** Drop `from` on a workspace edge — prototype `wsDrop` (`__ws` hint). */
export function dockToEdge(state: DockState, from: PanelKey, zone: Exclude<Zone, 'center'>): DockState {
  let layout = removePanel(state.layout, from);
  const floats = withoutFloat(state.floats, from);
  const pNode: LeafNode = { t: 'p', p: from };
  const d = zone === 'left' || zone === 'right' ? 'row' : 'col';
  const first = zone === 'left' || zone === 'top';
  layout = layout
    ? { t: 's', d, sz: first ? [26, 74] : [74, 26], ch: first ? [pNode, layout] : [layout, pNode] }
    : pNode;
  return { layout, floats, maxPanel: null, zTop: state.zTop };
}

/** Drop `from` onto empty workspace → floating window at (x,y) — prototype `wsDrop` (float branch). */
export function floatPanel(state: DockState, from: PanelKey, x: number, y: number, w: number, h: number): DockState {
  const layout = removePanel(state.layout, from);
  const zTop = state.zTop + 1;
  const floats: Floats = { ...withoutFloat(state.floats, from), [from]: { x, y, w, h, z: zTop } };
  return { layout, floats, maxPanel: null, zTop };
}

/** `+ PANEL` → opens as a float cascaded from (70,44) — prototype `addPanel`. */
export function addPanel(state: DockState, key: PanelKey, wsW: number, wsH: number): DockState {
  if (state.floats[key] || hasPanel(state.layout, key)) return { ...state, maxPanel: null };
  // a panel that is a whole tool (LIGHTACT BRIDGE: a songs list beside a bindings editor; USER GUIDE: pages to read;
  // NOTCH BRIDGE: a project's properties above five steps; ESSENTIA: four groups of meters side by side;
  // UNREAL BRIDGE: a connection, bindings and a level's properties above BAKE [0.41.0]; BLENDER BRIDGE: the same for a scene [0.72.0]; DISGUISE BRIDGE: a connection, a
  // track's bindings above LIVE / FOLLOW / BAKE [0.50.0]; TOUCHDESIGNER BRIDGE: a set list beside a scene's inspector) opens large
  const big = key === 'lightact' || key === 'guide' || key === 'notch' || key === 'essentia' || key === 'unreal' || key === 'blender' || key === 'disguise' || key === 'touchdesigner' || key === 'shotz' || key === 'stagedesign';
  const w = big ? Math.min(1180, wsW * 0.86) : Math.min(520, wsW * 0.45);
  const h = big ? Math.min(760, wsH * 0.86) : Math.min(380, wsH * 0.55);
  const n = Object.keys(state.floats).length;
  const zTop = state.zTop + 1;
  return {
    layout: state.layout,
    floats: { ...state.floats, [key]: { x: 70 + n * 32, y: 44 + n * 26, w, h, z: zTop } },
    maxPanel: null,
    zTop,
  };
}

/** Header ▾ select — prototype `swapPanels`. */
export function swapPanels(state: DockState, from: PanelKey, to: PanelKey): DockState {
  if (from === to) return state;
  let { layout, floats } = state;
  const fromFloat = floats[from];
  if (fromFloat) {
    if (!hasPanel(layout, to) && !floats[to]) {
      floats = { ...withoutFloat(floats, from), [to]: fromFloat };
      return { layout, floats, maxPanel: null, zTop: state.zTop };
    }
    return state;
  }
  const inFrom = hasPanel(layout, from);
  const inTo = hasPanel(layout, to);
  if (inFrom && inTo) layout = swapLeaves(layout, from, to);
  else if (inFrom && floats[to]) { layout = replaceNode(layout, from, () => ({ t: 'p', p: to })); floats = withoutFloat(floats, to); }
  else if (inFrom) layout = replaceNode(layout, from, () => ({ t: 'p', p: to }));
  return { layout, floats, maxPanel: null, zTop: state.zTop };
}

export function closePanel(state: DockState, p: PanelKey): DockState {
  return { layout: removePanel(state.layout, p), floats: withoutFloat(state.floats, p), maxPanel: null, zTop: state.zTop };
}

export function bringToFront(state: DockState, key: PanelKey): DockState {
  const f = state.floats[key];
  if (!f) return state;
  const zTop = state.zTop + 1;
  return { ...state, zTop, floats: { ...state.floats, [key]: { ...f, z: zTop } } };
}

export function moveFloat(state: DockState, key: PanelKey, x: number, y: number): DockState {
  const f = state.floats[key];
  if (!f) return state;
  return { ...state, floats: { ...state.floats, [key]: { ...f, x, y } } };
}

export function resizeFloat(state: DockState, key: PanelKey, w: number, h: number): DockState {
  const f = state.floats[key];
  if (!f) return state;
  return { ...state, floats: { ...state.floats, [key]: { ...f, w: Math.max(FLOAT_MIN_W, w), h: Math.max(FLOAT_MIN_H, h) } } };
}

/** Is a panel visible: floating, or in the tree and not hidden by another maximised panel. */
export function isVisible(state: DockState, key: PanelKey): boolean {
  if (state.floats[key]) return true;
  if (!state.layout) return false;
  return hasPanel(state.layout, key) && (!state.maxPanel || state.maxPanel === key);
}

/** Pick the drop zone inside a panel from a pointer position — prototype `panelVals.over`. */
export function zoneAt(px: number, py: number, w: number, h: number): Zone {
  const cx = w / 2;
  const cy = h / 2;
  const O = 54;
  const targets: [Zone, number, number][] = [['center', cx, cy], ['left', cx - O, cy], ['right', cx + O, cy], ['top', cx, cy - O], ['bottom', cx, cy + O]];
  let zone: Zone | null = null;
  let bd = 42;
  for (const [z, tx, ty] of targets) {
    const d = Math.hypot(px - tx, py - ty);
    if (d < bd) { bd = d; zone = z; }
  }
  if (zone) return zone;
  const rx = px / w;
  const ry = py / h;
  return rx < 0.25 ? 'left' : rx > 0.75 ? 'right' : ry < 0.3 ? 'top' : ry > 0.7 ? 'bottom' : 'center';
}
