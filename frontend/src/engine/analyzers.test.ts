import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { analyzerLaneState, analyzerSlug, analyzerSources, analyzersLive, analyzerVal, HIT_MS, PULSE_MS, registerAnalyzer, resetAnalyzers, STALE_MS, useAnalyzers, type AnalyzerPlugin } from './analyzers';
import { ingestOscEvent, injectOscIn, oscInRate, oscInStats, resetOscIn } from './oscIn';

let enabled = true;
const plugin: AnalyzerPlugin = {
  id: 'fake', slug: 'fk', name: 'Fake',
  enabled: () => enabled,
  lanes: () => [
    { key: 'kick.energy', name: 'kick', color: '#f00', kind: 'level', addr: '/fake/kick/energy' },
    { key: 'kick.onset', name: 'kick hit', color: '#f00', kind: 'hit', addr: '/fake/kick/onset' },
    { key: 'beat', name: 'beat', color: '#0f0', kind: 'pulse', addr: '/fake/beat', alsoAddr: ['/fake/tempo/beat'] },
  ],
  status: () => ({ text: 'ok', fg: '#fff' }),
};

beforeEach(() => { resetOscIn(); resetAnalyzers(); enabled = true; registerAnalyzer(plugin); });
afterEach(() => { resetOscIn(); resetAnalyzers(); });

describe('inbound OSC feed', () => {
  it('turns a host batch into messages on the page clock, keeping the spacing inside the batch', () => {
    const got = ingestOscEvent({ t: 5000, dropped: 2, msgs: [
      { src: '127.0.0.1:9722', address: '/fake/kick/onset', args: [0.8], t: 4990 },
      { src: '127.0.0.1:9722', address: '/fake/beat', args: [1], t: 5000 },
      { address: 42 },
    ] }, 10000);
    expect(got.length).toBe(2);
    expect(got[0].at).toBe(9990);
    expect(got[1].at).toBe(10000);
    expect(got[0].src).toBe('127.0.0.1:9722');
    expect(oscInStats.dropped).toBe(2);
    expect(oscInStats.lastAddress).toBe('/fake/beat');
    expect(oscInStats.total).toBe(2);
  });

  it('still accepts the single-message shape', () => {
    const got = ingestOscEvent({ src: 'x', address: '/fake/kick/energy', args: [0.5] }, 100);
    expect(got.length).toBe(1);
    expect(got[0].at).toBe(100);
    expect(ingestOscEvent(null)).toEqual([]);
    expect(ingestOscEvent('nope')).toEqual([]);
  });

  it('reports a per-second rate that falls to 0 when the feed goes quiet', () => {
    injectOscIn([{ address: '/a' }, { address: '/b' }], 1000);
    injectOscIn([{ address: '/a' }], 1500);
    expect(oscInRate(1500)).toBe(0);            // the first bucket has not completed
    injectOscIn([{ address: '/a' }], 2100);     // new bucket: previous had 3
    expect(oscInRate(2200)).toBe(3);
    expect(oscInRate(4500)).toBe(0);
  });
});

