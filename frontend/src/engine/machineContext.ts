/**
 * SHOW CHECK's machine slice [0.40.0] — this computer's readings for the context: machine health's window (the page's
 * pauses, the engine's answer times, the capture's gaps, the loads), the heavy jobs StruKture itself runs now and the
 * OSC send interval. Only showCheckContext.ts imports it, by import(); it imports every
 * module inside the function, and only reads.
 */
import type { ShowCtx } from './showChecks/types';

export async function readMachineSlice(c: ShowCtx): Promise<void> {
  const [mh, { useApp }, { useLyrics }, { useStemEngine }, { useEssentia }, { useImport }, { heavyJobs }] = await Promise.all([
    import('./machineHealth'), import('@/store/app'), import('./lyrics'), import('./stemEngine'), import('./essentia'), import('./importQueue'), import('./showChecks/machine'),
  ]);
  const songs = useApp.getState().songs;
  const Es = useEssentia.getState();
  const batch = !!Es.batch?.running;
  const job = Es.job?.state === 'running' ? Es.job : null;
  // ANALYZE ALL analyses one song after another: the set list is the job then, not the song it is on
  const essSong = !batch && job ? songs.find((s) => s.id === job.songId)?.name ?? '' : '';
  c.machine = {
    ...mh.machineWindow(c.perf),
    heavy: heavyJobs({
      stems: songs.filter((s) => s.jobs?.stems === 'RUNNING…').map((s) => s.name),
      lyrics: useLyrics.getState().busy,
      stemEngine: useStemEngine.getState().state === 'installing',
      essBatch: batch, essSong,
      importing: useImport.getState().running,
    }),
    sendIntervalMs: c.S.oscMs || 66,
  };
}
