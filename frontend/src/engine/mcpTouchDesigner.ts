/**
 * TOUCHDESIGNER BRIDGE over MCP [Strukture Timeline]: a model does what the panel's buttons do — read the Strukture
 * Timeline component's status and the operators it lists, give a set-list song its scene (scene COMP, TARGET, START
 * TC, the thumbnail's moment) or every song without one (ADD SCENES FOR ALL SONGS), LINK lanes to parameters or CREATE
 * LANES for them, BAKE one song or all, SEND TIMES,
 * grab a THUMBNAIL, PREVIEW a scene, REMOVE one, MEASURE LATENCY and SET it — through the same store (tdStore.ts), so every call shows in the panel
 * and in the LOG, and with FOLLOW THE MODEL the TOUCHDESIGNER BRIDGE panel opens on it. A write connects first when
 * StruKture is not connected yet. TouchDesigner's refusals (REFUSED while show timecode runs, BUSY while a thumbnail is
 * being made) come back as the call's error, in TouchDesigner's own words. A bake while TouchDesigner plays the show
 * waits for confirmLive (it can drop frames there).
 */
import type { McpTool } from './mcp';
import { bool, num, obj, only, str } from './mcpArgs';
import { resolveSongRef } from './songRef';
import { songContextFor } from './songContext';
import { songDataFor, trackLabel, type KfTrack } from './state';
import { notchNorm } from './notchBridge';
import { useApp, type Song } from '@/store/app';
import { useSettings } from '@/settings/settings';
import type { TdBakeReport } from './tdStore';
import type { TdResolvedBinding } from './tdBridge';
import { isTdSceneTemplate, type TdPar, type TdSceneTemplate } from './tdProtocol';

type Store = typeof import('./tdStore');

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const codeOf = (e: unknown) => (e && typeof e === 'object' && typeof (e as { code?: unknown }).code === 'string' ? (e as { code: string }).code : null);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * The store, connected: a write reaches TouchDesigner, so StruKture connects first when it is not connected yet — as a
 * model's connect, which leaves AUTO CONNECT as the user set it.
 */
async function connected(): Promise<Store> {
  const st = await import('./tdStore');
  if (!st.useTouchDesigner.getState().connected) {
    try { await st.connectTd(false, { byModel: true }); } catch (e) { throw new Error(`TouchDesigner does not answer — ${errText(e)}`); }
  }
  return st;
}

/** Scene ids of songs no longer in the set list that a model has been shown (touchdesigner_status, BAKE ALL's wait). */
const shownRemovals = new Set<string>();
const showRemovals = (list: { id: string }[]) => { for (const x of list) shownRemovals.add(x.id); return list; };

/**
 * TouchDesigner's REFUSED and BUSY said as they are; REFUSED with what to do about it (BUSY's own message says it: a
 * thumbnail is being made, try again in a moment); anything else as it was.
 */
function said(e: unknown, refusedHint: string): Error {
  const code = codeOf(e);
  if (code === 'REFUSED') return new Error(`TouchDesigner refused: ${errText(e)} — ${refusedHint}`);
  if (code === 'BUSY') return new Error(`TouchDesigner is busy: ${errText(e)}`);
  return e instanceof Error ? e : new Error(String(e));
}
const WHILE_TIMECODE_RUNS = 'thumbnails and previews wait until show timecode stops (StruKture stopped, under HOLD, or no timecode), so they never disturb a running show';

/** A set-list song by id or name (`songId`). */
function songOf(ref: unknown): Song {
  if (typeof ref !== 'string' || !ref.trim()) throw new Error('songId: a set-list song id (touchdesigner_status lists them) or its name');
  return resolveSongRef(ref).song;
}

/**
 * A lane of the song and its display name (trackLabel: "Track N" for one never named), by id or that name (exact, then
 * letters and digits); a name two lanes go by asks for the id.
 */
function laneOf(song: Song, ref: unknown): { lane: KfTrack; label: string } {
  const want = typeof ref === 'string' ? ref.trim() : '';
  if (!want) throw new Error('laneId: a lane id or name of the song (touchdesigner_status lists its lanes)');
  const tracks = songContextFor(song.id)?.tracks ?? songDataFor(song.id).kfTracks;
  const all = tracks.map((lane, i) => ({ lane, label: trackLabel(lane, i) }));
  const byId = all.find((x) => x.lane.id === want);
  if (byId) return byId;
  const exact = all.filter((x) => x.label === want);
  const hits = exact.length ? exact : all.filter((x) => notchNorm(x.label) === notchNorm(want));
  if (hits.length === 1) return hits[0];
  throw new Error(`no lane "${want}" in ${song.name}${hits.length > 1 ? ' (several match — pass its id)' : ''}`);
}

/** what a new scene COMP is made from (TdSceneTemplate) */
const TEMPLATE_ARG = {
  type: ['string', 'boolean'], enum: ['2d', '3d', 'custom', true, false],
  description: 'what the new scene COMP is made from: "2d" or "3d" (the component\'s 2D or 3D scene template), "custom" (the user\'s own Scene Template), true (TouchDesigner\'s Default Template — the default) or false (an empty COMP)',
};
function templateArg(v: unknown): TdSceneTemplate | undefined {
  if (v === undefined) return undefined;
  if (!isTdSceneTemplate(v)) throw new Error('template: "2d", "3d", "custom", true (the Default Template) or false (an empty COMP)');
  return v;
}

/** an absolute operator path, or '' (to clear) */
function pathArg(name: string, v: unknown): string {
  if (typeof v !== 'string') throw new Error(`${name}: an absolute TouchDesigner path such as /project1/scenes/night_signal, or "" to clear it`);
  const p = v.trim();
  if (p && !p.startsWith('/')) throw new Error(`${name}: "${p}" is not an absolute path — give it from the root, such as /project1/scenes/night_signal`);
  return p;
}

/** Read an operator from TouchDesigner (kept for LINK and CREATE LANES); an operator that is not there is said plainly. */
async function inspectOrSay(st: Store, path: string): Promise<import('./tdProtocol').TdInspect> {
  try { return await st.inspectTdOp(path); } catch (e) {
    if (codeOf(e) === 'NOT_FOUND') throw new Error(`TouchDesigner has no operator at ${path} — touchdesigner_inspect lists a COMP's children`);
    throw e;
  }
}

const PROBLEM: Record<NonNullable<TdResolvedBinding['problem']>, string> = {
  'no-op': 'TouchDesigner has no such operator',
  'no-par': 'the operator has no such parameter',
  'not-drivable': 'the parameter cannot be driven',
  kind: 'the parameter is of another kind now — LINK it again',
  menu: 'the menu lists other entries than when it was LINKed — LINK it again',
};

