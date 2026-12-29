/**
 * NOTCH BRIDGE › CREATE NOTCH PROJECT: every OSC message of the show as a receiver in a Notch project. This file holds
 * the rules, without the live app: which messages there are, the list notch/StruKture OSC.js reads, and the project file.
 * notchOscStore.ts runs it.
 *
 * A node cannot be written into a .dfx (a node's classId belongs to its place in the file), so the project is a
 * Notch-saved one with the script and the list inside, and the script makes the receivers when Notch opens it. The list
 * is a history: a line per message and per change, oldest first. The script keeps the number of the list it has applied
 * in its node's name, so from any saved state it knows what changed since: a new message from a renamed one, and a
 * receiver the user deleted from one never made. Which message was which is decided here (nextNotchOscList), not there.
 */
import type { Mapping } from './routing';
import type { RouteResponse } from './routeResponse';
import { parseNotchLaneName } from './notchBridge';
import { CSV, DFX_TEMPLATE, dfxAttr, dfxProp, resourceProp, sub, TEMPLATE_TICKS } from './lyricsDfx';

const AUDIO = '423E2EAE-BCC0-463A-8D5B-E7D2C2399C7C', JS = '57B77EFD-BD3F-4E02-BEDD-C2B855089B73';

export const NOTCH_OSC_FOLDER = 'Notch OSC';
export const NOTCH_OSC_LIST = 'StruKture OSC list.csv';
export const NOTCH_OSC_SCRIPT = 'StruKture OSC.js';
/** the group of the messages every song sends */
export const EVERY_SONG = 'EVERY SONG';
/** the made project's composition: ten minutes, which Notch loops (an OSC receiver works only while it plays) */
const PROJECT_TICKS = 10 * 60 * 6000;

// ---------- the messages ----------

export interface NotchOscMessage {
  /** the routes that send it (routeKey; rt~<lane> for a REALTIME lane): by them the next export knows it, whatever its address is then */
  routes: string[];
  /** the receiver's name in Notch */
  name: string;
  address: string;
  /** what Notch makes of the value: value × scale + offset */
  scale: number;
  offset: number;
  /** its song, or EVERY SONG: a column of the nodegraph */
  group: string;
}

/** A route as the list remembers it. Its id alone is not enough: a deleted route's id goes to a later one. */
export const routeKey = (m: Pick<Mapping, 'id' | 'curve' | 'songId'>): string => `${m.id}~${m.curve}~${m.songId ?? ''}`;

/** A Notch receiver's address: plain ASCII from a slash on (an accented letter comes back changed, measured). */
export const notchOscAddressOk = (address: string): boolean => /^\/[\x20-\x7e]+$/.test(address) && address === address.trim();

/** The two ends a KEYFRAMES lane's name gives its 0–1 (`Zoom [lo..hi]`, with or without a node before it), else 0 and 1. */
function rangeOf(curve: string, name: string): [number, number] {
  return (curve.startsWith('kf:') ? parseNotchLaneName(`Node › ${name}`)?.range : null) ?? [0, 1];
}
const round = (v: number): number => Number(v.toPrecision(7));

/** INT's 0 or 1 as a RESPONSE: the step is just under 0.5, where INT rounds up. */
export const INT_AS_FLOAT: RouteResponse = {
  version: 1, enabled: true, shape: { kind: 'curve', payload: { kind: 'points', name: 'INT 0 / 1', pts: [[0, 0, 'stepped'], [0.499999, 1, 'stepped'], [1, 1]] } }, min: 0, max: 1, invert: false, deadband: 0,
};

/** A route as it can go to Notch: FLOAT. A Notch receiver reads an OSC int32 as 0, whatever was sent (measured). */
export function floatRoute<T extends Pick<Mapping, 'argType' | 'response'>>(m: T): T {
  if (m.argType !== 'i') return m;
  const { argType: _, ints: _ints, ...rest } = m as T & Pick<Mapping, 'ints'>;
  return { ...rest, response: m.response?.enabled ? m.response : INT_AS_FLOAT } as T;
}

/** How a route's copy sends its source: two routes that differ in this send different values. */
const variant = (route: Mapping): string => { const m = floatRoute(route); return JSON.stringify([m.response?.enabled ? m.response : null, m.gate?.enabled ? m.gate : null]); };

