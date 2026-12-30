/**
 * BLENDER BRIDGE over MCP [0.72.0] — blender_status, blender_inspect, blender_link_lanes, blender_live, blender_bake: a
 * model does what the panel's buttons do, through the panel's store (blenderStore.ts), so every call shows in the panel
 * and in the LOG, and with FOLLOW THE MODEL a write opens BLENDER BRIDGE at the row it changed. A model can never switch
 * the bridge on, change its network, port or beacon, or read the whole token: those are the operator's. Keyframes that
 * are in Blender already are replaced only with replace: true — ask the user first.
 */
import type { McpTool } from './mcp';
import { bool, num, obj, only, str } from './mcpArgs';
import { UNREAL_FPS_CHOICES, UNREAL_INSPECT_REFRESH_MS, UNREAL_MCP_BAKE_WAIT_MS, unrealFailText, unrealSuggestedRange, type UnrealFpsChoice } from './unrealBridge';
import { BLENDER, bridgeAvailable } from './bridgeProduct';

const OFF = 'the BLENDER BRIDGE is off — the user switches it on with SWITCH ON in the BLENDER BRIDGE panel (show { panel: "blender" })';

function gate(): void {
  const a = bridgeAvailable(BLENDER);
  if (!a.ok) throw new Error(a.reason.replace(/^The /, 'the '));
}

