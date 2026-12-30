import { secondsToBeat, bpmAt, estimateRangeBpm, type TempoRange } from './tempoMap';
import { setSongTempoMap } from './tempo';
import { detectTempoMarkers, estimateBeatAnchor } from './tempoDetection';
import { FPS } from './analysis';
/**
 * MCP — the app side of the Model Context Protocol server. The host runs a
 * local TCP gateway (`McpGateway`, Settings › MCP); `Helpers/strukture_mcp.py`
 * is the MCP server that Claude Desktop, Claude Code or any other MCP client
 * launches over stdio, and it forwards `tools/list` / `tools/call` here through
 * the gateway. The tools below read and edit the show through the same engine
 * calls the panels use, so several models can build a show together, and a
 * developer mode adds `dev_*` tools (state, log, eval) for working on the app.
 */
import { E, songDataFor, trackLabel, type KfPoint, type KfTrack } from './state';
import { laneDeletion } from './parameterGroups';
import { addCue, bumpCues, cueFrom, deleteCue } from './cues';
import { allDepts } from './cueTypes';
import { addNote, bumpNotes, discardLastUndo, pushUndo, runUndoTransaction, totalBeats } from './notes';
import { addTrack, bumpKeyframes, deleteTrack } from './keyframes';
import { duration, now, pause, play, rate, seekTo, setLoopRange, setRateV, transportGuardWhy, useTransport, type TransportGuardAction } from './clock';
import { setMoodWeight, useMoods } from './moods';
import { allWords, songLyrics, timeLyricsToVoice, useLyrics, voiceTimingAvailability, writeLyricsCsv, type LyricsCsvMode } from './lyrics';
import { addMapping, autoAddressFor, compiledGateOf, destFor, duplicatePlan, duplicateRoute, MAX_ROUTE_COPIES, removeMapping, routeActive, routeArgType, routeIntsOf, routeKindChoice, routeScope, routeSourceMissing, routeSourceMuted, routeSources, routesReading, setMappings, useRouting, warnRoutesLosingSource, type Mapping, type RouteSource } from './routing';
import { intText } from './routeInts';
import { validateRouteResponse, type RouteResponse } from './routeResponse';
// BEAT GATES + LIVE OVERRIDE [0.42.0]: a route's GATE, its state, MIDI NOTE routes and the OVERRIDE commands
import { compileGate, formatMidiNoteAddr, gateSourceProblem, isMidiNoteAddr, newGateDraft, parseMidiNoteAddr, validateRouteGate, type RouteGate } from './routeGate';
import { GATE_WHY_TEXT } from './gateState';
import { gateReport } from './gateEdges';
import { releaseRouteOverride, routeOverrideOf, setRouteOverride } from './gateRuntime';
import { isSendableHost } from './oscHost';
import { useSettings } from '@/settings/settings';
import { configureNdi, connectNdi, fetchNdiFrame, refreshNdi, type NdiStatus } from './ndi';
import { useProject } from './projectStore';
import { markDirty } from './tick';
import { invoke, isNative, onNativeEvent } from '@/bridge/juce';
import { useApp, type Song } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { clearLogOnce, log, logEntries, logOnce, logPoll, logRepeat } from '@/log/log';
import { hasPanel, PANEL_KEYS, PANEL_NAMES } from '@/dock/tree';
import type { CurveKey } from './analysis';
import type { ShowTarget } from './mcpView';

// ---------- tool registry ----------

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** developer-mode only */
  dev?: boolean;
  /** why the tool is not offered now (left out of tools/list, a call refused with this), or null when it is [0.46.0] */
  gate?: () => string | null;
  run: (args: Record<string, unknown>) => unknown | Promise<unknown>;
}

import { setMcpCalling, useMcp, type McpClient } from './mcpStore';
import { gridConfidence, gridOffsetBeats } from './gridNudge';
import { segmentModeString, wellFormedBend } from './parameterEvaluation';
import { transportReading } from './transportReading';
import { MODE_LIST_TEXT } from './modeUi';
import { capStacks } from './kfEdit';
import { cleanMode } from './kfGen/util';
import { REUSE_TOOLS } from './mcpReuse';
import { SETTINGS_TOOLS } from './mcpSettings';
import { GUIDE_TOOLS } from './mcpGuide';
import { NOTCH_TOOLS } from './mcpNotch';
import { ESSENTIA_TOOLS } from './mcpEssentia';
import { DECK_TOOLS } from './mcpDecks';
import { TIMECODE_TOOLS } from './mcpTimecode';
import { SHOW_CHECK_TOOLS } from './mcpShowCheck';
import { BACKUP_TOOLS } from './mcpBackup';
import { backupOn, isStandbyNow } from './backupGate';
import { hooks as backupHooks } from './backupHooks';
import { DECK_SYNC_TOOLS } from './mcpDeckSync';
import { REAPER_TOOLS } from './mcpReaper';
import { ABLETON_TOOLS } from './mcpAbleton';
import { PERFORM_TOOLS } from './mcpPerform';
// FILLER slots [0.58.0]: SET LIST › + FILLER, a filler's ⋯, PERFORM's FILLERS and DECK SYNC's FILLER FALLBACK
import { FILLER_TOOLS } from './mcpFillers';
// EARSHOT [0.46.0]: models hear songs, stems, sections and audio files (Settings › MCP › EARSHOT)
import { EARSHOT_TOOLS } from './mcpEarshot';
// UNREAL BRIDGE [0.41.0]: its tools, the lanes feed's reads, the rows `show` points at, one way to read a song argument
import { UNREAL_TOOLS } from './mcpUnreal';
import { BLENDER_TOOLS } from './mcpBlender';
import { SHOTZ_TOOLS } from './mcpShotz';
import { DISGUISE_TOOLS } from './mcpDisguise';
// TOUCHDESIGNER BRIDGE [Strukture Timeline]: scenes, bindings, BAKE / BAKE ALL, SEND TIMES, thumbnails, previews
import { TOUCHDESIGNER_TOOLS } from './mcpTouchDesigner';
import { LIGHTACT_TOOLS } from './mcpLightAct';
import { KF_MOVE_TOOLS } from './mcpKfMoves';
import { CURVE_LAB_TOOLS } from './mcpCurveLab';
import { LANES_TOOLS } from './mcpLanes';
import { KF_GROUP_TOOLS } from './mcpKfGroups';
import { groupByRef } from './kfGroupEdits';
import { activeGroupTree, groupChain, groupOfLane, groupPath, groupTree, refuseLocked } from './kfGroups';
import { UNREAL_ROWS, type UnrealRow } from './unrealProtocol';
import { num, obj, only, str } from './mcpArgs';
import { playedAnalysis, resolveSongRef } from './songRef';
import { activeFillerEntry, FILLER_CUE_REFUSED, fillerHasNoGrid } from './fillers';
export { useMcp, mcpConfigSnippets } from './mcpStore';

const r3 = (v: number) => Math.round(v * 1000) / 1000;

class ToolError extends Error {}

/** A number the tool needs: a missing or mistyped one is refused by name, never read as 0 ("12.5" is taken: some clients send numbers as text) [0.64.0]. */
function needNumber(a: Record<string, unknown>, key: string, unit: string): number {
  const v = typeof a[key] === 'string' && (a[key] as string).trim() ? Number(a[key]) : a[key];
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new ToolError(`${key} must be a number${unit ? ` (${unit})` : ''}`);
  return v;
}

/** `songId` may be an id, a name (case-insensitive contains) or empty for the active song (songRef.ts; a ToolError here). */
function resolveSong(ref: unknown): { i: number; song: Song } {
  try { return resolveSongRef(ref); } catch (e) { throw new ToolError((e as Error).message); }
}

function songInfo(s: Song, i: number) {
  const d = songDataFor(s.id);
  // a FILLER slot [0.58.0]: no audio — its loop instead (get_fillers has the rest)
  if (s.filler) return { id: s.id, index: i, name: s.name, filler: { bars: s.filler.bars, bpm: s.filler.bpm, default: !!s.filler.isDefault }, active: useApp.getState().activeSong === i, notes: d.notes.length, keyframeTracks: d.kfTracks.length };
  return {
    id: s.id, index: i, name: s.name, durationSec: s.dur, bpm: s.bpm ?? d.analysis?.bpm ?? null, tcOffset: s.tcOffset, channel: s.channel || 'stereo',
    active: useApp.getState().activeSong === i, audioDecoded: !!d.buffer, missingAudio: !!s.missing, analysed: !!d.analysis,
    stems: !!d.stems?.files && Object.keys(d.stems.files).length > 0, lyrics: !!d.lyrics, notes: d.notes.length, cues: d.cues.length, keyframeTracks: d.kfTracks.length,
  };
}

/** One route as get_routes / set_route report it — with its GATE, the one it plays, an OVERRIDE and a MIDI NOTE's note [0.42.0]. */
function routeRow(m: Mapping) {
  const active = routeActive(m);
  const cg = compiledGateOf(m);
  const n = m.kind === 'MIDI' && isMidiNoteAddr(m.addr) ? parseMidiNoteAddr(m.addr) : null;
  return {
    // sourceMuted [0.49.0]: its lane sits in a MUTEd KEYFRAMES group — it sends nothing until that group is unmuted
    id: m.id, source: m.src, sourceKey: m.curve, sourceMissing: active && routeSourceMissing(m.curve), ...(active && routeSourceMuted(m.curve) ? { sourceMuted: true } : {}), kind: m.kind, kindChoice: routeKindChoice(m), target: m.target, addr: m.addr, addrAuto: m.addrAuto !== false, argType: m.kind === 'OSC' ? routeArgType(m) : null, ...(routeIntsOf(m) ? { sendsWholeNumbers: intText(routeIntsOf(m)) } : {}), on: m.on, song: m.songId ?? null, scope: routeScope(m), active, response: m.response ?? null,
    gate: m.gate ?? null, gateLabel: cg?.label ?? null, gateImplicit: !!cg?.implicit, override: routeOverrideOf(m.id), midiNote: n ? { note: n.note, channel: n.ch + 1 } : null,
  };
}

/** A route source as set_route / add_route take it: a key ("kf:<track id>", "rt:energy", "energy") or the name ROUTING lists. */
function routeSourceByRef(ref: string): RouteSource {
  const want = ref.trim();
  const all = routeSources();
  const src = all.find((o) => o.v === want) || all.find((o) => o.name === want) || all.find((o) => o.name.toLowerCase() === want.toLowerCase());
  if (src) return src;
  if (want.startsWith('kf:')) throw new ToolError(`no keyframe lane "${want.slice(3)}" on the active song — get_keyframes lists its lanes (activate_song for another song's)`);
  throw new ToolError(`no source "${want}" — a key such as kf:<track id> (get_keyframes) or a name such as KEY·<lane name>`);
}

/** The response argument of set_route / add_route: null = none, else validated as the RESPONSE editor's APPLY does. */
function routeResponseArg(v: unknown): RouteResponse | undefined {
  if (v == null) return undefined;
  const parsed = validateRouteResponse(v);
  if (!parsed.ok) throw new ToolError(parsed.error);
  return parsed.response;
}

const RESPONSE_ARG = { description: 'null removes RESPONSE; otherwise {version:1,enabled,shape:{kind:"ease",mode} or {kind:"curve",payload},min,max,invert,deadband}. Values 0..1, deadband <1. Frozen shapes affect live output only.', anyOf: [{ type: 'object' }, { type: 'null' }] };

/** The gate argument of set_route / add_route [0.42.0]: null = none, else validated as the GATE editor's APPLY does. */
function routeGateArg(v: unknown): RouteGate | undefined {
  if (v == null) return undefined;
  const parsed = validateRouteGate(v);
  if (!parsed.ok) throw new ToolError(parsed.error);
  return parsed.gate;
}

const GATE_ARG = { description: 'null removes the GATE; otherwise {version:1, enabled, length:{n, unit:"beat"|"bar"} or "drawn" (NOTE· lanes: each note\'s own length), repeat:null or {every:{n, unit}, offsetBeats}, send:"stream"|"edges"}. LENGTH 1/16 beat to 64 bars; REPEAT ¼ to 64 beats in quarter beats or 1 to 64 whole bars, offsetBeats (STARTING ON − 1) in quarter beats under the REPEAT. Openers: on:beat / on:bar / on:phrase / on:section on their own line (REPEAT replaces it, except on:section), kick / lyric:word / deck:<n>:hit / sn:<lane> on each hit or note, deckess:<n>:onset or beat on each onset or beat of the song the deck plays, ess:onset / ess:beat / rt:onset / a plugin\'s hit or pulse lane each time it rises past 0.5, any other source only with a REPEAT. Closed = exactly 0. Live OSC / MIDI / DMX only.', anyOf: [{ type: 'object' }, { type: 'null' }] };

/** Said with an OSC route whose target has no enabled destination of its name: ROUTING shows its destination line amber. */
function destinationNote(m: Mapping): string | undefined {
  if (m.kind !== 'OSC') return undefined;
  const d = destFor(m.target);
  if (!d) return 'no enabled destination in Settings › OSC & NETWORK — the route sends nothing until one is switched on (ROUTING shows it amber)';
  if (d.byName) return undefined;
  const names = useSettings.getState().set.dests.filter((x) => x.on && isSendableHost(x.host) && x.name.trim()).map((x) => `"${x.name.trim()}"`);
  return `no enabled destination is named like "${m.target}", so the route goes to the first enabled one, "${d.name}" (${d.host}:${d.port}) — ROUTING shows it amber. Enabled destinations: ${names.join(', ')}`;
}

/** FILLER [0.58.0]: the BPM / BEAT GRID tools while a filler is the active entry — it has no grid to edit (refused, why) */
function refuseFillerGrid(): void {
  const f = activeFillerEntry();
  if (f) throw new ToolError(fillerHasNoGrid(f.song.name));
}

function requireActive(ref: unknown): { i: number; song: Song } {
  const r = resolveSong(ref);
  const app = useApp.getState();
  if (app.activeSong !== r.i) throw new ToolError(`"${r.song.name}" is not the active song — call activate_song first (edits go to the active song so the panels show them)`);
  if (!E.A) throw new ToolError(`"${r.song.name}" is not analysed yet`);
  return r;
}

function downsample(a: Float32Array | undefined, n: number): number[] {
  if (!a || !a.length) return [];
  const out: number[] = [];
  for (let k = 0; k < n; k++) {
    const from = Math.floor((k / n) * a.length); const to = Math.max(from + 1, Math.floor(((k + 1) / n) * a.length));
    let m = 0; for (let j = from; j < to; j++) m = Math.max(m, a[j]);
    out.push(r3(m));
  }
  return out;
}

const trackByRef = (ref: unknown): KfTrack | undefined => {
  const q = String(ref ?? '').trim().toLowerCase();
  if (!q) return E.kfTracks.find((t) => t.id === useApp.getState().kfSel) || E.kfTracks[0];
  return E.kfTracks.find((t) => t.id === q) || E.kfTracks.find((t) => t.name.trim().toLowerCase() === q) || E.kfTracks.find((_t, k) => `track ${k + 1}` === q);
};

/** A lane named by a tool argument (never the selected lane by default: rename / delete must say which). */
function laneArg(ref: unknown): KfTrack {
  if (typeof ref !== 'string' || !ref.trim()) throw new ToolError('track must be a lane id or name (get_keyframes lists them)');
  const tr = trackByRef(ref);
  if (!tr) throw new ToolError(`no lane "${ref}" on the active song — get_keyframes lists them`);
  return tr;
}

const CURVE_KEYS: CurveKey[] = ['energy', 'low', 'bass', 'mid', 'high', 'brightness', 'vocal', 'density', 'full', 'pitch'];
const DEFAULT_CURVES: CurveKey[] = ['energy', 'low', 'bass', 'mid', 'high', 'brightness', 'vocal', 'density'];
/** get_analysis answers in one message: about 120 kB of numbers at most */
const ANALYSIS_MAX_VALUES = 20000;
const SETTINGS_TAB_KEYS = ['look', 'audio', 'osc', 'transport', 'tc', 'midi', 'mcp', 'unreal', 'blender', 'backup', 'remote', 'plugins', 'models'] as const;

