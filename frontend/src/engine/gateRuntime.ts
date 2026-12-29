/**
 * BEAT GATES + LIVE OVERRIDE [0.42.0] — the glue between ROUTING's routes and the edge engine (gateEdges.ts), and the
 * runtime of LIVE OVERRIDE.
 *
 * Once per frame (tick.ts, after the loop wrap and before the meters) gateFrame hands the engine the gated routes and a
 * reader, and sends the edges it returns at once, outside the Send interval (D1): an OSC opening or closing as its own
 * packet (TIME destinations stamped), a MIDI CC, a MIDI NOTE on / off, a DMX frame (forced while ROUTING is not streaming,
 * one best-effort frame while it streams — N7). Every close goes to the wire its opening went to.
 *
 * An OVERRIDE (double-click a route's live value, or set_route_override) is set, changed and released here: each sends the
 * route once at once, even with nothing streaming; routeLive (routing.ts) carries it while it stands. PANIC, BLACKOUT,
 * a route switched off, removed or out of scope, a song switch, a project open and a page unload are all handled here,
 * from listeners startGateEngine installs (never at module load — the import cycle lesson).
 *
 * BACKUP [0.43.0]: a STANDBY computer runs all of this warm — every send it makes is held — and takes the LIVE computer's
 * OVERRIDEs as state (applyMirroredOverrides, no LOG lines); at a takeover every standing OVERRIDE goes out once
 * (resendStandingOverrides).
 */
import { routeSourceMuted } from './routing';
import { collectDmx, compiledGateOf, destFor, frameIndex, mappings, midiCcOut, noteRouteSend, onRoutesChanged, oscMonitor, parseDmxAddr, parseMidiAddr, routeActive, routeArg, routeArgType, routeArgValue, routeIntsOf, routeGateSig, routeKindChoice, routeLive, routeOutputValue, routeSourceMissing, routeVal, routeValues, routingStreaming, sendRoutePackets, sendRoutesOnce, type Mapping, type OscPacket } from './routing';
import { intShare, wholeNumber } from './routeInts';
import { advanceGates, closeGates, startGateEdges, type GateReader, type GateRouteInput } from './gateEdges';
import { deckSourceValOn } from './deckWave';
import { deckEssValOn } from './deckEssentia';
import { allNotesOff, isMidiNoteAddr, noteOff, noteOn, notePort, notesOffWhere, noteVelocity, openNoteOutput, parseMidiNoteAddr, soundingNotes } from './noteOut';
import { bumpOverrides, routeOverrides } from './routeOverride';
import type { GateClosedWhy, GateEdge, GateWire } from './gateState';
import { isBlackout, onPanic, usePerform } from './perform';
import { useTransport } from './clock';
// the playhead — a running FILLER's place in its loop [0.58.0]: an OVERRIDE released, a DMX edge frame
import { engineNow as now } from './fillers';
import { E, onActiveSong } from './state';
import { useSettings } from '@/settings/settings';
import { artnetTarget, dmxLevel, sendDmxFrames } from './artnet';
import { log, logRepeat } from '@/log/log';
import type { RouteProvenance } from './oscOutgoing';
import { backupOn, backupRoleNow, outputsHeld } from './backupGate';
import { useBackup } from './backupStore';

export { useRouteOverrides, routeOverrideOf } from './routeOverride';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ---------- the reader the engine gets ----------

/** where a route's opening goes now; null = nowhere (no destination, no MIDI output, an address that names nothing) */
function wireOf(m: Mapping): GateWire | null {
  if (m.kind === 'OSC') {
    const d = destFor(m.target);
    return d && m.addr.startsWith('/') ? { kind: 'osc', host: d.host, port: d.port, address: m.addr, argType: routeArgType(m), ints: routeIntsOf(m), dest: d.name } : null;
  }
  if (m.kind === 'MIDI') {
    if (isMidiNoteAddr(m.addr)) {
      // a NOTE address that does not parse sends nothing — never a CC (X4)
      const p = parseMidiNoteAddr(m.addr);
      const port = p ? notePort() : null;
      return p && port ? { kind: 'note', port, ch: p.ch, note: p.note } : null;
    }
    const c = parseMidiAddr(m.addr);
    return c ? { kind: 'cc', ch: c.ch, cc: c.cc } : null;
  }
  const s = parseDmxAddr(m.addr);
  return s && s.ch >= 1 && s.ch <= 512 ? { kind: 'dmx', universe: s.universe, ch: s.ch } : null;
}

