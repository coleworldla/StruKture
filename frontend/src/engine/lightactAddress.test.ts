import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addressIssues, bindRow, closeLightActExport, openLightActExport, prepareAll, readProject, selectSong, setLightActRunner, useLightAct } from './lightactStore';
import { float32 } from './lightactBake';
import { setActiveSong, songDataFor, type KfTrack } from './state';
import { useApp } from '@/store/app';
import { defaultSettings, useSettings } from '@/settings/settings';
import { clearLog, logEntries } from '@/log/log';
import { LightActExportPanel } from '@/panels/LightActExport';
import type { Analysis } from './analysis';
import type { LaBindingReport, LaCatalog, LaPlayctrl, LaVariable } from './lightactTypes';
import type { HelperRunner } from './lightactJob';

/*
 * 0.26.0 — what LightAct listens on, against what StruKture sends. A timeline renamed in LightAct keeps the Timeline
 * control addresses it had (Control by OSC › Timeline control: play, pause and stop stay in the OLD name form, the other
 * four in the id form), and StruKture's PER-SONG address is built from the song's name — so a song "Anchor" bound to the
 * timeline that used to be "Bend and Break" sends /la/playctrl/timeline/anchor/play to a LightAct listening on
 * /la/playctrl/timeline/bendandbreak/play, and nothing plays. The helper reads each timeline's OSC.Bind (the catalog's
 * playctrl); the check says the two addresses in one warning per command — on the song row, in the dialog's general
 * notes and once per song in the LOG — and typing the heard address over in Settings › TRANSPORT › LightAct › PER-SONG
 * clears it at once, without a re-read. An id-form address is LightAct's own id and is never warned about. Every
 * address here is a placeholder.
 */
const BUILD = '4.16.0-0-geeb329161';
const SHA = '4'.repeat(64);
const LA = 'C:/Show/Show.la';
const APP = 'tapp_lightact';
const ACTIONS: [string, string][] = [['play', 'Play'], ['playloop', 'Play & loop'], ['playpause', 'Play & pause'], ['pause', 'Pause'], ['stop', 'Stop'], ['jumpnext', 'Jump to next'], ['jumpprev', 'Jump to previous']];
const TIMELINE = '/la/playctrl/timeline/';
const HEARD = { play: `${TIMELINE}bendandbreak/play`, pause: `${TIMELINE}bendandbreak/pause`, stop: `${TIMELINE}bendandbreak/stop` };
const SENT = { play: `${TIMELINE}anchor/play`, pause: `${TIMELINE}anchor/pause`, stop: `${TIMELINE}anchor/stop` };
const WARNING = (cmd: 'play' | 'pause' | 'stop') => `LightAct listens for ${cmd} of "Anchor" on ${HEARD[cmd]} — StruKture sends ${SENT[cmd]} (Settings › TRANSPORT › LightAct, PER-SONG)`;