/** NDI VIEWER tools: the host state, or a clear reason there is none (browser page, runtime missing). */
async function ndiReady(): Promise<NdiStatus> {
  const st = await refreshNdi();
  if (!st) throw new ToolError('NDI VIEWER runs in the desktop app only');
  if (!st.runtimeLoaded) throw new ToolError(st.error || 'NDI runtime not found — install NDI Tools (ndi.video/tools)');
  return st;
}
const ndiLineFor = (st: NdiStatus) => st.receiving ? `${st.sourceWidth}x${st.sourceHeight} @ ${st.fps.toFixed(1)} fps` : st.connected ? 'connected, no frames in the last 2 s' : 'not connected';
const ndiSummary = (st: NdiStatus) => ({
  sources: st.sources,
  wanted: st.wanted || null,
  connected: st.connected,
  receiving: st.receiving,
  source: st.connected ? { width: st.sourceWidth, height: st.sourceHeight, fps: Math.round(st.fps * 10) / 10 } : null,
  proxy: { width: st.frameWidth, height: st.frameHeight, maxWidth: st.maxWidth, fpsCap: st.fpsCap, stream: st.stream },
  frameSeq: st.frameSeq,
  lastFrameAgeMs: st.lastFrameMs ? Math.max(0, Date.now() - st.lastFrameMs) : null,
  // 0 connections = the sender has not accepted the receiver yet (some keep a fresh one waiting for seconds); switching = a stream change coming up while the picture keeps playing
  connections: st.connections,
  switching: st.switching,
  connectingMs: Math.round(st.connectingMs),
  runtime: st.runtimeVersion,
  error: st.error || null,
  hint: st.connected ? 'ndi_frame returns the latest proxy JPEG' : 'ndi_connect { source } to receive one',
});

