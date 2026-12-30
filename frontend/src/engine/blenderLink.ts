/**
 * BLENDER BRIDGE [0.72.0] — the native glue and the one status poller: bridgeLink.ts, made for Blender.
 */
import { BLENDER } from './bridgeProduct';
import { makeBridgeLink, type BridgeLinkState } from './bridgeLink';

export type BlenderLinkState = BridgeLinkState;
/** the whole link, for the store (bridgeStore.ts) */
export const blenderLink = makeBridgeLink(BLENDER, () => import('./blenderFeed').then((m) => ({ startFeed: m.startBlenderFeed })));
export const {
  use: useBlenderLink, refreshStatus: refreshBlenderStatus, clockDrift: blenderClockDrift, refreshInterfaces: refreshBlenderInterfaces, setLiveNative: setBlenderLiveNative,
  clearLockouts: clearBlenderLockouts, resetForTest: resetBlenderLinkForTest,
} = blenderLink;
