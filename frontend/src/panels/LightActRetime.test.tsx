/**
 * LIGHTACT BRIDGE › TIMECODE & ORDER [0.59.12] on screen: each song's timeline with its Start TC now → then (and why one is
 * blocked), each group's timelines as they are → as they will be, the LAST song on top by default, FIRST SONG ON TOP /
 * KEEP THE ORDER, and the write button's count.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LightActRetimeView } from './LightActRetime';
import { useLightAct } from '@/engine/lightactStore';
import { useLightActTimelines } from '@/engine/lightactTimelinesStore';
import { useApp } from '@/store/app';
import type { LaCatalog, LaCue } from '@/engine/lightactTypes';

const cue = (id: number, name: string, seconds: number, tc_mode = 0, tc_seconds = 0): LaCue => ({ id, osc_id: id + 1, name, seconds, length: 10, numbers: null, ours: false, tc_mode, tc_seconds });
const CATALOG = {
  schema: 'lightact.curve-targets.v1', project_sha256: 'x', project_path: 'C:\\Show\\Show.la', lightact_version: '4.16.5-0-g99f45723d', writer_version: '4.16.5-0-g99f45723d', notes: [],
  groups: [{ id: 1, name: 'Show', timelines: [{ id: 2, name: 'Pre-show' }, { id: 10, name: 'Alpha' }, { id: 11, name: 'Bravo' }] }],
  timelines: [
    { group_id: 1, group: 'Show', timeline_id: 2, name: 'Pre-show', length_seconds: 60, cues: [cue(3, 'Section 1', 0)] },
    { group_id: 1, group: 'Show', timeline_id: 10, name: 'Alpha', length_seconds: 200, cues: [cue(20, 'intro', 0, 1, 3600), cue(22, 'my cue', 60)] },
    { group_id: 1, group: 'Show', timeline_id: 11, name: 'Bravo', length_seconds: 200, cues: [cue(30, 'Section 1', 0)] },
  ],
  timeline_format: { measured: true, evidence: null, builds: ['4.16.5-0-g99f45723d'], writable: true, time_tolerance: { relative: 2 ** -24, absolute: 1e-8 }, note: null },
} as unknown as LaCatalog;

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  useApp.setState({ songs: [], activeSong: 0 });
  for (const [name, tc] of [['Bravo', '01:00:00:00'], ['Alpha', '02:00:00:00'], ['Delta', '03:00:00:00']] as const) {
    const i = useApp.getState().addSong({ name, dur: 200, bpm: 120, nEv: 0, source: '' }, { activate: false });
    useApp.getState().updateSong(i, { tcOffset: tc });
  }
  useLightAct.setState({ catalog: CATALOG, error: null, busy: null } as never);
  useLightActTimelines.setState({ open: true, mode: 'retime', top: 'last', choices: {}, job: null, retimeResult: null });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  useLightAct.setState({ catalog: null } as never);
  useApp.setState({ songs: [], activeSong: 0 });
});

const rows = () => [...host.querySelectorAll('.lt-song')].map((r) => `${r.querySelector('.lt-name')!.textContent} | ${r.querySelector('.lt-act')!.textContent} | ${r.querySelector('.lt-sum')!.textContent}`);
const order = () => [...host.querySelectorAll('.lt-order-list:not(.was) li')].map((li) => li.textContent);
const button = (label: string) => [...host.querySelectorAll<HTMLElement>('.cbtn, .tc-follow')].find((b) => b.textContent!.startsWith(label))!;

describe('TIMECODE & ORDER', () => {
  it('each song\'s timeline and its Start TC now → then; a song with no timeline says so', () => {
    act(() => root.render(<LightActRetimeView />));
    expect(rows()).toEqual([
      'Bravo | SET TC | "Bravo" · Start TC none → 01:00:00:00',
      'Alpha | MOVE TC | "Alpha" · Start TC 01:00:00:00 → 02:00:00:00',
      'Delta | BLOCKED | no timeline in LightAct carries it yet — CREATE TIMELINES makes one',
    ]);
    expect(button('WRITE TIMECODE & ORDER').textContent).toBe('WRITE TIMECODE & ORDER · 3');
  });

  it('the order: the LAST song on top by default, the others below; FIRST SONG ON TOP and KEEP THE ORDER', () => {
    act(() => root.render(<LightActRetimeView />));
    expect(order()).toEqual(['Alpha', 'Bravo', 'Pre-show']);
    expect(button('LAST SONG ON TOP').className).toContain(' on');
    act(() => button('FIRST SONG ON TOP').click());
    expect(order()).toEqual(['Bravo', 'Alpha', 'Pre-show']);
    act(() => button('KEEP THE ORDER').click());
    expect(host.querySelectorAll('.lt-order')).toHaveLength(0);
    expect(button('WRITE TIMECODE & ORDER').textContent).toBe('WRITE TIMECODE & ORDER · 2');
  });
});