export const TOOLS: McpTool[] = [
  ...REUSE_TOOLS,
  ...SETTINGS_TOOLS,
  ...GUIDE_TOOLS,
  ...NOTCH_TOOLS,
  ...UNREAL_TOOLS,
  ...BLENDER_TOOLS,
  ...DISGUISE_TOOLS,
  ...TOUCHDESIGNER_TOOLS,
  // LIGHTACT BRIDGE [0.59.4]: read a saved project, CREATE LANES from its params, bind, export
  ...LIGHTACT_TOOLS,
  // KEYFRAMES' range tools (REPEAT / LOOP / STUTTER / CHASE / FREEZE), NOTES → KEYFRAMES, MIDI → NOTES [0.59.5]
  ...KF_MOVE_TOOLS,
  // CURVE LAB [0.64.0]: what it offers, and a behaviour or a shape on named lanes as a drop writes it
  ...CURVE_LAB_TOOLS,
  ...ESSENTIA_TOOLS,
  ...DECK_TOOLS,
  // DECK SYNC's get_decks / adopt_cues [0.40.0] — never inside DECK_TOOLS (its FOLLOW opens DECK HISTORY)
  ...DECK_SYNC_TOOLS,
  ...TIMECODE_TOOLS,
  ...SHOW_CHECK_TOOLS,
  // BACKUP STRUKTURE [0.43.0]: get_backup_status only — the pair's actions are the operator's
  ...BACKUP_TOOLS,
  ...LANES_TOOLS,
  // KEYFRAMES groups [0.49.0]: the tree, and every edit the panel makes to it
  ...KF_GROUP_TOOLS,
  ...REAPER_TOOLS,
  // Ableton Live Sets [0.53.0]: get_ableton_set reads a set, import_ableton brings it into the active song
  ...ABLETON_TOOLS,
  // PERFORM [0.44.0]: BLACKOUT and PANIC — the WEB REMOTE's big buttons
  ...PERFORM_TOOLS,
  ...FILLER_TOOLS,
  // EARSHOT [0.46.0]: earshot_status always; the listening tools while the operator's switch is on (their gate)
  ...EARSHOT_TOOLS,
  // the SHOTZ panel [0.61.0]: a model reads SHOTZ's cameras and cuts and proposes cuts; only the operator sends them
  ...SHOTZ_TOOLS,
  {
    name: 'get_project', description: 'The open project: name, path, set list (songs with id, name, duration, bpm, what work they carry), lanes, departments and the active song.',
    inputSchema: obj({}),
    run: () => {
      const app = useApp.getState(); const p = useProject.getState();
      return { name: p.name, path: p.path, dirty: p.dirty, activeSong: app.songs[app.activeSong]?.id ?? null, songs: app.songs.map(songInfo), lanes: E.lanes.map((l, k) => ({ index: k, name: l.name })), departments: allDepts().map((d) => d[0]) };
    },
  },
  {
    name: 'set_order', description: 'Rearrange the set list by song names (exact, then loose matching). Songs not named keep their order at the end; returns the matches and what did not match.',
    inputSchema: obj({ names: { type: 'array', description: 'song names in the wanted order', items: { type: 'string' } } }, ['names']),
    run: async (a) => {
      const { planOrder } = await import('./setlistOrder');
      const names = Array.isArray(a.names) ? a.names.map(String) : [];
      const app = useApp.getState();
      if (!names.length) throw new Error('names is empty');
      const plan = planOrder(names, app.songs);
      app.setSongOrder(plan.order);
      log('info', 'mcp', `set list order from a model · ${plan.matches.length} of ${names.length} matched${plan.unmatched.length ? ` · unmatched: ${plan.unmatched.join(', ')}` : ''}`);
      return { order: useApp.getState().songs.map((s, i) => ({ index: i, id: s.id, name: s.name })), matches: plan.matches, unmatched: plan.unmatched, leftover: plan.leftover };
    },
  },
  {
    name: 'activate_song', description: 'Make a song the active one (decodes and analyses it when needed). Edits and transport act on the active song. A FILLER slot starts (start_filler does the same).',
    inputSchema: obj({ song: str('song id or name; empty = keep the current one') }),
    run: async (a) => { const { i } = resolveSong(a.song); const { activateSong } = await import('./songs'); await activateSong(i, { by: 'mcp' }); return songInfo(useApp.getState().songs[i], i); },
  },
  {
    name: 'get_song', description: 'Analysis of a song: bpm (the tempo the analysis detected, rounded for display), its BPM / BEAT GRID (tempoMap, currentBpm, beat and downbeat counts — the saved grid, whether or not the song is active), sections (name, start, end, energy), drum event counts, an energy curve (64 points), lyrics line count, notes / cues / keyframe track counts, audioPath (the audio file the song was imported from), and gridConfidence — how well the grid lines up with the kicks (score = the share of kicks on a grid line, consistency = how alike their offsets are, offsetBeats / offsetMs = their typical offset, suggestedOffsetBeats = the set_grid_offset that puts the lines on them; check it before building on the grid) — with gridOffsetBeats, how far the grid was moved from the analysis. beatDur and bpmExact are exact, never rounded, and are what keyframe lanes run at from 0 s: a lane beat b is at b × beatDur seconds on a one-tempo grid; with tempoMap ranges each range runs at its own bpm from its start (convert with those). detectedBeatDur is the analysis\' own beat length, which a tempoMap overrides. beatDur and bpmExact are the lanes\' beat at 0 s — the first tempo range when there is a tempoMap, never a value for the whole song; beatDurAt0 is the same number by a name that says so.',
    inputSchema: obj({ song: str('song id or name; empty = active song') }),
    run: (a) => {
      for (const key of Object.keys(a)) if (key !== 'song') throw new ToolError(`unknown argument: ${key}`);
      const { i, song } = resolveSong(a.song); const d = songDataFor(song.id); const A = playedAnalysis(song.id, d);
      const audioPath = song.source || null;
      if (!A) return { ...songInfo(song, i), audioPath, analysed: false, tempoMap: d.tempoMap ?? null, hint: 'activate_song to analyse it' };
      // the lanes' beat at 0 s: the tempo map's first range when there is one (applyTempoMap leaves A.beatDur the detected one)
      const laneBpm = A.tempoMap?.length ? A.tempoMap[0].bpm : 60 / A.beatDur;
      const beatDur = A.tempoMap?.length ? 60 / laneBpm : A.beatDur;
      return { ...songInfo(song, i), audioPath, beatDur, bpmExact: laneBpm, beatDurAt0: beatDur, detectedBeatDur: A.beatDur,
        gridConfidence: gridConfidence(A, d.buffer), gridOffsetBeats: gridOffsetBeats(A), tempoMap: A.tempoMap ?? null, currentBpm: bpmAt(A, song.id === E.songId ? now() : 0), beats: A.beats.length, downbeats: A.downbeats.length, sections: (d.sections || A.sections).map((s) => ({ name: s.name, start: r3(s.start), end: r3(s.end), energy: r3(s.e) })), events: { kick: A.events.KICK.length, snare: A.events.SNARE.length, hat: A.events.HAT.length }, energyCurve: downsample(A.C.energy, 64), lyricsLines: d.lyrics?.lines.length ?? 0 };
    },
  },
  {
    name: 'get_analysis', description: `A song's analysis curves at full resolution (${FPS} values a second) or a lower rate: ${CURVE_KEYS.join(', ')} (each 0–1, scaled to the song's own peak; default ${DEFAULT_CURVES.join(', ')}) and flux (onset strength), with the beats, downbeats and sections inside the span — seconds, on the song's BPM / BEAT GRID. from / to in seconds (default the whole song); fps up to ${FPS} (a lower rate keeps each window's peak; omitted = ${FPS} when it fits, else the highest rate that does — the result says which). At most ${ANALYSIS_MAX_VALUES} values a call: ask for a shorter span or fewer curves for more detail. To give TouchDesigner a curve as a lane, bake it with run_generator (analysis, envelope-follower, drums, onset-pulses, band-hits …). gridConfidence says how well the beats line up with the kicks (as in get_song).`,
    inputSchema: obj({ song: str('song id or name; empty = active song'), curves: { type: 'array', items: { type: 'string', enum: [...CURVE_KEYS, 'flux'] } }, from: num('start in seconds'), to: num('end in seconds'), fps: num(`values a second, 1–${FPS}`) }),
    run: (a) => {
      for (const key of Object.keys(a)) if (!['song', 'curves', 'from', 'to', 'fps'].includes(key)) throw new ToolError(`unknown argument: ${key}`);
      const { song } = resolveSong(a.song); const d = songDataFor(song.id); const A = playedAnalysis(song.id, d);
      if (!A) throw new ToolError(`"${song.name}" is not analysed yet — activate_song analyses it`);
      const names = a.curves === undefined ? DEFAULT_CURVES : a.curves;
      if (!Array.isArray(names) || !names.length || names.some((c) => c !== 'flux' && !CURVE_KEYS.includes(c as CurveKey))) throw new ToolError(`curves must be a nonempty list of ${[...CURVE_KEYS, 'flux'].join(', ')}`);
      for (const k of ['from', 'to', 'fps'] as const) if (a[k] !== undefined && (typeof a[k] !== 'number' || !Number.isFinite(a[k]))) throw new ToolError(`${k} must be a number`);
      const frames = A.C.energy?.length ?? 0;
      if (!frames) throw new ToolError(`"${song.name}" has no analysis curves — analyse it again`);
      if (a.from !== undefined && a.to !== undefined && Number(a.to) <= Number(a.from)) throw new ToolError('to must be after from');
      const from = Math.max(0, Math.min(A.dur, Number(a.from ?? 0))), to = Math.max(from, Math.min(A.dur, Number(a.to ?? A.dur)));
      // no fps asked: the full rate when it fits in one call, else the highest rate that does (the result says which)
      const fps = a.fps !== undefined ? Number(a.fps) : Math.min(FPS, (ANALYSIS_MAX_VALUES - names.length) / (names.length * Math.max(1 / FPS, to - from)));
      if (fps <= 0 || fps > FPS) throw new ToolError(`fps must be above 0 and at most ${FPS}`);
      const step = FPS / fps;
      // (1e-9: 2.1 s × 30 is 63.00000000000001, which is frame 63, not 64)
      const f0 = Math.min(frames - 1, Math.floor(from * FPS + 1e-9)), f1 = Math.min(frames, Math.max(f0 + 1, Math.ceil(to * FPS - 1e-9)));
      const n = Math.max(1, Math.ceil((f1 - f0) / step));
      if (n * names.length > ANALYSIS_MAX_VALUES) throw new ToolError(`${n} values × ${names.length} curves = ${n * names.length}, over ${ANALYSIS_MAX_VALUES} a call — ask for a shorter span, fewer curves or a lower fps`);
      const curves: Record<string, number[] | null> = {};
      for (const c of names as string[]) {
        const arr = c === 'flux' ? A.flux : A.C[c as CurveKey];
        if (!arr || !arr.length) { curves[c] = null; continue; }
        const out: number[] = [];
        for (let k = 0; k < n; k++) {
          const fa = f0 + Math.floor(k * step), fb = Math.min(f1, Math.max(fa + 1, f0 + Math.floor((k + 1) * step)));
          let m = 0; for (let j = fa; j < fb && j < arr.length; j++) m = Math.max(m, arr[j]);
          out.push(r3(m));
        }
        curves[c] = out;
      }
      const inSpan = (t: number) => t >= f0 / FPS && t < f1 / FPS;
      return { song: song.id, fps: r3(fps), from: r3(f0 / FPS), to: r3(f1 / FPS), values: n, curves, beats: A.beats.filter(inSpan).map(r3), downbeats: A.downbeats.filter(inSpan).map(r3),
        gridConfidence: gridConfidence(A, d.buffer),
        sections: (d.sections || A.sections).filter((x) => x.end > f0 / FPS && x.start < f1 / FPS).map((x) => ({ name: x.name, start: r3(x.start), end: r3(x.end), energy: r3(x.e) })),
        ...(Object.values(curves).some((v) => v === null) ? { note: 'a curve that is null is not in this analysis (a cached analysis keeps the curves it was saved with)' } : {}) };
    },
  },
  {
    name: 'set_tempo_map', description: 'Replace the active song BPM ranges. Each start is in audio seconds; first start is 0. Preserves authored note endpoints and key times. Undoable.',
    inputSchema: obj({ ranges: { type: 'array', minItems: 1, maxItems: 512, items: obj({ start: num('range start in song seconds'), bpm: num('30–300 BPM'), anchor: num('optional beat 1 reference in audio seconds') }, ['start', 'bpm']) } }, ['ranges']),
    run: (a) => { refuseFillerGrid(); requireActive(undefined); if (!Array.isArray(a.ranges)) throw new ToolError('ranges must be an array'); setSongTempoMap(a.ranges as TempoRange[]); return { tempoMap: E.A!.tempoMap }; },
  },
  {
    name: 'set_grid_offset', description: 'Move the active song’s BPM / BEAT GRID by a signed number of beats: −0.43 puts every grid line 0.43 beat earlier (get_song.gridConfidence.suggestedOffsetBeats says how far the kicks are from the lines; 1 moves the bars a beat). Beats, downbeats, PHASE·BEAT / PHASE·BAR, the KEYFRAMES bars, BAR RAMPS, the GENERATOR and /strukture/time follow; keys and notes stay where they are in time. A song without a grid gets one at its detected tempo. One undo step and one LOG line; WAVEFORM shows it.',
    inputSchema: obj({ song: str('song id or name; it must be the active song (empty = the active song)'), offsetBeats: num('beats, signed, within ±64') }, ['offsetBeats']),
    run: async (a) => {
      for (const key of Object.keys(a)) if (key !== 'song' && key !== 'offsetBeats') throw new ToolError(`unknown argument: ${key}`);
      refuseFillerGrid();
      requireActive(a.song);
      if (typeof a.offsetBeats !== 'number') throw new ToolError('offsetBeats must be a number of beats');
      const { setGridOffset, gridConfidence: confidence } = await import('./gridNudge');
      let change;
      try { change = setGridOffset(a.offsetBeats, { by: 'mcp' }); } catch (e) { throw new ToolError((e as Error).message); }
      return { ...change, gridConfidence: confidence(E.A!, songDataFor(E.songId!).buffer) };
    },
  },
  {
    name: 'align_grid', description: 'Align the active song’s grid to the kick nearest t (within half a beat): the grid line nearest it moves onto the kick’s attack, read from the decoded audio to about a millisecond (fromAudio; else the analysis’ 30 fps frame). bar: true also makes that kick beat 1 of a bar — for a drop the downbeats put late. Same effects, undo and LOG as set_grid_offset.',
    inputSchema: obj({ song: str('song id or name; it must be the active song (empty = the active song)'), t: num('a time on a kick, in song seconds'), bar: { type: 'boolean', description: 'make that kick beat 1 of a bar' } }, ['t']),
    run: async (a) => {
      for (const key of Object.keys(a)) if (!['song', 't', 'bar'].includes(key)) throw new ToolError(`unknown argument: ${key}`);
      refuseFillerGrid();
      requireActive(a.song);
      if (typeof a.t !== 'number') throw new ToolError('t must be a time in seconds');
      if (a.bar !== undefined && typeof a.bar !== 'boolean') throw new ToolError('bar must be true or false');
      const { alignGridToKick, gridConfidence: confidence } = await import('./gridNudge');
      let r;
      try { r = alignGridToKick(a.t, { bar: a.bar === true, by: 'mcp' }); } catch (e) { throw new ToolError((e as Error).message); }
      return { ...r, gridConfidence: confidence(E.A!, songDataFor(E.songId!).buffer) };
    },
  },
  {
    name: 'estimate_bpm_range', description: 'Suggest BPM for a span of the active song without changing it. Use minBpm/maxBpm to constrain half/double-time ambiguity.',
    inputSchema: obj({ start: num('start seconds'), end: num('end seconds'), minBpm: num('minimum BPM, default 80'), maxBpm: num('maximum BPM, default 180') }, ['start', 'end']),
    run: (a) => { requireActive(undefined); const A = E.A!; const start = Number(a.start), end = Number(a.end); const bpm = estimateRangeBpm(A.flux, FPS, start, end, Number(a.minBpm ?? 80), Number(a.maxBpm ?? 180)); return { bpm, ...(bpm ? estimateBeatAnchor(A.flux, FPS, start, end, bpm) : {}) };  },
  },
  {
    name: 'detect_tempo_markers', description: 'Analyze In/Out for suggested tempo changes and beat ticks without modifying the song. Review suggestions before set_tempo_map; anchors are beat phase, not verified downbeats.',
    inputSchema: obj({ start: num('In seconds'), end: num('Out seconds'), minBpm: num('minimum BPM, default 80'), maxBpm: num('maximum BPM, default 180') }, ['start', 'end']),
    run: async (a) => { requireActive(undefined); const A = E.A!; return detectTempoMarkers(A.flux, FPS, { start: Number(a.start), end: Number(a.end), minBpm: Number(a.minBpm ?? 80), maxBpm: Number(a.maxBpm ?? 180) }); },
  },
  {
    name: 'get_lyrics', description: 'Word-timed lyrics of a song (lines with start/end and words with start/end/confidence). Empty when the song has none — GET LYRICS in the app makes them.',
    inputSchema: obj({ song: str('song id or name; empty = active song') }),
    run: (a) => { const { song } = resolveSong(a.song); const l = songLyrics(song.id); return l ? { song: song.id, engine: l.engine, lines: l.lines.map((ln) => ({ start: ln.s, end: ln.e, text: ln.text, words: ln.words.map((w) => ({ w: w.w, start: w.s, end: w.e, confidence: w.p ?? null, estimated: !!w.x })) })) } : { song: song.id, lines: [] }; },
  },
  {
    name: 'time_lyrics', description: 'TIME TO VOICE: time a song\'s lyrics word by word to its vocal stem with the forced aligner (offline; waits until done, a few seconds to a minute), so each word starts where it is really sung and lasts while the voice holds it; a word after a pause starts where the voice comes in, to the millisecond (0.48.2). A transcription is timed this way on its own from 0.37.1; use this on older ones, after correcting words or pasting lyrics. Needs lyrics, the vocal stem and the aligner. Returns how many words the aligner timed; get_lyrics reads them.',
    inputSchema: obj({ song: str('song id or name; empty = active song') }),
    run: async (a) => {
      const { song } = resolveSong(a.song);
      const ready = voiceTimingAvailability(song.id);
      if (!ready.ok) throw new ToolError(ready.reason);
      if (useLyrics.getState().busy) throw new ToolError('a transcription or alignment is already running');
      const timed = await timeLyricsToVoice(song.id);
      if (timed == null) throw new ToolError(useLyrics.getState().message || 'the aligner did not finish');
      const l = songLyrics(song.id);
      return { song: song.id, timed, words: l ? allWords(l).length : 0, lines: l?.lines.length ?? 0 };
    },
  },
  {
    name: 'export_lyrics', description: 'Write a song\'s lyrics as CSV for a lyric visualizer (Notch, TouchDesigner, anything that reads CSV) into the song folder\'s Lyric Visualizer (Songs › <song> › Lyric Visualizer), the files LYRICS › CSV WORDS / CSV LINES write. "<song> words.csv": one row per word — line, word_index, word, start_s, end_s, duration_s, start_tc, end_tc (show timecode with the song\'s TC offset), confidence, estimated (1 = timing guessed), line_text, then number (1… through the song), start_frame, end_frame (at the project fps), words_in_line, line_start_s, line_end_s and line_so_far (the line up to this word, for a karaoke reveal). "<song> lines.csv": one row per line — line, start_s, end_s, start_tc, end_tc, text, duration_s, start_frame, end_frame, words, gap_after_s, next_text. Times are song seconds, the clock the StruKture Link in Notch and the Struks Link in TouchDesigner follow; numbers are bare and text is quoted only when it holds a comma or a quote. With the words CSV come, beside it, its readers and ready visualizers: StruKture Lyrics.js for Notch (a Javascript node writing Text nodes LYRIC LINE / LYRIC WORD / LYRIC NEXT / LYRIC LIVE - the line only while it is sung, from its first word to the end of its last, its LYRICS_CSV already this song\'s file), StruKture Lyrics Scene.js (the same, building a renderer, camera, light and those Text nodes the first time it runs), strukture_lyrics.py for TouchDesigner (the callbacks of a Script DAT / Script CHOP: the line, word, line so far, next line, the line while it is sung and progress at the Struks Link\'s t_song), "Lyric Visualizer.toe" (a TouchDesigner project that plays the song with its lyrics; written only into a folder with no .toe, so a saved one - TouchDesigner numbers its saves - is never joined by a fresh copy) and "Lyric Visualizer.dfx" (a Notch project: the composition named after the song and exactly its length, the song\'s audio embedded on a Sound Loader - for a song with timecode on one channel its music side only - and the lyric scene in titled boxes; written only into a folder with no .dfx, and only when the song\'s audio is on disk). Returns folder, paths (the CSVs), readers (the scripts and the project written), kept (the project left as it was) and voiceTiming: "timed", or "untimed" (never timed to the voice: the words sit where the transcriber guessed) / "edited" (words changed after) - run time_lyrics, then export again. One LOG line.',
    inputSchema: obj({ song: str('song id or name; empty = active song'), files: { type: 'string', enum: ['both', 'words', 'lines'], description: 'which CSV: both (default), words or lines' } }),
    run: async (a) => {
      for (const key of Object.keys(a)) if (!['song', 'files'].includes(key)) throw new ToolError(`unknown argument: ${key}`);
      const { song } = resolveSong(a.song);
      const files = a.files ?? 'both';
      const modes: LyricsCsvMode[] | null = files === 'both' ? ['words', 'lines'] : files === 'words' || files === 'lines' ? [files] : null;
      if (!modes) throw new ToolError('files must be both, words or lines');
      try { return { song: song.id, ...(await writeLyricsCsv(song.id, modes)) }; } catch (e) { throw new ToolError((e as Error).message); }
    },
  },
  {
    name: 'get_cues', description: 'Cues of a song (id, time in seconds, name, department, notes, colour, and for an adopted or imported cue where it came from — rekordbox or REAPER — with its key).',
    inputSchema: obj({ song: str('song id or name; empty = active song') }),
    run: (a) => { const { song } = resolveSong(a.song); return songDataFor(song.id).cues.map((c) => ({ id: c.id, t: c.t, name: c.name, dept: c.dept, notes: c.notes, color: c.color ?? null, from: cueFrom(c), src: c.src ?? null })); },
  },
  {
    name: 'add_cue', description: 'Add a cue to the active song at a time in seconds. Refused while a FILLER is the active entry: a filler takes no cues (CUE CALLER calls the songs\').',
    inputSchema: obj({ t: num('song time in seconds'), name: str('cue name'), dept: str('department: general, lighting, video, audio, laser, pyro, stage, camera (the live cameras — video is the screens\' content), or a cue type of the show\'s own (get_project › departments)'), notes: str('free text') }, ['t', 'name']),
    run: (a) => { if (activeFillerEntry()) throw new ToolError(FILLER_CUE_REFUSED); requireActive(a.song); const t = needNumber(a, 't', 'song time in seconds'); const c = addCue(t, { name: String(a.name || ''), dept: String(a.dept || 'general'), notes: String(a.notes || '') }); bumpCues(); markDirty(); return { id: c.id, t: c.t, name: c.name, dept: c.dept }; },
  },
  {
    name: 'delete_cue', description: 'Delete a cue of the active song by id.',
    inputSchema: obj({ id: str('cue id') }, ['id']),
    run: (a) => { requireActive(undefined); if (!E.cues.some((c) => c.id === a.id)) throw new ToolError(`no cue ${a.id}`); deleteCue(String(a.id)); return { deleted: a.id }; },
  },
  {
    name: 'get_notes', description: 'Signal notes of a song (id, lane index, start beat, duration in beats, label, velocity, curve).',
    inputSchema: obj({ song: str('song id or name; empty = active song') }),
    run: (a) => { const { song } = resolveSong(a.song); return songDataFor(song.id).notes.map((n) => ({ id: n.id, lane: n.lane, startBeat: n.start, durBeats: n.dur, label: n.label, velocity: n.velocity, curve: n.curve })); },
  },
  {
    name: 'add_note', description: 'Add a signal note to the active song. The start is needed: startBeat (tempo-map beats), or startSec, converted using the song tempo map.',
    inputSchema: obj({ lane: num('lane index (get_project lanes)'), startBeat: num('start in beats'), startSec: num('start in seconds (alternative to startBeat)'), durBeats: num('duration in beats, above 0, default 2'), label: str('label'), velocity: num('0–1, default 0.78'), curve: str('pluck, swell, hold, gate, …') }, ['lane']),
    run: (a) => {
      requireActive(undefined); const A = E.A!;
      // checked before the note is added: one on a lane that does not exist, or without a length, is stored and never shown
      const lane = needNumber(a, 'lane', `a whole number from 0 to ${E.lanes.length - 1}, get_project lanes`);
      if (!Number.isInteger(lane) || lane < 0 || lane >= E.lanes.length) throw new ToolError(`lane must be a whole number from 0 to ${E.lanes.length - 1} (get_project lanes)`);
      if (a.startSec == null && a.startBeat == null) throw new ToolError('startBeat or startSec is needed: where the note starts');
      const start = a.startSec != null ? secondsToBeat(A, needNumber(a, 'startSec', 'seconds')) : needNumber(a, 'startBeat', 'beats');
      const dur = a.durBeats != null ? needNumber(a, 'durBeats', 'beats') : 2;
      if (dur <= 0) throw new ToolError('durBeats must be above 0');
      if (a.velocity != null) needNumber(a, 'velocity', '0–1');
      const n = addNote(lane, start, dur);
      if (a.label != null) n.label = String(a.label); if (a.velocity != null) n.velocity = Math.max(0, Math.min(1, needNumber(a, 'velocity', '0–1'))); if (a.curve != null) n.curve = String(a.curve) as typeof n.curve;
      bumpNotes(); markDirty(); return { id: n.id, lane: n.lane, startBeat: n.start, durBeats: n.dur, label: n.label };
    },
  },
  {
    name: 'delete_note', description: 'Delete a signal note of the active song by id.',
    inputSchema: obj({ id: str('note id') }, ['id']),
    run: (a) => { requireActive(undefined); const k = E.notes.findIndex((n) => n.id === a.id); if (k < 0) throw new ToolError(`no note ${a.id}`); pushUndo(); E.notes.splice(k, 1); bumpNotes(); markDirty(); return { deleted: a.id }; },
  },
  {
    name: 'get_keyframes', description: `Keyframe tracks of a song with their keys [beat, value 0–1, mode]. The mode is the interpolation of the segment that starts at the key — ${MODE_LIST_TEXT} (bend −1 … 1; ease slopes 0 … 3) — spelled out even where it is the lane default; the last key carries one only when it has its own.`,
    inputSchema: obj({ song: str('song id or name; empty = active song') }),
    run: (a) => {
      const { song } = resolveSong(a.song);
      // name: the lane as shown ("Track N" for an unnamed one); storedName: as stored ("" unnamed — then only its id names it);
      // smooth: what a key without a mode plays [0.41.0]
      // group / groupPath [0.49.0]: the KEYFRAMES group the lane sits in (absent at the top level); locked / muted when one does
      const d = songDataFor(song.id);
      const groups = song.id === E.songId ? E.kfGroups : d.kfGroups ?? [];
      // (one tree for the call — the active song's is kept between changes)
      const tree = groups.length ? (song.id === E.songId ? activeGroupTree().tree : groupTree(d.kfTracks, groups, d.paramGroups)) : null;
      const home = (id: string) => tree?.laneGroup.get(id) ?? null;
      const flag = (id: string, f: 'locked' | 'muted') => !!home(id) && groupChain(home(id), groups).some((g) => g[f]);
      return d.kfTracks.map((t, k) => ({
        id: t.id, index: k, name: trackLabel(t, k), storedName: t.name, smooth: t.smooth !== false, addr: t.addr,
        ...(home(t.id) ? { group: home(t.id), groupPath: groupPath(home(t.id), groups), ...(flag(t.id, 'locked') ? { locked: true } : {}), ...(flag(t.id, 'muted') ? { muted: true } : {}) } : {}),
        keys: t.keys.map((p, i) => (i < t.keys.length - 1 ? [p[0], p[1], segmentModeString(p, t.smooth)] : p[2] ? [p[0], p[1], segmentModeString(p, t.smooth)] : [p[0], p[1]])),
      }));
    },
  },
  {
    name: 'set_keyframes', description: `Write keys onto a keyframe track of the active song: [beat, value 0–1] or [beat, value, mode] (mode as get_keyframes gives it: ${MODE_LIST_TEXT}). The keys you send own the span from your first beat to your last: every key the track had between them, or on one of your beats, is replaced by what you send, and every key outside that span stays exactly as it was — the segments either side simply lead into your first and out of your last key. So a read, a change of values and a write back keeps every shape, and a phrase you write is never interleaved with old keys; to change one key, send that one key (it replaces the key on its beat, or is added). A key without a mode keeps the mode of the key it replaces, else the shape the track had at that beat, else the mode of the key before it. Beats snap to 1e-3. A key before beat 0 or past the song's end is left out (counted as outsideSong), never moved onto the song's first or last beat. Creates the track when it does not exist. replace=true clears the track first. Two keys on one beat are a cut (the value arriving, then the value leaving, in the order sent) and land as one — a cut is never turned into a ramp by a key sent near it; a third key on one beat is dropped (the first and the last stay, counted as leftOut). The result says the span it owned (span), the keys it replaced (replaced) and the keys written (written). One call is one undo step; a call that leaves the track playing exactly as it did, the last key's own mode included (get_keyframes, then set_keyframes of the same keys), changes nothing and takes none (unchanged: true).`,
    inputSchema: obj({ track: str('track id or name; empty = selected track'), keys: { type: 'array', description: '[[beat, value] or [beat, value, mode], …]', items: { type: 'array', minItems: 2, maxItems: 3 } }, replace: { type: 'boolean' } }, ['keys']),
    run: (a) => {
      requireActive(undefined);
      const limit = totalBeats();
      const keys: { b: number; v: number; mode: string | null }[] = [];
      let outside = 0;
      for (const k of a.keys as unknown[]) {
        const [b, v, m] = k as [unknown, unknown, unknown];
        const nb = Number(b), nv = Number(v);
        if (!Number.isFinite(nb) || !Number.isFinite(nv)) throw new ToolError(`a key is not two numbers: ${JSON.stringify(k)}`);
        // a bend is stored only as a plain decimal [0.41.0]: what playback reads beyond that (hex, Infinity, blanks) is refused, not guessed
        if (typeof m === 'string' && m.startsWith('bend:') && !wellFormedBend(m)) throw new ToolError(`malformed bend ${JSON.stringify(m)} — bend:<τ> takes a plain decimal τ from −1 to 1, such as bend:0.35 or bend:-0.8 (no blank, hex or Infinity)`);
        const mode = m == null ? null : cleanMode(m);
        if (m != null && !mode) throw new ToolError(`unknown mode ${JSON.stringify(m)} — ${MODE_LIST_TEXT}`);
        // outside the song (on the 1e-3 grid): left out and counted. Clamped onto the first or last beat, such keys made a cut
        // nobody sent there — or, merged with a key sent on that beat, a leftOut that named the wrong keys.
        if (r3(nb) < 0 || r3(nb) > r3(limit)) { outside++; continue; }
        keys.push({ b: r3(Math.max(0, Math.min(limit, nb))), v: r3(Math.max(0, Math.min(1, nv))), mode });
      }
      let tr = trackByRef(a.track);
      // a LOCKED KEYFRAMES group's lane takes no write [0.49.0]
      if (tr && refuseLocked([tr], 'set_keyframes')) throw new ToolError(`${trackLabel(tr, E.kfTracks.indexOf(tr))} sits in ${groupPath(groupOfLane(tr.id))}, which is LOCKED — set_keyframe_group {group, locked: false} first`);
      // one undo step: a new lane is made inside the snapshot addTrack takes
      const made = !tr;
      if (!tr) { tr = addTrack(); if (a.track) tr.name = String(a.track); } else pushUndo();
      const original = tr.keys;
      const lane = a.replace ? [] : original;
      // The sent keys own exactly their closed span. Outside keys keep their identity, including either side
      // of a nearby cut; there is no proximity merge or minimum-span exception.
      const sent = keys.map((k) => [k.b, k.v, k.mode ?? ''] as KfPoint).sort((x, y) => x[0] - y[0]);
      const { keys: kept, dropped } = capStacks(sent);
      const mine = new Set(kept);
      const open = new Set(kept.filter((k) => !k[2]));
      const from = kept[0]?.[0], to = kept.at(-1)?.[0];
      const survivors = from == null ? lane.slice() : lane.filter(k => k[0] < from || k[0] > to!);
      const next = [...survivors, ...kept].sort((a, b) => a[0] - b[0]);
      const lowerBound = (ks: readonly KfPoint[], b: number): number => {
        let lo = 0, hi = ks.length;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (ks[mid][0] < b) lo = mid + 1; else hi = mid; }
        return lo;
      };
      const laneDefault = tr.smooth !== false ? 'smooth' : 'linear';
      let sentBeat = NaN, rank = 0;
      for (let i = 0; i < next.length; i++) {
        const k = next[i];
        if (!mine.has(k)) continue;
        if (k[0] === sentBeat) rank++; else { sentBeat = k[0]; rank = 0; }
        const at = lowerBound(lane, k[0]), candidate = lane[at + rank];
        const replaced = candidate?.[0] === k[0] ? candidate : undefined;
        if (open.has(k)) {
          const prior = at > 0 && at < lane.length && lane[at][0] > k[0] ? lane[at - 1] : undefined;
          k[2] = replaced ? segmentModeString(replaced, tr.smooth) : prior ? segmentModeString(prior, tr.smooth)
            : i > 0 ? segmentModeString(next[i - 1], tr.smooth) : laneDefault;
          if (i === next.length - 1) k.length = 2;
        }
        // a key that plays as the one it replaces keeps that key's own spelling — none at all included — so what get_keyframes
        // spelled out for a read (the lane default, the last key's mode) is not written back into the lane as if it were new.
        // The spelling is looked up in the lane as it WAS: with replace=true the lane the keys merge into is empty, and
        // every mode the lane only had by default came back spelled out
        const old = original[lowerBound(original, k[0]) + rank];
        const stored = old?.[0] === k[0] ? old : undefined;
        if (stored && k[2] === segmentModeString(stored, tr.smooth)) { if (stored.length > 2) k[2] = stored[2]; else k.length = 2; }
      }
      const reports = {
        ...(from != null ? { span: [from, to], replaced: lane.length - survivors.length, written: kept.length } : {}),
        ...(outside ? { outsideSong: outside } : {}),
        ...(dropped ? { leftOut: dropped } : {}),
        ...(outside || dropped ? { note: [
          outside ? `${outside} key${outside === 1 ? '' : 's'} outside the song (before beat 0 or past beat ${r3(limit)}, its end) left out` : '',
          dropped ? `${dropped} key${dropped === 1 ? '' : 's'} left out — a beat holds at most two keys (a cut); the first and the last sent were kept` : '',
        ].filter(Boolean).join(' · ') } : {}),
      };
      // changed = plays differently: beats, values and every segment's mode — and the last key's OWN mode, when it has one:
      // it plays nothing yet, but it is what a key added after it plays, and get_keyframes shows it (a call that changed
      // only that came back unchanged and was thrown away). A round trip of get_keyframes' keys spells out modes the lane
      // only had by default — JSON said changed: an undo step, an unsaved project, the lane's keys swapped for copies.
      // Nothing changed as played: the lane as it was, untouched.
      const smooth = tr.smooth;
      const plays = (ks: readonly KfPoint[]) => ks.map((k, i) => `${k[0]}|${k[1]}|${i < ks.length - 1 || k[2] ? segmentModeString(k, smooth) : ''}`).join(';');
      if (!made && plays(next) === plays(original)) { discardLastUndo(); return { track: tr.id, name: tr.name, keys: original.length, unchanged: true, ...reports }; }
      tr.keys = next;
      bumpKeyframes(); markDirty();
      return { track: tr.id, name: tr.name, keys: tr.keys.length, ...reports };
    },
  },
  {
    name: 'rename_keyframe_track', description: 'Rename a KEYFRAMES lane of the active song, and optionally set its own OSC address — one undo step and a LOG line. Routes keep reading the lane (they follow its id); a route\'s label and automatic address keep the old name until set_route gives it the lane again (set_route {id, source: "kf:<lane id>"}). The result counts those routes.',
    inputSchema: obj({ track: str('lane id or current name'), name: str('the new name'), address: str('the lane\'s own OSC address, starting with / ("" clears it)') }, ['track', 'name']),
    run: (a) => {
      for (const key of Object.keys(a)) if (!['track', 'name', 'address'].includes(key)) throw new ToolError(`unknown argument: ${key}`);
      requireActive(undefined);
      const tr = laneArg(a.track);
      if (typeof a.name !== 'string' || !a.name.trim() || a.name.length > 128) throw new ToolError('name must be a nonempty string');
      const name = a.name.trim();
      let addr = tr.addr;
      if (a.address !== undefined) {
        if (typeof a.address !== 'string' || (a.address.trim() !== '' && !a.address.trim().startsWith('/'))) throw new ToolError('address must start with / ("" clears it)');
        addr = a.address.trim();
      }
      if (name === tr.name && addr === tr.addr) return { id: tr.id, name: tr.name, address: tr.addr, unchanged: true };
      if (refuseLocked([tr], 'rename_keyframe_track')) throw new ToolError(`${trackLabel(tr, E.kfTracks.indexOf(tr))} sits in ${groupPath(groupOfLane(tr.id))}, which is LOCKED — set_keyframe_group {group, locked: false} first`);
      const old = trackLabel(tr, E.kfTracks.indexOf(tr));
      pushUndo({ label: `rename lane · ${name}` });
      tr.name = name; tr.addr = addr;
      bumpKeyframes();
      log('info', 'keyframes', `lane renamed · ${old} → ${name}${addr !== '' && a.address !== undefined ? ` · address ${addr}` : ''} (mcp)`);
      const routes = routesReading('kf:' + tr.id).length;
      const twins = E.kfTracks.filter((x) => x !== tr && x.name.trim().toLowerCase() === name.toLowerCase()).length;
      return { id: tr.id, name, address: addr,
        ...(routes ? { routes, note: `${routes} route${routes === 1 ? '' : 's'} read${routes === 1 ? 's' : ''} this lane and keep${routes === 1 ? 's' : ''} sending; ${routes === 1 ? 'its' : 'their'} label and automatic address still say "${old}" until set_route {id, source: "kf:${tr.id}"}` } : {}),
        ...(twins ? { warning: `${twins} other lane${twins === 1 ? '' : 's'} already carr${twins === 1 ? 'ies' : 'y'} this name — refer to lanes by id` } : {}) };
    },
  },
  {
    name: 'delete_keyframe_track', description: 'Delete a KEYFRAMES lane of the active song, as the lane menu\'s Delete lane does: one undo step (undo brings it back with its id) and a LOG line. Routes reading it send nothing until they get a source (ROUTING marks them MISSING) — the result counts them. One component of a vector parameter is refused, as in the app.',
    inputSchema: obj({ track: str('lane id or name') }, ['track']),
    run: async (a) => {
      for (const key of Object.keys(a)) if (key !== 'track') throw new ToolError(`unknown argument: ${key}`);
      requireActive(undefined);
      const tr = laneArg(a.track);
      const verdict = laneDeletion(tr.id);
      if (!verdict.allowed) throw new ToolError(verdict.reason || 'this lane belongs to a parameter');
      if (refuseLocked([tr], 'delete_keyframe_track')) throw new ToolError(`${trackLabel(tr, E.kfTracks.indexOf(tr))} sits in ${groupPath(groupOfLane(tr.id))}, which is LOCKED — set_keyframe_group {group, locked: false} first`);
      const row = { id: tr.id, name: trackLabel(tr, E.kfTracks.indexOf(tr)), keys: tr.keys.length };
      const selected = useApp.getState().kfSel === tr.id;
      const next = deleteTrack(tr.id);
      if (E.kfTracks.some((t) => t.id === row.id)) throw new ToolError('the lane could not be deleted');
      if (selected) useApp.getState().setKfSelAuto(next);
      log('info', 'keyframes', `lane deleted · ${row.name} (${row.keys} key${row.keys === 1 ? '' : 's'}) (mcp)`);
      const missing = warnRoutesLosingSource(['kf:' + row.id]);
      (await import('./drawKf')).pruneKfSelection();
      return { deleted: row, ...(missing ? { routesMissing: missing } : {}) };
    },
  },
  {
    name: 'get_transport', description: 'Playing state and position: positionSec (full precision: where the audio engine is, what ROUTING and OSC send), heardSec (what the speakers play now: positionSec less the output latency), wallSec (Unix epoch seconds when both were true), rate (the exact playback speed, TEMPO and DECK SYNC pitch included; rateV is the TEMPO slider in whole %), durationSec, loop {a, b} in seconds or null, song (its id) and songName — the song the position and the duration are — and loading: true while a song is being switched in (its audio is loaded, its analysis and lanes are not yet: the lanes that play are still the previous song\'s; hold until it is false). lightact: how LightAct stands with the song while StruKture drives it over its API [0.72.1] — phase (in = in step, out = being put right, lost, still, ended, silent, starting, waiting for PLAY, idle = the song plays but nothing of it does in LightAct, off = STRUKTURE SYNC LOCK is off, chase = TC CHASE holds it), offSec (seconds LightAct is ahead of what is heard, minus = behind; null = not known), fixes, timeline and words; null when it does not.',
    inputSchema: obj({}),
    // one reading of the clock [0.41.0]: positionSec no longer rounded, the heard position and the exact rate beside it;
    // song stays an id string (the TD kit's link.py and recorder.py read it so) and names the song whose audio the clock
    // holds — during a switch the incoming one, with loading true — never the previous song beside the new one's duration
    run: async (a) => {
      only(a, []);
      const { lockReading } = await import('./lightactSync');
      const r = transportReading();
      return { playing: r.playing, positionSec: r.positionSec, heardSec: r.heardSec, wallSec: r.wallSec, rate: r.rate, rateV: r.rateV, durationSec: r.durationSec, loop: r.loop, song: r.songId, songName: r.songName, loading: r.switching, lightact: lockReading() };
    },
  },
  {
    name: 'transport', description: 'Control playback: play, pause, stop (pause + back to 0), seek (seconds), loop (a, b seconds). While a FILLER is the active entry (running, or stopped by PANIC) play, stop, seek and loop are refused with the reason: a filler runs on the live beat — it has no song to play, no playhead to move and no loop points (its loop is its LOOP bars); activate_song goes back to a song (while the filler runs, start_filler {back: true} does too).',
    inputSchema: obj({ action: { type: 'string', enum: ['play', 'pause', 'stop', 'seek', 'loop'] }, t: num('seek: the time in seconds (needed)'), a: num('loop: its start in seconds (needed)'), b: num('loop: its end in seconds (needed)') }, ['action']),
    run: (a) => {
      // FILLER [0.58.0]: what the transport would refuse is an error here, never a success that did nothing
      const guarded: TransportGuardAction | null = a.action === 'play' ? 'PLAY' : a.action === 'stop' || a.action === 'seek' ? 'SEEK' : a.action === 'loop' ? 'LOOP' : null;
      const why = guarded ? transportGuardWhy(guarded) : null;
      if (why) throw new ToolError(why);
      if (!E.A) throw new ToolError('no analysed song is active');
      switch (a.action) {
        case 'play': if (!useTransport.getState().playing) play(); break;
        case 'pause': pause(); break;
        case 'stop': pause(); seekTo(0); break;
        case 'seek': seekTo(Math.max(0, needNumber(a, 't', 'seconds'))); break;
        case 'loop': {
          const from = needNumber(a, 'a', 'loop start in seconds'), to = needNumber(a, 'b', 'loop end in seconds'), dur = duration();
          if (Math.min(dur, Math.max(from, to)) - Math.max(0, Math.min(from, to)) < 0.05) throw new ToolError(`a loop takes at least 0.05 s of the song (0 – ${r3(dur)} s)`);
          setLoopRange(from, to);
          break;
        }
        default: throw new ToolError(`unknown action ${a.action}`);
      }
      const t = useTransport.getState(); return { playing: t.playing, positionSec: r3(now()) };
    },
  },
  {
    // [0.41.0] the transport bar's TEMPO slider, as the slider moves it: no undo step; the call's LOG line, and playing
    // the transport's one TEMPO line (never a stop and a play)
    name: 'set_tempo', description: 'TEMPO: the transport bar\'s playback-speed slider, in whole percent from 50 to 150 (100 = the song\'s own speed; get_transport\'s rateV). Playing, the song goes on from where it is at the new speed — as when the slider moves; ROUTING, the timecode, the transport apps and the UNREAL BRIDGE follow. DECK SYNC, while it follows a DJ, sets the speed itself. No undo step (the slider has none). The call is one LOG line; while the song plays the transport adds one more, as the slider does: TEMPO 110 % @ 0:50.20 — the new speed and where it took effect (never a stop and a play: the music goes on).',
    inputSchema: obj({ percent: num('the TEMPO slider, 50–150 (100 = the song\'s own speed); whole percent, as the slider') }, ['percent']),
    run: (a) => {
      only(a, ['percent']);
      if (typeof a.percent !== 'number' || !Number.isFinite(a.percent) || a.percent < 50 || a.percent > 150) throw new ToolError('percent must be a number from 50 to 150 (100 = the song\'s own speed)');
      setRateV(Math.round(a.percent));
      const t = useTransport.getState();
      return { percent: t.rateV, rate: rate(), playing: t.playing };
    },
  },
  {
    // [0.41.0] a MOODS fader, as the fader moves it: no undo step, and the call is its one LOG line
    name: 'set_mood', description: 'A MOODS fader: one mood\'s weight from 0 (off) to 1 (the mood fully) — the mood by its id or its name (get_moods lists them) — as the fader moves it: KEYFRAMES\' output, ROUTING, TEST LIVE and the next bake take it at once. No undo step (a fader has none); the call is one LOG line.',
    inputSchema: obj({ mood: str('the mood: its id or its name (get_moods lists them)'), weight: num('the fader, 0–1 (0 = off)') }, ['mood', 'weight']),
    run: (a) => {
      only(a, ['mood', 'weight']);
      if (typeof a.mood !== 'string' || !a.mood.trim()) throw new ToolError('mood must be a mood id or name (get_moods lists them)');
      if (typeof a.weight !== 'number' || !Number.isFinite(a.weight) || a.weight < 0 || a.weight > 1) throw new ToolError('weight must be a number from 0 to 1 (0 = off)');
      const list = useMoods.getState().moods;
      const q = a.mood.trim();
      const named = list.filter((m) => m.name.trim().toLowerCase() === q.toLowerCase());
      const mood = list.find((m) => m.id === q) ?? (named.length === 1 ? named[0] : undefined);
      if (!mood) {
        if (named.length > 1) throw new ToolError(`${named.length} moods are named "${q}" — pass the id (get_moods lists them)`);
        throw new ToolError(`no mood "${q}" — ${list.length ? `the moods are ${list.map((m) => `"${m.name}"`).join(', ')}` : 'there are none yet (MOODS › + MOOD adds one)'}`);
      }
      setMoodWeight(mood.id, a.weight);
      const after = useMoods.getState().moods;
      const m = after.find((x) => x.id === mood.id)!;
      return { id: m.id, name: m.name, weight: m.weight, moodsUp: after.filter((x) => x.weight > 0).map((x) => x.name) };
    },
  },
  {
    name: 'ndi_sources', description: 'NDI VIEWER: the NDI sources found on the network (name, url) and the viewer state — the connected source, its size and fps, the proxy size. Starts the finder when needed.',
    inputSchema: obj({}),
    run: async () => ndiSummary(await ndiReady()),
  },
  {
    name: 'ndi_connect', description: 'NDI VIEWER: receive one NDI source — a name from ndi_sources such as "MACHINE (Output)"; an empty source disconnects. Optional proxy width (longest side, 160–1280, default 480), fps cap (1–60, default 12; a cap at or above the source rate passes every frame) and stream: "proxy" (the sender\'s ~640 px preview stream, cheap) or "full" (the full stream downscaled here, sharper). Waits up to 3 s for the first frame.',
    inputSchema: obj({ source: str('the source name from ndi_sources; empty = disconnect'), maxWidth: num('proxy size, longest side in px (160–1280)'), fps: num('encode cap in frames per second (1–60)'), stream: str('"proxy" (default, the sender\'s preview stream) or "full" (the full stream downscaled here)') }, []),
    run: async (a) => {
      const cur = await ndiReady();
      const stream = a.stream === 'full' || a.stream === 'proxy' ? a.stream : undefined;
      if (a.maxWidth !== undefined || a.fps !== undefined || stream) await configureNdi(Number(a.maxWidth ?? cur.maxWidth), Number(a.fps ?? cur.fpsCap), stream);
      const name = String(a.source ?? '').trim();
      let st = await connectNdi(name);
      if (!st) throw new ToolError('the host did not answer');
      // a sender may keep a receiver that has just disconnected waiting for seconds (LightAct: 4 s and more)
      if (name) for (let i = 0; i < 32 && st && st.framesEncoded === 0 && !st.error; i++) { await new Promise((r) => setTimeout(r, 250)); st = await refreshNdi(); }
      if (st?.error) throw new ToolError(st.error);
      return ndiSummary(st || cur);
    },
  },
  {
    name: 'ndi_frame', description: 'NDI VIEWER: the latest proxy frame of the connected NDI source as a JPEG image, plus its size, sequence number and age. Connect with ndi_connect first. Pass afterSeq (the seq of the frame you have) to wait up to a second for the NEXT frame — step through 30 fps material frame by frame.',
    inputSchema: obj({ afterSeq: num('return the first frame newer than this sequence number (waits up to 1 s)') }, []),
    run: async (a) => {
      const st = await ndiReady();
      if (!st.wanted) throw new ToolError('no NDI source connected — call ndi_connect with a name from ndi_sources');
      const f = await fetchNdiFrame(a.afterSeq !== undefined ? Number(a.afterSeq) : undefined);
      if (!f) throw new ToolError(st.connected ? (a.afterSeq !== undefined ? `${st.wanted}: no frame newer than ${a.afterSeq} within a second (${ndiLineFor(st)})` : `${st.wanted}: no frame yet — the source may be idle (${ndiLineFor(st)})`) : `${st.wanted}: not connected (${st.error || 'connecting'})`);
      const meta = { source: st.wanted, width: st.frameWidth, height: st.frameHeight, sourceWidth: st.sourceWidth, sourceHeight: st.sourceHeight, seq: f.seq, bytes: f.bytes, ageMs: st.lastFrameMs ? Math.max(0, Date.now() - st.lastFrameMs) : null, fps: Math.round(st.fps * 10) / 10, fpsOut: Math.round(st.fpsOut * 10) / 10 };
      return { content: [{ type: 'image', data: f.data, mimeType: 'image/jpeg' }, { type: 'text', text: JSON.stringify(meta) }] };
    },
  },
  {
    name: 'get_routes', description: 'Routing panel routes: source, target kind, address, on/off, and for OSC routes argType — the OSC type the value is sent as: "f" float32 (the default, an exact 0 or 1 included) or "i" int32 (the value rounded to 0 / 1, or - sendsWholeNumbers - turned into the LightAct control\'s own whole numbers); null for MIDI / DMX. sourceMissing (judged for the routes of the active song) = the lane, track or band the route reads is gone: such a route sends nothing until set_route gives it a source. addrAuto = the address is renamed when the source changes. gate (its own GATE or null), gateLabel (what opens it, how long, how it sends — an ON· source\'s or a MIDI NOTE route\'s own included), override (a LIVE OVERRIDE value or null), midiNote ({note, channel} for MIDI NOTE routes).',
    inputSchema: obj({}),
    run: () => useRouting.getState().mappings.map(routeRow),
  },
  {
    name: 'get_route_values', description: 'What each ROUTING route of the active song carries right now, to confirm a route is live without reading it in TouchDesigner: positionSec (where they are read: the playhead, or a running FILLER\'s place in its loop — playing is then true), input (the source there), value (what it sends now — through RESPONSE, GATE, INT rounding, OVERRIDE and BLACKOUT, as the row\'s meter shows it), gate (open or closed and why, what opens it, and its next opening in seconds; null when ungated), override (a value set by hand, or null), sent (the value it last sent), sentMsAgo and sends (how long ago, how many since the app started; null = never). Routes stream only while ROUTING streams — the song playing, capture live, LIVE ANALYSIS, a plugin, ESSENTIA LISTEN or a DJ deck playing; streaming says whether it does. GATE openings and closings and an OVERRIDE\'s set or release go out at once, streaming or not. id = one route; all = every route of the project (those of other songs carry no live value). show {route} flashes a row in ROUTING.',
    inputSchema: obj({ id: str('a route id from get_routes; omitted = every route of the active song'), all: { type: 'boolean', description: 'every route of the project, not only the active song\'s' } }),
    run: async (a) => {
      for (const key of Object.keys(a)) if (key !== 'id' && key !== 'all') throw new ToolError(`unknown argument: ${key}`);
      if (a.all !== undefined && typeof a.all !== 'boolean') throw new ToolError('all must be true or false');
      const { routeLive, frameIndex, routeValues, routeSends, routingStreaming } = await import('./routing');
      const { isBlackout } = await import('./perform');
      const { engineNow, fillerRunning } = await import('./fillers');
      const all = useRouting.getState().mappings;
      let rows = a.id !== undefined ? all.filter((m) => m.id === a.id) : a.all ? all : all.filter((m) => routeActive(m));
      if (a.id !== undefined && !rows.length) throw new ToolError(`no route "${String(a.id)}" — get_routes lists them`);
      // a running FILLER [0.58.0]: its routes read its loop where its clock is, as the sender does — playing, with the transport stopped
      const t = engineNow(), fi = frameIndex(t), at = performance.now(), playing = useTransport.getState().playing || fillerRunning();
      rows = rows.slice(0, 500);
      return {
        positionSec: t, playing, streaming: routingStreaming(playing), blackout: isBlackout(), sendIntervalMs: useSettings.getState().set.oscMs || 66,
        routes: rows.map((m) => {
          // the one value the sender sends and the row's meter shows (C1) [0.42.0]
          const L = routeLive(m, t, fi);
          const g = L.gate;
          const s = routeSends.get(m.id);
          return {
            id: m.id, source: m.src, target: m.target, addr: m.addr, kind: m.kind, on: m.on, active: routeActive(m), sourceMissing: routeActive(m) && routeSourceMissing(m.curve), ...(L.muted ? { sourceMuted: true } : {}), input: L.input, value: L.value,
            gate: g && { open: g.open, why: g.why && GATE_WHY_TEXT[g.why], label: g.label, carries: g.carries, implicit: g.implicit, nextOpenInSec: gateReport(m.id)?.nextOpenInSec ?? null },
            override: routeOverrideOf(m.id), sent: routeValues.get(m.id) ?? null, sentMsAgo: s ? Math.round(at - s.at) : null, sends: s?.count ?? 0,
          };
        }),
      };
    },
  },
  {
    name: 'set_route', description: 'Edit one ROUTING route by id (from get_routes): its source, on/off, address, OSC type, RESPONSE or GATE. source = a source key ("kf:<track id>", "sn:<lane index>", "rt:energy", "energy", "phase:beat" / "phase:bar" = where the playhead is in the beat / the 4-beat bar, 0–1, "on:beat" / "on:bar" / "on:phrase" / "on:section" = ON·BEAT … — open a GATE on each beat, bar, phrase (8 bars from bar 1) or section start of the song\'s BPM / BEAT GRID, …) or a source name as ROUTING lists it ("KEY·cut_threshold"); keyframe lanes are those of the ACTIVE song. An automatic address is renamed after the new source unless keepAddress is true — use that when a lane replaces another and the receiver already listens on the address. A GATE that nothing would open on the route\'s source is refused, with why. Every field given is one undo step.',
    inputSchema: obj({ id: str('route id'), source: str('new source: a key or a listed name'), keepAddress: { type: 'boolean', description: 'with source: leave the address as it is (it then stops following the source; default false)' }, on: { type: 'boolean' }, addr: str('a typed address (stops it following the source)'), argType: { type: 'string', enum: ['f', 'i'], description: 'OSC routes: float32 or int32' }, response: RESPONSE_ARG, gate: GATE_ARG }, ['id']),
    run: (a) => {
      for (const key of Object.keys(a)) if (!['id', 'source', 'keepAddress', 'on', 'addr', 'argType', 'response', 'gate'].includes(key)) throw new ToolError(`unknown route argument: ${key}`);
      if (typeof a.id !== 'string') throw new ToolError('id must be a route id');
      if (a.keepAddress !== undefined && typeof a.keepAddress !== 'boolean' || a.on !== undefined && typeof a.on !== 'boolean') throw new ToolError('keepAddress and on must be boolean');
      if (a.addr !== undefined && typeof a.addr !== 'string' || a.source !== undefined && typeof a.source !== 'string') throw new ToolError('addr and source must be strings');
      if (a.argType !== undefined && a.argType !== 'f' && a.argType !== 'i') throw new ToolError('argType must be f or i');
      const find = () => useRouting.getState().mappings.find((x) => x.id === String(a.id));
      const m = find();
      if (!m) throw new ToolError(`no route "${String(a.id)}" — get_routes lists the ids`);
      const patch: Partial<Mapping> = {};
      if (a.response !== undefined) patch.response = routeResponseArg(a.response);
      if (a.source !== undefined) {
        if (!routeActive(m)) throw new ToolError('this route belongs to another song: activate that song first (activate_song), its lanes are the ones a source can be picked from');
        const src = routeSourceByRef(String(a.source));
        Object.assign(patch, { curve: src.v, src: src.name, color: src.color });
        if (a.keepAddress === true) patch.addrAuto = false;
      }
      if (a.addr !== undefined) { patch.addr = String(a.addr); patch.addrAuto = false; }
      if (a.on !== undefined) patch.on = a.on === true;
      if (a.argType !== undefined) {
        if (m.kind !== 'OSC') throw new ToolError('argType applies to OSC routes only');
        patch.argType = a.argType as 'f' | 'i';
      }
      // BEAT GATES [0.42.0]: validated as the GATE editor's APPLY; null takes the route's own GATE off
      const gate = a.gate !== undefined ? routeGateArg(a.gate) : undefined;
      const candidate: Mapping = { ...m, ...patch };
      if (a.gate !== undefined) { if (gate) candidate.gate = gate; else delete candidate.gate; }
      if (patch.curve !== undefined && candidate.addrAuto !== false) candidate.addr = autoAddressFor(candidate, useRouting.getState().mappings.filter(x => x.id !== m.id));
      // a GATE given, or a new source under the route's own: refused when nothing would open it (set_route never leaves one closed for good)
      if ((a.gate !== undefined || patch.curve !== undefined) && candidate.gate?.enabled) {
        const problem = gateSourceProblem(candidate.gate, candidate);
        if (problem) throw new ToolError(problem);
      }
      if (JSON.stringify(candidate) === JSON.stringify(m)) return routeRow(m);
      const gateChanged = JSON.stringify(candidate.gate ?? null) !== JSON.stringify(m.gate ?? null);
      const capture = () => JSON.parse(JSON.stringify(find() ?? null)) as Mapping | null;
      const changed = runUndoTransaction({ label: 'MCP route edit', songIds: m.songId ? [m.songId] : [], capture, signature: () => JSON.stringify(capture()),
        restore: saved => { if (!saved) throw new Error('route no longer exists'); setMappings(useRouting.getState().mappings.map(x => x.id === m.id ? saved : x)); },
        apply: () => setMappings(useRouting.getState().mappings.map(x => x.id === m.id ? candidate : x)) });
      if (changed.error) throw new ToolError(changed.error);
      if (changed.changed) {
        const after = find();
        const cg = after ? compiledGateOf(after) : null;
        const gateText = !gateChanged ? '' : ` · GATE ${cg ? cg.label : after?.gate ? 'disabled — it plays ungated' : 'removed'}`;
        log('info', 'routing', `${m.src} — route updated by MCP${gateText}`);
      }
      return routeRow(find()!);
    },
  },
  {
    name: 'add_route', description: 'Add a ROUTING route, the same row + ROUTE makes. It shows in the ROUTING panel and the LOG. source = a source key or listed name, as set_route takes; keyframe lanes are those of the ACTIVE song. scope "song" pins it to the active song (+ ROUTE\'s default), "all" makes it an every-song route. addr omitted = the automatic `/strukture/<destination>/<source>` address. kind "MIDI NOTE" makes a route that plays one MIDI note per GATE opening, to Settings › MIDI › Output device (never while it is None): note and channel say which (default the next free note from 36 on channel 10); a source with no beats or hits of its own gets a GATE every beat, ½ beat long, unless gate is given. Returns the new route as get_routes reports it.',
    inputSchema: obj({
      source: str('a source key ("kf:<track id>", "sn:<lane index>", "rt:energy", "energy", "phase:beat" / "phase:bar", "on:beat" / "on:bar" / "on:phrase" / "on:section", …) or a name as ROUTING lists it ("KEY·Beam", "PHASE·BAR", "ON·BEAT"); default AN·ENERGY'),
      target: str('a destination name from Settings › OSC & NETWORK; default the first enabled one. A name no enabled destination carries goes to the first enabled one (the result says so)'),
      addr: str('a typed OSC address, starting with / (it then stays as typed); omitted = automatic, with /<song> before the source while the route is SONG. OSC routes only'),
      scope: { type: 'string', enum: ['song', 'all'], description: '"song" (default) = sent while the active song plays; "all" = every song' },
      on: { type: 'boolean', description: 'default true' },
      argType: { type: 'string', enum: ['f', 'i'], description: 'OSC routes: float32 (default) or int32' },
      kind: { type: 'string', enum: ['OSC', 'MIDI NOTE'], description: '"OSC" (default) or "MIDI NOTE" — a note per GATE opening. MIDI CC and DMX routes are made in ROUTING: + ROUTE, then the kind on its row' },
      note: num('MIDI NOTE routes: the note, a whole number 0–127 (36 = C1); default the next free one from 36 on its channel'),
      channel: num('MIDI NOTE routes: the MIDI channel, a whole number 1–16; default 10'),
      response: RESPONSE_ARG,
      gate: GATE_ARG,
    }),
    run: (a) => {
      for (const key of Object.keys(a)) if (!['source', 'target', 'addr', 'scope', 'on', 'argType', 'kind', 'note', 'channel', 'response', 'gate'].includes(key)) throw new ToolError(`unknown route argument: ${key}`);
      if (a.kind !== undefined && a.kind !== 'OSC' && a.kind !== 'MIDI NOTE') throw new ToolError(`add_route makes OSC and MIDI NOTE routes (asked for ${JSON.stringify(a.kind)}) — a MIDI CC or DMX route is made in ROUTING: + ROUTE, then the kind on its row`);
      const noteRoute = a.kind === 'MIDI NOTE';
      if (a.source !== undefined && typeof a.source !== 'string' || a.target !== undefined && typeof a.target !== 'string' || a.addr !== undefined && typeof a.addr !== 'string') throw new ToolError('source, target and addr must be strings');
      if (a.on !== undefined && typeof a.on !== 'boolean') throw new ToolError('on must be boolean');
      if (a.argType !== undefined && a.argType !== 'f' && a.argType !== 'i') throw new ToolError('argType must be f or i');
      if (a.scope !== undefined && a.scope !== 'song' && a.scope !== 'all') throw new ToolError('scope must be "song" or "all"');
      // MIDI NOTE [0.42.0]: a note and a channel in place of an address; the OSC fields stay OSC's
      if (!noteRoute && (a.note !== undefined || a.channel !== undefined)) throw new ToolError('note and channel apply to MIDI NOTE routes only');
      const whole = (v: unknown, lo: number, hi: number) => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
      if (a.note !== undefined && !whole(a.note, 0, 127)) throw new ToolError('note must be a whole number 0–127');
      if (a.channel !== undefined && !whole(a.channel, 1, 16)) throw new ToolError('channel must be a whole number 1–16');
      if (noteRoute && a.addr !== undefined) throw new ToolError('addr applies to OSC routes — a MIDI NOTE route takes note and channel');
      if (noteRoute && a.argType !== undefined) throw new ToolError('argType applies to OSC routes only');
      const all = a.scope === 'all';
      if (!all && !E.songId) throw new ToolError('no song is active — activate_song first, or scope "all" for an every-song route');
      const addr = a.addr !== undefined ? String(a.addr).trim() : undefined;
      if (addr !== undefined && !addr.startsWith('/')) throw new ToolError(`an OSC address starts with / (got ${JSON.stringify(a.addr)}) — leave addr out for the automatic one`);
      const response = routeResponseArg(a.response);
      let gate = routeGateArg(a.gate);
      const source = a.source !== undefined ? routeSourceByRef(String(a.source)) : undefined;
      // the route as its GATE sees it (AN·ENERGY = addMapping's default source)
      const probe = { curve: source?.v ?? 'energy', src: source?.name ?? 'AN·ENERGY', kind: noteRoute ? 'MIDI' as const : 'OSC' as const, addr: noteRoute ? formatMidiNoteAddr(Number(a.note ?? 36), Number(a.channel ?? 10)) : '' };
      // a MIDI NOTE route plays one note per opening: a source that opens nothing of its own starts with the editor's draft
      if (noteRoute && !gate && !compileGate(probe)?.trigger) gate = newGateDraft(probe);
      if (gate?.enabled) { const problem = gateSourceProblem(gate, probe); if (problem) throw new ToolError(problem); }
      const m = addMapping(E.songId, { source, target: String(a.target ?? '').trim() || undefined, addr, on: a.on as boolean | undefined, argType: a.argType as 'f' | 'i' | undefined, response, gate, all, by: 'mcp',
        ...(noteRoute ? { kind: 'MIDI NOTE' as const, note: a.note as number | undefined, channel: a.channel as number | undefined } : {}) });
      const note = destinationNote(m);
      return { ...routeRow(m), ...(note ? { note } : {}) };
    },
  },
  {
    name: 'set_route_override', description: 'LIVE OVERRIDE one ROUTING route (id from get_routes), as double-clicking its live value in ROUTING does: value 0–1 is sent instead of what the route computes (after its RESPONSE, GATE and INT) until it is released — value null releases it. The row shows it amber with OVERRIDE; it is never saved and is no undo step; PANIC, switching the route off, removing it, its song leaving and opening a project release it. BLACKOUT still sends 0 over it and gives it back when released. Setting or releasing sends the route once at once, even when nothing streams; releasing an EDGES or MIDI NOTE route sends its closed value (0 / note-off), never an opening. An INT route sends 0 or 1, a MIDI NOTE route plays its note with the value as velocity (0 = note-off), a DMX route sets its channel (another route on that channel still wins when higher). SHOW CHECK warns while one stands. Returns the route as get_routes reports it.',
    inputSchema: obj({ id: str('route id'), value: { anyOf: [{ type: 'number', minimum: 0, maximum: 1 }, { type: 'null' }] } }, ['id', 'value']),
    run: (a) => {
      for (const key of Object.keys(a)) if (key !== 'id' && key !== 'value') throw new ToolError(`unknown route argument: ${key}`);
      const id = String(a.id ?? '');
      if (a.value === null) {
        if (!useRouting.getState().mappings.some((x) => x.id === id)) throw new ToolError(`no route "${id}"`);
        if (!releaseRouteOverride(id, 'mcp')) throw new ToolError(`no OVERRIDE on route "${id}"`);
      } else {
        const r = setRouteOverride(id, a.value as number, 'mcp');
        if (!r.ok) throw new ToolError(r.error);
      }
      return routeRow(useRouting.getState().mappings.find((x) => x.id === id)!);
    },
  },
  {
    name: 'remove_route', description: 'Remove a ROUTING route by id (from get_routes), as the ✕ on its row does: the LOG keeps what it was. Returns the route as it was.',
    inputSchema: obj({ id: str('route id') }, ['id']),
    run: (a) => {
      for (const key of Object.keys(a)) if (key !== 'id') throw new ToolError(`unknown route argument: ${key}`);
      const m = useRouting.getState().mappings.find((x) => x.id === a.id);
      if (!m) throw new ToolError(`no route ${JSON.stringify(a.id ?? null)} — get_routes lists the ids`);
      const row = routeRow(m);
      removeMapping(m.id, 'mcp');
      return { removed: row };
    },
  },
  {
    name: 'duplicate_route', description: `Duplicate a ROUTING route (id from get_routes), as ⧉ on its row does: copies of it — same source, target, kind, scope, RESPONSE and type — right after it, logged. DMX: copy k lands step × k channels after the original (step = the fixture's channel footprint; past Ch 512 it rolls into the next universe), so a dimmer at Ch 1 ×11 step 4 patches 5, 9 … 45; the result counts copies on a channel already routed (clashes) and above the Settings universe count (beyond — not sent). MIDI copies take the next free CCs; OSC copies keep the address. copies 1–${MAX_ROUTE_COPIES} (default 1), step 1–512 (default 1, DMX only).`,
    inputSchema: obj({ id: str('route id'), copies: num(`how many copies, 1–${MAX_ROUTE_COPIES}`), step: num('DMX only: channels between copies, 1–512') }, ['id']),
    run: (a) => {
      for (const key of Object.keys(a)) if (!['id', 'copies', 'step'].includes(key)) throw new ToolError(`unknown route argument: ${key}`);
      const m = useRouting.getState().mappings.find((x) => x.id === a.id);
      if (!m) throw new ToolError(`no route ${JSON.stringify(a.id ?? null)} — get_routes lists the ids`);
      const copies = a.copies ?? 1;
      const step = a.step ?? 1;
      if (typeof copies !== 'number' || !Number.isInteger(copies) || copies < 1 || copies > MAX_ROUTE_COPIES) throw new ToolError(`copies must be a whole number, 1–${MAX_ROUTE_COPIES}`);
      if (typeof step !== 'number' || !Number.isInteger(step) || step < 1 || step > 512) throw new ToolError('step must be a whole number, 1–512');
      if (a.step !== undefined && m.kind !== 'DMX') throw new ToolError(`step applies to DMX routes only (this one is ${m.kind})`);
      const plan = duplicatePlan(m, copies, step);
      const made = duplicateRoute(m.id, copies, step, 'mcp');
      return { copies: made.map(routeRow), clashes: plan.clashes, beyond: plan.beyond };
    },
  },
  {
    name: 'show', description: 'Bring something into view for the operator: open a panel (as a floating panel when it is not in the workspace) or bring it forward; select a KEYFRAMES lane and scroll to it; bring a KEYFRAMES group into view (group); select a cue in CUE SHEET (the playhead stays where it is); frame a span in KEYFRAMES (or in WAVEFORM when that is the panel) by beats or seconds; filter the LOG; open a Settings tab; flash a ROUTING row (route id) with its live meter; select a saved MOVE in MOVE LIBRARY (move id from get_moves); open the SET LIST, at a song\'s ⋯ menu and its TC OFFSET field (setList, setListTc — what get_show_check\'s fixes point at); a row of UNREAL BRIDGE or BLENDER BRIDGE (unrealRow, blenderRow — what get_show_check\'s fixes point at). Changes the view only, never the show. With Settings › MCP › FOLLOW THE MODEL on (the default) every write already brings its result into view; show points at anything else.',
    inputSchema: obj({
      panel: { type: 'string', description: `a panel: ${PANEL_KEYS.map((k) => `${k} (${PANEL_NAMES[k]})`).join(', ')}` },
      lane: str('a KEYFRAMES lane id or name of the active song'), cue: str('a cue id or name of the active song'),
      group: str('a KEYFRAMES group id, path or name of the active song (get_keyframe_groups): the groups above it open, its header scrolls into view'),
      fromBeat: num('span start in beats'), toBeat: num('span end in beats'), fromSec: num('span start in seconds'), toSec: num('span end in seconds'),
      logFilter: str('text the LOG filters on ("mcp" = what models did; "" clears it)'), settings: { type: 'string', enum: [...SETTINGS_TAB_KEYS] },
      route: str('a route id (get_routes): its ROUTING row flashes and scrolls into view'), move: str('a move id (get_moves): selected in MOVE LIBRARY'),
      guide: str('a USER GUIDE section id (get_guide): the guide opens there ("" = its top)'),
      setList: str('SET LIST: "" opens the drawer; a song id (get_project) opens that song\'s ⋯ menu in it'),
      setListTc: { type: 'boolean', description: 'with a song id in setList: its TC OFFSET field too, ready to type' },
      unrealRow: { type: 'string', enum: [...UNREAL_ROWS], description: 'UNREAL BRIDGE: one of its rows — connection, live (TEST LIVE), bindings, create (CREATE LANES), bake — scrolled into view and flashed' },
      blenderRow: { type: 'string', enum: [...UNREAL_ROWS], description: 'BLENDER BRIDGE: one of its rows — connection, live (TEST LIVE), bindings (LINKED LANES), create (NEW LANES), bake — scrolled into view and flashed' },
    }),
    run: async (a) => {
      for (const key of Object.keys(a)) if (!['panel', 'lane', 'cue', 'fromBeat', 'toBeat', 'fromSec', 'toSec', 'logFilter', 'settings', 'route', 'move', 'guide', 'setList', 'setListTc', 'unrealRow', 'blenderRow', 'group'].includes(key)) throw new ToolError(`unknown argument: ${key}`);
      if (!Object.keys(a).length) throw new ToolError('nothing to show — pass a panel, lane, cue, span, logFilter, settings, route, move, guide, setList, unrealRow or blenderRow');
      const t: ShowTarget = {};
      if (a.panel !== undefined) {
        const q = String(a.panel).trim().toLowerCase();
        // keys are camelCase (resolumeTimeline): matched without case, like the names [0.39.0]
        const key = PANEL_KEYS.find((k) => k.toLowerCase() === q) ?? PANEL_KEYS.find((k) => PANEL_NAMES[k].toLowerCase() === q);
        if (!key) throw new ToolError(`no panel "${String(a.panel)}" — ${PANEL_KEYS.join(', ')}`);
        t.panel = key;
      }
      if (a.lane !== undefined) t.lane = laneArg(a.lane).id;
      if (a.group !== undefined) {
        const g = groupByRef(a.group);
        if (!g) throw new ToolError(`no KEYFRAMES group "${String(a.group)}" on the active song — get_keyframe_groups lists them`);
        t.kfGroup = g.id;
      }
      if (a.cue !== undefined) {
        const q = String(a.cue).trim().toLowerCase();
        const c = E.cues.find((x) => x.id === a.cue) ?? E.cues.find((x) => x.name.trim().toLowerCase() === q);
        if (!c) throw new ToolError(`no cue "${String(a.cue)}" on the active song — get_cues lists them`);
        t.cue = c.id;
      }
      const beats = a.fromBeat !== undefined || a.toBeat !== undefined, secs = a.fromSec !== undefined || a.toSec !== undefined;
      if (beats && secs) throw new ToolError('give the span in beats or in seconds, not both');
      if (beats || secs) {
        const [x, y] = beats ? [a.fromBeat, a.toBeat] : [a.fromSec, a.toSec];
        if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y) || y <= x) throw new ToolError('a span needs both ends, the end after the start');
        if (!E.A) throw new ToolError('no analysed song is active — activate_song first');
        t.fromBeat = beats ? x : secondsToBeat(E.A, x); t.toBeat = beats ? y : secondsToBeat(E.A, y);
      }
      if (a.logFilter !== undefined) { if (typeof a.logFilter !== 'string') throw new ToolError('logFilter must be a string'); t.logFilter = a.logFilter; }
      if (a.settings !== undefined) {
        if (!SETTINGS_TAB_KEYS.includes(a.settings as typeof SETTINGS_TAB_KEYS[number])) throw new ToolError(`settings must be one of ${SETTINGS_TAB_KEYS.join(', ')}`);
        t.settings = a.settings as typeof SETTINGS_TAB_KEYS[number];
      }
      if (a.route !== undefined) {
        const m = useRouting.getState().mappings.find((x) => x.id === a.route);
        if (!m) throw new ToolError(`no route "${String(a.route)}" — get_routes lists them`);
        t.route = m.id;
      }
      if (a.move !== undefined) {
        const { getReuseLibrary, loadDeviceReuseLibrary } = await import('./reuseLibraryStore');
        const { movePresets } = await import('./movePresets');
        loadDeviceReuseLibrary();
        const where = getReuseLibrary('project').moves.some((x) => x.id === a.move) ? 'project' : getReuseLibrary('device').moves.some((x) => x.id === a.move) ? 'device' : movePresets().some((p) => p.move.id === a.move) ? 'builtin' : null;
        if (!where) throw new ToolError(`no move "${String(a.move)}" in the project, device or built-in library — get_moves lists them`);
        t.move = { tab: 'moves', collection: where, id: String(a.move) };
      }
      if (a.guide !== undefined) t.guide = String(a.guide).trim().replace(/^#/, '');
      if (a.setList !== undefined) {
        if (typeof a.setList !== 'string') throw new ToolError('setList must be a song id (get_project) or "" for the SET LIST itself');
        if (a.setList !== '' && !useApp.getState().songs.some((s) => s.id === a.setList)) throw new ToolError(`no song "${a.setList}" in the set list — get_project lists them`);
        t.setList = a.setList;
      }
      if (a.setListTc !== undefined) {
        if (typeof a.setListTc !== 'boolean') throw new ToolError('setListTc must be true or false');
        if (a.setListTc && !t.setList) throw new ToolError('setListTc opens the TC OFFSET field of the song setList names — pass its id in setList');
        t.setListTc = a.setListTc;
      }
      if (a.unrealRow !== undefined) {
        if (!(UNREAL_ROWS as readonly unknown[]).includes(a.unrealRow)) throw new ToolError(`unrealRow must be one of ${UNREAL_ROWS.join(', ')}`);
        t.unrealRow = a.unrealRow as UnrealRow;
      }
      if (a.blenderRow !== undefined) {
        if (!(UNREAL_ROWS as readonly unknown[]).includes(a.blenderRow)) throw new ToolError(`blenderRow must be one of ${UNREAL_ROWS.join(', ')}`);
        t.blenderRow = a.blenderRow as UnrealRow;
      }
      const { showInApp } = await import('./mcpView');
      return showInApp(t);
    },
  },
  {
    name: 'log', description: 'Write a line to the app LOG panel (so the operator sees what a model is doing). Every tool call is a LOG line of its own already; use this to say why — the plan, the step, what to look at. With FOLLOW THE MODEL on, the LOG opens.',
    inputSchema: obj({ message: str('text') }, ['message']),
    run: (a) => { log('info', 'mcp', String(a.message || '')); return { ok: true }; },
  },
  // ---- developer tools (Settings › MCP › developer tools) ----
  {
    name: 'dev_state', description: 'Developer: a snapshot of the engine state (active song, analysis summary, counts, transport, stores).', dev: true,
    inputSchema: obj({}),
    run: () => { const app = useApp.getState(); return { songId: E.songId, analysed: !!E.A, dur: E.A?.dur ?? null, bpm: E.A?.bpm ?? null, notes: E.notes.length, cues: E.cues.length, kfTracks: E.kfTracks.length, lanes: E.lanes.length, bands: E.bands.length, transport: useTransport.getState(), app: { preset: app.preset, ready: app.ready, activeSong: app.activeSong, songs: app.songs.length, kfSel: app.kfSel, settingsOpen: app.settingsOpen }, project: useProject.getState(), prefs: usePrefs.getState() }; },
  },
  {
    name: 'dev_log', description: 'Developer: the last N lines of the app LOG panel.', dev: true,
    inputSchema: obj({ n: num('lines, default 50'), filter: str('substring filter') }),
    run: (a) => { const n = Math.max(1, Math.min(500, Number(a.n ?? 50))); const f = String(a.filter || '').toLowerCase(); const all = logEntries(); const rows = (f ? all.filter((e) => JSON.stringify(e).toLowerCase().includes(f)) : all).slice(-n); return rows; },
  },
  {
    name: 'dev_eval', description: 'Developer: evaluate JavaScript inside the app (async; `S` is window.__strukture, the dev hook). Returns the JSON of the result. Only available with developer tools on.', dev: true,
    inputSchema: obj({ js: str('JavaScript source; the value of the last expression (or a returned promise) is the result') }, ['js']),
    run: async (a) => {
      const S = (window as unknown as { __strukture?: unknown }).__strukture;
      const fn = new Function('S', `return (async () => { ${String(a.js)} })()`) as (S: unknown) => Promise<unknown>;
      const v = await fn(S);
      return JSON.parse(JSON.stringify(v ?? null, (_k, val) => (typeof val === 'bigint' ? Number(val) : val instanceof Float32Array ? Array.from(val.slice(0, 64)) : val)));
    },
  },
];

