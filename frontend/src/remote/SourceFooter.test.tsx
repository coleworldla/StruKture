/** WEB REMOTE's footer [0.62.0]: StruKture is free software, and the page says where its source is. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SourceFooter } from './SourceFooter';
import { SOURCE_URL } from '@/engine/notice';

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  act(() => { root.render(<SourceFooter />); });
});
afterEach(() => { act(() => { root.unmount(); }); host.remove(); vi.unstubAllGlobals(); });

describe('the WEB REMOTE footer', () => {
  it('says the app is free software and links its source', () => {
    expect(host.textContent).toBe('StruKture — free software (AGPL-3.0) · source');
    const link = host.querySelector('a')!;
    expect(link.textContent).toBe('source');
    expect(link.getAttribute('href')).toBe(SOURCE_URL);
  });
});
