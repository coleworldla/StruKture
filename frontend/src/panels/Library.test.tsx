import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LibraryPanel } from './Library';
import { allSongData, E, setActiveSong, songDataFor, type KfTrack, type ParameterGroup } from '@/engine/state';
import { useApp } from '@/store/app';
import { emptyReuseLibrary, getReuseLibrary, setProjectReuseLibrary } from '@/engine/reuseLibraryStore';
import { captureMove } from '@/engine/movesLibrary';
import { captureSnapshot } from '@/engine/snapshots';
import { clearHistory, undo, undoDepth } from '@/engine/notes';
import { bumpKeyframes } from '@/engine/keyframes';
import { kfUi } from '@/engine/drawKf';
import { captureSongTemplate } from '@/engine/songTemplateStore';
import { useLightAct } from '@/engine/lightactStore';
import { restoreMappings } from '@/engine/routing';
import type { SavedMove } from '@/engine/reuseTypes';
import { movePresets } from '@/engine/movePresets';
import { focusLibrary, useViewFocus } from '@/engine/viewFocus';

let root: Root, host: HTMLDivElement, move: SavedMove;
const lane = (id: string): KfTrack => ({ id, name: id, addr: '', color: '#fff', smooth: false, keys: [[0, 0.3], [80, 0.3]] });
function mount(scope: 'project' | 'builtin' = 'project') { act(() => root.render(<LibraryPanel />)); if (scope === 'project') choose('Library scope', 'project'); }
function click(text: string) { const b = [...host.querySelectorAll('button')].find((b) => b.textContent === text); if (!b) throw new Error(`Missing ${text}: ${host.textContent}`); act(() => b.click()); }
function choose(label: string, value: string) { const s = host.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!; act(() => { s.value = value; s.dispatchEvent(new Event('change', { bubbles: true })); }); }
function input(label: string, value: string) { const i = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!; act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(i, value); i.dispatchEvent(new Event('input', { bubbles: true })); }); }
function pick(name: string) { const b = [...host.querySelectorAll<HTMLButtonElement>('.reuse-entry')].find((b) => b.textContent?.includes(name))!; act(() => b.click()); }
function check(text: string) { const i = [...host.querySelectorAll('label')].find((l) => l.textContent?.trim() === text)!.querySelector('input')!; act(() => i.click()); }
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); clearHistory(); allSongData().clear(); localStorage.clear();
  setProjectReuseLibrary(emptyReuseLibrary()); useApp.setState({ songs: [], activeSong: 0, kfSel: 'a', kfSnap: false });
  useApp.getState().addSong({ id: 'song', name: 'Test', dur: 40, bpm: 120, source: 'test.wav', nEv: 0 });
  const d = songDataFor('song'); d.kfTracks = [lane('a')]; d.analysis = { dur: 40, beatDur: 0.5, totalBeats: 80, beats: [], downbeats: [], sections: [] } as never;
  setActiveSong('song'); useLightAct.setState({ songId: null, catalog: null, preset: null, sessions: {}, reports: {} }); restoreMappings([]);
  const source = lane('a'); source.keys = [[0, 0.1, 'ease:1.23456789,0.78912345'], [4, 0.9]];
  const clip = captureMove({ songId: 'song', tracks: [source], groups: [], songEnd: 80 }, { kind: 'range', from: 0, to: 4, trackIds: ['a'] }); if ('refused' in clip) throw new Error(clip.refused);
  move = { id: 'move', version: 1, name: 'My move', createdAt: 1, updatedAt: 1, clip };
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); useViewFocus.setState({ library: null, route: null }); });

describe('a model points at a saved move (show {move}, FOLLOW THE MODEL) [0.31.0]', () => {
  it('the panel switches to that move\'s collection and selects it, from another collection and within its own', () => {
    setProjectReuseLibrary({ ...emptyReuseLibrary(), moves: [move, { ...move, id: 'move2', name: 'Second' }] });
    mount('builtin');                                                                                     // opens on BUILT-IN PRESETS
    const pressed = () => [...host.querySelectorAll<HTMLButtonElement>('.reuse-entry')].filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.textContent);
    act(() => focusLibrary({ tab: 'moves', collection: 'project', id: 'move' }));
    expect(host.querySelector<HTMLSelectElement>('select[aria-label="Library scope"]')!.value).toBe('project');
    expect(pressed()).toHaveLength(1); expect(pressed()[0]).toContain('My move');
    act(() => focusLibrary({ tab: 'moves', collection: 'project', id: 'move2' }));                      // already there: just the selection
    expect(pressed()).toHaveLength(1); expect(pressed()[0]).toContain('Second');
  });
});

