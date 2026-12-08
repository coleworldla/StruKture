import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EaseFields, KfEasePad } from './KfEasePad';
import { E, setActiveSong, songDataFor, type KfTrack } from '@/engine/state';
import { kfUi } from '@/engine/drawKf';
import { clearHistory, undoDepth } from '@/engine/notes';
import { useKeyframes } from '@/engine/keyframes';
import { useKeyboard } from './useKeyboard';
import { editUndo } from './editCommands';
import { refreshKeyframes } from '@/engine/keyframes';
import { slopesOfMode } from '@/engine/parameterEvaluation';

let host: HTMLDivElement, root: Root, tr: KfTrack;
const rect = { left: 0, top: 0, width: 116, height: 120, right: 116, bottom: 120, x: 0, y: 0, toJSON() {} };
function Harness() { useKeyboard(); useKeyframes(s => s.rev); return <KfEasePad segs={[tr.keys[0]]} tr={tr} />; }
const pointer = (el: Element | Window, type: string, s0: number, s1: number) => act(() => {
  el.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, buttons: 1, clientX: 10 + s0 * 32, clientY: 108 - s1 * 32, altKey: true }));
});
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(SVGElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  setActiveSong('pad-undo-review');
  tr = { id: 'a', name: 'Dimmer', addr: '', color: '#ff4d8f', smooth: false, keys: [[0, 0.2], [8, 0.9]] };
  E.kfTracks = [tr]; songDataFor('pad-undo-review').kfTracks = E.kfTracks; E.paramGroups = [];
  kfUi.slider = null; kfUi.multi.clear(); kfUi.keySel = null; clearHistory();
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  act(() => root.render(<Harness />));
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks(); });

it('Ctrl+Z waits for the held pad so its pointer keeps writing the live song and its undo step', () => {
  const pad = document.querySelector<SVGSVGElement>('[aria-label="EASE PAD"]')!;
  pointer(pad, 'pointerdown', 1, 1); pointer(window, 'pointermove', 2.2, 0.55);
  expect(undoDepth()).toBe(1);
  act(() => pad.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true })));
  expect(undoDepth()).toBe(1);
  expect(kfUi.slider).not.toBeNull();
  expect(E.kfTracks[0].keys[0][2]).toBe('ease:2.2,0.55');
  pointer(window, 'pointermove', 2.4, 0.45); pointer(window, 'pointerup', 2.4, 0.45);
  expect(E.kfTracks[0].keys[0][2]).toBe('ease:2.4,0.45');
  expect(undoDepth()).toBe(1);
});

it('Edit Undo also waits while the pad holds its snapshot', () => {
  const pad = document.querySelector<SVGSVGElement>('[aria-label="EASE PAD"]')!;
  pointer(pad, 'pointerdown', 1, 1); pointer(window, 'pointermove', 2.2, 0.55);
  act(() => expect(editUndo()).toBe(false));
  expect(undoDepth()).toBe(1); expect(kfUi.slider).not.toBeNull();
  pointer(window, 'pointerup', 2.2, 0.55);
  act(() => expect(editUndo()).toBe(true));
  expect(E.kfTracks[0].keys[0]).toEqual([0, 0.2]);
});

it('returning to a full-precision home restores the original serialized mode and releases its step', () => {
  tr.keys[0][2] = 'ease:1.23456789,0.78912345'; act(() => refreshKeyframes());
  const pad = document.querySelector<SVGSVGElement>('[aria-label="EASE PAD"]')!;
  pointer(pad, 'pointerdown', 1.23456789, 0.78912345); pointer(window, 'pointermove', 2.2, 0.55);
  pointer(window, 'pointermove', 1.23456789, 0.78912345); pointer(window, 'pointerup', 1.23456789, 0.78912345);
  expect(tr.keys[0][2]).toBe('ease:1.23456789,0.78912345'); expect(undoDepth()).toBe(0);
});

it('opposite keyboard steps also return a full-precision ease to its original spelling', () => {
  tr.keys[0][2] = 'ease:1.23456789,0.78912345'; act(() => refreshKeyframes());
  const pad = document.querySelector<SVGSVGElement>('[aria-label="EASE PAD"]')!;
  for (const key of ['ArrowRight', 'ArrowLeft']) act(() => pad.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));
  expect(tr.keys[0][2]).toBe('ease:1.23456789,0.78912345'); expect(undoDepth()).toBe(0);
});

it('losing capture commits once and removes the pointer listener', () => {
  const pad = document.querySelector<SVGSVGElement>('[aria-label="EASE PAD"]')!;
  pointer(pad, 'pointerdown', 1, 1); pointer(window, 'pointermove', 2.2, 0.55);
  act(() => pad.dispatchEvent(new Event('lostpointercapture', { bubbles: true })));
  expect(kfUi.slider).toBeNull(); expect(undoDepth()).toBe(1);
  pointer(window, 'pointermove', 2.5, 0.35); pointer(window, 'pointerup', 2.5, 0.35);
  expect(tr.keys[0][2]).toBe('ease:2.2,0.55'); expect(undoDepth()).toBe(1);
});

it('typing one slope preserves every mixed segment other end and unrelated neighbor', () => {
  tr.keys = [[0, 0.2, 'ease:1.123456,2.3456789'], [8, 0.5, 'ease:2.234567,1.7654321'], [16, 0.8, 'ease:0.1,0.2'], [24, 0.4]];
  act(() => root.render(<EaseFields segs={tr.keys.slice(0, 2)} tr={tr} />));
  const field = host.querySelector<HTMLInputElement>('input')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, '0.75');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  act(() => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
  expect(slopesOfMode(tr.keys[0][2], false)).toEqual([0.75, 2.3456789]);
  expect(slopesOfMode(tr.keys[1][2], false)).toEqual([0.75, 1.7654321]);
  expect(tr.keys[2]).toEqual([16, 0.8, 'ease:0.1,0.2']); expect(undoDepth()).toBe(1);
});
