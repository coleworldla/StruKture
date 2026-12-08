/**
 * The show-day pieces of 0.59.0: the set's clocks in SET TRACKER, CUE CALLER's COLUMNS, and PAPERWORK.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clockAfter, setRemainingSec, type TrackerRow } from './setTracker';
import { paperworkHtml, type PaperSong } from './paperwork';
import { setCustomCueTypes } from './cueTypes';
import { resetCueCallerForTest } from './cueCaller';
import { E, type Cue } from './state';
import type { Analysis } from './analysis';
import { CueCallerPanel } from '@/panels/CueCaller';
import { setCueCallerColumns, setCueCallerDepts, usePrefs } from '@/persist/prefs';
import { auditHoverHelp } from '@/shell/hoverHelpContent';

const row = (i: number, status: TrackerRow['status'], dur: number | null, local: number | null = null): TrackerRow =>
  ({ i, name: `Song ${i + 1}`, tc: '', start: 0, end: 0, dur, status, progress: null, local, startsIn: null });

describe('the set\'s clocks', () => {
  it('what is left of the song that plays, plus every song after it', () => {
    expect(setRemainingSec([row(0, 'done', 200), row(1, 'playing', 240, 60), row(2, 'next', 180), row(3, 'queued', 300)])).toBe(180 + 180 + 300);
  });
  it('fillers and songs with no audio or no length are not counted', () => {
    expect(setRemainingSec([row(0, 'playing', 100, 40), row(1, 'filler', 30), row(2, 'missing', 500), row(3, 'unset', null), row(4, 'queued', 200)])).toBe(60 + 200);
  });
  it('nothing playing: the songs not done yet; no lengths at all: unknown', () => {
    expect(setRemainingSec([row(0, 'done', 200), row(1, 'queued', 100), row(2, 'unset', 50)])).toBe(150);
    expect(setRemainingSec([row(0, 'unset', null)])).toBeNull();
    expect(setRemainingSec([])).toBeNull();
  });
  it('a song past its length leaves nothing of itself', () => {
    expect(setRemainingSec([row(0, 'playing', 100, 130), row(1, 'queued', 20)])).toBe(20);
  });
  it('the set ends that long from now, as a time of day', () => {
    expect(clockAfter(90 * 60, new Date(2026, 10, 10, 21, 45, 30))).toBe('23:15');
    expect(clockAfter(30 * 60, new Date(2026, 10, 10, 23, 45, 0))).toBe('00:15');
  });
});

describe('PAPERWORK', () => {
  const cue = (t: number, name: string, dept: string, extra: Partial<Cue> = {}): Cue => ({ id: name, t, name, dept, notes: '', ...extra });
  const songs: PaperSong[] = [
    { name: 'Opener', dur: 200, bpm: 128, tcOffset: '01:00:00:00', cues: [cue(30, 'Chorus hit', 'lighting'), cue(10, 'Intro look', 'lighting', { notes: 'slow <fade>' }), cue(30, 'Gerbs', 'pyro', { dur: 3 })] },
    { name: 'Second & last', dur: 100, bpm: null, tcOffset: '', cues: [cue(5, 'Wash', 'lighting'), cue(50, 'Jets', 'x-co2')] },
    { name: 'Punt', dur: null, bpm: null, tcOffset: '', filler: true, cues: [] },
    { name: 'No cues', dur: 60, bpm: 100, tcOffset: '02:00:00:00', cues: [] },
  ];
  beforeEach(() => setCustomCueTypes([{ id: 'x-co2', name: 'CO2', color: '#4dd0e1' }]));
  afterEach(() => setCustomCueTypes([]));
  const html = () => paperworkHtml({ show: 'Summer <Tour>', fps: '30', songs, made: '10 Nov 2026' });
  const sections = () => [...html().matchAll(/<section><h1>(.*?)<\/h1>/g)].map((m) => m[1]);

  it('the set list, a cue sheet a song that has cues, then a sheet a cue type that has cues — fillers left out', () => {
    expect(sections()).toEqual(['Set list', 'Opener', 'Second &amp; last', 'LIGHTING', 'PYRO', 'CO2']);
  });
  it('the set list totals the songs, their length and their cues', () => {
    expect(html()).toContain('<td>3 songs</td><td class="m">6:00</td><td></td><td></td><td class="m">5</td>');
    expect(html()).toContain('<td class="m">01:00:00:00</td>');
  });
  it('a song\'s cues are in time order, numbered as in the song, with the timecode its TC offset gives and a length when it has one', () => {
    const opener = html().split('<section><h1>Opener</h1>')[1].split('</section>')[0];
    expect([...opener.matchAll(/<td class="n">(\d+)<\/td><td class="m">([^<]+)<\/td>.*?<td class="nm">([^<]+)<\/td><td class="m">([^<]*)<\/td>/g)].map((m) => m.slice(1, 5)))
      .toEqual([['1', '01:00:10:00', 'Intro look', ''], ['2', '01:00:30:00', 'Chorus hit', ''], ['3', '01:00:30:00', 'Gerbs', '3.0 s']]);
  });
  it('a type\'s sheet keeps each cue\'s number in its song', () => {
    const pyro = html().split('<section><h1>PYRO</h1>')[1].split('</section>')[0];
    expect(pyro).toContain('<h2>Opener <span>01:00:00:00</span></h2>');
    expect(pyro).toContain('<td class="n">3</td>');
    expect(pyro).not.toContain('Second');
  });
  it('nothing typed into the show can break the page', () => {
    expect(html()).toContain('<title>Summer &lt;Tour&gt; — paperwork</title>');
    expect(html()).toContain('slow &lt;fade&gt;');
    expect(html()).not.toContain('<fade>');
  });
});

describe('CUE CALLER › COLUMNS', () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    resetCueCallerForTest();
    E.songId = 'song-1';
    E.A = { beatDur: 0.5 } as Analysis;
    E.cues = [
      { id: 'a', t: 6, name: 'Wash', dept: 'lighting', notes: '' }, { id: 'b', t: 40, name: 'Chase', dept: 'lighting', notes: '' },
      { id: 'c', t: 20, name: 'Gerbs', dept: 'pyro', notes: '' }, { id: 'd', t: 30, name: 'Jets', dept: 'x-co2', notes: '' },
    ];
    setCustomCueTypes([{ id: 'x-co2', name: 'CO2', color: '#4dd0e1' }]);
    setCueCallerDepts([]);
    setCueCallerColumns(true);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    setCueCallerColumns(false);
    setCustomCueTypes([]);
    resetCueCallerForTest();
    E.cues = []; E.A = null; E.songId = null;
    vi.unstubAllGlobals();
  });
  const cols = () => [...host.querySelectorAll<HTMLElement>('.cc-col')].map((c) => [c.querySelector('.cc-colname')!.textContent, c.querySelector('.cc-colword')!.textContent, c.querySelector('.cc-colwhat')!.textContent]);

  it('a column a department that has cues, each on its own next cue: STANDBY inside the lead, NEXT beyond it', () => {
    act(() => root.render(<CueCallerPanel />));
    // the playhead at 0, a lead of 4 bars = 8 s: LIGHTING's first cue (6 s) is on STANDBY, the others are NEXT
    expect(cols()).toEqual([['LIGHTING', 'STANDBY', '1 · Wash'], ['PYRO', 'NEXT', '2 · Gerbs'], ['CO2', 'NEXT', '3 · Jets']]);
    expect(host.querySelector('.cc-big')).toBeNull();
    // what follows in a column: LIGHTING's later cue
    expect(host.querySelector('.cc-col .cc-colnext')!.textContent).toContain('4 · Chase');
  });

  it('a show\'s own cue type can be the only one this computer calls', () => {
    setCueCallerDepts(['x-co2']);
    expect(usePrefs.getState().cueCallerDepts).toEqual(['x-co2']);
    act(() => root.render(<CueCallerPanel />));
    expect(cols().map((c) => c[0])).toEqual(['CO2']);
  });

  it('COLUMNS off: the one big call again; every control keeps its hover help', () => {
    act(() => root.render(<CueCallerPanel />));
    expect(auditHoverHelp(host)).toEqual([]);
    const chip = [...host.querySelectorAll<HTMLElement>('.cc-chip')].find((b) => b.textContent === 'COLUMNS')!;
    expect(chip.getAttribute('aria-pressed')).toBe('true');
    act(() => chip.click());
    expect(usePrefs.getState().cueCallerColumns).toBe(false);
    expect(host.querySelector('.cc-big')).not.toBeNull();
    expect(host.querySelector('.cc-cols')).toBeNull();
  });
});
