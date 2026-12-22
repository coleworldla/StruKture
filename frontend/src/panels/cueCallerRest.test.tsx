// @vitest-environment jsdom
/** [0.64.0] CUE CALLER draws ten times a second while the playhead moves, and once a second while it stands still. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const at = vi.hoisted(() => ({ t: 5, rows: 0 }));
vi.mock('@/engine/clock', async (orig) => ({ ...(await orig<typeof import('@/engine/clock')>()), now: () => at.t }));
vi.mock('@/engine/cueCaller', async (orig) => {
  const m = await orig<typeof import('@/engine/cueCaller')>();
  return { ...m, callRows: (...a: Parameters<typeof m.callRows>) => { at.rows++; return m.callRows(...a); } };
});
import { CueCallerCaption } from './CueCaller';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const steps = (n: number, by = 0) => { for (let i = 0; i < n; i++) { at.t += by; act(() => { vi.advanceTimersByTime(100); }); } };
let host: HTMLElement, root: Root;
beforeEach(() => { vi.useFakeTimers(); host = document.createElement('div'); root = createRoot(host); at.t = 5; });
afterEach(() => { act(() => root.unmount()); vi.useRealTimers(); });

it('rests while the playhead stands still and follows it as soon as it moves', () => {
  act(() => root.render(<CueCallerCaption />));
  steps(1);
  at.rows = 0;
  steps(30);
  expect(at.rows).toBe(3);
  at.rows = 0;
  steps(10, 0.1);
  expect(at.rows).toBe(10);
});
