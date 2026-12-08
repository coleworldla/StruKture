import { describe, expect, it } from 'vitest';
import {
  AS_BPM_ADDR, AS_LANES, AS_OUTPUT_NAME, AS_STEM, AS_STREAM, AS_TEMPO_BEAT_ADDR, audioSliceLanes, audioSliceManualSetup, audioSlicePlugin, laneByAddress, modulatorFor, msToAlpha,
  normalizeOutputs, outputBody, parseAudioSliceState, planAudioSlice, readAudioSliceSettings, type AsOutput,
} from './audioslice';

const CORE = readAudioSliceSettings({ on: true });
const STEREO = readAudioSliceSettings({ on: true, stereo: true });

describe('AudioSlice lane vocabulary', () => {
  it('has unique keys and addresses, and only asks for streams AudioSlice carries', () => {
    const keys = new Set(AS_LANES.map((l) => l.key));
    const addrs = new Set(AS_LANES.map((l) => l.addr));
    expect(keys.size).toBe(AS_LANES.length);
    expect(addrs.size).toBe(AS_LANES.length);
    for (const l of AS_LANES) {
      const stem = AS_STEM[l.stem];
      if (l.stream === 'onset') expect(stem >= AS_STEM.drums && stem <= AS_STEM.audio, `${l.key} onset`).toBe(true);
      if (l.stream === 'pitch') expect(stem <= AS_STEM.bass, `${l.key} pitch`).toBe(true);
      if (l.stream === 'pan' || l.stream === 'spread') expect(stem <= AS_STEM.tom, `${l.key} stereo`).toBe(true);
      expect(l.addr.startsWith('/audioslice/')).toBe(true);
    }
  });

  it('core is the loudness, hits, pitch, beat, downbeat and is-music lanes; stereo adds eight', () => {
    expect(audioSliceLanes(CORE).length).toBe(21);
    expect(audioSliceLanes(STEREO).length).toBe(29);
    expect(audioSliceLanes(CORE).some((l) => l.stream === 'pan')).toBe(false);
  });

  it('is recorded by ● AS CAPTURE: it leaves capture out [0.51.0]', () => {
    expect(audioSlicePlugin.capture).toBeUndefined();
  });

  it('finds a lane by its address, including the tempo-group beat alias', () => {
    expect(laneByAddress('/audioslice/kick/onset')?.key).toBe('kick.onset');
    expect(laneByAddress(AS_TEMPO_BEAT_ADDR)?.key).toBe('beat');
    expect(laneByAddress('/audioslice/nope')).toBeUndefined();
  });

  it('builds the modulator AudioSlice needs for each lane', () => {
    const kickHit = modulatorFor(laneByAddress('/audioslice/kick/onset')!);
    expect(kickHit).toMatchObject({ sourceIndex: AS_STEM.kick, stemMode: AS_STREAM.onset, switchMode: false, outputType: 0, rangeMin: 0, rangeMax: 1, enabled: true, alpha: 1 });
    expect(kickHit.envThreshold).toBeUndefined();          // AudioSlice's tuned onset default
    const pitch = modulatorFor(laneByAddress('/audioslice/vocals/pitch')!);
    expect(pitch.stemMode).toBe(AS_STREAM.pitch);
    expect(pitch.envThreshold).toBe(0.15);
    expect(pitch.alpha).toBeCloseTo(msToAlpha(30), 6);
    const beat = modulatorFor(laneByAddress('/audioslice/beat')!);
    expect(beat).toMatchObject({ sourceIndex: AS_STEM.beat, switchMode: true, outputType: 1 });
    expect(modulatorFor(laneByAddress('/audioslice/downbeat')!).sourceIndex).toBe(AS_STEM.model_downbeat);
    expect(msToAlpha(0)).toBe(1);
    expect(msToAlpha(30)).toBeCloseTo(11.6099 / 41.6099, 6);
  });
});

function withIds(mods: ReturnType<typeof modulatorFor>[], from = 0): AsOutput['modulators'] {
  return mods.map((m, i) => ({ ...m, id: from + i }));
}