/**
 * what the engine reads of a route: RESPONSE + INT, its source at a song second (a DECK· source at an opening on its deck's
 * grid: where that deck's clock has it), its wire and why it has none
 */
export const gateReader: GateReader = {
  shape: (m, x) => { const v = routeOutputValue(m, x, false); return m.kind === 'OSC' && routeArgType(m) === 'i' ? intShare(v, routeIntsOf(m)) : v; },
  // [0.45.0] a deck's ESSENTIA sources too (DECK n·RMS …): read as the deck clock has the deck, not at its status
  input: (m, sec, deck) => (deck ? deckSourceValOn(m.curve, deck) ?? deckEssValOn(m.curve, deck) : null) ?? routeVal(m.curve, sec, frameIndex(sec)),
  wire: wireOf,
  noWire: (m): GateClosedWhy => (m.kind === 'MIDI' && isMidiNoteAddr(m.addr) ? (parseMidiNoteAddr(m.addr) ? 'no-output' : 'bad-address') : 'between'),
};

/**
 * The on, active routes that play a GATE — rebuilt when the route list or the song changes; overridden / missing each
 * frame, and the compiled GATE too (compiledGateOf's cache hit): a plugin's lane can turn from a level into a hit with the
 * route list unchanged (bumpAnalyzers), and its gate then opens on the hits. While one is a MIDI NOTE route, Web MIDI is
 * opened ahead of its first note (openNoteOutput); while one is a MIDI CC route, ROUTING's CC output ahead of its first
 * opening (midiCcOut).
 */
let gatedCache: { list: Mapping[]; songId: string | null; routes: GateRouteInput[]; notes: boolean; ccs: boolean } | null = null;
function gatedRoutes(): GateRouteInput[] {
  const list = mappings(), songId = E.songId;
  if (!gatedCache || gatedCache.list !== list || gatedCache.songId !== songId) {
    const routes: GateRouteInput[] = [];
    for (const m of list) {
      if (!m.on || !routeActive(m, songId)) continue;
      const cg = compiledGateOf(m);
      if (cg) routes.push({ m, cg, sig: routeGateSig(m), overridden: false, missing: false });
    }
    const midi = routes.filter((r) => r.m.kind === 'MIDI');
    gatedCache = { list, songId, routes, notes: midi.some((r) => isMidiNoteAddr(r.m.addr)), ccs: midi.some((r) => !isMidiNoteAddr(r.m.addr)) };
  }
  if (gatedCache.notes) openNoteOutput();
  if (gatedCache.ccs) midiCcOut();
  for (const r of gatedCache.routes) {
    r.cg = compiledGateOf(r.m) ?? r.cg;
    // (a MUTEd KEYFRAMES group's lane [0.49.0] is no source for the edge engine either: it sends nothing)
    r.overridden = routeOverrides.has(r.m.id); r.missing = routeSourceMissing(r.m.curve) || routeSourceMuted(r.m.curve);
  }
  return gatedCache.routes;
}

// ---------- the frame ----------

let started = false;
/** OVERRIDE changes waiting for this frame's send: one send per route per frame */
const pendingOverrideSends = new Set<string>();

/** BLACKOUT sent the zeros the rig holds itself, with nothing streaming: its release gives the values back [0.64.0] */
let idleZeros = false;
/** PANIC sent the zeros the rig holds: only a source that streams again brings values back, never a BLACKOUT released */
let panicZeros = false;

const streamingNow = () => routingStreaming(useTransport.getState().playing);

