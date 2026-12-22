/**
 * DISGUISE BRIDGE over MCP [0.50.0]: a model does what the panel's buttons do — connect to disguise Designer, read the
 * song's track, LINK lanes to layer fields (or CREATE LANES for them), BAKE them as Designer keys on a copy of the track,
 * LIVE, FOLLOW, install the StruKture Link plugin — through the same store (disguiseStore.ts), so every call shows in
 * the panel and in the LOG, and with FOLLOW THE MODEL the DISGUISE BRIDGE panel opens on it. BAKE never writes the
 * song's own track: it replaces its `<track> - StruKture` copy.
 */
import type { McpTool } from './mcp';
import { E } from './state';
import { notchNorm } from './notchBridge';

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });
const str = (description: string) => ({ type: 'string', description });
const num = (description: string) => ({ type: 'number', description });
const bool = (description: string) => ({ type: 'boolean', description });

function only(a: Record<string, unknown>, keys: string[]): void {
  for (const k of Object.keys(a)) if (!keys.includes(k)) throw new Error(`unknown argument: ${k}`);
}

async function connected(): Promise<typeof import('./disguiseStore')> {
  const st = await import('./disguiseStore');
  if (!st.useDisguise.getState().connected && !(await st.connectDisguise())) throw new Error(`Designer does not answer — ${st.useDisguise.getState().error || 'is Designer open?'}`);
  return st;
}

/** a lane of the active song by id or name (letters and digits) */
function findLane(want: string): { id: string; name: string } {
  const exact = E.kfTracks.find((t) => t.id === want || t.name === want);
  if (exact) return exact;
  const loose = E.kfTracks.filter((t) => notchNorm(t.name) === notchNorm(want));
  if (loose.length === 1) return loose[0];
  throw new Error(`no lane "${want}" in the active song${loose.length > 1 ? ' (several match — pass its id)' : ''}`);
}

