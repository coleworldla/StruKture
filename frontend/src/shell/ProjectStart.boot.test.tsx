/**
 * The start screen ends the boot [0.62.0]: once it has looked for projects the host closes the splash — even when the
 * look fails, so a broken home folder never leaves the splash up.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectStart } from './ProjectStart';
import { useProject } from '@/engine/projectStore';

vi.mock('@/engine/project', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/engine/project')>()),
  listProjects: async () => { throw new Error('the projects folder cannot be read'); },
}));

let host: HTMLDivElement, root: Root;
const diag = { ready: vi.fn(), log: vi.fn(), step: vi.fn(), done: vi.fn() };
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  window.__STRUKTURE_DIAG__ = diag;
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(() => { act(() => { root.unmount(); }); host.remove(); delete window.__STRUKTURE_DIAG__; vi.unstubAllGlobals(); });

describe('the start screen and the boot', () => {
  it('calls done once after looking for projects, even when listing them fails', async () => {
    useProject.setState({ booted: true, started: false });
    await act(async () => { root.render(<ProjectStart />); });
    for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(diag.step).toHaveBeenCalledWith('projects');
    expect(diag.done).toHaveBeenCalledTimes(1);
  });
});