describe('external analyzer lanes', () => {
  it('levels read the latest value while fresh and 0 once stale or off', () => {
    injectOscIn([{ address: '/fake/kick/energy', args: [0.42] }], 1000);
    expect(analyzerVal('ext:fake.kick.energy', 1100)).toBeCloseTo(0.42, 6);
    expect(analyzerVal('fake.kick.energy', 1100)).toBeCloseTo(0.42, 6);
    expect(analyzerVal('ext:fake.kick.energy', 1000 + STALE_MS + 1)).toBe(0);
    injectOscIn([{ address: '/fake/kick/energy', args: [1.7] }], 2000);
    expect(analyzerVal('ext:fake.kick.energy', 2000)).toBe(1);    // clamped
    enabled = false;
    expect(analyzerVal('ext:fake.kick.energy', 2000)).toBe(0);
    expect(analyzersLive(2000)).toBe(false);
  });

  it('hits decay over HIT_MS from their strength; the zero that follows is not a hit', () => {
    injectOscIn([{ address: '/fake/kick/onset', args: [0.8] }], 1000);
    injectOscIn([{ address: '/fake/kick/onset', args: [0] }], 1012);
    expect(analyzerVal('ext:fake.kick.onset', 1000)).toBeCloseTo(0.8, 6);
    expect(analyzerVal('ext:fake.kick.onset', 1000 + HIT_MS / 2)).toBeCloseTo(0.4, 6);
    expect(analyzerVal('ext:fake.kick.onset', 1000 + HIT_MS)).toBe(0);
    expect(analyzerLaneState('ext:fake.kick.onset').hits).toBe(1);
    expect(analyzersLive(1500)).toBe(true);
  });

  it('beat pulses are ticks of PULSE_MS whatever the payload, on either address', () => {
    injectOscIn([{ address: '/fake/tempo/beat', args: [] }], 1000);
    expect(analyzerVal('ext:fake.beat', 1000)).toBe(1);
    expect(analyzerVal('ext:fake.beat', 1000 + PULSE_MS)).toBe(0);
    injectOscIn([{ address: '/fake/beat', args: [true] }], 2000);
    expect(analyzerVal('ext:fake.beat', 2050)).toBeCloseTo(1 - 50 / PULSE_MS, 6);
    expect(analyzerLaneState('ext:fake.beat').hits).toBe(2);
  });

  it('ignores addresses that are not lanes and messages without a number', () => {
    injectOscIn([{ address: '/other/thing', args: [1] }, { address: '/fake/kick/energy', args: ['text'] }], 1000);
    expect(analyzerVal('ext:fake.kick.energy', 1000)).toBe(0);
    expect(analyzerVal('ext:nope.x', 1000)).toBe(0);
  });

  it('lists route sources only while the plugin is on, and slugs them by the plugin slug', () => {
    expect(analyzerSources().map((s) => s.v)).toEqual(['ext:fake.kick.energy', 'ext:fake.kick.onset', 'ext:fake.beat']);
    expect(analyzerSources()[0].group).toBe('fake plugin');
    expect(analyzerSlug('ext:fake.kick.onset')).toBe('fk_kick_onset');
    enabled = false;
    expect(analyzerSources()).toEqual([]);
  });

  it('drivesStreaming false keeps a sending plugin from streaming a paused show; left out it streams [0.52.0]', () => {
    registerAnalyzer({ ...plugin, drivesStreaming: false });
    injectOscIn([{ address: '/fake/kick/energy', args: [0.5] }], 1000);
    expect(analyzersLive(1000)).toBe(false);
    registerAnalyzer(plugin);
    expect(analyzersLive(1000)).toBe(true);
  });

  it('one plugin\'s traffic never makes another, silent plugin live: each keeps its own last message [0.52.0]', () => {
    registerAnalyzer({ ...plugin, drivesStreaming: false });
    registerAnalyzer({ ...plugin, id: 'quiet', lanes: () => [{ key: 'x', name: 'x', color: '#fff', kind: 'level', addr: '/quiet/x' }] });
    injectOscIn([{ address: '/fake/kick/energy', args: [0.5] }], 1000);
    expect(analyzersLive(1000)).toBe(false);
    injectOscIn([{ address: '/quiet/x', args: [0.5] }], 1100);
    expect(analyzersLive(1100)).toBe(true);
    expect(analyzersLive(1100 + STALE_MS + 1)).toBe(false);
  });

  it('the feed hands readValue each message\'s page time [0.52.0]', () => {
    const seen: (number | undefined)[] = [];
    registerAnalyzer({ ...plugin, readValue: (_l, args, atMs) => { seen.push(atMs); return typeof args[0] === 'number' ? args[0] : null; } });
    injectOscIn([{ address: '/fake/kick/energy', args: [0.5] }], 1234);
    ingestOscEvent({ t: 5000, dropped: 0, msgs: [{ src: 'x', address: '/fake/kick/energy', args: [0.6], t: 4990 }] }, 9000);
    expect(seen).toEqual([1234, 8990]);
  });

  it('bumps a revision when a plugin registers so panels re-list the lanes', () => {
    const before = useAnalyzers.getState().rev;
    registerAnalyzer({ ...plugin, id: 'second' });
    expect(useAnalyzers.getState().rev).toBe(before + 1);
    expect(analyzerSources().some((s) => s.v === 'ext:second.beat')).toBe(true);
  });
});
