/**
 * OSC COMMANDS panel — every OSC address StruKture can send, in one list with
 * a COPY on each line, so the operator of TouchDesigner / Notch / Resolume /
 * LightAct pastes the exact address into their patch:
 *
 *   ROUTES     every ROUTING route (all songs) with its destination
 *   TRANSPORT  every command of every transport app, resolved per song where
 *              the app is PER-SONG (LightAct timelines, Notch layers)
 *   CUES       the LightAct cue triggers per song
 *   REALTIME   the eleven /strukture/realtime/* lanes
 *
 * Pure over the stores: build it whenever the panel renders.
 */
import { create } from 'zustand';
import { useApp } from '@/store/app';
import { useSettings } from '@/settings/settings';
import { lightactCueAddr, sendsOverApi, TRANSPORT_CMDS, type TransportApp, type TransportCmd } from '@/settings/transportPresets';
import { songLayer, transportAddress } from './transportOut';
import { compiledGateOf, destFor, mappings, routeActive, routeArgType, routeIntsOf, type MapKind, type Mapping } from './routing';
import { intText } from './routeInts';
import { isMidiNoteAddr, parseMidiNoteAddr } from './routeGate';
import { RT_LANES } from './realtime';
import { E } from './state';

export type OscCommandGroup = 'route' | 'transport' | 'cue' | 'realtime';

export interface OscCommand {
  address: string;
  group: OscCommandGroup;
  /** what it is: AN·KICK → TouchDesigner, Notch · PLAY, LightAct · CUE 1.2.3 … */
  label: string;
  /** what goes with it: float 0–1, int 1, float seconds … */
  hint: string;
  host: string;
  port: number;
  /** sends right now (route on and in scope, app on and not chasing, lanes published) */
  on: boolean;
  /** the song it belongs to, or 'every song' */
  song: string;
  app: string;
  kind: MapKind;
}

/** What a transport command carries under an app's preset. */
export function transportHint(a: Pick<TransportApp, 'preset' | 'bools' | 'streamTime'>, cmd: TransportCmd): string {
  switch (cmd) {
    case 'play': case 'pause': case 'stop':
      if (a.preset === 'disguise' || a.preset === 'qlab') return 'no arguments';
      return a.preset === 'notch' && a.bools === 'osc' ? 'OSC true' : 'int 1';
    case 'seek': return 'float seconds';
    case 'time': return a.streamTime ? 'float seconds · streamed while playing' : 'float seconds · STREAM POSITION is off';
    case 'bpm': return a.preset === 'resolume' ? 'float 0–1 = (bpm − 20) / 480' : 'float bpm';
    case 'song': return 'string song name';
    case 'layer': return 'int layer (the PER-SONG value)';
  }
}

const fmtSec = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/**
 * What a route carries, as its line says it. BEAT GATES [0.42.0]: a STREAM or LEVEL gate adds what opens it; an EDGES
 * route sends its value once as the GATE opens and a 0 as it closes; a MIDI NOTE route plays a note per opening.
 */
function routeHint(m: Mapping): string {
  if (m.kind === 'MIDI' && isMidiNoteAddr(m.addr)) {
    const n = parseMidiNoteAddr(m.addr);
    return n ? `MIDI NOTE ${n.note} ch ${n.ch + 1}: note-on as the GATE opens, note-off as it closes` : 'MIDI NOTE — address not understood';
  }
  const int = m.kind === 'OSC' && routeArgType(m) === 'i';
  const base = m.kind === 'OSC' ? (int ? (routeIntsOf(m) ? `int ${intText(routeIntsOf(m))} (the lane's 0–1 as LightAct's own whole numbers)` : 'int 0 / 1 (the value rounded — INT in ROUTING)') : 'float 0–1') : m.kind === 'MIDI' ? 'MIDI CC value 0–127' : 'Art-Net channel 0–255';
  const cg = compiledGateOf(m);
  if (!cg) return base;
  if (cg.carries === 'edges') return `${m.kind === 'OSC' ? (int ? 'int' : 'float') : 'MIDI CC'} value as the GATE opens, 0 as it closes — ${cg.label}`;
  return `${base} · GATE ${cg.label}`;
}

