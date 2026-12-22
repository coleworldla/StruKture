/**
 * NOTCH BRIDGE › CREATE NOTCH PROJECT (notch_export_osc over MCP): the button's work on the open show. It aims a copy of
 * every OSC route at Notch and gives every KEYFRAMES lane without a route one, switches the Notch destination on, and
 * writes the project, the list and the script into `Notch OSC` beside the show. A .dfx in that folder is the user's:
 * only the list and the script are written again, and the project takes the changes from the list (notchOsc.ts,
 * notch/StruKture OSC.js).
 */
import { create } from 'zustand';
import { isNative } from '@/bridge/juce';
import { dirname, fs, join, probe, safeFileName } from '@/persist/fs';
import { log } from '@/log/log';
import { useApp } from '@/store/app';
import { useSettings, type OscDest } from '@/settings/settings';
import { isSendableHost } from './oscHost';
import { useProject } from './projectStore';
import { RT_LANES } from './realtime';
import { addRoutes, autoAddressForContext, destFor, mappings, setMappings, type Mapping } from './routing';
import { allSongData, trackLabel } from './state';
import { dfxBytes, dfxMember, zip } from './lyricsDfx';
import {
  floatRoute, forNotch, lanesWithoutRoute, nextNotchOscList, notchOscCsv, notchOscMessages, notchOscPathLine, notchOscScript, notchOscStamp, NOTCH_OSC_FOLDER, NOTCH_OSC_LIST, NOTCH_OSC_SCRIPT, oscDfxScript, parseNotchOscCsv, routesToCopy,
  type NotchOscInput, type NotchOscRow,
} from './notchOsc';
import { useNotch, type NotchReport } from './notchStore';
import script from '../../../notch/StruKture OSC.js?raw';

/** where the export of the open show is: its folder, and the Notch project in it ('' = none yet) */
export const useNotchOsc = create<{ folder: string; dfx: string; rev: number }>(() => ({ folder: '', dfx: '', rev: 0 }));

const NOTCH = 'Notch', PORT = 9001;

export const notchOscFolder = (): string => { const p = useProject.getState().path; return p ? join(dirname(p), NOTCH_OSC_FOLDER) : ''; };

/** The Notch destination in Settings › OSC & NETWORK: the one that is on, else the first there is, else what the export makes. */
export function notchDest(dests: readonly OscDest[] = useSettings.getState().set.dests): { index: number; dest: OscDest } {
  const named = dests.map((dest, index) => ({ dest, index })).filter((x) => /\bnotch\b/i.test(x.dest.name));
  return named.find((x) => x.dest.on) ?? named[0] ?? { index: -1, dest: { on: false, name: NOTCH, host: '127.0.0.1', port: String(PORT) } };
}
const portOf = (d: Pick<OscDest, 'port'>): number => { const n = Number(d.port); return Number.isInteger(n) && n > 0 && n < 65536 ? n : 0; };
export const isThisComputer = (host: string): boolean => /^(localhost|127(\.\d+){3}|\[?::1\]?)$/i.test(host.trim());

/**
 * The destinations as the export leaves them: Notch's on, or added. A route whose app has no destination of its own, and
 * the REALTIME lanes, go to the first one that is on — so Notch's, switched on, goes below the one they went to.
 */
export function destsWithNotch(dests: readonly OscDest[] = useSettings.getState().set.dests): { dests: OscDest[]; dest: OscDest; was: 'on' | 'off' | 'none' } {
  const { index, dest } = notchDest(dests);
  if (index >= 0 && dest.on) return { dests: [...dests], dest, was: 'on' };
  const on = { ...dest, on: true };
  if (index < 0) return { dests: [...dests, on], dest: on, was: 'none' };
  const first = dests.findIndex((d) => d.on && isSendableHost(d.host)), out = dests.filter((_, i) => i !== index);
  out.splice(Math.max(first, index), 0, on);
  return { dests: out, dest: on, was: 'off' };
}

/** A KEYFRAMES lane's name in KEYFRAMES now. Songs that call an every-song route's lane by different names: the route's own. */
function nameNow(m: Mapping): string {
  if (!m.curve.startsWith('kf:')) return m.src;
  const names = new Set<string>();
  for (const id of m.songId ? [m.songId] : useApp.getState().songs.map((s) => s.id)) {
    const tracks = allSongData().get(id)?.kfTracks ?? [], i = tracks.findIndex((tr) => `kf:${tr.id}` === m.curve);
    if (i >= 0) names.add(trackLabel(tracks[i], i));
  }
  return names.size === 1 ? `KEY·${[...names][0]}` : m.src;
}

