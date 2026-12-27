import { describe, expect, it } from 'vitest';
import { audibleStems, otherParts, stemCurves, stemMixLabel } from './stems';
import { deformerLine, pickLyricsModel, pickSecondLyricsModel, stemEngineLine, stemJobOptions, stemsDeviceText, lastLogLine, type StemEngineStatus } from './stemEngine';
import { encodeWav } from './jobs';

const READY: StemEngineStatus = { state: 'ready', message: '', version: '', pythonPath: '', root: '', log: '', busy: false, exists: true, stemsDevice: '', stemsGpu: '', stemsCuda: '', stemsNote: '', lyricsVersion: '', lyricsModelPath: '', lyricsModelSha256: '', lyricsCuda: 0, lyricsModels: [], progress: 1, stage: '', earshotState: 'unknown', earshotMessage: '', earshot: null, earshotHome: '', deformerState: 'missing', deformerMessage: '' };

describe('the parts of OTHER (DeFormer)', () => {
  const parts = ['E-GUITAR', 'PIANO', 'STRINGS'];
  it('a muted part leaves the others in OTHER\'s place; a soloed part is heard alone or with other stems', () => {
    expect(audibleStems([], [], parts)).toBeNull();
    expect(audibleStems([], ['PIANO'], parts)).toEqual(['DRUMS', 'BASS', 'VOCALS', 'E-GUITAR', 'STRINGS']);
    expect(audibleStems([], ['VOCALS'], parts)).toEqual(['DRUMS', 'BASS', 'OTHER']);
    expect(audibleStems([], ['OTHER', 'PIANO'], parts)).toEqual(['DRUMS', 'BASS', 'VOCALS']);
    expect(audibleStems(['E-GUITAR'], [], parts)).toEqual(['E-GUITAR']);
    expect(audibleStems(['STRINGS', 'DRUMS'], [], parts)).toEqual(['DRUMS', 'STRINGS']);
    expect(audibleStems(['OTHER'], ['PIANO'], parts)).toEqual(['E-GUITAR', 'STRINGS']);
    // OTHER is its parts added up: never heard together with one of them
    expect(audibleStems(['OTHER', 'PIANO'], [], parts)).toEqual(['OTHER']);
  });

  it('says what is heard', () => {
    expect(stemMixLabel([], ['VOCALS', 'PIANO'], parts)).toBe('all but VOCALS, PIANO');
    expect(stemMixLabel([], ['OTHER', 'PIANO'], parts)).toBe('all but OTHER');
    expect(stemMixLabel(['PIANO', 'BASS'], [], parts)).toBe('BASS + PIANO');
  });

  it('are DeFormer\'s, and only those the song has: a six-stem Demucs piano is no part of its OTHER', () => {
    const files = { other: { path: 'o' }, piano: { path: 'p' }, e_guitar: { path: 'g' } };
    expect(otherParts({ backend: 'DeFormer', files })).toEqual(['E-GUITAR', 'PIANO']);
    expect(otherParts({ backend: 'Demucs', files })).toEqual([]);
  });

  it('makes the stems when it is chosen, installed and has the NVIDIA GPU; else Demucs does', () => {
    const on = { state: 'ready' as const, pythonPath: '/py', stemsDevice: 'cuda' as const, deformerState: 'ready' as const };
    expect(stemJobOptions(on, 'auto', 'deformer-m')).toEqual({ backend: 'deformer', model: 'deformer-m', pythonPath: '/py', device: 'cuda' });
    expect(stemJobOptions(on, 'cpu', 'deformer-s')).toMatchObject({ backend: 'demucs', device: 'cpu' });   // a CPU takes hours for one song
    for (const stemsDevice of ['mps', 'cpu'] as const) expect(stemJobOptions({ ...on, stemsDevice }, 'auto', 'deformer-m')).toMatchObject({ backend: 'demucs', device: stemsDevice });
    expect(stemJobOptions({ ...on, stemsDevice: '' }, 'auto', 'deformer-m')).toMatchObject({ backend: 'demucs' });
    expect(stemJobOptions(on, 'auto')).toMatchObject({ backend: 'demucs' });
    for (const deformerState of ['missing', 'installing', 'error'] as const) expect(stemJobOptions({ ...on, deformerState }, 'auto', 'deformer-m')).toMatchObject({ backend: 'demucs' });
  });

  it('the Settings line', () => {
    expect(deformerLine({ ...READY, state: 'missing' }).text).toContain('needs the stem engine');
    expect(deformerLine(READY).text).toContain('INSTALL DEFORMER');
    expect(deformerLine({ ...READY, deformerState: 'installing', progress: 0.4, stage: 'downloading deformer-m (610 MB)' }).text).toBe('INSTALLING 40% · downloading deformer-m (610 MB)');
    expect(deformerLine({ ...READY, deformerState: 'ready', deformerMessage: 'DeFormer 1.0.0' }).text).toBe('READY · DeFormer 1.0.0');
    for (const stemsDevice of ['cpu', 'mps'] as const) expect(deformerLine({ ...READY, stemsDevice, deformerState: 'ready', deformerMessage: 'DeFormer 1.0.0' }).text).toContain('NEEDS AN NVIDIA GPU');
  });
});

