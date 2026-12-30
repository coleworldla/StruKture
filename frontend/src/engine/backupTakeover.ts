/**
 * BACKUP STRUKTURE [0.43.0] — the outputs' role steps (§2.12): at a promotion the routing stream restarts at once, the
 * handover's fire floor keeps gates and cues the old LIVE computer already sent from going out twice, standing
 * OVERRIDEs are re-sent once and Resolume arms with ADOPT; at a demotion every note this computer sounded is released
 * (its note-offs pass the held port) and Resolume, Notch and Unreal stand down to wishes.
 *
 * The host's gate is already open (or held) when these run: they only make the page's side match. No step waits on a
 * program — Resolume, Notch and Unreal are asked and left to answer — so the steps after them (the audio coming up) are
 * never late for them. BACKUP switched off (`off`) restarts the stream and re-sends the OVERRIDEs as a promotion does,
 * and asks nothing of the programs: there is no LIVE computer whose wishes to take.
 */
import { clearLogOnce, log, logOnce } from '@/log/log';
import { registerRoleStep, type RoleChange } from './backupHooks';
import { resetRoutingStream } from './routing';
import { setGateFireFloor } from './gateEdges';
import { setCueFloor } from './transportOut';
import { resendStandingOverrides } from './gateRuntime';
import { allNotesOff } from './noteOut';
import { connectResolumeTimeline, setResolumeLive, standDownResolume, useResolumeTimeline } from './resolumeTimeline';
import { startNotchLive } from './notchStore';
import { refreshUnrealStatus, setUnrealLiveNative, useUnrealLink } from './unrealLink';
import { refreshBlenderStatus, setBlenderLiveNative, useBlenderLink } from './blenderLink';
import { forgetMirroredLiveState, mirroredLiveState } from './backupLive';
import type { BackupLiveState } from './backupProtocol';

/** a takeover waits this long for the read-only Arena connection before it arms Resolume */
export const RESOLUME_ADOPT_WAIT_MS = 5000;

const why = (e: unknown) => (e instanceof Error ? e.message : String(e));
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * The LIVE computer had Resolume LIVE on: arm here with ADOPT once Arena is read here (connected and its composition in),
 * so Arena's playing clips are taken over as they play — nothing launched again.
 */
async function adoptResolume(wish: BackupLiveState): Promise<void> {
  let s = useResolumeTimeline.getState();
  const a = wish.arena;
  if (!s.status?.connected && !s.busy && !s.status?.connecting && a?.connected && a.host) void connectResolumeTimeline(a.host, a.port);
  const until = performance.now() + RESOLUME_ADOPT_WAIT_MS;
  for (;;) {
    s = useResolumeTimeline.getState();
    if (s.status?.connected && s.catalog && !s.busy) break;
    if (performance.now() >= until) break;
    await sleep(100);
  }
  const ok = await setResolumeLive(true, { adopt: true });
  if (!ok && !useResolumeTimeline.getState().live) log('warn', 'resolume', 'TAKE OVER — Resolume LIVE did not come on here: switch LIVE on in RESOLUME TIMELINE (Arena plays on as it was)');
}

/** Register the routing, gates, cues, overrides, resolume, notch, blender, unreal and midi-off steps. Returns the unregister. */
export function startBackupTakeover(): () => void {
  const offs = [
    // promote: the outputs the STANDBY held come back on the next frame, not after the send interval
    registerRoleStep('routing', (c: RoleChange) => {
      if (c.role === 'standby') return;
      resetRoutingStream();
      clearLogOnce('standby-learn');
    }),
    // a handover's fire floor (only a handover carries one; any other promotion clears what an older one left)
    registerRoleStep('gates', (c: RoleChange) => { if (c.role !== 'standby') setGateFireFloor(c.role === 'live' && c.fireFloor ? c.fireFloor : null); }),
    registerRoleStep('cues', (c: RoleChange) => { if (c.role !== 'standby') setCueFloor(c.role === 'live' && c.fireFloor ? c.fireFloor : null); }),
    registerRoleStep('overrides', (c: RoleChange) => { if (c.role !== 'standby') resendStandingOverrides(); }),
    registerRoleStep('resolume', (c: RoleChange) => {
      if (c.role === 'standby') { standDownResolume(); return; }
      const wish = c.role === 'live' ? mirroredLiveState() : null;
      if (wish?.resolumeLive && !useResolumeTimeline.getState().live) void adoptResolume(wish).catch((e) => log('warn', 'resolume', `TAKE OVER — Resolume LIVE did not come on here (${why(e)})`));
    }),
    registerRoleStep('notch', (c: RoleChange) => {
      // a demotion: the host turned TEST LIVE off; the store keeps the wish and its line says held
      if (c.role !== 'live' || !mirroredLiveState()?.notchLive) return;
      void startNotchLive().catch((e) => logOnce('warn', 'notch', 'takeover-notch', `TAKE OVER — Notch TEST LIVE did not come on here (${why(e)})`));
    }),
    registerRoleStep('blender', (c: RoleChange) => {
      if (c.role === 'standby') { void refreshBlenderStatus(); return; }
      if (c.role !== 'live' || !mirroredLiveState()?.blenderLive || useBlenderLink.getState().status?.live) return;
      void setBlenderLiveNative(true, 'operator').catch((e) => logOnce('warn', 'blender', 'takeover-blender', `TAKE OVER — Blender TEST LIVE did not come on here (${why(e)})`));
    }),
    registerRoleStep('unreal', (c: RoleChange) => {
      if (c.role === 'standby') { void refreshUnrealStatus(); return; }
      const wish = c.role === 'live' ? mirroredLiveState() : null;
      // the last of this part's promote steps: what the STANDBY kept of the other computer's live state is history now
      forgetMirroredLiveState();
      if (!wish?.unrealLive || useUnrealLink.getState().status?.live) return;
      void setUnrealLiveNative(true, 'operator').catch((e) => logOnce('warn', 'unreal', 'takeover-unreal', `TAKE OVER — Unreal TEST LIVE did not come on here (${why(e)})`));
    }),
    // demote: every note this computer sounded goes off (its offs pass the held port), no CC 123 on a shared port
    registerRoleStep('midi-off', (c: RoleChange) => { if (c.role === 'standby') allNotesOff({ cc123: false }); }),
  ];
  return () => { for (const off of offs) off(); };
}