/** Is a route's lane deleted, in its song or, an every-song route's, in all of them? A song not loaded yet may have it. */
function laneGone(m: Mapping): boolean {
  if (!m.curve.startsWith('kf:')) return false;
  const all = allSongData();
  return (m.songId ? [m.songId] : useApp.getState().songs.map((s) => s.id)).every((id) => { const d = all.get(id); return !!d && !d.kfTracks.some((tr) => `kf:${tr.id}` === m.curve); });
}

function input(routes: readonly Mapping[], { dests, dest }: { dests: readonly OscDest[]; dest: OscDest }): NotchOscInput {
  const isNotch = (d: { host: string; port: number } | null) => !!d && d.host === dest.host && d.port === portOf(dest);
  const realtime = useSettings.getState().set.natOsc && isNotch(destFor('', dests)) ? RT_LANES.map(([k]) => k) : [];
  // by its target's name: a route that only falls back to Notch's leaves it when its own app's is switched on
  const toNotch = (m: Mapping) => { const d = destFor(m.target, dests); return !!d?.byName && isNotch(d); };
  const { sent } = useSettings.getState().set.notchOsc, wentBefore = (curve: string, songId: string | null) => !!sent[songId ?? '']?.includes(curve);
  return { routes, songs: useApp.getState().songs.map(({ id, name }) => ({ id, name })), toNotch, realtime, nameNow, wentBefore, gone: laneGone };
}

type Plan = ReturnType<typeof destsWithNotch>;

/** Every lane with a key, song by song, as the route that would send it. An empty one sends 0 and would hold what it drives there. */
function lanesOfShow(): (Mapping & { songId: string })[] {
  return useApp.getState().songs.flatMap((s) => (allSongData().get(s.id)?.kfTracks ?? []).flatMap((tr, i) => (tr.keys.length
    ? [{ id: '', src: `KEY·${trackLabel(tr, i)}`, curve: `kf:${tr.id}`, color: tr.color, target: '', addr: '', kind: 'OSC' as const, on: true, songId: s.id }] : [])));
}

/** The Notch copy of a route: the same source, song and values, as FLOAT, at Notch's own address for it. */
function copyFor(route: Mapping, target: string, taken: readonly Mapping[]): Omit<Mapping, 'id'> {
  const m = floatRoute(route);
  const song = m.songId ? useApp.getState().songs.find((s) => s.id === m.songId) : undefined;
  // DSG· routes are DISGUISE BRIDGE LIVE's: it aims them at Designer again, and switches them off with itself
  const copy: Omit<Mapping, 'id'> = { src: nameNow(m).replace(/^DSG·/, 'KEY·'), curve: m.curve, color: m.color, target, addr: '', kind: 'OSC', on: true, addrAuto: true, songId: m.songId };
  if (m.response) copy.response = m.response;
  if (m.gate) copy.gate = m.gate;
  const tracks = m.songId ? allSongData().get(m.songId)?.kfTracks ?? [] : [];
  copy.addr = autoAddressForContext(copy, { songName: song?.name ?? '', tracks });
  // another route of the same song has it (the same source with another RESPONSE or GATE): one address is one receiver
  const clash = (addr: string) => taken.some((o) => o.kind === 'OSC' && o.addr === addr && o.target === target && (!o.songId || !m.songId || o.songId === m.songId));
  if (clash(copy.addr)) { const base = copy.addr; let n = 2; while (clash(`${base}_${n}`)) n++; copy.addr = `${base}_${n}`; copy.addrAuto = false; }
  return copy;
}
interface Planned { copies: Omit<Mapping, 'id'>[]; lanes: Omit<Mapping, 'id'>[]; leftOut: number }
/** The routes the export adds: a copy of each that goes to other apps only, and one for each lane that has none; and how many it leaves out because they were taken out in ROUTING. */
function planned(plan: Plan, sendLanes: boolean): Planned {
  const all = [...mappings()], show = lanesOfShow(), now = input([...all], plan), copy = routesToCopy(now), without = lanesWithoutRoute(now, show);
  const aim = (list: readonly Mapping[]) => list.map((m) => { const c = copyFor(m, plan.dest.name, all); all.push({ ...c, id: `new${all.length}` }); return c; });
  const copies = aim(copy), lanes = aim(without);
  const ever = { ...now, wentBefore: undefined }, sources = (...l: (readonly Mapping[])[]) => new Set(l.flat().map((m) => `${m.curve}~${m.songId ?? ''}`)).size;
  return { copies, lanes, leftOut: sources(routesToCopy(ever), sendLanes ? lanesWithoutRoute(ever, show) : []) - sources(copy, sendLanes ? without : []) };
}

