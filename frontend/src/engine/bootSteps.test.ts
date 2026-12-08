/**
 * The interface reports its start-up steps to the host [0.62.0]: the splash shows each one, and closes when the start
 * screen (or a BACKUP STANDBY's own open) is ready.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useProject } from './projectStore';

type Diag = NonNullable<Window['__STRUKTURE_DIAG__']>;
let diag: Diag & { step: ReturnType<typeof vi.fn>; done: ReturnType<typeof vi.fn> };
let boot: typeof import('./bootSteps');

beforeEach(async () => {
  vi.resetModules();                                          // markBootDone is once per page: a fresh module per test
  diag = { ready: vi.fn(), log: vi.fn(), step: vi.fn(), done: vi.fn() };
  window.__STRUKTURE_DIAG__ = diag;
  boot = await import('./bootSteps');
  useProject.setState({ started: false });
});
afterEach(() => { delete window.__STRUKTURE_DIAG__; });

describe('boot steps', () => {
  it('bootStep tells the host which step is running', () => {
    boot.bootStep('home');
    expect(diag.step).toHaveBeenCalledWith('home');
  });

  it('markBootDone tells the host once, however often it is called', () => {
    boot.markBootDone();
    boot.markBootDone();
    expect(diag.done).toHaveBeenCalledTimes(1);
    expect(boot.useBoot.getState().done).toBe(true);
  });

  it('a project that opens by itself (a BACKUP STANDBY) ends the boot', async () => {
    const { useProject: project } = await import('./projectStore');
    project.setState({ started: false });
    boot.watchAutoOpen();
    expect(diag.done).not.toHaveBeenCalled();
    project.setState({ started: true });
    expect(diag.done).toHaveBeenCalledTimes(1);
  });

  it('an older host without step or done: nothing throws', () => {
    window.__STRUKTURE_DIAG__ = { ready: vi.fn(), log: vi.fn() };
    expect(() => { boot.bootStep('engine'); boot.markBootDone(); }).not.toThrow();
    expect(boot.useBoot.getState().done).toBe(true);
  });
});
