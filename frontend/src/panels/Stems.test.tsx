import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StemsExtras, StemsPanel } from './Stems';
import { useStems } from '@/engine/stems';
import { E, allSongData, setActiveSong, songDataFor, type RealStems } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { setBuffer } from '@/engine/clock';
import { useApp } from '@/store/app';
import { auditHoverHelp } from '@/shell/hoverHelpContent';
import { discardLastUndo, undoDepth } from '@/engine/notes';

/** The STEMS panel [0.59.0]: MASTER and the stems as waveform rows, S / M, → CUES, CREATE STEMS in the header. */
let host: HTMLDivElement;
let root: Root;
const DUR = 60, FPS = 30, SR = 100;

class FakeBuffer {
  numberOfChannels = 2; length = SR * DUR; sampleRate = SR; duration = DUR;
  private d: Float32Array;
  constructor(level: number) { this.d = new Float32Array(SR * DUR).fill(level); }
  getChannelData(): Float32Array { return this.d; }
}
function analysis(): Analysis {
  const c = new Float32Array(DUR * FPS).fill(0.5);
  return { dur: DUR, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 120, beats: [], downbeats: [0],
    C: { full: c, low: c, bass: c, mid: c, high: c, pitch: c, energy: c, brightness: c, vocal: c, density: c }, flux: c, wpk: new Float32Array(1600).fill(0.7), pitchData: c,
    events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [{ start: 0, end: DUR, name: 'Song', e: 0.5, color: '#fff' }], bassNotes: [] } as unknown as Analysis;
}
function realStems(): RealStems {
  const keys = ['drums', 'bass', 'vocals', 'other', 'instrumental'];
  const all = new Float32Array(DUR * FPS).fill(1);
  const vox = new Float32Array(DUR * FPS); vox.fill(1, 10 * FPS, 30 * FPS);
  return {
    jobId: 'j', dir: '/stems', backend: 'Demucs', model: 'htdemucs', files: Object.fromEntries(keys.map((k) => [k, { path: `/stems/${k}.wav` }])),
    buffers: Object.fromEntries(keys.map((k) => [k, new FakeBuffer(0.4)])) as unknown as RealStems['buffers'],
    curves: Object.fromEntries(keys.map((k) => [k, { energy: k === 'vocals' ? vox : all, low: all, high: all }])),
  };
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('AudioBuffer', class { numberOfChannels: number; length: number; sampleRate: number; private d: Float32Array;
    constructor(o: { numberOfChannels: number; length: number; sampleRate: number }) { this.numberOfChannels = o.numberOfChannels; this.length = o.length; this.sampleRate = o.sampleRate; this.d = new Float32Array(o.length); }
    getChannelData(): Float32Array { return this.d; } });
  allSongData().clear();
  while (undoDepth()) discardLastUndo();
  useApp.setState({ songs: [], activeSong: 0 });
  useApp.getState().addSong({ id: 'st-song', name: 'Stems song', dur: DUR, bpm: 120, nEv: 0, source: '' });
  songDataFor('st-song').analysis = analysis();
  setActiveSong('st-song');
  setBuffer(null);
  E.cues = [];
  useApp.setState({ ready: true });
  useStems.setState({ solo: null, solos: [], mutes: [], job: null });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  useApp.setState({ songs: [], activeSong: 0, ready: false });
  vi.unstubAllGlobals();
});

const render = () => act(() => root.render(<><div className="hdr"><StemsExtras /></div><StemsPanel /></>));
const names = () => [...host.querySelectorAll('.stm-row .stm-name')].map((n) => n.textContent);
const row = (name: string) => [...host.querySelectorAll<HTMLElement>('.stm-group')].find((g) => g.querySelector('.stm-name')!.textContent === name)!;
const btn = (name: string, text: string) => [...row(name).querySelectorAll<HTMLElement>('.stm-btn')].find((b) => b.textContent === text)!;
const header = (text: string | RegExp) => [...host.querySelectorAll<HTMLElement>('.hdr .cbtn')].find((b) => (typeof text === 'string' ? b.textContent === text : text.test(b.textContent ?? '')));
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });

describe('STEMS rows', () => {
  it('MASTER on top, then each stem, a waveform canvas a row, one playhead through all of them', () => {
    render();
    expect(names()).toEqual(['MASTER', 'DRUMS', 'BASS', 'VOCALS', 'OTHER', 'INSTRUMENTAL']);
    expect(host.querySelectorAll('.stm-wave canvas')).toHaveLength(6);
    expect(host.querySelectorAll('.stm-phwrap .playhead')).toHaveLength(1);
    // MASTER has no S or M; INSTRUMENTAL (a view of the other stems) no M
    expect(row('MASTER').querySelectorAll('.stm-btn')).toHaveLength(0);
    expect(row('INSTRUMENTAL').querySelectorAll('.stm-btn')).toHaveLength(1);
    expect(row('DRUMS').querySelectorAll('.stm-btn')).toHaveLength(2);
  });

  it('without separated stems: derived rows, S works alone, M is off and says why, no → CUES, CREATE STEMS is the header\'s button', () => {
    render();
    expect(row('DRUMS').querySelector('.stm-note')!.textContent).toBe('derived from the analysis');
    expect(btn('DRUMS', 'M').getAttribute('aria-disabled')).toBe('true');
    expect(btn('DRUMS', 'M').getAttribute('data-help-disabled')).toMatch(/CREATE STEMS/);
    click(btn('DRUMS', 'M'));
    expect(useStems.getState().mutes).toEqual([]);
    expect(host.textContent).not.toContain('→ CUES');
    expect(header('CREATE STEMS')).toBeTruthy();
    click(btn('DRUMS', 'S'));
    expect(useStems.getState().solo).toBe('DRUMS');
    expect(btn('DRUMS', 'S').getAttribute('aria-pressed')).toBe('true');
    // FULL MIX appears while a part is heard, and ends it
    click(header('■ FULL MIX')!);
    expect(useStems.getState().solo).toBeNull();
    expect(header('■ FULL MIX')).toBeUndefined();
  });

  it('with separated stems: S adds up, M takes one out, the header offers CREATE AGAIN', () => {
    songDataFor('st-song').stems = realStems();
    render();
    expect(row('DRUMS').querySelector('.stm-note')!.textContent).toBe('separated · htdemucs');
    click(btn('DRUMS', 'S'));
    click(btn('BASS', 'S'));
    expect(useStems.getState().solo).toBe('DRUMS + BASS');
    expect([btn('DRUMS', 'S'), btn('BASS', 'S'), btn('VOCALS', 'S')].map((b) => b.getAttribute('aria-pressed'))).toEqual(['true', 'true', 'false']);
    click(header('■ FULL MIX')!);
    click(btn('VOCALS', 'M'));
    expect(useStems.getState()).toMatchObject({ solo: 'all but VOCALS', mutes: ['VOCALS'] });
    expect(btn('VOCALS', 'M').getAttribute('aria-pressed')).toBe('true');
    expect(header('↻ CREATE AGAIN')).toBeTruthy();
  });

  it('→ CUES on a stem that comes in and goes out writes its IN / OUT cues', () => {
    songDataFor('st-song').stems = realStems();
    render();
    const cues = [...row('VOCALS').querySelectorAll<HTMLElement>('.cbtn')].find((b) => b.textContent === '→ CUES')!;
    click(cues);
    expect(E.cues.map((c) => `${c.name}@${c.t}`)).toEqual(['VOCALS IN@10', 'VOCALS OUT@30']);
  });

  it('▸ opens a stem\'s analysis strips under its row', () => {
    render();
    expect(host.querySelectorAll('.stm-sub')).toHaveLength(0);
    click(row('DRUMS').querySelector('.stm-more')!);
    expect([...row('DRUMS').querySelectorAll('.stm-subname')].map((n) => n.textContent)).toEqual(['Kick', 'Snare', 'Hats', 'Density']);
    click(row('DRUMS').querySelector('.stm-more')!);
    expect(host.querySelectorAll('.stm-sub')).toHaveLength(0);
  });

  it('a separation running: the header says how far it is, and the button waits', () => {
    useStems.setState({ job: { songId: 'st-song', pct: 42, message: 'separating' } });
    render();
    const b = header(/^CREATING…/)!;
    expect(b.textContent).toBe('CREATING… 42%');
    expect(b.getAttribute('aria-disabled')).toBe('true');
    expect(b.getAttribute('data-help-disabled')).toMatch(/separating/);
  });

  it('no song: one line, no rows', () => {
    useApp.setState({ ready: false });
    render();
    expect(host.querySelector('.stm-empty')!.textContent).toBe('Load a song to see its stems.');
    expect(host.querySelectorAll('.stm-row')).toHaveLength(0);
  });

  it('every control has specific hover help, with and without separated stems', () => {
    render();
    click(row('BASS').querySelector('.stm-more')!);
    expect(auditHoverHelp(host).map((x) => `${x.help.title}: ${x.help.description}`)).toEqual([]);
    act(() => { songDataFor('st-song').stems = realStems(); useStems.setState((s) => ({ rev: s.rev + 1 })); });
    click(btn('DRUMS', 'S'));
    expect(auditHoverHelp(host).map((x) => `${x.help.title}: ${x.help.description}`)).toEqual([]);
  });
});