/** tick.ts, every frame, after applyLoop and before the meters: sec = the post-loop playhead. A no-op until started (X11). */
export function gateFrame(sec: number, nowMs: number): void {
  if (!started) return;
  sendGateEdges(advanceGates(gatedRoutes(), gateReader, nowMs, sec), nowMs);
  if (pendingOverrideSends.size) flushOverrideSends(nowMs);
  if (routeOverrides.size) reconcileOverrides();
  if (panicZeros && !isBlackout() && streamingNow()) panicZeros = false;
}

function wireText(w: GateWire): string {
  switch (w.kind) {
    case 'osc': return w.address;
    case 'cc': return `MIDI CC ${w.cc} · ch ${w.ch + 1}`;
    case 'note': return `MIDI NOTE ${w.note} · ch ${w.ch + 1}`;
    case 'dmx': return `Art-Net U${w.universe} · Ch ${w.ch}`;
  }
}

/** the DMX routes' frame now: N7 — a forced frame while ROUTING does not stream, else one best-effort frame (never retried) */
function sendDmxNow(nowMs: number): void {
  const set = useSettings.getState().set;
  sendDmxFrames(collectDmx(now(), isBlackout()), nowMs, artnetTarget(set), !streamingNow());
}

/** the TIME destinations among `names`: an edge to one is a bundle with its stamp, as a send tick is */
function timedFor(names: Set<string>) {
  return useSettings.getState().set.dests.filter((d) => d.on && d.timestamp && names.has(d.name));
}

/**
 * The edges of a frame (or of a stop, BLACKOUT, PANIC …), in the order the engine gives them — close before open on a
 * retrigger, open before close for a window that fell between two frames. All OSC of a batch is one send; DMX one frame.
 */
export function sendGateEdges(edges: readonly GateEdge[], nowMs = performance.now()): void {
  if (!edges.length) return;
  const packets: OscPacket[] = [], dests: string[] = [], prov: (RouteProvenance | undefined)[] = [];
  const blackout = isBlackout();
  let dmx = false;
  for (const e of edges) {
    const w = e.wire;
    routeValues.set(e.routeId, e.value);
    if (w.kind !== 'dmx') noteRouteSend(e.routeId, nowMs);          // (a DMX frame counts its routes as it is collected)
    if (w.kind === 'osc') {
      const arg = routeArg(e.value, w.argType, w.ints);
      packets.push({ host: w.host, port: w.port, address: w.address, args: [arg] });
      dests.push(w.dest);
      prov.push({ routeId: e.routeId, source: e.src, input: e.value, output: routeArgValue(arg), response: '', blackout, gate: e.edge });
    } else if (w.kind === 'cc') {
      try { midiCcOut()?.send([0xb0 | w.ch, w.cc, Math.round(e.value * 127)]); } catch { /* the device is gone */ }
    } else if (w.kind === 'note') {
      if (e.edge === 'open') noteOn(`gate:${e.routeId}`, w.port, w.ch, w.note, noteVelocity(e.value));
      else noteOff(`gate:${e.routeId}`, w.port, w.ch, w.note);
    } else dmx = true;
  }
  if (packets.length) sendRoutePackets(packets, dests, prov, nowMs, timedFor(new Set(dests)));
  if (dmx) sendDmxNow(nowMs);
  const first = edges[0];
  oscMonitor.push(`${wireText(first.wire)} · GATE ${first.edge}${edges.length > 1 ? ` +${edges.length - 1}` : ''}`);
  if (oscMonitor.length > 3) oscMonitor.shift();
}

/**
 * One route, once, now, on its current wire, whether or not ROUTING streams — an OVERRIDE set, changed or released.
 * `value` is what leaves (BLACKOUT already applied); an INT route rounds it; a MIDI NOTE route plays it as velocity
 * (0 = its note off); a DMX route sends the frame of every DMX route as routeLive reads them. Returns the wire, or null
 * when nothing went out (no wire, or a MIDI CC route while Web MIDI is still opening).
 */