useMcp.setState({ toolNames: () => toolList(false).map((t) => t.name), devToolNames: TOOLS.filter((t) => t.dev).map((t) => t.name) });

/** developer tools: the Settings toggle or STRUKTURE_MCP_DEV=1 in the app's environment */
export function devToolsOn(): boolean { return usePrefs.getState().mcpDev || useMcp.getState().envDev; }

export function toolList(dev = devToolsOn()): { name: string; description: string; inputSchema: Record<string, unknown> }[] {
  return TOOLS.filter((t) => (!t.dev || dev) && !t.gate?.()).map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
}

/**
 * BACKUP [0.43.0]: what a STANDBY still takes from a model — a view change, a LOG note, and OPEN IN TOUCHDESIGNER (it
 * only starts a program on this computer, as the panel's button does there; the project's settings stay the LIVE's)
 */
const STANDBY_MCP_OK: ReadonlySet<string> = new Set(['show', 'log', 'touchdesigner_open']);
/** BACKUP [0.43.0]: why a STANDBY refuses a model's write */
export const STANDBY_REFUSAL = 'this computer is STANDBY (BACKUP) — model writes go to the LIVE computer; get_backup_status says which one is LIVE';

/** Who sent a gateway request [0.41.0]: the connection's serial and the name its client gave (`client`), '' when none. */
export interface McpCaller { id: string; name: string }

