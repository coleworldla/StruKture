import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ControlPicker, splitTrackQuery } from './LightActControlPicker';
import type { TimelineLayer } from '@/engine/lightactExport';
import type { LaVariable } from '@/engine/lightactTypes';

const variable = (id: number, name: string, group: string, o: Partial<LaVariable> = {}): LaVariable => ({ id, name, variable_group_id: 1, variable_group_name: group, native_type: 1, curves: [{ id: id + 1, index: 0, native_type: 1 }], import_supported: true, unsupported_reason: null, ...o } as LaVariable);
const layer = (trackNumber: number, id: number, name: string, variables: LaVariable[]): TimelineLayer => ({
  trackId: 10 + trackNumber, trackName: `Track ${trackNumber}`, trackNumber, label: `Track ${trackNumber} › ${name}`, breadcrumb: `Show › Fathom › Track ${trackNumber} › ${name}`,
  layer: { id, name, start_seconds: 0, duration_seconds: 8, runtime_duration_seconds: 8, variables },
});
const layers = [
  layer(1, 100, 'Fathom', [variable(1001, 'Opacity', 'Render'), variable(1003, 'Volume', 'Audio')]),
  layer(2, 200, '14 - Too', [variable(2001, 'Opacity', 'Render'), variable(2003, 'Blend mode', 'Render', { import_supported: false, unsupported_reason: 'not a float' }),
    variable(2005, 'Mapping', 'Render', { native_type: 89, import_supported: false, unsupported_reason: 'not a float', reference: { options: [{ id: 7001, name: 'Stage centre' }, { id: 7002, name: 'IMAG left' }], current: 7002 } })]),
  layer(3, 300, 'Notch', [variable(3001, 'cut_threshold', 'Notch'), variable(3003, 'Opacity', 'Render')]),
];

let host: HTMLDivElement;
let root: Root;
const picked = vi.fn();
const closed = vi.fn();
beforeEach(() => { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; host = document.createElement('div'); document.body.append(host); root = createRoot(host); picked.mockClear(); closed.mockClear(); });
afterEach(() => { act(() => root.unmount()); host.remove(); });

async function open() {
  await act(async () => root.render(<ControlPicker target={{ mode: 'bind', trackId: 'a', title: 'lane → which control?', x: 10, y: 10 }} layers={layers} reports={{}} rows={[]} laneName={(id) => id} onPick={picked} onClose={closed} />));
}
const names = () => [...host.querySelectorAll('.la-pickitem')].map((i) => `${i.querySelector('.la-pickid')!.textContent!.split(' ')[0]} ${i.querySelector('.la-pickname')!.textContent}${i.classList.contains('off') ? ' (off)' : ''}`);
async function type(text: string) {
  const input = host.querySelector('input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('the control picker', () => {
  it('reads a track number out of the search, wherever it stands', () => {
    expect(splitTrackQuery('t2 opacity')).toEqual({ track: 2, text: 'opacity' });
    expect(splitTrackQuery('opacity track 3')).toEqual({ track: 3, text: 'opacity' });
    expect(splitTrackQuery('Track12')).toEqual({ track: 12, text: '' });
    expect(splitTrackQuery('T 4 render opa')).toEqual({ track: 4, text: 'render opa' });
    expect(splitTrackQuery('top 2')).toEqual({ track: null, text: 'top 2' });            // a word that starts with t is a word
    expect(splitTrackQuery('cut_threshold')).toEqual({ track: null, text: 'cut_threshold' });
  });

  it('lists every layer of the timeline, and narrows to one track by chip or by typing', async () => {
    await open();
    expect(names()).toEqual(['1001 Opacity', '1003 Volume', '2001 Opacity', '2005 Mapping', '3001 cut_threshold', '3003 Opacity']);   // what a lane can drive, all tracks — a Mapping included, as a choice
    expect([...host.querySelectorAll('.la-picktrack')].map((c) => c.textContent)).toEqual(['ALL', 'T1', 'T2', 'T3']);
    await act(async () => (host.querySelectorAll('.la-picktrack')[2] as HTMLElement).click());                        // T2
    expect(names()).toEqual(['2001 Opacity', '2005 Mapping']);
    expect(host.querySelectorAll('.la-pickitem')[1].querySelector('.la-pickdrives')!.textContent).toBe('⇉ a choice of 2 · now IMAG left');
    expect([...host.querySelectorAll('.la-pickgrp')].map((g) => g.textContent)).toEqual(['Track 2 › 14 - Too · Render']);
    await type('blend');                                                                                              // a search looks through everything — on that track
    expect(names()).toEqual(['2003 Blend mode (off)']);
    await type('t3 opacity');                                                                                         // a typed track wins over the chip
    expect(names()).toEqual(['3003 Opacity']);
    expect(host.querySelector('.la-picktrack.on')!.textContent).toBe('T3');
    await type('t9');
    expect(names()).toEqual([]);
    expect(host.querySelector('.la-picktrack.none')!.textContent).toBe('no track 9');
    await type('');
    await act(async () => (host.querySelectorAll('.la-picktrack')[0] as HTMLElement).click());                        // ALL
    expect(names()).toHaveLength(6);
  });

  it('Enter takes the first control of the narrowed list', async () => {
    await open();
    await type('track 1 vol');
    await act(async () => host.querySelector('input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    expect(picked).toHaveBeenCalledWith(1003);
    expect(closed).toHaveBeenCalled();
  });
});

describe('a control with its own range [0.71.0]', () => {
  it('shows what it is now in LightAct and what a lane\'s 0 to 1 covers', async () => {
    const wide = layer(1, 100, 'Looks', [variable(1001, 'Orbit', 'TD Looks', { current_value: 90, range: { min: -180, max: 180, whole: false } }), variable(1003, 'Opacity', 'Render', { current_value: 0.35 })]);
    await act(async () => root.render(<ControlPicker target={{ mode: 'bind', trackId: 'a', title: 'lane → which control?', x: 10, y: 10 }} layers={[wide]} reports={{}} rows={[]} laneName={(id) => id} onPick={picked} onClose={closed} />));
    expect([...host.querySelectorAll('.la-pickid')].map((x) => x.textContent)).toEqual(['1001 · now 90, -180 to 180', '1003 · now 0.35']);
  });
});