export function sendRouteNow(m: Mapping, value: number, owner: 'ovr' | 'gate', nowMs = performance.now()): GateWire | null {
  const w = wireOf(m);
  if (!w || (w.kind === 'cc' && !midiCcOut())) return null;
  switch (w.kind) {
    case 'osc': {
      const arg = routeArg(value, w.argType, w.ints);
      const ovr = owner === 'ovr' && routeOverrides.has(m.id);
      sendRoutePackets([{ host: w.host, port: w.port, address: w.address, args: [arg] }], [w.dest],
        [{ routeId: m.id, source: m.src, input: value, output: routeArgValue(arg), response: '', blackout: isBlackout(), ...(ovr ? { override: true } : {}) }], nowMs, timedFor(new Set([w.dest])));
      routeValues.set(m.id, routeArgValue(arg));
      noteRouteSend(m.id, nowMs);
      break;
    }
    case 'cc':
      try { midiCcOut()?.send([0xb0 | w.ch, w.cc, Math.round(value * 127)]); } catch { /* the device is gone */ }
      routeValues.set(m.id, value);
      noteRouteSend(m.id, nowMs);
      break;
    case 'note': {
      const vel = noteVelocity(value);
      if (vel > 0) noteOn(`${owner}:${m.id}`, w.port, w.ch, w.note, vel);
      else notesOffWhere((n) => n.owner === `${owner}:${m.id}`);
      routeValues.set(m.id, value);
      noteRouteSend(m.id, nowMs);
      break;
    }
    case 'dmx':
      sendDmxNow(nowMs);
      break;
  }
  return w;
}

// ---------- LIVE OVERRIDE (D9) ----------

/** `mirror`: the LIVE computer released it (a STANDBY's copy, BACKUP [0.43.0]) — its note off, nothing sent, no LOG line */
export type OverrideReleaseWhy = 'by hand' | 'mcp' | 'PANIC' | 'route switched off' | 'route removed' | 'its song is no longer active' | 'its kind changed' | 'the project closed' | 'mirror';

/** '0.500' · '1 (INT)' · 'CC 64' · 'NOTE 36 vel 100' / 'NOTE 36 off' · '0.500 = 128' */
export function overrideText(m: Mapping, v: number): string {
  if (m.kind === 'DMX') return `${v.toFixed(3)} = ${dmxLevel(v)}`;
  if (m.kind === 'MIDI') {
    if (isMidiNoteAddr(m.addr)) {
      const n = parseMidiNoteAddr(m.addr)?.note;
      const vel = noteVelocity(v);
      return vel > 0 ? `NOTE ${n ?? '?'} vel ${vel}` : `NOTE ${n ?? '?'} off`;
    }
    return `CC ${Math.round(v * 127)}`;
  }
  return routeArgType(m) === 'i' ? `${wholeNumber(v, routeIntsOf(m))} (INT)` : v.toFixed(3);
}

/** the value an OVERRIDE sends now: 0 under BLACKOUT (it comes back when BLACKOUT is released) */
const overrideOut = (v: number) => (isBlackout() ? 0 : v);

/**
 * OVERRIDE a route (double-click, Enter, the route menu, MCP): the value given (0–1) is sent instead of what the route
 * computes until it is released. Set: the gate's own note goes off, the value goes out once at once. Changed: one send
 * per frame (gateFrame) and one LOG line that repeats in place. A send that found nowhere to go (Web MIDI still opening)
 * is tried again each frame until it goes out.
 */