/** What Notch gets a route for from now on: a source in it without one was taken out in ROUTING. */
function rememberSent(plan: Plan): void {
  const { toNotch } = input([], plan), { notchOsc } = useSettings.getState().set, sent = { ...notchOsc.sent };
  let more = false;
  for (const m of mappings()) {
    const song = m.songId ?? '';
    if (!forNotch(m, toNotch) || sent[song]?.includes(m.curve)) continue;
    sent[song] = [...(sent[song] ?? []), m.curve];
    more = true;
  }
  if (more) useSettings.getState().update('notchOsc', { ...notchOsc, sent });
}

/** What the panel's count depends on in KEYFRAMES: which lanes there are, their names and whether they have a key. */
export const notchOscLanesKey = (): string => lanesOfShow().map((l) => `${l.songId}~${l.curve}~${l.src}`).join('\n');

/** ALSO SEND … LANES: whether the lanes without a route go too. The routes it made before stay in ROUTING. */
export function setNotchOscLanes(lanes: boolean): void {
  const { notchOsc } = useSettings.getState().set;
  if (notchOsc.lanes === lanes) return;
  useSettings.getState().update('notchOsc', { ...notchOsc, lanes });
  log('info', 'notch', `OSC → NOTCH · KEYFRAMES lanes without a route ${lanes ? 'go too' : 'stay out'}`);
}

/** The routes that go to Notch as INT, which it reads as 0: the export sets them to FLOAT. */
const intRoutes = (plan: Plan): Set<string> => {
  const { toNotch } = input([], plan);
  return new Set(mappings().filter((m) => m.kind === 'OSC' && m.argType === 'i' && toNotch(m)).map((m) => m.id));
};

export interface NotchOscPreview {
  messages: number;
  /** routes to other apps that get a copy to Notch */
  copies: number;
  /** are the lanes without a route sent too, and how many there are: each gets a route to Notch */
  sendLanes: boolean;
  lanes: number;
  /** sources that stay out because their routes to Notch were taken out of ROUTING */
  leftOut: number;
  setToFloat: number;
  port: number; host: string; destinationOn: boolean; skipped: string[]; folder: string; project: string; problem: string;
}

/** What the button would do now, without doing it. */
export function previewNotchOsc(sendLanes = useSettings.getState().set.notchOsc.lanes): NotchOscPreview {
  const plan = destsWithNotch(), { dest } = plan, { copies, lanes, leftOut } = planned(plan, sendLanes);
  const { messages, skipped } = notchOscMessages(input([...mappings(), ...[...copies, ...(sendLanes ? lanes : [])].map((c, i) => ({ ...c, id: `new${i}` }))], plan));
  const folder = notchOscFolder();
  const problem = !isNative() ? 'CREATE NOTCH PROJECT works inside the StruKture desktop app.'
    // its songs, routes and lanes come in one after the other: a list written now would drop them
    : useProject.getState().loading ? 'The show is still opening: wait until it has.'
      : !folder ? 'Save the project first: the Notch project goes into a folder beside it.'
        : !isSendableHost(dest.host) || !portOf(dest) ? `The ${dest.name} destination has no address OSC can go to — set its host and port in Settings › OSC & NETWORK.`
          : !messages.length && leftOut ? `Notch gets nothing: you took its ${many(leftOut, 'route')} out of ROUTING — make one there to bring it back.`
            : !messages.length ? 'The show sends no OSC yet — make a route in ROUTING or key a lane in KEYFRAMES first.' : '';
  const known = useNotchOsc.getState();
  return { messages: messages.length, copies: copies.length, sendLanes, lanes: lanes.length, leftOut, setToFloat: intRoutes(plan).size, port: portOf(dest), host: dest.host, destinationOn: plan.was === 'on', skipped, folder, project: known.folder === folder ? known.dfx : '', problem };
}

/** Is it there? A folder or file that can't be looked at is not "no": a wrong no would write over the user's project. */
async function there(path: string): Promise<boolean> {
  const is = await probe(path);
  if (is === null) throw new Error(`${path} can't be read — nothing was changed. Is the drive connected?`);
  return is;
}

const projectName = (): string => `${safeFileName(useProject.getState().name || 'StruKture')} OSC.dfx`;

/** The Notch project in the folder: ours by name, else one that is not a copy PREPARE or BAKE made of it. */
async function projectIn(folder: string): Promise<string> {
  if (!folder || !(await there(folder))) return '';
  const dfx = (await fs().list(folder)).filter((e) => !e.isDir && /\.dfx$/i.test(e.name)).map((e) => e.name);
  const name = dfx.find((n) => n.toLowerCase() === projectName().toLowerCase()) ?? dfx.find((n) => !/_(WORK|BAKED)\.dfx$/i.test(n)) ?? dfx[0];
  return name ? join(folder, name) : '';
}