describe('planAudioSlice', () => {
  const lanes = audioSliceLanes(CORE);

  it('creates the StruKture group and every lane on a clean AudioSlice', () => {
    const plan = planAudioSlice([], 9722, lanes);
    expect(plan.output).toBeNull();
    expect(plan.createOutput).toMatchObject({ name: AS_OUTPUT_NAME, ipAddress: '127.0.0.1', port: 9722, sendInterval: 11, sendBeat: true, tempoPath: AS_BPM_ADDR });
    expect(plan.createMods.length).toBe(lanes.length);
    expect(plan.patchMods).toEqual([]);
  });

  it('reuses the group by name, adds the missing lanes, repairs drift and leaves other modulators alone', () => {
    const kickEnergy = modulatorFor(laneByAddress('/audioslice/kick/energy')!);
    const kickHit = { ...modulatorFor(laneByAddress('/audioslice/kick/onset')!), sourceIndex: AS_STEM.snare };   // drifted
    const beat = { ...modulatorFor(laneByAddress('/audioslice/beat')!), switchMode: false, outputType: 0 };      // drifted
    const foreign = { ...kickEnergy, path: '/composition/layers/1/video/opacity' };
    const existing: AsOutput[] = [{ id: 3, name: 'strukture', ipAddress: '127.0.0.1', port: 9722, sendBeat: true, tempoPath: AS_BPM_ADDR, modulators: withIds([kickEnergy, kickHit, foreign, beat], 10) }];
    const plan = planAudioSlice(existing, 9722, lanes);
    expect(plan.output?.id).toBe(3);
    expect(plan.createOutput).toBeUndefined();
    expect(plan.patchOutput).toBeUndefined();
    expect(plan.createMods.length).toBe(lanes.length - 3);
    expect(plan.patchMods).toEqual([
      { id: 11, path: '/audioslice/kick/onset', body: { sourceIndex: AS_STEM.kick } },
      { id: 13, path: '/audioslice/beat', body: { switchMode: true, outputType: 1 } },
    ]);
    expect(plan.unchanged).toBe(1);
    expect(plan.foreign).toBe(1);
  });

  it('does not touch thresholds or smoothing tuned in AudioSlice', () => {
    const pitch = { ...modulatorFor(laneByAddress('/audioslice/vocals/pitch')!), envThreshold: 0.3, alpha: 0.05 };
    const plan = planAudioSlice([{ id: 1, name: AS_OUTPUT_NAME, ipAddress: '127.0.0.1', port: 9722, modulators: withIds([pitch]) }], 9722, lanes);
    expect(plan.patchMods).toEqual([]);
    expect(plan.unchanged).toBe(1);
  });

  it('matches a differently named group on the listen port, and moves a StruKture group that points elsewhere', () => {
    const byPort = planAudioSlice([{ id: 7, name: 'TD', ipAddress: '127.0.0.1', port: 9722, modulators: [] }], 9722, lanes);
    expect(byPort.output?.id).toBe(7);
    expect(byPort.createOutput).toBeUndefined();
    const moved = planAudioSlice([{ id: 8, name: AS_OUTPUT_NAME, ipAddress: '10.0.0.5', port: 7000, sendBeat: false, tempoPath: '/lx/bpm', modulators: [] }], 9722, lanes);
    expect(moved.output?.id).toBe(8);
    expect(moved.patchOutput).toEqual({ ipAddress: '127.0.0.1', port: 9722, sendBeat: true, tempoPath: AS_BPM_ADDR, tempoPayload: '%BPMVAL%' });
  });

  it('is idempotent once applied', () => {
    const first = planAudioSlice([], 9722, lanes);
    const applied: AsOutput[] = [{ id: 1, ...outputBody(9722), modulators: withIds(first.createMods, 100) }];
    const second = planAudioSlice(applied, 9722, lanes);
    expect(second.createOutput).toBeUndefined();
    expect(second.patchOutput).toBeUndefined();
    expect(second.createMods).toEqual([]);
    expect(second.patchMods).toEqual([]);
    expect(second.unchanged).toBe(lanes.length);
  });

  it('normalises AudioSlice\'s id-keyed objects and plain arrays alike', () => {
    const keyed = normalizeOutputs({ outputs: { '2': { id: 2, name: 'A', ipAddress: '127.0.0.1', port: '9722', modulators: { '5': { path: '/x', sourceIndex: '4', stemMode: 3, enabled: true } } } } });
    expect(keyed).toEqual([{ id: 2, name: 'A', ipAddress: '127.0.0.1', port: 9722, sendInterval: undefined, sendBeat: undefined, tempoPath: undefined, tempoPayload: undefined, beatPath: undefined, beatPayload: undefined,
      modulators: [{ id: 5, path: '/x', sourceIndex: 4, stemMode: 3, enabled: true, switchMode: undefined, outputType: undefined, rangeMin: undefined, rangeMax: undefined }] }]);
    const arr = normalizeOutputs([{ id: 9, name: 'B', ipAddress: '127.0.0.1', port: 7000, modulators: [{ id: 1, path: '/y' }] }]);
    expect(arr[0].id).toBe(9);
    expect(arr[0].modulators[0].path).toBe('/y');
    expect(normalizeOutputs(null)).toEqual([]);
  });
});

describe('status and settings', () => {
  it('reads /state defensively', () => {
    const s = parseAudioSliceState({ audio: { hearingAudio: true, inputLevel: 0.3 }, tempo: { bpm: 128.5, beatInBar: 2, beatsPerBar: 4, clockSource: 2, isMusic: 0.9 }, engine: { modelKeepingUp: false } });
    expect(s).toMatchObject({ hearing: true, level: 0.3, bpm: 128.5, beatInBar: 2, beatsPerBar: 4, clock: 'tracker', isMusic: true, keepingUp: false });
    expect(parseAudioSliceState({})).toMatchObject({ hearing: false, bpm: 0, beatsPerBar: 4, keepingUp: true, isMusic: false });
    expect(parseAudioSliceState(undefined).clock).toBe('');
  });

  it('normalises saved settings and defaults bad ports', () => {
    expect(readAudioSliceSettings(undefined)).toEqual({ on: false, listenPort: '9722', apiPort: '8722', token: '', stereo: false });
    expect(readAudioSliceSettings({ on: true, listenPort: 70000, apiPort: '8800', token: ' t ', stereo: 'yes' })).toEqual({ on: true, listenPort: '9722', apiPort: '8800', token: 't', stereo: false });
    expect(readAudioSliceSettings({ listenPort: 9800 }).listenPort).toBe('9800');
  });

  it('writes the manual setup with the port and every lane address', () => {
    const text = audioSliceManualSetup(readAudioSliceSettings({ listenPort: '9800' }));
    expect(text).toContain('port 9800');
    expect(text).toContain('kick · onset → /audioslice/kick/onset');
    expect(text).toContain('switch ON · INT');
    expect(text).not.toContain('/audioslice/vocals/pan');
    expect(audioSliceManualSetup(STEREO)).toContain('/audioslice/vocals/pan');
  });
});