export function setRouteOverride(id: string, value: number, by: 'ui' | 'mcp' = 'ui'): { ok: true; value: number } | { ok: false; error: string } {
  const m = mappings().find((x) => x.id === id);
  if (!m) return { ok: false, error: `no route "${id}"` };
  if (!m.on) return { ok: false, error: 'the route is off — switch it on to OVERRIDE it' };
  if (!routeActive(m)) return { ok: false, error: 'this route plays with another song — OVERRIDE works on the active song\'s routes' };
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) return { ok: false, error: 'an OVERRIDE is a number from 0 to 1' };
  const was = routeOverrides.get(id);
  if (was) {
    if (was.value !== value) {
      was.value = value; was.by = by; was.at = Date.now();
      pendingOverrideSends.add(id);
      bumpOverrides();
      logRepeat('warn', 'routing', `override:${id}`, `${m.src} → ${m.addr} · OVERRIDE ${overrideText(m, value)}`);
    }
    return { ok: true, value };
  }
  // the gate's own note goes off; its other wires stay silent — the OVERRIDE's send replaces them
  sendGateEdges(closeGates((rid) => rid === id, 'override', { notesOnly: true }));
  const entry = { value, by, at: Date.now(), wire: null as GateWire | null, kind: routeKindChoice(m) };
  routeOverrides.set(id, entry);
  bumpOverrides();
  entry.wire = sendRouteNow(m, overrideOut(value), 'ovr');
  if (!entry.wire) pendingOverrideSends.add(id);
  log('warn', 'routing', `${m.src} → ${m.addr} · OVERRIDE ${overrideText(m, value)} — live only, never saved · double-click its value or ✕ RELEASE to release it${by === 'mcp' ? ' (mcp)' : ''}`);
  return { ok: true, value };
}

/**
 * Release a route's OVERRIDE. By hand or MCP, a route on and active is sent once at once (N2): its note off on a MIDI
 * NOTE route, a 0 on an EDGES route, what it carries now on any other — never an opening; its gate opens at its next edge.
 * Released for any other reason, only a NOTE OVERRIDE's note goes off, to where it went.
 */
export function releaseRouteOverride(id: string, why: OverrideReleaseWhy): boolean {
  const e = routeOverrides.get(id);
  if (!e) return false;
  routeOverrides.delete(id);
  pendingOverrideSends.delete(id);
  bumpOverrides();
  notesOffWhere((n) => n.owner === `ovr:${id}`);
  const m = mappings().find((x) => x.id === id);
  if (m && m.on && routeActive(m) && (why === 'by hand' || why === 'mcp')) {
    const note = m.kind === 'MIDI' && isMidiNoteAddr(m.addr);
    const cg = compiledGateOf(m);
    if (!note) {
      if (cg?.carries === 'edges') sendRouteNow(m, 0, 'ovr');
      else { const t = now(); const L = routeLive(m, t, frameIndex(t)); if (L.value !== null) sendRouteNow(m, L.value, 'ovr'); }
    }
  }
  if (why !== 'mirror') log('info', 'routing', m ? `${m.src} → ${m.addr} · OVERRIDE released (${why})` : `route ${id} · OVERRIDE released (${why})`);
  return true;
}

/**
 * BACKUP [0.43.0], a STANDBY computer: the LIVE computer's OVERRIDEs as they stand now (its live state). A new one is set
 * as setRouteOverride sets it — the gate's own note off, the value sent once (held: nothing leaves, but the wire it would
 * take is kept) — a changed value is sent at the next frame, one no longer listed is released (`mirror`). None of it is a
 * LOG line: the LIVE computer's LOG says them. A route this computer does not have, or has off or out of scope, is skipped.
 */
export function applyMirroredOverrides(list: readonly { routeId: string; value: number }[]): void {
  const want = new Map<string, number>();
  for (const o of list) if (o && typeof o.routeId === 'string' && typeof o.value === 'number' && Number.isFinite(o.value)) want.set(o.routeId, Math.max(0, Math.min(1, o.value)));
  let bumped = false;
  for (const id of [...routeOverrides.keys()]) if (!want.has(id)) releaseRouteOverride(id, 'mirror');
  for (const [id, value] of want) {
    const was = routeOverrides.get(id);
    if (was) {
      if (was.value !== value) { was.value = value; was.at = Date.now(); pendingOverrideSends.add(id); bumped = true; }
      continue;
    }
    const m = mappings().find((x) => x.id === id);
    if (!m || !m.on || !routeActive(m)) continue;
    sendGateEdges(closeGates((rid) => rid === id, 'override', { notesOnly: true }));
    const entry = { value, by: 'ui' as const, at: Date.now(), wire: null as GateWire | null, kind: routeKindChoice(m) };
    routeOverrides.set(id, entry);
    bumped = true;
    entry.wire = sendRouteNow(m, overrideOut(value), 'ovr');
    if (!entry.wire) pendingOverrideSends.add(id);
  }
  if (bumped) bumpOverrides();
}

