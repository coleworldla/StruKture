/**
 * TOUCHDESIGNER BRIDGE [0.63.1] — does StruKture send the timecode the Strukture Timeline reads?
 *
 * TIMECODE OUT is saved with each project, and a new project starts with every output off. A component reading
 * Art-Net (or LTC / MTC through its Timecode OP) then waited LOST, and SHOW CHECK said nothing: td-not-locked only
 * speaks while StruKture sends timecode. SHOW CHECK's td-no-timecode and the panel's title bar both ask here, and
 * TURN ON ART-NET TC OUT (the panel's button, SHOW CHECK's fix) switches Art-Net timecode out on.
 *
 * The decisions are pure and live beside SHOW CHECK's registry (showChecks/tdTimecodeGap.ts, re-exported here); the
 * action loads the stores it writes when it runs.
 */
import { hostProblem } from './oscHost';

export { tdTcSent, tdTimecodeGap, type TdClockElsewhere, type TdTcSent, type TdTimecodeGap } from './showChecks/tdTimecodeGap';

/** The Art-Net port TouchDesigner (and the component) listen on, and StruKture's TIMECODE OUT default. */
export const TD_ARTNET_PORT = '6454';

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const isLoopback = (h: string) => /^(localhost|127(\.\d{1,3}){3}|::1)$/i.test(h);
/** a broadcast address (x.y.z.255, 255.255.255.255): it reaches TouchDesigner on that network as well as the rest */
const isBroadcast = (h: string) => hostProblem(h) === '' && IPV4.test(h) && h.endsWith('.255');

/**
 * Where Art-Net timecode should go for TouchDesigner at `tdHost`, when StruKture does not send it yet: a broadcast
 * address already set stays (the show network's: TouchDesigner hears it too); otherwise TouchDesigner's own address —
 * 127.0.0.1 on this computer. Art-Net goes to an IP address, never a name (a name the network cannot look up would be
 * looked up again on every packet, on the timecode thread): a TouchDesigner host that is a name is a refusal, `why`.
 */
export function tdArtnetHost(current: string, tdHost: string): { host: string } | { why: string } {
  const cur = (current ?? '').trim();
  const td = (tdHost ?? '').trim();
  if (isBroadcast(cur)) return { host: cur };
  if (!td || isLoopback(td)) return { host: '127.0.0.1' };
  if (IPV4.test(td) && hostProblem(td) === '') return { host: td };
  return { why: `TouchDesigner is at ${td}, and Art-Net timecode goes to an IP address — type that computer's in Settings › TIMECODE › ART-NET TIMECODE OUT` };
}

const portOk = (p: string) => /^\d{1,5}$/.test((p ?? '').trim()) && Number(p) >= 1 && Number(p) <= 65535;

/**
 * TURN ON ART-NET TC OUT. ART-NET OUT already on to an address: only the show clock is missing, so only that starts —
 * where Art-Net goes is someone's choice (a follower on this computer, say). Otherwise Art-Net timecode out goes on, to
 * tdArtnetHost's address, on port 6454 when the address changes (the port kept when it does not), with the show clock
 * switched on when no Generator runs (ensureShowClock, the TIMECODE panel's own switch).
 *
 * true = it changed something; false = it already sends; a string = why it cannot, before anything is changed: a
 * TouchDesigner host that is a name, or every engine slot an input that is switched on (nothing can generate). Writes
 * one LOG line (TOUCHDESIGNER); the settings are the project's, so the project saves them.
 */
export async function sendArtnetTimecodeToTd(): Promise<boolean | string> {
  const [{ useSettings }, tc, { useTouchDesigner }, { log }] = await Promise.all([import('@/settings/settings'), import('./timecode'), import('./tdStore'), import('@/log/log')]);
  const refuse = (why: string) => { log('warn', 'touchdesigner', `TURN ON ART-NET TC OUT — ${why}`); return why; };
  const st = useSettings.getState();
  const S = st.set;
  const genBefore = tc.outputEngineIndex();
  const hostOk = hostProblem(S.anHost) === '';
  if (S.anTcOut && hostOk && genBefore >= 0) return false;
  // a Generator to send from: one switched off comes back on, else a slot that is off becomes one (ensureShowClock)
  if (genBefore < 0 && !tc.useTimecode.getState().engines.slice(0, tc.TC_ENGINE_COUNT).some((en) => !en.on)) {
    return refuse('every timecode engine is an input that is switched on — remove one in TIMECODE so the show clock can run');
  }
  let host = S.anHost;
  let port = portOk(S.anPort) ? S.anPort.trim() : TD_ARTNET_PORT;
  if (!S.anTcOut || !hostOk) {
    const to = tdArtnetHost(S.anHost, useTouchDesigner.getState().host);
    if ('why' in to) return refuse(to.why);
    if (to.host !== S.anHost.trim()) port = TD_ARTNET_PORT;
    host = to.host;
    if (host !== S.anHost) st.update('anHost', host, 'Art-Net TC host');
    if (port !== S.anPort) st.update('anPort', port, 'Art-Net TC port');
    if (!S.anTcOut) st.update('anTcOut', true, 'Art-Net TC out');
  }
  const gen = genBefore >= 0 ? genBefore : tc.ensureShowClock();
  // a configure on its way would swallow this one, and the native host would keep the old outputs
  await tc.syncNativeSettled();
  log('info', 'touchdesigner', `TURN ON ART-NET TC OUT — Art-Net timecode out to ${host}:${port}, ENG ${gen + 1} generating`);
  return true;
}
