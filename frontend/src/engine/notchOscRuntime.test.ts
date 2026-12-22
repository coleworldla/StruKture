/**
 * notch/StruKture OSC.js on a simulated Notch, fed the very lists notchOsc.ts writes. The simulation answers as
 * NotchRenderNodeCLI 1.0.2.40 was measured to: a new wrapper object from every call, SetFloat / SetString undefined and
 * SetInt true, a CSV reader that drops empty cells, a file that is not there dated undefined. And as Builder: a reload
 * happens after the script's turn, so what is read straight after asking for one is still the old text.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextNotchOscList, notchOscCsv, notchOscScript, type NotchOscMessage, type NotchOscRow } from './notchOsc';

const SOURCE = readFileSync(resolve(process.cwd(), '..', 'notch', 'StruKture OSC.js'), 'utf8');
const LIST = 'C:\\Shows\\Glass Harbor\\Notch OSC\\StruKture OSC list.csv';
const MOD = 'Modifiers::OSC Modifier', ADDRESS = 'Attributes.OSC Address', SCALE = 'Attributes.Scale', OFFSET = 'Attributes.Offset', OP = 'Attributes.Operation';

interface Rec { type: string; name: string; props: Record<string, unknown>; children: Rec[]; inputs: { from: Rec; prop: string }[]; end: number; at: number[] }
interface Notch { nodes: Rec[]; end: number; embedded: string; disk: string | null; date: number; held: string; asked: boolean; logs: string[]; timers: Record<string, () => void>; layers: number; now: number }
type G = Record<string, unknown>;
const g = globalThis as unknown as G;
let n: Notch;

const rec = (type: string, name: string, at = [0, 0]): Rec => ({ type, name, props: {}, children: [], inputs: [], end: n.end, at });
function wrap(r: Rec): Record<string, unknown> {
  return {
    __rec: r, GetName: () => r.name, SetName: (x: string) => { r.name = x; }, GetCategoryAndType: () => r.type,
    AddChild: (c: { __rec: Rec }) => { r.children.push(c.__rec); }, AddInput: (s: { __rec: Rec }, prop: string) => { r.inputs.push({ from: s.__rec, prop }); },
    SetFloat: (p: string, v: unknown) => { r.props[p] = Math.fround(Number(v)); }, SetString: (p: string, v: unknown) => { r.props[p] = String(v); }, SetInt: (p: string, v: unknown) => { r.props[p] = v; return true; },
    GetFloat: (p: string) => r.props[p] ?? 0, GetString: (p: string) => r.props[p] ?? '',
    SetStartEndTime: (_s: number, e: number) => { r.end = e; return true; },
    GetNodeGraphPosition: () => [...r.at], SetNodeGraphPosition: (x: number, y: number) => { r.at = [x, y]; },
  };
}
const layer = () => ({
  GetName: () => 'Glass Harbor OSC', GetStartTime: () => 0, GetEndTime: () => n.end, GetNumNodes: () => n.nodes.length,
  GetNode: (i: number) => (n.nodes[i] ? wrap(n.nodes[i]) : undefined),
  FindNode: (name: string) => { const r = n.nodes.find((x) => x.name === name); return r ? wrap(r) : undefined; },
  CreateNode: (type: string) => {
    const r = rec(type, type.split('::').pop()!);
    if (type === MOD) Object.assign(r.props, { [SCALE]: 1, [OFFSET]: 0, [OP]: 0, [ADDRESS]: '' });
    n.nodes.push(r);
    return wrap(r);
  },
});
const reader = (text: string) => text.split('\n').filter(Boolean).map((l) => l.split(',').filter((c) => c !== ''));

/** A project as it opens: the script's top level and Init() run, on the nodes it was saved with. */
function open(o: { frames?: boolean } = {}): void {
  for (const k of ['Init', 'Update', 'STKOsc']) delete g[k];
  n.held = n.embedded; n.asked = false; n.timers = {};
  g.Log = (m: string) => { n.logs.push(m); };
  g.Timer = (_s: number, cb: () => void, name: string) => { n.timers[name] = cb; };
  g.CancelTimer = (name: string) => { delete n.timers[name]; };
  g.GetFileModifiedDate = (p: string) => (p === LIST && n.disk !== null ? n.date : undefined);
  g.Document = {
    GetNumLayers: () => n.layers, GetLayer: () => layer(),
    FindResourceByName: (name: string) => (name === 'StruKture OSC list.csv'
      ? { GetCSVFileContents2D: () => reader(n.held), ReloadResource: () => { n.asked = true; return true; } } : undefined),
  };
  const ctx = {};
  Object.defineProperty(ctx, 'Layer', { get: () => (o.frames === false ? undefined : layer()) });
  Object.defineProperty(ctx, 'Node', { get: () => { const js = n.nodes.find((x) => x.type === 'Scripting::Javascript Node'); return o.frames === false || !js ? undefined : wrap(js); } });
  g.UpdateContext = ctx;
  (0, eval)(notchOscScript(SOURCE, LIST));
  (g.Init as () => void)();
}
/** three seconds of a 10 fps project: long enough for the script's next look at the file */
const turn = (ms: number, run: () => void) => { n.now += ms; run(); if (n.asked) { n.asked = false; if (n.disk !== null) n.held = n.disk; } };
const frames = (k = 30) => { for (let i = 0; i < k; i++) turn(100, g.Update as () => void); };
const ticks = (k = 30) => { for (let i = 0; i < k; i++) turn(500, n.timers.StruKtureOSC); };