/**
 * BACKUP [0.43.0], a takeover's `overrides` step: every standing OVERRIDE goes out once, at the next frame — the receivers
 * get its value from this computer's wire whatever the old LIVE computer last sent.
 */
export function resendStandingOverrides(): number {
  for (const id of routeOverrides.keys()) pendingOverrideSends.add(id);
  return routeOverrides.size;
}

/** Every OVERRIDE released (PANIC, a project open / New): one LOG line; `silent` sends nothing (the caller already did). */
export function releaseAllOverrides(why: 'PANIC' | 'the project closed', silent: boolean): number {
  const ids = [...routeOverrides.keys()];
  if (!ids.length) return 0;
  if (!silent) for (const id of ids) notesOffWhere((n) => n.owner === `ovr:${id}`);
  routeOverrides.clear();
  pendingOverrideSends.clear();
  bumpOverrides();
  log('info', 'routing', `${ids.length} OVERRIDE${ids.length === 1 ? '' : 's'} released (${why})`);
  return ids.length;
}

/**
 * The OVERRIDEs still standing where they should (a route list change, a song switch, every frame while one stands): a
 * route removed, switched off, out of the active scope or whose kind changed has its OVERRIDE released; a MIDI NOTE
 * OVERRIDE whose note or channel was edited lets go of the old note and plays the new one.
 */
export function reconcileOverrides(songId: string | null = E.songId): void {
  if (!routeOverrides.size) return;
  const all = mappings();
  for (const [id, e] of [...routeOverrides]) {
    const m = all.find((x) => x.id === id);
    const why: OverrideReleaseWhy | null = !m ? 'route removed' : !m.on ? 'route switched off' : !routeActive(m, songId) ? 'its song is no longer active'
      : e.kind && routeKindChoice(m) !== e.kind ? 'its kind changed' : null;
    if (why) { releaseRouteOverride(id, why); continue; }
    if (e.wire?.kind === 'note') {
      const p = parseMidiNoteAddr(m!.addr);
      if (!p || p.note !== e.wire.note || p.ch !== e.wire.ch) {
        notesOffWhere((n) => n.owner === `ovr:${id}`);
        e.wire = null;
        if (p) pendingOverrideSends.add(id);
      }
    }
  }
}

function flushOverrideSends(nowMs: number): void {
  const ids = [...pendingOverrideSends];
  pendingOverrideSends.clear();
  for (const id of ids) {
    const e = routeOverrides.get(id);
    const m = mappings().find((x) => x.id === id);
    if (!e || !m || !m.on || !routeActive(m)) continue;
    const w = sendRouteNow(m, overrideOut(e.value), 'ovr', nowMs);
    if (w) e.wire = w; else pendingOverrideSends.add(id);                  // nothing went out: again next frame
  }
}

/** the other on, active DMX routes on an overridden DMX route's channel: the higher level goes out (max-merge) */
export function overrideDmxSharers(id: string): Mapping[] {
  const all = mappings();
  const m = all.find((x) => x.id === id);
  const s = m && m.kind === 'DMX' ? parseDmxAddr(m.addr) : null;
  if (!s || s.ch < 1 || s.ch > 512) return [];
  return all.filter((o) => {
    if (o.id === id || !o.on || o.kind !== 'DMX' || !routeActive(o)) return false;
    const p = parseDmxAddr(o.addr);
    return !!p && p.universe === s.universe && p.ch === s.ch;
  });
}

// ---------- start, stop, reset ----------

/**
 * App.tsx, before startTick: the engine's own start (its playhead journal, the stop hook), BLACKOUT, PANIC, the song
 * switch, route list changes, the MIDI output changing and a page unload. Idempotent; its return removes every listener.
 */
