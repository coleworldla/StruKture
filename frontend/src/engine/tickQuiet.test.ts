// @vitest-environment jsdom
/**
 * [0.64.0] The frame loop writes to the page only what changed: paused, a frame touches nothing — whatever the number of
 * cues, routes and lanes on screen (each rewritten text used to cost a layout of its panel, sixty times a second). A
 * playing frame reads every playhead strip's width before it moves the first playhead (one layout, not one a strip).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerRef, startTick } from './tick';
import { pause, seekTo, setBuffer, useTransport } from './clock';
import { allSongData, E, setActiveSong, songDataFor, type Cue } from './state';
import { useApp } from '@/store/app';
import { setMappings, type Mapping } from './routing';
import { gateAnalysis, gateRoute } from '@/test/gateTestKit';

let pending: FrameRequestCallback | null = null;
let stop: (() => void) | null = null;
const frame = () => { const cb = pending; pending = null; cb?.(performance.now()); };
const keys: Parameters<typeof registerRef>[0][] = [];
const host = document.createElement('div');
function ref(key: Parameters<typeof registerRef>[0], tag = 'div'): HTMLElement {
  const el = document.createElement(tag);
  host.append(el); registerRef(key, el); keys.push(key);
  return el;
}

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { pending = cb; return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => { pending = null; });
  document.body.append(host);
  allSongData().clear(); useApp.setState({ songs: [], activeSong: 0 });
  useApp.getState().addSong({ id: 'quiet', name: 'Low Tide', dur: 30, bpm: 120, nEv: 0, source: '' });
  songDataFor('quiet').analysis = gateAnalysis(); setActiveSong('quiet'); setBuffer(null);
  useApp.setState({ ready: true }); useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null }); seekTo(4);
  E.cues.length = 0;
  for (let i = 0; i < 20; i++) E.cues.push({ id: `c${i}`, t: i, name: `Cue ${i}`, dept: 'LX', num: i + 1 } as unknown as Cue);
  setMappings(Array.from({ length: 10 }, (_, i): Mapping => gateRoute(`r${i}`)));
});
afterEach(() => {
  stop?.(); stop = null; pause();
  for (const k of keys.splice(0)) registerRef(k, null);
  host.replaceChildren(); host.remove(); setMappings([]);
  vi.unstubAllGlobals(); vi.restoreAllMocks();
});

describe('a frame writes only what changed', () => {
  it('paused: no write at all once every readout shows its value, and a seek updates them', () => {
    const state = ref('cues_c2'), later = ref('cues_c9'), bar = ref('cuep_c2'), out = ref('map_r0'), io = ref('mapio_r0'), time = ref('time', 'span');
    for (const k of ['smpte', 'tc_gen', 'oscmon', 'secname', 'top_bpm', 'tempo_bpm', 'pf_time', 'pf_smpte', 'phrnum', 'nextin', 'rt_osc', 'rtm_energy', 'rtv_energy', 'b0', 'b1', 'pf_b0', 'ph_mini', 'ph_tl'] as const) ref(k);
    stop = startTick(); frame(); frame();
    expect(state.textContent).toBe('DONE ✓');
    expect(later.textContent).toBe('ARMED');
    expect(bar.style.width).toBe('100%');
    expect(io.textContent).toMatch(/^IN \S+ → OUT \S+$/);
    expect(out.style.width).not.toBe('');
    const seen = new MutationObserver(() => {});
    seen.observe(host, { subtree: true, childList: true, characterData: true, attributes: true });
    for (let i = 0; i < 10; i++) frame();
    expect(seen.takeRecords().map((r) => `${r.type} ${r.attributeName ?? ''}`)).toEqual([]);
    const was = time.textContent;
    seekTo(8.5); frame();
    expect(time.textContent).not.toBe(was);
    expect(later.textContent).toMatch(/^IN /);
    seen.disconnect();
  });

  it('reads every strip width before it moves a playhead', () => {
    const order: string[] = [];
    for (const k of ['ph_mini', 'ph_midi', 'ph_stems'] as const) {
      const strip = document.createElement('div'), el = document.createElement('div');
      strip.append(el); host.append(strip); registerRef(k, el); keys.push(k);
      Object.defineProperty(strip, 'clientWidth', { get: () => { order.push('read'); return 300; } });
      const style = el.style;
      Object.defineProperty(el, 'style', { get: () => new Proxy(style, {
        get: (s, p) => Reflect.get(s, p, s), set: (s, p, v) => { order.push('write'); return Reflect.set(s, p, v, s); },
      }) });
    }
    stop = startTick();
    expect(order.lastIndexOf('read')).toBeLessThan(order.indexOf('write'));
    expect(order.filter((x) => x === 'read')).toHaveLength(3);
  });
});
