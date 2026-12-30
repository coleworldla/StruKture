/**
 * UNREAL BRIDGE [0.41.0] — the native glue and the one status poller: bridgeLink.ts, made for Unreal.
 */
import { UNREAL } from './bridgeProduct';
import { makeBridgeLink, type BridgeLinkState } from './bridgeLink';

export type UnrealLinkState = BridgeLinkState;
/** the whole link, for the store (bridgeStore.ts) */
export const unrealLink = makeBridgeLink(UNREAL, () => import('./unrealFeed').then((m) => ({ startFeed: m.startUnrealFeed })));
export const {
  use: useUnrealLink, schedulePoll: scheduleUnrealPoll, refreshStatus: refreshUnrealStatus, clockDrift: unrealClockDrift, startBridge: startUnrealBridge,
  stopBridge: stopUnrealBridge, refreshInterfaces: refreshUnrealInterfaces, setLiveNative: setUnrealLiveNative, setInfo: setUnrealInfo, offerAudio: offerUnrealAudio,
  currentOffers: unrealOffers, request: unrealRequest, waitRequest: waitUnrealRequest, takeWithMeta: takeUnrealWithMeta, take: takeUnreal, newToken: newUnrealToken,
  setToken: setUnrealToken, clearLockouts: clearUnrealLockouts, resetForTest: resetUnrealLinkForTest,
} = unrealLink;
