import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * UNREAL BRIDGE's and BLENDER BRIDGE's stores are made while their modules load, and those modules import each other
 * through settings.ts. Whichever file of the circle is loaded first, both stores come up: a store that reads something
 * not loaded yet throws here, and would leave the built app's window empty [0.72.0].
 */
describe('the two bridges load from any side', () => {
  beforeEach(() => { vi.resetModules(); });

  const FIRST: [string, () => Promise<unknown>][] = [
    ['unrealStore', () => import('./unrealStore')], ['blenderStore', () => import('./blenderStore')], ['bridgeStore', () => import('./bridgeStore')],
    ['unrealLink', () => import('./unrealLink')], ['blenderLink', () => import('./blenderLink')], ['bridgeLink', () => import('./bridgeLink')],
    ['unrealFeed', () => import('./unrealFeed')], ['blenderFeed', () => import('./blenderFeed')], ['unrealBridge', () => import('./unrealBridge')],
    ['settings', () => import('@/settings/settings')], ['the app store', () => import('@/store/app')], ['showCheckContext', () => import('./showCheckContext')],
  ];
  it.each(FIRST)('%s first', async (_name, load) => {
    await load();
    // one after the other: vitest's own loader waits for ever on two sides of a circle asked for at once
    const { useUnreal } = await import('./unrealStore');
    const { useBlender } = await import('./blenderStore');
    expect([useUnreal.getState().fps, useBlender.getState().fps]).toEqual(['project', 'project']);
  }, 20000);
});
