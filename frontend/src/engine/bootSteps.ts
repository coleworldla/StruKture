/**
 * Start-up steps [0.62.0]: the interface tells the host which step it is on (the splash shows it, and offers RELOAD
 * when one is slow) and when it is ready — the start screen has looked for projects, or a BACKUP STANDBY opened its
 * show by itself. An older host has no `step`/`done`: the calls do nothing there.
 *
 * Imports stay to zustand and the project store: a wider import here once blanked the built UI (a TDZ through an
 * import cycle), and this module is imported from the boot path.
 */
import { create } from 'zustand';
import { useProject } from '@/engine/projectStore';

export type FrontBootStep = 'engine' | 'home' | 'projects';

export const useBoot = create<{ done: boolean }>(() => ({ done: false }));

export function bootStep(id: FrontBootStep): void {
  try { window.__STRUKTURE_DIAG__?.step?.(id); } catch { /* the host is going away */ }
}

/** The interface is ready: once per page. */
export function markBootDone(): void {
  if (useBoot.getState().done) return;
  useBoot.setState({ done: true });
  try { window.__STRUKTURE_DIAG__?.done?.(); } catch { /* the host is going away */ }
}

/** A project that opens by itself (a BACKUP STANDBY's copy of the LIVE show) ends the boot too. */
export function watchAutoOpen(): void {
  if (useProject.getState().started) { markBootDone(); return; }
  const stop = useProject.subscribe((s) => { if (s.started) { stop(); markBootDone(); } });
}
