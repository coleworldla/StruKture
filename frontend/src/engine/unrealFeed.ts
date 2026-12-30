/**
 * UNREAL BRIDGE [0.41.0] — the pusher of the transport, the lanes and the moods to Unreal: bridgeFeed.ts, made for it.
 */
import { UNREAL } from './bridgeProduct';
import { makeBridgeFeed } from './bridgeFeed';

export { CLOCK_MAP_MS, LANES_BIG_BYTES, LANES_BIG_GAP_MS, LANES_DEBOUNCE_MS, MOODS_DEBOUNCE_MS, TRANSPORT_TICK_MS, type TransportCause } from './bridgeFeed';
export const { transportState: unrealTransportState, startFeed: startUnrealFeed, flushFeed: flushUnrealFeed } = makeBridgeFeed(UNREAL);