/** LightAct's seven Timeline-control rows of one timeline: the id form, or — after a rename — play, pause and stop kept in the old NAME form */
const playctrl = (groupId: number, id: number, name: string, oldName?: string): LaPlayctrl => ({
  group_id: groupId, timeline_id: id, timeline: name,
  commands: ACTIONS.map(([command, label]) => ({ command, address: `${TIMELINE}${oldName && ['play', 'pause', 'stop'].includes(command) ? oldName : id}/${command}`, label, regenerate: true })),
});
const variable = (id: number, name: string): LaVariable => ({ id, name, variable_group_id: 102, variable_group_name: 'Render', native_type: 1, curves: [{ id: id + 1, index: 0, native_type: 1 }], import_supported: true, unsupported_reason: null } as LaVariable);
const timeline = (id: number, name: string, first: number) => ({ id, name, tracks: [{ id: id * 10, name: 'Track 1', index: 0, layers: [{ id: id * 10 + 1, name: 'Clip', start_seconds: 0, duration_seconds: 8, runtime_duration_seconds: float32(8), variables: [variable(first, 'Opacity'), variable(first + 2, 'Volume')] }] }] });
const catalog = (project: string): LaCatalog => ({
  schema: 'lightact.curve-targets.v1', project_path: project, project_sha256: SHA, lightact_version: BUILD, writer_version: BUILD, notes: [],
  groups: [{ id: 749, name: 'Northline Tour', timelines: [timeline(763, 'Anchor', 7001), timeline(984, 'Fathom', 9001)] }],
  // 763 was "Bend and Break" when LightAct generated its addresses; 984 was never renamed
  playctrl: [playctrl(749, 763, 'Anchor', 'bendandbreak'), playctrl(749, 984, 'Fathom')],
  master: [{ command: 'fade', address: '/la/playctrl/master/fade', label: 'Master fade' }, { command: 'volume', address: '/la/playctrl/master/volume', label: 'Master volume' }],
} as LaCatalog);
const report = (layerId: number): LaBindingReport => ({ schema: 'strukture.lightact-bindings.v1', project_sha256: SHA, layer_id: layerId, warnings: [], notch_nodes: [], variables: [] } as LaBindingReport);
let catalogReads = 0;
const scripted: HelperRunner = {
  available: async () => ({ ok: true }),
  run: async <T,>(request: Record<string, unknown>) => {
    if (request.command === 'catalog') { catalogReads++; return catalog(String(request.project)) as T; }
    return { reports: (request.layer_ids as number[]).map(report) } as T;
  },
} as HelperRunner;

const lane = (id: string, name: string): KfTrack => ({ id, name, addr: '', color: '#fff', smooth: true, keys: [[0, 0.2], [8, 0.8]] });
const ids: Record<string, string> = {};
const msgs = () => logEntries().filter((e) => e.src === 'keyframes').map((e) => e.msg);
/** the address warnings of a song's check — the one in view, or its session */
const mismatches = (id: string) => {
  const s = useLightAct.getState();
  const check = id === s.songId ? s.check : s.sessions[id]?.check;
  return (check?.issues ?? []).filter((i) => i.code === 'OSC_ADDRESS_MISMATCH');
};
const lightact = () => useSettings.getState().set.transportApps.find((a) => a.id === APP)!;

let root: Root | undefined;
let host: HTMLDivElement | undefined;

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  setLightActRunner(scripted);
  closeLightActExport();
  useLightAct.setState({ sessions: {}, songId: null, skipped: [], catalog: null, preset: null, check: null });
  clearLog();
  catalogReads = 0;
  // Settings › TRANSPORT › LightAct: on, PER-SONG — the addresses are built from each song's name
  useSettings.getState().replace(defaultSettings());
  useSettings.getState().updateTransportApp(APP, { on: true, host: 'localhost', port: '9010' });
  useSettings.getState().setTransportPerSong(APP, true);
  useApp.setState({ songs: [], activeSong: 0 });
  for (const [name, track] of [['Anchor', 'fa'], ['Fathom', 'ff']] as const) {
    const i = useApp.getState().addSong({ name, dur: 8, bpm: 120, nEv: 0, source: '' });
    const id = useApp.getState().songs[i].id;
    ids[name] = id;
    const d = songDataFor(id);
    d.analysis = { dur: 8, beatDur: 0.5, bpm: 120 } as Analysis;
    d.kfTracks = [lane(track, 'fade')];
    d.paramGroups = [];
    d.lightactPresets = [];
  }
  setActiveSong(ids.Anchor);
  openLightActExport();
  await readProject(LA);
  bindRow('fa', 7001);                                    // Anchor → 763 › Clip › Opacity
  await selectSong(ids.Fathom);
  bindRow('ff', 9001);                                    // Fathom → 984 › Clip › Opacity
  await selectSong(ids.Anchor);
  await prepareAll();
});
afterEach(() => {
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  vi.unstubAllGlobals();
});