/** The songs whose scene COMPs the song's own contains, or is inside (by name): absent when neither. */
function sceneOverlap(st: Store, song: Song): { sceneOverlap?: { contains: string[]; inside: string[] } } {
  if (song.filler) return {};
  const o = st.tdSceneOverlapOf(song.id);
  if (!o.contains.length && !o.inside.length) return {};
  const name = (id: string) => useApp.getState().songs.find((s) => s.id === id)?.name ?? id;
  return { sceneOverlap: { contains: o.contains.map(name), inside: o.inside.map(name) } };
}

/** A set-list song as the TOUCHDESIGNER BRIDGE has it: its scene, its lanes' bindings, its state, what TouchDesigner holds. */
function songRow(st: Store, song: Song, number: number, state: string) {
  const record = st.tdRecord(song.id);
  const held = st.useTouchDesigner.getState().status?.scenes.find((x) => x.id === song.id);
  const b = song.filler ? { rows: [], unmatched: [] } : st.tdBindings(song.id);
  return {
    id: song.id, number, name: song.name, ...(song.filler ? { filler: true } : {}), startTc: song.tcOffset || null, state,
    sceneComp: record?.sceneComp ?? null, ...(record?.sceneAssignedBy === 'td' ? { sceneFrom: 'TouchDesigner', sceneAssignedAt: record.sceneAssignedAt ?? null } : {}),
    ...sceneOverlap(st, song), target: record?.target ?? null, thumbAt: record?.thumbAt ?? null,
    ...(() => { const g = song.filler ? null : st.tdGpuSceneOfSong(song.id); return g ? { gpu: { state: g.state, memMb: g.mb, label: g.label } } : {}; })(),
    lanes: b.rows.map((r) => ({
      laneId: r.lane.id, lane: r.label, op: r.binding.op, par: r.binding.par, kind: r.binding.kind, lo: r.binding.lo, hi: r.binding.hi,
      ...(r.binding.menu ? { menu: r.binding.menu } : {}), from: r.from === 'saved' ? 'LINK' : 'lane name', ...(r.problem ? { problem: PROBLEM[r.problem] } : {}),
      ...(r.alt ? { alsoReadsAs: r.alt } : {}),
    })),
    unmatched: b.unmatched,
    ...(() => {
      if (song.filler) return {};
      const out = st.tdBindingsOutsideOf(song.id);
      const n = st.tdBindingsOutsideInTd(song.id);
      const foreign = st.tdForeignLanes(song.id);
      return {
        ...(out.length || n ? { bindingsOutsideScene: { lanes: out, ...(n ? { touchDesignerCounts: n } : {}) } } : {}),
        ...(foreign.length ? { namedForAnotherScene: foreign } : {}),
      };
    })(),
    lastBake: record?.bake ?? null,
    ...(state === 'INCOMPLETE' && record?.bake?.leftOut ? { leftOut: record.bake.leftOut } : {}),
    inTouchDesigner: held ? {
      startTc: held.startTc, length: held.length, rate: held.rate, channels: held.channels, keys: held.keys, bakedAt: held.bakedAt, worstError: held.worstError,
      thumb: held.thumb, thumbAt: held.thumbAt, editedInTd: held.editedInTd,
      missing: held.missing.map((c) => record?.bake?.lanes?.[c] ? `${c} (${record.bake.lanes[c]})` : c),
    } : null,
  };
}

function rowOf(st: Store, songId: string) {
  const songs = useApp.getState().songs;
  const i = songs.findIndex((s) => s.id === songId);
  return songRow(st, songs[i], i + 1, st.tdSongStates()[songId] ?? 'NOT BAKED');
}

const parOut = (p: TdPar) => ({
  name: p.name, label: p.label, page: p.page, kind: p.kind, drivable: p.drivable, ...(p.reason ? { reason: p.reason } : {}), mode: p.mode,
  range: [p.normMin, p.normMax], clamp: [p.clampMin ? p.min : null, p.clampMax ? p.max : null], ...(p.menuNames ? { menu: p.menuNames } : {}),
});

const bakeOut = (r: TdBakeReport) => ({
  songId: r.songId, song: useApp.getState().songs.find((s) => s.id === r.songId)?.name ?? r.songId, ok: r.ok, channels: r.channels, keys: r.keys,
  worstError: r.worstError, verified: r.verified, refused: r.refused, ...(r.error ? { error: r.error } : {}),
  ...(r.sidecar ? { sidecar: r.sidecar, warning: `it plays, but ${r.sidecar}` } : {}),
  ...(r.warnings?.length ? { warnings: r.warnings.map((w) => `TouchDesigner: ${w}`) } : {}),
  ...(r.notes?.length ? { notes: r.notes } : {}),
});

/** what a scene COMP change did to the song's lanes (the store's lastRepoint), absent when it moved none */
function repointOut(st: Store, songId: string) {
  const r = st.useTouchDesigner.getState().lastRepoint;
  return r && r.songId === songId ? {
    repointed: {
      from: r.from, to: r.to, moved: r.moved, ...(r.moved.some((m) => !m.checked) ? { unchecked: r.moved.filter((m) => !m.checked).length } : {}),
      left: r.left, renamed: r.renamed, ...(r.target ? { target: r.target } : {}),
    },
  } : {};
}

/** A scene TouchDesigner holds by its id or name, else a set-list song's id; null when neither. */
function sceneIdOf(st: Store, ref: string): { id: string; name: string } | null {
  const scenes = st.useTouchDesigner.getState().status?.scenes ?? [];
  const q = ref.trim();
  const hit = scenes.find((x) => x.id === q) ?? scenes.find((x) => x.name.toLowerCase() === q.toLowerCase());
  if (hit) return { id: hit.id, name: hit.name };
  try { const s = resolveSongRef(q).song; return { id: s.id, name: s.name }; } catch { return null; }
}

