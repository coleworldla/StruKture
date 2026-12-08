import { describe, expect, it } from 'vitest';
import { CAPTURE_SCHEMA, decodeCapture, encodeCapture, eventsFromBatch, LEVEL_SAMPLE_MS, type CaptureContext, type LaneCapture } from './laneCapture';
import type { AnalyzerLane, AnalyzerPlugin } from './analyzers';

let enabled = true;
const plugin: AnalyzerPlugin = { id: 'audioslice', slug: 'as', name: 'AudioSlice', enabled: () => enabled, lanes: () => [], status: () => ({ text: '', fg: '' }) };
const LANES: Record<string, AnalyzerLane> = {
  '/audioslice/kick/onset': { key: 'kick.onset', name: 'kick hit', color: '#f00', kind: 'hit', addr: '/audioslice/kick/onset' },
  '/audioslice/bass/energy': { key: 'bass.energy', name: 'bass', color: '#f80', kind: 'level', addr: '/audioslice/bass/energy' },
  '/audioslice/beat': { key: 'beat', name: 'beat', color: '#0f0', kind: 'pulse', addr: '/audioslice/beat' },
};

function ctx(over: Partial<CaptureContext> = {}): CaptureContext {
  return {
    playing: true, rate: 1, songId: 'song1',
    heardPos: (wall) => 10 + (wall - 1000) / 1000,          // the song is heard at 10 s when wall = 1000 ms
    laneFor: (a) => (LANES[a] ? { plugin, lane: LANES[a] } : null),
    readValue: (_p, _l, args) => (typeof args[0] === 'number' ? args[0] : args.length ? null : 1),
    lastLevelAt: new Map(),
    ...over,
  };
}
const msg = (address: string, args: unknown[], at: number) => ({ src: 'x', address, args, at });

describe('lane capture', () => {
  it('stamps events with the heard song position and keeps only real hits', () => {
    const rows = eventsFromBatch([
      msg('/audioslice/kick/onset', [0.8], 1000),
      msg('/audioslice/kick/onset', [0], 1012),        // the source going quiet
      msg('/audioslice/beat', [], 1100),               // a bare bang
      msg('/audioslice/vocals/energy', [0.5], 1100),   // not a captured lane
    ], ctx());
    expect(rows.map((r) => [r.event.key, r.event.t, r.event.v])).toEqual([['kick.onset', 10, 0.8], ['beat', 10.1, 1]]);
    expect(rows[0].songId).toBe('song1');
    expect(rows[0].lane.name).toBe('kick hit');
  });

  it('records nothing while paused, without a song, or with the plugin off', () => {
    const m = [msg('/audioslice/kick/onset', [0.8], 1000)];
    expect(eventsFromBatch(m, ctx({ playing: false }))).toEqual([]);
    expect(eventsFromBatch(m, ctx({ songId: null }))).toEqual([]);
    enabled = false;
    expect(eventsFromBatch(m, ctx())).toEqual([]);
    enabled = true;
  });

  it('thins level lanes to one sample per LEVEL_SAMPLE_MS while keeping every hit', () => {
    const c = ctx();
    const msgs = [];
    for (let i = 0; i < 10; i++) msgs.push(msg('/audioslice/bass/energy', [0.5], 1000 + i * 11.6));
    for (let i = 0; i < 3; i++) msgs.push(msg('/audioslice/kick/onset', [0.7], 1000 + i * 11.6));
    const rows = eventsFromBatch(msgs, c);
    const levels = rows.filter((r) => r.event.key === 'bass.energy');
    const hits = rows.filter((r) => r.event.key === 'kick.onset');
    expect(hits.length).toBe(3);
    expect(levels.length).toBe(Math.ceil((10 * 11.6) / LEVEL_SAMPLE_MS));
    for (let i = 1; i < levels.length; i++) expect(levels[i].wall - levels[i - 1].wall).toBeGreaterThanOrEqual(LEVEL_SAMPLE_MS - 1e-9);
    // the thinning remembers across batches
    expect(eventsFromBatch([msg('/audioslice/bass/energy', [0.5], 1000 + 10 * 11.6)], c).length).toBe(0);
  });

  it('drops events the clock cannot place', () => {
    expect(eventsFromBatch([msg('/audioslice/kick/onset', [0.8], 1000)], ctx({ heardPos: () => -0.5 }))).toEqual([]);
    expect(eventsFromBatch([msg('/audioslice/kick/onset', [0.8], 1000)], ctx({ heardPos: () => Number.NaN }))).toEqual([]);
  });

  it('never records a plugin that opts out of capture, and never reads its messages', () => {
    const shotz: AnalyzerPlugin = { id: 'shotz', slug: 'shotz', name: 'SHOTZ', enabled: () => true, lanes: () => [], status: () => ({ text: '', fg: '' }), capture: false };
    const SHOTZ_LANES: Record<string, AnalyzerLane> = {
      '/shotz/status/cut': { key: 'cut', name: 'cut', color: '#fff', kind: 'hit', addr: '/shotz/status/cut' },
      '/shotz/status/cam/3': { key: 'cam3', name: 'CAM 3', color: '#fff', kind: 'level', addr: '/shotz/status/cam/3' },
    };
    const readFor: string[] = [];
    const c = ctx({
      laneFor: (a) => (LANES[a] ? { plugin, lane: LANES[a] } : SHOTZ_LANES[a] ? { plugin: shotz, lane: SHOTZ_LANES[a] } : null),
      readValue: (p, _l, args) => { readFor.push(p.id); return typeof args[0] === 'number' ? args[0] : args.length ? null : 1; },
    });
    const rows = eventsFromBatch([
      msg('/shotz/status/cut', [3, 412, '12', 63.25, 4242], 1000),
      msg('/audioslice/kick/onset', [0.8], 1000),
      msg('/shotz/status/cam/3', [1], 1010),
      msg('/audioslice/beat', [], 1100),
    ], c);
    expect(rows.map((r) => [r.plugin.id, r.event.key])).toEqual([['audioslice', 'kick.onset'], ['audioslice', 'beat']]);
    expect(readFor).not.toContain('shotz');
  });

  it('records a plugin that leaves capture out or sets it true', () => {
    for (const p of [plugin, { ...plugin, capture: true }]) {
      const rows = eventsFromBatch([msg('/audioslice/kick/onset', [0.8], 1000)], ctx({ laneFor: (a) => (LANES[a] ? { plugin: p, lane: LANES[a] } : null) }));
      expect(rows.length).toBe(1);
    }
  });
});

