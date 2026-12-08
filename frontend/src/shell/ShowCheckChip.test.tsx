/** SHOW CHECK's chip in the top bar [0.39.0]: each verdict's text, tone, label and help; the click; no commit without a change. */
import { act, Profiler } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ShowCheckChip } from './ShowCheckChip';
import { CHECKING_CHIP, publishShowReport, useShowCheck, type ShowChip } from '@/engine/showCheckStore';
import { auditHoverHelp } from './hoverHelpContent';

const calls = vi.hoisted(() => ({ show: [] as unknown[], run: [] as unknown[] }));
vi.mock('@/engine/mcpView', () => ({ showInApp: async (t: unknown) => { calls.show.push(t); return { opened: [], focused: [], notes: [] }; } }));
vi.mock('@/engine/showCheck', () => ({ runShowCheck: async (r: unknown) => { calls.run.push(r); return null; } }));

let host: HTMLDivElement;
let root: Root;

const chipEl = () => host.querySelector<HTMLButtonElement>('.scchip');
const ok: ShowChip = { verdict: 'OK', problems: 0, warnings: 0, acknowledged: 0, notChecked: 0, top: [] };
const warn: ShowChip = { verdict: 'NEEDS ATTENTION', problems: 0, warnings: 2, acknowledged: 1, notChecked: 0, top: ['TEMPO is at ×1.04, not ×1.00', 'MIDI learn is waiting on TEMPO'] };
const bad: ShowChip = { verdict: 'NOT READY', problems: 1, warnings: 2, acknowledged: 0, notChecked: 2, top: ['LOOP is on — the song repeats 0:10–0:20', 'TEMPO is at ×1.04, not ×1.00', 'MIDI learn is waiting on TEMPO'] };

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  calls.show = []; calls.run = [];
  useShowCheck.setState({ report: null, chip: null, running: false, acks: {}, reportRev: 0, rev: 0 });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount()); host.remove();
  useShowCheck.setState({ report: null, chip: null, running: false, acks: {}, reportRev: 0, rev: 0 });
  vi.unstubAllGlobals();
});