export const TOUCHDESIGNER_TOOLS: McpTool[] = [
  {
    name: 'touchdesigner_status',
    description: 'The TOUCHDESIGNER BRIDGE as it stands, without changing anything: the connection (host, port, whether a PIN is set, connected, the connection\'s trouble) and lastActionError (the last action TouchDesigner refused or that failed), the Strukture Timeline component\'s status (TouchDesigner version, project and whether it was saved, its Show Rate — rate, the frames per second scenes are baked and played at, showRate its setting, cookRate TouchDesigner\'s, showRateHint what to do when it is not the set list\'s timecode rate —, the clock: source and sourceLabel (LTC/MTC, ART-NET, INTERNAL, PROJECT, CHOP SECONDS), LOCKED / FREEWHEEL / LOST / INTERNAL, held, timecode and its fps against the set list\'s, latencyMs (its Latency), glitches (timecode readings it refused), jumps (timecode jumps it followed, confirmed: a cue, a skip), dropouts, the active and next scene, the preview it plays, output — the resolution every scene renders at (w, h, label such as "1920×1080 · 16:9", fit) when the component has one —, gpu — how it loads and unloads scene COMPs (controlCook, unload, method, budgetMs, prerollSec, delayFrames), each scene COMP\'s state (live, preroll, tail, unloading, unloaded, loaded) and memMb with the songs it shows, and the card (name, label such as "GPU 52% · 6.2/23.9 GB · 62°C", load, VRAM, temperature, power; hot with why at load 90 %, VRAM 90 % or 85 °C: tell the user) —, sceneOverlaps — scene COMPs TouchDesigner sees inside another song\'s (song, comp, contains) —, showRunning — whether it plays the show now, when a bake waits for confirmLive — parameters overridden by hand, its status sentence), every set-list song in order with its state (BAKED, STALE, INCOMPLETE — bound lanes left out, named in leftOut —, NOT BAKED, NO LANES), scene COMP, TARGET, Start TC, thumbnail moment, which lanes drive which parameters (LINK, or by the lane\'s name — the short "<scene COMP name> › <par>" CREATE LANES gives or the long "<op> › <par> [lo..hi]" —, a problem when TouchDesigner says the parameter is not there), lanes that bind to nothing, the last bake and what TouchDesigner holds of it, sceneFrom: "TouchDesigner" when someone gave the song its scene COMP in TouchDesigner (StruKture took it: given after StruKture\'s own choice reached TouchDesigner), bindingsOutsideScene — lanes driving operators outside its scene COMP (TouchDesigner may not cook or show them: a SHOW CHECK problem), namedForAnotherScene — lanes named for another song\'s scene COMP that bind to nothing, a lane\'s alsoReadsAs when its name reads two ways, sceneOverlap when its scene COMP contains or is inside other songs\' (it can black their scenes out; StruKture\'s own assignments and what TouchDesigner reports), gpu — its scene COMP\'s GPU state and memory in TouchDesigner; plannedRemovals — scenes TouchDesigner holds of songs no longer in the set list (BAKE ALL removes them); setList — when TouchDesigner last took the set list, and componentTooOld when its component cannot (GET COMPONENT); lastAddScenes. Read it before and after the other touchdesigner_ tools.',
    inputSchema: obj({}),
    run: async (a) => {
      only(a, []);
      const st = await import('./tdStore');
      const s = st.useTouchDesigner.getState();
      const states = st.tdSongStates();
      const songs = useApp.getState().songs;
      const td = s.status;
      const name = (id: string) => songs.find((x) => x.id === id)?.name ?? td?.scenes.find((x) => x.id === id)?.name ?? id;
      const { tdGpuOf, tdOutputOf, tdPreviewOf, tdShowRateHint, tdShowRateMismatch, tdShowRunning, tdSourceLabel } = await import('./tdBridge');
      const pv = tdPreviewOf(td);
      const out = tdOutputOf(td);
      const gpu = tdGpuOf(td);
      const rateOff = tdShowRateMismatch(td, useSettings.getState().set.fps);
      return {
        connection: { host: s.host, port: s.port, pinSet: !!s.pin, connected: s.connected, error: s.error || null, busy: s.busy, progress: s.progress },
        lastActionError: s.actionError,
        touchdesigner: td ? {
          component: td.component, td: td.td, project: td.project, projectSaved: td.projectSaved, name: td.name, rate: td.rate,
          showRate: td.showRate ?? null, cookRate: td.cookRate ?? null, showRateHint: rateOff ? tdShowRateHint(rateOff) : null,
          clock: { ...td.clock, jumps: td.clock.jumps ?? null, sourceLabel: tdSourceLabel(td.clock.source) }, setListFps: useSettings.getState().set.fps, showRunning: tdShowRunning(td),
          active: td.active ? { ...td.active, song: name(td.active.id) } : null, next: td.next ? { ...td.next, song: name(td.next.id) } : null,
          preview: pv ? { ...pv, song: name(pv.id) } : null,
          output: out ? { w: out.w, h: out.h, label: out.label, ...(out.fit ? { fit: out.fit } : {}) } : null,
          gpu: td.gpu ? {
            controlCook: td.gpu.controlCook, unload: td.gpu.unload, method: td.gpu.method, budgetMs: td.gpu.budgetMs, prerollSec: td.gpu.prerollSec, delayFrames: td.gpu.delayFrames,
            card: gpu ? { name: gpu.name, source: gpu.source, label: gpu.label, loadPct: gpu.loadPct, vramUsedGb: gpu.vramUsedGb, vramTotalGb: gpu.vramTotalGb, tempC: gpu.tempC, powerW: gpu.powerW, hot: gpu.hot, ...(gpu.hot ? { why: gpu.why } : {}) } : null,
            scenes: Array.isArray(td.gpu.scenes) ? td.gpu.scenes.map((x) => ({ comp: x.comp, state: x.state, memMb: x.mem_mb, songs: songs.filter((sg) => st.tdRecord(sg.id)?.sceneComp === x.comp).map((sg) => sg.name) })) : [],
          } : null,
          sceneOverlaps: Array.isArray(td.sceneOverlaps) ? td.sceneOverlaps.map((o) => ({ song: name(o.song), songId: o.song, comp: o.comp, contains: (o.contains ?? []).map((id) => ({ songId: id, song: name(id) })) })) : null,
          scenes: td.scenes.length, overridden: td.overridden, status: td.status,
        } : null,
        songs: songs.map((song, i) => songRow(st, song, i + 1, states[song.id])),
        plannedRemovals: showRemovals(st.plannedRemovals()),
        lastBake: s.lastBake ? bakeOut(s.lastBake) : null,
        lastBakeAll: s.lastBakeAll,
        lastLatencyMeasure: s.latency,
        setList: { sentAt: s.setlistSentAt, componentTooOld: s.setlistTooOld },
        lastAddScenes: s.lastAddScenes,
        selected: s.selected,
        hint: s.connected
          ? 'touchdesigner_inspect { op } lists a COMP\'s parameters and child COMPs; touchdesigner_scene gives a song its scene COMP; touchdesigner_bind / touchdesigner_create_lanes bind lanes; touchdesigner_bake bakes'
          : 'not connected — touchdesigner_inspect or any write connects to the Strukture Timeline component (127.0.0.1:47940 by default)',
      };
    },
  },
  {
    name: 'touchdesigner_open',
    description: 'OPEN IN TOUCHDESIGNER: start TouchDesigner on this computer with a project (.toe). path: its absolute path; default the TOUCHDESIGNER PROJECT this StruKture project remembers (⚙ CONNECTION) — a path given becomes the remembered one once it opens. StruKture finds TouchDesigner (the program Windows opens a .toe with, else C:\\Program Files\\Derivative\\TouchDesigner\\bin\\TouchDesigner.exe) and says so when it is not installed. When the connected Strukture Timeline component already answers from that project nothing is started (alreadyOpen: true). After a start AUTO CONNECT is on and StruKture keeps asking until the component answers. Nothing in the show changes.',
    inputSchema: obj({ path: str('absolute path of the .toe; default the remembered TOUCHDESIGNER PROJECT') }),
    run: async (a) => {
      only(a, ['path']);
      if (a.path !== undefined && typeof a.path !== 'string') throw new Error('path: the absolute path of a TouchDesigner project (.toe)');
      const st = await import('./tdStore');
      const r = await st.openTdProject(typeof a.path === 'string' && a.path.trim() ? a.path : undefined);
      const s = st.useTouchDesigner.getState();
      return {
        ...r, connected: s.connected, autoConnect: s.autoConnect,
        hint: r.alreadyOpen
          ? 'TouchDesigner has it open and the component answers: touchdesigner_status reads it'
          : 'TouchDesigner takes a few seconds to start: poll touchdesigner_status until connection.connected is true. If it stays false, the project has no Strukture Timeline component yet — GET COMPONENT in ⚙ CONNECTION shows strukture_timeline.tox: load it into the project, switch its Server on and save the project',
      };
    },
  },
  {
    name: 'touchdesigner_inspect',
    description: 'Connect (when not yet) and read an operator from TouchDesigner, changing nothing there: its parameters a lane can drive — name, label, page, kind (float / int / toggle / menu, null when it cannot be driven, with the reason), its slider range, its clamp, a menu\'s entries, its mode — and its child COMPs (to pick a scene COMP or a TARGET). op: an absolute path (/project1/scenes/night_signal). A COMP lists its custom parameters; all: true lists every numeric, toggle and menu parameter (a non-COMP operator always does). StruKture keeps what it read for LINK and CREATE LANES.',
    inputSchema: obj({ op: str('absolute operator path, such as /project1/scenes/night_signal'), all: bool('every numeric, toggle and menu parameter, not only a COMP\'s custom ones') }, ['op']),
    run: async (a) => {
      only(a, ['op', 'all']);
      const path = pathArg('op', a.op);
      if (!path) throw new Error('op: an absolute operator path, such as /project1/scenes/night_signal');
      if (a.all !== undefined && typeof a.all !== 'boolean') throw new Error('all: true or false');
      const st = await connected();
      const full = await inspectOrSay(st, path);
      let shown = full;
      if (a.all !== true) {
        const { tdInspect } = await import('./tdApi');
        const s = st.useTouchDesigner.getState();
        shown = await tdInspect({ host: s.host, port: s.port, pin: s.pin }, path, false);
      }
      return {
        path: shown.path, name: shown.name, type: shown.type, pars: shown.pars.map(parOut), children: shown.children,
        hint: 'touchdesigner_bind { songId, laneId, op, par } links a lane; touchdesigner_create_lanes { songId, op, pars } makes lanes named "<scene COMP name> › <par>", bound; touchdesigner_shorten_lanes shortens older long names',
      };
    },
  },
  {
    name: 'touchdesigner_scene',
    description: 'Give a set-list song its scene, or change it. sceneComp: the COMP in TouchDesigner that shows the song (checked against TouchDesigner when connected; "" clears it); newSceneComp: true — TouchDesigner makes a new scene COMP named after the song under its Scenes root and it becomes the song\'s (the only option here that changes TouchDesigner), made from template: "2d" or "3d" (the component\'s 2D or 3D scene template), "custom" (the user\'s own Scene Template), true (TouchDesigner\'s Default Template, the default) or false (an empty COMP) — a component that takes only true and false (1.2.0) is asked for true instead and a warning says so, and 1.1.0 copies its template for every choice; while TouchDesigner plays the show it is refused unless confirmLive: true (making it holds TouchDesigner\'s main thread and can drop frames: tell the user, pass confirmLive only when they agree); target: the COMP bare operator names in lane names are under; startTc: HH:MM:SS:FF — the song\'s set-list TC offset, where its scene starts on show timecode (TouchDesigner takes it with the next bake or touchdesigner_send_times); thumbAt: the song second the thumbnail is taken at (null forgets it). Saved with the project. Giving a song another scene COMP (sceneComp or newSceneComp) moves its lanes bound to the old one or inside it to the same paths under the new one, in the same undo step — checked against TouchDesigner when it answers (else unchecked), StruKture\'s own lane names ("<scene COMP name> › <par>") following — and comes back as repointed (moved, left and why, renamed); a lane whose parameter the new COMP lacks stays on the old one, in warnings: tell the user. A scene COMP that contains another song\'s scene COMP, or is inside one, is taken but comes back with warnings: TouchDesigner switches a scene COMP off while its song does not play, which can black out the scene inside it — tell the user, and give each song a COMP of its own, side by side.',
    inputSchema: obj({
      songId: str('set-list song id or name'), sceneComp: str('absolute path of the scene COMP, "" to clear'), target: str('absolute path of the COMP bare names are under, "" to clear'),
      newSceneComp: bool('TouchDesigner makes a new scene COMP for the song'), template: TEMPLATE_ARG, startTc: str('HH:MM:SS:FF at the set list\'s rate'),
      confirmLive: bool('with newSceneComp: make it while TouchDesigner plays the show (after the user agreed: it can drop frames there)'),
      thumbAt: { type: ['number', 'null'], description: 'song seconds the thumbnail is taken at; null forgets it' },
    }, ['songId']),
    run: async (a) => {
      only(a, ['songId', 'sceneComp', 'target', 'newSceneComp', 'template', 'startTc', 'thumbAt', 'confirmLive']);
      if (a.confirmLive !== undefined && typeof a.confirmLive !== 'boolean') throw new Error('confirmLive: true or false');
      if (a.confirmLive !== undefined && a.newSceneComp !== true) throw new Error('confirmLive goes with newSceneComp: true');
      const song = songOf(a.songId);
      if (song.filler) throw new Error(`${song.name} is a filler — it has no scene`);
      if (a.newSceneComp !== undefined && typeof a.newSceneComp !== 'boolean') throw new Error('newSceneComp: true or false');
      if (a.newSceneComp === true && a.sceneComp !== undefined) throw new Error('give sceneComp or newSceneComp, not both');
      const template = templateArg(a.template);
      if (template !== undefined && a.newSceneComp !== true) throw new Error('template goes with newSceneComp: true');
      const sceneComp = a.sceneComp === undefined ? undefined : pathArg('sceneComp', a.sceneComp);
      const target = a.target === undefined ? undefined : pathArg('target', a.target);
      if (a.startTc !== undefined && typeof a.startTc !== 'string') throw new Error('startTc: HH:MM:SS:FF');
      if (a.thumbAt !== undefined && a.thumbAt !== null && !(isNum(a.thumbAt) && a.thumbAt >= 0)) throw new Error('thumbAt: song seconds, 0 or more, or null');
      if (sceneComp === undefined && target === undefined && a.newSceneComp !== true && a.startTc === undefined && a.thumbAt === undefined) {
        throw new Error('nothing to change — give sceneComp, newSceneComp, target, startTc or thumbAt');
      }
      const st = await import('./tdStore');
      st.selectTdSong(song.id);
      const notes: string[] = [];
      // the song's own settings first: a bad Start TC changes nothing
      if (typeof a.startTc === 'string') st.setStartTc(song.id, a.startTc);
      if (a.thumbAt !== undefined) st.setTdThumbAt(song.id, a.thumbAt as number | null);
      // what this call moves of the song's lanes (a scene COMP change re-points them): the store's lastRepoint, if new
      const repointBefore = st.useTouchDesigner.getState().lastRepoint;
      // TouchDesigner: a new scene COMP needs it; a path given is checked when it answers
      let made: Awaited<ReturnType<Store['newSceneComp']>> | null = null;
      if (a.newSceneComp === true) {
        try { made = await (await connected()).newSceneComp(song.id, template, { confirmLive: a.confirmLive === true }); } catch (e) {
          if (codeOf(e) === 'LIVE') throw new Error(`${errText(e)}. Nothing was made. Tell the user; call again with confirmLive: true only if they want the scene COMP made now (or once StruKture is stopped)`);
          throw e;
        }
      }
      if (!made && (sceneComp || target) && !st.useTouchDesigner.getState().connected) {
        try { await st.connectTd(true); } catch (e) { notes.push(`TouchDesigner does not answer (${errText(e)}): the paths were saved without being checked`); }
      }
      const live = st.useTouchDesigner.getState().connected;
      if (live && sceneComp) await inspectOrSay(st, sceneComp);
      if (live && target) await inspectOrSay(st, target);
      // the lanes bound under the old scene COMP move to the new one, checked against TouchDesigner when it answers
      if (sceneComp !== undefined) await st.assignSceneComp(song.id, sceneComp);
      if (target !== undefined) await st.setTarget(song.id, target);
      const r = st.useTouchDesigner.getState().lastRepoint;
      const moved = r !== repointBefore && r?.songId === song.id ? repointOut(st, song.id) : {};
      // taken all the same: a scene COMP that holds (or is inside) another song's can black that scene out; what
      // TouchDesigner noticed making a new one, in its words; lanes left on the old scene COMP
      const left = r !== repointBefore && r?.songId === song.id ? r.left.map((l) => `${l.lane} still drives ${l.op} › ${l.par} — ${l.reason}`) : [];
      const warnings = [...st.tdSceneOverlapWarnings(song.id), ...(made?.note ? [made.note] : []), ...(made?.warnings ?? []).map((w) => `TouchDesigner: ${w}`), ...left];
      return {
        song: rowOf(st, song.id), ...(made?.template !== undefined ? { madeFrom: made.template } : {}), ...moved, ...(notes.length ? { notes } : {}), ...(warnings.length ? { warnings } : {}),
        hint: 'touchdesigner_bake { songId } bakes the song into its scene; touchdesigner_send_times sends a moved Start TC without new keys',
      };
    },
  },
  {
    name: 'touchdesigner_add_scenes',
    description: 'ADD SCENES FOR ALL SONGS: every set-list song without a scene COMP (FILLER slots aside) gets a new one TouchDesigner makes, named after the song under its Scenes Root — made from template — one song at a time, each becoming the song\'s scene COMP (saved with the project). Songs that have one are skipped. Returns made (song and path), skipped (and why) and failed (in TouchDesigner\'s words: the other songs go on); stops at the first song TouchDesigner does not answer for (stoppedAt). template: "2d" or "3d" (the component\'s 2D or 3D scene template), "custom" (the user\'s own Scene Template), true (TouchDesigner\'s Default Template, the default) or false (empty COMPs) — a component that takes only true and false (1.2.0) is asked for true instead and a warning says so, and 1.1.0 copies its template for every choice. While TouchDesigner plays the show (touchdesigner_status showRunning) it is refused unless confirmLive: true — making COMPs holds TouchDesigner\'s main thread and can drop frames on the show output: tell the user, and pass confirmLive only when they agree. Then link lanes and bake.',
    inputSchema: obj({
      template: TEMPLATE_ARG,
      confirmLive: bool('make them while TouchDesigner plays the show (after the user agreed: it can drop frames there)'),
    }),
    run: async (a) => {
      only(a, ['template', 'confirmLive']);
      const template = templateArg(a.template);
      if (a.confirmLive !== undefined && typeof a.confirmLive !== 'boolean') throw new Error('confirmLive: true or false');
      const st = await connected();
      let r: Awaited<ReturnType<Store['addTdScenesForAll']>>;
      try { r = await st.addTdScenesForAll({ confirmLive: a.confirmLive === true, ...(template !== undefined ? { template } : {}) }); } catch (e) {
        if (codeOf(e) === 'LIVE') throw new Error(`${errText(e)}. Nothing was made. Tell the user; call again with confirmLive: true only if they want the scene COMPs made now (or once StruKture is stopped)`);
        throw e;
      }
      const songs = useApp.getState().songs;
      const nameOf = (id: string) => songs.find((s) => s.id === id)?.name ?? id;
      // a new COMP made inside another song's scene COMP (its Scenes Root is one) can be blacked out with it
      const warnings = [...new Set(r.made.flatMap((x) => [...st.tdSceneOverlapWarnings(x.songId), ...(x.warnings ?? []).map((w) => `${x.name} — TouchDesigner: ${w}`)]))];
      return {
        done: !r.failed.length && !r.stoppedAt, made: r.made, skipped: r.skipped, failed: r.failed, ...(warnings.length ? { warnings } : {}),
        ...(r.stoppedAt ? { stoppedAt: { id: r.stoppedAt, song: nameOf(r.stoppedAt) }, error: `TouchDesigner did not answer at ${nameOf(r.stoppedAt)}: nothing after it was tried` } : {}),
        hint: r.made.length ? 'touchdesigner_create_lanes / touchdesigner_bind link lanes to the new COMPs\' parameters; touchdesigner_bake { all: true } bakes every song with a scene' : 'every set-list song has a scene COMP',
      };
    },
  },
  {
    name: 'touchdesigner_bind',
    description: 'LINK a KEYFRAMES lane of a set-list song to a TouchDesigner parameter (saved with the project; TouchDesigner changes at the next bake). op + par: the operator (an absolute path, or a name under the song\'s TARGET) and its parameter (name or label) — a float takes the lane\'s 0..1 onto lo..hi (default the parameter\'s slider range), a toggle, integer or menu steps through its values. lo + hi alone: a new range for a lane already bound (LINKed or by its name). unlink: true — the lane drives nothing (a lane named "<scene COMP name> › <par>" or "<op> › <par>" still binds by its name). Connects first; reads the operator from TouchDesigner.',
    inputSchema: obj({
      songId: str('set-list song id or name'), laneId: str('lane id or name'), op: str('operator: absolute path, or a name under the song\'s TARGET'), par: str('parameter name or label'),
      lo: num('parameter value at lane 0'), hi: num('parameter value at lane 1'), unlink: bool('true: take the lane\'s LINK away'),
    }, ['songId', 'laneId']),
    run: async (a) => {
      only(a, ['songId', 'laneId', 'op', 'par', 'lo', 'hi', 'unlink']);
      const song = songOf(a.songId);
      const { lane, label } = laneOf(song, a.laneId);
      if (a.unlink !== undefined && typeof a.unlink !== 'boolean') throw new Error('unlink: true or false');
      for (const k of ['lo', 'hi'] as const) if (a[k] !== undefined && !isNum(a[k])) throw new Error(`${k}: a number`);
      const lo = a.lo as number | undefined, hi = a.hi as number | undefined;
      const st = await import('./tdStore');
      st.selectTdSong(song.id);
      if (a.unlink === true) {
        if (a.op !== undefined || a.par !== undefined || lo !== undefined || hi !== undefined) throw new Error('unlink takes no op, par, lo or hi');
        st.unlinkLane(song.id, lane.id);
        return { unlinked: label, song: rowOf(st, song.id) };
      }
      if (a.op === undefined && a.par === undefined) {
        if (lo === undefined || hi === undefined) throw new Error('give op and par to LINK, lo and hi to change the range of a lane already bound, or unlink: true');
        st.setBindingRange(song.id, lane.id, lo, hi);
        return { range: [lo, hi], lane: label, song: rowOf(st, song.id) };
      }
      if (typeof a.op !== 'string' || !a.op.trim() || typeof a.par !== 'string' || !a.par.trim()) throw new Error('op and par go together: the operator and its parameter');
      const { resolveOpPath } = await import('./tdBridge');
      const path = resolveOpPath(a.op, st.tdRecord(song.id)?.target ?? null);
      if (!path) throw new Error(`${a.op} is a bare name and ${song.name} has no TARGET — give the operator's absolute path, or set the TARGET (touchdesigner_scene { target })`);
      await connected();
      await inspectOrSay(st, path);
      const b = st.linkLane(song.id, lane.id, a.op, a.par, { lo, hi });
      return { linked: `${label} → ${b.op} › ${b.par}`, binding: b, song: rowOf(st, song.id) };
    },
  },
  {
    name: 'touchdesigner_create_lanes',
    description: 'CREATE LANES in a set-list song: a KEYFRAMES lane for each named parameter of an operator TouchDesigner lists, named short — "<scene COMP name> › <par label>", or "<scene COMP name> › <path under it> › <par label>" for an operator inside the song\'s scene COMP (an operator elsewhere by its path under the TARGET) — with its binding (operator, parameter, kind, range, menu) stored on the lane as touchdesigner_bind stores one: a float on its slider range; a toggle, integer or menu as a stepped CHOICE lane. A name another lane has gets the parameter\'s name, then a number, after it. One undo step; nothing changes in TouchDesigner until a bake. op: absolute path, or a name under the song\'s TARGET; pars: parameter names or labels. A parameter that cannot be driven, or that a lane drives already, is skipped with the reason.',
    inputSchema: obj({
      songId: str('set-list song id or name'), op: str('operator: absolute path, or a name under the song\'s TARGET'),
      pars: { type: 'array', items: { type: 'string' }, description: 'parameter names or labels' },
    }, ['songId', 'op', 'pars']),
    run: async (a) => {
      only(a, ['songId', 'op', 'pars']);
      const song = songOf(a.songId);
      if (song.filler) throw new Error(`${song.name} is a filler — it has no lanes`);
      if (typeof a.op !== 'string' || !a.op.trim()) throw new Error('op: the operator whose parameters get lanes');
      if (!Array.isArray(a.pars) || !a.pars.length || !a.pars.every((p) => typeof p === 'string' && p.trim())) throw new Error('pars: one or more parameter names');
      const pars = (a.pars as string[]).map((p) => p.trim());
      const st = await import('./tdStore');
      st.selectTdSong(song.id);
      const { resolveOpPath } = await import('./tdBridge');
      const path = resolveOpPath(a.op, st.tdRecord(song.id)?.target ?? null);
      if (!path) throw new Error(`${a.op} is a bare name and ${song.name} has no TARGET — give the operator's absolute path, or set the TARGET (touchdesigner_scene { target })`);
      await connected();
      await inspectOrSay(st, path);
      const r = st.createTdLanes(song.id, a.op, pars);
      return {
        created: r.created.map((c) => c.name), lanes: r.created, skipped: r.skipped.map((s) => ({ par: s.par, reason: s.why })), song: rowOf(st, song.id),
        hint: 'key the lanes in KEYFRAMES (set_keyframes), then touchdesigner_bake { songId }',
      };
    },
  },
  {
    name: 'touchdesigner_shorten_lanes',
    description: 'SHORTEN LANE NAMES in a set-list song (lanes made before the short names): each lane bound by its name — "<op> › <par> [lo..hi]" — gets its binding stored on it exactly as it binds now, then the short name CREATE LANES gives ("<scene COMP name> › <par label>", "<scene COMP name> › <path under it> › <par label>"); a lane LINKed under the long name of its own binding takes the short name too. A bake after makes the same channels, keys and values, under the new names (BAKE again so TouchDesigner shows them). Reads the song\'s operators from TouchDesigner first; a lane whose operator TouchDesigner does not list, or that binds with a problem, is left as it is and named. One undo step; logged. Returns renamed (from → to), linked (lanes already short, now LINKED) and skipped.',
    inputSchema: obj({ songId: str('set-list song id or name') }, ['songId']),
    run: async (a) => {
      only(a, ['songId']);
      const song = songOf(a.songId);
      if (song.filler) throw new Error(`${song.name} is a filler — it has no lanes`);
      const st = await connected();
      st.selectTdSong(song.id);
      const r = await st.shortenTdLaneNames(song.id);
      return {
        ...r, song: rowOf(st, song.id),
        hint: r.renamed.length ? 'touchdesigner_bake { songId } bakes the song again so TouchDesigner shows the new names (the keys are the same)' : 'no lane of this song needed a shorter name',
      };
    },
  },
  {
    name: 'touchdesigner_bake',
    description: 'BAKE into TouchDesigner. songId: one song — its bound lanes, as the song keeps them (MOODS are a live layer and never baked), become TouchDesigner keys in its scene (sent whole: the old scene plays until the new one is in), audited at every frame of TouchDesigner\'s rate before anything is sent and read back through TouchDesigner after; returns channels, keys, worst error, the read-back, a sidecar warning when the scene plays but its backup file beside the project could not be written, and warnings — what TouchDesigner noticed about the scene it took, in its words (it plays all the same: tell the user). A bound lane TouchDesigner cannot take (no such operator or parameter, export or expression mode, another kind) is left out: the rest is sent and the call fails naming them — the scene is INCOMPLETE until they bake. A song with a scene and no bound lane bakes a scene of no lanes (its COMP switches on). all: true — BAKE ALL makes TouchDesigner match the set list: every song with a scene, in set-list order, then the set list\'s order, Start TCs and lengths; scenes of songs no longer in the set list are removed — without confirmRemove: true, while there are any, nothing changes and the call returns them in plannedRemovals: tell the user which scenes go, then call again with confirmRemove: true. Stops at the first song TouchDesigner does not answer for. While TouchDesigner plays the show (touchdesigner_status showRunning: show timecode runs, or its internal show clock plays) a bake is refused unless confirmLive: true — taking a scene holds TouchDesigner\'s main thread and can drop frames on the show output: tell the user, and pass confirmLive only when they agree. Give songId or all, not both.',
    inputSchema: obj({
      songId: str('set-list song id or name'), all: bool('BAKE ALL'), confirmRemove: bool('BAKE ALL may remove the scenes in plannedRemovals (after telling the user)'),
      confirmLive: bool('bake while TouchDesigner plays the show (after the user agreed: it can drop frames there)'),
    }),
    run: async (a) => {
      only(a, ['songId', 'all', 'confirmRemove', 'confirmLive']);
      if (a.all !== undefined && typeof a.all !== 'boolean') throw new Error('all: true or false');
      if (a.confirmRemove !== undefined && typeof a.confirmRemove !== 'boolean') throw new Error('confirmRemove: true or false');
      if (a.confirmLive !== undefined && typeof a.confirmLive !== 'boolean') throw new Error('confirmLive: true or false');
      const confirmLive = a.confirmLive === true;
      const live = (e: unknown): Error => (codeOf(e) === 'LIVE' ? new Error(`${errText(e)}. Nothing was baked. Tell the user; call again with confirmLive: true only if they want it baked now (or once StruKture is stopped)`) : e instanceof Error ? e : new Error(String(e)));
      const all = a.all === true;
      if (all && a.songId !== undefined) throw new Error('give songId or all, not both');
      if (!all && a.songId === undefined) throw new Error('give songId (one song) or all: true (BAKE ALL)');
      if (!all && a.confirmRemove !== undefined) throw new Error('confirmRemove goes with all: true');
      if (!all) {
        const song = songOf(a.songId);
        const st = await connected();
        st.selectTdSong(song.id);
        let r: TdBakeReport;
        try { r = await st.bakeTdSong(song.id, { confirmLive }); } catch (e) { throw live(e); }
        if (!r.ok) {
          const left = r.refused.length && !(r.error ?? '').includes('left out') ? ` · left out: ${r.refused.map((x) => `${x.lane}: ${x.reason}`).join('; ')}` : '';
          const said = r.warnings?.length ? ` · TouchDesigner: ${r.warnings.join('; ')}` : '';
          throw new Error(`${r.error ?? 'BAKE failed'}${left}${said}`);
        }
        return { ...bakeOut(r), song: rowOf(st, song.id) };
      }
      const st = await connected();
      const removals = st.plannedRemovals();
      const waitFor = (message: string) => ({ done: false, plannedRemovals: showRemovals(st.plannedRemovals()), message });
      // removing scenes the user was never told of is not confirmed: the list comes back first
      if (a.confirmRemove === true && removals.some((x) => !shownRemovals.has(x.id))) {
        return waitFor('Nothing changed: these scenes of songs no longer in the set list were not shown before. Tell the user which scenes go, then call touchdesigner_bake { all: true, confirmRemove: true }.');
      }
      let r: Awaited<ReturnType<Store['bakeTdAll']>>;
      try { r = await st.bakeTdAll({ confirmRemove: a.confirmRemove === true, confirmLive }); } catch (e) { throw live(e); }
      if (r.stoppedAt === 'confirm') {
        return waitFor('Nothing changed. BAKE ALL makes TouchDesigner match the set list, so it would remove these scenes of songs no longer in the set list. Tell the user which scenes go, then call touchdesigner_bake { all: true, confirmRemove: true }.');
      }
      const songs = useApp.getState().songs;
      const nameOf = (id: string) => songs.find((s) => s.id === id)?.name ?? removals.find((x) => x.id === id)?.name ?? id;
      const stopped = r.stoppedAt ? { id: r.stoppedAt, name: nameOf(r.stoppedAt) } : null;
      return {
        done: !stopped && !r.timesError && r.reports.every((x) => x.ok),
        baked: r.reports.map(bakeOut),
        removed: r.removed.map((id) => ({ id, name: nameOf(id) })),
        skipped: r.skipped.map((x) => ({ songId: x.songId, song: nameOf(x.songId), reason: x.reason })),
        ...(stopped ? {
          stoppedAt: stopped,
          error: r.stopReason ? `stopped at ${stopped.name}: ${r.stopReason} — nothing after it was baked. Call again with confirmLive: true only if the user wants it baked now`
            : `TouchDesigner did not answer at ${stopped.name}: nothing after it was baked, and it is not marked BAKED${st.useTouchDesigner.getState().error ? ` (${st.useTouchDesigner.getState().error})` : ''}`,
        } : {}),
        ...(r.timesError ? { timesError: r.timesError, warning: `the songs baked, but the set list's order, Start TCs and lengths did not go over (${r.timesError}): touchdesigner_send_times` } : {}),
      };
    },
  },
  {
    name: 'touchdesigner_send_times',
    description: 'SEND TIMES: the set list\'s order, every song\'s Start TC (its TC offset) and its length to the scenes TouchDesigner holds, without new keys — after a Start TC moved or the set list changed. A length runs to the next set-list song\'s Start TC at most (whether that song has a scene or not), so TouchDesigner never plays a scene on into the next song. Returns the songs updated, scene ids TouchDesigner does not hold, and a sidecar warning per scene whose new Start TC plays but whose backup file could not be updated.',
    inputSchema: obj({}),
    run: async (a) => {
      only(a, []);
      const st = await connected();
      const r = await st.sendTdTimes();
      const songs = useApp.getState().songs;
      const nameOf = (id: string) => songs.find((s) => s.id === id)?.name ?? id;
      return {
        updated: r.updated.map((id) => ({ id, song: nameOf(id) })), unknown: r.unknown,
        ...(r.sidecar ? { sidecar: Object.entries(r.sidecar).map(([id, why]) => ({ id, song: nameOf(id), warning: `the new Start TC plays, but ${why}` })) } : {}),
      };
    },
  },
  {
    name: 'touchdesigner_thumbnail',
    description: 'THUMBNAIL: TouchDesigner grabs a still of a song\'s scene at `at` song seconds (default the song\'s thumbnail moment, else 5) and keeps it beside its project; StruKture keeps the moment with the song and shows the still in the panel. The scene must be baked. Refused while show timecode runs (it would disturb the show); busy while another thumbnail is being made.',
    inputSchema: obj({ songId: str('set-list song id or name'), at: num('song seconds; default the song\'s thumbnail moment, else 5') }, ['songId']),
    run: async (a) => {
      only(a, ['songId', 'at']);
      const song = songOf(a.songId);
      if (a.at !== undefined && !(isNum(a.at) && a.at >= 0)) throw new Error('at: song seconds, 0 or more');
      const st = await connected();
      st.selectTdSong(song.id);
      const at = (a.at as number | undefined) ?? st.tdRecord(song.id)?.thumbAt ?? 5;
      try { await st.setTdThumbnail(song.id, at); } catch (e) { throw said(e, WHILE_TIMECODE_RUNS); }
      return { songId: song.id, song: song.name, at, thumb: !!st.useTouchDesigner.getState().thumbs[song.id] };
    },
  },
  {
    name: 'touchdesigner_preview',
    description: 'PREVIEW IN TD: TouchDesigner plays a song\'s scene on its own time, still at `at` song seconds (default 0), apart from the show clock — its output shows it. songId null (or left out) ends the preview: the show clock drives again; when no preview runs (touchdesigner_status touchdesigner.preview) nothing is sent and nothing changes. Refused while show timecode runs (a preview never disturbs a running show); a preview started while timecode was held or absent ends by itself once timecode moves.',
    inputSchema: obj({ songId: { type: ['string', 'null'], description: 'set-list song id or name (or a scene TouchDesigner holds); null ends the preview' }, at: num('song seconds; default 0') }),
    run: async (a) => {
      only(a, ['songId', 'at']);
      if (a.songId !== undefined && a.songId !== null && typeof a.songId !== 'string') throw new Error('songId: a song id or name, or null to end the preview');
      if (a.at !== undefined && !(isNum(a.at) && a.at >= 0)) throw new Error('at: song seconds, 0 or more');
      const st = await connected();
      const stop = a.songId === undefined || a.songId === null || !String(a.songId).trim();
      if (stop && a.at !== undefined) throw new Error('at goes with songId — songId null ends the preview');
      const scene = stop ? null : sceneIdOf(st, String(a.songId));
      if (!stop && !scene) throw new Error(`no song or scene matches "${String(a.songId)}" — touchdesigner_status lists them`);
      if (scene && useApp.getState().songs.some((s) => s.id === scene.id)) st.selectTdSong(scene.id);
      let r: { ended?: boolean };
      try { r = await st.previewInTd(scene?.id ?? null, scene ? (a.at as number | undefined) ?? 0 : undefined); } catch (e) { throw said(e, WHILE_TIMECODE_RUNS); }
      const td = st.useTouchDesigner.getState().status;
      return {
        previewing: scene ? { id: scene.id, song: scene.name, at: (a.at as number | undefined) ?? 0 } : null, clock: td?.clock ?? null, status: td?.status ?? null,
        ...(r.ended === false ? { message: 'no preview is running — nothing changed' } : {}),
      };
    },
  },
  {
    name: 'touchdesigner_measure_latency',
    description: 'MEASURE LATENCY (⚙ CONNECTION): while StruKture plays a song at ×1.00 and TouchDesigner follows its timecode (LTC/MTC, Art-Net or CHOP seconds, LOCKED), read TouchDesigner\'s show time for `seconds` (default 3, 0.5 to 10) against the song position StruKture\'s speakers play at the same moment. Returns medianMs (how much later TouchDesigner is than the sound beyond what its Latency makes up; negative: it is early), samples and spreadMs (the middle 80 % of the readings), latencyMs (TouchDesigner\'s Latency now) and proposedMs (now + the median rounded to the ms, held to 0–500: what SET gives it). Refused with the reason when StruKture is not playing, TouchDesigner is not LOCKED to show timecode (held, LOST, its INTERNAL clock, PROJECT), the readings spread over more than 40 ms, or TouchDesigner is a second or more away. Only reads, unless set: true — then TouchDesigner\'s Latency becomes proposedMs right after (the panel\'s SET). Measured on a real rig: LTC through an audio input about 150 ms, Art-Net about 20 ms.',
    inputSchema: obj({ seconds: num('how long to read, 0.5 to 10 s; default 3'), set: bool('send the proposed Latency to TouchDesigner after measuring (SET)') }),
    run: async (a) => {
      only(a, ['seconds', 'set']);
      if (a.seconds !== undefined && !(isNum(a.seconds) && a.seconds >= 0.5 && a.seconds <= 10)) throw new Error('seconds: how long to read, 0.5 to 10');
      if (a.set !== undefined && typeof a.set !== 'boolean') throw new Error('set: true sends the proposed Latency to TouchDesigner');
      const st = await connected();
      const { tdSourceLabel } = await import('./tdBridge');
      const r = await st.measureTdLatency({ durationMs: ((a.seconds as number | undefined) ?? 3) * 1000 });
      const round = (v: number) => Math.round(v * 10) / 10;
      let latencyMs = r.currentMs;
      if (a.set === true) latencyMs = (await st.setTdLatency(r.proposedMs)).clock.latencyMs ?? r.proposedMs;
      return {
        medianMs: round(r.medianMs), samples: r.samples, spreadMs: round(r.spreadMs), latencyMs, proposedMs: r.proposedMs, clamped: r.clamped, set: a.set === true,
        source: tdSourceLabel(r.source), song: r.songId ? useApp.getState().songs.find((x) => x.id === r.songId)?.name ?? r.songId : null,
        hint: a.set === true ? 'TouchDesigner\'s Latency is set: touchdesigner_status shows it (touchdesigner.clock.latencyMs)'
          : r.clamped ? 'the Latency TouchDesigner needs is outside 0–500 ms — set: true sends the nearest it takes; check the timecode path if it leads the sound'
            : 'call again with set: true to give TouchDesigner proposedMs (the panel\'s SET)',
      };
    },
  },
  {
    name: 'touchdesigner_remove_scene',
    description: 'REMOVE a scene from TouchDesigner: it forgets the scene, its keys, its thumbnail and its backup file beside the project (the song, its lanes and its scene COMP stay). id: the scene\'s id or name — a set-list song, or one in plannedRemovals. Returns a sidecar warning when the backup file could not be deleted (the scene would come back on TouchDesigner\'s next start).',
    inputSchema: obj({ id: str('scene id or name (a song id, or one from plannedRemovals)') }, ['id']),
    run: async (a) => {
      only(a, ['id']);
      if (typeof a.id !== 'string' || !a.id.trim()) throw new Error('id: the scene\'s id or name (touchdesigner_status lists them)');
      const st = await connected();
      const scene = sceneIdOf(st, a.id);
      if (!scene || !st.useTouchDesigner.getState().status?.scenes.some((x) => x.id === scene.id)) {
        throw new Error(`TouchDesigner holds no scene "${a.id}" — touchdesigner_status lists the songs it holds (inTouchDesigner) and plannedRemovals`);
      }
      const r = await st.removeTdScene(scene.id);
      return { removed: scene, ...(r.sidecar ? { sidecar: r.sidecar, warning: `removed, but ${r.sidecar}` } : {}) };
    },
  },
];