describe('LIBRARY materialization controls', () => {
  it('browses factory presets without writing them into either personal collection and targets the selected lane', () => {
    E.kfTracks.push(lane('other')); mount('builtin');
    expect(host.querySelectorAll('.reuse-entry')).toHaveLength(movePresets().length);
    expect(getReuseLibrary('project').moves).toHaveLength(0); expect(getReuseLibrary('device').moves).toHaveLength(0);
    const preset = movePresets().find(p => p.move.clip.lanes.length === 1)!;
    choose('Preset category', preset.category); input('Search library', preset.move.name);
    pick(preset.move.name);
    const before = JSON.stringify(E.kfTracks), untouched = JSON.stringify(E.kfTracks[1]);
    click('PREVIEW'); expect(JSON.stringify(E.kfTracks)).toBe(before); expect(undoDepth()).toBe(0);
    click('PLACE MOVE'); expect(undoDepth()).toBe(1); expect(JSON.stringify(E.kfTracks[1])).toBe(untouched);
    expect(JSON.stringify(E.kfTracks)).not.toBe(before);
    act(() => undo()); expect(JSON.stringify(E.kfTracks)).toBe(before);
    expect(getReuseLibrary('project').moves).toHaveLength(0); expect(getReuseLibrary('device').moves).toHaveLength(0);
  });
  it('keeps an independent factory copy and maps multi-lane presets to existing custom lane names', () => {
    const preset = movePresets().find(p => p.move.clip.lanes.length > 1)!;
    const original = JSON.stringify(preset);
    E.kfTracks = preset.move.clip.lanes.map((_, i) => lane(`custom-${i}`)); songDataFor('song').kfTracks = E.kfTracks;
    mount('builtin'); pick(preset.move.name);
    for (const [i, source] of preset.move.clip.lanes.entries()) choose(`Target for ${source.name}`, `custom-${i}`);
    const before = JSON.stringify(E.kfTracks); click('PREVIEW'); expect(JSON.stringify(E.kfTracks)).toBe(before);
    expect(host.textContent).not.toContain('Unplaced:'); click('CANCEL');
    click('KEEP IN PROJECT'); expect(getReuseLibrary('project').moves).toHaveLength(1);
    const kept = getReuseLibrary('project').moves[0]; pick(kept.name); input('Rename saved work', 'My variant'); click('RENAME');
    expect(getReuseLibrary('project').moves[0].name).toBe('My variant'); expect(JSON.stringify(preset)).toBe(original);
    for (const [i, source] of kept.clip.lanes.entries()) choose(`Target for ${source.name}`, `custom-${i}`);
    clearHistory(); click('PREVIEW'); expect(host.textContent).not.toContain('Unplaced:'); click('PLACE MOVE');
    expect(undoDepth()).toBe(1); expect(JSON.stringify(E.kfTracks)).not.toBe(before);
    act(() => undo()); expect(JSON.stringify(E.kfTracks)).toBe(before); expect(JSON.stringify(preset)).toBe(original);
  });
  it('previews with a ghost, cancels without history, and applies once with full mode precision', () => {
    setProjectReuseLibrary({ schema: 1, moves: [move], templates: [] }); mount(); pick('My move');
    const before = JSON.stringify(E.kfTracks);
    click('PREVIEW'); expect(host.textContent).toContain('EXPORT COST'); expect(kfUi.ghost?.label).toBe('My move'); expect(undoDepth()).toBe(0);
    click('CANCEL'); expect(kfUi.ghost).toBeNull(); expect(JSON.stringify(E.kfTracks)).toBe(before);
    click('PREVIEW'); act(() => { bumpKeyframes(); }); expect(kfUi.ghost).toBeNull(); expect(host.textContent).not.toContain('PLACE MOVE');
    click('PREVIEW'); click('PLACE MOVE'); expect(undoDepth()).toBe(1); expect(E.kfTracks[0].keys.some((k) => k[2] === 'ease:1.23456789,0.78912345')).toBe(true);
    act(() => { undo(); }); expect(JSON.stringify(E.kfTracks)).toBe(before); expect(kfUi.ghost).toBeNull();
  });
  it('copies explicitly to THIS COMPUTER without switching or replacing the project library', () => {
    setProjectReuseLibrary({ schema: 1, moves: [move], templates: [] }); mount(); pick('My move'); click('COPY TO THIS COMPUTER');
    expect(getReuseLibrary('project').moves).toHaveLength(1); expect(getReuseLibrary('device').moves).toHaveLength(1);
    choose('Library scope', 'device'); expect(host.textContent).toContain('Saved on this computer'); pick('My move'); click('DELETE');
    expect(getReuseLibrary('device').moves).toHaveLength(0); expect(getReuseLibrary('project').moves).toHaveLength(1);
  });
  it('reports the oldest snapshot at the cap and previews song removals before restoring', () => {
    const snapshots = Array.from({ length: 20 }, (_, i) => { const s = captureSnapshot({ songId: 'song', tracks: E.kfTracks, groups: [], songEnd: 80 }, { kind: 'song' }, { id: `s${i}`, name: `Older ${i}`, createdAt: i }); if ('refused' in s) throw new Error(s.refused); return s; });
    songDataFor('song').reuse = { snapshots, applications: [] }; mount(); click('SNAPSHOTS'); choose('Snapshot scope', 'song'); input('Saved work name', 'Latest'); click('TAKE SNAPSHOT');
    expect(songDataFor('song').reuse!.snapshots).toHaveLength(20); expect(host.textContent).toContain('Oldest saved work dropped: Older 0');
    clearHistory(); act(() => { E.kfTracks.push(lane('extra')); bumpKeyframes(); }); pick('Latest'); click('COMPARE'); expect(host.textContent).toContain('Remove: extra'); expect(E.kfTracks).toHaveLength(2); expect(kfUi.ghost?.spans).toEqual([{ from: 0, to: 80 }]);
    click('RESTORE'); expect(E.kfTracks).toHaveLength(1); expect(undoDepth()).toBe(1); expect(songDataFor('song').reuse!.snapshots).toHaveLength(20);
    act(() => { undo(); }); expect(E.kfTracks).toHaveLength(2);
  });
  it('turning WITH KEYS off clears overwrite and preserves keyed parameter attributes', () => {
    const group: ParameterGroup = { id: 'xy', kind: 'vec2', label: 'Position', linkKeyEdits: true, components: ['a', 'b'].map((id) => ({ id: `c${id}`, label: id, scalarTrackId: id, units: '', authoredRange: [0, 1], constantValue: 0.8 })) };
    E.kfTracks = [lane('a'), lane('b')]; E.paramGroups = [group]; songDataFor('song').kfTracks = E.kfTracks; songDataFor('song').paramGroups = E.paramGroups;
    const template = captureSongTemplate('song', { name: 'Layout', includeKeys: true });
    E.paramGroups[0].components[0].constantValue = 0.2;
    setProjectReuseLibrary({ schema: 1, moves: [], templates: [template] }); mount(); click('TEMPLATES'); pick('Layout');
    check('WITH KEYS'); check('OVERWRITE KEYED LANES'); check('WITH KEYS');
    const overwrite = [...host.querySelectorAll('label')].find((l) => l.textContent?.trim() === 'OVERWRITE KEYED LANES')!.querySelector('input')!;
    expect(overwrite.checked).toBe(false); expect(overwrite.disabled).toBe(true);
    click('PREVIEW'); expect(host.textContent).toContain('whole parameter preserved'); click('APPLY TEMPLATE');
    expect(E.paramGroups[0].components[0].constantValue).toBe(0.2); expect(undoDepth()).toBe(0);
  });
});