/** Handle one gateway request (`tools/list`, `tools/call`, `ping`). Returns the JSON-RPC-style result or throws. */
export async function handleMcpRequest(method: string, params: Record<string, unknown> | undefined, caller?: McpCaller): Promise<unknown> {
  if (method === 'ping') return { ok: true, app: 'StruKture' };
  if (method === 'tools/list') {
    const tools = toolList();
    logRepeat('info', 'mcp', 'tools/list', `a model read the tool list (${tools.length} tools)`);
    return { tools };
  }
  if (method === 'tools/call') {
    const name = String(params?.name || '');
    const tool = TOOLS.find((t) => t.name === name);
    const given = (params?.arguments && typeof params.arguments === 'object' ? params.arguments : {}) as Record<string, unknown>;
    // `quiet` is the client's flag, not the tool's [0.41.0]: a read with quiet: true changes no view (StruKture Link polls so)
    const { quiet, ...args } = given;
    const gated = tool?.gate?.() ?? null;
    if (!tool || (tool.dev && !devToolsOn()) || gated !== null || (quiet !== undefined && typeof quiet !== 'boolean')) {
      const why = !tool ? `unknown tool ${name}` : quiet !== undefined && typeof quiet !== 'boolean' ? 'quiet must be true or false' : gated ?? `${name} needs Settings › MCP › developer tools`;
      remember(name, false, 0, why, false, caller);
      logCall(name, args, 0, why, caller);
      return { content: [{ type: 'text', text: why }], isError: true };
    }
    const read = isReadCall(name, args);
    // BACKUP [0.43.0] (H3): on a STANDBY the show is the LIVE computer's — every model write is refused (a view change
    // and a LOG note are not writes); the answer names no computer (get_backup_status does, in its own field)
    if (!read && isStandbyNow() && !STANDBY_MCP_OK.has(name)) {
      remember(name, false, 0, STANDBY_REFUSAL, false, caller);
      logCall(name, args, 0, STANDBY_REFUSAL, caller);
      follow(name, args, null, true, quiet === true);
      return { content: [{ type: 'text', text: STANDBY_REFUSAL }], isError: true };
    }
    const t0 = performance.now();
    try {
      setMcpCalling(caller?.name ?? '');
      let result: unknown;
      try { result = await tool.run(args); } finally { setMcpCalling(null); }
      const ms = performance.now() - t0;
      remember(name, true, ms, summarize(args), read, caller);
      logCall(name, args, ms, undefined, caller);
      // BACKUP [0.43.0]: a write on the LIVE computer goes to the STANDBY's copy at once (the publisher re-hashes)
      if (!read && backupOn()) { try { backupHooks.afterMcpWrite(name); } catch { /* the copy's own safety poll catches up */ } }
      follow(name, args, result, false, quiet === true);
      // a tool may hand back MCP content itself (ndi_frame: an image part + a text part)
      if (result && typeof result === 'object' && Array.isArray((result as { content?: unknown }).content)) return { ...(result as object), isError: false };
      return { content: [{ type: 'text', text: JSON.stringify(result ?? null) }], isError: false };
    } catch (e) {
      const ms = performance.now() - t0;
      remember(name, false, ms, (e as Error).message, read, caller);
      logCall(name, args, ms, (e as Error).message, caller);
      follow(name, args, null, true, quiet === true);
      return { content: [{ type: 'text', text: (e as Error).message }], isError: true };
    }
  }
  throw new ToolError(`unknown method ${method}`);
}