describe('real stems', () => {
  it('derives 30 fps energy / low / high curves from a stem channel', () => {
    const sr = 48000;
    const n = sr * 2; // 2 s
    const ch = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      ch[i] = t < 1 ? 0.8 * Math.sin(2 * Math.PI * 60 * t) : 0.8 * Math.sin(2 * Math.PI * 6000 * t);
    }
    const c = stemCurves(ch, sr);
    expect(c.energy.length).toBe(60);
    expect(c.low[10]).toBeGreaterThan(0.6);   // bass second → low curve high
    expect(c.low[50]).toBeLessThan(0.3);      // treble second → low curve low
    expect(c.high[50]).toBeGreaterThan(0.6);
    expect(c.high[10]).toBeLessThan(0.3);
    expect(Math.max(...c.energy)).toBeCloseTo(1, 5);
  });

  it('builds Demucs job options only when the managed engine is ready', () => {
    expect(stemJobOptions({ state: 'missing', pythonPath: '', stemsDevice: 'cuda' })).toBeNull();
    // before a check names a device, Demucs chooses (no device option)
    expect(stemJobOptions({ state: 'ready', pythonPath: 'C:/x/python.exe', stemsDevice: '' })).toEqual({ backend: 'demucs', model: 'htdemucs', allowModelDownload: true, pythonPath: 'C:/x/python.exe' });
    expect(stemEngineLine({ ...READY, version: 'demucs 4.1.0 torch 2.14.0+cpu' }).text).toBe('READY · demucs 4.1.0 torch 2.14.0+cpu');
    expect(lastLogLine('a\nb\n\nc \n')).toBe('c');
  });

  it('GPU STEMS: passes the engine\'s device, and the CPU when Stems run on says so', () => {
    const gpu = { state: 'ready' as const, pythonPath: 'C:/x/python.exe', stemsDevice: 'cuda' as const };
    expect(stemJobOptions(gpu)).toMatchObject({ device: 'cuda' });
    expect(stemJobOptions(gpu, 'cpu')).toMatchObject({ device: 'cpu' });
    expect(stemJobOptions({ ...gpu, stemsDevice: 'cpu' })).toMatchObject({ device: 'cpu' });
    expect(stemJobOptions({ ...gpu, stemsDevice: 'mps' })).toMatchObject({ device: 'mps' });
    // a CPU-only engine with Stems run on left on auto still says CPU, and an unchecked engine on CPU forces it
    expect(stemJobOptions({ ...gpu, stemsDevice: '' }, 'cpu')).toMatchObject({ device: 'cpu' });
  });

  it('GPU STEMS: the Settings line names the device, and why a GPU is not used', () => {
    const rtx = { ...READY, version: 'demucs 4.1.0 torch 2.11.0+cu128', stemsDevice: 'cuda' as const, stemsGpu: 'NVIDIA GeForce RTX 5090 Laptop GPU', stemsCuda: '12.8' };
    expect(stemEngineLine(rtx).text).toBe('READY · demucs 4.1.0 torch 2.11.0+cu128 · GPU · NVIDIA GeForce RTX 5090 Laptop GPU');
    expect(stemEngineLine(rtx, 'cpu').text).toBe('READY · demucs 4.1.0 torch 2.11.0+cu128 · CPU (set in Stems run on; the engine has the GPU · NVIDIA GeForce RTX 5090 Laptop GPU)');
    expect(stemEngineLine({ ...READY, version: 'demucs 4.1.0 torch 2.15.0+cpu', stemsDevice: 'cpu' }).text).toBe('READY · demucs 4.1.0 torch 2.15.0+cpu · CPU');
    expect(stemEngineLine({ ...READY, version: 'demucs 4.1.0 torch 2.11.0+cu128', stemsDevice: 'cpu', stemsNote: 'the GPU did not run: no kernel image' }).text)
      .toBe('READY · demucs 4.1.0 torch 2.11.0+cu128 · CPU — the GPU did not run: no kernel image');
    expect(stemsDeviceText({ stemsDevice: 'mps', stemsGpu: 'Apple GPU' })).toBe('Apple GPU');
    expect(stemsDeviceText({ stemsDevice: '', stemsGpu: '' })).toBe('');
  });

  it('encodes a decoded buffer as 16-bit PCM WAV', () => {
    const buf = { numberOfChannels: 1, length: 4, sampleRate: 8000, getChannelData: () => Float32Array.from([0, 0.5, -0.5, 1]) } as unknown as AudioBuffer;
    const wav = new DataView(encodeWav(buf));
    expect(String.fromCharCode(wav.getUint8(0), wav.getUint8(1), wav.getUint8(2), wav.getUint8(3))).toBe('RIFF');
    expect(wav.getUint16(22, true)).toBe(1);
    expect(wav.getUint32(24, true)).toBe(8000);
    expect(wav.getInt16(44 + 2, true)).toBe(Math.round(0.5 * 0x7fff));
    expect(wav.getInt16(44 + 6, true)).toBe(0x7fff);
  });
});

