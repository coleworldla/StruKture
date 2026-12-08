import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LS } from './local';

const defaults = { grid: true, tempo: true, sections: true };
const loadPrefs = () => import('./prefs');

beforeEach(() => { vi.resetModules(); localStorage.removeItem(LS.prefs); });
afterEach(() => { localStorage.removeItem(LS.prefs); vi.restoreAllMocks(); });

describe('per-editor visibility preferences', () => {
  it('defaults every layer on for old preferences and retains existing unrelated settings', async () => {
    localStorage.setItem(LS.prefs, JSON.stringify({ home: 'C:/Shows', recent: ['C:/Shows/Set.struk'], snSnap: false, snGrid: 0.25 }));
    const { usePrefs } = await loadPrefs();
    expect(usePrefs.getState().editorVisibility).toEqual({ notes: defaults, keyframes: defaults });
    expect(usePrefs.getState().home).toBe('C:/Shows');
    expect(usePrefs.getState().snSnap).toBe(false); expect(usePrefs.getState().snGrid).toBe(0.25);
  });

  it('updates layers independently in each editor and restores them after a preferences reload', async () => {
    const { usePrefs, setEditorVisibility } = await loadPrefs();
    usePrefs.setState({ home: 'C:/Shows', snSnap: false, snGrid: 0.5 });
    setEditorVisibility('notes', { grid: false });
    expect(usePrefs.getState().editorVisibility).toEqual({ notes: { ...defaults, grid: false }, keyframes: defaults });
    setEditorVisibility('notes', { tempo: false });
    setEditorVisibility('keyframes', { sections: false });
    const expected = { notes: { grid: false, tempo: false, sections: true }, keyframes: { grid: true, tempo: true, sections: false } };
    expect(usePrefs.getState().editorVisibility).toEqual(expected);
    const saved = JSON.parse(localStorage.getItem(LS.prefs)!);
    expect(saved.editorVisibility).toEqual(expected); expect(saved.home).toBe('C:/Shows');
    expect(saved.snSnap).toBe(false); expect(saved.snGrid).toBe(0.5);
    vi.resetModules();
    const reloaded = await loadPrefs();
    expect(reloaded.usePrefs.getState().editorVisibility).toEqual(expected);
    reloaded.setEditorVisibility('notes', { grid: true });
    expect(reloaded.usePrefs.getState().editorVisibility.notes).toEqual({ grid: true, tempo: false, sections: true });
    expect(reloaded.usePrefs.getState().editorVisibility.keyframes).toEqual(expected.keyframes);
  });

  it('fills missing layers and ignores malformed stored flags rather than hiding layers accidentally', async () => {
    localStorage.setItem(LS.prefs, JSON.stringify({ editorVisibility: { notes: { grid: false, tempo: 'false', sections: null }, keyframes: { tempo: false } } }));
    const { usePrefs } = await loadPrefs();
    expect(usePrefs.getState().editorVisibility).toEqual({ notes: { grid: false, tempo: true, sections: true }, keyframes: { grid: true, tempo: false, sections: true } });
    vi.resetModules(); localStorage.setItem(LS.prefs, JSON.stringify({ editorVisibility: null }));
    expect((await loadPrefs()).usePrefs.getState().editorVisibility).toEqual({ notes: defaults, keyframes: defaults });
  });

  it('accepts only boolean patch fields and does not mutate the prior preference snapshot', async () => {
    const { usePrefs, setEditorVisibility, readEditorVisibility } = await loadPrefs();
    for (const saved of [undefined, null, false, 'hidden', [], { notes: null, keyframes: 0 }]) {
      expect(readEditorVisibility(saved)).toEqual({ notes: defaults, keyframes: defaults });
    }
    const prior = usePrefs.getState().editorVisibility;
    setEditorVisibility('notes', { grid: 'false' as unknown as boolean, sections: null as unknown as boolean, tempo: false });
    expect(usePrefs.getState().editorVisibility.notes).toEqual({ grid: true, tempo: false, sections: true });
    expect(prior).toEqual({ notes: defaults, keyframes: defaults });
  });

  it('changes visibility without changing authored notes, keys, cues or the song tempo data', async () => {
    const { setEditorVisibility, usePrefs } = await loadPrefs();
    const { E, setActiveSong, songDataFor } = await import('@/engine/state');
    const data = songDataFor('visibility-test');
    data.tempoMap = [{ start: 0, bpm: 120, anchor: 0.2 }, { start: 12, bpm: 138, anchor: 12.1 }];
    const curve = new Float32Array(900);
    data.analysis = {
      dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: [0.2, 0.7], downbeats: [0.2], tempoMap: data.tempoMap,
      C: { full: curve, low: curve, bass: curve, mid: curve, high: curve, pitch: curve, energy: curve, brightness: curve, vocal: curve, density: curve },
      flux: curve, wpk: curve, pitchData: curve, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [],
    };
    setActiveSong('visibility-test');
    E.notes = [{ id: 'note', lane: 0, start: 12.4, dur: 3.5, label: 'Hit', velocity: 0.8, curve: 'hold' }];
    E.kfTracks = [{ id: 'keys', name: 'Dimmer', addr: '/dimmer', color: '#fff', smooth: true, keys: [[1, 0.5], [4, 1]] }];
    E.cues = [{ id: 'cue', t: 12.6, name: 'Go', dept: 'Lights', notes: '' }];
    const musicalState = () => JSON.stringify({ analysis: E.A, notes: E.notes, keys: E.kfTracks, cues: E.cues, tempo: data.tempoMap });
    const before = musicalState(), revision = usePrefs.getState().rev;
    setEditorVisibility('notes', { grid: false, tempo: false, sections: false });
    setEditorVisibility('keyframes', { grid: false, tempo: false, sections: false });
    expect(musicalState()).toBe(before);
    expect(usePrefs.getState().rev).toBeGreaterThan(revision);
  });
});