const msg = (id: string, name: string, o: Partial<NotchOscMessage> = {}): NotchOscMessage => ({ routes: [id], name: `Low Tide - ${name}`, address: `/strukture/notch/low_tide/${name.toLowerCase().replace(/ /g, '_')}`, scale: 1, offset: 0, group: 'Low Tide', ...o });
let rows: NotchOscRow[], stamp: number;
/** the next export: the file beside the project */
function write(messages: NotchOscMessage[]): string {
  rows = nextNotchOscList(rows, messages, ++stamp).rows;
  n.disk = notchOscCsv(rows); n.date++;
  return n.disk;
}
const mods = () => n.nodes.filter((x) => x.type === MOD);
const at = (address: string) => mods().filter((x) => x.props[ADDRESS] === address);
const said = () => n.logs[n.logs.length - 1];
const KICK = msg('map1', 'KEY Kick'), GLOW = msg('map2', 'KEY Glow'), ZOOM = msg('map3', 'KEY Lens › Zoom [2..8]', { address: '/strukture/notch/low_tide/key_lens_zoom', scale: 6, offset: 2 });

beforeEach(() => {
  rows = []; stamp = 20261221120000;
  n = { nodes: [], end: 3600000, embedded: '', disk: null, date: 100, held: '', asked: false, logs: [], timers: {}, layers: 1, now: 1766340000000 };
  vi.spyOn(Date, 'now').mockImplementation(() => n.now);
  n.nodes.push(rec('Test::Root', 'Root', [1803, 251]), rec('Scripting::Javascript Node', 'StruKture OSC list (new)', [2143, 171]));
  n.embedded = write([KICK, GLOW, ZOOM]);
});
afterEach(() => { vi.restoreAllMocks(); for (const k of ['Log', 'Timer', 'CancelTimer', 'GetFileModifiedDate', 'Document', 'UpdateContext', 'Init', 'Update', 'STKOsc', 'OSC_LIST', 'OSC_LIST_FILE', 'METERS', 'RELOAD_EVERY']) delete g[k]; });

