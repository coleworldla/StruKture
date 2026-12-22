/** Guard [0.64.0]: a part of the interface that fails while it draws takes nothing else with it, and comes back by itself. */
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Guard } from './Guard';
import { Workspace } from '@/dock/Workspace';
import { PANELS } from '@/panels/registry';
import { useApp } from '@/store/app';
import { clearLog, logEntries } from '@/log/log';

let host: HTMLDivElement, root: Root;
let broken = true;
const Part = ({ name = 'part' }: { name?: string }) => { if (broken) throw new Error('no such lane'); return <i>{name}</i>; };
const failures = () => logEntries().filter((e) => e.src === 'interface');
const text = () => host.textContent ?? '';

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  broken = true;
  clearLog();
  host = document.createElement('div'); document.body.append(host); root = createRoot(host, { onCaughtError: () => {} });
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('a part that fails while it draws', () => {
  it('leaves everything beside it as it was: nothing unmounts, so the engine runs on', () => {
    const stopped = vi.fn();
    const App = () => { useEffect(() => stopped, []); return <><b>transport</b><Guard name="ROUTING"><Part /></Guard></>; };
    act(() => root.render(<App />));
    expect(text()).toContain('transport');
    expect(text()).toContain('ROUTING');
    expect(text()).toContain('no such lane');
    expect(stopped).not.toHaveBeenCalled();
    expect(failures()).toHaveLength(1);
    expect(failures()[0]).toMatchObject({ level: 'error', msg: 'ROUTING could not be drawn: no such lane — the show runs on, and it is drawn again by itself' });
  });

  it('is drawn again a second later, and says so', () => {
    act(() => root.render(<Guard name="ROUTING"><Part /></Guard>));
    broken = false;
    act(() => vi.advanceTimersByTime(1000));
    expect(text()).toBe('part');
    expect(failures().map((e) => e.msg)[1]).toBe('ROUTING is drawn again');
  });

  it('keeps being tried, further apart, with one LOG line however long it lasts', () => {
    let drawn = 0;
    const Count = () => { drawn++; return <Part />; };
    act(() => root.render(<Guard name="ROUTING"><Count /></Guard>));
    act(() => vi.advanceTimersByTime(1000));
    act(() => vi.advanceTimersByTime(5000));
    const before = drawn;
    act(() => vi.advanceTimersByTime(29_000));
    expect(drawn).toBe(before);
    act(() => vi.advanceTimersByTime(1000));
    expect(drawn).toBeGreaterThan(before);
    act(() => vi.advanceTimersByTime(600_000));
    expect(failures()).toHaveLength(1);
    broken = false;
    act(() => vi.advanceTimersByTime(30_000));
    expect(text()).toBe('part');
  });

  it('DRAW AGAIN tries at once', () => {
    act(() => root.render(<Guard name="ROUTING"><Part /></Guard>));
    broken = false;
    const button = host.querySelector<HTMLElement>('[role="button"]')!;
    expect(button.dataset.help).toBeTruthy();
    act(() => button.click());
    expect(text()).toBe('part');
  });

  it('a menu leaves nothing on the screen', () => {
    act(() => root.render(<><b>rest</b><Guard name="a menu" quiet><Part /></Guard></>));
    expect(text()).toBe('rest');
    expect(failures()).toHaveLength(1);
  });

  it('a guard taken off the screen tries no more', () => {
    act(() => root.render(<Guard name="ROUTING"><Part /></Guard>));
    act(() => root.render(<b>closed</b>));
    act(() => vi.advanceTimersByTime(60_000));
    expect(text()).toBe('closed');
    expect(failures()).toHaveLength(1);
  });
});

it('one broken panel in the workspace: its frame stays, and the panels beside it', () => {
  vi.spyOn(PANELS.cuesheet, 'body').mockReturnValue(<Part />);
  vi.spyOn(PANELS.perform, 'body').mockReturnValue(<i>stage view</i>);
  vi.spyOn(PANELS.cuesheet, 'extras' as never).mockReturnValue(<Part /> as never);
  const dock = useApp.getState().dock;
  useApp.setState({ ready: true, dock: { ...dock, maxPanel: null, floats: {}, layout: { t: 's', d: 'row', sz: [50, 50], ch: [{ t: 'p', p: 'cuesheet' }, { t: 'p', p: 'perform' }] } } });
  act(() => root.render(<Workspace />));
  expect(host.querySelector('[data-panel-key="cuesheet"]')!.textContent).toContain('no such lane');
  expect(host.querySelector('[data-panel-key="cuesheet"] .close')).not.toBeNull();
  expect(host.querySelector('[data-panel-key="perform"]')!.textContent).toContain('stage view');
});