describe('the models that listen to the lyrics', () => {
  const m = (name: string) => ({ name: `faster-whisper-${name}`, path: `/models/${name}`, sha256: 'a'.repeat(64) });
  const on = (cuda: number, ...names: string[]): StemEngineStatus => ({ ...READY, lyricsCuda: cuda, lyricsModels: [{ name: 'wav2vec2-asr-base-960h', path: '/models/w', sha256: 'b'.repeat(64) }, ...names.map(m)] });
  const second = (s: StemEngineStatus, choice = 'auto') => pickSecondLyricsModel(pickLyricsModel(choice, s), s)?.name ?? null;

  it('a second large model listens beside the first on a GPU, and only there [0.66.0]', () => {
    expect(second(on(1, 'base', 'small', 'large-v2', 'large-v3'))).toBe('faster-whisper-large-v2');
    expect(second(on(1, 'base', 'small', 'large-v2', 'large-v3'), 'faster-whisper-large-v2')).toBe('faster-whisper-large-v3');
    expect(second(on(1, 'large-v3', 'distil-large-v3'))).toBe('faster-whisper-distil-large-v3');
    expect(second(on(1, 'base', 'small', 'large-v3'))).toBeNull();             // what the installer puts in: one large model
    expect(second(on(0, 'large-v2', 'large-v3', 'distil-large-v3'))).toBeNull(); // minutes a pass on the CPU
    expect(second(on(1, 'small', 'large-v2', 'large-v3'), 'faster-whisper-small')).toBeNull(); // chosen for its speed
    expect(pickSecondLyricsModel(null, on(1, 'large-v2'))).toBeNull();
  });
});

describe('stem engine install progress', () => {
  it('shows the installer phase and percent while installing', async () => {
    const { stemEngineLine } = await import('./stemEngine');
    const base = { message: 'installing', version: '', pythonPath: '', root: '', log: 'pip output line', busy: true, exists: false, stemsDevice: '' as const, stemsGpu: '', stemsCuda: '', stemsNote: '', lyricsVersion: '', lyricsModelPath: '', lyricsModelSha256: '', lyricsCuda: 0, lyricsModels: [], earshotState: 'unknown' as const, earshotMessage: '', earshot: null, earshotHome: '', deformerState: 'missing' as const, deformerMessage: '' };
    expect(stemEngineLine({ ...base, state: 'installing', progress: 0.42, stage: 'downloading the large-v3 model (3 GB)' }).text).toBe('INSTALLING 42% · downloading the large-v3 model (3 GB)');
    expect(stemEngineLine({ ...base, state: 'installing', progress: 0, stage: '' }).text).toBe('INSTALLING 0% · pip output line');
  });
});