export interface NotchOscInput {
  routes: readonly Mapping[];
  /** the set list, in its order */
  songs: readonly { id: string; name: string }[];
  /** is this route aimed at Notch's destination? */
  toNotch: (m: Mapping) => boolean;
  /** the published REALTIME lanes that arrive at Notch */
  realtime?: readonly string[];
  /** its source's name now: a route keeps the name a lane had when it was picked */
  nameNow?: (m: Mapping) => string;
  /** is its KEYFRAMES lane deleted? Such a route stays in ROUTING and sends nothing. */
  gone?: (m: Mapping) => boolean;
  /** did an export before this one send this source to Notch? */
  wentBefore?: (curve: string, songId: string | null) => boolean;
}

/** A route to Notch, as it goes now or by its target's name: with one of them on ROUTING's list, its source was not taken out. */
export const forNotch = (m: Mapping, toNotch: NotchOscInput['toNotch']): boolean => m.kind === 'OSC' && (toNotch(m) || /\bnotch\b/i.test(m.target));

const inShow = (m: Mapping, songs: ReadonlySet<string>): boolean => !m.songId || songs.has(m.songId);

/**
 * The OSC routes that are on and reach other apps only: each needs a copy to Notch, one for each way a song's source is
 * sent. A Notch route of that source, on or off, stands for one of them, also after its FLOAT / INT, RESPONSE or GATE
 * was changed: the copies are the user's own routes. A source that went to Notch before and has no route there now was
 * taken out in ROUTING, and stays out.
 */
export function routesToCopy({ routes, songs, toNotch, wentBefore, gone }: NotchOscInput): Mapping[] {
  const ids = new Set(songs.map((s) => s.id));
  const sources = new Map<string, { there: Set<string>; want: Map<string, Mapping>; out: boolean }>();
  for (const m of routes) {
    if (m.kind !== 'OSC') continue;
    const key = JSON.stringify([m.curve, m.songId ?? '']);
    let s = sources.get(key);
    if (!s) sources.set(key, (s = { there: new Set(), want: new Map(), out: !!wentBefore?.(m.curve, m.songId ?? null) }));
    if (forNotch(m, toNotch)) s.out = false;
    if (toNotch(m)) s.there.add(variant(m));
    else if (m.on && inShow(m, ids) && !gone?.(m) && !s.want.has(variant(m))) s.want.set(variant(m), m);
  }
  const copy = new Set<Mapping>();
  for (const { there, want, out } of sources.values()) {
    if (out) continue;
    let others = 0;
    for (const v of there) if (!want.delete(v)) others++;
    for (const m of [...want.values()].slice(others)) copy.add(m);
  }
  return routes.filter((m) => copy.has(m));
}

/** The lanes no OSC route reads in their song, on or off: each needs a route of its own to Notch. One that was taken out (as above) stays out. */
export function lanesWithoutRoute<T extends { curve: string; songId: string }>({ routes, wentBefore }: NotchOscInput, lanes: readonly T[]): T[] {
  const read = new Set(routes.filter((m) => m.kind === 'OSC').map((m) => `${m.curve}~${m.songId ?? ''}`));
  return lanes.filter((l) => !read.has(`${l.curve}~${l.songId}`) && !read.has(`${l.curve}~`) && !wentBefore?.(l.curve, l.songId) && !wentBefore?.(l.curve, null));
}

export interface NotchOscMessages {
  messages: NotchOscMessage[];
  /** addresses a receiver can't have */
  skipped: string[];
}

/** Every message the show sends to Notch, song by song: one for each address (two songs' lanes may share one). */
export function notchOscMessages({ routes, songs, toNotch, realtime = [], nameNow = (m) => m.src, gone }: NotchOscInput): NotchOscMessages {
  const nameOf = new Map(songs.map((s) => [s.id, s.name] as const));
  const ids = new Set(nameOf.keys());
  const byAddress = new Map<string, { m: Mapping; song: string | null; routes: string[] }>();
  const skipped: string[] = [];
  for (const m of routes) {
    if (m.kind !== 'OSC' || !m.on || !toNotch(m) || !inShow(m, ids) || gone?.(m)) continue;
    if (!notchOscAddressOk(m.addr)) { if (!skipped.includes(m.addr)) skipped.push(m.addr); continue; }
    const had = byAddress.get(m.addr);
    if (!had) { byAddress.set(m.addr, { m, song: m.songId ?? null, routes: [routeKey(m)] }); continue; }
    had.routes.push(routeKey(m));
    if (had.song !== (m.songId ?? null)) had.song = null;
  }
  const label = (src: string) => src.replace('·', ' ').replace(/\s+/g, ' ').trim();
  const made = [...byAddress.values()].map(({ m, song, routes: from }): NotchOscMessage => {
    const src = nameNow(m), [lo, hi] = rangeOf(m.curve, src), group = song ? nameOf.get(song) ?? EVERY_SONG : EVERY_SONG;
    return { routes: from, name: song ? `${group} - ${label(src)}` : label(src), address: m.addr, scale: round(hi - lo), offset: round(lo), group };
  });
  for (const k of realtime) {
    const address = `/strukture/realtime/${k}`;
    if (!byAddress.has(address)) made.push({ routes: [`rt~${k}`], name: `REALTIME ${k}`, address, scale: 1, offset: 0, group: EVERY_SONG });
  }
  const order = [EVERY_SONG, ...songs.map((s) => s.name)];
  made.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group));
  const names = new Map<string, number>();
  for (const x of made) {
    const n = (names.get(x.name) ?? 0) + 1;
    names.set(x.name, n);
    if (n > 1) x.name = `${x.name} (${n})`;
  }
  return { messages: made, skipped };
}

