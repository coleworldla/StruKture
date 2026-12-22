/**
 * NOTCH BRIDGE over MCP [0.34.0]: a model does what the panel's buttons do — read a Notch project, CREATE LANES for
 * its properties, PREPARE, TEST LIVE, BAKE, RENDER, CREATE NOTCH PROJECT — through the same stores (notchStore.ts, notchOscStore.ts), so every call shows in
 * the panel and in the LOG, and with FOLLOW THE MODEL the NOTCH BRIDGE panel opens on it. An output that exists is
 * replaced only with replace: true — ask the user first.
 */
import type { McpTool } from './mcp';
import { NOTCH_CODECS, notchNorm, suggestedRange, type NotchCodec, type NotchNode, type NotchProperty } from './notchBridge';

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });
const str = (description: string) => ({ type: 'string', description });
const num = (description: string) => ({ type: 'number', description });
const bool = (description: string) => ({ type: 'boolean', description });

function only(a: Record<string, unknown>, keys: string[]): void {
  for (const k of Object.keys(a)) if (!keys.includes(k)) throw new Error(`unknown argument: ${k}`);
}

const REPLACE = 'true replaces an output file that exists — ask the user first';

export const NOTCH_TOOLS: McpTool[] = [
  {
    name: 'notch_status',
    description: 'The NOTCH BRIDGE as it stands: the Notch project and composition, the active song, which of its KEYFRAMES lanes drive which Notch properties (and lanes that name nothing), where PREPARE / BAKE / RENDER write, TEST LIVE (what the StruKture Link node in Notch last reported: connected, lanes applied, frame rate, sync error, missing nodes), a job running and its progress, the last report of each step and the settings. Read it before and after the other notch_ tools.',
    inputSchema: obj({}),
    run: async (a) => { only(a, []); const { notchStatus } = await import('./notchStore'); return notchStatus(); },
  },
  {
    name: 'notch_inspect',
    description: 'Read a Notch project (.dfx) — never written: its compositions, and for the chosen one its nodes and one-channel number properties (group, saved value, the range notch_link_lanes gives a lane by default — the exposed Min / Max, else 0..1, else around the saved value — keys in the project, modifiers driving it, the lane that drives it already). project: a .dfx path (default: the panel\'s); composition: its name (needed when the project has several); filter: letters a node or property name contains; maxProperties: how many to list (default 200). The project and composition become the panel\'s.',
    inputSchema: obj({ project: str('path of the .dfx; default the NOTCH BRIDGE panel\'s'), composition: str('composition (Notch layer) name'), filter: str('only nodes / properties whose names contain this'), maxProperties: num('at most this many properties listed (default 200)') }),
    run: async (a) => {
      only(a, ['project', 'composition', 'filter', 'maxProperties']);
      const st = await import('./notchStore');
      const s = st.useNotch.getState();
      const project = a.project !== undefined ? String(a.project).trim() : s.project;
      if (!project) throw new Error('no Notch project yet — pass project (a .dfx path)');
      const composition = a.composition !== undefined ? String(a.composition) : project === s.project ? s.composition || null : null;
      const r = await st.inspectNotch(project, composition);
      if (!r.ok) throw new Error(r.error ?? 'inspect failed');
      const ns = st.useNotch.getState();
      const comp = st.currentComposition(ns);
      const bound = new Map(st.notchBindings(ns).bindings.map((b) => [`${b.node}|${b.group}|${b.property}`, b.lane]));
      const q = notchNorm(typeof a.filter === 'string' ? a.filter : '');
      const max = Math.max(1, Math.min(2000, Math.round(Number(a.maxProperties ?? 200)) || 200));
      let listed = 0, total = 0;
      const nodes = (comp?.nodeList ?? []).map((n) => {
        const nodeHit = !q || notchNorm(n.node).includes(q);
        const props = n.properties.filter((p) => nodeHit || notchNorm(p.name).includes(q) || notchNorm(p.group).includes(q));
        total += props.length;
        const take = props.slice(0, Math.max(0, max - listed));
        listed += take.length;
        return {
          node: n.node, visible: n.visible,
          properties: take.map((p) => ({ group: p.group, name: p.name, channels: p.channels, value: p.value, range: [suggestedRange(p).lo, suggestedRange(p).hi], rangeFrom: suggestedRange(p).from, keys: p.keys, wholeNumber: p.wholeNumber, needsGroup: p.ambiguous, drivenBy: p.drivenBy, lane: bound.get(`${n.node}|${p.group}|${p.name}`) ?? null })),
        };
      }).filter((n) => n.properties.length);
      return {
        project: ns.project, notchBuild: ns.inspect?.build ?? null, compositions: ns.inspect?.compositions.map((c) => ({ name: c.name, lengthSeconds: c.lengthSeconds, nodes: c.nodes, opaque: c.root?.opaque ?? null, linkNodes: c.linkNodes })) ?? [],
        composition: comp?.name ?? null, nodes, propertiesListed: listed, propertiesMatching: total,
        hint: comp ? 'notch_link_lanes { properties: [{ node, property }] } makes a KEYFRAMES lane for each' : 'pass composition: one of compositions',
      };
    },
  },
  {
    name: 'notch_link_lanes',
    description: 'CREATE LANES: a KEYFRAMES lane in the active song for each Notch property, named "Node › Property [lo..hi]" ("Node › Group › Property [lo..hi]" when the node has two properties of that name) — the name is the link, the range maps the lane\'s 0..1 onto the property (default: its exposed range, else 0..1). Each lane starts with one linear key at beat 0 on the property\'s saved value; write its animation with set_keyframes. A property a lane drives already, or that is not one number, is skipped (said in skipped). One undo step. notch_inspect first.',
    inputSchema: obj({
      properties: { type: 'array', description: 'the properties to animate', items: obj({ node: str('node name as notch_inspect lists it'), property: str('property name'), group: str('its group (when needsGroup)'), lo: num('the value at lane 0 (default the property\'s range)'), hi: num('the value at lane 1') }, ['node', 'property']) },
    }, ['properties']),
    run: async (a) => {
      only(a, ['properties']);
      const st = await import('./notchStore');
      const { findNotchNode, findNotchProperty } = await import('./notchBridge');
      const nodes = st.currentNodes();
      if (!nodes.length) throw new Error('no composition read yet — notch_inspect first');
      const list = Array.isArray(a.properties) ? a.properties as Record<string, unknown>[] : [];
      if (!list.length) throw new Error('properties is empty');
      const want: { node: NotchNode; prop: NotchProperty; lo?: number; hi?: number }[] = [];
      const notFound: string[] = [];
      for (const p of list) {
        const node = findNotchNode(nodes, String(p.node ?? ''));
        const prop = node ? findNotchProperty(node, String(p.property ?? ''), p.group !== undefined ? String(p.group) : null) : null;
        if (!node || !prop) { notFound.push(`${String(p.node)} › ${p.group !== undefined ? `${String(p.group)} › ` : ''}${String(p.property)}`); continue; }
        const lo = typeof p.lo === 'number' ? p.lo : undefined, hi = typeof p.hi === 'number' ? p.hi : undefined;
        if ((lo === undefined) !== (hi === undefined)) throw new Error('give lo and hi together');
        want.push({ node, prop, lo, hi });
      }
      const r = st.createNotchLanes(want);
      return { created: r.created.map((c) => ({ id: c.id, name: c.name, firstKey: [0, c.value, 'linear'] })), skipped: r.skipped, notFound, hint: r.created.length ? 'set_keyframes { track: <name or id>, keys } animates a lane; notch_status shows the links' : undefined };
    },
  },
  {
    name: 'notch_export_osc',
    description: 'CREATE NOTCH PROJECT: a Notch project with one receiver (an OSC Modifier, named, addressed and ranged) for every OSC message of the whole show, beside the saved project in "Notch OSC". Every OSC route that is on and goes to another app gets a copy aimed at Notch in ROUTING (one that is there already, on or off, is not made again: switch a copy off to leave it out), every KEYFRAMES lane that has keys and no OSC route, in every song of the set list, gets a route of its own to Notch (lanes: how many; lanes: false leaves them out), a source whose Notch route the user removed from ROUTING stays out (leftOut), an INT route goes to Notch as a FLOAT 0 or 1 because Notch reads an int32 as 0 (setToFloat: how many INT routes to Notch are changed), and the Notch destination in Settings › OSC & NETWORK is switched on; its port becomes the project\'s Receiver Port. The user opens the .dfx in Notch Builder, where its script makes the receivers and a meter for each (Notch must stay the window in front: a few hundred take about a minute), and saves it once. Run it again after the routes change: a .dfx that is there is the user\'s and is never written — the list beside it is, and the project takes new, renamed and re-ranged messages from it (a lane renamed in KEYFRAMES too), keeps every connection, and marks "(not sent)" what the show no longer sends. preview: true says what it would do and changes nothing — do that first and tell the user how many routes it adds and changes. Transport commands (Settings › TRANSPORT › Notch) are Notch\'s own and get no receiver; MIDI and DMX routes are not OSC.',
    inputSchema: obj({ preview: bool('true: only count the messages and the routes it would add'), lanes: bool('false leaves out the KEYFRAMES lanes without a route, true sends them; the show keeps it, as ALSO SEND … LANES in the panel (on in a new show). Omit it to go by the switch') }),
    run: async (a) => {
      only(a, ['preview', 'lanes']);
      if (a.lanes !== undefined && typeof a.lanes !== 'boolean') throw new Error('lanes must be true or false');
      const st = await import('./notchOscStore'), lanes = a.lanes as boolean | undefined;
      if (a.preview === true) { await st.checkNotchOsc(); const p = st.previewNotchOsc(lanes); return { ...p, preview: true, wouldCreateProject: !p.problem && !p.project }; }
      if (lanes !== undefined) st.setNotchOscLanes(lanes);
      const r = await st.exportNotchOsc();
      if (!r.ok) throw new Error(r.error);
      return { ...r.osc, report: r.lines };
    },
  },
  {
    name: 'notch_prepare',
    description: 'PREPARE: write <project>_WORK.dfx beside the Notch project — as long as the active song, opaque, no keys on the linked properties (Notch plays keys over live values), the StruKture Link node\'s script refreshed. The user opens it in Notch Builder for TEST LIVE (notch_live). Returns the report.',
    inputSchema: obj({ replace: bool(REPLACE) }),
    run: async (a) => {
      only(a, ['replace']);
      const st = await import('./notchStore');
      const r = await st.prepareNotch(a.replace === true);
      if (!r) { st.useNotch.setState({ confirm: null }); throw new Error(`${st.workPath()} exists — pass replace: true once the user agrees`); }
      if (!r.ok) throw new Error(r.error);
      return { out: r.out, report: r.lines };
    },
  },
  {
    name: 'notch_live',
    description: 'TEST LIVE on or off: StruKture serves its lanes and playhead on 127.0.0.1:47910 to the StruKture Link node in the _WORK copy open in Notch Builder — Notch follows play / pause / seek and shows lane edits within half a second. notch_status says whether Notch is connected and what it applies.',
    inputSchema: obj({ on: bool('true starts the live link, false stops it') }, ['on']),
    run: async (a) => {
      only(a, ['on']);
      const st = await import('./notchStore');
      if (a.on === true) await st.startNotchLive(); else await st.stopNotchLive();
      const s = st.useNotch.getState();
      return { on: s.live, ...st.linkLine(s.link, s.live) };
    },
  },
  {
    name: 'notch_bake',
    description: 'BAKE: write <project>_BAKED.dfx — every linked lane of the active song as native Notch keyframes (exact: each StruKture segment is one Bezier key pair; the moods that are up included, as StruKture plays them), the composition as long as the song and opaque, the StruKture Link node switched off; read back and checked at every frame. fps: the composition\'s frame rate (steps and cuts land between its frames; default the panel\'s); detachDrivers: also unlink modifiers that drive a baked property; precision: standard (the default) or fine — how closely the keys follow a fast move. Returns the per-lane report.',
    inputSchema: obj({
      replace: bool(REPLACE), fps: num('frame rate (default the panel\'s, 30)'), detachDrivers: bool('unlink modifiers driving baked properties'),
      precision: { type: 'string', enum: ['standard', 'fine'], description: 'how closely the keys follow a fast move: standard (the default — a key is rounded to Notch\'s tick when that moves no frame by more than 0.2 % of the range) or fine (a millionth of the range — dense lanes such as kicks and strobes, up to about twice the keys)' },
    }),
    run: async (a) => {
      only(a, ['replace', 'fps', 'detachDrivers', 'precision']);
      if (a.precision !== undefined && a.precision !== 'standard' && a.precision !== 'fine') throw new Error('precision must be standard or fine');
      const st = await import('./notchStore');
      if (typeof a.fps === 'number') { if (!(a.fps >= 1 && a.fps <= 240)) throw new Error('fps must be 1..240'); st.setNotchSettings({ fps: a.fps }); }
      if (typeof a.detachDrivers === 'boolean') st.setNotchSettings({ detachDrivers: a.detachDrivers });
      if (a.precision === 'standard' || a.precision === 'fine') st.setNotchSettings({ precision: a.precision });
      const r = await st.bakeNotch(a.replace === true);
      if (!r) { st.useNotch.setState({ confirm: null }); throw new Error(`${st.bakedPath()} exists — pass replace: true once the user agrees`); }
      if (!r.ok) throw new Error(r.error);
      const res = r.result ?? {};
      return { out: r.out, verified: res.verified, worstSelfCheck: res.worstSelfCheck, precision: st.useNotch.getState().precision, report: r.lines, bindings: res.bindings, drivers: res.drivers };
    },
  },
  {
    name: 'notch_render',
    description: `RENDER the baked copy (notch_bake first) with NotchRenderNodeCLI to <project>_BAKED.<ext>: an opacity probe, the video, the song's audio from the range's start (a song with timecode on one side gives only its music side), stills checked. It can take a long time: this starts it and returns; notch_status shows the frame it is on and, when it is done, the report. fromSec / toSec: the part of the song (default all); codec: ${NOTCH_CODECS.map((c) => c.id).join(', ')}; width / height; audio; alpha. The settings you pass become the panel's.`,
    inputSchema: obj({ replace: bool(REPLACE), fromSec: num('start in song seconds (default 0)'), toSec: num('end in song seconds (default the song\'s end)'), codec: str(`one of ${NOTCH_CODECS.map((c) => c.id).join(', ')}`), width: num('pixels'), height: num('pixels'), audio: bool('add the song\'s audio (default true)'), alpha: bool('render with alpha') }),
    run: async (a) => {
      only(a, ['replace', 'fromSec', 'toSec', 'codec', 'width', 'height', 'audio', 'alpha']);
      const st = await import('./notchStore');
      const { exists } = await import('@/persist/fs');
      if (a.codec !== undefined && !NOTCH_CODECS.some((c) => c.id === a.codec)) throw new Error(`codec must be one of ${NOTCH_CODECS.map((c) => c.id).join(', ')}`);
      const patch: Partial<{ codec: NotchCodec; width: number; height: number; audio: boolean; alpha: boolean }> = {};
      if (a.codec !== undefined) patch.codec = a.codec as NotchCodec;
      if (typeof a.width === 'number') patch.width = Math.max(16, Math.round(a.width));
      if (typeof a.height === 'number') patch.height = Math.max(16, Math.round(a.height));
      if (typeof a.audio === 'boolean') patch.audio = a.audio;
      if (typeof a.alpha === 'boolean') patch.alpha = a.alpha;
      st.setNotchSettings({ render: patch });
      if (st.useNotch.getState().busy) throw new Error(`the NOTCH BRIDGE is busy (${st.useNotch.getState().busy})`);
      if (!(await exists(st.bakedPath()).catch(() => false))) throw new Error(`${st.bakedPath()} is not there yet — notch_bake first`);
      const out = st.renderPath();
      if (a.replace !== true && await exists(out).catch(() => false)) throw new Error(`${out} exists — pass replace: true once the user agrees`);
      const run = st.renderNotch({ replace: true, ...(typeof a.fromSec === 'number' && { fromSec: a.fromSec }), ...(typeof a.toSec === 'number' && { toSec: a.toSec }) });
      // a failure before the job starts (no song) comes back now; the render itself runs on
      const early = await Promise.race([run.then(() => null, (e: Error) => e), new Promise<null>((r) => setTimeout(() => r(null), 300))]);
      if (early) throw early;
      return { started: true, out, hint: 'notch_status shows progress (frame of frames) and the report when it is done' };
    },
  },
];

