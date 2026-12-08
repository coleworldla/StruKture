/**
 * The Notch lyric scene — StruKture Lyrics Scene.js: StruKture Lyrics.js followed by
 * notch/examples/lyric_visualizer/scene.js, as lyricsVisualizerFiles puts them together — on a simulated Notch that
 * behaves the way Builder 1.0.2.30 was measured to [0.47.3]: the composition's root is a Test::Root named after the
 * template ("Untitled Composition") and FindNode("Root") finds nothing; every API call hands back a new wrapper object
 * (nothing is === itself); nothing throws on a property that does not exist — SetFloat and SetString return undefined
 * either way, SetInt true only for a real one, Get* undefined for a missing one; nodes a script makes keep the
 * composition's length of the moment, and a new composition is 30 s.
 * The 0.47.1 fake (a root called "Root", one object per node, throwing setters) passed every bug those facts caused.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const ROOT = resolve(process.cwd(), '..');
const READER = readFileSync(resolve(ROOT, 'notch', 'StruKture Lyrics.js'), 'utf8');
const SCENE = readFileSync(resolve(ROOT, 'notch', 'examples', 'lyric_visualizer', 'scene.js'), 'utf8');
const CSV = readFileSync(resolve(ROOT, 'touchdesigner', 'Struks_TD_kit', 'tests', 'fixtures', 'lyrics_words.csv'), 'utf8');
const rfc = (text: string): string[][] => {
  const out: string[][] = [[]]; let cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { out[out.length - 1].push(cell); cell = ''; }
    else if (c === '\n') { out[out.length - 1].push(cell); cell = ''; out.push([]); }
    else cell += c;
  }
  out[out.length - 1].push(cell);
  return out;
};

// ---------------------------------------------------------------- the simulated Notch
const TEXT_PROPS = ['Attributes.Point Size', 'Attributes.Size Scale', 'Transform.Position Y', 'Material.Colour', 'Material.Lit', 'Attributes.Text String', 'Attributes.Justification',
  'Attributes.Extrude'];
const KNOWN: Record<string, string[]> = {
  '3D::Text': TEXT_PROPS, 'Cameras::Orbit Camera': ['Attributes.Zoom Factor'], 'Test::Root': ['Attributes.Current Camera'],
  'Rendering::Standard Renderer': [], 'Lighting::Directional Light': [], 'Scripting::Javascript Node': [],
};
interface Rec { type: string; name: string; props: Record<string, unknown>; children: Rec[]; start: number; end: number; writes: Record<string, number>; at: number[] }
const SEC = 6000;
function composition(seconds: number, opts: { known?: Record<string, string[]>; noRoot?: boolean; existing?: string[] } = {}) {
  const known = opts.known ?? KNOWN;
  const comp = { name: 'lyrictest', start: 0, end: seconds * SEC, nodes: [] as Rec[] };
  // a node a script makes lands at 0,0 in the nodegraph; these two are where they were in the live test
  const rec = (type: string, name: string, at = [0, 0]): Rec => ({ type, name, props: {}, children: [], start: comp.start, end: comp.end, writes: {}, at });
  if (!opts.noRoot) comp.nodes.push(rec('Test::Root', 'Untitled Composition', [1803, 251]));
  comp.nodes.push(rec('Scripting::Javascript Node', 'Javascript Node', [2138, 321]));
  for (const n of opts.existing ?? []) comp.nodes.push(rec(n === 'Lyrics Camera' ? 'Cameras::Orbit Camera' : '3D::Text', n, [1450, 600]));
  // measured inside a Notch script (0.47.3): SetFloat and SetString return undefined whether the property exists or not,
  // SetInt returns true for a real one; Get* return the value, or undefined for a property the node does not have
  const has = (r: Rec, p: string) => (known[r.type] ?? []).includes(p);
  const set = (r: Rec, answer: true | undefined) => (p: string, v: unknown) => {
    if (!has(r, p)) return undefined;                                         // a wrong name: undefined, no throw
    r.props[p] = v; r.writes[p] = (r.writes[p] ?? 0) + 1; return answer;
  };
  const get = (r: Rec, fallback: number | string) => (p: string) => (has(r, p) ? r.props[p] ?? fallback : undefined);
  // a new wrapper on every call: nothing a script holds is === what it gets next time
  const node = (r: Rec): Record<string, unknown> => ({
    __rec: r,
    GetName: () => r.name, SetName: (n: string) => { r.name = n; },
    GetCategoryAndType: () => r.type,
    AddChild: (c: { __rec: Rec }) => { r.children.push(c.__rec); },
    SetFloat: set(r, undefined), SetInt: set(r, true), SetString: set(r, undefined),
    GetFloat: get(r, 0), GetInt: get(r, 0), GetString: get(r, ''),
    GetStartTime: () => r.start, GetEndTime: () => r.end,
    SetStartEndTime: (s: number, e: number) => { r.start = s; r.end = e; return true; },
    GetNodeGraphPosition: () => [...r.at], SetNodeGraphPosition: (x: number, y: number) => { r.at = [x, y]; },
  });
  const layer = () => ({
    GetName: () => comp.name, GetStartTime: () => comp.start, GetEndTime: () => comp.end,
    GetNumNodes: () => comp.nodes.length,
    GetNode: (i: number) => (comp.nodes[i] ? node(comp.nodes[i]) : undefined),
    FindNode: (name: string) => { const r = comp.nodes.find((x) => x.name === name); return r ? node(r) : undefined; },
    CreateNode: (type: string) => {
      if (!(type in known)) return undefined;
      const r = rec(type, type.split('::').pop()!);                        // the composition's length of the moment
      comp.nodes.push(r);
      return node(r);
    },
  });
  const byName = (n: string) => comp.nodes.find((x) => x.name === n)!;
  return { comp, layer, byName };
}

type G = Record<string, unknown>;
const g = globalThis as unknown as G;
const NAMES = ['Log', 'Document', 'UpdateContext', 'Timer', 'CancelTimer', 'STKLyrics', 'Init', 'Update', 'LYRICS_CSV', 'OFFSET', 'LINE_MODE', 'PREROLL', 'HOLD', 'NODES', 'TEXT_PROPERTY',
  'EXPOSED', 'RELOAD_EVERY', 'SONG_LENGTH_S', 'EXAMPLE_SCENE', 'LAYOUT', '__stkScene', '__stkRoot', '__stkBuildScene', '__stkMake', '__stkPlace', '__stkStretch', '__stkFollowLength',
  '__stkLayer', '__stkTryBuild'];

let timers: Record<string, () => void>, reloads: number, localTime: number;
function run(c: ReturnType<typeof composition> | null, logs: string[], opts: { layers?: number; frameLayer?: boolean; songLength?: number; csv?: string } = {}) {
  timers = {}; reloads = 0; localTime = 0;
  g.Log = (m: string) => { logs.push(m); };
  g.Timer = (_s: number, cb: () => void, name: string) => { timers[name] = cb; };
  g.CancelTimer = (name: string) => { delete timers[name]; };
  g.Document = {
    FindResourceByName: () => ({ GetCSVFileContents2D: () => rfc(opts.csv ?? CSV), ReloadResource: () => { reloads++; return true; } }),   // a new wrapper each time
    SetExposedPropertyValue: () => undefined,
    GetNumLayers: () => (c ? opts.layers ?? 1 : 0), GetLayer: () => (c ? c.layer() : undefined),
  };
  const ctx = {} as Record<string, unknown>;
  Object.defineProperty(ctx, 'Layer', { get: () => (c && opts.frameLayer !== false ? c.layer() : undefined) });   // new each read
  Object.defineProperty(ctx, 'LocalTime', { get: () => localTime });
  g.UpdateContext = ctx;
  (0, eval)(READER.replace(/^var SONG_LENGTH_S = [\d.]+;/m, `var SONG_LENGTH_S = ${opts.songLength ?? 25};`));
  (0, eval)(SCENE);
  (g.Init as () => void)();
}
const frameAt = (t: number) => { localTime = t; (g.Update as () => void)(); };
const tick = () => { for (const cb of Object.values(timers)) cb(); };
const text = (c: ReturnType<typeof composition>, n: string) => c.byName(n).props['Attributes.Text String'];

afterEach(() => { for (const n of NAMES) delete g[n]; });

describe('StruKture Lyrics Scene (Notch, as Builder 1.0.2.30 behaves)', () => {
  it('finds the root by type — it is "Untitled Composition", and FindNode("Root") finds nothing — and builds under it', () => {
    const c = composition(263);
    expect(c.layer().FindNode('Root')).toBeUndefined();
    const logs: string[] = [];
    run(c, logs);
    expect(logs[0]).toBe('StruKture Lyrics Scene: running - the lyrics come from "song words.csv" in Resources');
    expect(c.byName('Untitled Composition').children.map((r) => `${r.type} ${r.name}`)).toEqual([
      'Rendering::Standard Renderer Lyrics Renderer', 'Cameras::Orbit Camera Lyrics Camera', 'Lighting::Directional Light Lyrics Light',
      '3D::Text LYRIC WORD', '3D::Text LYRIC LINE', '3D::Text LYRIC NEXT', '3D::Text LYRIC LIVE']);
    expect(logs[1]).toBe('StruKture Lyrics Scene: made Lyrics Renderer, Lyrics Camera, Lyrics Light, LYRIC WORD, LYRIC LINE, LYRIC NEXT, LYRIC LIVE under "Untitled Composition" - '
      + 'save the project to keep them. To see them framed, set the root\'s Current Camera to Lyrics Camera (Orbit View is the editor\'s camera)');
    expect(logs.some((l) => /has no property|could not/.test(l))).toBe(false);
    for (const n of ['LYRIC WORD', 'LYRIC LINE', 'LYRIC NEXT', 'LYRIC LIVE']) {
      expect(c.byName(n).props['Attributes.Justification']).toBe(2);       // centred (0 left, 1 right, 2 centre)
      expect(c.byName(n).props['Material.Lit']).toBe(0);
      expect(c.byName(n).props['Attributes.Extrude']).toBe(0);              // flat: extruded, off-centre words look bold
      expect([c.byName(n).start, c.byName(n).end]).toEqual([0, 263 * SEC]);
    }
    expect(c.byName('LYRIC LINE').props['Attributes.Size Scale']).toBe(0.012);
    expect(c.byName('Lyrics Camera').props['Attributes.Zoom Factor']).toBe(1);
    frameAt(10.25);
    expect([text(c, 'LYRIC LINE'), text(c, 'LYRIC WORD'), text(c, 'LYRIC NEXT')]).toEqual(['Hello, world', 'Hello,', 'Say "hi" now']);
    expect(timers).toEqual({});                                               // built at once: no Timer needed
  });

  it('lays its nodes out in the nodegraph — they land at 0,0 otherwise — right of the root, below what is there, room for a box round each group', () => {
    const c = composition(263);
    run(c, []);
    // the root is at 1803,251 and the Javascript Node at 2138,321: the column is 340 right of the root, 210 below that node
    // and the Text nodes 200 after the light, the room a Shift+K Region needs (measured: ~140 above its nodes, ~60 below)
    expect(['Lyrics Renderer', 'Lyrics Camera', 'Lyrics Light', 'LYRIC WORD', 'LYRIC LINE', 'LYRIC NEXT', 'LYRIC LIVE'].map((n) => c.byName(n).at))
      .toEqual([[2143, 531], [2143, 611], [2143, 691], [2143, 971], [2143, 1051], [2143, 1131], [2143, 1211]]);
    expect(c.byName('Javascript Node').at).toEqual([2138, 321]);               // what was there stays
  });

  it('says once when the composition is shorter than the lyrics, with the Composition Time to type; silent when long enough', () => {
    const short = composition(15);                                            // the fixture's lyrics run to 0:21
    const logs: string[] = [];
    run(short, logs);
    for (let t = 0; t < 3; t += 0.1) frameAt(t);
    const warned = logs.filter((l) => l.includes('the composition is'));
    expect(warned).toEqual(['StruKture Lyrics: the composition is 0:15 long but the lyrics run to 0:21 - select the composition\'s Root, '
      + 'Edit > Node/Composition Settings, set Composition Time to at least 00:22:00 (the whole song: 00:25:00)']);
    for (const n of NAMES) delete g[n];
    const long = composition(263), logs2: string[] = [];
    run(long, logs2);
    for (let t = 0; t < 3; t += 0.1) frameAt(t);
    expect(logs2.some((l) => l.includes('the composition is'))).toBe(false);
  });

  it('writes each text only when it changes, over many frames, though every call hands back a new object', () => {
    const c = composition(263);
    run(c, []);
    for (let k = 0; k < 186; k++) frameAt(9 + k / 30);                      // 9 s → 15.2 s, the first two lines
    // LINE: "Hello, world" (its preroll, from 9 s) → 'Say "hi" now' (12.5 s)
    // WORD: "" → "Hello," → "" → "world" → "" → "Say" → "" → '"hi"' → "" → "now" → ""
    // NEXT: 'Say "hi" now' → "Last line" (12.5 s)
    expect(c.byName('LYRIC LINE').writes['Attributes.Text String']).toBe(2);
    expect(c.byName('LYRIC WORD').writes['Attributes.Text String']).toBe(11);
    expect(c.byName('LYRIC NEXT').writes['Attributes.Text String']).toBe(2);
  });

  it('writes the lyrics as cp1252 — a Text node draws each byte as Windows-1252 — and what cp1252 lacks as "?"', () => {
    const c = composition(263);
    run(c, [], { csv: CSV.replace(/Hello,/g, 'Ça—va,').replace(/world/g, '日🎵') });
    frameAt(10.25);
    expect(text(c, 'LYRIC WORD')).toBe('\xc7a\x97va,');                       // Ç stays, the em dash is byte 0x97
    expect(text(c, 'LYRIC LINE')).toBe('\xc7a\x97va, ??');                    // a CJK character and an emoji: one "?" each
    frameAt(10.7);
    expect(text(c, 'LYRIC WORD')).toBe('??');
  });

  it('reads a re-exported CSV again: ReloadResource on every later re-read, not on the first', () => {
    const c = composition(263);
    run(c, []);
    expect(reloads).toBe(0);
    g.RELOAD_EVERY = 0.001;
    for (let i = 0; i < 3; i++) { const until = Date.now() + 3; while (Date.now() < until) { /* let RELOAD_EVERY pass */ } frameAt(10); }
    expect(reloads).toBe(3);
  });

  it('stretches its nodes when the composition gets longer — Notch does not, for nodes a script made', () => {
    const c = composition(30);
    const logs: string[] = [];
    run(c, logs);
    frameAt(1);
    expect(c.byName('LYRIC LINE').end).toBe(30 * SEC);
    c.comp.end = 263 * SEC;                                                    // Edit > Node/Composition Settings
    frameAt(2);
    expect(['LYRIC WORD', 'LYRIC LINE', 'LYRIC NEXT', 'Lyrics Camera'].map((n) => c.byName(n).end)).toEqual(Array(4).fill(263 * SEC));
    expect(logs).toContain('StruKture Lyrics Scene: the composition is now 263 s long - Lyrics Renderer, Lyrics Camera, Lyrics Light, LYRIC WORD, LYRIC LINE, LYRIC NEXT, LYRIC LIVE follow it');
  });

  it('says which property a Notch does not have, instead of failing silently (Set* returns undefined, nothing throws)', () => {
    const known = { ...KNOWN, '3D::Text': TEXT_PROPS.filter((p) => p !== 'Attributes.Justification') };
    const c = composition(263, { known });
    const logs: string[] = [];
    run(c, logs);
    expect(logs).toContain('StruKture Lyrics Scene: LYRIC WORD has no property "Attributes.Justification"; LYRIC LINE has no property "Attributes.Justification"; '
      + 'LYRIC NEXT has no property "Attributes.Justification"; LYRIC LIVE has no property "Attributes.Justification"');
    frameAt(10.25);
    expect(text(c, 'LYRIC LINE')).toBe('Hello, world');                       // the rest still works
  });

  it('builds while Builder is paused (no frames): a Timer finds the project\'s only layer', () => {
    const c = composition(263);
    run(c, [], { frameLayer: false, layers: 0 });                             // Init: no frame layer, no layer yet
    expect(c.byName('Untitled Composition').children).toEqual([]);
    (g.Document as { GetNumLayers: () => number }).GetNumLayers = () => 1;
    tick();
    expect(c.byName('Untitled Composition').children).toHaveLength(7);
    expect(Object.keys(timers)).toEqual([]);
  });

  it('leaves nodes it finds by name as they are, and gives them the whole composition', () => {
    const c = composition(263, { existing: ['LYRIC LINE', 'LYRIC WORD', 'LYRIC NEXT', 'Lyrics Camera'] });
    for (const n of ['LYRIC LINE', 'LYRIC WORD', 'LYRIC NEXT', 'Lyrics Camera']) c.byName(n).end = 30 * SEC;   // saved at 30 s
    const logs: string[] = [];
    run(c, logs);
    expect(c.byName('Untitled Composition').children.map((r) => r.name)).toEqual(['Lyrics Renderer', 'Lyrics Light', 'LYRIC LIVE']);
    expect(c.byName('LYRIC LINE').at).toEqual([1450, 600]);                   // not moved
    // made into a scene that is here, each joins its group under the group's lowest node, never on top of another
    expect(['Lyrics Renderer', 'Lyrics Light', 'LYRIC LIVE'].map((n) => c.byName(n).at)).toEqual([[1450, 680], [1450, 760], [1450, 840]]);
    expect(c.byName('LYRIC LINE').props['Attributes.Size Scale']).toBeUndefined();   // not restyled
    expect(c.byName('LYRIC LINE').end).toBe(263 * SEC);
    frameAt(14.2);
    expect(text(c, 'LYRIC WORD')).toBe('"hi"');
  });

  it('in Lyric Visualizer.dfx (the six nodes saved, LYRIC LIVE not) it makes LYRIC LIVE under LYRIC NEXT, inside the LYRIC TEXT box', () => {
    const six = ['Lyrics Renderer', 'Lyrics Camera', 'Lyrics Light', 'LYRIC WORD', 'LYRIC LINE', 'LYRIC NEXT'];
    const c = composition(263, { existing: six });
    six.forEach((n, i) => { c.byName(n).at = [2143, [531, 611, 691, 971, 1051, 1131][i]]; });   // the template's rects
    c.byName('Javascript Node').at = [2143, 171];
    const logs: string[] = [];
    run(c, logs);
    expect(logs[1]).toMatch(/^StruKture Lyrics Scene: made LYRIC LIVE under "Untitled Composition"/);
    expect(c.byName('LYRIC LIVE').at).toEqual([2143, 1211]);                  // lyricsDfx grows the box to 1345 for it
    expect(c.byName('LYRIC NEXT').at).toEqual([2143, 1131]);
  });

  it('LYRIC LIVE shows the line only while it is sung: from its first word to the end of its last, not in the preroll or hold', () => {
    const c = composition(263);
    run(c, []);
    const live = (t: number) => { frameAt(t); return text(c, 'LYRIC LIVE'); };
    expect([live(9.5), live(9.999), live(10), live(10.55), live(11.999), live(12), live(12.4)])
      .toEqual(['', '', 'Hello, world', 'Hello, world', 'Hello, world', '', '']);
    expect([text(c, 'LYRIC LINE'), live(13.49), live(13.5)]).toEqual(['Hello, world', '', 'Say "hi" now']);
  });

  it('a composition without a root: says why, tries five times, then stops', () => {
    const c = composition(263, { noRoot: true });
    const logs: string[] = [];
    run(c, logs);
    for (let i = 0; i < 6; i++) frameAt(1);
    expect(logs.filter((l) => l === 'StruKture Lyrics Scene: could not build the scene: Error: this layer has no root node (no Test::Root)')).toHaveLength(5);
    expect(logs).toContain('StruKture Lyrics Scene: stopped trying - the Log above says why');
  });
});
