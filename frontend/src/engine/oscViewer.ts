/**
 * Network OSC viewer (Settings › OSC & NETWORK › NETWORK VIEWER).
 *
 * The host runs a small HTTP server on every interface (OscViewerServer.cpp);
 * `oscViewerStore.ts` switches it on and off and, while it runs, this module
 * publishes a snapshot of everything StruKture sends — every active route with
 * its live value and destination, the last transport packet per app, the
 * realtime lanes — a few times a second. A browser on the TouchDesigner /
 * Resolume / Notch machine opens http://<this machine>:<port>/ and copies the
 * addresses from there.
 */
import { invoke, isNative } from '@/bridge/juce';
import { usePrefs } from '@/persist/prefs';
import { useSettings } from '@/settings/settings';
import { useApp } from '@/store/app';
import { E } from './state';
import { now, useTransport } from './clock';
import { activeMappings, destFor, frameIndex, routeArgType, routeSourceMissing, routeSourceMuted, routeValues } from './routing';
import { lastTransportPackets } from './transportOut';
import { currentRtVals, rtGain, RT_LANES } from './realtime';
import { refreshOscViewerStatus, startOscViewer, useOscViewer } from './oscViewerStore';

export { useOscViewer, startOscViewer, stopOscViewer, setOscViewerOn, setOscViewerPort, refreshOscViewerStatus, OSC_VIEWER_DEFAULT_PORT } from './oscViewerStore';
export type { OscViewerStatus } from './oscViewerStore';
export const OSC_VIEWER_PUBLISH_MS = 300;

/** What the page shows: built from the live state, pure enough to test. */
export function viewerSnapshot(): Record<string, unknown> {
  const app = useApp.getState();
  const song = app.songs[app.activeSong];
  const songName = (id: string | null | undefined) => (id ? app.songs.find((s) => s.id === id)?.name || id : 'all');
  // a route whose source is gone sends nothing, so it is not listed as something this machine sends
  const routes = activeMappings().filter((m) => m.on && !routeSourceMissing(m.curve) && !routeSourceMuted(m.curve)).map((m) => {
    const d = m.kind === 'OSC' ? destFor(m.target) : null;
    // type: the OSC tag the value leaves with ('f' float32 / 'i' int32) — '' for MIDI and DMX routes
    return { address: m.addr, value: Math.round((routeValues.get(m.id) ?? 0) * 1000) / 1000, type: m.kind === 'OSC' ? routeArgType(m) : '', kind: m.kind, source: m.src, target: m.target, host: d?.host ?? '', port: d?.port ?? 0, song: songName(m.songId) };
  });
  const transport = [...lastTransportPackets.values()].sort((a, b) => b.at - a.at).map((p) => ({ address: p.address, args: p.args, app: p.app, host: p.host, port: p.port, at: p.at }));
  const set = useSettings.getState().set;
  const realtime: { address: string; value: number; type: 'f'; host: string; port: number }[] = [];
  if (set.natOsc) {
    const d = destFor('');
    const rv = currentRtVals(frameIndex(now()));
    for (const [k] of RT_LANES) realtime.push({ address: `/strukture/realtime/${k}`, value: Math.round(Math.min(1, (rv[k] ?? 0) * rtGain(k)) * 1000) / 1000, type: 'f', host: d?.host ?? '', port: d?.port ?? 0 });
  }
  return {
    app: 'StruKture', machine: useOscViewer.getState().machine, at: Date.now(),
    song: song?.name || '', songId: E.songId, playing: useTransport.getState().playing,
    routes, transport, realtime,
    destinations: set.dests.filter((x) => x.on).map((x) => ({ name: x.name, host: x.host, port: Number(x.port) || 0 })),
  };
}

let timer: ReturnType<typeof setInterval> | null = null;
let publishing = false;

/** Desktop boot: start when the device pref says so and keep the page fed while the server runs. */
export async function bootOscViewer(): Promise<void> {
  if (!isNative() || timer) return;
  await refreshOscViewerStatus();
  if (usePrefs.getState().oscViewerOn) await startOscViewer();
  timer = setInterval(() => {
    if (!useOscViewer.getState().running || publishing) return;
    publishing = true;
    invoke('oscViewerPublish', [JSON.stringify(viewerSnapshot())]).catch(() => undefined).finally(() => { publishing = false; });
  }, OSC_VIEWER_PUBLISH_MS);
  setInterval(() => { if (useOscViewer.getState().running) void refreshOscViewerStatus(); }, 10000);
}
