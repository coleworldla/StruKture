import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StemsExtras, StemsPanel } from './Stems';
import { attachRealStems, attachStemParts, bumpStems, toggleStemMute, useStems } from '@/engine/stems';
import * as clock from '@/engine/clock';
import { E, allSongData, setActiveSong, songDataFor, type RealStems } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { setBuffer } from '@/engine/clock';
import { useApp } from '@/store/app';
import { auditHoverHelp } from '@/shell/hoverHelpContent';
import { useStemEngine } from '@/engine/stemEngine';
import { setStemsModel, setStemsOn, usePrefs } from '@/persist/prefs';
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

  it('▸ on OTHER opens the parts DeFormer hears in it, each with S, M and → CUES; without them it has strips only', () => {
    const made = realStems();
    const part = { path: '/stems/e_guitar.wav' };
    songDataFor('st-song').stems = { ...made, backend: 'DeFormer', model: 'deformer-m',
      files: { ...made.files, e_guitar: part, piano: { path: '/stems/piano.wav' } },
      buffers: { ...made.buffers, e_guitar: new FakeBuffer(0.2) as unknown as AudioBuffer, piano: new FakeBuffer(0.1) as unknown as AudioBuffer },
      curves: { ...made.curves, e_guitar: made.curves.vocals, piano: made.curves.other } };
    render();
    expect(names()).toEqual(['MASTER', 'DRUMS', 'BASS', 'VOCALS', 'OTHER', 'INSTRUMENTAL']);
    click(row('OTHER').querySelector('.stm-more')!);
    expect(names()).toEqual(['MASTER', 'DRUMS', 'BASS', 'VOCALS', 'OTHER', 'E-GUITAR', 'PIANO', 'INSTRUMENTAL']);
    // OTHER and a part take each other's place
    click(btn('OTHER', 'S'));
    click(btn('E-GUITAR', 'S'));
    expect(useStems.getState()).toMatchObject({ solo: 'E-GUITAR', solos: ['E-GUITAR'] });
    click(btn('DRUMS', 'S'));
    expect(useStems.getState().solo).toBe('DRUMS + E-GUITAR');
    click(btn('OTHER', 'S'));
    expect(useStems.getState().solo).toBe('DRUMS + OTHER');
    click(header('■ FULL MIX')!);
    click(btn('PIANO', 'M'));
    expect(useStems.getState()).toMatchObject({ solo: 'all but PIANO', mutes: ['PIANO'] });
    click([...row('E-GUITAR').querySelectorAll<HTMLElement>('.cbtn')].find((b) => b.textContent === '→ CUES')!);
    expect(E.cues.map((c) => c.name)).toEqual(['E-GUITAR IN', 'E-GUITAR OUT']);
    expect(auditHoverHelp(host).map((x) => `${x.help.title}: ${x.help.description}`)).toEqual([]);
  });

  it('the parts of OTHER are read when it is opened, not with the stems, once', async () => {
    const decode = vi.spyOn(clock, 'decodeAudio').mockImplementation(async () => new FakeBuffer(0.3) as unknown as AudioBuffer);
    const asked: string[] = [];
    const load = async (stem: string) => { asked.push(stem); return new ArrayBuffer(8); };
    const { files } = realStems();
    await attachRealStems('st-song', { jobId: 'j', dir: '/stems', backend: 'DeFormer', model: 'deformer-m',
      files: { ...files, piano: { path: '/stems/piano.wav' }, strings: { path: '/stems/strings.wav' } } }, load);
    expect(asked).toEqual(['drums', 'bass', 'vocals', 'other', 'instrumental']);
    render();
    click(row('OTHER').querySelector('.stm-more')!);
    expect(row('PIANO').querySelector('.stm-note')!.textContent).toBe('loading…');
    expect(btn('PIANO', 'M').getAttribute('aria-disabled')).toBe('true');
    toggleStemMute('PIANO');
    expect(useStems.getState().mutes).toEqual([]);
    await act(async () => { await Promise.all([attachStemParts('st-song', load), attachStemParts('st-song', load)]); });
    expect(asked.slice(5)).toEqual(['piano', 'strings']);
    expect(row('PIANO').querySelector('.stm-note')!.textContent).toBe('DeFormer · medium');
    // made again while a part is soloed: back to the full mix, also with OTHER closed
    click(btn('PIANO', 'S'));
    await act(async () => { await attachRealStems('st-song', { jobId: 'k', dir: '/stems', backend: 'Demucs', model: 'htdemucs', files }, load); bumpStems(); });
    expect(useStems.getState().solo).toBeNull();
    expect(names()).not.toContain('PIANO');
    decode.mockRestore();
  });

  it('one song\'s parts are kept: left while they are read, the rest waits until it is back', async () => {
    const decode = vi.spyOn(clock, 'decodeAudio').mockImplementation(async () => new FakeBuffer(0.3) as unknown as AudioBuffer);
    const { files } = realStems();
    const meta = { jobId: 'j', dir: '/stems', backend: 'DeFormer', model: 'deformer-m', files: { ...files, piano: { path: 'p' }, strings: { path: 's' }, sfx: { path: 'x' } } };
    const bytes = async () => new ArrayBuffer(8);
    const have = (id: string) => Object.keys(songDataFor(id).stems!.buffers);
    const base = ['drums', 'bass', 'vocals', 'other', 'instrumental'];
    await attachRealStems('st-song', meta, bytes);
    await attachRealStems('st-next', meta, bytes);
    // the next song is loaded while the second part arrives
    await attachStemParts('st-song', async (stem) => { if (stem === 'strings') E.songId = 'st-next'; return bytes(); });
    expect(have('st-song')).toEqual([...base, 'piano']);
    await attachStemParts('st-next', bytes);
    expect(have('st-next')).toEqual([...base, 'piano', 'strings', 'sfx']);
    expect(have('st-song')).toEqual(base);
    E.songId = 'st-song';
    await attachStemParts('st-song', async (stem) => (stem === 'sfx' ? null : bytes()));
    expect(have('st-song')).toEqual([...base, 'piano', 'strings']);
    // one that cannot be read is not tried again and again
    const again = vi.fn(bytes);
    await attachStemParts('st-song', again);
    expect(again).not.toHaveBeenCalled();
    decode.mockRestore();
  });

  it('audio let go while it is read (Songs kept decoded) leaves no half set behind: the stems are read whole again', async () => {
    const decode = vi.spyOn(clock, 'decodeAudio').mockImplementation(async () => new FakeBuffer(0.3) as unknown as AudioBuffer);
    const { files } = realStems();
    await attachRealStems('st-song', { jobId: 'j', dir: '/stems', backend: 'Demucs', model: 'htdemucs', files }, async (stem) => {
      if (stem === 'vocals') songDataFor('st-song').stems!.buffers = {};
      return new ArrayBuffer(8);
    });
    expect(songDataFor('st-song').stems!.buffers).toEqual({});
    decode.mockRestore();
  });

  it('a separation running: the header says how far it is, and the button waits', () => {
    useStems.setState({ job: { songId: 'st-song', pct: 42, message: 'separating' } });
    render();
    const b = header(/^CREATING…/)!;
    expect(b.textContent).toBe('CREATING… 42%');
    expect(b.getAttribute('aria-disabled')).toBe('true');
    expect(b.getAttribute('data-help-disabled')).toMatch(/separating/);
  });

  describe('the stem splitter: Demucs or DeFormer, beside CREATE STEMS', () => {
    const before = useStemEngine.getState();
    const maker = () => host.querySelector<HTMLSelectElement>('select.stm-maker');
    const options = () => [...maker()!.options].map((o) => `${o.textContent}${o.disabled ? ' (off)' : ''}`);
    const choose = (v: string) => act(() => { maker()!.value = v; maker()!.dispatchEvent(new Event('change', { bubbles: true })); });
    const engine = (s: Partial<typeof before>) => useStemEngine.setState({ state: 'ready', pythonPath: '/py', stemsDevice: 'cuda', deformerState: 'ready', ...s });
    afterEach(() => { useStemEngine.setState(before); setStemsModel('demucs'); setStemsOn('auto'); useApp.setState({ settingsOpen: false }); });

    it('chooses what the next Create stems separates with, the same choice as in Settings', () => {
      engine({});
      render();
      expect(options()).toEqual(['DEMUCS', 'DEFORMER · MEDIUM', 'DEFORMER · SMALL']);
      expect(maker()!.value).toBe('demucs');
      choose('deformer-m');
      expect(usePrefs.getState().stemsModel).toBe('deformer-m');
      expect(maker()!.value).toBe('deformer-m');
      expect(header(/^CREATE STEMS$/)!.getAttribute('data-help')).toMatch(/with DeFormer/);
      act(() => setStemsModel('deformer-s'));   // from Settings
      expect(maker()!.value).toBe('deformer-s');
      choose('demucs');
      expect(usePrefs.getState().stemsModel).toBe('demucs');
    });

    it('DeFormer not installed yet: its line opens Settings, where it installs, and Demucs stays', () => {
      engine({ deformerState: 'missing' });
      render();
      expect(options()).toEqual(['DEMUCS', 'DEFORMER · INSTALL…']);
      choose('install');
      expect(maker()!.value).toBe('demucs');
      expect(usePrefs.getState().stemsModel).toBe('demucs');
      expect(useApp.getState()).toMatchObject({ settingsOpen: true, stTab: 'models' });
    });

    it('no NVIDIA GPU, or stems set to the CPU: it says what will make them, and why not DeFormer', () => {
      setStemsModel('deformer-m');
      engine({ stemsDevice: 'cpu' });
      render();
      expect(maker()!.value).toBe('demucs');
      expect(options()).toEqual(['DEMUCS', 'DEFORMER · NEEDS AN NVIDIA GPU (off)']);
      act(() => { engine({}); setStemsOn('cpu'); });
      expect(maker()!.value).toBe('demucs');
      expect(options()).toEqual(['DEMUCS', 'DEFORMER · STEMS RUN ON CPU (off)']);
    });

    it('no stem engine: no choice to make', () => {
      render();
      expect(maker()).toBeNull();
    });

    it('has its own hover help in every state', () => {
      engine({});
      render();
      expect(auditHoverHelp(host).map((x) => `${x.help.title}: ${x.help.description}`)).toEqual([]);
      act(() => engine({ deformerState: 'missing' }));
      expect(auditHoverHelp(host).map((x) => `${x.help.title}: ${x.help.description}`)).toEqual([]);
    });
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