describe('the first time it runs', () => {
  it('makes one receiver for each message: its name, address, scale, offset and operation, as long as the composition', () => {
    open(); frames();
    expect(mods().map((m) => [m.name, m.props[ADDRESS], m.props[SCALE], m.props[OFFSET], m.props[OP], m.end])).toEqual([
      ['Low Tide - KEY Kick', KICK.address, 1, 0, 2, 3600000], ['Low Tide - KEY Glow', GLOW.address, 1, 0, 2, 3600000],
      ['Low Tide - KEY Lens › Zoom [2..8]', ZOOM.address, 6, 2, 3, 3600000]]);       // 2 Multiply; a range of its own: 3 Replace
    expect(said()).toBe('StruKture OSC: list 20261221120001 applied to "Glass Harbor OSC": 3 receivers made - save the project to keep it');
    expect(n.nodes[1].name).toBe('StruKture OSC list 20261221120001');
  });

  it('in StruKture\'s own project, gives each 0-1 message a meter: a label with a bar its receiver drives, under one Null', () => {
    open(); frames();
    const home = n.nodes.find((x) => x.name === 'STRUKTURE METERS')!;
    expect(n.nodes[0].children).toContain(home);
    expect(home.children.map((c) => [c.name, c.children[0].name, c.children[0].inputs.map((i) => [i.from.name, i.prop])])).toEqual([
      ['METER Low Tide - KEY Kick', 'BAR Low Tide - KEY Kick', [['Low Tide - KEY Kick', 'Size X'], ['Low Tide - KEY Kick', 'Position X']]],
      ['METER Low Tide - KEY Glow', 'BAR Low Tide - KEY Glow', [['Low Tide - KEY Glow', 'Size X'], ['Low Tide - KEY Glow', 'Position X']]]]);
  });

  it('dragged into a project of your own, makes only the receivers, below what is there, and leaves your nodes alone', () => {
    n.nodes[1].name = 'Javascript Node';
    const mine = rec(MOD, 'my fader', [400, 900]); mine.props = { [ADDRESS]: '/desk/1', [SCALE]: 3, [OFFSET]: 0, [OP]: 1 };
    n.nodes.push(mine);
    open(); frames();
    expect(n.nodes.filter((x) => /^(METER|BAR|STRUKTURE METERS)/.test(x.name))).toEqual([]);
    expect([mine.name, mine.props[ADDRESS], mine.props[SCALE], mine.at]).toEqual(['my fader', '/desk/1', 3, [400, 900]]);
    const placed = mods().filter((m) => m !== mine).map((m) => m.at);
    expect(placed.every(([, y]) => y > 900)).toBe(true);
    expect(new Set(placed.map(String)).size).toBe(3);
  });

  it('puts each song in a column of its own, and a long one in several', () => {
    const many = Array.from({ length: 30 }, (_, i) => msg(`m${i}`, `KEY Lane ${i}`));
    n.embedded = write([msg('all', 'x', { name: 'AN KICK', address: '/strukture/notch/an_kick', group: 'EVERY SONG' }), ...many]);
    open(); frames(60);
    const x = (a: string) => at(a)[0].at[0];
    expect(x(many[0].address)).toBeGreaterThan(x('/strukture/notch/an_kick'));
    expect(new Set(many.map((m) => x(m.address))).size).toBe(2);
    expect(new Set(mods().map((m) => String(m.at))).size).toBe(mods().length);
  });

  it('makes a big show\'s receivers in a second or two while Builder is paused', () => {
    n.embedded = write(Array.from({ length: 125 }, (_, i) => msg(`m${i}`, `KEY Lane ${i}`)));
    vi.spyOn(Date, 'now').mockImplementation(() => (n.now += 5));       // every look at the clock: 5 ms gone
    open({ frames: false }); ticks(3);
    expect(mods()).toHaveLength(125);
  });

  it('works while Builder is paused, by its Timer, and names its node at the first frame when it could not tell which it is', () => {
    n.nodes[1].name = 'Javascript Node';
    open({ frames: false }); ticks();
    expect(mods()).toHaveLength(3);
    expect(n.nodes[1].name).toBe('Javascript Node');
    const js = n.nodes[1];
    g.UpdateContext = { Layer: layer(), Node: wrap(js) };
    frames(1);
    expect(js.name).toBe('StruKture OSC list 20261221120001');
    expect(mods()).toHaveLength(3);
  });
});

