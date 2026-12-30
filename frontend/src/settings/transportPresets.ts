/**
 * Transport-control presets: which OSC addresses another app listens on for
 * play / pause / stop / seek / streamed time / bpm / song name. Kept free of
 * imports so both the settings model and the sender can use it.
 */
export type TransportPreset = 'generic' | 'resolume' | 'disguise' | 'qlab' | 'lightact' | 'notch' | 'custom';
/** `layer`: Notch's layer index per set-list song (PER-SONG value), sent when the song becomes active and before play */
export type TransportCmd = 'play' | 'pause' | 'stop' | 'seek' | 'time' | 'bpm' | 'song' | 'layer';
export type TransportAddr = Record<TransportCmd, string>;

export interface TransportApp {
  id: string;
  on: boolean;
  name: string;
  preset: TransportPreset;
  /** LIGHTACT API: 'api' = this LightAct row is driven over LightAct's own API and sends no OSC (sendsOverApi); absent = OSC */
  via?: 'api';
  host: string;
  port: string;
  addr: TransportAddr;
  /** stream the position (`time`) at the OSC send interval while playing */
  streamTime: boolean;
  /**
   * how a boolean command argument goes out (Notch documents its transport commands as bool):
   * 'int' (default) sends 1, the way TouchDesigner and most senders do it; 'osc' sends the OSC
   * true / false type tag for a receiver that insists on it
   */
  bools?: 'int' | 'osc';
  /** per-song addresses: `{song}` in an address is replaced by the active song's value (LightAct: its timeline number) */
  perSong?: boolean;
  /**
   * the app chases timecode (LightAct: a Timeline Group on Art-Net / MTC / LTC): every transport
   * message to it is muted — a play, pause or cue that reaches a chasing LightAct timeline puts it
   * into Ignoring TC until the clock jumps (docs.lightact.com › Syncing to a timecode)
   */
  chase?: boolean;
  songValues?: Record<string, string>;
  /** LightAct cue triggers per set-list song: `/la/playctrl/cue/<cue>` (int 1) when the playhead reaches `at` (song seconds) */
  songCues?: Record<string, CueTrigger[]>;
  /**
   * per-song address overrides, keyed by song id then action (play · pause · stop · playloop …):
   * LightAct's addresses are editable in its Control by OSC window, so a song's addresses can be
   * typed here instead of built from its timeline number; '' = that action is not sent
   */
  songAddr?: Record<string, Record<string, string>>;
  /** LIGHTACT API: the timeline the user picked for a song, keyed by song id then project file (projectKey: timeline ids belong to one project) */
  songTimelines?: Record<string, Record<string, TimelinePick>>;
  /** STRUKTURE SYNC LOCK [0.72.0]: a LightAct row on its API starts with the sound and is kept in step with the song (locksSync, lightactSync.ts) */
  syncLock?: boolean;
}

/** The row is driven over LightAct's API: play, pause, stop and seek by timeline id (lightactApiTransport.ts), and no OSC at all. */
export const sendsOverApi = (a: Pick<TransportApp, 'preset' | 'via'>): boolean => a.preset === 'lightact' && a.via === 'api';
/** STRUKTURE SYNC LOCK holds this row: over the API only, where LightAct says where it stands — and not one that chases timecode, which is in step by that. */
export const locksSync = (a: Pick<TransportApp, 'on' | 'preset' | 'via' | 'chase' | 'syncLock'>): boolean => a.on && sendsOverApi(a) && !a.chase && a.syncLock === true;

/** A LightAct timeline by its id, with the name it had when it was picked. */
export interface TimelinePick { id: number; name: string }

/** One LightAct cue trigger: `cue` is CueX.CueY.CueZ from the cue's properties in LightAct, `at` the song time it fires at. */
export interface CueTrigger { id: string; cue: string; at: number; /** label (a cue-sheet name) */ name?: string }

export const LIGHTACT_CUE_PREFIX = '/la/playctrl/cue/';

/** `/la/playctrl/cue/83.69.67` — the address must match LightAct's window exactly ('' when the id is empty). */
export function lightactCueAddr(cue: string): string {
  const c = String(cue || '').trim();
  if (c.startsWith('/')) return c; // a full address typed as is (LightAct lets you rename the cue address)
  return c ? LIGHTACT_CUE_PREFIX + c : '';
}

/** The address a song's action goes out on: its override when one is set (may be '' = not sent), else built from the timeline number ('' without one). */
export function songActionAddr(app: Pick<TransportApp, 'songAddr'>, songId: string, key: string, timeline: string): string {
  const ov = app.songAddr?.[songId]?.[key];
  if (ov !== undefined) return ov.trim();
  const tl = String(timeline || '').trim();
  return tl ? lightactActionAddr(tl, key) : '';
}