async function renderPanel() {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  await act(async () => { root!.render(createElement(LightActExportPanel)); });
}
const rowOf = (name: string) => [...host!.querySelectorAll('.lx-song')].find((el) => el.querySelector('.lx-name')?.textContent?.startsWith(name))!;

describe('LIGHTACT BRIDGE: what LightAct listens on against what StruKture sends [0.26.0]', () => {
  it('Anchor, bound to the timeline renamed from Bend and Break: one warning per command naming both addresses, the export not blocked', () => {
    const found = mismatches(ids.Anchor);
    expect(found.map((i) => i.message)).toEqual([WARNING('play'), WARNING('pause'), WARNING('stop')]);
    expect(found.every((i) => i.severity === 'warning' && !i.rowId && !i.trackId)).toBe(true);
    expect(useLightAct.getState().check!.ok).toBe(true);
    // Fathom: LightAct listens on its own id — that is LightAct answering itself, not a mismatch
    expect(mismatches(ids.Fathom)).toEqual([]);
    expect(useLightAct.getState().sessions[ids.Fathom].check!.ok).toBe(true);
  });

  it('the song row carries it in its title and state, the dialog in its general notes', async () => {
    await renderPanel();
    const row = rowOf('Anchor');
    expect(row.getAttribute('title')).toContain(`! ${WARNING('play')}`);
    expect(row.getAttribute('title')).toContain(`! ${WARNING('stop')}`);
    expect(row.querySelector('.lx-state')!.className).toBe('lx-state notes');
    expect(row.querySelector('.lx-state')!.textContent).toBe('1 BINDING');
    expect(rowOf('Fathom').getAttribute('title')).not.toContain('LightAct listens');
    const notes = [...host!.querySelectorAll('.la-note.warn')].map((el) => el.textContent);
    expect(notes).toContain(WARNING('play'));
    expect(notes).toContain(WARNING('pause'));
    expect(notes).toContain(WARNING('stop'));
  });

  it('one LOG line per song, after every song of the set list is prepared', () => {
    expect(msgs().filter((m) => m.startsWith('LightAct · Anchor:'))).toEqual([
      `LightAct · Anchor: play is sent to ${SENT.play} but LightAct listens on ${HEARD.play}; pause is sent to ${SENT.pause} but LightAct listens on ${HEARD.pause}; stop is sent to ${SENT.stop} but LightAct listens on ${HEARD.stop}`,
    ]);
    expect(msgs().some((m) => m.startsWith('LightAct · Fathom:'))).toBe(false);
  });

  it('addressIssues: nothing for a chasing app, an app that is off, an override of nothing, a song with no LightAct app, or the id form', () => {
    const cat = useLightAct.getState().catalog!;
    const la = lightact();
    expect(addressIssues(ids.Anchor, cat, 763, [la]).map((i) => i.code)).toEqual(['OSC_ADDRESS_MISMATCH', 'OSC_ADDRESS_MISMATCH', 'OSC_ADDRESS_MISMATCH']);
    expect(addressIssues(ids.Anchor, cat, 763, [{ ...la, chase: true }])).toEqual([]);                    // TC CHASE: nothing is sent to it
    expect(addressIssues(ids.Anchor, cat, 763, [{ ...la, on: false }])).toEqual([]);
    expect(addressIssues(ids.Anchor, cat, 763, [{ ...la, preset: 'generic' }])).toEqual([]);              // not a LightAct app
    expect(addressIssues(ids.Anchor, cat, 763, [])).toEqual([]);
    expect(addressIssues(ids.Anchor, cat, 763, [{ ...la, songAddr: { [ids.Anchor]: { play: '', pause: '', stop: '' } } }])).toEqual([]);   // '' = not sent
    // the override typed for play alone: pause and stop still differ
    expect(addressIssues(ids.Anchor, cat, 763, [{ ...la, songAddr: { [ids.Anchor]: { play: HEARD.play } } }]).map((i) => i.message)).toEqual([WARNING('pause'), WARNING('stop')]);
    // two apps sending the same address: said once
    expect(addressIssues(ids.Anchor, cat, 763, [la, { ...la, id: 'tapp_lightact_2' }])).toHaveLength(3);
    expect(addressIssues(ids.Fathom, cat, 984, [la])).toEqual([]);                                        // the id form
    expect(addressIssues(ids.Anchor, { ...cat, playctrl: undefined }, 763, [la])).toEqual([]);            // a project read by an older helper
    expect(addressIssues(ids.Anchor, cat, 1, [la])).toEqual([]);                                          // a timeline the project does not have
  });

  it('typing the heard address as the per-song override clears the row without a re-read', async () => {
    await renderPanel();
    expect(rowOf('Anchor').getAttribute('title')).toContain('! LightAct listens for play');
    const reads = catalogReads;
    await act(async () => { useSettings.getState().updateTransportApp(APP, { songAddr: { [ids.Anchor]: { play: HEARD.play, pause: HEARD.pause, stop: HEARD.stop } } }); });
    expect(mismatches(ids.Anchor)).toEqual([]);
    expect(catalogReads).toBe(reads);
    expect(rowOf('Anchor').getAttribute('title')).not.toContain('LightAct listens');
    expect(rowOf('Anchor').querySelector('.lx-state')!.className).toBe('lx-state ready');
    expect([...host!.querySelectorAll('.la-note.warn')].map((el) => el.textContent)).not.toContain(WARNING('play'));
    // the override taken away again: the warning is back, still without a read
    await act(async () => { useSettings.getState().updateTransportApp(APP, { songAddr: {} }); });
    expect(mismatches(ids.Anchor).map((i) => i.message)).toEqual([WARNING('play'), WARNING('pause'), WARNING('stop')]);
    expect(catalogReads).toBe(reads);
  });

  it('a change of the transport apps re-derives every prepared session, not only the song in view', async () => {
    await selectSong(ids.Fathom);
    expect(mismatches(ids.Anchor)).toHaveLength(3);
    const before = useLightAct.getState();
    useSettings.getState().updateTransportApp(APP, { chase: true });                                     // TC CHASE: nothing is sent to LightAct
    const after = useLightAct.getState();
    expect(mismatches(ids.Anchor)).toEqual([]);
    expect(after.songId).toBe(ids.Fathom);
    expect(after.sessions[ids.Anchor]).not.toBe(before.sessions[ids.Anchor]);                             // Anchor's check changed: replaced
    expect(after.check).toBe(before.check);                                                              // the song in view says the same: left as it was
  });
});

