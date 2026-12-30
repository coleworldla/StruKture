import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AddPanelMenu } from './AddPanelMenu';
import { TopBar } from './TopBar';
import { useApp } from '@/store/app';
import { type DockState } from '@/dock/tree';
import { useUiScale } from './uiScale';

let host: HTMLDivElement;
let root: Root;
const onOpen = vi.fn();
const onClose = vi.fn();
const dock: DockState = {
  layout: { t: 'p', p: 'timeline' },
  floats: { lyrics: { x: 0, y: 0, w: 300, h: 200, z: 1 } },
  maxPanel: null, zTop: 1,
};
const items = () => [...host.querySelectorAll<HTMLButtonElement>('.addmenu-item')];
const names = () => items().map((el) => el.querySelector('.nm')!.textContent);
const search = () => host.querySelector<HTMLInputElement>('[aria-label="Search panels"]')!;
function click(el: HTMLElement) { act(() => el.click()); }
function query(value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search(), value);
    search().dispatchEvent(new Event('input', { bubbles: true }));
  });
}
function key(el: HTMLElement, value: string) {
  act(() => el.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true })));
}
function category(label: string) {
  return [...host.querySelectorAll<HTMLButtonElement>('.addmenu-categories button')].find((el) => el.firstElementChild?.textContent === label)!;
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  onOpen.mockClear(); onClose.mockClear();
  useUiScale.setState({ pct: 100 });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); useUiScale.setState({ pct: 100 }); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
function renderMenu() { act(() => root.render(<AddPanelMenu dock={dock} onOpen={onOpen} onClose={onClose} />)); }

describe('panel discovery', () => {
  it('groups all panels and distinguishes docked and floating panels that are already open', () => {
    renderMenu();
    expect(items()).toHaveLength(40);
    expect(host.querySelectorAll('.addmenu-group')).toHaveLength(6);
    expect(items().filter((el) => el.classList.contains('open')).map((el) => el.getAttribute('aria-label')))
      .toEqual(['TIMELINE — already open', 'LYRICS — already open']);
    expect(document.activeElement).toBe(search());
  });

  it('filters by workflow and searches globally by purpose even after selecting a category', () => {
    renderMenu();
    click(category('MONITORING'));
    expect(names()).toEqual(['SHOW CHECK', 'NDI VIEWER', 'LOG']);
    expect(category('MONITORING').getAttribute('aria-pressed')).toBe('true');
    query('transcribe words');
    expect(names()).toEqual(['LYRICS']);
    expect(category('All panels').getAttribute('aria-pressed')).toBe('true');
    click(items()[0]);
    expect(onOpen).toHaveBeenCalledWith('lyrics');
    click(category('CONNECTIONS & OUTPUT'));
    expect(search().value).toBe('');
    expect(names()).toEqual(['ROUTING', 'MIDI', 'TIMECODE', 'DECK SYNC', 'OSC COMMANDS', 'LIGHTACT BRIDGE', 'NOTCH BRIDGE', 'UNREAL BRIDGE', 'BLENDER BRIDGE', 'DISGUISE BRIDGE', 'TOUCHDESIGNER BRIDGE', 'SHOTZ', 'STAGE DESIGN']);
  });

  it('recovers from an empty result and supports arrows and Enter without triggering app shortcuts', () => {
    const appKey = vi.fn(); document.addEventListener('keydown', appKey);
    try {
      renderMenu(); query('unfindable panel');
      expect(items()).toHaveLength(0);
      expect(host.querySelector('[role="status"]')?.textContent).toBe('0 panels');
      key(search(), 'Enter'); expect(onOpen).not.toHaveBeenCalled();
      click(host.querySelector<HTMLButtonElement>('.addmenu-empty button')!);
      expect(items()).toHaveLength(40); expect(document.activeElement).toBe(search());
      query('piano roll'); key(search(), 'ArrowDown');
      expect(document.activeElement).toBe(items()[0]);
      key(items()[0], 'ArrowUp'); expect(document.activeElement).toBe(search());
      key(search(), 'Enter'); expect(onOpen).toHaveBeenCalledWith('midi');
      key(search(), 'Escape'); expect(onClose).toHaveBeenCalledWith(true);
      expect(appKey).not.toHaveBeenCalled();
    } finally { document.removeEventListener('keydown', appKey); }
  });

  it('closes from Escape with focus returned to + PANEL and from an outside pointer', () => {
    useApp.setState({ dock, songs: [], ready: true, addMenu: false, drawer: false });
    act(() => root.render(<TopBar />));
    const trigger = host.querySelector<HTMLButtonElement>('#add-panel-trigger')!;
    click(trigger); expect(trigger.getAttribute('aria-expanded')).toBe('true');
    key(search(), 'Escape');
    expect(host.querySelector('.addmenu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    click(trigger);
    act(() => document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })));
    expect(host.querySelector('.addmenu')).toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('raises an already-open floating result without duplicating it and restores keyboard focus', () => {
    useApp.setState({ dock: { ...dock, zTop: 200 }, songs: [], ready: true, addMenu: false, drawer: false });
    act(() => root.render(<TopBar />));
    const trigger = host.querySelector<HTMLButtonElement>('#add-panel-trigger')!;
    click(trigger); query('transcribe words');
    expect(host.querySelector<HTMLElement>('.addmenu')!.style.zIndex).toBe('201');
    key(search(), 'Enter');
    expect(host.querySelector('.addmenu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(Object.keys(useApp.getState().dock.floats)).toEqual(['lyrics']);
    expect(useApp.getState().dock.floats.lyrics!.z).toBeGreaterThan(200);
  });

  it('fits the viewport at enlarged UI scales and repositions after a window resize', () => {
    vi.stubGlobal('innerWidth', 1000); vi.stubGlobal('innerHeight', 800);
    useUiScale.setState({ pct: 150 });
    renderMenu();
    const picker = host.querySelector<HTMLElement>('.addmenu')!;
    const fits = (width: number, height: number) => {
      const { left, top, width: w, height: h } = picker.style;
      expect(parseFloat(left)).toBeGreaterThanOrEqual(0);
      expect((parseFloat(left) + parseFloat(w)) * 1.5).toBeLessThanOrEqual(width);
      expect((parseFloat(top) + parseFloat(h)) * 1.5).toBeLessThanOrEqual(height);
    };
    fits(1000, 800);
    vi.stubGlobal('innerWidth', 700); vi.stubGlobal('innerHeight', 600);
    act(() => window.dispatchEvent(new Event('resize')));
    fits(700, 600);
    expect(picker.classList.contains('compact')).toBe(true);
  });
});