describe('capture file (song folder / AudioSlice / capture.json)', () => {
  const cap: LaneCapture = {
    songId: 'song1', pluginId: 'audioslice', pluginName: 'AudioSlice',
    lanes: { 'kick.onset': { key: 'kick.onset', name: 'kick hit', color: '#f00', kind: 'hit' }, 'bass.energy': { key: 'bass.energy', name: 'bass', color: '#f80', kind: 'level' } },
    events: [{ t: 1.5, key: 'kick.onset', v: 0.9 }, { t: 1.52, key: 'bass.energy', v: 0.4 }, { t: 9.25, key: 'kick.onset', v: 0.7 }],
    counts: { 'kick.onset': 2, 'bass.energy': 1 }, firstT: 1.5, lastT: 9.25, lastWall: 12345, dropped: 3,
  };
  it('round-trips through the compact file form', () => {
    const file = encodeCapture(cap, '2026-09-15T02:00:00.000Z');
    expect(file.schema).toBe(CAPTURE_SCHEMA);
    expect(file.events).toEqual([[1.5, 'kick.onset', 0.9], [1.52, 'bass.energy', 0.4], [9.25, 'kick.onset', 0.7]]);
    const back = decodeCapture(JSON.parse(JSON.stringify(file)));
    expect(back).toMatchObject({ songId: 'song1', pluginId: 'audioslice', events: cap.events, counts: cap.counts, firstT: 1.5, lastT: 9.25, dropped: 3, lastWall: 0 });
    expect(back!.lanes).toEqual(cap.lanes);
  });
  it('rejects files that are not ours and drops rows it cannot place', () => {
    expect(decodeCapture(null)).toBeNull();
    expect(decodeCapture({ schema: 'other', songId: 's', events: [], lanes: {} })).toBeNull();
    const file = encodeCapture(cap);
    (file.events as unknown[]).push(['bad', 'kick.onset', 1], [2, 'unknown.lane', 1], [3, 'kick.onset']);
    const back = decodeCapture(file)!;
    expect(back.events.length).toBe(3);
    expect(back.counts['kick.onset']).toBe(2);
  });
});
