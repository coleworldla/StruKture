/**
 * BACKUP STRUKTURE [0.43.0] — H2, the page's audio hold: every sound the page makes leaves through clock.ts's two exits
 * (the music's and the timecode output's gain), so a STANDBY with STANDBY AUDIO SILENT is silent at the page.
 *
 * The sources are read (X36): in every non-test file that uses Web Audio, each read of a context's `.destination` sits in
 * the exits (makeExit / musicExit / tcExit), in routeTcOut's channel set-up and the LTC status line's channel count — or
 * in analysis.ts's OfflineAudioContext, which renders to no device. Nothing but the exits connects to a destination.
 *
 * And the exits behave: held, both stand at 0 from the first sound while the music and the LTC HOLD frame run on behind
 * them; released, a 10 ms ramp to 1 — no source restarted, no source stopped; the timecode exit carries the LTC device's
 * channels as routeTcOut sets them. A demotion silences them at once under STANDBY AUDIO SILENT; a promotion opens them
 * only as far as the holds allow.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) return f === 'test' ? [] : sources(p);
    return /\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f) && !f.endsWith('.d.ts') ? [p] : [];
  });
}

/** a file that makes or takes Web Audio contexts and nodes */
const WEB_AUDIO = /\b(?:Offline|Base)?AudioContext\b|\baudioContext\(\)|\.create(?:Gain|BufferSource|ChannelMerger|ChannelSplitter|Oscillator|MediaStreamSource|BiquadFilter|Analyser|ScriptProcessor|DynamicsCompressor)\(/;

interface DestRead { file: string; fn: string; receiver: string; line: number; connected: boolean }

/** every `<x>.destination` of a file: the function it sits in, what it is read on, and whether it is a connect's argument */
function destinationReads(file: string): DestRead[] {
  const text = readFileSync(file, 'utf8');
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: DestRead[] = [];
  const fnOf = (n: ts.Node): string => {
    for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
      if (ts.isFunctionDeclaration(p) && p.name) return p.name.text;
      if ((ts.isArrowFunction(p) || ts.isFunctionExpression(p)) && ts.isVariableDeclaration(p.parent) && ts.isIdentifier(p.parent.name)) return p.parent.name.text;
    }
    return '(module)';
  };
  const visit = (n: ts.Node) => {
    if (ts.isPropertyAccessExpression(n) && n.name.text === 'destination') {
      const call = n.parent && ts.isCallExpression(n.parent) && n.parent.arguments.includes(n) ? n.parent : null;
      const connected = !!call && ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === 'connect';
      out.push({ file: relative(SRC, file).replace(/\\/g, '/'), fn: fnOf(n), receiver: n.expression.getText(sf), line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1, connected });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** the text of a top-level function of a file */
function fnText(file: string, name: string): string {
  const text = readFileSync(resolve(SRC, file), 'utf8');
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const f = sf.statements.find((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && s.name?.text === name);
  return f ? f.getText(sf) : '';
}

/** what an audio context is called where its destination is read; a LightAct preset's `destination` is a timeline, no sound */
const CONTEXT = /^(?:c|ac|oc|ctx|context|audioCtx|\w*Ctx|\w*Context|audioContext\(\)|tcContext\(\))$/;
const NOT_AUDIO = /preset/i;

describe('the sources (X36)', () => {
  const all = sources(SRC).filter((f) => WEB_AUDIO.test(readFileSync(f, 'utf8'))).flatMap(destinationReads);
  const reads = all.filter((r) => CONTEXT.test(r.receiver));

  it('every read of a context\'s destination is in the exits, the LTC routing, the LTC status line or the offline analysis', () => {
    const allowed: Record<string, string[]> = {
      'engine/clock.ts': ['makeExit', 'musicExit', 'tcExit', 'routeTcOut', 'timecodeOutputState'],
      'engine/analysis.ts': ['renderBand'],
    };
    const stray = reads.filter((r) => !(allowed[r.file] ?? []).includes(r.fn)).map((r) => `${r.file}:${r.line} ${r.fn} ${r.receiver}.destination`);
    expect(stray).toEqual([]);
    expect(reads.some((r) => r.file === 'engine/clock.ts' && r.fn === 'makeExit')).toBe(true);
    // in a Web Audio file every `.destination` is told apart: a context's, or a LightAct preset's — none unknown
    const unknown = all.filter((r) => !CONTEXT.test(r.receiver) && !NOT_AUDIO.test(r.receiver)).map((r) => `${r.file}:${r.line} ${r.receiver}.destination`);
    expect(unknown).toEqual([]);
  });

  it('only the exits connect to a destination (and the offline analysis, to its own render)', () => {
    const connects = all.filter((r) => r.connected).map((r) => `${r.file} ${r.fn} ${r.receiver}`);
    expect(connects).toEqual(['engine/analysis.ts renderBand oc', 'engine/clock.ts makeExit c']);
    expect(readFileSync(resolve(SRC, 'engine/analysis.ts'), 'utf8')).toMatch(/const oc = new OfflineAudioContext\(/);
  });

  it('the music connects to its exit; the timecode routing reads the device only to set its channels and connects to its exit', () => {
    expect(fnText('engine/clock.ts', 'playNow')).toMatch(/\.connect\(musicExit\(ctx\)\)/);
    const route = fnText('engine/clock.ts', 'routeTcOut');
    expect(route).toMatch(/node\.connect\(exit\)/);
    expect(route).toMatch(/merger\.connect\(exit\)/);
    expect(route).not.toMatch(/connect\(\s*dest\b/);
    // every LTC node goes through routeTcOut: the file branch, the generator, the HOLD frame
    expect(fnText('engine/clock.ts', 'makeTcSource')).toMatch(/routeTcOut\(/);
    expect(fnText('engine/clock.ts', 'startLtcGenerator')).toMatch(/routeTcOut\(/);
    expect(fnText('engine/clock.ts', 'refreshTcHold')).toMatch(/routeTcOut\(/);
  });
});

// ---------- the exits at work ----------

interface Param { value: number; events: string[]; cancelScheduledValues(t: number): void; setValueAtTime(v: number, t: number): void; linearRampToValueAtTime(v: number, t: number): void }
interface FakeNode { kind: string; to: { node: unknown; out?: number; in?: number }[]; channelCount: number; channelCountMode: string; channelInterpretation: string; connect(n: unknown, out?: number, inp?: number): unknown; disconnect(): void }

const made = { sources: 0, stops: 0, gains: [] as (FakeNode & { gain: Param })[], ctxs: [] as FakeContext[], last: null as FakeNode | null };

function node(kind: string): FakeNode {
  const n: FakeNode = {
    kind, to: [], channelCount: 2, channelCountMode: 'max', channelInterpretation: 'speakers',
    connect(t, out, inp) { n.to.push({ node: t, out, in: inp }); return t; },
    disconnect() { n.to = []; },
  };
  return n;
}
function param(v: number): Param {
  const p: Param = {
    value: v, events: [],
    cancelScheduledValues(t) { p.events.push(`cancel@${t.toFixed(3)}`); },
    setValueAtTime(x, t) { p.events.push(`set ${x}@${t.toFixed(3)}`); },
    linearRampToValueAtTime(x, t) { p.events.push(`ramp ${x}@${t.toFixed(3)}`); p.value = x; },
  };
  return p;
}

/** an AudioContext that records what is made and connected; its clock is the test's */
class FakeContext {
  static time = 5;
  state = 'running';
  outputLatency = 0;
  sampleRate = 48000;
  destination = { ...node('destination'), maxChannelCount: 8 };
  constructor() { made.ctxs.push(this); }
  get currentTime() { return FakeContext.time; }
  resume() { return Promise.resolve(); }
  createGain() { const g = Object.assign(node('gain'), { gain: param(1) }); made.gains.push(g); return g; }
  createChannelMerger(n: number) { return Object.assign(node('merger'), { inputs: n }); }
  createChannelSplitter() { return node('splitter'); }
  createBuffer(_ch: number, len: number) { const d = new Float32Array(len); return { length: len, duration: len / 48000, numberOfChannels: 1, getChannelData: () => d }; }
  createBufferSource() {
    made.sources++;
    const s = Object.assign(node('source'), { buffer: null, loop: false, playbackRate: param(1), onended: null, start() {}, stop() { made.stops++; } });
    made.last = s;
    return s;
  }
}
vi.stubGlobal('AudioContext', FakeContext);

describe('the exits at work', () => {
  let clock: typeof import('./clock');
  let gate: typeof import('./backupGate');
  const buffer = { duration: 30, numberOfChannels: 1, length: 30 * 48000, sampleRate: 48000 } as unknown as AudioBuffer;
  const LTC = { on: true, deviceId: 'default', side: 'auto' as const, leadMs: 0, source: 'generate' as const, levelDb: -10, fpsSel: '30', showOffsetSec: 0, hold: true, channel: '' };

  beforeAll(async () => {
    // the boot script's word before anything reads the gate: BACKUP on, every hold held (a STANDBY, STANDBY AUDIO SILENT)
    window.__STRUKTURE_BACKUP_BOOT__ = { enabled: true, designation: 'BACKUP', holds: { osc: true, dmx: true, midi: true, audio: true }, standbyAudio: 'silent' };
    clock = await import('./clock');
    gate = await import('./backupGate');
  });
  afterAll(() => {
    if (clock.useTransport.getState().playing) clock.pause();
    clock.setTimecodeOutput({ ...LTC, on: false });
    clock.setBuffer(null);
    delete window.__STRUKTURE_BACKUP_BOOT__;
  });

  // the music's context is made first (play), the LTC's second (the LTC output switched on): each exit is the gain on its device
  const musicGain = () => made.gains.find((g) => g.to.some((t) => t.node === made.ctxs[0]?.destination))!;
  const tcGain = () => made.gains.find((g) => g.to.some((t) => t.node === made.ctxs[1]?.destination))!;

  it('held from the first sound: the music plays into its exit at 0, on to the device', () => {
    clock.setBuffer(buffer);
    clock.play();
    expect(clock.useTransport.getState().playing).toBe(true);
    expect(made.ctxs).toHaveLength(1);
    expect(made.gains).toHaveLength(1);
    expect(musicGain().gain.value).toBe(0);
    expect(made.sources).toBe(1);
  });

  it('released: a 10 ms ramp to 1 — no source made again, none stopped; held again: back to 0', () => {
    FakeContext.time = 7;
    gate.setPageHolds({ audio: false, osc: false, dmx: false, midi: false }, 'live', 3);
    expect(musicGain().gain.events).toEqual(['cancel@7.000', 'set 0@7.000', 'ramp 1@7.010']);
    expect([made.sources, made.stops]).toEqual([1, 0]);
    expect(clock.useTransport.getState().playing).toBe(true);
    FakeContext.time = 9;
    gate.setPageHolds({ audio: true }, 'standby', 4);
    expect(musicGain().gain.events.slice(-1)).toEqual(['ramp 0@9.010']);
    expect(musicGain().gain.value).toBe(0);
    expect([made.sources, made.stops]).toEqual([1, 0]);
  });

  it('the LTC HOLD frame loops into its exit at 0; the exit carries the device\'s channels (one output of a multichannel interface stays that output); released, it opens with no restart', () => {
    clock.pause();                                                 // (the music's source stops: a pause)
    clock.setTimecodeOutput(LTC);                                  // stopped, HOLD on: the stopped frame loops into the LTC exit
    expect(made.ctxs).toHaveLength(2);
    expect(made.last!.to.map((t) => t.node)).toEqual([tcGain()]);  // the HOLD frame, on both speaker channels, into the exit
    expect(tcGain()).toMatchObject({ channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers' });
    expect(tcGain().gain.value).toBe(0);
    clock.setTimecodeOutput({ ...LTC, channel: '3' });              // output 3 of 8
    const dest = made.ctxs[1].destination;
    expect([dest.channelCount, dest.channelInterpretation]).toEqual([3, 'discrete']);
    expect(tcGain()).toMatchObject({ channelCount: 3, channelCountMode: 'explicit', channelInterpretation: 'discrete' });
    const merger = made.last!.to[0];                               // the HOLD frame into input 3 of a merger, the merger into the exit
    expect([(merger.node as FakeNode).kind, merger.out, merger.in]).toEqual(['merger', 0, 2]);
    expect((merger.node as FakeNode).to.map((t) => t.node)).toEqual([tcGain()]);
    expect(made.gains).toHaveLength(2);                            // the same exit, never a second one
    const sources = made.sources, stops = made.stops;
    FakeContext.time = 10;
    gate.setPageHolds({ audio: false }, 'live', 5);
    expect(tcGain().gain.events.slice(-3)).toEqual(['cancel@10.000', 'set 0@10.000', 'ramp 1@10.010']);
    expect([musicGain().gain.value, tcGain().gain.value]).toEqual([1, 1]);
    expect([made.sources, made.stops]).toEqual([sources, stops]);
  });

  it('the audio step: a demotion silences both at once under SILENT, whatever the holds say yet; a promotion opens them only as the holds allow', async () => {
    const { startBackupFollow } = await import('./backupFollow');
    const { runRoleSteps } = await import('./backupHooks');
    const stop = startBackupFollow();
    try {
      FakeContext.time = 11;
      expect(musicGain().gain.value).toBe(1);
      await runRoleSteps({ role: 'standby', epoch: 6, cause: 'handover', forced: false });
      expect([musicGain().gain.value, tcGain().gain.value]).toEqual([0, 0]);   // the holds still say open: the step closed both anyway
      gate.setPageHolds({ audio: true }, 'standby', 6);
      await runRoleSteps({ role: 'live', epoch: 7, cause: 'quiet', forced: false });
      expect(musicGain().gain.value).toBe(0);                      // the holds not released yet: still silent
      gate.setPageHolds({ audio: false }, 'live', 7);
      expect([musicGain().gain.value, tcGain().gain.value]).toEqual([1, 1]);
    } finally { stop(); }
  });
});
