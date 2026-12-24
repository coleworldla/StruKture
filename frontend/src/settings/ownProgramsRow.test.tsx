/** Settings › PLUGINS › YOUR PROGRAMS rendered: the folder is read when the tab opens and when the window comes back, and OPEN's hover says what it does. */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryFileStore } from '@/persist/fsMemory';
import { setFileStore } from '@/persist/fs';
import { usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { useOwnPrograms } from '@/engine/ownPrograms';
import { SettingsOverlay } from './SettingsOverlay';

const DIR = '/Users/test/Documents/StruKture/Plugins';
let root: Root; let box: HTMLDivElement; let store: MemoryFileStore;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const names = () => [...box.querySelectorAll('.st-row .lbl')].map((e) => e.textContent).slice(0, 2);

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  store = new MemoryFileStore(); setFileStore(store);
  usePrefs.setState({ home: '/Users/test/Documents/StruKture' });
  useOwnPrograms.setState({ dir: '', items: [] });
  await store.writeText(`${DIR}/Cue Board.lnk`, 'x');
  box = document.createElement('div'); document.body.append(box); root = createRoot(box);
  await act(async () => { root.render(<SettingsOverlay />); useApp.getState().openSettings(true); });
  await act(async () => { [...box.querySelectorAll<HTMLElement>('.st-tab')].find((t) => t.textContent === 'PLUGINS')!.click(); });
  await settle();
});
afterEach(async () => {
  await act(async () => { useApp.getState().openSettings(false); root.unmount(); });
  box.remove(); setFileStore(null);
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
});

it('shows a shortcut put into the folder once the window is back, and OPEN says what it does', async () => {
  expect(names()).toEqual(['Cue Board', 'AudioSlice lanes']);
  const open = box.querySelector<HTMLElement>('.st-act')!;
  expect([open.textContent, open.dataset.helpTitle]).toEqual(['OPEN', 'OPEN']);
  expect(open.dataset.help).toBe('Open Cue Board, as a double-click on its shortcut would. It runs on its own: closing StruKture does not close it.');
  await store.writeText(`${DIR}/Patch Sheet.lnk`, 'x');
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  await settle();
  expect(names()).toEqual(['Cue Board', 'Patch Sheet']);
});