/** LightAct's Timeline control actions in the order of its Control by OSC window, with what StruKture sends each on. */
export const LIGHTACT_ACTIONS: { key: string; label: string; sent: string }[] = [
  { key: 'play', label: 'Play', sent: 'on ▶, and when FOLLOW starts the song' },
  { key: 'playloop', label: 'Play & loop', sent: 'not sent — LOOP I–O in StruKture is an editing range, not a timeline loop' },
  { key: 'playpause', label: 'Play & pause', sent: 'not sent — play and pause go out explicitly' },
  { key: 'pause', label: 'Pause', sent: 'on ⏸ mid-song' },
  { key: 'stop', label: 'Stop', sent: 'at the song\'s end · on a song switch' },
  { key: 'jumpnext', label: 'Jump to next', sent: 'not sent' },
  { key: 'jumpprev', label: 'Jump to previous', sent: 'not sent' },
];

export function lightactActionAddr(timeline: string, key: string): string {
  return `/la/playctrl/timeline/${String(timeline).trim()}/${key}`;
}

/** Placeholder in an address that PER-SONG replaces with the active song's value. */
export const SONG_TOKEN = '{song}';

/**
 * A song name as an OSC address segment: the `_TC_HHMMSSFF` suffix dropped, lower case, letters /
 * digits / _ / - only — "Bend and Break" → bendandbreak, "STRATA_TC_01150000" → strata. Name the
 * timeline's addresses in LightAct the same way and nothing needs typing per song.
 */
export function songAddressToken(name: string): string {
  return String(name || '').replace(/_TC_\d{6,8}\b.*$/i, '').toLowerCase().replace(/[^a-z0-9_-]+/g, '');
}

/** `{song}` → the value typed for the song, else `fallback` (its name token); '' (= not sent) when neither exists. */
export function resolveSongAddress(address: string, app: Pick<TransportApp, 'songValues'>, songId: string | null | undefined, fallback = ''): string {
  if (!address.includes(SONG_TOKEN)) return address;
  const v = songId && app.songValues ? String(app.songValues[songId] || '').trim() : '';
  const val = v || fallback;
  return val ? address.split(SONG_TOKEN).join(val) : '';
}

export const TRANSPORT_CMDS: [TransportCmd, string][] = [
  ['play', 'PLAY'], ['pause', 'PAUSE'], ['stop', 'STOP'], ['seek', 'SEEK (s)'], ['time', 'TIME (s, streamed)'], ['bpm', 'BPM'], ['song', 'SONG NAME'], ['layer', 'LAYER (int, per song)'],
];

/** Notch Standalone › Project Settings › OSC › Transport Enabled (manual.notch.one › Devices & protocols › OSC). */
export const NOTCH_ADDR: TransportAddr = {
  play: '/notch/transport/play', pause: '/notch/transport/pause', stop: '/notch/transport/reset',
  seek: '/notch/transport/time', time: '/notch/transport/time', bpm: '', song: '', layer: '/notch/transport/layer',
};

export const LIGHTACT_DEFAULT_TIMELINE = 1;

/**
 * LightAct's Control by OSC addresses for one timeline (docs.lightact.com › Receiving OSC ›
 * Master control and Cue triggering): /la/playctrl/timeline/<n>/play · pause · stop.
 */
export function lightactAddr(timeline: number | string): TransportAddr {
  const n = String(timeline).trim() || String(LIGHTACT_DEFAULT_TIMELINE);
  const base = `/la/playctrl/timeline/${n}`;
  return { play: `${base}/play`, pause: `${base}/pause`, stop: `${base}/stop`, seek: '', time: '', bpm: '', song: '', layer: '' };
}

/** The timeline number a LightAct app's addresses point at (null when the addresses were hand-edited). */
export function lightactTimeline(addr: TransportAddr): string | null {
  const m = /^\/la\/playctrl\/timeline\/([^/]+)\/play$/.exec(addr.play || '');
  return m ? m[1] : null;
}

