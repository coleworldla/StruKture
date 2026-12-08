/**
 * UNREAL BRIDGE over MCP [0.41.0] — unreal_status, unreal_inspect, unreal_link_lanes, unreal_live, unreal_bake, unreal_open: a model
 * does what the panel's buttons do, through the panel's store (unrealStore.ts), so every call shows in the panel and in
 * the LOG, and with FOLLOW THE MODEL a write opens UNREAL BRIDGE at the row it changed. A model can never switch the
 * bridge on, change its network, port or beacon, or read the whole token — those are the operator's (Settings › UNREAL
 * BRIDGE). A Level Sequence of that name is replaced only with replace: true — ask the user first.
 */
import type { McpTool } from './mcp';
import { bool, num, obj, only, str } from './mcpArgs';
import { UNREAL_FPS_CHOICES, UNREAL_INSPECT_REFRESH_MS, UNREAL_MCP_BAKE_WAIT_MS, unrealFailText, unrealSuggestedRange, unrealWhere, type UnrealFpsChoice } from './unrealBridge';

const REPLACE_UE = 'true replaces a Level Sequence of that name in Unreal — the revision the last call reported exists, else the one Unreal names now; ask the user first';

/** The refusal of a page that cannot reach the bridge: a browser, an older host. */
async function gate(): Promise<void> {
  const { isNative, hasNativeFunction } = await import('@/bridge/juce');
  if (!isNative()) throw new Error('the UNREAL BRIDGE runs in the StruKture desktop app');
  if (!hasNativeFunction('unrealBridgeStart')) throw new Error('this StruKture host has no UNREAL BRIDGE — it is an older build');
}

