import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CueSheetExtras, CueSheetPanel } from './CueSheet';
import { useApp, type Song } from '@/store/app';
import { allSongData, E, setActiveSong, songDataFor, type Cue } from '@/engine/state';
import { clearCueNote, cueColor, setCueNote } from '@/engine/cues';
import { auditHoverHelp, resolveHoverHelp } from '@/shell/hoverHelpContent';
import type { Analysis } from '@/engine/analysis';

/** CUE SHEET's seams of 0.40.0: a cue's own colour, where it came from, the ADOPT / REAPER note line. */
let host: HTMLDivElement;
let root: Root;
const SONG = 'song_cuesheet0001';

const song = (): Song => ({ id: SONG, name: 'Cue Song', dur: 200, bpm: 124, nEv: null, tcOffset: '00:00:00:00', source: 'C:\\Show\\Cue Song.wav', jobs: { stems: '—', analyze: '—', midi: '—', cues: '—' } });
const analysis = () => ({ dur: 200, beats: [], downbeats: [], sections: [], events: { KICK: [], SNARE: [], HAT: [] } }) as unknown as Analysis;

const plain: Cue = { id: 'c_plain', t: 10, name: 'LX · Intro', dept: 'lighting', notes: '' };
const rb: Cue = { id: 'c_rb', t: 61, name: 'A · Drop', dept: 'general', notes: '', color: '#ff007f', src: { kind: 'rb', key: 'hot:A', ms: 61000, trimMs: 0, name: 'A · Drop', dept: 'general' } };
const linked: Cue = { id: 'c_link', t: 90, name: 'Mine', dept: 'video', notes: '', src: { kind: 'reaper', key: 'm3' } };

/** the colour as the DOM writes it back */
const asDom = (c: string) => { const el = document.createElement('div'); el.style.background = c; return el.style.background; };
const asText = (c: string) => { const el = document.createElement('div'); el.style.color = c; return el.style.color; };
const rowOf = (name: string) => [...host.querySelectorAll<HTMLElement>('.cs-row')].find((r) => r.querySelector('.cs-name')?.textContent === name)!;

function render(cues: Cue[]): void {
  songDataFor(SONG).analysis = analysis();
  songDataFor(SONG).cues = cues.map((c) => ({ ...c, src: c.src ? { ...c.src } : undefined }));
  setActiveSong(SONG);
  act(() => root.render(<div className="panel" data-panel-key="cuesheet"><CueSheetExtras /><CueSheetPanel /></div>));
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  allSongData().clear();
  useApp.setState({ songs: [song()], activeSong: 0, ready: true, cueFilter: null, cueQuery: '' });
  clearCueNote();
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setActiveSong(null);
  allSongData().clear();
  clearCueNote();
  vi.unstubAllGlobals();
});

describe('CUE SHEET [0.40.0]', () => {
  it('an adopted cue\'s row and bar are drawn in rekordbox\'s colour; its department keeps the department\'s', () => {
    render([plain, rb, linked]);
    const r = rowOf('A · Drop');
    expect((r.querySelector('.cs-bar > div') as HTMLElement).style.background).toBe(asDom('#ff007f'));
    const dept = r.querySelector('.cs-dept') as HTMLElement;
    expect(dept.style.color).toBe(asText(cueColor('general')));
    expect(dept.style.color).not.toBe(asText('#ff007f'));
    expect((dept.querySelector('.cs-chipdot') as HTMLElement).style.background).toBe(asDom(cueColor('general')));
    // a plain cue: its department's colour everywhere
    const p = rowOf('LX · Intro');
    expect((p.querySelector('.cs-bar > div') as HTMLElement).style.background).toBe(asDom(cueColor('lighting')));
  });

  it('the row\'s hover help says where the cue came from — an export-linked cue says nothing of it', () => {
    render([plain, rb, linked]);
    expect(resolveHoverHelp(rowOf('A · Drop'))!.description).toContain('From rekordbox (hot cue A) — ADOPT CUES again moves it with rekordbox');
    const own = resolveHoverHelp(rowOf('Mine'))!.description;
    expect(own).not.toContain('From REAPER');
    expect(own).not.toContain('From rekordbox');
    expect(resolveHoverHelp(rowOf('LX · Intro'))!.description).toBe('Move the playhead to 0:10.00 and open this cue’s card to edit its name, department, time and notes.');
  });

  it('the note line shows this song\'s last ADOPT / REAPER note with its lines, and ✕ hides it', () => {
    render([plain, rb]);
    expect(host.querySelector('.cs-note')).toBeNull();
    act(() => setCueNote({ songId: 'song_other', text: 'adopted 2 cues', warn: false, lines: [] }));
    expect(host.querySelector('.cs-note')).toBeNull();
    act(() => setCueNote({ songId: SONG, text: 'adopted 3 cues from rekordbox', warn: true, lines: ['cue 05 is now 08 — export the CSV again for the crew', 'LightAct cue trigger 1.2.3 still fires at 1:02.40'] }));
    const note = host.querySelector('.cs-note')!;
    expect(note.classList.contains('warn')).toBe(true);
    expect(note.textContent).toContain('adopted 3 cues from rekordbox');
    expect([...note.querySelectorAll('.cs-note-line')].map((l) => l.textContent)).toEqual(['cue 05 is now 08 — export the CSV again for the crew', 'LightAct cue trigger 1.2.3 still fires at 1:02.40']);
    expect(auditHoverHelp(host)).toEqual([]);
    act(() => (host.querySelector('.cs-note-x') as HTMLElement).click());
    expect(host.querySelector('.cs-note')).toBeNull();
  });

  it('no cues yet: the empty state names ADOPT CUES and FROM REAPER too', () => {
    render([]);
    const empty = host.querySelector('.cs-empty')!.textContent!;
    expect(empty).toContain('GENERATE to seed cues from sections and energy peaks — or bring the DJ\'s rekordbox cues in with ADOPT CUES, or a REAPER project\'s markers with FROM REAPER.');
  });

  it('every control has its own hover help', () => {
    render([plain, rb, linked]);
    expect(auditHoverHelp(host)).toEqual([]);
    act(() => useApp.setState({ cueQuery: 'drop' }));
    expect(auditHoverHelp(host)).toEqual([]);
    expect(E.cues).toHaveLength(3);
  });
});