export const TRANSPORT_PRESETS: Record<TransportPreset, { name: string; addr: TransportAddr; note: string }> = {
  generic: {
    name: 'Generic · /strukture/transport/*',
    addr: { play: '/strukture/transport/play', pause: '/strukture/transport/pause', stop: '/strukture/transport/stop', seek: '/strukture/transport/seek', time: '/strukture/transport/time', bpm: '/strukture/transport/bpm', song: '/strukture/transport/song', layer: '' },
    note: 'TouchDesigner · Unreal · MadMapper: point an OSC In at these. play / pause / stop carry int 1, seek and time seconds as float, bpm float, song a string.',
  },
  resolume: {
    name: 'Resolume Arena · tempo controller',
    addr: { play: '/composition/tempocontroller/play', pause: '/composition/tempocontroller/pause', stop: '/composition/tempocontroller/pause', seek: '', time: '', bpm: '/composition/tempocontroller/tempo', song: '', layer: '' },
    note: 'Resolume 7 OSC input (port 7000). Tempo is sent normalised (20–500 BPM → 0–1). Confirm the addresses with Shortcuts › Edit OSC in Resolume.',
  },
  disguise: {
    name: 'disguise · show control',
    addr: { play: '/d3/showcontrol/play', pause: '/d3/showcontrol/stop', stop: '/d3/showcontrol/returntostart', seek: '', time: '', bpm: '', song: '/d3/showcontrol/trackname', layer: '' },
    note: 'd3 OSC device: play · stop · returntostart · trackname <string>, no arguments on the transport commands. Position stays with the d3 timeline (no seek / time).',
  },
  qlab: {
    name: 'QLab',
    addr: { play: '/go', pause: '/pause', stop: '/stop', seek: '', time: '', bpm: '', song: '', layer: '' },
    note: 'QLab OSC (port 53000): go · pause · stop, no arguments.',
  },
  notch: {
    name: 'Notch · Standalone transport',
    addr: { ...NOTCH_ADDR },
    note: 'Notch Standalone (manual.notch.one › Devices & protocols › OSC): Project › Settings › OSC — tick OSC Enabled and Transport Enabled and enter the UDP port; View › Connection Monitor counts the packets. Only an exported Standalone listens, Builder ignores these. StruKture sends /notch/transport/play · pause as OSC true, STOP as pause then /notch/transport/reset (time zero), a seek and the optional streamed position as /notch/transport/time <seconds>. PER-SONG selects the layer: /notch/transport/layer <index from 0> goes out when a song becomes active and before play — type each song\'s layer index. Layer switching over OSC is ignored while Keyboard Transport is on in the Standalone.',
  },
  lightact: {
    name: 'LightAct · timeline play control',
    addr: lightactAddr(LIGHTACT_DEFAULT_TIMELINE),
    note: 'LightAct › Control by OSC window › Timeline control. The addresses carry the timeline number — replace the 1 with the number shown in LightAct\'s Address column (it can differ from the timeline\'s name). Port = the OSC Receiver node in the Devices window. PER-SONG makes the timeline segment each song\'s name (Bend and Break → /la/playctrl/timeline/bendandbreak/play) — name the timeline\'s addresses in LightAct the same way — or the value typed per song (a number, a name). LightAct needs an argument on every message; play / pause / stop carry int 1. Position stays with the LightAct timeline (no seek / time). Same window: /la/playctrl/timeline/N/playloop · playpause · jumpnext · jumpprev, master fade / volume at /la/playctrl/master/fade · volume (float), cue triggers at /la/playctrl/cue/X.Y.Z.',
  },
  custom: {
    name: 'Custom',
    addr: { play: '', pause: '', stop: '', seek: '', time: '', bpm: '', song: '', layer: '' },
    note: 'Type the addresses your app listens on. An empty field skips that message.',
  },
};

let seq = 1;
export function newTransportApp(name: string, preset: TransportPreset, host: string, port: string, on = false): TransportApp {
  return { id: `tapp_${Date.now().toString(36)}_${seq++}`, on, name, preset, host, port, addr: { ...TRANSPORT_PRESETS[preset].addr }, streamTime: false };
}

/**
 * A saved app brought up to date when a project loads: every app gets the fields a newer
 * preset table has (`layer`), and a Notch row that still carries the Generic preset with its
 * addresses untouched (projects made before 0.17.34, when the Notch row was Generic) moves to
 * the Notch preset. A row whose addresses were edited by hand is left alone.
 */
export function migrateTransportApp(a: TransportApp): TransportApp {
  const addr: TransportAddr = { ...TRANSPORT_PRESETS.custom.addr, ...(a.addr || {}) };
  const looksNotch = a.id === 'tapp_notch' || /\bnotch\b/i.test(a.name || '');
  const generic = TRANSPORT_PRESETS.generic.addr;
  const untouchedGeneric = a.preset === 'generic' && (Object.keys(generic) as TransportCmd[]).every((k) => (addr[k] || '') === generic[k]);
  if (looksNotch && untouchedGeneric) return { ...a, preset: 'notch', addr: { ...NOTCH_ADDR } };
  return { ...a, addr };
}