// ---------- the list ----------

export interface NotchOscRow extends NotchOscMessage {
  /** the message's own number in this list (m1, m2 …), never given to another */
  id: string;
  rev: number;
  sent: boolean;
}

export interface NotchOscList { rows: NotchOscRow[]; rev: number; added: number; changed: number; dropped: number }

/**
 * The list after an export: the rows it had, and one more for each message that is new, changed or no longer sent, all
 * with the new list's number. Nothing changed: the same rows and number.
 *
 * Which message was which: first one a route of it still sends at its address (of two songs that shared an address, the
 * one that stays there keeps the receiver), then one of its routes at another address, then whatever is sent now at the
 * address of one that is gone (a route deleted and made again).
 */
export function nextNotchOscList(prior: readonly NotchOscRow[], messages: readonly NotchOscMessage[], stamp: number): NotchOscList {
  const free = new Map(prior.map((r) => [r.id, r]));
  const last = prior.reduce((n, r) => Math.max(n, r.rev), 0), rev = Math.max(stamp, last + 1);
  const was = new Map<NotchOscMessage, NotchOscRow>();
  const match = (same: (m: NotchOscMessage, r: NotchOscRow) => boolean): void => {
    for (const sent of [true, false]) for (const m of messages) {
      if (was.has(m)) continue;
      for (const r of free.values()) if (r.sent === sent && same(m, r)) { was.set(m, r); free.delete(r.id); break; }
    }
  };
  const shares = (m: NotchOscMessage, r: NotchOscRow) => m.routes.some((k) => r.routes.includes(k));
  match((m, r) => m.address === r.address && shares(m, r));
  match(shares);
  match((m, r) => m.address === r.address);

  let next = prior.reduce((n, r) => Math.max(n, Number(r.id.slice(1)) || 0), 0), added = 0, changed = 0, dropped = 0;
  const add: NotchOscRow[] = [];
  for (const m of messages) {
    const r = was.get(m), row: NotchOscRow = { ...m, id: r?.id ?? `m${++next}`, rev, sent: true };
    const same = !!r && r.sent && r.name === m.name && r.address === m.address && r.scale === m.scale && r.offset === m.offset && r.group === m.group;
    if (same && r.routes.join() === m.routes.join()) continue;
    if (!r) added++; else if (!same) changed++;
    add.push(row);
  }
  for (const r of free.values()) if (r.sent) { dropped++; add.push({ ...r, rev, sent: false }); }
  return { rows: [...prior, ...add], rev: add.length ? rev : last, added, changed, dropped };
}

/** The list's number: the time of the export, which is also how a person reads it (20261221194352). */
export function notchOscStamp(d: Date): number {
  const p = (n: number) => String(n).padStart(2, '0');
  return Number(`${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`);
}

const HEAD = 'rev,id,state,name,address,scale,offset,group,routes';

