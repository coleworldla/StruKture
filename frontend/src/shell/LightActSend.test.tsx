/** SEND TO OPEN LIGHTACT on screen: off with its reason, asked twice, and the four steps while it runs. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let blocked = '';
const sent = vi.fn(async () => {});
const held = { now: 0 };
vi.mock('@/engine/lightactSend', () => ({ sendBlocked: () => blocked, sendToLightAct: () => sent() }));
vi.mock('@/engine/lightactApiStore', async (importOriginal) => ({ ...await importOriginal<typeof import('@/engine/lightactApiStore')>(), holdLightactApi: () => { held.now++; return () => { held.now--; }; } }));
const { LightActSend } = await import('./LightActSend');
const { useLightAct } = await import('@/engine/lightactStore');
const { useLightactApi } = await import('@/engine/lightactApiStore');

let host: HTMLDivElement;
let root: Root;
const show = (running = false) => act(() => { root.render(<LightActSend running={running} songs={3} />); });
const button = () => host.querySelector<HTMLElement>('.la-sendbtn');
const strip = () => host.querySelector<HTMLElement>('.la-send');
const click = (el: Element) => act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
const send = (step: string | null, said: { ok: boolean; text: string } | null = null) => act(() => { useLightAct.setState({ send: { step, said } as never }); });

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  blocked = ''; sent.mockClear(); held.now = 0;
  useLightAct.setState({ send: { step: null, said: null } });
  useLightactApi.setState({ state: 'connected', project: { path: 'C:/Shows/Northline.la', name: 'Northline' } });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); });

describe('SEND TO OPEN LIGHTACT, the button', () => {
  it('asks once more and says what will happen; the second click sends', () => {
    show();
    expect(button()!.textContent).toBe('SEND TO OPEN LIGHTACT');
    click(button()!);
    expect(sent).not.toHaveBeenCalled();
    expect(button()!.textContent).toBe('SEND NOW');
    expect(strip()!.textContent).toContain('3 songs');
    expect(strip()!.textContent).toContain('Northline');
    click(button()!);
    expect(sent).toHaveBeenCalledTimes(1);
    expect(button()!.textContent).toBe('SEND TO OPEN LIGHTACT');
  });
  it('a click that is not followed by another is forgotten', () => {
    show(); click(button()!);
    act(() => { vi.advanceTimersByTime(20_000); });
    expect(button()!.textContent).toBe('SEND TO OPEN LIGHTACT');
    expect(strip()).toBeNull();
  });
  it('is off with the reason in its help, and a click says it in the panel', () => {
    blocked = 'LightAct has no project open.';
    show();
    expect(button()!.classList.contains('off')).toBe(true);
    expect(button()!.dataset.helpDisabled).toBe('LightAct has no project open.');
    click(button()!);
    expect(button()!.textContent).toBe('SEND TO OPEN LIGHTACT');
    expect(sent).toHaveBeenCalledTimes(1);                   // the engine says why and sends nothing
  });
  it('shows the four steps while it runs, and no button', () => {
    show(); send('exporting'); show(true);
    expect(button()).toBeNull();
    const steps = [...strip()!.querySelectorAll('.la-step')];
    expect(steps).toHaveLength(4);
    expect(steps.map((x) => x.className)).toEqual(['la-step done', 'la-step done', 'la-step on', 'la-step']);
  });
  it('says how it ended until it is closed', () => {
    show(); send(null, { ok: false, text: '"Glass Harbor" plays in LightAct.' });
    expect(strip()!.className).toContain('err');
    expect(strip()!.textContent).toContain('Glass Harbor');
    click(strip()!.querySelector('.rt-del')!);
    expect(strip()).toBeNull();
  });
  it('keeps the link to LightAct while it is on screen', () => {
    show(); expect(held.now).toBe(1);
    act(() => root.render(<div />)); expect(held.now).toBe(0);
  });
});