const summarize = (a: Record<string, unknown>) => { const s = JSON.stringify(a); return s.length > 80 ? s.slice(0, 80) + '…' : s; };
/** A caller as one key: its name, or '' for a client that gave none (it may reconnect for every request) [0.41.0]. */
const callerKey = (caller?: McpCaller) => caller?.name || '';
/** when each caller's read of each tool was last recorded in `recent` */
const lastRecorded = new Map<string, number>();
const RECORD_READ_MS = 1000;
/**
 * The top bar's recent calls. A poller's reads are recorded at most once a second per caller and tool, so the chip pulses
 * once a second, not at the poll rate; writes and refusals are always recorded [0.41.0].
 */
function remember(tool: string, ok: boolean, ms: number, detail: string, read = false, caller?: McpCaller): void {
  if (ok && read) {
    const key = `${callerKey(caller)}|${tool}`;
    const at = Date.now();
    const was = lastRecorded.get(key);
    if (was !== undefined && at - was < RECORD_READ_MS) return;
    lastRecorded.set(key, at);
    if (lastRecorded.size > 200) for (const [k, t] of lastRecorded) if (at - t >= RECORD_READ_MS) lastRecorded.delete(k);
  }
  useMcp.setState((s) => ({ recent: [{ t: Date.now(), tool, ok, ms: Math.round(ms), detail }, ...s.recent].slice(0, 50), rev: s.rev + 1 }));
}

