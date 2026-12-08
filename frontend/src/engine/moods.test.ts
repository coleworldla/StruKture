import { beforeEach, describe, expect, it } from 'vitest';
import { addMood, allMoodsOff, loadMoodPreset, moodOutput, moodPresets, moodTouches, moveMood, saveMoodPreset, setMoodMod, setMoodWeight, setMoods, trackKey, useMoods } from './moods';
import { trackValueAt } from './keyframes';
import { applyMidi } from './midi';
import { loadProject, serializeProject } from './project';
import { E, setActiveSong, songDataFor } from './state';
import { useProject } from './projectStore';
import { useApp } from '@/store/app';
import type { Analysis } from './analysis';

function fakeAnalysis(): Analysis {
  const n = 300;
  const flat = new Float32Array(n).fill(0.5);
  const C = { full: flat, low: flat, bass: flat, mid: flat, high: flat, pitch: flat, energy: flat, brightness: flat, vocal: flat, density: flat };
  return { dur: 10, sr: 44100, C, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: new Float32Array(n), bpm: 120, beatDur: 0.5, beats: [0], downbeats: [0], events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [], totalBeats: 20 } as Analysis;
}

beforeEach(() => {
  localStorage.clear();
  useApp.setState({ songs: [], activeSong: 0 });
  const i = useApp.getState().addSong({ name: 'M', dur: 10, bpm: 120, nEv: 0, source: '' });
  const song = useApp.getState().songs[i];
  const d = songDataFor(song.id);
  d.analysis = fakeAnalysis();
  d.kfTracks = [
    { id: 'kt1', name: 'Beam', addr: '', color: '#fff', smooth: true, keys: [[0, 0.5], [20, 0.5]] },
    { id: 'kt2', name: '', addr: '', color: '#fff', smooth: true, keys: [[0, 1], [20, 1]] },
  ];
  setActiveSong(song.id);
  setMoods([]);
  useProject.setState({ dirty: false });
});

describe('moods', () => {
  it('reshape a track output by gain / offset / invert, weighted by the fader, stacking in order', () => {
    const beam = E.kfTracks[0];
    const m = addMood('Calm');
    expect(trackKey(beam)).toBe('name:beam');
    expect(trackKey(E.kfTracks[1])).toBe('id:kt2');
    setMoodMod(m.id, 'name:beam', { gain: 0.5 });                   // calm: half the motion
    expect(moodOutput(beam, 0.5)).toBe(0.5);                          // fader at 0 → untouched
    setMoodWeight(m.id, 1);
    expect(moodOutput(beam, 0.5)).toBeCloseTo(0.25);
    setMoodWeight(m.id, 0.5);
    expect(moodOutput(beam, 0.5)).toBeCloseTo(0.375);                 // half way toward the calm value
    expect(moodTouches(beam)).toBe(true);
    expect(moodTouches(E.kfTracks[1])).toBe(true);                    // addMood seeds a neutral mod for every track
    expect(moodOutput(E.kfTracks[1], 1)).toBe(1);                     // neutral mod changes nothing
    const chaos = addMood('Chaos');
    setMoodMod(chaos.id, 'name:beam', { invert: true, offset: 0.2 });
    setMoodWeight(chaos.id, 1);
    // order: Calm (→0.375) then Chaos (invert 0.375 → 0.625 + 0.2 = 0.825)
    expect(moodOutput(beam, 0.5)).toBeCloseTo(0.825);
    moveMood(chaos.id, -1);                                            // Chaos first: (1-0.5)+0.2 = 0.7, then Calm 50 % toward 0.35 → 0.525
    expect(moodOutput(beam, 0.5)).toBeCloseTo(0.525);
    expect(trackValueAt(beam, 1)).toBeCloseTo(0.525);                 // the meters / routes see the reshaped value
    allMoodsOff();
    expect(trackValueAt(beam, 1)).toBe(0.5);
  });

  it('is a MIDI learn target and survives the project round trip', async () => {
    const m = addMood('Tense');
    setMoodMod(m.id, 'name:beam', { gain: 1.5 });
    applyMidi('mood:' + m.id, 0.6, false);
    expect(useMoods.getState().moods[0].weight).toBeCloseTo(0.6);
    const file = JSON.parse(JSON.stringify(serializeProject()));
    expect(file.strukture.moods).toHaveLength(1);
    setMoods([]);
    await loadProject(file);
    const back = useMoods.getState().moods;
    expect(back).toHaveLength(1);
    expect(back[0]).toMatchObject({ name: 'Tense', weight: 0.6 });
    expect(back[0].mods['name:beam'].gain).toBe(1.5);
  });

  it('device presets carry named tracks into another song', () => {
    const m = addMood('Glitchy');
    setMoodMod(m.id, 'name:beam', { gain: 2 });
    setMoodMod(m.id, 'id:kt2', { gain: 0 });                          // unnamed → not portable
    expect(saveMoodPreset(m.id)).not.toBeNull();
    expect(moodPresets().map((p) => p.name)).toEqual(['Glitchy']);
    expect(Object.keys(moodPresets()[0].mods)).toEqual(['name:beam']);
    setMoods([]);
    const loaded = loadMoodPreset('glitchy');
    expect(loaded?.mods['name:beam'].gain).toBe(2);
    expect(loaded?.mods['id:kt2']).toEqual({ gain: 1, offset: 0, invert: false });  // current tracks get a neutral row
    expect(loadMoodPreset('nope')).toBeNull();
  });
});
