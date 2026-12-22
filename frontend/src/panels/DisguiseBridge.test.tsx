/**
 * DISGUISE BRIDGE panel [0.50.0] — not connected it offers CONNECT; connected it shows the track, the bindings, LIVE,
 * FOLLOW, BAKE and PLUGIN, and every control says what it does (auditHoverHelp).
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDisguiseHost } from '@/test/disguiseHost';
import { useApp } from '@/store/app';
import { setActiveSong, songDataFor } from '@/engine/state';
import { auditHoverHelp } from '@/shell/hoverHelpContent';
import type { Analysis } from '@/engine/analysis';
import { forgetModule, setDisguiseHttp } from '@/engine/disguiseApi';
import { connectDisguise, disconnectDisguise, setDisguisePicking, useDisguise } from '@/engine/disguiseStore';
import { DisguiseBridgeCaption, DisguiseBridgePanel } from './DisguiseBridge';

let root: Root;
let el: HTMLDivElement;
const show = () => act(() => root.render(<><DisguiseBridgeCaption /><DisguiseBridgePanel /></>));
const text = () => el.textContent ?? '';
const audit = () => auditHoverHelp(el).map((x) => `${x.help.title}: ${x.help.description}`);

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  el = document.createElement('div');
  document.body.appendChild(el);
  root = createRoot(el);
  const host = installDisguiseHost();
  setDisguiseHttp(host.http);
  forgetModule();
  useDisguise.setState({ connected: false, hello: null, track: null, live: false, liveWaiting: '', error: '', busy: null, lastBake: null, picking: null });
  const i = useApp.getState().addSong({ name: 'Fathom', dur: 20, bpm: 120, nEv: 0, source: 'C:\\Music\\fathom.wav', fingerprint: { sha256: 'a'.repeat(64), size: 1, durationSec: 20 } });
  const id = useApp.getState().songs[i].id;
  const d = songDataFor(id);
  d.analysis = { dur: 20, beatDur: 0.5, bpm: 120, beats: [0], downbeats: [0], sections: [], totalBeats: 40 } as unknown as Analysis;
  d.kfTracks = [
    { id: 'k1', name: 'Screen › brightness [0..1]', addr: '', color: '#fff', smooth: false, keys: [[0, 0.5, 'linear']] },
    { id: 'k2', name: 'Spare', addr: '', color: '#fff', smooth: false, keys: [[0, 0.5, 'linear']] },
  ];
  d.paramGroups = [];
  setActiveSong(id);
});
afterEach(() => { act(() => root.unmount()); el.remove(); disconnectDisguise(); setDisguiseHttp(null); });

describe('DISGUISE BRIDGE panel', () => {
  it('not connected: the address, CONNECT and the plugin', () => {
    show();
    expect(text()).toContain('CONNECT');
    expect(text()).toContain('INSTALL STRUKTURE LINK');
    expect(text()).not.toContain('BAKE INTO');
    expect(audit()).toEqual([]);
  });

  it('connected: the track, a name binding, an unlinked lane, LIVE, FOLLOW, BAKE — every control explained', async () => {
    await act(async () => { await connectDisguise(); });
    show();
    expect(text()).toContain('Designer r32.4.22 Pro');
    expect(text()).toContain('matched by name: fathom');
    expect(text()).toContain('Screen › brightness [0..1]');
    expect(text()).toContain('not linked');
    expect(text()).toContain('LIVE OFF');
    expect(text()).toContain('BAKE INTO fathom - StruKture');
    expect(audit()).toEqual([]);
    act(() => setDisguisePicking('k2'));
    expect(text()).toContain('Screen · VideoModule');
    expect(text()).toContain('Blend mode'.toLowerCase().includes('blend') ? 'blendMode' : '');
    expect(audit()).toEqual([]);
  });

  it('LIVE that waits for a song that can run it says so, in the caption and at its button, which switches it off [0.64.0]', async () => {
    await act(async () => { await connectDisguise(); });
    act(() => useDisguise.setState({ live: false, liveWaiting: 'Interlude is a FILLER' }));
    show();
    expect(text()).toContain('Designer connected · LIVE waits');
    expect(text()).toContain('waits for a song that can run it — Interlude is a FILLER');
    expect(audit()).toEqual([]);
    const live = [...el.querySelectorAll('button')].find((b) => b.textContent === 'LIVE WAITS')!;
    await act(async () => { live.click(); await new Promise((r) => setTimeout(r, 0)); });
    expect(useDisguise.getState()).toMatchObject({ live: false, liveWaiting: '' });
    expect(text()).toContain('LIVE OFF');
    expect(text()).not.toContain('waits');
  });
});