describe('manimgx presets in BUILT-IN PRESETS [0.58.0]', () => {
  it('lists Eases, Timing curves and Animations, finds a curve by its manimgx name in any spelling and says what it plays and how closely', () => {
    mount('builtin');
    const options = [...host.querySelectorAll<HTMLOptionElement>('select[aria-label="Preset category"] option')].map((o) => o.textContent);
    expect(options).toEqual(expect.arrayContaining(['EASES', 'TIMING CURVES', 'ANIMATIONS']));
    input('Search library', 'easeOutBounce');
    expect([...host.querySelectorAll('.reuse-entry b')].map((b) => b.textContent)).toEqual(['Ease out bounce']);
    pick('Ease out bounce');
    expect(host.querySelector('.reuse-preset-source')?.textContent).toMatch(/^manimgx · ease_out_bounce · within 0\.0\d+%$/);
    input('Search library', ''); choose('Preset category', 'Animations');
    expect(host.querySelectorAll('.reuse-entry')).toHaveLength(15);
    pick('Write'); expect(host.querySelector('.reuse-preset-source')?.textContent).toBe('manimgx · Write · exact');
    expect([...host.querySelectorAll('select')].map((s) => s.getAttribute('aria-label'))).toEqual(expect.arrayContaining(['Target for Border', 'Target for Fill']));
  });
  it('a show {move} of a preset that came before MOVE LIBRARY opened lands when it mounts: selected, not cleared by the mount’s reset', () => {
    act(() => focusLibrary({ tab: 'moves', collection: 'builtin', id: 'builtin:move:anim-flash' }));
    mount('builtin');
    const pressed = [...host.querySelectorAll<HTMLButtonElement>('.reuse-entry')].filter((b) => b.getAttribute('aria-pressed') === 'true');
    expect(pressed).toHaveLength(1); expect(pressed[0].textContent).toContain('Flash');
    expect(host.querySelector('.reuse-preset-source')?.textContent).toMatch(/^manimgx · Flash · /);
  });
  it('a model pointing at a preset (show {move}) clears the category so the preset shows, selected', () => {
    mount('builtin'); choose('Preset category', 'Fades');
    act(() => focusLibrary({ tab: 'moves', collection: 'builtin', id: 'builtin:move:anim-flash' }));
    expect(host.querySelector<HTMLSelectElement>('select[aria-label="Preset category"]')!.value).toBe('ALL');
    const pressed = [...host.querySelectorAll<HTMLButtonElement>('.reuse-entry')].filter((b) => b.getAttribute('aria-pressed') === 'true');
    expect(pressed).toHaveLength(1); expect(pressed[0].textContent).toContain('Flash');
  });
});