/** The apps a fresh project starts with — all off; the user switches on the ones in the rig. */
export function defaultTransportApps(): TransportApp[] {
  return [
    { ...newTransportApp('TouchDesigner', 'generic', '127.0.0.1', '9000'), id: 'tapp_td' },
    { ...newTransportApp('Resolume Arena', 'resolume', '10.0.1.24', '7000'), id: 'tapp_resolume' },
    { ...newTransportApp('Notch', 'notch', '10.0.1.40', '9001'), id: 'tapp_notch' },
    { ...newTransportApp('disguise', 'disguise', '10.0.1.60', '7401'), id: 'tapp_d3' },
    { ...newTransportApp('LightAct', 'lightact', '10.0.1.50', '8010'), id: 'tapp_lightact' },
    // UNREAL BRIDGE [0.41.0]: 8100, not 8000 (Unreal Editor's own MCP server uses 8000), and one for an Unreal on this computer
    { ...newTransportApp('Unreal Engine', 'generic', '10.0.1.30', '8100'), id: 'tapp_ue' },
    { ...newTransportApp('Unreal Editor', 'generic', '127.0.0.1', '8100'), id: 'tapp_ue_local' },
    { ...newTransportApp('QLab', 'qlab', '127.0.0.1', '53000'), id: 'tapp_qlab' },
  ];
}

/** An OSC destination as Settings › OSC & NETWORK keeps it (settings.ts OscDest; only these fields are read here). */
interface DestLike { on: boolean; name: string; host: string; port: string }

/** A field left as the factory leaves it: absent, empty, 0, off — or an object / list of nothing but such fields. */
function isBlank(v: unknown): boolean {
  if (v == null || v === '' || v === 0 || v === false) return true;
  if (Array.isArray(v)) return v.every(isBlank);
  if (typeof v === 'object') return Object.values(v as Record<string, unknown>).every(isBlank);
  return false;
}
/** Every field of `row` but `known` is blank: nothing the factory row lacks was set (RATE, ALL LEVEL, TIME, PER-SONG …). */
const onlyFactoryFields = (row: object, known: readonly string[], also: Record<string, unknown> = {}): boolean =>
  Object.entries(row).every(([k, v]) => known.includes(k) || isBlank(v) || (k in also && also[k] === v));

/**
 * The factory Unreal destination of a project made before 0.41.0 moves off port 8000 — Unreal Editor's own MCP server
 * listens there — to 8100, and an off `Unreal Editor` row on 127.0.0.1:8100 joins it (unless one of that name exists). Only
 * a row exactly as the factory made it moves: one the user edited (host, port, name, switched on, or any of its other
 * settings — RATE, ALL LEVEL, TIME) shows it is used, maybe by an nDisplay that listens on 8000, and is left alone. Idempotent.
 */
export function migrateUnrealDests<T extends DestLike>(dests: readonly T[]): { list: T[]; changed: boolean } {
  const i = dests.findIndex((d) => d.on === false && d.name === 'Unreal nDisplay' && d.host === '10.0.1.30' && d.port === '8000'
    && onlyFactoryFields(d, ['on', 'name', 'host', 'port']));
  if (i < 0) return { list: [...dests], changed: false };
  const list = dests.map((d, j) => (j === i ? { ...d, port: '8100' } : d));
  if (!list.some((d) => d.name === 'Unreal Editor')) list.splice(i + 1, 0, { on: false, name: 'Unreal Editor', host: '127.0.0.1', port: '8100' } as T);
  return { list, changed: true };
}

/**
 * The same for the factory `Unreal Engine` transport app (id tapp_ue, off, Generic preset with its addresses untouched,
 * nothing else set — streamed time, bools, PER-SONG, chase, song values, cues); tapp_ue_local joins it.
 */
export function migrateUnrealApps(apps: readonly TransportApp[]): { list: TransportApp[]; changed: boolean } {
  const generic = TRANSPORT_PRESETS.generic.addr;
  const i = apps.findIndex((a) => a.id === 'tapp_ue' && !a.on && a.name === 'Unreal Engine' && a.preset === 'generic' && a.host === '10.0.1.30' && a.port === '8000'
    && (Object.keys(generic) as TransportCmd[]).every((k) => (a.addr?.[k] || '') === generic[k])
    && Object.keys(a.addr ?? {}).every((k) => k in generic || isBlank(a.addr[k as TransportCmd]))
    // bools 'int' is what an app sends with none set
    && onlyFactoryFields(a, ['id', 'on', 'name', 'preset', 'host', 'port', 'addr'], { bools: 'int' }));
  if (i < 0) return { list: [...apps], changed: false };
  const list = apps.map((a, j) => (j === i ? { ...a, port: '8100' } : a));
  if (!list.some((a) => a.id === 'tapp_ue_local')) list.splice(i + 1, 0, { ...newTransportApp('Unreal Editor', 'generic', '127.0.0.1', '8100'), id: 'tapp_ue_local' });
  return { list, changed: true };
}
