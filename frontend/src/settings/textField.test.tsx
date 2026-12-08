import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { TextField } from './SettingsOverlay';

let root: Root | null = null;
let host: HTMLDivElement | null = null;
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = null; host = null; });

/** A row whose setter refuses what is not 1–64, like Settings › ART-NET DMX OUT › Universes. */
function Universes({ seen }: { seen: number[] }) {
  const [n, setN] = useState(4);
  return <TextField val={String(n)} w="70px" set={(v) => { const k = Number(v); if (Number.isInteger(k) && k >= 1 && k <= 64) { setN(k); seen.push(k); } }} />;
}

function type(input: HTMLInputElement, v: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, v);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('Settings text field', () => {
  it('can be cleared and retyped while a refusing setter keeps the saved value; blur shows the saved value', () => {
    const seen: number[] = [];
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(<Universes seen={seen} />));
    const input = host.querySelector('input')!;
    act(() => input.focus());
    act(() => type(input, ''));
    expect(input.value).toBe('');            // cleared, not snapped back to 4
    act(() => type(input, '1'));
    act(() => type(input, '12'));
    expect(input.value).toBe('12');
    expect(seen).toEqual([1, 12]);
    act(() => type(input, '120'));           // refused: the field shows it while typing …
    expect(input.value).toBe('120');
    act(() => input.blur());
    expect(input.value).toBe('12');          // … and the saved value on blur
  });
});
