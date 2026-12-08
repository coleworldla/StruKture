import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorVisibility } from './EditorVisibility';
import { setKfPrefs, usePrefs } from '@/persist/prefs';
import { LS } from '@/persist/local';

let root: Root;
let host: HTMLDivElement;
const defaults = { grid: true, tempo: true, sections: true };
const menu = () => document.body.querySelector<HTMLDivElement>('.editor-view-menu');
const trigger = (editor = 'Signal Notes') => host.querySelector<HTMLButtonElement>(`[aria-label="${editor} visibility"]`)!;
const click = (target: HTMLElement) => act(() => { target.click(); });
function key(target: HTMLElement, value: string) {
  const event = new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true });
  act(() => { target.dispatchEvent(event); }); return event;
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  usePrefs.setState({ editorVisibility: { notes: { ...defaults }, keyframes: { ...defaults } }, snSnap: true, snGrid: 0.5, kfLayers: { waveform: false, hits: false, cues: false } });
  host = document.createElement('div'); host.style.overflow = 'hidden'; host.style.width = '90px'; document.body.appendChild(host);
  root = createRoot(host);
  act(() => { root.render(<><EditorVisibility editor="notes" /><EditorVisibility editor="keyframes" /><button data-outside>Outside</button><div data-grip onPointerDown={(e) => { e.preventDefault(); e.stopPropagation(); }}>Resize grip</div></>); });
});
afterEach(() => {
  act(() => { root.unmount(); }); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('editor visibility menu', () => {
  it('keeps native trigger activation while blocking playback shortcuts, and returns focus on Escape', () => {
    const shortcut = vi.fn(); document.addEventListener('keydown', shortcut);
    try {
      act(() => { trigger().focus(); });
      for (const value of [' ', 'Enter']) expect(key(trigger(), value).defaultPrevented).toBe(false);
      expect(shortcut).not.toHaveBeenCalled();
      // Native browser activation emits the click after its keyboard default action.
      click(trigger());
      const first = menu()!.querySelector<HTMLInputElement>('input')!;
      expect(document.activeElement).toBe(first);
      key(first, ' '); expect(shortcut).not.toHaveBeenCalled();
      key(first, 'Escape');
      expect(menu()).toBeNull(); expect(document.activeElement).toBe(trigger());
      expect(trigger().getAttribute('aria-expanded')).toBe('false'); expect(shortcut).not.toHaveBeenCalled();
    } finally { document.removeEventListener('keydown', shortcut); }
  });

  // 0.24.0 review (canvas-snap-view #3): the menu is drawn hidden until measured, and Chromium / WebView2 will not focus
  // an item of a hidden menu — the harness applies that rule, which jsdom does not
  it('opened from the keyboard, the first checkbox takes the focus once the menu is shown, never while it is hidden', () => {
    const real = HTMLElement.prototype.focus;
    const calls: { el: HTMLElement; hidden: boolean }[] = [];
    vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement, opts?: FocusOptions) {
      const popup = this.closest<HTMLElement>('.editor-view-menu');
      const hidden = !!popup && getComputedStyle(popup).visibility === 'hidden';
      if (popup) calls.push({ el: this, hidden });
      if (hidden) return;
      real.call(this, opts);
    });
    for (const editor of ['Signal Notes', 'Keyframes']) {
      calls.length = 0;
      act(() => { trigger(editor).focus(); });
      click(trigger(editor));                                          // (a keyboard activation: detail 0)
      const first = menu()!.querySelector<HTMLInputElement>('input')!;
      expect(getComputedStyle(menu()!).visibility).not.toBe('hidden');
      expect(calls.map((c) => [c.el === first, c.hidden])).toEqual([[true, false]]);
      expect(document.activeElement).toBe(first);
      key(first, 'Escape');
      expect(menu()).toBeNull();
      expect(document.activeElement).toBe(trigger(editor));
    }
  });

  it('toggles only the chosen editor and layer, keeping snapping independent', () => {
    click(trigger());
    const inputs = menu()!.querySelectorAll<HTMLInputElement>('input');
    click(inputs[0]); click(inputs[1]);
    expect(usePrefs.getState().editorVisibility.notes).toEqual({ grid: false, tempo: false, sections: true });
    expect(usePrefs.getState().editorVisibility.keyframes).toEqual(defaults);
    expect(usePrefs.getState().snSnap).toBe(true); expect(usePrefs.getState().snGrid).toBe(0.5);
    expect(menu()).not.toBeNull();
  });

  it('allows Tab focus within its controls and closes when focus moves outside', () => {
    click(trigger()); const inputs = menu()!.querySelectorAll<HTMLInputElement>('input');
    expect(key(inputs[0], 'Tab').defaultPrevented).toBe(false);
    act(() => { inputs[1].focus(); }); expect(menu()).not.toBeNull();
    act(() => { inputs[2].focus(); }); expect(menu()).not.toBeNull();
    expect(key(inputs[2], 'Tab').defaultPrevented).toBe(false);
    const outside = host.querySelector<HTMLButtonElement>('[data-outside]')!;
    act(() => { outside.focus(); });
    expect(menu()).toBeNull(); expect(document.activeElement).toBe(outside);
  });

  it('dismisses on outside pointer actions even when dock resize controls stop bubbling and preserve focus', () => {
    click(trigger()); const first = menu()!.querySelector<HTMLInputElement>('input')!;
    expect(document.activeElement).toBe(first);
    const grip = host.querySelector<HTMLDivElement>('[data-grip]')!;
    act(() => { grip.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true })); });
    expect(menu()).toBeNull();
  });

  it('portals outside a clipped panel and positions above a trigger near the bottom-right edge', () => {
    const right = window.innerWidth - 5, bottom = window.innerHeight - 5;
    vi.spyOn(trigger(), 'getBoundingClientRect').mockReturnValue({ left: right - 40, right, top: bottom - 24, bottom, width: 40, height: 24, x: right - 40, y: bottom - 24, toJSON: () => ({}) });
    click(trigger()); const popup = menu()!;
    expect(popup.parentElement).toBe(document.body); expect(host.querySelector('.editor-view-menu')).toBeNull();
    expect(Number.parseFloat(popup.style.left)).toBeLessThanOrEqual(window.innerWidth - 220);
    expect(Number.parseFloat(popup.style.top)).toBeLessThan(bottom - 24);
    expect(Number.parseFloat(popup.style.top)).toBeGreaterThanOrEqual(8);
    act(() => { window.dispatchEvent(new Event('resize')); }); expect(menu()).toBeNull();
  });

  it('keeps the SIGNAL NOTES menu to its three guides; KEYFRAMES adds Waveform, Hits and Cues, stored apart from the guides', () => {
    click(trigger());
    expect([...menu()!.querySelectorAll('label')].map((l) => l.textContent)).toEqual(['Beat grid', 'BPM markers', 'Section markers']);
    expect(menu()!.textContent).toBe('Signal Notes visibilityBeat gridBPM markersSection markersVisibility only. Snapping still follows the BPM grid.');
    act(() => { trigger().click(); });
    click(trigger('Keyframes'));
    const labels = [...menu()!.querySelectorAll('label')];
    expect(labels.map((l) => l.textContent)).toEqual(['Beat grid', 'BPM markers', 'Section markers', 'Waveform', 'Hits — kick · snare · hat', 'Cues']);
    expect(menu()!.textContent).toContain('Waveform, hits and cues are drawn tempo-warped under the lanes.');
    click(labels[3].querySelector('input')!); click(labels[5].querySelector('input')!);
    expect(usePrefs.getState().kfLayers).toEqual({ waveform: true, hits: false, cues: true });
    expect(usePrefs.getState().editorVisibility).toEqual({ notes: defaults, keyframes: defaults });
    click(labels[3].querySelector('input')!);
    expect(usePrefs.getState().kfLayers.waveform).toBe(false);
    expect(menu()).not.toBeNull();
  });

  it('opened with the pointer (the focus on the body), Esc closes it — in either editor — and never reaches the shortcuts behind it', () => {
    const shortcut = vi.fn(); document.addEventListener('keydown', shortcut); window.addEventListener('keydown', shortcut);
    try {
      for (const editor of ['Signal Notes', 'Keyframes']) {
        act(() => { trigger(editor).dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true })); });
        act(() => { trigger(editor).focus(); });
        act(() => { trigger(editor).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })); });
        expect(menu()).not.toBeNull();
        expect(document.activeElement).toBe(document.body);
        // a tick with the pointer keeps it open and lets go of the focus again
        const box = menu()!.querySelector<HTMLInputElement>('input')!;
        act(() => { box.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true })); });
        act(() => { box.focus(); });
        act(() => { box.click(); });
        expect(document.activeElement).toBe(document.body);
        expect(menu()).not.toBeNull();
        const ev = key(document.body, 'Escape');
        expect(ev.defaultPrevented).toBe(true);
        expect(menu()).toBeNull();
        expect(trigger(editor).getAttribute('aria-expanded')).toBe('false');
        expect(document.activeElement).toBe(document.body);           // (not the button: Space goes on playing)
        expect(shortcut).not.toHaveBeenCalled();
      }
      key(document.body, 'Escape');                                    // no menu open: Esc is the window's again
      expect(shortcut).toHaveBeenCalledTimes(2);
    } finally { document.removeEventListener('keydown', shortcut); window.removeEventListener('keydown', shortcut); }
  });

  // 0.25.0: KEYFRAMES' VIEW ▾ EXPORT COST — the native-key chips on the lanes, a switch of its own beside the ticks
  it('KEYFRAMES\' EXPORT COST switches prefs.kfCostChips and remembers it; the ticks, the guides and the music layers are untouched', () => {
    act(() => { setKfPrefs({ kfCostChips: true }); });
    click(trigger());
    expect(menu()!.querySelector('[role="checkbox"]')).toBeNull();     // SIGNAL NOTES has none
    act(() => { trigger().click(); });
    click(trigger('Keyframes'));
    const row = menu()!.querySelector<HTMLButtonElement>('button[role="checkbox"]')!;
    expect(row.textContent).toBe('✓EXPORT COST');
    expect(row.title).toBe('native-key chips on lanes a LightAct export binds (≈ outlined: an estimate; solid: exact after PREVIEW EXPORT)');
    expect(row.getAttribute('aria-checked')).toBe('true');
    click(row);
    expect(usePrefs.getState().kfCostChips).toBe(false);
    expect(JSON.parse(localStorage.getItem(LS.prefs)!).kfCostChips).toBe(false);
    expect(row.getAttribute('aria-checked')).toBe('false');
    expect(row.textContent).toBe('EXPORT COST');
    expect(menu()).not.toBeNull();                                      // (a switch keeps the menu open, as a tick does)
    expect(usePrefs.getState().kfLayers).toEqual({ waveform: false, hits: false, cues: false });
    expect(usePrefs.getState().editorVisibility).toEqual({ notes: defaults, keyframes: defaults });
    click(row);
    expect(usePrefs.getState().kfCostChips).toBe(true);
    expect(JSON.parse(localStorage.getItem(LS.prefs)!).kfCostChips).toBe(true);
  });

  it('a pointer click lets go of the focus (Space keeps playing); the menu is placed from its measured height', () => {
    const bottom = window.innerHeight - 5;
    vi.spyOn(trigger('Keyframes'), 'getBoundingClientRect').mockReturnValue(new DOMRect(40, bottom - 24, 60, 24));
    const real = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('editor-view-menu') ? new DOMRect(0, 0, 210, 330) : real.call(this);
    });
    act(() => { trigger('Keyframes').focus(); });
    act(() => { trigger('Keyframes').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })); });
    expect(menu()).not.toBeNull();
    expect(document.activeElement).toBe(document.body);
    const top = Number.parseFloat(menu()!.style.top);
    expect(top).toBeGreaterThanOrEqual(8);
    expect(top + 330).toBeLessThanOrEqual(bottom - 24);               // all of it above the button: 330 px measured, not 180 assumed
    expect(Number.parseFloat(menu()!.style.left)).toBe(40);
  });
});