describe('SHOW CHECK chip', () => {
  it('is not there without a project', () => {
    act(() => root.render(<ShowCheckChip />));
    expect(chipEl()).toBeNull();
    expect(host.innerHTML).toBe('');
  });

  it('reads CHECKING… before the first run of a show', () => {
    act(() => { publishShowReport(null, CHECKING_CHIP); root.render(<ShowCheckChip />); });
    const el = chipEl()!;
    expect(el.className).toBe('scchip idle');
    expect(el.textContent).toBe('SHOW · CHECKING…');
    expect(el.type).toBe('button');
    expect(el.getAttribute('aria-label')).toBe('Show check: checking — open SHOW CHECK');
    expect(el.dataset.help).toBe('SHOW CHECK is looking at the show for the first time. Click: open SHOW CHECK.');
    expect(auditHoverHelp(host)).toEqual([]);
  });

  it('OK, NEEDS ATTENTION and NOT READY: tone, text, label and help built from the chip alone', () => {
    act(() => { publishShowReport(null, ok); root.render(<ShowCheckChip />); });
    expect(chipEl()!.className).toBe('scchip ok');
    expect(chipEl()!.textContent).toBe('SHOW · OK');
    expect(chipEl()!.getAttribute('aria-label')).toBe('Show check: OK — open SHOW CHECK');
    expect(chipEl()!.dataset.help).toBe('SHOW · OK — nothing that this show uses needs you. StruKture checks again every 30 s and after every fix. Click: open SHOW CHECK.');
    expect(auditHoverHelp(host)).toEqual([]);

    act(() => { publishShowReport(null, { ...ok, notChecked: 2, acknowledged: 1 }); });
    expect(chipEl()!.dataset.help).toBe('SHOW · OK — nothing that this show uses needs you. StruKture checks again every 30 s and after every fix; 2 checks could not run; 1 warning acknowledged for tonight. Click: open SHOW CHECK.');

    act(() => { publishShowReport(null, warn); });
    expect(chipEl()!.className).toBe('scchip warn');
    expect(chipEl()!.textContent).toBe('SHOW · NEEDS ATTENTION · 2');
    expect(chipEl()!.getAttribute('aria-label')).toBe('Show check: NEEDS ATTENTION, 2 warnings — open SHOW CHECK');
    expect(chipEl()!.dataset.help).toBe('NEEDS ATTENTION — 2 warnings: TEMPO is at ×1.04, not ×1.00 · MIDI learn is waiting on TEMPO. The show runs, but something may not go out the way you built it; 1 warning acknowledged for tonight. Click: open SHOW CHECK — each finding has its fix.');
    expect(auditHoverHelp(host)).toEqual([]);

    act(() => { publishShowReport(null, bad); });
    expect(chipEl()!.className).toBe('scchip bad');
    expect(chipEl()!.textContent).toBe('SHOW · NOT READY · 1');
    expect(chipEl()!.getAttribute('aria-label')).toBe('Show check: NOT READY, 1 problem, 2 warnings — open SHOW CHECK');
    expect(chipEl()!.dataset.help).toBe('NOT READY — 1 problem, 2 warnings: LOOP is on — the song repeats 0:10–0:20 · TEMPO is at ×1.04, not ×1.00 · MIDI learn is waiting on TEMPO. Something goes wrong on stage if you start now; 2 checks could not run. Click: open SHOW CHECK — each finding has its fix one click away.');
    expect(auditHoverHelp(host)).toEqual([]);

    // more counted than the chip names: the rest are counted
    act(() => { publishShowReport(null, { ...bad, problems: 3, warnings: 2 }); });
    expect(chipEl()!.textContent).toBe('SHOW · NOT READY · 3');
    expect(chipEl()!.dataset.help).toContain('MIDI learn is waiting on TEMPO · and 2 more. Something goes wrong');
  });

  it('announces a verdict change, not a count change', () => {
    act(() => { publishShowReport(null, ok); root.render(<ShowCheckChip />); });
    const live = host.querySelector('[aria-live="polite"]')!;
    expect(live.textContent).toBe('Show check: OK');
    act(() => { publishShowReport(null, warn); });
    expect(live.textContent).toBe('Show check: NEEDS ATTENTION');
    act(() => { publishShowReport(null, { ...warn, warnings: 3 }); });
    expect(live.textContent).toBe('Show check: NEEDS ATTENTION');
  });

  it('pulses its dot once when the verdict gets worse — not when it gets better, not for the first verdict of a show', () => {
    act(() => { publishShowReport(null, CHECKING_CHIP); root.render(<ShowCheckChip />); });
    act(() => { publishShowReport(null, bad); });
    expect(host.querySelector('.scdot')!.classList.contains('pulse')).toBe(false);
    act(() => { publishShowReport(null, ok); });
    const calm = host.querySelector('.scdot')!;
    expect(calm.classList.contains('pulse')).toBe(false);
    act(() => { publishShowReport(null, warn); });
    const first = host.querySelector('.scdot')!;
    expect(first.classList.contains('pulse')).toBe(true);
    expect(first).not.toBe(calm);                                            // a new element: the animation runs again
    act(() => { publishShowReport(null, { ...warn, warnings: 3 }); });
    expect(host.querySelector('.scdot')).toBe(first);                        // same verdict: no new pulse
    act(() => { publishShowReport(null, bad); });
    expect(host.querySelector('.scdot')).not.toBe(first);
  });

  it('click: opens SHOW CHECK and checks again', async () => {
    act(() => { publishShowReport(null, warn); root.render(<ShowCheckChip />); });
    await act(async () => { chipEl()!.click(); await vi.dynamicImportSettled(); });
    expect(calls.show).toEqual([{ panel: 'showcheck' }]);
    expect(calls.run).toEqual([{ reason: 'chip' }]);
  });

  it('a re-check that finds the same commits nothing', () => {
    const commits = vi.fn();
    act(() => { publishShowReport(null, warn); root.render(<Profiler id="chip" onRender={commits}><ShowCheckChip /></Profiler>); });
    commits.mockClear();
    act(() => { for (let i = 0; i < 3; i++) publishShowReport(null, { ...warn, top: [...warn.top] }); });
    expect(useShowCheck.getState().reportRev).toBe(4);
    expect(commits).not.toHaveBeenCalled();
    act(() => { publishShowReport(null, bad); });
    expect(commits).toHaveBeenCalledTimes(1);
  });
});
