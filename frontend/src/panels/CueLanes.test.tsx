import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CueLanesCaption, CueLanesExtras, CueLanesPanel } from './CueLanes';
import { setCustomCueTypes } from '@/engine/cueTypes';
import { startTick } from '@/engine/tick';
import { PEAK_ALPHA, waveCss } from '@/engine/songWaveform';
import { bandRgb, wavePaint } from '@/engine/wavePaint';
import { E, allSongData, setActiveSong, songDataFor } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { setBuffer } from '@/engine/clock';
import { useApp } from '@/store/app';
import { defaultSettings, useSettings } from '@/settings/settings';
import { auditHoverHelp } from '@/shell/hoverHelpContent';
import { discardLastUndo, undoDepth } from '@/engine/notes';
import { editScope } from '@/shell/editCommands';

/** The CUE LANES panel [0.59.0]: a lane a cue type, cues along the song, a click on a lane's name drops one, + TYPE. */
let host: HTMLDivElement;
let root: Root;
const DUR = 100;

function analysis(): Analysis {
  const c = new Float32Array(300).fill(0.5);
  return { dur: DUR, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 200, beats: [], downbeats: [0],
    C: { full: c, low: c, bass: c, mid: c, high: c, pitch: c, energy: c, brightness: c, vocal: c, density: c }, flux: c, wpk: new Float32Array(1600).fill(0.7), pitchData: c,
    events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [{ start: 0, end: DUR, name: 'Song', e: 0.5, color: '#fff' }], bassNotes: [] } as unknown as Analysis;
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  allSongData().clear();
  while (undoDepth()) discardLastUndo();
  useSettings.setState({ set: defaultSettings() });
  setCustomCueTypes([]);
  useApp.setState({ songs: [], activeSong: 0, cueCards: [] });
  useApp.getState().addSong({ id: 'cl-song', name: 'Lanes song', dur: DUR, bpm: 120, nEv: 0, source: '' });
  songDataFor('cl-song').analysis = analysis();
  setActiveSong('cl-song');
  setBuffer(null);
  E.cues = [
    { id: 'a', t: 10, name: 'Wash', dept: 'lighting', notes: '' },
    { id: 'b', t: 50, name: 'Gerbs', dept: 'pyro', notes: '', dur: 25 },
    { id: 'c', t: 75, name: 'Opener', dept: 'video', notes: '' },
  ];
  songDataFor('cl-song').cues = E.cues;
  useApp.setState({ ready: true });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  useApp.setState({ songs: [], activeSong: 0, ready: false, cueCards: [] });
  setCustomCueTypes([]);
  vi.unstubAllGlobals();
});

const render = () => act(() => root.render(<><div className="hdr"><CueLanesCaption /><CueLanesExtras /></div><div data-panel-key="cuelanes"><CueLanesPanel /></div></>));
const lane = (name: string) => [...host.querySelectorAll<HTMLElement>('.cln-row')].find((r) => r.querySelector('.cln-name')?.textContent === name)!;
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
const type = (el: HTMLInputElement, v: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, v);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});

