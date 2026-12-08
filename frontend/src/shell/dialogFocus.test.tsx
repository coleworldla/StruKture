/**
 * 0.23.1 — About and KEYBOARD SHORTCUTS take the keyboard while they are up. At launch the start screen's project-name
 * field has it (autoFocus), and its own keys swallowed the Esc meant for About, while an Enter made a project behind
 * the dialog. The dialog now takes the focus when it opens and gives it back when it closes.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AboutDialog } from './AboutDialog';
import { closeShortcuts, KeyboardShortcutsDialog, openShortcuts } from './KeyboardShortcutsDialog';
import { closeAbout, openAbout, SOURCE_URL, useAbout } from '@/engine/appInfo';
import { LICENCE_LINE, NOTICE_BODY, NOTICE_LEAD } from '@/engine/notice';

let host: HTMLDivElement, root: Root, field: HTMLInputElement;
const keys: string[] = [];
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  keys.length = 0;
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root.render(<><input data-name onKeyDown={(e) => { keys.push(e.key); e.stopPropagation(); }} /><AboutDialog /><KeyboardShortcutsDialog /></>); });
  field = host.querySelector('[data-name]')!;
  field.focus();
});
afterEach(() => { act(() => { closeAbout(); closeShortcuts(); }); act(() => { root.unmount(); }); host.remove(); vi.unstubAllGlobals(); });

describe('a dialog over the start screen has the keyboard', () => {
  it('About takes the focus from the name field, closes on Esc, and gives the focus back', () => {
    act(() => { openAbout(); });
    expect(document.activeElement?.closest('.about-modal')).toBeTruthy();
    act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
    expect(useAbout.getState().open).toBe(false);
    expect(document.activeElement).toBe(field);
    expect(keys).toEqual([]);                                             // the field never saw a key
  });

  it('ABOUT carries the licence line, the live-show notice, SOURCE and THIRD-PARTY NOTICES [0.62.0]', () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    act(() => { openAbout(); });
    const modal = document.querySelector('.about-modal')!;
    expect(modal.textContent).toContain(LICENCE_LINE);
    expect(modal.textContent).toContain(NOTICE_LEAD);
    expect(modal.textContent).toContain(NOTICE_BODY);
    const button = (label: string) => [...modal.querySelectorAll<HTMLElement>('.cbtn')].find((b) => b.textContent === label);
    expect(button('THIRD-PARTY NOTICES')).toBeTruthy();
    act(() => { button('SOURCE')!.click(); });
    expect(open).toHaveBeenCalledWith(SOURCE_URL, '_blank', 'noopener');
    open.mockRestore();
  });

  it('KEYBOARD SHORTCUTS takes the focus the same way and gives it back', () => {
    act(() => { openShortcuts(); });
    expect(document.activeElement?.closest('.ks-modal')).toBeTruthy();
    act(() => { closeShortcuts(); });
    expect(document.activeElement).toBe(field);
  });
});
