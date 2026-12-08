import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TopBar } from './TopBar';
import { KeyboardShortcutsDialog, closeShortcuts, openShortcuts, useShortcutsDialog } from './KeyboardShortcutsDialog';
import { useKeyboard } from './useKeyboard';
import { useApp } from '@/store/app';
import { E, setActiveSong, songDataFor } from '@/engine/state';
import { kfUi, selectKey } from '@/engine/drawKf';
import { clearHistory, undoDepth } from '@/engine/notes';
import { useTransport } from '@/engine/clock';

let host: HTMLDivElement, root: Root;
function Harness() { useKeyboard(); return <><TopBar /><input aria-label="Project name" /><div data-panel-key="keyframes" tabIndex={0}>Keys</div><KeyboardShortcutsDialog /></>; }
function press(key: string, init: KeyboardEventInit = {}, target: Element = document.activeElement ?? document.body) {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }); act(() => { target.dispatchEvent(e); }); return e;
}
function search(query: string) {
  const field = host.querySelector<HTMLInputElement>('input[aria-label="Search keyboard shortcuts"]')!;
  act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, query); field.dispatchEvent(new Event('input', { bubbles: true })); });
}
function filter(name: string) { const button = [...host.querySelectorAll<HTMLButtonElement>('.ks-categories button')].find((b) => b.textContent === name)!; act(() => button.click()); }
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); clearHistory(); closeShortcuts();
  useApp.setState({ songs: [], activeSong: 0, ready: false, settingsOpen: false, kfMenu: null, addMenu: false, kfSel: 'lane', kfSelAuto: false, kfSnap: true });
  const d = songDataFor('shortcuts-page'); d.kfTracks = [{ id: 'lane', name: 'Dimmer', color: '#f00', addr: '', smooth: false, keys: [[0, 0.2], [4, 0.8]] }]; setActiveSong('shortcuts-page');
  kfUi.slider = null; kfUi.multi = new Set(); kfUi.keySel = null; useTransport.setState({ playing: false });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host); act(() => root.render(<Harness />));
});
afterEach(() => { act(() => { closeShortcuts(); root.unmount(); }); host.remove(); kfUi.slider = null; vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('keyboard shortcut reference page', () => {
  it('opens from visible HELP, focuses search, traps Tab and restores focus on Escape', () => {
    const help = host.querySelector<HTMLButtonElement>('button[aria-label="Help — keyboard shortcuts"]')!;
    expect(help).not.toBeNull(); act(() => { help.focus(); help.click(); });
    const searchBox = host.querySelector<HTMLInputElement>('input[aria-label="Search keyboard shortcuts"]')!;
    expect(document.activeElement).toBe(searchBox); expect(host.querySelector('[aria-modal="true"]')).not.toBeNull();
    const focusable = [...host.querySelectorAll<HTMLElement>('.ks-modal button, .ks-modal input')].filter((el) => !(el as HTMLButtonElement).disabled);
    act(() => focusable.at(-1)!.focus()); press('Tab'); expect(document.activeElement).toBe(focusable[0]);
    press('Tab', { shiftKey: true }); expect(document.activeElement).toBe(focusable.at(-1));
    press('Escape'); expect(useShortcutsDialog.getState().open).toBe(false); expect(document.activeElement).toBe(help);
  });
  it('finds shortcut names and chord aliases, then combines search with category filters', () => {
    act(() => openShortcuts()); search('paste ease');
    expect(host.querySelectorAll('.ks-row')).toHaveLength(1); expect(host.querySelector('.ks-row')?.textContent).toContain('Ctrl-Shift-V');
    search('ctrl up'); expect(host.querySelector('.ks-row')?.textContent).toContain('Bend');
    search('cmd s'); expect(host.querySelector('.ks-row')?.textContent).toContain('Save');
    search('magnet'); filter('SIGNAL NOTES'); expect(host.querySelectorAll('.ks-group')).toHaveLength(1);
    filter('KEYFRAMES'); expect(host.textContent).toContain('No shortcuts found');
    search(''); expect(host.querySelector('.ks-title')?.textContent).toBe('KEYFRAMES');
    filter('ALL'); expect(host.querySelectorAll('.ks-group').length).toBeGreaterThan(2);
  });
  it('F1 opens once outside a modal, leaves active gestures alone and does not claim modified F1', () => {
    const field = host.querySelector<HTMLInputElement>('input[aria-label="Project name"]')!; act(() => field.focus());
    expect(press('F1').defaultPrevented).toBe(true); expect(useShortcutsDialog.getState().open).toBe(true);
    press('Escape'); expect(document.activeElement).toBe(field);
    act(() => { useApp.setState({ settingsOpen: true }); }); press('F1'); expect(useShortcutsDialog.getState().open).toBe(false);
    act(() => { useApp.setState({ settingsOpen: false }); }); kfUi.slider = {} as never;
    press('F1'); expect(useShortcutsDialog.getState().open).toBe(false); kfUi.slider = null;
    expect(press('F1', { ctrlKey: true }).defaultPrevented).toBe(false); expect(useShortcutsDialog.getState().open).toBe(false);
  });
  it('search and category controls cannot nudge, change interpolation, undo or play the editor behind them', () => {
    const panel = host.querySelector<HTMLElement>('[data-panel-key="keyframes"]')!; act(() => { panel.focus(); selectKey(E.kfTracks[0], E.kfTracks[0].keys[0]); });
    // The documented mapping really changes the selected segment when the editor owns the keyboard.
    press('4'); expect(E.kfTracks[0].keys[0][2]).toBe('easein'); expect(undoDepth()).toBe(1);
    act(() => openShortcuts()); filter('KEYFRAMES'); const category = host.querySelector<HTMLButtonElement>('.ks-categories button[aria-pressed="true"]')!; act(() => category.focus());
    press('ArrowUp'); press('1'); press('Delete'); press('z', { ctrlKey: true }); press(' ');
    expect(E.kfTracks[0].keys).toEqual([[0, 0.2, 'easein'], [4, 0.8]]); expect(undoDepth()).toBe(1); expect(useTransport.getState().playing).toBe(false);
    press('Escape'); press('1'); expect(E.kfTracks[0].keys[0][2]).toBe('linear');
  });
});