let stopEngine: (() => void) | null = null;
export function startGateEngine(): () => void {
  if (stopEngine) return stopEngine;
  started = true;
  const offs: (() => void)[] = [];
  offs.push(startGateEdges((edges) => sendGateEdges(edges)));
  offs.push(usePerform.subscribe((s, p) => {
    if (s.blackout === p.blackout) return;
    const idle = !streamingNow();
    // nothing streams: the zeros, and later the values, are one send of every route here — the OVERRIDEs in it, but a NOTE's
    const once = idle && (s.blackout || idleZeros);
    const overridden = [...routeOverrides].map(([id, e]) => ({ m: mappings().find((x) => x.id === id), e }))
      .filter((o): o is { m: Mapping; e: typeof o.e } => !!o.m && o.m.on && routeActive(o.m) && (!once || (o.m.kind === 'MIDI' && isMidiNoteAddr(o.m.addr))));
    if (s.blackout) {
      const before = soundingNotes().length;
      sendGateEdges(closeGates(() => true, 'blackout'));
      for (const o of overridden) sendRouteNow(o.m, 0, 'ovr');
      if (once) sendRoutesOnce();
      idleZeros = once && !panicZeros && !outputsHeld('osc');
      const n = before - soundingNotes().length;
      // a STANDBY's BLACKOUT is the LIVE computer's, said in its LOG: its own notes were held, nothing went off on a wire
      if (n > 0 && !outputsHeld('osc')) log('info', 'routing', `BLACKOUT · note-off for ${plural(n, 'sounding MIDI note')} — gates open again from their next beat once it is released`);
    } else {
      // the OVERRIDEs come back; the gates need nothing — they kept counting and open at their next edge
      for (const o of overridden) o.e.wire = sendRouteNow(o.m, o.e.value, 'ovr') ?? o.e.wire;
      if (once) sendRoutesOnce();
      idleZeros = false;
    }
  }));
  // (runs before routing's sendZeros: PANIC's own zeros and its CC 123 follow; a frame that still streams after them sends
  // BLACKOUT's zeros, perform.ts)
  offs.push(onPanic(() => {
    idleZeros = false;
    panicZeros = true;
    closeGates(() => true, 'panic', { silent: true });
    const n = allNotesOff({ cc123: true });
    releaseAllOverrides('PANIC', true);
    if (n > 0) log('warn', 'perform', `PANIC · note-off for ${plural(n, 'sounding MIDI note')}`);
  }));
  offs.push(onActiveSong((id) => reconcileOverrides(id)));
  offs.push(onRoutesChanged(() => reconcileOverrides()));
  offs.push(useSettings.subscribe((s, p) => {
    const old = p.set?.midiOut;
    if (!old || s.set?.midiOut === old) return;
    const n = notesOffWhere((x) => x.port.name === old);
    if (n > 0) log('info', 'midi', `note-off for ${plural(n, 'sounding MIDI note')} on ${old} — the MIDI output changed`);
  }));
  if (typeof window !== 'undefined') {
    const onHide = () => {
      try { sendGateEdges(closeGates(() => true, 'quit')); } catch { /* best effort: the page is going */ }
      // BACKUP [0.43.0] (X15): a LIVE computer that quits to an armed STANDBY hands the show over — its own notes go off,
      // but no CC 123, which on a shared port would cut what the computer taking over plays from now on
      const b = useBackup.getState();
      allNotesOff({ cc123: !(backupOn() && backupRoleNow().role === 'live' && !!b.peer?.armed) });
    };
    window.addEventListener('pagehide', onHide);
    offs.push(() => window.removeEventListener('pagehide', onHide));
  }
  stopEngine = () => {
    for (const off of offs) { try { off(); } catch { /* the rest still go */ } }
    idleZeros = panicZeros = false;
    started = false;
    stopEngine = null;
  };
  return stopEngine;
}

/** project.ts resetWorkspace: closing edges to their wires, every sounding note off, every OVERRIDE released — before ids repeat */
export function resetRouteRuntime(): void {
  sendGateEdges(closeGates(() => true, 'project'));
  const n = allNotesOff({ cc123: false });
  releaseAllOverrides('the project closed', true);
  pendingOverrideSends.clear();
  gatedCache = null;
  if (n > 0) log('info', 'routing', `note-off for ${plural(n, 'sounding MIDI note')} — the project closed`);
}
