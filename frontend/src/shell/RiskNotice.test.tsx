/**
 * USE AT YOUR OWN RISK [0.62.0]: shown once on each computer, after start-up, until I UNDERSTAND. It is this computer's
 * (prefs), never the show's; Esc and a click beside it do not close it; STRUKTURE_ACCEPT_NOTICE=1 (acceptNotice) skips it.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RiskNotice } from './RiskNotice';
import { useBoot } from '@/engine/bootSteps';
import { useAppInfo } from '@/engine/appInfo';
import { NOTICE_BODY, NOTICE_LEAD, NOTICE_ONCE_LINE, NOTICE_TITLE, NOTICE_VERSION, noticeAcceptedFrom, noticeDue } from '@/engine/notice';
import { usePrefs } from '@/persist/prefs';
import { serializeProject, useProject } from '@/engine/project';
import { useSettings } from '@/settings/settings';
import { useApp } from '@/store/app';

let host: HTMLDivElement, root: Root;
const shown = () => host.querySelector('.notice-modal');
const render = () => act(() => { root.render(<RiskNotice />); });
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.clear();
  useBoot.setState({ done: false });
  useAppInfo.setState({ loaded: true, acceptNotice: false });
  usePrefs.setState({ noticeAccepted: 0 });
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(() => { act(() => { root.unmount(); }); host.remove(); vi.unstubAllGlobals(); });

describe('the once-per-computer notice', () => {
  it('waits for the start-up to finish', () => {
    render();
    expect(shown()).toBeNull();
    act(() => { useBoot.setState({ done: true }); });
    expect(shown()).toBeTruthy();
    expect(host.textContent).toContain(NOTICE_TITLE);
    expect(host.textContent).toContain(NOTICE_LEAD);
    expect(host.textContent).toContain(NOTICE_BODY);
    expect(host.textContent).toContain(NOTICE_ONCE_LINE);
    expect(document.activeElement?.textContent).toBe('I UNDERSTAND');
  });

  it('waits for the app info too', () => {
    useAppInfo.setState({ loaded: false });
    useBoot.setState({ done: true });
    render();
    expect(shown()).toBeNull();
  });

  it('is not shown once accepted on this computer, nor with STRUKTURE_ACCEPT_NOTICE', () => {
    useBoot.setState({ done: true });
    usePrefs.setState({ noticeAccepted: NOTICE_VERSION });
    render();
    expect(shown()).toBeNull();
    act(() => { usePrefs.setState({ noticeAccepted: 0 }); useAppInfo.setState({ acceptNotice: true }); });
    expect(shown()).toBeNull();
  });

  it('I UNDERSTAND keeps the answer on this computer and closes it — and changes nothing else', () => {
    const before = { project: useProject.getState(), settings: useSettings.getState(), app: useApp.getState() };
    useBoot.setState({ done: true });
    render();
    const button = [...host.querySelectorAll<HTMLElement>('.cbtn')].find((b) => b.textContent === 'I UNDERSTAND')!;
    act(() => { button.click(); });
    expect(usePrefs.getState().noticeAccepted).toBe(NOTICE_VERSION);
    expect(JSON.parse(localStorage.getItem('strukture-prefs-v1')!).noticeAccepted).toBe(1);
    expect(shown()).toBeNull();
    expect({ project: useProject.getState(), settings: useSettings.getState(), app: useApp.getState() }).toEqual(before);
    expect(JSON.stringify(serializeProject())).not.toContain('noticeAccepted');
  });

  it('Esc and a click beside it leave it open', () => {
    useBoot.setState({ done: true });
    render();
    act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
    expect(shown()).toBeTruthy();
    act(() => { host.querySelector<HTMLElement>('.notice-scrim')!.click(); });
    expect(shown()).toBeTruthy();
  });

  it('Tab stays on the notice', () => {
    useBoot.setState({ done: true });
    render();
    const ev = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    act(() => { document.activeElement!.dispatchEvent(ev); });
    expect(ev.defaultPrevented).toBe(true);
    expect(document.activeElement?.closest('.notice-modal')).toBeTruthy();
  });
});

describe('noticeAcceptedFrom and noticeDue', () => {
  it('reads only a finite number ≥ 0', () => {
    expect(noticeAcceptedFrom('yes')).toBe(0);
    expect(noticeAcceptedFrom(-1)).toBe(0);
    expect(noticeAcceptedFrom(Number.NaN)).toBe(0);
    expect(noticeAcceptedFrom(1)).toBe(1);
  });

  it('is due only after start-up, with the info loaded, not skipped and not yet accepted', () => {
    const ok = { bootDone: true, infoLoaded: true, acceptNotice: false, accepted: 0 };
    expect(noticeDue(ok)).toBe(true);
    expect(noticeDue({ ...ok, bootDone: false })).toBe(false);
    expect(noticeDue({ ...ok, infoLoaded: false })).toBe(false);
    expect(noticeDue({ ...ok, acceptNotice: true })).toBe(false);
    expect(noticeDue({ ...ok, accepted: NOTICE_VERSION })).toBe(false);
  });
});