/** Look at the show's folder: is there a Notch project already? (the panel, when it opens and when the show changes) */
export async function checkNotchOsc(): Promise<void> {
  const folder = isNative() ? notchOscFolder() : '';
  const dfx = await projectIn(folder).catch(() => '');
  if (folder === (isNative() ? notchOscFolder() : '')) useNotchOsc.setState((s) => ({ folder, dfx, rev: s.rev + 1 }));
}

/** Switch the Notch destination on, or add it. */
function applyDestination(): ReturnType<typeof destsWithNotch> {
  const plan = destsWithNotch();
  if (plan.was !== 'on') {
    useSettings.getState().update('dests', plan.dests);
    log('info', 'settings', `OSC destination ${plan.dest.name} ${plan.was === 'none' ? 'added' : '→ on'} · ${plan.dest.host}:${plan.dest.port}`);
  }
  return plan;
}

/** THIS COMPUTER: the Notch destination's address, when Notch runs beside StruKture (the address a new show starts with is another computer's). */
export function notchIsHere(): void {
  const { index, dest } = notchDest();
  if (index < 0 || isThisComputer(dest.host)) return;
  useSettings.getState().updateDest(index, { host: '127.0.0.1' });
  log('info', 'settings', `OSC destination ${dest.name} → 127.0.0.1:${dest.port} · this computer (it was ${dest.host})`);
}

const many = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;
const fileName = (p: string): string => p.replace(/^.*[\\/]/, '');

export interface NotchOscResult { project: string; created: boolean; list: string; script: string; port: number; messages: number; copies: number; lanes: number; leftOut: number; setToFloat: number; added: number; changed: number; dropped: number; skipped: string[] }

