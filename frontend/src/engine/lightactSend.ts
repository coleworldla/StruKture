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
import { basename } from '@/persist/fs';
import { useApp } from '@/store/app';
import { log } from '@/log/log';
import { holdLightactApi, useLightactApi } from './lightactApiStore';
import { samePath } from './lightactExport';
import { batchSongs, forgetProject, readProject, runExportAll, sameShow, songSession, useLightAct, type SendStep } from './lightactStore';
import { caughtUp, copyPathFor, linkBlocked, linkFile, openInOpenLightact, projectName, removeCopy, saveCopy } from './lightactTransfer';
import { TIMELINES_BUSY, timelinesRun } from './lightactTimelinesStore';
import { useTransport } from './clock';
import { inHandWords, projectInHand, takeProject } from './lightactInHand';

const say = (step: SendStep | null, said: { ok: boolean; text: string } | null = null) => useLightAct.setState((s) => ({ send: { step, said }, rev: s.rev + 1 }));

/** Why it cannot be sent now, in words; '' when it can. */
export function sendBlocked(): string {
  const s = useLightAct.getState(), link = useLightactApi.getState();
  const other = projectInHand();
  if (other === 'MATCH TIMECODE') return inHandWords(other);
  if (timelinesRun()) return TIMELINES_BUSY;
  const reads = s.catalog?.project_path;
  if (!reads) return 'Choose the saved project of the show first.';
  const down = linkBlocked();
  if (down) return down;
  if (!sameShow(linkFile(link), reads)) return `LightAct has another project open: ${projectName(link.project!.path)}. This panel reads ${projectName(reads)}.`;
  if (!batchSongs(s).length) return 'No song is ready yet: tick one whose bindings are ready.';
  if (useTransport.getState().playing) return 'Stop StruKture first: the picture stops while LightAct opens the new project.';
  return '';
}

/** LightAct has this project open now: OPEN COPY IN LIGHTACT would start a second LightAct on it. */
export function openAlready(path: string | undefined, link = useLightactApi.getState()): boolean {
  return !!path && link.state === 'connected' && samePath(linkFile(link), path);
}

const OTHER_SHOW = 'Another show was opened in StruKture meanwhile. Nothing more was sent to LightAct.';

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
  const release = holdLightactApi(), done = takeProject('SEND TO OPEN LIGHTACT');
  const reads = useLightAct.getState().catalog!.project_path!, project = useLightactApi.getState().project!.path;
  const songs = batchSongs().map((x) => x.id);
  /** another show was opened in StruKture: its songs have nothing to do with this */
  const left = () => !useApp.getState().songs.some((s) => songs.includes(s.id));
  const copy = copyPathFor(project);
  let now = reads;                                  // the project the panel is on when this ends
  let copyRead = copy;                              // ... and the copy as the helper names it
  const finish = async () => { if (!left()) await settle(now, copy, copyRead); };
  try {
    say('saving');
    await saveCopy(project, copy);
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
    await openInOpenLightact({ project, copy, out, byHand: 'OPEN COPY IN LIGHTACT opens it, or open it there yourself.', stillWanted: () => { if (left()) throw new Error(OTHER_SHOW); } });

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
  } finally { done(); release(); }
}

/** The panel goes on with the project that counts now, and the copy LightAct saved for this goes, with its bindings. */
async function settle(project: string, copy: string, copyRead: string): Promise<void> {
  if (!samePath(useLightAct.getState().catalog?.project_path ?? '', project)) await readProject(project);
  forgetProject(copy);
  forgetProject(copyRead);
  await removeCopy(copy);
}