describe('after another export', () => {
  /** what a user does with a receiver: connects it */
  const connect = (address: string) => { const cube = rec('3D::3D Primitive', 'my cube'); cube.inputs.push({ from: at(address)[0], prop: 'Scale X' }); n.nodes.push(cube); return cube; };
  const reopen = () => { open(); frames(); };

  it('the open project follows the file: a renamed message keeps its receiver and what is connected, a new one gets one, a dropped one is marked', () => {
    open(); frames();
    const cube = connect(GLOW.address), receiver = at(GLOW.address)[0];
    const flash = msg('map2', 'KEY Flash'), haze = msg('map9', 'KEY Haze');
    write([flash, ZOOM, haze]);
    frames();
    expect(cube.inputs[0].from).toBe(receiver);
    expect([receiver.name, receiver.props[ADDRESS]]).toEqual(['Low Tide - KEY Flash', flash.address]);
    expect(at(haze.address)).toHaveLength(1);
    expect(at(KICK.address)[0].name).toBe('(not sent) Low Tide - KEY Kick');
    expect(mods()).toHaveLength(4);
    expect(said()).toMatch(/1 receiver made, 1 updated, 1 no longer sent \(marked, not deleted\) - save the project/);
  });

  it('a new name at the same address is an update to save as well: a lane renamed in KEYFRAMES', () => {
    open(); frames();
    const receiver = at(GLOW.address)[0];
    write([KICK, msg('map2', 'KEY Fog', { address: GLOW.address }), ZOOM]); frames();
    expect(at(GLOW.address)).toEqual([receiver]);
    expect(receiver.name).toBe('Low Tide - KEY Fog');
    expect(said()).toMatch(/: 1 updated - save the project to keep it$/);
  });

  it('the meters say what their receivers do: a new name, "(not sent)", and the name again when it comes back', () => {
    open(); frames();
    const meters = () => n.nodes.find((x) => x.name === 'STRUKTURE METERS')!.children.map((c) => [c.name, c.props['Attributes.Text String'], c.children[0].name]);
    write([msg('map2', 'KEY Kick', { address: GLOW.address }), ZOOM]); frames();
    expect(meters()).toEqual([['METER (not sent) Low Tide - KEY Kick', '(not sent) Low Tide - KEY Kick :', 'BAR (not sent) Low Tide - KEY Kick'], ['METER Low Tide - KEY Kick', 'Low Tide - KEY Kick :', 'BAR Low Tide - KEY Kick']]);
    write([msg('map1', 'KEY Lens › Rotation Heading', { address: KICK.address }), ZOOM]); frames();
    expect(meters().map((m) => m[1])).toEqual(['Low Tide -... Rotation Heading :', '(not sent) Low Tide - KEY Kick :']);
    write([msg('map1', 'KEY Kick 2', { address: KICK.address }), msg('map2', 'KEY Kick', { address: GLOW.address }), ZOOM]); frames();
    expect(meters().map((m) => m[1])).toEqual(['Low Tide - KEY Kick 2 :', 'Low Tide - KEY Kick :']);
  });

  it('a project closed over several exports catches up when it is opened — from the list it was saved with', () => {
    open(); frames();
    const receiver = at(GLOW.address)[0];
    write([KICK, msg('map2', 'KEY Flash'), ZOOM]);
    write([KICK, msg('map2', 'KEY Strobe'), ZOOM]);
    reopen();
    expect(receiver.props[ADDRESS]).toBe(msg('map2', 'KEY Strobe').address);
    expect(mods()).toHaveLength(3);
  });

  it('follows a second export soon: what Notch still holds straight after a reload is the old list, so it looks again', () => {
    open(); frames();
    const glow = at(GLOW.address)[0];
    write([KICK, { ...GLOW, name: 'Low Tide - KEY Shine', address: '/strukture/notch/low_tide/key_shine' }, ZOOM]);
    frames(27);                                                      // 2 s to see the new date, half a second to read it
    expect([glow.name, glow.props[ADDRESS]]).toEqual(['Low Tide - KEY Shine', '/strukture/notch/low_tide/key_shine']);
  });

  it('opened with an older list than the one it has applied, leaves its receivers alone until the file is read', () => {
    open(); frames();
    write([{ ...KICK, name: 'Low Tide - KEY Thump' }, GLOW, ZOOM]);
    frames();
    const says = n.logs.length;
    open(); frames(1);                                               // the project still carries the first list
    expect(at(KICK.address)[0].name).toBe('Low Tide - KEY Thump');
    frames();
    expect([at(KICK.address)[0].name, n.logs.length]).toEqual(['Low Tide - KEY Thump', says]);
  });

  it('on a computer without StruKture\'s file, takes a newer list put into Resources in place of the old one, open or closed', () => {
    n.disk = null;
    open(); frames();
    const next = write([KICK, { ...GLOW, name: 'Low Tide - KEY Shine' }, ZOOM]);
    n.disk = null;
    frames();
    expect(at(GLOW.address)[0].name).toBe('Low Tide - KEY Glow');
    n.held = next;
    frames();
    expect(at(GLOW.address)[0].name).toBe('Low Tide - KEY Shine');
    expect(mods()).toHaveLength(3);
  });

  it('two messages that trade addresses trade them on their receivers', () => {
    open(); frames();
    const kick = at(KICK.address)[0], glow = at(GLOW.address)[0];
    write([{ ...KICK, address: GLOW.address, name: GLOW.name }, { ...GLOW, address: KICK.address, name: KICK.name }, ZOOM]);
    frames();
    expect([kick.props[ADDRESS], glow.props[ADDRESS]]).toEqual([GLOW.address, KICK.address]);
    reopen();                                                        // and once is enough
    expect([kick.props[ADDRESS], glow.props[ADDRESS]]).toEqual([GLOW.address, KICK.address]);
  });

  it('a receiver you deleted stays deleted, a name and a scale you changed stay yours', () => {
    open(); frames();
    n.nodes = n.nodes.filter((x) => x !== at(KICK.address)[0]);
    const zoom = at(ZOOM.address)[0], glow = at(GLOW.address)[0];
    glow.name = 'glow on the wall'; zoom.props[SCALE] = 10;
    write([KICK, { ...GLOW, name: 'Low Tide - KEY Shine' }, { ...ZOOM, scale: 4, offset: 1 }]);
    frames();
    expect(at(KICK.address)).toEqual([]);
    expect(glow.name).toBe('glow on the wall');
    expect([zoom.props[SCALE], zoom.props[OFFSET]]).toEqual([10, 1]);
  });

  it('a message that comes back loses its mark, or gets a new receiver when the marked one was deleted', () => {
    open(); frames();
    write([ZOOM]); frames();
    expect(at(KICK.address)[0].name).toMatch(/^\(not sent\) /);
    n.nodes = n.nodes.filter((x) => x !== at(GLOW.address)[0]);
    write([KICK, GLOW, ZOOM]); frames();
    expect(at(KICK.address).map((x) => x.name)).toEqual(['Low Tide - KEY Kick']);
    expect(at(GLOW.address).map((x) => x.name)).toEqual(['Low Tide - KEY Glow']);
  });

  it('a mark on a receiver you named goes away too when its message comes back', () => {
    open(); frames();
    at(GLOW.address)[0].name = 'glow on the wall';
    write([KICK, ZOOM]); frames();
    expect(at(GLOW.address)[0].name).toBe('(not sent) glow on the wall');
    write([KICK, GLOW, ZOOM]); frames();
    expect(at(GLOW.address)[0].name).toBe('glow on the wall');
  });

  it('closed over two exports: a new message that passed through another\'s old address does not take its receiver', () => {
    open(); frames();
    const kick = at(KICK.address)[0], movedKick = { ...KICK, address: '/k2' };
    write([movedKick, GLOW, ZOOM, msg('new', 'KEY New', { address: KICK.address })]);
    write([movedKick, GLOW, ZOOM, msg('new', 'KEY New', { address: '/n2' })]);
    reopen();
    expect(kick.props[ADDRESS]).toBe('/k2');
    expect(at('/n2')).toHaveLength(1);
    expect(mods()).toHaveLength(4);
  });

  it('a file read while it is being written changes nothing, and is read again', () => {
    open(); frames();
    const whole = write([KICK, GLOW, ZOOM, msg('map9', 'KEY Haze')]);
    n.disk = whole.slice(0, whole.length - 12);
    frames();
    expect(mods()).toHaveLength(3);
    n.disk = whole;                                                  // the date did not move again
    frames();
    expect(mods()).toHaveLength(4);
  });

  it('a list with another start (its file was deleted) takes over the receivers that are there', () => {
    open(); frames();
    const before = mods();
    rows = [];
    write([KICK, GLOW, ZOOM]); frames();
    expect(mods()).toEqual(before);
    expect(said()).toMatch(/3 already there/);
    write([KICK, ZOOM]); frames();
    expect(at(GLOW.address)[0].name).toMatch(/^\(not sent\) /);
    rows = [];
    write([KICK, GLOW, ZOOM]); frames();
    expect(at(GLOW.address)[0].name).toBe(GLOW.name);              // sent again: no mark, though this list never knew it
  });

  it('nothing changed: no node is made and nothing is said twice', () => {
    open(); frames();
    const count = n.nodes.length, lines = n.logs.length;
    reopen();
    expect(n.nodes).toHaveLength(count);
    expect(n.logs).toHaveLength(lines);
  });

  it('a project that was closed while it was being filled goes on where it stopped', () => {
    n.embedded = write(Array.from({ length: 20 }, (_, i) => msg(`m${i}`, `KEY Lane ${i}`)));
    open(); frames(2);
    expect(mods().length).toBeLessThan(20);
    reopen();
    expect(mods()).toHaveLength(20);
    expect(new Set(mods().map((m) => m.props[ADDRESS])).size).toBe(20);
  });
});

it('says what is missing when the list is not in the project', () => {
  n.embedded = 'line,word\n1,2\n'; n.disk = null;
  open(); frames();
  expect(n.logs).toEqual(['StruKture OSC: "StruKture OSC list.csv" is not StruKture\'s OSC list, or not all of it']);
});