export const BLENDER_TOOLS: McpTool[] = [
  {
    name: 'blender_status',
    description: 'The BLENDER BRIDGE as it stands: the bridge (on or not, where it listens), the Blender that drives the panel (its computer, .blend file, scene, Blender and StruKture Link versions, how long ago it answered, how well the clocks agree, whether it is a test client), the ones watching, the last connection refused and why, TEST LIVE (on, lanes applied, lanes whose value Blender cannot find, how far what it showed was from what the speakers played, following), the active song and what each of its lanes drives in Blender with the value now, the last scene read, the moods that are up and the lanes they change, a request or bake running and the last bake report with its notes and whether the lanes changed since. A read: it changes nothing. The token shows only its last four characters.',
    inputSchema: obj({}),
    run: async (a) => {
      only(a, []);
      return (await import('./blenderStore')).blenderStatusForMcp();
    },
  },
  {
    name: 'blender_inspect',
    description: 'What Blender reports about its open scene: the objects and the values that can take a lane, grouped as in Blender (Transform, Light, Camera, a material\'s name, Shape keys, a modifier\'s name, Custom properties) — the value now, the range blender_link_lanes gives a lane by default, whole-number flag, a note when a driver or a library sets it, and the lane that drives it already. filter: letters an object, group or value name contains; maxProperties: how many to list (default 200, up to 2000); refresh: true asks Blender again (at most every 30 s, never while the transport plays) — otherwise the last read is used. The read becomes the panel\'s NEW LANES list. A read: nothing in the show or in Blender changes.',
    inputSchema: obj({ filter: str('only objects, groups or values whose names contain these letters'), maxProperties: num('at most this many values listed (default 200, up to 2000)'), refresh: bool('true asks Blender again (at most every 30 s, never while the transport plays); default the last read') }),
    run: async (a) => {
      only(a, ['filter', 'maxProperties', 'refresh']);
      if (a.filter !== undefined && typeof a.filter !== 'string') throw new Error('filter must be a string');
      if (a.maxProperties !== undefined && (typeof a.maxProperties !== 'number' || !Number.isFinite(a.maxProperties))) throw new Error('maxProperties must be a number');
      if (a.refresh !== undefined && typeof a.refresh !== 'boolean') throw new Error('refresh must be true or false');
      gate();
      const st = await import('./blenderStore');
      const { useBlenderLink } = await import('./blenderLink');
      const { useTransport } = await import('./clock');
      const { notchNorm } = await import('./notchBridge');
      const { unrealPickKey } = await import('./unrealBridge');
      const link = useBlenderLink.getState().status;
      const had = st.useBlender.getState();
      let refreshed = false;
      if (a.refresh === true || !had.inspect) {
        if (!link?.primary) throw new Error(link?.running ? 'no Blender is connected — it connects by itself when Blender runs with the StruKture Link add-on (Settings › BLENDER BRIDGE › REVEAL ADD-ON); blender_status shows the last refusal' : OFF);
        if (useTransport.getState().playing) throw new Error('not while the transport plays — reading a scene holds Blender for a moment; pause first, or call without refresh for the last read');
        if (!had.inspect || Date.now() - had.lastInspectAt >= UNREAL_INSPECT_REFRESH_MS) { await st.inspectBlender({ refresh: true }); refreshed = true; }
      }
      const ins = st.useBlender.getState().inspect;
      if (!ins) throw new Error('Blender sent no scene — is it busy? (blender_status)');
      const lanes = st.blenderLanesByProperty();
      const q = notchNorm(typeof a.filter === 'string' ? a.filter : '');
      const max = Math.max(1, Math.min(2000, Math.round(Number(a.maxProperties ?? 200)) || 200));
      let listed = 0, matching = 0;
      const objects = ins.actors.map((o) => {
        const hit = !q || notchNorm(o.label).includes(q);
        const props = o.properties.filter((p) => hit || notchNorm(p.name).includes(q) || notchNorm(p.component).includes(q));
        matching += props.length;
        const take = props.slice(0, Math.max(0, max - listed));
        listed += take.length;
        return {
          object: o.label, type: o.class, hidden: o.hidden,
          values: take.map((p) => {
            const r = unrealSuggestedRange(p, BLENDER);
            return { group: p.component || null, property: p.name, value: p.value, unit: p.units, range: [r.lo, r.hi], rangeFrom: r.from, wholeNumber: p.integer, keyable: p.keyable, note: p.note, lane: lanes.get(unrealPickKey(o, p)) ?? null };
          }),
        };
      }).filter((x) => x.values.length);
      return {
        file: ins.project, scene: ins.level, readSecondsAgo: Math.round((Date.now() - ins.at) / 1000), refreshed, testClient: ins.fake,
        objects, valuesListed: listed, valuesMatching: matching, truncatedByBlender: ins.truncated,
        hint: 'blender_link_lanes { properties: [{ object, group, property }] } makes a KEYFRAMES lane for each',
      };
    },
  },
  {
    name: 'blender_link_lanes',
    description: 'NEW LANES: a KEYFRAMES lane in the active song for each value of the scene Blender has open, named "Object › Group › Property [lo..hi]" — the name links it, and the range maps the lane\'s 0..1 onto the value (default: the value\'s own range in Blender, else one around where it is now). Each lane starts with one linear key at beat 0 on the current value; write its animation with set_keyframes. A value a lane drives already, one Blender does not let be keyed, or a name a lane has is skipped (said in skipped). One undo step. blender_inspect first.',
    inputSchema: obj({
      properties: { type: 'array', description: 'the values to animate', items: obj({ object: str('the object as blender_inspect lists it'), group: str('its group as blender_inspect lists it (needed when the object has that property in two groups)'), property: str('the property\'s name'), lo: num('the value at lane 0 (default its range)'), hi: num('the value at lane 1') }, ['object', 'property']) },
    }, ['properties']),
    run: async (a) => {
      only(a, ['properties']);
      const st = await import('./blenderStore');
      const { findUnrealActor, findUnrealProperty } = await import('./unrealBridge');
      const ins = st.useBlender.getState().inspect;
      if (!ins) throw new Error('no scene read yet — blender_inspect first');
      const list = Array.isArray(a.properties) ? a.properties as Record<string, unknown>[] : [];
      if (!list.length) throw new Error('properties is empty');
      const want: Parameters<typeof st.createBlenderLanes>[0][number][] = [];
      const notFound: string[] = [], skipped: { name: string; why: string }[] = [];
      for (const p of list) {
        const lo = typeof p.lo === 'number' ? p.lo : undefined, hi = typeof p.hi === 'number' ? p.hi : undefined;
        if ((lo === undefined) !== (hi === undefined)) throw new Error('give lo and hi together');
        const said = [p.object, p.group, p.property].filter((x) => x !== undefined && x !== null && x !== '').map(String).join(' › ');
        const actor = findUnrealActor(ins.actors, String(p.object ?? ''));
        const prop = actor ? findUnrealProperty(actor, String(p.property ?? ''), p.group ? String(p.group) : null) : null;
        if (!actor || !prop) { notFound.push(said); continue; }
        if (!prop.keyable) { skipped.push({ name: said, why: prop.note || 'Blender does not let it be keyed' }); continue; }
        want.push({ actor, prop, lo, hi });
      }
      const r = want.length ? st.createBlenderLanes(want) : { created: [], skipped: [] };
      return {
        created: r.created.map((c) => ({ id: c.id, name: c.name, firstKey: [0, c.value, 'linear'] })), skipped: [...skipped, ...r.skipped], notFound,
        hint: r.created.length ? 'set_keyframes { track: <name or id>, keys } animates a lane; blender_status shows what each one drives' : undefined,
      };
    },
  },
  {
    name: 'blender_live',
    description: 'TEST LIVE on or off: the scene in Blender follows the lanes as StruKture plays — play, pause, seek, loops, the tempo slider — and shows lane and MOODS edits at once; off, every value goes back to what it was. Nothing is keyed or saved in Blender: blender_bake writes keyframes. Refused while the bridge is off: the user switches that on.',
    inputSchema: obj({ on: bool('true: the scene follows the lanes; false: every value goes back') }, ['on']),
    run: async (a) => {
      only(a, ['on']);
      if (typeof a.on !== 'boolean') throw new Error('on must be true or false');
      gate();
      const st = await import('./blenderStore');
      const { useBlenderLink } = await import('./blenderLink');
      const { usePrefs } = await import('@/persist/prefs');
      const { unrealLiveLine } = await import('./unrealBridge');
      if (a.on && (!usePrefs.getState().blenderBridge.on || !useBlenderLink.getState().status?.running)) throw new Error(OFF);
      if (a.on) await st.startBlenderLive(); else await st.stopBlenderLive();
      const live = st.useBlender.getState().live;
      return { on: live, ...unrealLiveLine(useBlenderLink.getState().status, live, st.blenderLiveForMs(), BLENDER, st.blenderMissingLanes().length) };
    },
  },
  {
    name: 'blender_bake',
    description: 'BAKE: write the active song\'s linked lanes into the scene Blender has open as keyframes — a few editable keys as the lane has them, the moods that are up included, checked at every frame — set the scene\'s frame rate and range to the song, and wait for the report (up to 45 s; a longer bake returns started: true, and blender_status shows its progress and then the report). fps "project" (TIMECODE\'s rate, the default) or 23.976, 24, 25, 29.97, 29.97 DF, 30, 48, 50, 59.94, 60; startAt song (the song starts on frame 1, the default) or timecode (on the frame of its TC OFFSET); includeAudio puts the song into Blender\'s video sequencer (refused for a song with timecode on one side, and sent only while the show is stopped). The .blend is never saved: that is the user\'s. Refused while the transport plays with TEST LIVE on. Keyframes that are there already are replaced only with replace: true — ask the user first.',
    inputSchema: obj({
      fps: { type: 'string', enum: [...UNREAL_FPS_CHOICES], description: 'the frame rate: project (TIMECODE\'s, the default) or an explicit one' },
      startAt: { type: 'string', enum: ['song', 'timecode'], description: 'song: the song starts on frame 1 (default); timecode: on the frame of its TC OFFSET' },
      includeAudio: bool('put the song into Blender\'s video sequencer (the panel\'s choice by default)'),
      replace: bool('true writes over the keyframes the linked values have in Blender, also ones made by hand; ask the user first'),
    }),
    run: async (a) => {
      only(a, ['fps', 'startAt', 'includeAudio', 'replace']);
      if (a.fps !== undefined && !(UNREAL_FPS_CHOICES as readonly unknown[]).includes(a.fps)) throw new Error(`fps must be one of ${UNREAL_FPS_CHOICES.join(', ')}`);
      if (a.startAt !== undefined && a.startAt !== 'song' && a.startAt !== 'timecode') throw new Error('startAt must be song or timecode');
      if (a.includeAudio !== undefined && typeof a.includeAudio !== 'boolean') throw new Error('includeAudio must be true or false');
      if (a.replace !== undefined && typeof a.replace !== 'boolean') throw new Error('replace must be true or false');
      gate();
      const st = await import('./blenderStore');
      st.setBlenderBakeSettings({ ...(a.fps !== undefined && { fps: a.fps as UnrealFpsChoice }), ...(a.startAt !== undefined && { startAt: a.startAt as 'song' | 'timecode' }), ...(typeof a.includeAudio === 'boolean' && { includeAudio: a.includeAudio }) });
      const out = a.replace === true ? await st.bakeBlenderReplacing({ waitMs: UNREAL_MCP_BAKE_WAIT_MS }) : await st.bakeBlender({ waitMs: UNREAL_MCP_BAKE_WAIT_MS });
      if (out.kind === 'started') return { started: true, id: out.id, hint: 'blender_status shows the progress and, when it lands, the report' };
      if (out.kind === 'confirm') {
        // the question stays in the panel (REPLACE / KEEP) for the operator to see; replace: true answers it
        const c = st.useBlender.getState().confirm;
        throw new Error(`${c?.message || `the scene ${out.assetPath} has keyframes of an earlier bake`} — pass replace: true once the user agrees`);
      }
      const rep = out.report;
      if (!rep.ok || !rep.result) throw new Error(rep.error || unrealFailText({ code: '', message: rep.lines[0] ?? '' }, BLENDER));
      const x = rep.result;
      return {
        scene: rep.assetPath, ok: true, worstError: x.worstError, gapToPlayback: x.gapToPlayback, frames: x.frames,
        fps: { label: x.fps.label, fpsRational: [x.fps.num, x.fps.den], dropFrame: x.fps.df }, startTimecode: x.startTimecode,
        moods: x.moods, audio: x.audio, lanes: x.lanes, notes: rep.notes, report: rep.lines, stamped: x.stamped, testClient: x.testClient, saved: false,
      };
    },
  },
];
