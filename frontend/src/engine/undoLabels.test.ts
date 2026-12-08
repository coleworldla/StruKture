import { beforeEach, describe, expect, it } from 'vitest';
import '@/shell/undoSelection';
import { edit } from '@/shell/KfMenus';
import { clearHistory, pushUndo, redo, undo } from './notes';
import { kfUi, selectKeys } from './drawKf';
import { E, setActiveSong, setNotes, songDataFor, type KfPoint } from './state';
import type { Analysis } from './analysis';
import { useApp } from '@/store/app';
import { logEntries } from '@/log/log';

/*
 * 0.24.0 — the undo log says what a step was: `undo · <label> · <N> left`, the label an edit's own words (edit(what),
 * a gesture's), else the area it changed (keyframes, notes, cues, sections, tempo, lanes, parameters). When the keys it
 * selects again are outside the KEYFRAMES view, the line says where: ` · at bars A–B`.
 */
const lastLogId = () => logEntries().at(-1)?.id ?? 0;
const msgsSince = (mark: number) => logEntries().filter((e) => e.id > mark).map((e) => e.msg);
function analysis(): Analysis {
  const f = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [] } as Analysis;
}
const dim = () => E.kfTracks[0];

beforeEach(() => {
  clearHistory();
  songDataFor('labels').analysis = analysis();
  setActiveSong('labels');
  setNotes([]);
  E.lanes = [{ name: 'Low', color: '#f00' }];
  E.kfTracks = [{ id: 'dim', name: 'Dimmer', addr: '/dim', color: '#f0f', smooth: false, keys: [[4, 0.2, 'linear'], [8, 0.8, 'linear'], [40, 0.4, 'linear'], [52, 0.6, 'linear']] as KfPoint[] }];
  songDataFor('labels').kfTracks = E.kfTracks;
  E.paramGroups = []; songDataFor('labels').paramGroups = [];
  E.kfZoom = 1; E.kfOff = 0; E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null;
  useApp.setState({ kfSel: 'dim', kfSelAuto: false, kfMenu: null });
});

describe('the undo log names the step', () => {
  it('edit(what) names its step: undo · inverted 3 keys · N left — and the redo says it too', () => {
    selectKeys(dim().keys.slice(0, 3));
    edit('inverted 3 keys', () => { for (const k of dim().keys.slice(0, 3)) k[1] = Math.round((1 - k[1]) * 1000) / 1000; return 3; });
    let mark = lastLogId();
    expect(undo()).toBe(true);
    expect(msgsSince(mark)).toContain('undo · inverted 3 keys · 0 left');
    mark = lastLogId();
    expect(redo()).toBe(true);
    expect(msgsSince(mark)).toContain('redo · inverted 3 keys · 0 more to redo');
  });

  it('a step with no label is named by the area it changed: cues, notes, keyframes', () => {
    pushUndo(); E.cues.push({ id: 'c1', t: 2, name: 'GO', dept: 'lighting', notes: '' });
    pushUndo(); setNotes([{ id: 'n1', lane: 0, start: 0, dur: 1, label: 'n1', velocity: 1, curve: 'hold' }]);
    pushUndo(); dim().keys[0][1] = 0.9;
    const mark = lastLogId();
    undo(); undo(); undo();
    expect(msgsSince(mark).filter((m) => m.startsWith('undo · '))).toEqual(['undo · keyframes · 2 left', 'undo · notes · 1 left', 'undo · cues · 0 left']);
  });

  it('keys selected again outside the KEYFRAMES view: the line says at which bars', () => {
    selectKeys([dim().keys[2], dim().keys[3]]);                     // beats 40 and 52
    edit('lifted 2 keys', () => { dim().keys[2][1] = 0.9; dim().keys[3][1] = 0.9; return 2; });
    E.kfZoom = 4; E.kfOff = 0;                                       // the view: beats 0–15
    let mark = lastLogId();
    undo();
    expect(msgsSince(mark)).toContain('undo · lifted 2 keys · 0 left · at bars 11–14');
    expect([...kfUi.multi]).toEqual([dim().keys[2], dim().keys[3]]);
    // in view, nothing is added
    redo();
    E.kfOff = 36;                                                    // beats 36–51: the key at 52 is out
    mark = lastLogId();
    undo();
    expect(msgsSince(mark)).toContain('undo · lifted 2 keys · 0 left · at bars 11–14');
    redo();
    E.kfOff = 38; E.kfZoom = 2;                                      // beats 38–68: both in view
    mark = lastLogId();
    undo();
    expect(msgsSince(mark)).toContain('undo · lifted 2 keys · 0 left');
  });
});
