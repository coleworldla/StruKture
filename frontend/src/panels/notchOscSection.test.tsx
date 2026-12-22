/** NOTCH BRIDGE › OSC → NOTCH: the line beside CREATE NOTCH PROJECT says what the press will do, and ALSO SEND … LANES is on until it is switched off. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/bridge/juce', async (orig) => ({ ...(await orig<typeof import('@/bridge/juce')>()), isNative: () => true }));

import { NotchBridgePanel } from './NotchBridge';
import { auditHoverHelp } from '@/shell/hoverHelpContent';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { useApp } from '@/store/app';
import { defaultSettings, useSettings } from '@/settings/settings';
import { bumpKeyframes } from '@/engine/keyframes';
import { useProject } from '@/engine/projectStore';
import { mappings, setMappings } from '@/engine/routing';
import { setActiveSong, songDataFor } from '@/engine/state';

let host: HTMLDivElement, root: Root, song = '';
const lane = (id: string, name: string, keys: [number, number][] = [[0, 0]]) => ({ id, name, addr: '', color: '#7dd8ff', smooth: true, keys });
const text = () => host.querySelector('.nb-sec')!.textContent!;
const box = () => host.querySelector<HTMLInputElement>('.nb-sec input[type=checkbox]')!;

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  setFileStore(new MemoryFileStore());
  useSettings.setState({ set: { ...defaultSettings(), dests: [{ on: true, name: 'Notch', host: '127.0.0.1', port: '9001' }] } });
  useProject.setState({ path: 'C:\\Shows\\Glass Harbor\\Glass Harbor.struk', name: 'Glass Harbor' });
  useApp.setState({ songs: [], activeSong: 0 });
  const i = useApp.getState().addSong({ name: 'Low Tide', dur: 20, bpm: 120, nEv: 0, source: 'test' });
  song = useApp.getState().songs[i].id;
  songDataFor(song).kfTracks = [lane('kt1', 'Glow'), lane('kt2', 'Beam'), lane('kt3', '', [])];
  setActiveSong(song);
  setMappings([]);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => { root.render(<NotchBridgePanel />); });
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('OSC → NOTCH', () => {
  it('counts the lanes without a route before the press, and follows KEYFRAMES', async () => {
    expect(text()).toMatch(/2 messages → this computer, port 9001/);
    expect(text()).toMatch(/also send 2 lanes/);
    expect(box().checked).toBe(true);
    await act(async () => { songDataFor(song).kfTracks[2].keys = [[0, 1]]; bumpKeyframes(); });
    expect(text()).toMatch(/3 messages .*also send 3 lanes/);
    expect(mappings()).toEqual([]);
  });

  it('switched off, the lanes stay out: the count says so, and the button waits for a route', async () => {
    await act(async () => { box().click(); });
    expect(useSettings.getState().set.notchOsc.lanes).toBe(false);
    expect(text()).toMatch(/0 messages .*also send 2 lanes/);
    expect(host.querySelector<HTMLButtonElement>('.nb-sec button')!.disabled).toBe(true);
    await act(async () => { box().click(); });
    expect(text()).toMatch(/2 messages/);
  });

  it('after the press every lane has its route: the switch is for new ones; one taken out in ROUTING is counted', async () => {
    await act(async () => { host.querySelector<HTMLButtonElement>('.nb-sec button')!.click(); });
    await act(async () => { await vi.waitFor(() => expect(mappings()).toHaveLength(2)); });
    expect(text()).toMatch(/also send new lanes/);
    await act(async () => { setMappings(mappings().slice(1)); });
    expect(text()).toMatch(/1 message .*1 left out/);
  });

  it('shows the report of this show only, and counts again when a show has opened', async () => {
    await act(async () => { host.querySelector<HTMLButtonElement>('.nb-sec button')!.click(); });
    await act(async () => { await vi.waitFor(() => expect(host.querySelector('.nb-report')).not.toBeNull()); });
    await act(async () => { useProject.setState({ loading: true }); });
    expect(text()).toMatch(/The show is still opening/);
    await act(async () => { useProject.setState({ loading: false, path: 'C:\\Shows\\Night Signal\\Night Signal.struk', name: 'Night Signal' }); });
    expect(text()).not.toMatch(/still opening/);
    expect(host.querySelector('.nb-sec .nb-report')).toBeNull();
  });

  it('has a hover card of its own on every control', () => {
    expect(auditHoverHelp(host.querySelector('.nb-sec')!)).toEqual([]);
  });
});
