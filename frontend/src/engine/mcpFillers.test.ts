import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultSettings, useSettings } from '@/settings/settings';
import { useApp } from '@/store/app';
import { handleMcpRequest, toolList } from './mcp';
import { allSongData, setActiveSong, songDataFor } from './state';
import { addMapping, setMappings } from './routing';
import { now } from './clock';
import { resetFillersForTest, runningFiller } from './fillers';
import { newTransportApp } from '@/settings/transportPresets';
import { normalizeDeckSync } from '@/settings/deckSyncConfig';
import { logEntries } from '@/log/log';

/** FILLER slots over MCP [0.58.0]: what SET LIST › + FILLER, a filler's ⋯, PERFORM's FILLERS and DECK SYNC's FILLER do. */
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await handleMcpRequest('tools/call', { name, arguments: args })) as { content: { text: string }[]; isError: boolean };
  return { error: r.isError, text: r.content[0].text, json: r.isError ? null : JSON.parse(r.content[0].text) };
};

beforeEach(() => {
  vi.spyOn(performance, 'now').mockImplementation(() => 5000);
  useSettings.getState().replace(defaultSettings());
  useApp.setState({ songs: [], activeSong: 0, ready: true });
  allSongData().clear();
  setActiveSong(null);
  resetFillersForTest();
  setMappings([]);
});
afterEach(() => vi.restoreAllMocks());

describe('the filler tools', () => {
  it('are listed', () => {
    const names = toolList().map((t) => t.name);
    for (const n of ['get_fillers', 'add_filler', 'set_filler', 'remove_filler', 'start_filler', 'set_filler_fallback']) expect(names).toContain(n);
  });

  it('add, change, cue, start, go back and remove — each a LOG line; get_project lists the filler as one', async () => {
    const a = await call('add_filler', { name: 'FILLER CHILL', bars: 2, bpm: 100 });
    expect(a.json).toMatchObject({ name: 'FILLER CHILL', bars: 2, bpm: 100, default: true, running: false });
    expect((await call('add_filler', { bars: 3 })).text).toMatch(/bars is one of 1, 2, 4, 8, 16/);
    const b = await call('add_filler', { name: 'FILLER PEAK' });
    expect(b.json.default).toBe(false);
    useSettings.getState().update('transportApps', [{ ...newTransportApp('Resolume', 'resolume', '127.0.0.1', '7000', true), id: 'tapp_res' }]);
    const c = await call('set_filler', { filler: 'peak', default: true, bars: 8, cue: { app: 'Resolume', address: '/composition/columns/4/connect' } });
    expect(c.json).toMatchObject({ name: 'FILLER PEAK', bars: 8, default: true, cues: [{ app: 'Resolume', start: '/composition/columns/4/connect', stop: null, typed: '/composition/columns/4/connect' }] });
    expect((await call('set_filler', { filler: 'peak', cue: { app: 'Resolume', address: 'composition' } })).text).toMatch(/starts with \//);
    const p = await call('get_project');
    expect(p.json.songs.map((s: { filler?: unknown }) => !!s.filler)).toEqual([true, true]);
    const s = await call('start_filler', {});
    expect(s.json.running).toMatchObject({ name: 'FILLER PEAK', byHand: true, clock: { source: 'free', bpm: 120, bar: 1 } });
    expect(runningFiller()?.name).toBe('FILLER PEAK');
    const g = await call('get_fillers');
    expect(g.json.running.name).toBe('FILLER PEAK');
    expect(g.json.fillers.map((f: { running: boolean }) => f.running)).toEqual([false, true]);
    expect((await call('start_filler', { back: true })).text).toMatch(/no song to go back to/);
    const r = await call('remove_filler', { filler: 'FILLER PEAK' });
    expect(r.json.fillers.map((f: { name: string; default: boolean }) => [f.name, f.default])).toEqual([['FILLER CHILL', true]]);
    expect(runningFiller()).toBeNull();   // removed while running with no song to go back to: it ends, no other filler starts
    expect(logEntries().filter((e) => e.src === 'filler').length).toBeGreaterThan(3);
  });

  it('start_filler with no filler in the set list says so; set_filler_fallback switches DECK SYNC\'s FILLER', async () => {
    expect((await call('start_filler')).text).toMatch(/no filler — add_filler makes one/);
    const off = await call('set_filler_fallback', { on: false });
    expect(off.json).toEqual({ fillerFallback: false, fillers: 0 });
    expect(normalizeDeckSync(useSettings.getState().set.deckSync).fillerFallback).toBe(false);
    expect(logEntries().some((e) => /FILLER FALLBACK off/.test(e.msg))).toBe(true);
  });

  it('get_route_values and lane_values read a running filler\'s loop where its clock is — playing, with the transport stopped', async () => {
    // (found on the dev page: both read the stopped transport — position 0, the loop's first value — while the sender sent the loop)
    let ms = 5000;
    vi.spyOn(performance, 'now').mockImplementation(() => ms);
    const f = await call('add_filler', { name: 'FILLER RAMP', bars: 1, bpm: 120 });
    const lane = songDataFor(f.json.id).kfTracks[0];
    lane.smooth = false;
    lane.keys = [[0, 0], [4, 1]];   // a one-bar ramp, straight
    await call('start_filler', { filler: 'FILLER RAMP' });
    const m = addMapping(f.json.id, { source: { v: `kf:${lane.id}`, name: 'KEY·Track 1', color: '#7dd8ff' } });
    ms += 1000;   // two beats at 120 BPM: halfway up the ramp
    const v = await call('get_route_values', { id: m.id });
    expect(v.json.positionSec).toBeCloseTo(1, 6);
    expect(v.json.playing).toBe(true);
    expect(v.json.streaming).toBe(true);
    expect(v.json.routes[0].input).toBeCloseTo(0.5, 6);
    expect(v.json.routes[0].value).toBeCloseTo(0.5, 6);
    const l = await call('lane_values', {});
    expect(l.json.t).toBeCloseTo(1, 6);
    expect(l.json.playing).toBe(true);
    expect(l.json.lanes[0].raw).toBeCloseTo(0.5, 6);
    // the transport's own playhead never moved
    expect(now()).toBe(0);
  });
});
