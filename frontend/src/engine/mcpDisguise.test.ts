/**
 * DISGUISE BRIDGE over MCP [0.50.0] — the disguise_ tools against the pretend Designer: they are listed, they do what
 * the panel does through the same store (LOG lines included), and FOLLOW THE MODEL opens the panel.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { handleMcpRequest, resetFollowReads } from './mcp';
import { setActiveSong, songDataFor } from './state';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { hasPanel } from '@/dock/tree';
import { clearLog, logEntries } from '@/log/log';
import type { Analysis } from './analysis';
import { installDisguiseHost, type FakeDisguise } from '@/test/disguiseHost';
import { forgetModule, setDisguiseHttp } from './disguiseApi';
import { disconnectDisguise, setDisguiseSettings, useDisguise } from './disguiseStore';

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await handleMcpRequest('tools/call', { name, arguments: args })) as { content: { text: string }[]; isError: boolean };
  return { isError: r.isError, value: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) };
};
const isOpen = (key: Parameters<typeof hasPanel>[1]) => { const d = useApp.getState().dock; return !!d.floats[key] || hasPanel(d.layout, key); };
let host: FakeDisguise;

beforeEach(() => {
  clearLog();
  host = installDisguiseHost();
  setDisguiseHttp(host.http);
  forgetModule();
  setDisguiseSettings({ host: '127.0.0.1', port: 80 });
  useDisguise.setState({ connected: false, hello: null, track: null, live: false, error: '', busy: null, lastBake: null });
  const i = useApp.getState().addSong({ name: 'Fathom', dur: 20, bpm: 120, nEv: 0, source: 'C:\\Music\\fathom.wav', fingerprint: { sha256: 'f'.repeat(64), size: 1, durationSec: 20 } });
  const id = useApp.getState().songs[i].id;
  const d = songDataFor(id);
  d.analysis = { dur: 20, beatDur: 0.5, bpm: 120, beats: [0], downbeats: [0], sections: [], totalBeats: 40 } as unknown as Analysis;
  d.kfTracks = [{ id: 'k1', name: 'Pulse', addr: '', color: '#fff', smooth: true, keys: [[0, 0, 'smooth'], [8, 1, 'smooth'], [16, 0, 'smooth']] }];
  d.paramGroups = [];
  setActiveSong(id);
});
afterEach(() => { disconnectDisguise(); setDisguiseHttp(null); });

describe('disguise_ tools', () => {
  it('are listed', async () => {
    const r = (await handleMcpRequest('tools/list', {})) as { tools: { name: string }[] };
    const names = r.tools.map((t) => t.name).filter((n) => n.startsWith('disguise_'));
    expect(names).toEqual(['disguise_status', 'disguise_inspect', 'disguise_link_lanes', 'disguise_bake', 'disguise_live', 'disguise_follow', 'disguise_plugin']);
  });

  it('inspect → link → bake, every step in the LOG', async () => {
    const ins = await call('disguise_inspect', { filter: 'screen' });
    expect(ins.isError).toBe(false);
    expect(ins.value.track.name).toBe('fathom');
    expect(ins.value.layers[0].fields.map((f: { name: string }) => f.name)).toEqual(['brightness', 'speed', 'blendMode', 'mapping']);
    const link = await call('disguise_link_lanes', { links: [{ lane: 'Pulse', layer: 'Screen', field: 'Brightness' }, { lane: 'Nope', layer: 'Screen', field: 'speed' }] });
    expect(link.value.linked).toEqual(['Pulse → Screen › brightness']);
    expect(link.value.problems).toEqual(['no lane "Nope" in the active song']);
    const bake = await call('disguise_bake');
    expect(bake.isError).toBe(false);
    expect(bake.value.ok).toBe(true);
    // a smooth pulse 0 → 1 → 0: three keys — two Designer cubics, then the held end
    const copy = host.tracks.find((t) => t.path.endsWith(' - StruKture.apx'))!;
    expect(copy.layers[0].fields[0].keys.map((k) => k[2])).toEqual([2, 2, 0]);
    const msgs = logEntries().map((e) => `${e.src}: ${e.msg}`);
    expect(msgs.some((m) => m.startsWith('disguise: LINK — Pulse → Screen › brightness [0..1]'))).toBe(true);
    expect(msgs.some((m) => m.startsWith('disguise: BAKE — 1 field'))).toBe(true);
    expect(msgs.some((m) => m.startsWith('mcp: disguise_bake'))).toBe(true);
  });

  it('refuses what it does not know', async () => {
    expect((await call('disguise_follow', { mode: 'sometimes' })).isError).toBe(true);
    expect((await call('disguise_status', { extra: 1 })).isError).toBe(true);
  });

  it('FOLLOW THE MODEL opens DISGUISE BRIDGE on a write', async () => {
    resetFollowReads();
    usePrefs.setState({ mcpFollow: true });
    expect(isOpen('disguise')).toBe(false);
    await call('disguise_follow', { mode: 'off' });
    await new Promise((r) => setTimeout(r, 30));
    expect(isOpen('disguise')).toBe(true);
    usePrefs.setState({ mcpFollow: false });
  });
});