/** Tools that only read: a model polling one (ndi_frame, get_transport) updates its LOG line (×N) instead of adding lines. */
// earshot_* [0.46.0] only listen: a STANDBY takes them, and a model listening again keeps one line per tool (each listen
// that ends is an EARSHOT line of its own, written by the MCP server that heard it)
const READ_TOOL = /^(get_|estimate_|detect_|earshot_|ndi_sources$|ndi_frame$|dev_state$|dev_log$|essentia_status$|essentia_song_values$|deck_history$|notch_status$|unreal_status$|unreal_inspect$|blender_status$|blender_inspect$|disguise_status$|touchdesigner_status$|touchdesigner_inspect$|lightact_status$|lane_values$|shotz_status$|shotz_cuts$|shotz_proposal$)/;
/** Tools that read when called with no argument and write with one [0.41.0]. */
const READ_WITHOUT_ARGUMENTS = new Set(['timecode_out', 'essentia_settings']);

/** Whether this call only reads: a read tool, or a read-or-write tool called without arguments [0.41.0]. */
export function isReadCall(tool: string, args: Record<string, unknown>): boolean {
  return READ_TOOL.test(tool) || (READ_WITHOUT_ARGUMENTS.has(tool) && Object.keys(args).length === 0);
}

/**
 * Every MCP call leaves a LOG line under `mcp` — reads, writes and refusals — so the operator can follow and later
 * reconstruct what a model did: the tool, its arguments (all of them in the line's detail), the time it took or why it
 * was refused (a warning, not an error: the model asked for something the app would not do), and who called when the
 * client gave its name [0.41.0]. The `log` tool's own line is the record of that call.
 */
function logCall(tool: string, args: Record<string, unknown>, ms: number, refused?: string, caller?: McpCaller): void {
  if (tool === 'log' && refused === undefined) return;
  const shown = Object.keys(args).length ? ` ${summarize(args)}` : '';
  const full = Object.keys(args).length ? JSON.stringify(args) : '';
  const who = caller ? ` — ${caller.name || 'client ' + caller.id}` : '';
  const line = refused !== undefined ? `${tool}${shown} · refused: ${refused}${who}` : `${tool}${shown} · ${Math.round(ms)} ms${who}`;
  // a read polled call after call is one line per caller and tool, updated where it stands whatever its arguments
  // (ndi_frame steps afterSeq, get_analysis pages a span) and whatever was logged after it [0.41.0]: the newest arguments
  // stay in the line; a refusal repeated the same way (ndi_frame before ndi_connect) is one line of its own
  if (isReadCall(tool, args)) logPoll(refused !== undefined ? 'warn' : 'info', 'mcp', `${callerKey(caller)}|${tool}${refused !== undefined ? ' ✕ ' + refused : ''}`, line, full);
  else log(refused !== undefined ? 'warn' : 'info', 'mcp', line, full);
}

/**
 * FOLLOW THE MODEL: what each call shows — a write its panel and the lane, cue or row it made (a preview, no planId,
 * writes nothing); a read the panel it reads, opened only by the first read of a session (follow()).
 */
