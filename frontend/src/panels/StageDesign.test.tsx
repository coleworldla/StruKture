/** STAGE DESIGN panel — groups and their lanes, looks keyed by a press, PLAY BAKE with what stands in its way; every control says what it does. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Analysis } from '@/engine/analysis';
import { resetBackupGateForTest } from '@/engine/backupGate';
import { applyBackupStatus, resetBackupStoreForTest } from '@/engine/backupStore';
import { readBakeManifest } from '@/engine/stageDesignBake';
import { stageLanes } from '@/engine/stageDesignLanes';
import { useStageDesign, type StageDesignInfo } from '@/engine/stageDesignStore';
import { E, setActiveSong, songDataFor } from '@/engine/state';
import { usePrefs, setStageDesignPlay } from '@/persist/prefs';
import { defaultSettings, useSettings } from '@/settings/settings';
import { auditHoverHelp } from '@/shell/hoverHelpContent';
import { StandbyGuard } from '@/shell/StandbyGuard';
import { useApp } from '@/store/app';
import { fakePeer, fakeStatus } from '@/test/backupTestKit';
import { bakeFiles } from '@/test/stageDesignBakes';
import { StageDesignCaption, StageDesignPanel, universeText } from './StageDesign';

vi.mock('@/engine/stageDesignStore', async (real) => ({ ...await real<typeof import('@/engine/stageDesignStore')>(), watchStageDesign: () => () => undefined }));

let root: Root, el: HTMLDivElement;
const text = () => el.textContent ?? '';
const button = (words: string) => [...el.querySelectorAll('button')].find((b) => b.textContent?.includes(words) || b.dataset.helpTitle === words)!;
const press = (words: string) => act(() => button(words).click());
const info: StageDesignInfo = { version: '1.0', linked: true, sending: false, project: 'Rig', song: 'one', groups: [{ name: 'Heads', fixtures: 8, looks: [{ number: 3, name: 'Sweep' }], parameters: [
  { name: 'Pan', group: 'Position', marks: [], span: [-270, 270, '°'] }, { name: 'Zoom', group: 'Beam', marks: [], span: null }, { name: 'Gobo 1', group: 'Gobo', marks: [[0, 'Open'], [0.25, 'Stars']], span: null }] },
{ name: 'Wash', fixtures: 4, looks: [], parameters: [] }] };

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  useSettings.getState().replace(defaultSettings());
  setStageDesignPlay(false);
  useApp.setState({ songs: [], activeSong: 0 });
  useApp.getState().addSong({ id: 'one', name: 'Opener', dur: 20, bpm: 120, nEv: 0, source: 'a.wav' });
  const d = songDataFor('one');
  d.analysis = { dur: 20, beatDur: 0.5, bpm: 120, beats: [0], downbeats: [0], sections: [], totalBeats: 40 } as unknown as Analysis;
  d.kfTracks = []; d.kfGroups = []; d.paramGroups = [];
  setActiveSong('one');
  useStageDesign.setState({ link: 'open', info, bakes: [], scanned: true, problem: '', ready: [] });
  el = document.body.appendChild(document.createElement('div'));
  root = createRoot(el);
  act(() => root.render(<><StageDesignCaption /><StageDesignPanel /></>));
});
afterEach(() => { act(() => root.unmount()); el.remove(); });

describe('STAGE DESIGN panel', () => {
  it('lists the groups; a press makes a lane, or one for every group', () => {
    expect(text()).toContain('Rig · follows this playhead · sends no DMX');
    press('Heads › Level');
    expect(E.kfTracks.map((t) => t.name)).toEqual(['Heads › Level']);
    expect(button('Heads › Level').disabled).toBe(true);
    press('COLOUR');
    expect(E.paramGroups.map((g) => g.label)).toEqual(['Heads › Colour', 'Wash › Colour']);
    press('3 Sweep');
    expect(stageLanes('Heads', 'Look')[0].keys.map((k) => k.slice(1))).toEqual([[0.03, 'stepped']]);
    expect(button('Heads › Look').textContent).toBe('◆');
    act(() => useStageDesign.setState({ link: 'closed', info: null }));
    expect(text()).toContain('is not open here');
    expect(button('Wash › Zoom')).toBeTruthy();                // the song's own lanes still name the groups
  });

  it('opens the parameters of a group: a press makes the lane, a named value is keyed on it', () => {
    expect(button('Heads › Pan')).toBeUndefined();
    press('PARAMETERS');
    expect(el.querySelectorAll('.sd-param')).toHaveLength(2);           // Zoom has its lane above
    press('Heads › Pan');
    expect(E.kfTracks.map((t) => t.name)).toEqual(['Heads › Pan']);
    expect(text()).toContain('Pan: 0 is -270°, 1 is 270°');
    press('Heads › Gobo 1');
    press('Gobo 1: Stars');
    expect(E.kfTracks[1].keys.map((k) => k.slice(1))).toEqual([[0.25, 'stepped']]);
    expect(button('Heads › Gobo 1').textContent).toContain('◆');
    press('Heads › Pan');
    expect(E.kfTracks).toHaveLength(2);
    expect(auditHoverHelp(el).map((x) => x.help.title)).toEqual([]);
    press('PARAMETERS');
    expect(button('Heads › Pan')).toBeUndefined();
  });

  it('says when a lane cannot be made', () => {
    press('Heads › Level');
    E.kfGroups[0].locked = true;
    press('Heads › Zoom');
    expect(el.querySelector('[role=alert]')?.textContent).toContain('LOCKED');
  });

  it('switches PLAY BAKE, and says what stands in its way', async () => {
    expect(text()).toContain('Opener is not baked');
    const { manifest } = await bakeFiles({ id: 'one' }, [[0, { 1: [1], 2: [1], 5: [1] }]], { held: { lasers: 2, effects: 0, motors: 1 } });
    act(() => { useApp.getState().addSong({ id: 'two', name: 'Closer', dur: 20, bpm: 120, nEv: 0, source: 'b.wav' }, { activate: false }); useStageDesign.setState({ bakes: [{ path: 'x', manifest: readBakeManifest(manifest)! }], ready: ['one'], info: { ...info, sending: true } }); });
    expect(text()).toContain('U1–U2, U5');
    expect(text()).toContain('Kept at 0 in it: 2 lasers, 1 truss motor.');
    expect(text()).not.toContain('No bake for');
    press('PLAY BAKE');
    expect(usePrefs.getState().stageDesignPlay).toBe(true);
    expect(text()).toContain('ready');
    expect(text()).toContain('two senders on one universe');
    expect(text()).toContain('No bake for 1 song of the set list: Closer.');
    press('SEND U1–U5');
    expect(useSettings.getState().set.dmxUniverses).toBe(5);
    expect(text()).not.toContain('The bakes reach');
  });

  it('on a STANDBY only PLAY BAKE can be pressed: the switch is this computer’s, the lanes are the LIVE one’s', () => {
    act(() => { applyBackupStatus(fakeStatus({ role: 'standby', peer: fakePeer({ role: 'live' }) })); root.render(<StandbyGuard panelKey="stagedesign"><StageDesignPanel /></StandbyGuard>); });
    try {
      expect(el.querySelector('[data-standby="readonly"]')).not.toBeNull();
      press('Heads › Level');
      expect(E.kfTracks).toEqual([]);
      press('PLAY BAKE');
      expect(usePrefs.getState().stageDesignPlay).toBe(true);
    } finally { act(() => { resetBackupStoreForTest(); resetBackupGateForTest(); }); }
  });

  it('explains every control', () => {
    act(() => useStageDesign.setState({ bakes: [] }));
    expect(auditHoverHelp(el).map((x) => `${x.help.title}: ${x.help.description}`)).toEqual([]);
    expect(universeText([1, 2, 3, 7])).toBe('U1–U3, U7');
  });
});