export const DISGUISE_TOOLS: McpTool[] = [
  {
    name: 'disguise_status',
    description: 'The DISGUISE BRIDGE as it stands: the Designer it talks to (host, version, project, connected), its tracks, the active song and its Designer track (picked, or matched by name) with START AT, which KEYFRAMES lanes drive which layer fields (VALUE: lo..hi, CHOICE: the options; saved or by the lane\'s "Layer › field" name; a problem when the field is not there), lanes that name nothing, the last bake (copy track, keys, error, stale), LIVE, FOLLOW, Designer\'s transport and the plugin. Read it before and after the other disguise_ tools.',
    inputSchema: obj({}),
    run: async (a) => { only(a, []); const st = await import('./disguiseStore'); return st.disguiseStatus(); },
  },
  {
    name: 'disguise_inspect',
    description: 'Connect to Designer (if not yet) and read the active song\'s Designer track — its layers and every field a lane can drive: kind (float / enum / resource), its range (Designer\'s own, from the layer\'s SockPuppet personality — null when it has none), its options (an enum\'s names; a resource field\'s resources in the project), keys, an expression on it. track: a track name or path to read instead (it becomes the song\'s track); filter: letters a layer or field name contains.',
    inputSchema: obj({ track: str('Designer track name or path; default the song\'s'), filter: str('only layers / fields whose names contain this') }),
    run: async (a) => {
      only(a, ['track', 'filter']);
      const st = await connected();
      if (typeof a.track === 'string' && a.track.trim()) {
        const want = a.track.trim();
        const t = st.useDisguise.getState().hello?.tracks.find((x) => x.path === want || x.name === want || notchNorm(x.name) === notchNorm(want));
        if (!t) throw new Error(`no Designer track "${want}" — disguise_status lists them`);
        await st.setSongTrack(t.path);
      } else await st.readSongTrack();
      const t = st.useDisguise.getState().track;
      if (!t) throw new Error('the active song has no Designer track — pass track (a name from disguise_status)');
      const q = notchNorm(typeof a.filter === 'string' ? a.filter : '');
      return {
        track: { name: t.name, path: t.path, bpm: t.bpm, steadyBpm: t.steadyBpm, lengthSec: t.lengthSec },
        layers: t.layerList.map((l) => ({
          name: l.name, module: l.module, startBeat: l.tStart, endBeat: l.tEnd,
          fields: l.fields.filter((f) => !q || notchNorm(l.name).includes(q) || notchNorm(f.name).includes(q) || notchNorm(f.label).includes(q))
            .filter((f) => f.kind !== 'other').map((f) => ({ name: f.name, label: f.label, kind: f.kind, range: f.range ? [f.range.min, f.range.max] : null, options: f.kind === 'enum' ? f.options : f.kind === 'resource' ? (f.options as { name: string }[] | undefined)?.map((o) => o.name) : undefined, keys: f.keys, expression: f.expression || null, value: f.value ?? null })),
        })).filter((l) => l.fields.length),
        hint: 'disguise_link_lanes { links: [{ lane, layer, field }] } binds lanes; { create: [{ layer, field }] } makes lanes named "Layer › field [lo..hi]"',
      };
    },
  },
  {
    name: 'disguise_link_lanes',
    description: 'Bind KEYFRAMES lanes of the active song to fields of its Designer track. links: [{ lane (id or name), layer, field, lo?, hi?, choices? }] — a number field takes a VALUE (the lane\'s 0..1 onto lo..hi, default the field\'s range), an enum or resource field a CHOICE (choices: option names in band order; default all of them). unlink: lane ids or names to unbind. create: [{ layer, field }] makes a lane per field named "Layer › field [lo..hi]" (it binds by its name), one key at the field\'s value — one undo step. track: the Designer track to use (name or path). startBeat: the track beat the song\'s 0 s sits on.',
    inputSchema: obj({
      links: { type: 'array', items: obj({ lane: str('lane id or name'), layer: str('layer name'), field: str('field name'), lo: num('field value at lane 0'), hi: num('field value at lane 1'), choices: { type: 'array', items: { type: 'string' }, description: 'CHOICE: option names in band order' } }, ['lane', 'layer', 'field']) },
      unlink: { type: 'array', items: { type: 'string' } },
      create: { type: 'array', items: obj({ layer: str('layer name'), field: str('field name') }, ['layer', 'field']) },
      track: str('Designer track name or path for this song'),
      startBeat: num('the track beat the song starts on'),
    }),
    run: async (a) => {
      only(a, ['links', 'unlink', 'create', 'track', 'startBeat']);
      const st = await connected();
      if (typeof a.track === 'string' && a.track.trim()) {
        const want = a.track.trim();
        const t = st.useDisguise.getState().hello?.tracks.find((x) => x.path === want || x.name === want || notchNorm(x.name) === notchNorm(want));
        if (!t) throw new Error(`no Designer track "${want}"`);
        await st.setSongTrack(t.path);
      }
      if (typeof a.startBeat === 'number') st.setStartBeat(a.startBeat);
      const track = st.useDisguise.getState().track ?? await st.readSongTrack(true);
      if (!track) throw new Error('the active song has no Designer track — pass track');
      const linked: string[] = [], created: string[] = [], problems: string[] = [];
      for (const raw of Array.isArray(a.unlink) ? a.unlink : []) { try { st.unlinkLane(findLane(String(raw)).id); } catch (e) { problems.push((e as Error).message); } }
      for (const l of Array.isArray(a.links) ? a.links as Record<string, unknown>[] : []) {
        try {
          const lane = findLane(String(l.lane));
          const layer = track.layerList.find((x) => x.name === l.layer) ?? track.layerList.find((x) => notchNorm(x.name) === notchNorm(String(l.layer)));
          const field = layer?.fields.find((f) => f.name === l.field || f.label === l.field) ?? layer?.fields.find((f) => notchNorm(f.name) === notchNorm(String(l.field)));
          if (!layer || !field) throw new Error(`no field ${String(l.layer)} › ${String(l.field)} on ${track.name}`);
          let choices: { label: string; value: number | string }[] | undefined;
          if (Array.isArray(l.choices)) {
            const { defaultChoices } = await import('./disguiseBridge');
            const all = defaultChoices(field);
            choices = (l.choices as unknown[]).map((c) => { const hit = all.find((x) => x.label === c || notchNorm(x.label) === notchNorm(String(c))); if (!hit) throw new Error(`${field.label} has no option "${String(c)}"`); return hit; });
          }
          const b = st.linkLane(lane.id, layer.name, field.name, { lo: typeof l.lo === 'number' ? l.lo : undefined, hi: typeof l.hi === 'number' ? l.hi : undefined, choices });
          linked.push(`${lane.name} → ${b.layer} › ${b.field}`);
        } catch (e) { problems.push((e as Error).message); }
      }
      const want = (Array.isArray(a.create) ? a.create as Record<string, unknown>[] : []).map((c) => {
        const layer = track.layerList.find((x) => x.name === c.layer) ?? track.layerList.find((x) => notchNorm(x.name) === notchNorm(String(c.layer)));
        const field = layer?.fields.find((f) => f.name === c.field || f.label === c.field) ?? layer?.fields.find((f) => notchNorm(f.name) === notchNorm(String(c.field)));
        if (!layer || !field) { problems.push(`no field ${String(c.layer)} › ${String(c.field)}`); return null; }
        return { layer, field };
      }).filter((x): x is NonNullable<typeof x> => !!x);
      if (want.length) { const r = st.createDisguiseLanes(want); created.push(...r.created); problems.push(...r.skipped.map((s) => `${s.name}: ${s.why}`)); }
      return { linked, created, problems, bindings: (st.disguiseStatus() as { bindings: unknown }).bindings };
    },
  },
  {
    name: 'disguise_bake',
    description: 'BAKE the active song\'s bound lanes as native Designer keyframes on a copy of its track, "<track> - StruKture" (a re-bake replaces that copy; the song\'s own track is never written). Every lane is proven against playback first (within 1e-4 of the binding\'s range; jumps land on their exact time) and every field is read back through Designer after. Returns the report: fields, keys, Designer cubic keys, worst error, skipped lanes. Designer saves the project itself (autosave, or File › Save).',
    inputSchema: obj({}),
    run: async (a) => {
      only(a, []);
      const st = await connected();
      const r = await st.bakeDisguise();
      if (!r.ok) throw new Error(r.error ?? 'BAKE failed');
      return r;
    },
  },
  {
    name: 'disguise_live',
    description: 'LIVE for the active song. on: true — Designer\'s OSC device on the LIVE port is set up (added and started when missing), every VALUE field gets the expression "lo + span * osc:strukture.<lane>" (how a Designer expression names the OSC address /strukture/<lane>), and a route per lane sends the lane to the destination "Disguise Bridge"; false — the old expressions go back and the routes stop. CHOICE bindings are baked, not live. LIVE goes with the song in view; on a song that cannot run it (a FILLER, no Designer track, no VALUE binding) the old expressions go back and it waits for the next song that can (disguise_status › live.waiting says why) [0.64.0].',
    inputSchema: obj({ on: bool('true to start, false to stop') }, ['on']),
    run: async (a) => {
      only(a, ['on']);
      const st = await connected();
      if (a.on === false) { await st.stopDisguiseLive(); return { live: false }; }
      return { live: true, fields: await st.startDisguiseLive() };
    },
  },
  {
    name: 'disguise_follow',
    description: 'FOLLOW: "api" — Designer\'s transport follows StruKture\'s (the song\'s track — its baked copy when there is one and followCopy is on —, play, stop, seek, START AT) through Designer\'s web API; "timecode" — the bridge leaves the transport to Designer chasing StruKture\'s TIMECODE OUT; "off".',
    inputSchema: obj({ mode: { type: 'string', enum: ['off', 'api', 'timecode'] }, followCopy: bool('API follow plays the baked copy when the song has one (default true)') }, ['mode']),
    run: async (a) => {
      only(a, ['mode', 'followCopy']);
      const st = await import('./disguiseStore');
      if (typeof a.followCopy === 'boolean') st.setDisguiseSettings({ followCopy: a.followCopy });
      if (a.mode !== 'off' && a.mode !== 'api' && a.mode !== 'timecode') throw new Error('mode: off, api or timecode');
      st.setDisguiseFollow(a.mode);
      return { follow: a.mode, followCopy: st.useDisguise.getState().followCopy };
    },
  },
  {
    name: 'disguise_plugin',
    description: 'Install the StruKture Link plugin into Designer\'s d3 Projects › common › plugins (every project shows it; no project file is changed). In Designer it shows the song, the bindings, LIVE / FOLLOW and BAKE, and its buttons ask StruKture to act. open: true also opens it in a window of Designer\'s own at once (OPEN IN DESIGNER) — Designer\'s plugin launcher lists a newly installed plugin only after the project is opened again.',
    inputSchema: obj({ open: { type: 'boolean', description: 'also open it in Designer now' } }),
    run: async (a) => {
      only(a, ['open']);
      const st = await import('./disguiseStore');
      if (a.open === true) { await st.openDisguisePlugin(); return { installed: st.useDisguise.getState().pluginPath || null, opened: true }; }
      return { installed: await st.installDisguisePlugin() };
    },
  },
];