const FOLLOW: Record<string, (a: Record<string, unknown>, r: Record<string, unknown>) => ShowTarget | null> = {
  add_cue: (_a, r) => ({ panel: 'cuesheet', cue: String(r.id) }),
  delete_cue: () => ({ panel: 'cuesheet' }),
  add_note: () => ({ panel: 'notes' }),
  delete_note: () => ({ panel: 'notes' }),
  set_keyframes: (_a, r) => ({ panel: 'keyframes', lane: String(r.track) }),
  rename_keyframe_track: (_a, r) => ({ panel: 'keyframes', lane: String(r.id) }),
  delete_keyframe_track: () => ({ panel: 'keyframes' }),
  // KEYFRAMES groups [0.49.0]: the group a write made or changed, opened and scrolled to; a read opens KEYFRAMES once
  get_keyframe_groups: () => ({ panel: 'keyframes' }),
  add_keyframe_group: (_a, r) => ({ panel: 'keyframes', ...(typeof r.id === 'string' && { kfGroup: r.id }) }),
  set_keyframe_group: (_a, r) => ({ panel: 'keyframes', ...(typeof r.id === 'string' && { kfGroup: r.id }) }),
  move_lanes_to_group: (_a, r) => ({ panel: 'keyframes', ...(typeof r.group === 'string' && { kfGroup: r.group }) }),
  ungroup_keyframe_group: () => ({ panel: 'keyframes' }),
  set_tempo_map: () => ({ panel: 'timeline' }),
  set_grid_offset: () => ({ panel: 'waveform' }),
  align_grid: (_a, r) => (typeof r.kickSec === 'number' && E.A ? { panel: 'waveform', fromBeat: Math.max(0, secondsToBeat(E.A, r.kickSec) - 4), toBeat: secondsToBeat(E.A, r.kickSec) + 4 } : { panel: 'waveform' }),
  add_route: (_a, r) => ({ panel: 'routing', route: String(r.id) }),
  set_route: (_a, r) => ({ panel: 'routing', route: String(r.id) }),
  // LIVE OVERRIDE [0.42.0]: the row it overrode or released, amber or back
  set_route_override: (_a, r) => ({ panel: 'routing', route: String(r.id) }),
  remove_route: () => ({ panel: 'routing' }),
  duplicate_route: (_a, r) => { const first = Array.isArray(r.copies) ? (r.copies[0] as { id?: unknown } | undefined)?.id : undefined; return { panel: 'routing', ...(typeof first === 'string' && { route: first }) }; },
  run_generator: (a) => (a.planId !== undefined ? { panel: 'keyframes' } : null),
  place_move: (a) => (a.planId !== undefined ? { panel: 'keyframes' } : null),
  restore_snapshot: (a) => (a.planId !== undefined ? { panel: 'keyframes' } : null),
  apply_template: (a) => (a.planId !== undefined ? { panel: 'keyframes' } : null),
  take_snapshot: (_a, r) => ({ panel: 'library', move: { tab: 'snapshots', collection: 'project', ...(typeof r.snapshotId === 'string' && { id: r.snapshotId }) } }),
  save_move: (_a, r) => ({ panel: 'library', move: { tab: 'moves', collection: r.libraryScope === 'device' ? 'device' : 'project', ...(typeof r.moveId === 'string' && { id: r.moveId }) } }),
  update_move: (_a, r) => ({ panel: 'library', move: { tab: 'moves', collection: r.libraryScope === 'device' ? 'device' : 'project', ...(typeof r.moveId === 'string' && { id: r.moveId }) } }),
  delete_move: (_a, r) => ({ panel: 'library', move: { tab: 'moves', collection: r.libraryScope === 'device' ? 'device' : 'project' } }),
  save_template: (_a, r) => ({ panel: 'library', move: { tab: 'templates', collection: r.libraryScope === 'device' ? 'device' : 'project', ...(typeof r.templateId === 'string' && { id: r.templateId }) } }),
  ndi_connect: () => ({ panel: 'ndi' }),
  time_lyrics: () => ({ panel: 'lyrics' }),
  export_lyrics: () => ({ panel: 'lyrics' }),
  log: () => ({ panel: 'log' }),
  // a read, shown all the same: the user reads the section the model is reading [0.33.2] — once a minute per section [0.41.0]
  get_guide: (_a, r) => (typeof r.anchor === 'string' ? { panel: 'guide', guide: r.anchor } : { panel: 'guide' }),
  // NOTCH BRIDGE [0.34.0]: the user sees the project, the links and the reports the model works with — its writes every
  // time, its reads (notch_status) by the first read of a session
  ...Object.fromEntries(NOTCH_TOOLS.map((t) => [t.name, () => ({ panel: 'notch' as const })])),
  // UNREAL BRIDGE [0.41.0]: its writes — the row they changed; its reads open the panel by the first read of a session
  unreal_link_lanes: () => ({ panel: 'unreal' as const, unrealRow: 'create' as const }),
  unreal_live: () => ({ panel: 'unreal' as const, unrealRow: 'live' as const }),
  unreal_bake: () => ({ panel: 'unreal' as const, unrealRow: 'bake' as const }),
  // OPEN IN UNREAL is the BAKE row's button [0.41.0]
  unreal_open: () => ({ panel: 'unreal' as const, unrealRow: 'bake' as const }),
  // a MOODS fader: the MOODS panel [0.41.0]; TEMPO is the transport bar's, always on screen — a write shows the LOG only
  set_mood: () => ({ panel: 'moods' as const }),
  unreal_status: () => ({ panel: 'unreal' as const }),
  unreal_inspect: () => ({ panel: 'unreal' as const }),
  // BLENDER BRIDGE [0.72.0]: as UNREAL BRIDGE's
  blender_link_lanes: () => ({ panel: 'blender' as const, blenderRow: 'create' as const }),
  blender_live: () => ({ panel: 'blender' as const, blenderRow: 'live' as const }),
  blender_bake: () => ({ panel: 'blender' as const, blenderRow: 'bake' as const }),
  blender_status: () => ({ panel: 'blender' as const }),
  blender_inspect: () => ({ panel: 'blender' as const }),
  // DISGUISE BRIDGE [0.50.0]: the panel shows the track, the bindings and the reports the model works with
  ...Object.fromEntries(DISGUISE_TOOLS.map((t) => [t.name, () => ({ panel: 'disguise' as const })])),
  // TOUCHDESIGNER BRIDGE: the panel shows the scenes, the bindings and the bakes the model works with (its reads by the
  // first read of a session)
  ...Object.fromEntries(TOUCHDESIGNER_TOOLS.map((t) => [t.name, () => ({ panel: 'touchdesigner' as const })])),
  // LIGHTACT BRIDGE [0.59.4]: the panel shows the project, the params and the bindings the model works with
  ...Object.fromEntries(LIGHTACT_TOOLS.map((t) => [t.name, () => ({ panel: 'lightact' as const })])),
  // KEYFRAMES' moves and notes → lanes [0.59.5]: the lanes they wrote; MIDI → NOTES: the notes it made
  keyframe_move: () => ({ panel: 'keyframes' as const }),
  notes_to_lanes: () => ({ panel: 'keyframes' as const }),
  midi_to_notes: () => ({ panel: 'notes' as const }),
  // CURVE LAB [0.64.0]: the lanes a write shaped (a preview writes nothing); the list, CURVE LAB itself
  apply_curve: (a) => (a.preview === true ? null : { panel: 'keyframes' as const }),
  get_curve_lab: () => ({ panel: 'curves' as const }),
  // the SHOTZ panel [0.61.0]: the cameras, the cut list and the proposal the model reads and makes
  ...Object.fromEntries(SHOTZ_TOOLS.map((t) => [t.name, () => ({ panel: 'shotz' as const })])),
  // ESSENTIA: the panel shows LISTEN, the song's analysis and the settings the model reads (first read) and changes
  ...Object.fromEntries(ESSENTIA_TOOLS.map((t) => [t.name, () => ({ panel: 'essentia' as const })])),
  // DECK HISTORY: the panel shows the tracks the model reads (first read)
  ...Object.fromEntries(DECK_TOOLS.map((t) => [t.name, () => ({ panel: 'deckhistory' as const })])),
  // TIMECODE OUT: the TIMECODE panel and its OUT line show what the model switches (with arguments, a write) and reads
  // (without, a read: first read only)
  timecode_out: () => ({ panel: 'timecode' as const }),
  // TIMECODE OUT dots [0.40.0], SHOW CHECK [0.39.0], DECK SYNC over MCP [0.40.0] (DECK VIEWER, never DECK HISTORY): a
  // model's first read opens the panel; polling it never opens or raises it again over the operator's work
  get_timecode_health: () => ({ panel: 'timecode' as const }),
  get_show_check: () => ({ panel: 'showcheck' as const }),
  get_decks: () => ({ panel: 'deckviewer' as const }),
  // ARM [0.59.10]: DECK VIEWER shows each slot's arm
  arm_deck: () => ({ panel: 'deckviewer' as const }),
  // BACKUP [0.43.0]: a model's first read opens Settings › BACKUP, where the pair and its readiness show
  get_backup_status: () => ({ settings: 'backup' as const }),
  // a write into the active song shows its first changed cue; into another song, that song in SET LIST (CUE SHEET shows the active song only)
  adopt_cues: (_a, r) => (r.active === true ? { panel: 'cuesheet' as const, ...(typeof r.firstCueId === 'string' && { cue: r.firstCueId }) } : typeof r.songId === 'string' ? { setList: r.songId } : null),
  import_reaper: (_a, r) => (r.active === true ? { panel: 'cuesheet' as const, ...(typeof r.firstCueId === 'string' && { cue: r.firstCueId }) } : typeof r.songId === 'string' ? { setList: r.songId } : null),
  export_reaper: (_a, r) => (typeof r.songId === 'string' ? { setList: r.songId } : null),
  // an Ableton import [0.53.0]: the first KEYFRAMES lane it made or updated, else its first changed cue, else the song
  import_ableton: (_a, r) => (typeof r.firstLaneId === 'string' ? { panel: 'keyframes' as const, lane: r.firstLaneId }
    : typeof r.firstCueId === 'string' ? { panel: 'cuesheet' as const, cue: r.firstCueId }
      : typeof r.songId === 'string' ? { setList: r.songId } : null),
  // a whole Live Set [0.54.0]: SET LIST, where its songs landed
  import_live_set: () => ({ setList: '' }),
  // FILLER slots [0.58.0]: the filler a write made or changed, in SET LIST with its ⋯ open; a start, PERFORM's FILLERS
  get_fillers: () => ({ setList: '' }),
  add_filler: (_a, r) => (typeof r.id === 'string' ? { setList: r.id } : { setList: '' }),
  set_filler: (_a, r) => (typeof r.id === 'string' ? { setList: r.id } : { setList: '' }),
  remove_filler: () => ({ setList: '' }),
  start_filler: () => ({ panel: 'perform' as const }),
  set_filler_fallback: () => ({ panel: 'decksync' as const }),
};

/** The panels a model's reads opened this session: a read opens its panel by the first read only [0.41.0]. */
const readOpened = new Set<string>();
/** get_guide: when each section was last opened for a read — at most once a minute per section [0.41.0] */
const guideOpenedAt = new Map<string, number>();
const GUIDE_REOPEN_MS = 60000;

/** A new session for FOLLOW THE MODEL's first-read rule: every read may open its panel once again (the tests start each case so). */
export function resetFollowReads(): void {
  readOpened.clear();
  guideOpenedAt.clear();
}

/**
 * FOLLOW THE MODEL (Settings › MCP). A write brings its result into view: the LOG first (opened small when closed, a
 * floating one raised), then the write's own panel over it [0.31.0]; a refused write opens the LOG. A read never opens
 * or raises the LOG [0.41.0]: a model's first read of a session opens its panel when that panel is closed (get_show_check
 * SHOW CHECK, get_decks DECK VIEWER, notch_status NOTCH BRIDGE …, get_backup_status Settings › BACKUP unless Settings
 * shows it already [0.43.0]), and after that a model polling it moves nothing, the
 * operator's panels stay where they put them; get_guide opens the section it read, at most once a minute per section; a
 * read with `quiet: true` (a client polling for itself, such as StruKture Link) changes no view at all. A view change
 * never fails the call that asked for nothing but the work.
 */
function follow(tool: string, args: Record<string, unknown>, result: unknown, refused = false, quiet = false): void {
  if (!usePrefs.getState().mcpFollow) return;
  const read = isReadCall(tool, args);
  if (read && refused) return;
  // quiet [0.41.0 reads, 0.44.0 writes]: the caller moves no view — the WEB REMOTE's phone presses never raise the LOG
  // or a panel on the show screen
  if (quiet) return;
  const view = refused ? undefined : FOLLOW[tool];
  let target: ShowTarget | null = null;
  try { target = view ? view(args, result && typeof result === 'object' ? result as Record<string, unknown> : {}) : null; } catch { /* ignore */ }
  if (read) {
    if (!target) return;
    if (tool === 'get_guide') {
      const anchor = target.guide ?? '';
      const at = guideOpenedAt.get(anchor);
      if (at !== undefined && Date.now() - at < GUIDE_REOPEN_MS) return;
      guideOpenedAt.set(anchor, Date.now());
    } else {
      // a read keyed by its panel, or by its Settings tab [0.43.0]
      const key = target.panel ?? (target.settings ? `settings:${target.settings}` : '');
      if (!key || readOpened.has(key)) return;
      readOpened.add(key);
      const app = useApp.getState();
      if (target.panel) {
        const d = app.dock;
        if (hasPanel(d.layout, target.panel) || d.floats[target.panel]) return;   // open already: the first read raises nothing
      } else if (app.settingsOpen && app.stTab === target.settings) return;        // Settings shows that tab already
    }
    const shown = target;
    void import('./mcpView').then((m) => m.showInApp(shown, { follow: true })).catch(() => undefined);
    return;
  }
  void import('./mcpView').then(async (m) => {
    await m.followLog(!refused);
    if (target) await m.showInApp(target, { follow: true });
  }).catch(() => undefined);
}

// ---------- gateway control (native host) ----------

interface GatewayStatus { running?: boolean; port?: number; token?: string; clients?: number; requests?: number; error?: string; scriptPath?: string; pythonPath?: string; discoveryPath?: string; discoveryError?: string; discoveryWritten?: string[]; discoveryPaths?: string[]; envConfigured?: boolean; envPort?: number; envDev?: boolean; clientList?: unknown[]; events?: unknown[]; eventSeq?: number }

/** One connection of the host's clientList, its fields made safe. */
function clientOf(raw: unknown): McpClient {
  const c = (raw ?? {}) as Record<string, unknown>;
  const ago = c.lastRequestAgoSec;
  return { serial: Number(c.serial) || 0, name: String(c.name ?? ''), requests: Number(c.requests) || 0, inFlight: Number(c.inFlight) || 0, connectedSec: Number(c.connectedSec) || 0, lastRequestAgoSec: typeof ago === 'number' && Number.isFinite(ago) ? ago : null };
}

let lastDiscoveryError = '';
let lastWritten = '';
/** the named clients the LOG said were connected */
const namedClients = new Set<string>();
/** the last gateway event the LOG has (the host's ring keeps the last 100, its seq never goes back) */
let lastGatewayEvent = 0;
/** What the gateway refused or gave up on [0.41.0] (the 33rd connection, a line over 1 MB, a wrong token, …): each once, in order. */
function logGatewayEvents(s: GatewayStatus): void {
  if (!Array.isArray(s.events)) return;
  for (const raw of s.events) {
    const e = (raw ?? {}) as { seq?: unknown; level?: unknown; text?: unknown };
    const seq = Number(e.seq) || 0;
    if (seq <= lastGatewayEvent) continue;
    lastGatewayEvent = seq;
    const level = e.level === 'error' ? 'error' : e.level === 'info' ? 'info' : 'warn';
    log(level, 'mcp', String(e.text ?? ''));
  }
}
/** a test resets what the LOG has seen */
export function resetGatewayEventsForTest(): void { lastGatewayEvent = 0; }
function applyStatus(s: GatewayStatus | null | undefined): void {
  if (!s) return;
  logGatewayEvents(s);
  const de = String(s.discoveryError || '');
  const written = Array.isArray(s.discoveryWritten) ? s.discoveryWritten.map(String) : [];
  if (de !== lastDiscoveryError) { lastDiscoveryError = de; if (de) log(written.length ? 'warn' : 'error', 'mcp', de); }
  if (s.running && written.length && written.join('|') !== lastWritten) { lastWritten = written.join('|'); log('info', 'mcp', `discovery file written · ${written.join(' · ')}`); }
  // the gateway keeps connections open [0.41.0]: a client that names itself is said once when it connects and when it goes
  // (a client that gives no name — one connection per request — never is)
  const clientList = Array.isArray(s.clientList) ? s.clientList.map(clientOf) : null;
  if (clientList) {
    const names = new Set(clientList.map((c) => c.name).filter(Boolean));
    for (const n of names) if (!namedClients.has(n)) { namedClients.add(n); logOnce('info', 'mcp', 'mcp-client:' + n, `MCP — ${n} connected (it keeps its connection open)`); }
    for (const n of [...namedClients]) if (!names.has(n)) { namedClients.delete(n); log('info', 'mcp', `MCP — ${n} disconnected`); clearLogOnce('mcp-client:' + n); }
  }
  useMcp.setState((st) => ({ running: !!s.running, port: s.port || st.port, token: s.token || '', clients: s.clients || 0, requests: Number(s.requests) || 0, error: s.error || '', scriptPath: s.scriptPath || st.scriptPath, pythonPath: s.pythonPath || st.pythonPath, discoveryPath: s.discoveryPath || st.discoveryPath,
    discoveryWritten: written, discoveryPaths: Array.isArray(s.discoveryPaths) ? s.discoveryPaths.map(String) : st.discoveryPaths, discoveryError: de, envConfigured: !!s.envConfigured, envDev: !!s.envDev, clientList: clientList ?? st.clientList, rev: st.rev + 1 }));
}

let lastStatusAt = -Infinity;
export async function refreshMcpStatus(): Promise<GatewayStatus | null> {
  if (!isNative()) return null;
  lastStatusAt = Date.now();
  try { const s = await invoke<GatewayStatus>('mcpStatus', []); applyStatus(s); return s; } catch { return null; /* older host */ }
}

/** The gateway's status is read at most once a second after requests [0.41.0] (a model polling 20 times a second is one read a second). */
export const MCP_STATUS_MIN_MS = 1000;
let statusTimer: ReturnType<typeof setTimeout> | null = null;
/** Read the gateway's status soon: at once when the last read is a second old, else once that second is up — one timer for every request meanwhile. */
export function scheduleMcpStatus(): void {
  if (statusTimer) return;
  const wait = Math.max(0, lastStatusAt + MCP_STATUS_MIN_MS - Date.now());
  statusTimer = setTimeout(() => { statusTimer = null; void refreshMcpStatus(); }, wait);
}

export async function startMcp(port = usePrefs.getState().mcpPort): Promise<boolean> {
  if (!isNative()) { log('warn', 'mcp', 'the MCP server runs in the desktop app'); return false; }
  try {
    const s = await invoke<GatewayStatus>('mcpStart', [port]);
    applyStatus(s);
    if (s?.running) log('info', 'mcp', `MCP server listening on 127.0.0.1:${s.port} · connect a model with Helpers/strukture_mcp.py (Settings › MCP has the config)`);
    else log('error', 'mcp', `MCP server did not start · ${s?.error || 'unknown error'}`);
    return !!s?.running;
  } catch (e) { log('error', 'mcp', `MCP server · ${(e as Error).message} (host without MCP support?)`); return false; }
}

export async function stopMcp(): Promise<void> {
  if (!isNative()) return;
  try { applyStatus(await invoke<GatewayStatus>('mcpStop', [])); log('info', 'mcp', 'MCP server stopped'); } catch { /* ignore */ }
}

let installed: (() => void) | null = null;
/** Listen for forwarded requests; start the server when the device pref says so. Called once at boot in the desktop app. */
export async function bootMcp(): Promise<void> {
  if (!isNative() || installed) return;
  installed = onNativeEvent('strukture_mcp', (payload) => {
    const p = (payload ?? {}) as { id?: string; method?: string; params?: Record<string, unknown>; client?: { serial?: unknown; name?: unknown }; event?: unknown };
    // the gateway refused or gave up on something [0.41.0]: its status carries the event for the LOG
    if (p.event === true) { scheduleMcpStatus(); return; }
    const id = String(p.id || '');
    // who asked [0.41.0]: the connection's serial and the name its client gave
    const caller: McpCaller | undefined = p.client ? { id: String(p.client.serial ?? ''), name: String(p.client.name || '') } : undefined;
    void handleMcpRequest(String(p.method || ''), p.params, caller)
      .then((result) => invoke('mcpRespond', [id, result, '']))
      .catch((e: Error) => invoke('mcpRespond', [id, null, e.message || String(e)]))
      .finally(() => { scheduleMcpStatus(); });
  });
  const st = await refreshMcpStatus();
  // STRUKTURE_MCP_TOKEN in the environment means the operator wants the server up with that token
  if (usePrefs.getState().mcpEnabled || st?.envConfigured) await startMcp();
  // the host re-asserts the discovery file whenever its status is read: keep that ticking
  setInterval(() => { if (usePrefs.getState().mcpEnabled) void refreshMcpStatus(); }, 30000);
}
