/**
 * SEND TO OPEN LIGHTACT [0.70.0] — EXPORT ALL into the project LightAct has open on this computer, and LightAct opens the
 * result: every ticked song, every layer, with no file to open by hand.
 *
 * LightAct's API has no command for a keyframe, so nothing is written into the running project. Instead:
 *   1. LightAct saves a copy of what it has open, unsaved changes too, beside the show (the show file is not written);
 *   2. the panel reads that copy: every song's bindings come along, as for any other copy of the show;
 *   3. EXPORT ALL runs on it: backup, new project, audit, all or nothing;
 *   4. LightAct opens the new project, when nothing was changed there since step 1 (it drops what is not saved). The API has no command for that either: a layer with LightAct's own Open Project File
 *      node does it (scripts/lightact/la_open_layer.py, LightActApiService::transfer).
 * Each step goes to LightAct once. When one goes wrong the ones after it are not made, and the words say what is where.
 */
import { invoke } from '@/bridge/juce';
import { basename, dirname, fs, join } from '@/persist/fs';
import { useApp } from '@/store/app';
import { log } from '@/log/log';
import { isStandbyNow } from './backupGate';
import { apiDownWords } from './lightactApi';
import { holdLightactApi, lightactApiTick, useLightactApi } from './lightactApiStore';
import { samePath } from './lightactExport';
import { newJobId } from './lightactJob';
import { batchSongs, forgetProject, lightactRunner, readProject, runExportAll, sameShow, songSession, useLightAct, type SendStep } from './lightactStore';
import { useTransport } from './clock';

const LOOK_MS = 150;
/** longer than the native side takes to give up on a project LightAct does not open (LightActApiService::Timing) */
const GIVE_UP_MS = 240_000;
/** the link reads the new project this soon after LightAct opened it, or later by itself */
const CATCH_UP_MS = 5000;
const pause = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });

interface Ended { state: string; why: string; detail: string }

const say = (step: SendStep | null, said: { ok: boolean; text: string } | null = null) => useLightAct.setState((s) => ({ send: { step, said }, rev: s.rev + 1 }));
const linkFile = (link = useLightactApi.getState()) => link.project?.file || link.project?.path || '';
const nameOf = (path: string) => basename(path).replace(/\.la$/i, '');

/** Why it cannot be sent now, in words; '' when it can. */
export function sendBlocked(): string {
  const s = useLightAct.getState(), link = useLightactApi.getState();
  const reads = s.catalog?.project_path;
  if (!reads) return 'Choose the saved project of the show first.';
  if (isStandbyNow()) return 'This computer is on STANDBY: the LIVE one sends to LightAct.';
  if (link.state === 'down') return `Not connected: ${apiDownWords(link.reason, link.detail)}.`;
  if (link.state !== 'connected') return 'Not connected to LightAct yet.';
  if (!link.project) return 'LightAct has no project open.';
  if (!link.project.path) return 'LightAct has a project open that was never saved: save it there first.';
  if (!sameShow(linkFile(link), reads)) return `LightAct has another project open: ${nameOf(link.project.path)}. This panel reads ${nameOf(reads)}.`;
  if (!batchSongs(s).length) return 'No song is ready yet: tick one whose bindings are ready.';
  if (useTransport.getState().playing) return 'Stop StruKture first: the picture stops while LightAct opens the new project.';
  return '';
}

/** LightAct has this project open now: OPEN COPY IN LIGHTACT would start a second LightAct on it. */
export function openAlready(path: string | undefined, link = useLightactApi.getState()): boolean {
  return !!path && link.state === 'connected' && samePath(linkFile(link), path);
}

const WHY: Record<string, (detail: string) => string> = {
  playing: (d) => `${d ? `"${d}"` : 'A timeline'} plays in LightAct. Stop it there, then send again.`,
  project: () => 'LightAct has another project open by now.',
  refused: (d) => `LightAct refused${d ? `: ${d}` : ''}.`,
  'not-written': () => 'LightAct wrote no copy. Can files be written in the show folder?',
  'not-opened': () => 'LightAct did not open the new project.',
  changed: () => 'Something was changed in LightAct meanwhile. The new project is without it, so LightAct was not told to open it. Send again.',
  lost: () => 'The connection to LightAct ended.',
  'not-connected': () => 'Not connected to LightAct.',
  standby: () => 'This computer is on STANDBY: the LIVE one sends to LightAct.',
  busy: () => 'LightAct is still busy with the last one.',
};
const words = (e: Ended) => WHY[e.why]?.(e.detail) ?? `LightAct did not do it${e.why ? ` (${e.why})` : ''}.`;

const OTHER_SHOW = 'Another show was opened in StruKture meanwhile. Nothing more was sent to LightAct.';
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

const songName = (id: string) => useApp.getState().songs.find((s) => s.id === id)?.name ?? id;

/** The bindings this song would go out without: their control is gone from the project that was read. */
const goneFrom = (id: string) => (songSession(id)?.healed ?? []).filter((n) => n.how === 'dropped');

