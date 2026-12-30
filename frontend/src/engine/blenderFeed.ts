/**
 * BLENDER BRIDGE [0.72.0] — the pusher of the transport, the lanes and the moods to Blender: bridgeFeed.ts, made for it.
 */
import { BLENDER } from './bridgeProduct';
import { makeBridgeFeed } from './bridgeFeed';

export const { transportState: blenderTransportState, startFeed: startBlenderFeed, flushFeed: flushBlenderFeed } = makeBridgeFeed(BLENDER);