/** A cell: ASCII without a comma, quote or percent, those as %XX. "-" is empty — Notch's reader drops an empty cell and shifts the rest. */
function cell(text: string): string {
  if (text === '') return '-';
  const s = text.replace(/[^\x20-\x7e]+|[%,";]|^\s|\s$|^-$/g, (c) => [...new TextEncoder().encode(c)].map((b) => `%${b.toString(16).toUpperCase().padStart(2, '0')}`).join(''));
  return s;
}
function uncell(s: string): string {
  if (s === '-') return '';
  try { return decodeURIComponent(s); } catch { return s; }
}

/** The CSV: its last line counts the others, so a file read while it is being written is known as one. */
export function notchOscCsv(rows: readonly NotchOscRow[]): string {
  const lines = rows.map((r) => [r.rev, cell(r.id), r.sent ? 'sent' : 'gone', cell(r.name), cell(r.address), r.scale, r.offset, cell(r.group), r.routes.map(encodeURIComponent).join('+')].join(','));
  return `${[HEAD, ...lines, `end,${rows.length}`].join('\n')}\n`;
}

/** The rows of a list written before; null when it is not one, or not all of one. */
export function parseNotchOscCsv(text: string): NotchOscRow[] | null {
  const lines = text.replace(/^\ufeff/, '').split(/\r?\n/).filter(Boolean);
  if (lines[0] !== HEAD || lines[lines.length - 1] !== `end,${lines.length - 2}`) return null;
  const rows = lines.slice(1, -1).map((l): NotchOscRow => {
    const [rev, id, state, name, address, scale, offset, group, routes] = l.split(',');
    return { rev: Number(rev), id: uncell(id ?? ''), sent: state !== 'gone', name: uncell(name ?? ''), address: uncell(address ?? ''), scale: Number(scale), offset: Number(offset), group: uncell(group ?? ''), routes: (routes ?? '').split('+').map(uncell) };
  });
  return rows.every((r) => r.rev > 0 && r.id && r.address.startsWith('/') && Number.isFinite(r.scale) && Number.isFinite(r.offset)) ? rows : null;
}

// ---------- the files ----------

/** The script's line that names the list it watches: ASCII, whatever the folder is called. */
export const notchOscPathLine = (listPath: string): string =>
  `var OSC_LIST_FILE = ${JSON.stringify(listPath).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)};`;

/** notch/StruKture OSC.js for this folder: the list's full path, which it watches for the next export. */
export function notchOscScript(source: string, listPath: string): string {
  return sub(source, /^var OSC_LIST_FILE = ""; {2}/gm, () => `${notchOscPathLine(listPath)}  `, 'OSC_LIST_FILE in StruKture OSC.js');
}

export interface OscDfx { title: string; port: number; listPath: string; scriptPath: string }

/**
 * The project's Demolition.script, one character per byte: the lyric visualizer's Notch-saved template cut after its
 * light — the root, the script's node, a renderer, a camera and a light — with OSC on and listening on `port`. Notch
 * loads a project whose last nodes are cut off; one missing from the middle breaks every node after it (measured).
 */
export function oscDfxScript(o: OscDfx): string {
  let x = DFX_TEMPLATE;
  const light = x.indexOf('name="Lyrics Light"'), from = light < 0 ? -1 : x.indexOf('<Effect ', light), end = x.lastIndexOf('</Effect>') + '</Effect>'.length;
  if (from < 0 || end <= from) throw new Error('the Notch template changed: nothing follows its light');
  const cut = [...x.slice(from, end).matchAll(/<Effect [^>]*guid="([^"]+)"/g)].map((m) => m[1]);
  x = x.slice(0, from).trimEnd() + x.slice(end);
  for (const guid of cut) x = x.replace(new RegExp(`[ \\t]*<ChildLink guid="${guid}"[^>]*/>\\r?\\n`, 'g'), '');
  if (cut.some((guid) => x.includes(guid))) throw new Error('the Notch template changed: something still points at a node that was cut');
  x = sub(x, new RegExp(`[ \\t]*<Resource id="\\d+" classId="${AUDIO}"[^>]*>[\\s\\S]*?</Resource>\\r?\\n`, 'g'), () => '', 'the audio resource');
  x = sub(x, /(<Layer name=")[^"]*(")/g, ([, a, b]) => a + dfxAttr(o.title) + b, 'the composition name');
  x = sub(x, new RegExp(`(<Segment start="0" end=")${TEMPLATE_TICKS}(")`, 'g'), ([, a, b]) => a + PROJECT_TICKS + b, 'the composition length', 6);
  x = sub(x, /<OscSettings enabled="0"([^>]*) listenerport="\d+"/g, ([, a]) => `<OscSettings enabled="1"${a} listenerport="${o.port}"`, 'the OSC settings');
  // "(new)" is what the script looks for to add the meters; it puts the number of its list there
  for (const [from2, to] of [['Untitled Composition', 'Root'], ['Javascript Node', 'StruKture OSC list (new)'], ['Lyrics Renderer', 'Renderer'], ['Lyrics Camera', 'Camera'], ['Lyrics Light', 'Light']] as const)
    x = sub(x, new RegExp(`(<Effect [^>]*name=")${from2}(")`, 'g'), ([, a, b]) => a + to + b, `the node ${from2}`);
  x = resourceProp(x, CSV, 'Filename', dfxProp(o.listPath));
  x = resourceProp(x, JS, 'Filename', dfxProp(o.scriptPath));
  return x;
}
