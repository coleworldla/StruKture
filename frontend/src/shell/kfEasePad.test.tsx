import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KfEasePad, padSpell } from './KfEasePad';
import { KfInspector } from '@/panels/KfInspector';
import { KfMenu } from './KfMenus';
import { useApp } from '@/store/app';
import { E, setActiveSong, songDataFor, type KfTrack } from '@/engine/state';
import { kfUi, selectKey, selectKeys } from '@/engine/drawKf';
import { clearHistory, undoDepth, undoTop } from '@/engine/notes';
import { useKeyframes } from '@/engine/keyframes';
import { useKeyboard } from './useKeyboard';
import { logEntries } from '@/log/log';
import { parseSlopeEntry } from './KfEntryField';

let host: HTMLDivElement, root: Root, tr: KfTrack;
const rect = { left: 0, top: 0, width: 116, height: 120, right: 116, bottom: 120, x: 0, y: 0, toJSON() {} };
const event = (el: Element | Window, type: string, x: number, y: number, alt = false) => act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, buttons: 1, clientX: 10 + x * 32, clientY: 108 - y * 32, altKey: alt })); });
function Harness({ inspector = false }: { inspector?: boolean }) { useKeyboard(); useKeyframes(s => s.rev); return inspector ? <KfInspector /> : <KfEasePad segs={[tr.keys[0]]} tr={tr} />; }
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(SVGElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  setActiveSong('pad-test');
  tr = { id: 'a', name: 'Dimmer', addr: '', color: '#ff4d8f', smooth: false, keys: [[0, 0.2], [8, 0.9]] };
  E.kfTracks = [tr]; songDataFor('pad-test').kfTracks = E.kfTracks; E.paramGroups = [];
  kfUi.slider = null; kfUi.multi.clear(); kfUi.keySel = null;
  clearHistory(); host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks(); });
const render = (inspector = false) => act(() => root.render(<Harness inspector={inspector} />));
const pad = () => document.querySelector<SVGSVGElement>('[aria-label="EASE PAD"]')!;

describe('ease pad magnets and entry', () => {
  it('snaps names, bend arms, and leaves Alt free with three pointed decimals', () => {
    expect(padSpell(1.1, 0.9, false).mode).toBe('linear');
    expect(padSpell(2, 0.5, false).mode).toBe('bend:0.500');
    expect(padSpell(2.2, 0.8, false).mode).toBe('ease:2.2,0.8');
    expect(padSpell(1.1, 0.9, true).mode).toBe('ease:1.1,0.9');
    expect(padSpell(2.123456, 0.456789, true).mode).toBe('ease:2.123,0.457');
    expect(parseSlopeEntry('2.75')).toMatchObject({ ok: true, op: 'set', x: 2.75 });
    expect(parseSlopeEntry('+0.4')).toMatchObject({ ok: true, op: 'add', x: 0.4 });
    expect(parseSlopeEntry('4')).toMatchObject({ ok: true, x: 3 });
    expect(parseSlopeEntry('NaN').ok).toBe(false);
  });
  it('one held drag, one undo step; returning home restores an unspelled mode exactly', () => {
    render(); event(pad(), 'pointerdown', 1, 1); event(window, 'pointermove', 2, 0.5);
    expect(tr.keys[0][2]).toBe('bend:0.500'); expect(undoDepth()).toBe(1); expect(kfUi.slider).not.toBeNull();
    event(window, 'pointermove', 1, 1); event(window, 'pointerup', 1, 1);
    expect(tr.keys[0]).toEqual([0, 0.2]); expect(undoDepth()).toBe(0); expect(kfUi.slider).toBeNull();
  });
  it('unmounting a held pad judges and commits its own gesture', () => {
    render(); event(pad(), 'pointerdown', 1, 1); event(window, 'pointermove', 2.2, 0.55, true);
    act(() => root.render(<div />));
    expect(tr.keys[0][2]).toBe('ease:2.2,0.55'); expect(undoDepth()).toBe(1); expect(kfUi.slider).toBeNull();
  });
  it('keyboard arrows are free and one undo step per burst, with home cancelling it', () => {
    render();
    const press = (key: string) => act(() => pad().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));
    press('ArrowLeft'); press('ArrowLeft'); press('ArrowLeft');
    expect(tr.keys[0][2]).toBe('ease:0.85,1'); expect(undoDepth()).toBe(1);
    press('Home'); expect(tr.keys[0]).toEqual([0, 0.2]); expect(undoDepth()).toBe(0);
  });
  it('the inspector popover stays open on Esc while held and closes after release', () => {
    act(() => selectKey(tr, tr.keys[0])); render(true);
    act(() => document.querySelector<HTMLButtonElement>('.kf-insp-act[aria-expanded]')!.click());
    event(pad(), 'pointerdown', 1, 1); event(window, 'pointermove', 2.2, 0.55, true);
    act(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    expect(pad()).not.toBeNull();
    expect(logEntries().at(-1)?.msg).toContain('not while the pointer holds a gesture');
    event(window, 'pointerup', 2.2, 0.55);
    act(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    expect(pad()).toBeNull();
  });
  it('SPLINE uses the entire selected run, writes no positions and is one named undo step', () => {
    tr.keys = [[0, 0.1, 'smooth'], [4, 0.3, 'smooth'], [10, 0.9]];
    act(() => { selectKeys(tr.keys); useApp.setState({ kfMenu: { x: 10, y: 10, target: 'key', trId: tr.id, key: tr.keys[0], from: 'canvas' } }); root.render(<KfMenu />); });
    const before = tr.keys.map(k => k.slice(0, 2));
    const spline = [...document.querySelectorAll<HTMLElement>('.kfm-chip')].find(el => el.textContent?.endsWith('SPLINE'))!;
    act(() => spline.click());
    expect(undoDepth()).toBe(1); expect((undoTop() as { label: string }).label).toBe('spline · 2 segments');
    expect(tr.keys.map(k => k.slice(0, 2))).toEqual(before);
    expect(tr.keys[0][2]).toMatch(/^ease:/); expect(tr.keys[1][2]).toMatch(/^ease:/);
    act(() => useApp.setState({ kfMenu: null }));
  });
});