/** Every address, for the active song (or the song given). */
export function oscCommands(opts: { songId?: string | null } = {}): OscCommand[] {
  const app = useApp.getState();
  const songs = app.songs;
  const activeId = opts.songId === undefined ? E.songId : opts.songId;
  const nameOf = (id: string) => songs.find((s) => s.id === id)?.name || id;
  const set = useSettings.getState().set;
  const out: OscCommand[] = [];

  for (const m of mappings()) {
    const d = m.kind === 'OSC' ? destFor(m.target) : null;
    out.push({
      address: m.addr, group: 'route', label: `${m.src} → ${m.target}`,
      hint: routeHint(m),
      host: d?.host ?? '', port: d?.port ?? 0, on: m.on && routeActive(m, activeId),
      song: m.songId ? nameOf(m.songId) : 'every song', app: m.target, kind: m.kind,
    });
  }

  for (const a of set.transportApps || []) {
    const port = Number(a.port) || 9000;
    // (a LightAct row set to API sends none of them)
    const osc = a.on && !a.chase && !sendsOverApi(a);
    const songIds: (string | null)[] = a.perSong && songs.length ? songs.map((s) => s.id) : [activeId];
    const seen = new Set<string>();
    for (const sid of songIds) {
      for (const [cmd, name] of TRANSPORT_CMDS) {
        const address = transportAddress(a, cmd, sid);
        if (!address.startsWith('/')) continue;
        if (cmd === 'layer' && songLayer(a, sid) == null) continue;
        const perSong = sid ? transportAddress(a, cmd, null) !== address || cmd === 'layer' : false;
        const key = `${address}|${perSong ? sid : ''}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
          address, group: 'transport', label: `${a.name} · ${name}`,
          hint: cmd === 'layer' ? `int ${songLayer(a, sid)} (the PER-SONG value)` : transportHint(a, cmd),
          host: a.host, port, on: osc && (cmd !== 'time' || !!a.streamTime),
          song: perSong && sid ? nameOf(sid) : 'every song', app: a.name, kind: 'OSC',
        });
      }
      for (const c of (sid && a.songCues?.[sid]) || []) {
        const address = lightactCueAddr(c.cue);
        if (!address) continue;
        out.push({
          address, group: 'cue', label: `${a.name} · CUE ${c.name || c.cue} at ${fmtSec(c.at)}`, hint: 'int 1 when the playhead reaches it',
          host: a.host, port, on: osc, song: sid ? nameOf(sid) : 'every song', app: a.name, kind: 'OSC',
        });
      }
    }
  }

  const d0 = destFor('');
  for (const [k, name] of RT_LANES) {
    out.push({
      address: `/strukture/realtime/${k}`, group: 'realtime', label: `REALTIME · ${name}`,
      hint: set.natOsc ? 'float 0–1 at the send interval' : 'float 0–1 · Publish all realtime lanes is off (Settings › OSC & NETWORK)',
      host: d0?.host ?? '', port: d0?.port ?? 0, on: set.natOsc, song: 'every song', app: 'first destination', kind: 'OSC',
    });
  }
  return out;
}

/** COPY ALL: one address per line. */
export function oscCommandsText(cmds: OscCommand[]): string {
  return cmds.map((c) => c.address).join('\n');
}

// ---------- the panel's SOURCE dropdown ----------

/**
 * 'all' = everything StruKture sends · 'app:<id>' = one transport app · 'arena' = Resolume Arena's
 * own addresses read from its webserver · 'incoming' = what other devices send to StruKture
 */
export const OSC_SOURCE_ARENA = 'arena';
export const OSC_SOURCE_INCOMING = 'incoming';
export const OSC_SOURCE_OUTGOING = 'outgoing';
/** LightAct's own OSC IN list, read from a saved project (engine/lightactOsc.ts) */
export const OSC_SOURCE_LIGHTACT = 'lightact-project';
/** The panel opens on OUTGOING — the live list is what people come for; the catalogue and the other sources are one pick away. */
export const useOscCommandsView = create<{ source: string; refreshRev: number }>(() => ({ source: OSC_SOURCE_OUTGOING, refreshRev: 0 }));
export function setOscSource(source: string): void {
  useOscCommandsView.setState({ source });
}
/** ↻ REFRESH on the sending views: rebuild the list from the routes, apps and destinations as they are now. */
export function refreshOscCommands(): void {
  useOscCommandsView.setState((s) => ({ refreshRev: s.refreshRev + 1 }));
}

export function oscSources(apps: TransportApp[]): { v: string; name: string }[] {
  return [
    { v: OSC_SOURCE_OUTGOING, name: 'OUTGOING · what this machine is sending right now' },
    { v: 'all', name: 'STRUKTURE · everything it can send' },
    ...apps.map((a) => ({ v: `app:${a.id}`, name: `→ ${a.name}${a.on ? '' : ' · off'}` })),
    { v: OSC_SOURCE_INCOMING, name: 'INCOMING · what LightAct or any sender sends to StruKture' },
    { v: OSC_SOURCE_LIGHTACT, name: 'LightAct project · its OSC IN addresses — LINK lanes to them' },
    { v: OSC_SOURCE_ARENA, name: 'Resolume Arena webserver · its own addresses' },
  ];
}

const nameLike = (target: string, name: string): boolean => {
  const t = target.toLowerCase().trim(), n = name.toLowerCase().trim();
  if (!t || !n) return false;
  return t === n || t.includes(n) || n.includes(t) || t.split(' ')[0] === n.split(' ')[0];
};

/** The transport app a source names, or null for 'all' / 'arena'. */
export function sourceApp(source: string, apps: TransportApp[]): TransportApp | null {
  return source.startsWith('app:') ? apps.find((x) => `app:${x.id}` === source) ?? null : null;
}

/**
 * The Settings › OSC & NETWORK destination the routes aimed at an app go to (the same name rule
 * `destFor` uses: 'Lightact' matches 'LightAct', 'Resolume Arena' matches 'Resolume'), or -1.
 */
export function appDestinationIndex(appName: string, dests: { name: string }[]): number {
  return dests.findIndex((d) => nameLike(d.name, appName));
}

/** Does a command belong to the dropdown's source? Transport and cues by app; routes by their target's name or the app's host; realtime lanes by host. */
export function sourceMatches(c: OscCommand, source: string, apps: TransportApp[]): boolean {
  if (source === 'all') return true;
  if (!source.startsWith('app:')) return false;
  const a = apps.find((x) => `app:${x.id}` === source);
  if (!a) return false;
  if (c.group === 'transport' || c.group === 'cue') return c.app === a.name;
  if (c.group === 'route') return nameLike(c.app, a.name) || (!!c.host && c.host === a.host);
  return !!c.host && c.host === a.host;
}