export const UNREAL_TOOLS: McpTool[] = [
  {
    name: 'unreal_status',
    description: 'The UNREAL BRIDGE as it stands: the bridge (on or not, where it listens and the port Unreal connects to, the beacon), the Unreal that drives the panel (its computer, project, level, Unreal and StruKture Link versions, how long ago it said hello, its clock sync — the best round trip and how far the offset drifted over the last minute, with the raw offset for diagnosis only (it is where the two clocks started, not a sync error) — whether it is a test client), the ones watching, the last connection refused and why, TEST LIVE (on, lanes applied, lanes whose actor is missing, FEED and APPLIED sync, frame rate, following, drawing), the active song and the bindings Unreal reports for it, the last level read, the moods that are up and the lanes they reshape, a request or bake running and the last bake report with its notes and whether the lanes changed since. A read: it changes nothing and moves no view — poll it while a bake runs.',
    inputSchema: obj({}),
    run: async (a) => {
      only(a, []);
      const { unrealStatusForMcp } = await import('./unrealStore');
      return unrealStatusForMcp();
    },
  },
  {
    name: 'unreal_inspect',
    description: 'What Unreal reports about its open level: the actors (as the Outliner labels them), their components and keyable number properties — current value, the range unreal_link_lanes gives a lane by default (Unreal\'s slider range, else StruKture Link\'s suggestion, else 0..1, else around the current value), whole-number flag, mobility (a Static or Stationary actor moves in the editor but not in a game or a render — Movable does; a Static light does not animate), the lane that drives it already. filter: letters an actor, component or property name contains; maxProperties: how many to list (default 200, up to 2000); refresh: true asks Unreal again (at most every 30 s, never while the transport plays) — otherwise the last read is used. The read becomes the panel\'s CREATE LANES list. A read: nothing in the show or in Unreal changes.',
    inputSchema: obj({ filter: str('only actors, components or properties whose names contain these letters'), maxProperties: num('at most this many properties listed (default 200, up to 2000)'), refresh: bool('true asks Unreal again (at most every 30 s, never while the transport plays); default the last read') }),
    run: async (a) => {
      only(a, ['filter', 'maxProperties', 'refresh']);
      if (a.filter !== undefined && typeof a.filter !== 'string') throw new Error('filter must be a string');
      if (a.maxProperties !== undefined && (typeof a.maxProperties !== 'number' || !Number.isFinite(a.maxProperties))) throw new Error('maxProperties must be a number');
      if (a.refresh !== undefined && typeof a.refresh !== 'boolean') throw new Error('refresh must be true or false');
      await gate();
      const st = await import('./unrealStore');
      const { useUnrealLink } = await import('./unrealLink');
      const { useTransport } = await import('./clock');
      const { notchNorm } = await import('./notchBridge');
      const link = useUnrealLink.getState().status;
      const s0 = st.useUnreal.getState();
      let refreshed = false;
      const want = a.refresh === true || !s0.inspect;
      if (want) {
        if (!link?.primary) throw new Error(`no Unreal drives the panel — in Unreal, Tools › StruKture Link › UNREAL BRIDGE: Paste the bridge token and Connect to ${link?.running ? `${unrealWhere(link)}:${link.port} (Address auto finds it)` : 'this computer once the user switches the bridge on in Settings › UNREAL BRIDGE'} (unreal_status shows the last refusal)`);
        if (useTransport.getState().playing) throw new Error('not while the transport plays — reading the level stalls Unreal for a moment; pause first, or call without refresh for the last read');
        if (s0.inspect && Date.now() - s0.lastInspectAt < UNREAL_INSPECT_REFRESH_MS) refreshed = false;
        else {
          try { await st.inspectUnreal({ refresh: true }); refreshed = true; } catch (e) {
            const m = (e as Error).message;
            if (/did not answer RE-READ/.test(m)) throw new Error('Unreal did not answer in 20 s — is StruKture Link running in the editor? (unreal_status)');
            throw e;
          }
        }
      }
      const u = st.useUnreal.getState();
      const ins = u.inspect!;
      const lanes = st.unrealLanesByProperty();
      const q = notchNorm(typeof a.filter === 'string' ? a.filter : '');
      const max = Math.max(1, Math.min(2000, Math.round(Number(a.maxProperties ?? 200)) || 200));
      let listed = 0, matching = 0;
      const { unrealPickKey } = await import('./unrealBridge');
      const actors = ins.actors.map((actor) => {
        const actorHit = !q || notchNorm(actor.label).includes(q) || notchNorm(actor.name).includes(q);
        const props = actor.properties.filter((p) => actorHit || notchNorm(p.name).includes(q) || notchNorm(p.component).includes(q));
        matching += props.length;
        const take = props.slice(0, Math.max(0, max - listed));
        listed += take.length;
        return {
          actor: actor.label, class: actor.class, hidden: actor.hidden,
          properties: take.map((p) => {
            const r = unrealSuggestedRange(p);
            return { component: p.component, property: p.name, value: p.value, unit: p.units, range: [r.lo, r.hi], rangeFrom: r.from, wholeNumber: p.integer, ambiguous: p.ambiguous, mobility: actor.mobility, note: p.note, lane: lanes.get(unrealPickKey(actor, p)) ?? null };
          }),
        };
      }).filter((x) => x.properties.length);
      return {
        project: ins.project, level: ins.level, readSecondsAgo: Math.round((Date.now() - ins.at) / 1000), refreshed, testClient: ins.fake,
        actors, propertiesListed: listed, propertiesMatching: matching, truncatedByUnreal: ins.truncated,
        hint: 'unreal_link_lanes { properties: [{ actor, property }] } makes a KEYFRAMES lane for each',
      };
    },
  },
  {
    name: 'unreal_link_lanes',
    description: 'CREATE LANES: a KEYFRAMES lane in the active song for each Unreal property, named "Actor › Property [lo..hi]" ("Actor › Component › Property [lo..hi]" when the actor has two properties of that name) — the name is the link StruKture Link binds by, the range maps the lane\'s 0..1 onto the property (default: Unreal\'s slider range, else StruKture Link\'s suggestion, else 0..1, else around the current value). Each lane starts with one linear key at beat 0 on the property\'s current value; write its animation with set_keyframes. A property a lane drives already, a name a lane has, or an actor label that does not read back from a lane name (one with › > :: or /) is skipped (said in skipped). One undo step. unreal_inspect first.',
    inputSchema: obj({
      properties: { type: 'array', description: 'the properties to animate', items: obj({ actor: str('the actor as unreal_inspect lists it (its Outliner label)'), component: str('its component (when ambiguous)'), property: str('property name'), lo: num('the value at lane 0 (default the property\'s range)'), hi: num('the value at lane 1') }, ['actor', 'property']) },
    }, ['properties']),
    run: async (a) => {
      only(a, ['properties']);
      const st = await import('./unrealStore');
      const { findUnrealActor, findUnrealProperty } = await import('./unrealBridge');
      const ins = st.useUnreal.getState().inspect;
      if (!ins) throw new Error('no level read yet — unreal_inspect first');
      const list = Array.isArray(a.properties) ? a.properties as Record<string, unknown>[] : [];
      if (!list.length) throw new Error('properties is empty');
      const want: Parameters<typeof st.createUnrealLanes>[0][number][] = [];
      const notFound: string[] = [];
      for (const p of list) {
        const lo = typeof p.lo === 'number' ? p.lo : undefined, hi = typeof p.hi === 'number' ? p.hi : undefined;
        if ((lo === undefined) !== (hi === undefined)) throw new Error('give lo and hi together');
        const actor = findUnrealActor(ins.actors, String(p.actor ?? ''));
        const prop = actor ? findUnrealProperty(actor, String(p.property ?? ''), p.component !== undefined ? String(p.component) : null) : null;
        if (!actor || !prop) { notFound.push(`${String(p.actor)} › ${p.component !== undefined ? `${String(p.component)} › ` : ''}${String(p.property)}`); continue; }
        want.push({ actor, prop, lo, hi });
      }
      const r = want.length ? st.createUnrealLanes(want) : { created: [], skipped: [] };
      return {
        created: r.created.map((c) => ({ id: c.id, name: c.name, firstKey: [0, c.value, 'linear'] })), skipped: r.skipped, notFound,
        hint: r.created.length ? 'set_keyframes { track: <name or id>, keys } animates a lane; unreal_status shows what Unreal binds' : undefined,
      };
    },
  },
  {
    name: 'unreal_live',
    description: 'TEST LIVE on or off: the Unreal that drives the panel applies the lanes to its actors as StruKture plays — play, pause, seek, loops, the tempo slider — and shows lane and MOODS edits at once; off, it lets go and puts the actors back. The user switches the bridge itself on in Settings › UNREAL BRIDGE (it listens on the network): this tool refuses while it is off.',
    inputSchema: obj({ on: bool('true: Unreal follows and applies the lanes; false: it lets go and puts the actors back') }, ['on']),
    run: async (a) => {
      only(a, ['on']);
      if (typeof a.on !== 'boolean') throw new Error('on must be true or false');
      await gate();
      const st = await import('./unrealStore');
      const { useUnrealLink } = await import('./unrealLink');
      const { usePrefs } = await import('@/persist/prefs');
      const { unrealLiveLine } = await import('./unrealBridge');
      if (!usePrefs.getState().unrealBridge.on || !useUnrealLink.getState().status?.running) {
        if (a.on) throw new Error('the UNREAL BRIDGE is off — the user switches it on in Settings › UNREAL BRIDGE (it listens on the network); unreal_status says what it sees');
      }
      if (a.on) await st.startUnrealLive(); else await st.stopUnrealLive();
      const live = st.useUnreal.getState().live;
      return { on: live, ...unrealLiveLine(useUnrealLink.getState().status, live, st.unrealLiveForMs()) };
    },
  },
  {
    name: 'unreal_bake',
    description: 'BAKE: ask the Unreal that drives the panel to write the active song\'s lanes it binds into a Level Sequence — each StruKture segment as exact keys, the moods that are up included as StruKture plays them, checked at every frame — and wait for its report (up to 45 s; a longer bake returns started: true, and unreal_status shows its progress and then the report). assetName (default the panel\'s, StruKture_<song>); fps "project" (TIMECODE\'s rate, the default) or 23.976, 24, 25, 29.97, 29.97 DF, 30, 48, 50, 59.94, 60; startAt song (00:00:00:00 at the song\'s start, the default) or timecode (the song\'s TC OFFSET, to line up with TIMECODE OUT); includeAudio puts the song\'s audio in it (refused for a song with timecode on one side, and sent only while the show is stopped). Refused while the transport plays with TEST LIVE on. A sequence of that name is replaced only with replace: true — ask the user first. The settings you pass become the panel\'s.',
    inputSchema: obj({
      assetName: str('the Level Sequence\'s name: letters, digits, - and _ (default the panel\'s, StruKture_<song>)'),
      fps: { type: 'string', enum: [...UNREAL_FPS_CHOICES], description: 'the frame rate: project (TIMECODE\'s, the default) or an explicit one' },
      startAt: { type: 'string', enum: ['song', 'timecode'], description: 'song: 00:00:00:00 at the song\'s start (default); timecode: the song\'s TC OFFSET' },
      includeAudio: bool('put the song\'s audio in the Level Sequence (the panel\'s choice by default)'),
      replace: bool(REPLACE_UE),
    }),
    run: async (a) => {
      only(a, ['assetName', 'fps', 'startAt', 'includeAudio', 'replace']);
      if (a.fps !== undefined && !(UNREAL_FPS_CHOICES as readonly unknown[]).includes(a.fps)) throw new Error(`fps must be one of ${UNREAL_FPS_CHOICES.join(', ')}`);
      if (a.startAt !== undefined && a.startAt !== 'song' && a.startAt !== 'timecode') throw new Error('startAt must be song or timecode');
      if (a.includeAudio !== undefined && typeof a.includeAudio !== 'boolean') throw new Error('includeAudio must be true or false');
      if (a.replace !== undefined && typeof a.replace !== 'boolean') throw new Error('replace must be true or false');
      if (a.assetName !== undefined && typeof a.assetName !== 'string') throw new Error('assetName must be a string');
      await gate();
      const st = await import('./unrealStore');
      st.setUnrealBakeSettings({ ...(a.fps !== undefined && { fps: a.fps as UnrealFpsChoice }), ...(a.startAt !== undefined && { startAt: a.startAt as 'song' | 'timecode' }), ...(typeof a.includeAudio === 'boolean' && { includeAudio: a.includeAudio }) });
      if (typeof a.assetName === 'string' && a.assetName.trim()) st.setUnrealAssetName(a.assetName);
      // replace: true answers the REPLACE? an earlier call raised (that revision), or asks and replaces what Unreal names
      const out = a.replace === true ? await st.bakeUnrealReplacing({ waitMs: UNREAL_MCP_BAKE_WAIT_MS }) : await st.bakeUnreal({ waitMs: UNREAL_MCP_BAKE_WAIT_MS });
      if (out.kind === 'started') return { started: true, id: out.id, hint: 'unreal_status shows the progress and, when it lands, the report' };
      if (out.kind === 'confirm') {
        // the question stays in the panel (REPLACE? / KEEP IT) for the operator to see; replace: true answers it
        const ex = st.useUnreal.getState().confirm?.existing;
        throw new Error(`${out.assetPath} exists in Unreal${ex ? ` (it holds ${ex.songName} from ${ex.project}${ex.editedInSequencer ? ', edited in Sequencer since' : ''})` : ''} — pass replace: true once the user agrees`);
      }
      const rep = out.report;
      if (!rep.ok || !rep.result) throw new Error(rep.error || unrealFailText({ code: '', message: rep.lines[0] ?? '' }));
      const x = rep.result;
      return {
        assetPath: rep.assetPath, ok: true, worstError: x.worstError, gapToPlayback: x.gapToPlayback, frames: x.frames,
        fps: { label: x.fps.label, fpsRational: [x.fps.num, x.fps.den], dropFrame: x.fps.df }, startTimecode: x.startTimecode,
        moods: x.moods, audio: x.audio, lanes: x.lanes, notes: rep.notes, report: rep.lines, stamped: x.stamped, testClient: x.testClient,
      };
    },
  },
  {
    name: 'unreal_open',
    description: 'OPEN IN UNREAL: ask the Unreal that drives the panel to open a Level Sequence in Sequencer, and wait for its answer. assetPath: the sequence (/Game/…); default the one the active song\'s last bake wrote (unreal_status bake.last.assetPath). Nothing in the show changes. Refused while the transport plays with TEST LIVE on — Sequencer takes over Unreal\'s editor.',
    inputSchema: obj({ assetPath: str('the Level Sequence, /Game/…; default the one the active song\'s last bake wrote') }),
    run: async (a) => {
      only(a, ['assetPath']);
      if (a.assetPath !== undefined && typeof a.assetPath !== 'string') throw new Error('assetPath must be a string');
      await gate();
      const st = await import('./unrealStore');
      const assetPath = (typeof a.assetPath === 'string' ? a.assetPath.trim() : '') || st.unrealLastBakeAsset();
      if (!assetPath) throw new Error('no Level Sequence to open — pass assetPath, or bake the active song first (unreal_bake)');
      const r = await st.openInUnreal(assetPath);
      if (!r.open) throw new Error(r.error);
      return { assetPath, open: true };
    },
  },
];
