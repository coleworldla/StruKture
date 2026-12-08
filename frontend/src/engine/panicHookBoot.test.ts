/**
 * 0.23.1 W7 — a boot-order hazard. routing.ts installs PANIC's "send zeros" step at module load
 * (setPanicHook(sendZeros)), assigning perform.ts's hook. With a `let` hook, an import order that enters the
 * cycle at perform.ts runs routing.ts's body while perform.ts's `let` is still in its temporal dead zone, and the
 * app throws a ReferenceError at boot. The hook is a `var` now, as state.ts keeps its listeners.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => { vi.resetModules(); });

describe('W7: perform.ts first in the import order', () => {
  it('importing engine/perform, then engine/routing, throws nothing, and PANIC runs the zeros step routing installed', async () => {
    vi.resetModules();
    const perform = await import('@/engine/perform');
    await expect(import('@/engine/routing')).resolves.toBeDefined();
    const routing = await import('@/engine/routing');
    routing.oscMonitor.length = 0;
    perform.panic();
    expect(routing.oscMonitor).toContain('PANIC · all outputs 0');
  });

  it('routing first (the shipped order): the same', async () => {
    vi.resetModules();
    const routing = await import('@/engine/routing');
    const perform = await import('@/engine/perform');
    routing.oscMonitor.length = 0;
    perform.panic();
    expect(routing.oscMonitor).toContain('PANIC · all outputs 0');
  });
});
