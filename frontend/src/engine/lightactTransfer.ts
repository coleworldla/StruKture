/**
 * What SEND TO OPEN LIGHTACT (lightactSend.ts) and MATCH TIMECODE (lightactTimecode.ts) share: LightAct saves a copy of the
 * project it has open, and opens a new one made from that copy. LightAct's API can do neither a keyframe nor a Start TC, so
 * both go through a file; the show file itself is never written.
 *
 * Each step goes to LightAct once. When one goes wrong the ones after it are not made, and the words say what is where.
 */
import { invoke } from '@/bridge/juce';
import { basename, dirname, fs, join } from '@/persist/fs';
import { isStandbyNow } from './backupGate';
import { useTransport } from './clock';
import { apiDownWords } from './lightactApi';
import { lightactApiTick, useLightactApi } from './lightactApiStore';
import { samePath } from './lightactExport';
import { newJobId } from './lightactJob';
import { lightactRunner } from './lightactStore';

const LOOK_MS = 150;
/** longer than the native side takes to give up on a project LightAct does not open (LightActApiService::Timing) */
const GIVE_UP_MS = 240_000;
/** the link reads the new project this soon after LightAct opened it, or later by itself */
const CATCH_UP_MS = 5000;
const pause = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });

export interface Ended { state: string; why: string; detail: string }

export const linkFile = (link = useLightactApi.getState()) => link.project?.file || link.project?.path || '';
export const projectName = (path: string) => basename(path).replace(/\.la$/i, '');

/** Why LightAct's open project cannot be copied now, in words; '' when it can. */
export function linkBlocked(): string {
  const link = useLightactApi.getState();
  if (isStandbyNow()) return 'This computer is on STANDBY: the LIVE one sends to LightAct.';
  if (link.state === 'down') return `Not connected: ${apiDownWords(link.reason, link.detail)}.`;
  if (link.state !== 'connected') return 'Not connected to LightAct yet.';
  if (!link.project) return 'LightAct has no project open.';
  if (!link.project.path) return 'LightAct has a project open that was never saved: save it there first.';
  return '';
}

const WHY: Record<string, (detail: string) => string> = {
  playing: (d) => `${d ? `"${d}"` : 'A timeline'} plays in LightAct. Stop it there, then try again.`,
  project: () => 'LightAct has another project open by now.',
  refused: (d) => `LightAct refused${d ? `: ${d}` : ''}.`,
  'not-written': () => 'LightAct wrote no copy. Can files be written in the show folder?',
  'not-opened': () => 'LightAct did not open the new project.',
  changed: () => 'Something was changed in LightAct meanwhile. The new project is without it, so LightAct was not told to open it. Try again.',
  lost: () => 'The connection to LightAct ended.',
  'not-connected': () => 'Not connected to LightAct.',
  standby: () => 'This computer is on STANDBY: the LIVE one sends to LightAct.',
  busy: () => 'LightAct is still busy with the last one.',
};
const words = (e: Ended) => WHY[e.why]?.(e.detail) ?? `LightAct did not do it${e.why ? ` (${e.why})` : ''}.`;

/** nobody knows whether the timeline that opens the project is still in LightAct's project after one of these */
const UNSURE = ['lost', 'standby'];
const LEFT_OVER = ' If LightAct still has a timeline named "StruKture opens the export", delete it there.';

/** One transfer of the native link, asked for once and followed to its end. */
async function transfer(request: Record<string, string>): Promise<Ended> {
  let n = 0;
  try {
    const r = await invoke<{ ok?: boolean; n?: number; error?: string; held?: string }>('lightactApiTransfer', [request]);
    if (!r?.ok || !r.n) return { state: 'failed', why: r?.held ?? r?.error ?? 'lost', detail: '' };
    n = r.n;
  } catch { return { state: 'failed', why: 'lost', detail: '' }; }
  for (const from = performance.now(); performance.now() - from < GIVE_UP_MS;) {
    try {
      const t = (await invoke<{ transfer?: Ended & { n: number } }>('lightactApiStatus', [useLightactApi.getState().revision]))?.transfer;
      if (t && t.n !== n) break;
      if (t && (t.state === 'done' || t.state === 'failed')) return t;
    } catch { /* the host did not answer: asked again */ }
    await pause(LOOK_MS);
  }
  return { state: 'failed', why: 'lost', detail: '' };
}

/** The path of a copy beside `project` (LightAct's own way to it), named as an export of the show: that is what bindings and picks come along by. */
export function copyPathFor(project: string): string {
  const open = project.replace(/\\/g, '/');
  return join(dirname(open), `${projectName(open).replace(/(?:__curves_\d{8}T\d{6,12}Z_[0-9a-f]{8})+$/i, '')}__curves_${newJobId()}.la`);
}

/** LightAct saves what it has open, unsaved changes too, as `copy`. Throws the words of what went wrong. */
export async function saveCopy(project: string, copy: string): Promise<void> {
  const saved = await transfer({ do: 'save', project, to: copy });
  if (saved.state !== 'done') throw new Error(words(saved));
}

/**
 * LightAct opens `out`, made from `copy`, when nothing was changed there since (it drops what is not saved). The API has no
 * command for that: a layer with LightAct's own Open Project File node does it (scripts/lightact/la_open_layer.py,
 * LightActApiService::transfer). `byHand`: how the user opens it when this does not. Throws the words of what went wrong.
 */
export async function openInOpenLightact(o: { project: string; copy: string; out: string; byHand: string; stillWanted?: () => void }): Promise<void> {
  const to = join(dirname(o.project.replace(/\\/g, '/')), basename(o.out));  // the way LightAct came to the show: a mapped drive stays one
  const byHand = `The new project is ready: ${basename(o.out)}. ${o.byHand}`;
  let layer = '';
  try { layer = (await lightactRunner().run<{ path: string }>({ command: 'open-layer', project: to, out: { $file: 'open.lay' } }, { files: { 'open.lay': '' } })).path; }
  catch (e) { throw new Error(`${(e as Error).message} ${byHand}`); }
  o.stillWanted?.();
  if (useTransport.getState().playing) throw new Error(`StruKture plays, and LightAct's picture would stop: it was not told to open the new project. ${byHand}`);
  const opened = await transfer({ do: 'open', project: o.project, to, layer, saved: o.copy });
  if (opened.state !== 'done') throw new Error(opened.why === 'changed' ? words(opened) : `${words(opened)} ${byHand}${UNSURE.includes(opened.why) ? LEFT_OVER : ''}`);
}

/** The page knows what LightAct has open from the link, a second late: what comes right after this is for the new project. */
export async function caughtUp(out: string): Promise<void> {
  for (const from = performance.now(); performance.now() - from < CATCH_UP_MS;) {
    await lightactApiTick();
    if (useLightactApi.getState().state !== 'connected' || samePath(linkFile(), out)) return;
    await pause(LOOK_MS);
  }
}

/** The copy LightAct saved for this goes. */
export async function removeCopy(copy: string): Promise<void> {
  try { if ((await fs().stat(copy)).exists) await fs().remove(copy); } catch { /* it stays beside the show: a copy, nothing more */ }
}
