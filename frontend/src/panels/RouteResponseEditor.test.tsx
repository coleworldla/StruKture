import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RouteResponseEditor } from './RouteResponseEditor';
import { defaultRouteResponse } from '@/engine/routeResponse';

let host: HTMLDivElement, root: Root;
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks(); });
const render = (el: ReactNode) => { act(() => root.render(el)); return { rerender: (next: ReactNode) => act(() => root.render(next)) }; };
const screen = {
  getByLabelText: (name: string) => host.querySelector<HTMLInputElement>(`[aria-label="${name}"]`)!,
  getByRole: (name: string) => host.querySelector<HTMLElement>(`[role="${name}"]`)!,
  getByText: (text: string | RegExp) => [...host.querySelectorAll<HTMLElement>('button,p')].find(el => typeof text === 'string' ? el.textContent === text : text.test(el.textContent || ''))!,
};
const fireEvent = {
  change: (el: HTMLInputElement, event: { target: { value: string } }) => act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, event.target.value); el.dispatchEvent(new Event('input', { bubbles: true })); }),
  click: (el: HTMLElement) => act(() => el.click()),
  keyDown: (el: HTMLElement, event: { key: string }) => act(() => el.dispatchEvent(new KeyboardEvent('keydown', { ...event, bubbles: true, cancelable: true }))),
};

describe('RESPONSE draft editor', () => {
  it('keeps changes local until APPLY and CANCEL/Escape never apply them', () => {
    const apply = vi.fn(() => ({ changed: true })), cancel = vi.fn();
    render(<RouteResponseEditor routeId="a" initial={undefined} onApply={apply} onCancel={cancel} />);
    fireEvent.change(screen.getByLabelText('MIN'), { target: { value: '0.2' } });
    expect(apply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('CANCEL'));
    expect(cancel).toHaveBeenCalledOnce();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(cancel).toHaveBeenCalledTimes(2);
    expect(apply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('APPLY'));
    expect(apply).toHaveBeenCalledWith(expect.objectContaining({ min: 0.2 }));
  });
  it('refuses invalid bounds and a stale draft after the route changes elsewhere', () => {
    const apply = vi.fn(() => ({ changed: true })), cancel = vi.fn();
    const view = render(<RouteResponseEditor routeId="a" initial={defaultRouteResponse()} onApply={apply} onCancel={cancel} />);
    fireEvent.change(screen.getByLabelText('MIN'), { target: { value: '0.8' } });
    fireEvent.change(screen.getByLabelText('MAX'), { target: { value: '0.2' } });
    expect((screen.getByText('APPLY') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('MAX'), { target: { value: '1' } });
    view.rerender(<RouteResponseEditor routeId="a" initial={{ ...defaultRouteResponse(), invert: true }} onApply={apply} onCancel={cancel} />);
    expect(screen.getByText(/changed elsewhere/)).toBeTruthy();
    fireEvent.click(screen.getByText('APPLY'));
    expect(apply).not.toHaveBeenCalled();
  });
  it('leaves full-digit stored slopes unchanged when adjusting other settings', () => {
    const apply = vi.fn(() => ({ changed: true }));
    const mode = 'ease:0.123456789012345,2.765432109876543';
    render(<RouteResponseEditor routeId="a" initial={{ ...defaultRouteResponse(), shape: { kind: 'ease', mode } }} onApply={apply} onCancel={() => {}} />);
    fireEvent.click(screen.getByLabelText('INVERT'));
    fireEvent.click(screen.getByText('APPLY'));
    expect(apply).toHaveBeenCalledWith(expect.objectContaining({ shape: { kind: 'ease', mode }, invert: true }));
  });
});
