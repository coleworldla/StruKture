/** [0.64.0] Closing the window: the page saves, then tells the host whether anything is still unsaved. */
import { beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ calls: [] as unknown[][], result: { dirty: false, name: 'Northline Tour' } as { dirty: boolean; name: string; error?: string }, onCommand: null as ((p: unknown) => void) | null }));
vi.mock('./juce', async (orig) => ({
  ...(await orig<typeof import('./juce')>()),
  invoke: (name: string, args: unknown[]) => { h.calls.push([name, ...args]); return Promise.resolve(null); },
  onNativeEvent: (_: string, fn: (p: unknown) => void) => { h.onCommand = fn; return () => {}; },
}));
vi.mock('@/engine/project', async (orig) => ({ ...(await orig<typeof import('@/engine/project')>()), prepareToQuit: () => Promise.resolve(h.result) }));
import { installNativeCommands } from './commands';

beforeEach(() => { h.calls.length = 0; installNativeCommands(); });
const quit = async (token: number) => { h.onCommand!({ command: 'app.quit', token }); await new Promise((r) => setTimeout(r)); return h.calls; };

it('says it is saving at once, then that all is saved', async () => {
  h.result = { dirty: false, name: 'Northline Tour' };
  expect(await quit(7)).toEqual([['appQuitAnswer', 7, 'working', {}], ['appQuitAnswer', 7, 'clean', {}]]);
});
it('names the show and the reason when work is still unsaved', async () => {
  h.result = { dirty: true, name: 'Northline Tour', error: 'the disk is full' };
  expect((await quit(8)).at(-1)).toEqual(['appQuitAnswer', 8, 'dirty', { name: 'Northline Tour', error: 'the disk is full' }]);
});
it('a song record that could not be written counts as unsaved', async () => {
  h.result = { dirty: false, name: 'Northline Tour', error: 'access denied' };
  expect((await quit(9)).at(-1)?.[2]).toBe('dirty');
});