describe('CUE LANES', () => {
  it('the song on top, then a lane a department with its key and count, one playhead through all', () => {
    render();
    expect([...host.querySelectorAll('.cln-row .cln-name')].map((n) => n.textContent)).toEqual(['VIDEO', 'LIGHTING', 'AUDIO', 'PYRO', 'LASER', 'STAGE', 'GENERAL', 'CAMERA']);
    expect([...host.querySelectorAll('.cln-key')].map((k) => k.textContent)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8']);
    expect(lane('PYRO').querySelector('.cln-n')!.textContent).toBe('1');
    expect(host.querySelectorAll('.cln-wave canvas')).toHaveLength(1);
    expect(host.querySelectorAll('.cln-phwrap .playhead')).toHaveLength(1);
    expect(host.querySelector('.hdr')!.textContent).toContain('3 cues · keys 1–8 drop a cue on their lane');
  });

  it('the song on top is the waveform every panel draws: a peak and a core, in the colour scheme [0.68.0]', () => {
    const calls: { fill: string; alpha: number; h: number }[] = [];
    const state: Record<string, unknown> = { fillStyle: '', globalAlpha: 1, fillRect: (_x: number, _y: number, _w: number, h: number) => { calls.push({ fill: String(state.fillStyle), alpha: Number(state.globalAlpha), h }); } };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(new Proxy(state, { get: (o, k) => o[String(k)] ?? (() => undefined) }) as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 300, height: 34, right: 300, bottom: 34, x: 0, y: 0, toJSON: () => ({}) });
    let frame: FrameRequestCallback | null = null;
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frame = cb; return 1; });
    vi.stubGlobal('cancelAnimationFrame', () => {});
    render();
    const stop = startTick();
    act(() => frame!(performance.now() + 100));
    stop();
    // every band holds the same here: low (its bass counted half) : mid : high = 1.5 : 1 : 1
    const fill = waveCss(...bandRgb(wavePaint(defaultSettings().scheme, []), 0, 1.5, 1, 1));
    const wave = calls.filter((c) => c.fill === fill);
    expect(wave.filter((c) => c.alpha === PEAK_ALPHA).length).toBeGreaterThanOrEqual(300);
    expect(wave.filter((c) => c.alpha === 1).length).toBeGreaterThanOrEqual(300);
    vi.restoreAllMocks();
  });

  it('a cue sits on its type\'s lane at its moment; one with a length is a block that long', () => {
    render();
    const wash = lane('LIGHTING').querySelector<HTMLElement>('.cln-cue')!;
    expect(wash.textContent).toBe('Wash');
    expect(wash.style.left).toBe('10%');
    expect(wash.classList.contains('long')).toBe(false);
    const gerbs = lane('PYRO').querySelector<HTMLElement>('.cln-cue')!;
    expect([gerbs.style.left, gerbs.style.width, gerbs.classList.contains('long')]).toEqual(['50%', '25%', true]);
    expect(lane('AUDIO').querySelectorAll('.cln-cue')).toHaveLength(0);
  });

  it('a click on a lane\'s name drops a cue of that type at the playhead', () => {
    render();
    click(lane('LASER').querySelector('.cln-side')!);
    expect(E.cues.filter((c) => c.dept === 'laser')).toHaveLength(1);
    expect(lane('LASER').querySelectorAll('.cln-cue')).toHaveLength(1);
    expect(undoDepth()).toBe(1);
  });

  it('+ TYPE adds a lane with the next key; ✕ on it takes the type away and its cues keep a lane', () => {
    render();
    click([...host.querySelectorAll('.cln-foot .cbtn')].find((b) => b.textContent === '+ TYPE')!);
    const input = host.querySelector<HTMLInputElement>('.cln-typename')!;
    type(input, 'CO2');
    click([...host.querySelectorAll('.cln-foot .cbtn')].find((b) => b.textContent === 'ADD')!);
    expect(lane('CO2').querySelector('.cln-key')!.textContent).toBe('9');
    expect(useSettings.getState().set.cueTypes).toHaveLength(1);
    click(lane('CO2').querySelector('.cln-side')!);
    expect(E.cues.filter((c) => c.dept === 'x-co2')).toHaveLength(1);
    click(lane('CO2').querySelector('.cln-x')!);
    // the ✕ removed the type and dropped no cue of its own
    expect(E.cues.filter((c) => c.dept === 'x-co2')).toHaveLength(1);
    expect(lane('X-CO2').querySelector('.cln-key')).toBeNull();
    expect(lane('X-CO2').querySelectorAll('.cln-cue')).toHaveLength(1);
  });

  it('+ TYPE says why a name is refused', () => {
    render();
    click([...host.querySelectorAll('.cln-foot .cbtn')].find((b) => b.textContent === '+ TYPE')!);
    type(host.querySelector<HTMLInputElement>('.cln-typename')!, 'pyro');
    click([...host.querySelectorAll('.cln-foot .cbtn')].find((b) => b.textContent === 'ADD')!);
    expect(host.querySelector('.cln-why')!.textContent).toBe('PYRO is a cue type already.');
  });

  it('CUE OUT in the header switches the setting', () => {
    render();
    const chip = [...host.querySelectorAll<HTMLElement>('.hdr .tc-follow')].find((b) => b.textContent === 'CUE OUT')!;
    expect(chip.getAttribute('aria-pressed')).toBe('false');
    click(chip);
    expect(useSettings.getState().set.cueOutOn).toBe(true);
    // its MIDI notes [0.64.0] are a switch of their own, and its hover says which way that one is
    expect(useSettings.getState().set.cueMidiOn).toBe(false);
    expect(chip.getAttribute('data-help')).toContain('Cue MIDI notes (off now)');
    act(() => useSettings.getState().update('cueMidiOn', true));
    expect(chip.getAttribute('data-help')).toContain('Cue MIDI notes (on now)');
  });

  it('the lane keys belong to this panel only while it is the one in front', () => {
    render();
    expect(editScope(host.querySelector('.cln-area')).cueLanesActive).toBe(true);
    const other = document.createElement('div');
    other.setAttribute('data-panel-key', 'timeline');
    document.body.append(other);
    expect(editScope(other).cueLanesActive).toBe(false);
    other.remove();
  });

  it('no song: one line', () => {
    useApp.setState({ ready: false });
    render();
    expect(host.querySelector('.cln-empty')!.textContent).toBe('Load a song to lay out its cues.');
  });

  it('every control has specific hover help', () => {
    render();
    click([...host.querySelectorAll('.cln-foot .cbtn')].find((b) => b.textContent === '+ TYPE')!);
    expect(auditHoverHelp(host).map((x) => `${x.help.title}: ${x.help.description}`)).toEqual([]);
  });
});