describe('LIGHTACT BRIDGE › SONGS lists the whole set list [0.56.0]', () => {
  it('a song without lanes is listed in its place, greyed, NO LANES, out of EXPORT ALL — and can still be clicked', async () => {
    const i = useApp.getState().addSong({ name: 'Interlude', dur: 8, bpm: 120, nEv: 0, source: '' });
    const id = useApp.getState().songs[i].id;
    songDataFor(id).kfTracks = [];
    songDataFor(id).paramGroups = [];
    await renderPanel();
    expect([...host!.querySelectorAll('.lx-song .lx-name')].map((el) => el.textContent!.replace(' ●', ''))).toEqual(['Anchor', 'Fathom', 'Interlude']);
    expect(host!.querySelector('.lx-h em')!.textContent).toBe('2 with lanes · 1 without');
    const row = rowOf('Interlude');
    expect(row.className).toContain('none');
    expect(row.querySelector('.lx-state')!.textContent).toBe('NO LANES');
    expect((row.querySelector('input') as HTMLInputElement).disabled).toBe(true);
    expect(rowOf('Fathom').className).not.toContain('none');
    await act(async () => { row.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await act(async () => { await selectSong(id); });
    expect(useLightAct.getState().songId).toBe(id);
    expect(rowOf('Interlude').className).toContain(' on');
  });
});