/** Why these songs cannot go into what LightAct has open; '' when all of them can, with every binding they had. */
function misfits(songs: string[]): string {
  const ready = new Set(batchSongs().map((x) => x.id));
  let bind = false;
  const each = songs.flatMap((id) => {
    const gone = goneFrom(id);
    if (gone.length) { bind = true; return [`${songName(id)}: ${gone.map((n) => `lane ${n.lane} was bound to ${n.was}, which is not there any more`).join(', ')}`]; }
    if (ready.has(id)) return [];
    const why = songSession(id)?.check?.issues.find((i) => i.severity === 'error')?.message;
    return [`${songName(id)}: ${why ?? 'its timeline is not there'}`];
  });
  return each.length ? `Nothing was sent. What LightAct has open does not fit. ${each.join('. ').replace(/\.$/, '')}.${bind ? ' Save in LightAct, read the project here and bind it again.' : ''}` : '';
}

/** The button. What it does shows in `useLightAct().send`; the LOG has the end of it. */
export async function sendToLightAct(): Promise<void> {
  if (useLightAct.getState().send.step) return;
  const why = sendBlocked();
  if (why) { say(null, { ok: false, text: why }); return; }
  const release = holdLightactApi();
  const reads = useLightAct.getState().catalog!.project_path!, project = useLightactApi.getState().project!.path;
  const songs = batchSongs().map((x) => x.id);
  /** another show was opened in StruKture: its songs have nothing to do with this */
  const left = () => !useApp.getState().songs.some((s) => songs.includes(s.id));
  // named as an export of the show, which is what the panel takes the bindings along by
  const open = project.replace(/\\/g, '/');
  const copy = join(dirname(open), `${nameOf(open).replace(/(?:__curves_\d{8}T\d{6,12}Z_[0-9a-f]{8})+$/i, '')}__curves_${newJobId()}.la`);
  let now = reads;                                  // the project the panel is on when this ends
  let copyRead = copy;                              // ... and the copy as the helper names it
  const finish = async () => { if (!left()) await settle(now, copy, copyRead); };
  try {
    say('saving');
    const saved = await transfer({ do: 'save', project, to: copy });
    if (saved.state !== 'done') throw new Error(words(saved));
    if (left()) throw new Error(OTHER_SHOW);

    say('reading');
    await readProject(copy);
    if (left()) throw new Error(OTHER_SHOW);
    if (!useLightAct.getState().catalog) throw new Error(useLightAct.getState().error || 'The copy LightAct saved could not be read.');
    copyRead = useLightAct.getState().catalog!.project_path || copy;
    const wrong = misfits(songs);
    if (wrong) throw new Error(wrong);

    say('exporting');
    await runExportAll();
    if (left()) throw new Error(OTHER_SHOW);
    const batch = useLightAct.getState().batch, out = batch?.artifacts?.outputPath;
    if (batch?.state !== 'complete' || !out) throw new Error(batch?.error?.message ?? 'The export did not finish. Nothing was sent.');
    now = out;

    say('opening');
    const byHand = `The new project is ready: ${basename(out)}. OPEN COPY IN LIGHTACT opens it, or open it there yourself.`;
    const to = join(dirname(open), basename(out));  // the way LightAct came to the show: a mapped drive stays one
    let layer = '';
    try { layer = (await lightactRunner().run<{ path: string }>({ command: 'open-layer', project: to, out: { $file: 'open.lay' } }, { files: { 'open.lay': '' } })).path; }
    catch (e) { throw new Error(`${(e as Error).message} ${byHand}`); }
    if (left()) throw new Error(OTHER_SHOW);
    if (useTransport.getState().playing) throw new Error(`StruKture plays, and LightAct's picture would stop: it was not told to open the new project. ${byHand}`);
    const opened = await transfer({ do: 'open', project, to, layer, saved: copy });
    if (opened.state !== 'done') throw new Error(opened.why === 'changed' ? words(opened) : `${words(opened)} ${byHand}${UNSURE.includes(opened.why) ? LEFT_OVER : ''}`);

    useLightAct.setState((s) => ({ batch: s.batch && { ...s.batch, milestones: { ...s.batch.milestones, opened: true } } }));
    const text = `LightAct has ${basename(out)} open: ${batch.songs.length} song${batch.songs.length === 1 ? '' : 's'}, ${batch.nativeKeys.toLocaleString()} keys. Its timelines are at their start, and wait there unless the project plays them by itself.`;
    log('info', 'lightact', `SEND TO OPEN LIGHTACT · ${text}`);
    await finish();
    await caughtUp(out);
    say(null, { ok: true, text });
  } catch (e) {
    const text = (e as Error).message;
    log('warn', 'lightact', `SEND TO OPEN LIGHTACT · ${text}`);
    await finish();
    say(null, { ok: false, text });
  } finally { release(); }
}

/** The page knows what LightAct has open from the link, a second late: a send right after this one is for the new project. */
async function caughtUp(out: string): Promise<void> {
  for (const from = performance.now(); performance.now() - from < CATCH_UP_MS;) {
    await lightactApiTick();
    if (useLightactApi.getState().state !== 'connected' || samePath(linkFile(), out)) return;
    await pause(LOOK_MS);
  }
}

/** The panel goes on with the project that counts now, and the copy LightAct saved for this goes, with its bindings. */
async function settle(project: string, copy: string, copyRead: string): Promise<void> {
  if (!samePath(useLightAct.getState().catalog?.project_path ?? '', project)) await readProject(project);
  forgetProject(copy);
  forgetProject(copyRead);
  try { if ((await fs().stat(copy)).exists) await fs().remove(copy); } catch { /* it stays beside the show: a copy, nothing more */ }
}