async function run(): Promise<{ lines: string[]; result: NotchOscResult }> {
  const before = previewNotchOsc();
  if (before.problem) throw new Error(before.problem);
  const folder = before.folder, title = useProject.getState().name || 'StruKture', list = join(folder, NOTCH_OSC_LIST), js = join(folder, NOTCH_OSC_SCRIPT);
  // the files first: a folder that can't be written leaves the show as it was
  await fs().mkdir(folder);
  let dfx = await projectIn(folder);
  let prior: NotchOscRow[] = [], unread = false, moved = false;
  if (await there(list)) { const rows = parseNotchOscCsv(await fs().readText(list)); if (rows) prior = rows; else unread = true; }

  if (dfx && (await there(js))) moved = !(await fs().readText(js)).includes(notchOscPathLine(list));

  const plan = applyDestination(), { dest } = plan;
  const ints = intRoutes(plan), shaped = mappings().filter((m) => ints.has(m.id) && m.response?.enabled).length;
  if (ints.size) setMappings(mappings().map((m) => (ints.has(m.id) ? floatRoute(m) : m)));
  const { sendLanes } = before, add = planned(plan, sendLanes), copies = add.copies, lanes = sendLanes ? add.lanes : [];
  addRoutes([...copies, ...lanes]);
  rememberSent(plan);
  const { messages, skipped } = notchOscMessages(input(mappings(), plan));
  const next = nextNotchOscList(prior, messages, notchOscStamp(new Date()));

  await fs().writeText(js, notchOscScript(script, list));
  if (next.rev !== prior[prior.length - 1]?.rev || unread || !prior.length) await fs().writeText(list, notchOscCsv(next.rows));
  const created = !dfx;
  if (created) {
    dfx = join(folder, projectName());
    const tmp = join(folder, '.StruKture OSC.script.tmp');
    await fs().writeBinary(tmp, dfxBytes(oscDfxScript({ title: `${title} OSC`, port: portOf(dest), listPath: list, scriptPath: js })));
    try {
      if (await there(dfx)) throw new Error(`${fileName(dfx)} has just appeared in ${folder}: it is yours, press the button again`);
      await zip(dfx, [{ name: 'Demolition.script', src: tmp, level: 6 }, { name: dfxMember(list), src: list, level: 6 }, { name: dfxMember(js), src: js, level: 6 }]);
    } finally { await fs().remove(tmp).catch(() => undefined); }
  }
  useNotchOsc.setState((s) => ({ folder, dfx, rev: s.rev + 1 }));

  const lines: string[] = [];
  if (created) lines.push(`${fileName(dfx)} — ${many(messages.length, 'message')} on port ${portOf(dest)}: open it in Notch Builder, stay in Notch until the meters are all there (a few hundred take about a minute), and save it`);
  else if (next.added || next.changed || next.dropped) lines.push(`list updated — ${[next.added && `${next.added} new`, next.changed && `${next.changed} changed`, next.dropped && `${next.dropped} no longer sent`].filter(Boolean).join(', ')}: ${fileName(dfx)} follows, now if it is open in Notch, else when you open it. Save it there.`);
  else lines.push(`nothing changed since the last export — ${many(messages.length, 'message')}, ${fileName(dfx)} is up to date`);
  if (!created) lines.push(`${fileName(dfx)} itself was not written: in Notch its Receiver Port must be ${portOf(dest)} (Project Settings › OSC)`);
  if (copies.length) lines.push(`${many(copies.length, 'route')} copied to ${dest.name} — ROUTING lists them; switch one off to leave it out`);
  if (lanes.length) lines.push(`${many(lanes.length, 'KEYFRAMES lane')} without a route ${lanes.length === 1 ? 'has' : 'have'} one to ${dest.name} now — ROUTING lists them, song by song; switch one off to leave it out`);
  if (add.leftOut) lines.push(`${add.leftOut} stay${add.leftOut === 1 ? 's' : ''} out: you took ${add.leftOut === 1 ? 'its route' : 'their routes'} to ${dest.name} out of ROUTING — make one there to bring it back`);
  if (ints.size) lines.push(`${many(ints.size, 'route')} to ${dest.name} ${ints.size === 1 ? 'was INT, which Notch reads as 0: it is' : 'were INT, which Notch reads as 0: they are'} FLOAT now${shaped < ints.size ? ' — 0 or 1, as before' : ''}${shaped ? `; ${shaped} with a RESPONSE of its own is no longer rounded` : ''}`);
  if (moved) lines.push(`the ${NOTCH_OSC_FOLDER} folder is not where ${fileName(dfx)} was made: Notch still looks in the old place. Delete the old ${NOTCH_OSC_LIST} from its Resources, drag this folder's in, and copy the OSC_LIST_FILE line of this folder's ${NOTCH_OSC_SCRIPT} over the one in Notch's script editor`);
  if (plan.was !== 'on') lines.push(`the ${dest.name} destination is on now, at ${dest.host}:${dest.port} (Settings › OSC & NETWORK)`);
  if (skipped.length) lines.push(`left out, a Notch receiver takes only plain letters, digits and signs: ${skipped.slice(0, 4).join(', ')}${skipped.length > 4 ? ` and ${skipped.length - 4} more` : ''}`);
  if (unread) lines.push(`${NOTCH_OSC_LIST} could not be read and was started again: a message renamed since the last export gets a new receiver`);
  if (!isThisComputer(dest.host)) lines.push(`the messages go to ${dest.host}: copy the ${NOTCH_OSC_FOLDER} folder to that computer, and after a later export delete the old ${NOTCH_OSC_LIST} from the project's Resources there and drag the new one in. Notch is on this computer? Press THIS COMPUTER`);
  return { lines, result: { project: dfx, created, list, script: js, port: portOf(dest), messages: messages.length, copies: copies.length, lanes: lanes.length, leftOut: add.leftOut, setToFloat: ints.size, added: next.added, changed: next.changed, dropped: next.dropped, skipped } };
}

/** The button: the export, with the panel's busy and report. */
export async function exportNotchOsc(): Promise<NotchReport & { osc?: NotchOscResult }> {
  const busy = useNotch.getState().busy;
  if (busy) throw new Error(`the NOTCH BRIDGE is busy (${busy.toUpperCase()})`);
  useNotch.setState((s) => ({ busy: 'osc', progress: { progress: 0, stage: 'writing the list and the project' }, error: '', confirm: null, rev: s.rev + 1 }));
  const at = new Date().toISOString(), show = useProject.getState().path;
  let report: NotchReport & { osc?: NotchOscResult };
  try {
    const { lines, result } = await run();
    report = { action: 'osc', at, ok: true, show, lines, out: result.project, osc: result };
    log('info', 'notch', `OSC PROJECT — ${lines[0]}`);
    for (const l of lines.slice(1)) log('info', 'notch', `  ${l}`);
  } catch (e) {
    const error = (e as Error).message;
    report = { action: 'osc', at, ok: false, show, lines: [error], error };
    log('warn', 'notch', `OSC PROJECT — ${error}`);
  }
  useNotch.setState((s) => ({ busy: null, progress: null, error: report.error ?? '', reports: { ...s.reports, osc: report }, rev: s.rev + 1 }));
  return report;
}

