import { describe, expect, it } from 'vitest';
import { TIMECODE_CHECKS } from './timecode';
import { engines, FX_PERF, fxSong, NATIVE_SENTINEL, nativeSentinels, showCtx, type DeepPartial } from './fixtures';
import { isSkip } from './util';
import { evaluateShowChecks, type PersistMem } from '../showCheck';
import { SHOW_ACTIONS, verdictOf, type ShowFix, type ShowSeverity } from '../showCheckStore';
import type { NativeEngineState, TcEngine } from '../timecode';
import type { NativeLtcStatus } from '../nativeLtc';
import type { LtcStatus } from '../ltcStatus';
import type { CheckDef, RawFinding, ShowCtx, ShowSong, ShowTcOut } from './types';
import { PANEL_KEYS } from '@/dock/tree';
import { SETTINGS_TABS } from '@/settings/settings';
import { isGenericHelp } from '@/shell/hoverHelpContent';

/** 0.39.0 SHOW CHECK › TIMECODE — every check: not in use, found, the near miss, its severities and what it cannot judge. */

const MTC_IN = 'MTC (MIDI device)';
const LTC_IN = 'LTC (audio in)';

const def = (id: string): CheckDef => {
  const d = TIMECODE_CHECKS.find((x) => x.id === id);
  if (!d) throw new Error(`no check ${id}`);
  return d;
};
/** 'gated' = not in use · null = passed · a Skip · a finding */
const run = (id: string, c: ShowCtx) => (def(id).gate(c) ? def(id).run(c) : ('gated' as const));
/** The finding, with the def's severity and title filled in. */
function find(id: string, c: ShowCtx): RawFinding & { severity: ShowSeverity; title: string } {
  const r = run(id, c);
  if (r === 'gated' || r === null || isSkip(r)) throw new Error(`${id}: expected a finding, got ${r === null ? 'null' : r === 'gated' ? 'gated out' : `NOT CHECKED (${r.skip})`}`);
  return { ...r, severity: r.severity ?? def(id).severity, title: r.title ?? def(id).title };
}
const skipOf = (id: string, c: ShowCtx): string => {
  const r = run(id, c);
  if (r === 'gated' || r === null || !isSkip(r)) throw new Error(`${id}: expected NOT CHECKED`);
  return r.skip;
};
const grace = (id: string, f: RawFinding) => { const g = def(id).graceMs; return typeof g === 'function' ? g(f) : g ?? 0; };
const ids = (f: RawFinding) => (f.subjects ?? []).map((s) => s.id);

const nat = (over: Partial<NativeEngineState> = {}): NativeEngineState => ({ inputLocked: false, sourceState: 'offline', timecode: '', currentSec: 0, generatorRunning: false, error: '', ...over });
const song = (n: number, over: Partial<ShowSong> = {}): ShowSong => fxSong({ id: `song_${n}`, name: `Song ${n}`, ...over });
const outStat = (over: { state?: string; lastError?: string } = {}) => ({ state: 'sending', sentCount: 10, lastError: '', lastSentAgeMs: 20, ...over });

/** An MTC engine (ENG 2) that chases the house clock at `rate`; the port it reads is listed. */
const chase = (rate = '30', extra: DeepPartial<ShowCtx> = {}): DeepPartial<ShowCtx> => ({
  S: { mtcIn: 'House MTC' }, tc: { engines: engines({ 1: { on: true, src: MTC_IN, rate, follow: true } }) }, needs: { mtcPorts: { inputs: ['House MTC'], outputs: ['Port A'] } }, ...extra,
});
/** MTC out to "Port A" (listed), from the Generator ENG 1. */
const mtcOut: DeepPartial<ShowCtx> = { S: { mtcOut: 'Port A' } };

describe('tc-no-generator', () => {
  it('not in use without a timecode out, or in the browser', () => {
    expect(run('tc-no-generator', showCtx())).toBe('gated');
    expect(run('tc-no-generator', showCtx({ native: false, S: { mtcOut: 'Port A' } }))).toBe('gated');
    // page LTC needs no Generator: it plays from the transport
    expect(run('tc-no-generator', showCtx({ S: { tcOutOn: true }, tc: { engines: engines({ 0: { on: false } }) } }))).toBe('gated');
  });
  it('MTC out with the Generator switched off: a problem, SWITCH ON A GENERATOR switches ENG 1 back on', () => {
    const f = find('tc-no-generator', showCtx(mtcOut, { tc: { engines: engines({ 0: { on: false } }) } }));
    expect(f.severity).toBe('problem');
    expect(f.detail).toMatch(/^MTC out sends the clock of the first switched-on Generator/);
    expect(f.fix).toMatchObject({ label: 'SWITCH ON A GENERATOR', act: 'generator-on', show: { panel: 'timecode' }, mcp: 'timecode_out {"generator":true}' });
    expect(f.fix?.help).toMatch(/ENG 1, the Generator, back on/);
    expect(grace('tc-no-generator', f)).toBe(3000);
  });
  it('native LTC without a Generator is flagged (it renders silence)', () => {
    const f = find('tc-no-generator', showCtx({ S: { tcOutOn: true }, tc: { nltc: true, engines: engines({ 0: { on: false } }) } }));
    expect(f.detail).toMatch(/^LTC out sends/);
  });
  it('names every output that is on, and offers the first free slot when no Generator slot exists', () => {
    const c = showCtx({ S: { mtcOut: 'Port A', anTcOut: true }, tc: { engines: engines({ 0: { on: true, src: MTC_IN } }) } });
    const f = find('tc-no-generator', c);
    expect(f.detail).toMatch(/^MTC and Art-Net timecode out send/);
    expect(f.fix?.help).toMatch(/Make ENG 2, which is switched off, a Generator/);
  });
  it('every slot on and none a Generator: OPEN TIMECODE, no action', () => {
    const all = engines(Object.fromEntries(Array.from({ length: 8 }, (_, i) => [i, { on: true, src: i === 0 ? MTC_IN : 'Art-Net' }])));
    const f = find('tc-no-generator', showCtx(mtcOut, { tc: { engines: all } }));
    expect(f.fix).toMatchObject({ label: 'OPEN TIMECODE', show: { panel: 'timecode' } });
    expect(f.fix?.act).toBeUndefined();
  });
  it('near miss: the Generator is on', () => {
    expect(run('tc-no-generator', showCtx(mtcOut))).toBeNull();
  });
});

describe('tc-mtc-out', () => {
  const ports = (outputs: string[]) => ({ needs: { mtcPorts: { inputs: [], outputs } } });
  it('not in use with MTC output None, or in the browser', () => {
    expect(run('tc-mtc-out', showCtx())).toBe('gated');
    expect(run('tc-mtc-out', showCtx({ native: false }, mtcOut))).toBe('gated');
    expect(run('tc-mtc-out', showCtx({ mac: true }, mtcOut, ports([])))).not.toBe('gated');
    expect(def('tc-mtc-out').needs).toEqual(['mtcPorts']);
  });
  it('StruKture\'s own port on a Mac: no port to look for — but a port it could not make is reported', () => {
    const macOwn = { mac: true, S: { mtcOut: '@strukture' } };
    // the app makes the port itself: not listed, or the list late, is nothing
    expect(run('tc-mtc-out', showCtx(macOwn, ports([])))).toBeNull();
    expect(run('tc-mtc-out', showCtx(macOwn, { needs: { mtcPorts: null } }))).toBeNull();
    // MidiOutput::createNewDevice failed: the host's MTC output is in error, MTC is not going out
    const failed = { tc: { out: { engine: 0, timecode: '', mtc: outStat({ state: 'error', lastError: NATIVE_SENTINEL }), artnet: null } } };
    const f = find('tc-mtc-out', showCtx(macOwn, ports([]), failed));
    expect(f).toMatchObject({ severity: 'problem', reason: 'own-mac', fix: { label: 'RE-OPEN MTC PORT', act: 'mtc-reopen' } });
    expect(f.detail).toMatch(/^StruKture makes its own MIDI port, StruKture MTC, on this Mac, and this time it could not, so nothing receives MTC\./);
    expect(JSON.stringify(f)).not.toContain(NATIVE_SENTINEL);
    expect(grace('tc-mtc-out', f)).toBe(5000);
    expect(find('tc-mtc-out', showCtx(macOwn, { needs: { mtcPorts: null } }, failed)).reason).toBe('own-mac');
  });
  it('a port that could not be made or opened stands in the MTC service\'s own state — on the polls where the engine\'s output reads fine too', () => {
    const macOwn = { mac: true, S: { mtcOut: '@strukture' } };
    const down = { tc: { mtcOutState: 'error' } };
    // a 4 ms tick with no quarter frame due rewrote the engine's output as online, with no error
    const between = { tc: { out: { engine: 0, timecode: '', mtc: outStat({ state: 'online' }), artnet: null } } };
    expect(find('tc-mtc-out', showCtx(macOwn, ports([]), down, between)).reason).toBe('own-mac');
    // SILENT while stopped: nothing is sent, the engine's output idles with no error — the port is still not there
    const silent = { S: { tcHold: false }, tc: { out: { engine: 0, timecode: '', mtc: outStat({ state: 'idle' }), artnet: null } } };
    expect(find('tc-mtc-out', showCtx(macOwn, ports([]), down, silent)).reason).toBe('own-mac');
    // a listed port the host could not open, likewise
    expect(find('tc-mtc-out', showCtx(mtcOut, ports(['Port A']), down, between)).reason).toBe('open');
    // near miss: the service has the port open, or reports nothing; no Generator opens nothing (tc-no-generator's)
    expect(run('tc-mtc-out', showCtx(macOwn, ports([]), { tc: { mtcOutState: 'online' } }, between))).toBeNull();
    expect(run('tc-mtc-out', showCtx(mtcOut, ports(['Port A']), between))).toBeNull();
    expect(run('tc-mtc-out', showCtx(macOwn, ports([]), down, { tc: { engines: engines({ 0: { on: false } }) } }))).toBeNull();
  });
  it('no Generator on: RE-OPEN MTC PORT is not offered (nothing opens the port) — the port opens with a Generator', () => {
    const noGen = { tc: { engines: engines({ 0: { on: false } }) } };
    const port = find('tc-mtc-out', showCtx(mtcOut, ports(['Port B']), noGen));
    expect(port.reason).toBe('port');
    expect(port.also).toBeUndefined();
    expect(port.detail).toMatch(/reconnect it or pick another port; it opens once a Generator engine is switched on\.$/);
    const own = find('tc-mtc-out', showCtx({ S: { mtcOut: '@strukture' } }, ports([]), noGen));
    expect(own.also).toBeUndefined();
    expect(own.detail).not.toMatch(/RE-OPEN/);
    expect(own.detail).toMatch(/it opens once a Generator engine is switched on\.$/);
  });
  it('A: the own port with no "StruKture MTC" MIDI port on Windows → SETUP GUIDE, also RE-OPEN MTC PORT', () => {
    const f = find('tc-mtc-out', showCtx({ S: { mtcOut: '@strukture' } }, ports(['loopMIDI Port'])));
    expect(f).toMatchObject({ severity: 'problem', reason: 'own', fix: { label: 'SETUP GUIDE', show: { guide: 'set-up-timecode-out-step-by-step' } }, also: { label: 'RE-OPEN MTC PORT', act: 'mtc-reopen' } });
    expect(f.detail).toMatch(/named exactly "StruKture MTC"/);
    expect(grace('tc-mtc-out', f)).toBe(5000);
    // the port is there, whatever its case
    expect(run('tc-mtc-out', showCtx({ S: { mtcOut: '@strukture' } }, ports(['struKture mtc'])))).toBeNull();
  });
  it('B: a named port that is not connected → OPEN SETTINGS › TIMECODE with the MCP write, also RE-OPEN', () => {
    const f = find('tc-mtc-out', showCtx(mtcOut, ports(['Port B'])));
    expect(f).toMatchObject({ reason: 'port', fix: { label: 'OPEN SETTINGS › TIMECODE', show: { settings: 'tc' }, mcp: 'timecode_out {"mtcOutput":"…"}' }, also: { act: 'mtc-reopen' } });
    expect(f.detail).toMatch(/^The MTC port Port A is not connected now/);
  });
  it('C: the port is listed but the host could not open it → RE-OPEN MTC PORT', () => {
    const f = find('tc-mtc-out', showCtx(mtcOut, ports(['Port A']), { tc: { out: { engine: 0, timecode: '', mtc: outStat({ state: 'error' }), artnet: null } } }));
    expect(f).toMatchObject({ reason: 'open', fix: { label: 'RE-OPEN MTC PORT', act: 'mtc-reopen' } });
    expect(run('tc-mtc-out', showCtx(mtcOut, ports(['Port A']), { tc: { out: { engine: 0, timecode: '', mtc: outStat({ lastError: 'x' }), artnet: null } } }))).not.toBeNull();
    // no Generator: nothing is opened at all — tc-no-generator's
    expect(run('tc-mtc-out', showCtx(mtcOut, ports(['Port A']), { tc: { engines: engines({ 0: { on: false } }), out: { engine: 0, timecode: '', mtc: outStat({ state: 'error' }), artnet: null } } }))).toBeNull();
  });
  it('SILENT while stopped (MTC output idle) with the port listed invents nothing; a missing port still shows', () => {
    const silent = { S: { tcHold: false }, tc: { out: { engine: 0, timecode: '', mtc: outStat({ state: 'idle' }), artnet: null } } };
    expect(run('tc-mtc-out', showCtx(mtcOut, ports(['Port A']), silent))).toBeNull();
    expect(find('tc-mtc-out', showCtx(mtcOut, ports([]), silent)).reason).toBe('port');
    expect(find('tc-mtc-out', showCtx({ S: { mtcOut: '@strukture' } }, ports([]), silent)).reason).toBe('own');
  });
  it('the port list did not answer: A / B NOT CHECKED, C still judged', () => {
    const late = { needs: { mtcPorts: null } };
    expect(skipOf('tc-mtc-out', showCtx(mtcOut, late))).toMatch(/MIDI port list did not answer in time/);
    expect(find('tc-mtc-out', showCtx(mtcOut, late, { tc: { out: { engine: 0, timecode: '', mtc: outStat({ state: 'error' }), artnet: null } } })).reason).toBe('open');
  });
  it('near miss: the port is listed and sending', () => {
    expect(run('tc-mtc-out', showCtx(mtcOut, ports(['Port A']), { tc: { out: { engine: 0, timecode: '', mtc: outStat(), artnet: null } } }))).toBeNull();
  });
});

describe('tc-artnet-out', () => {
  it('not in use while Art-Net timecode out is off, or in the browser', () => {
    expect(run('tc-artnet-out', showCtx())).toBe('gated');
    expect(run('tc-artnet-out', showCtx({ native: false, S: { anTcOut: true } }))).toBe('gated');
  });
  it('A: an empty or incomplete host — counted at once', () => {
    const empty = find('tc-artnet-out', showCtx({ S: { anTcOut: true, anHost: '' } }));
    expect(empty).toMatchObject({ severity: 'problem', reason: 'host', fix: { show: { settings: 'tc' }, mcp: 'timecode_out {"artnetHost":"…"}' } });
    expect(empty.detail).toMatch(/its host is empty/);
    expect(grace('tc-artnet-out', empty)).toBe(0);
    expect(find('tc-artnet-out', showCtx({ S: { anTcOut: true, anHost: '192.168' } })).detail).toMatch(/"192\.168" is incomplete/);
  });
  it('B: the host reports the send failing — 5 s grace', () => {
    const f = find('tc-artnet-out', showCtx({ S: { anTcOut: true, anHost: '10.0.0.7', anPort: '6455' }, tc: { out: { engine: 0, timecode: '', mtc: null, artnet: outStat({ state: 'error' }) } } }));
    expect(f.reason).toBe('send');
    expect(f.detail).toMatch(/to 10\.0\.0\.7:6455 fails/);
    expect(grace('tc-artnet-out', f)).toBe(5000);
  });
  it('near miss: a complete host, sending', () => {
    expect(run('tc-artnet-out', showCtx({ S: { anTcOut: true }, tc: { out: { engine: 0, timecode: '', mtc: null, artnet: outStat() } } }))).toBeNull();
  });
  it('SILENT while stopped: an error from before the host changed is not the new host\'s — NOT CHECKED until a send tries it', () => {
    // the last send went to 10.0.0.7 and failed; the operator typed 10.0.0.8 since, and nothing is sent while stopped
    const failed = { tc: { out: { engine: 0, timecode: '', mtc: null, artnet: outStat({ state: 'error', lastError: 'x' }) }, outErrorSeen: { artnet: { target: '10.0.0.7:6454', ageMs: 30000, idleMs: 30000 } } } };
    const silent = { S: { anTcOut: true, anHost: '10.0.0.8', tcHold: false } };
    expect(skipOf('tc-artnet-out', showCtx(silent, failed))).toMatch(/^Art-Net timecode goes out only while the transport plays \(SILENT\), and 10\.0\.0\.8:6454 has not been tried yet/);
    // the same host it failed for: still a problem, said to be the last send's
    const same = find('tc-artnet-out', showCtx({ S: { anTcOut: true, anHost: '10.0.0.7', tcHold: false } }, failed));
    expect(same).toMatchObject({ severity: 'problem', reason: 'send' });
    expect(same.detail).toMatch(/^Sending Art-Net timecode to 10\.0\.0\.7:6454 failed the last time it went out/);
    // HOLD (or playing) sends now: each send renews the error for where it goes — it stands
    expect(find('tc-artnet-out', showCtx({ S: { anTcOut: true, anHost: '10.0.0.8' } }, failed)).detail).toMatch(/to 10\.0\.0\.8:6454 fails/);
    expect(find('tc-artnet-out', showCtx(silent, failed, { transport: { playing: true } })).detail).toMatch(/to 10\.0\.0\.8:6454 fails/);
  });
  it('SILENT while stopped, the same host, nothing tried for over a minute: a warning — the next play tells', () => {
    // the error first seen ages ago (`ageMs`), but what counts is how long nothing was tried (`idleMs`, since the stop)
    const failed = (idleMs: number, ageMs = 600_000) => ({ tc: { out: { engine: 0, timecode: '', mtc: null, artnet: outStat({ state: 'error', lastError: 'x' }) }, outErrorSeen: { artnet: { target: '10.0.0.7:6454', ageMs, idleMs } } } });
    const silent = { S: { anTcOut: true, anHost: '10.0.0.7', tcHold: false } };
    const stale = find('tc-artnet-out', showCtx(silent, failed(90_000)));
    expect(stale).toMatchObject({ severity: 'warning', reason: 'stale', fix: { label: 'OPEN SETTINGS › TIMECODE', show: { settings: 'tc' } } });
    expect(stale.detail).toMatch(/^The last Art-Net timecode send to 10\.0\.0\.7:6454 failed, and SILENT has sent nothing since the transport stopped, so the next play shows whether it gets out now/);
    // just stopped after a failing play: the error is a minute old, but it was tried a moment ago — still the problem
    expect(find('tc-artnet-out', showCtx(silent, failed(30_000)))).toMatchObject({ severity: 'problem', reason: 'send' });
    // playing, or HOLD while stopped, tries it all the time: it stands, whatever the time
    expect(find('tc-artnet-out', showCtx(silent, failed(90_000), { transport: { playing: true } }))).toMatchObject({ severity: 'problem', reason: 'send' });
    expect(find('tc-artnet-out', showCtx({ S: { anTcOut: true, anHost: '10.0.0.7' } }, failed(90_000)))).toMatchObject({ severity: 'problem', reason: 'send' });
  });
});

describe('tc-ltc-heard', () => {
  it('not in use while LTC out is off', () => {
    expect(run('tc-ltc-heard', showCtx({ tc: { ltcHeard: true } }))).toBe('gated');
  });
  it('LTC on the music\'s output with no cable: a problem, OPEN SETTINGS › TIMECODE', () => {
    const f = find('tc-ltc-heard', showCtx({ S: { tcOutOn: true }, tc: { ltcHeard: true } }));
    expect(f).toMatchObject({ severity: 'problem', fix: { label: 'OPEN SETTINGS › TIMECODE', show: { settings: 'tc' } } });
    expect(f.detail).toMatch(/loud buzz under every song/);
  });
  it('a virtual cable is there: SEND LTC TO it (by id on the page, by name natively)', () => {
    const page = find('tc-ltc-heard', showCtx({ S: { tcOutOn: true }, tc: { ltcHeard: true }, audio: { tcCable: { id: 'cable1', name: 'Strukture TC Out' } } }));
    expect(page.fix).toMatchObject({ label: 'SEND LTC TO STRUKTURE TC OUT', act: 'ltc-to-cable', args: { device: { id: 'cable1', name: 'Strukture TC Out' } } });
    const mac = find('tc-ltc-heard', showCtx({ mac: true, S: { tcOutOn: true }, tc: { nltc: true, ltcHeard: true }, audio: { tcCable: { name: 'StruKture TC Out' } } }));
    expect(mac.fix).toMatchObject({ act: 'ltc-to-cable', args: { device: { name: 'StruKture TC Out' } } });
    // a cable the music itself plays into is no way out
    const same = find('tc-ltc-heard', showCtx({ S: { tcOutOn: true }, tc: { ltcHeard: true }, audio: { outSink: 'cable1', tcCable: { id: 'cable1', name: 'Strukture TC Out' } } }));
    expect(same.fix?.act).toBeUndefined();
  });
  it('near miss: LTC goes elsewhere', () => {
    expect(run('tc-ltc-heard', showCtx({ S: { tcOutOn: true } }))).toBeNull();
  });
});

describe('tc-ltc-out-dead', () => {
  const on = { S: { tcOutOn: true } };
  const running = (over: Partial<NativeLtcStatus> = {}): DeepPartial<ShowCtx> => ({ tc: { nltc: true, nativeLtc: { status: { state: 'running', device: 'Out', deviceType: 'CoreAudio', sampleRate: 48000, outputLatencyMs: 5, channels: 2, channel: 0, error: '', renderedFrames: 100, ...over } } } });
  it('not in use while LTC out is off; live', () => {
    expect(run('tc-ltc-out-dead', showCtx({ audio: { tcError: 'x' } }))).toBe('gated');
    expect(def('tc-ltc-out-dead').live).toBe(true);
  });
  it('page: the LTC device failed to open, or is gone from the list', () => {
    const err = find('tc-ltc-out-dead', showCtx(on, { audio: { tcError: 'x', tcSink: 'spk' } }));
    expect(err).toMatchObject({ severity: 'problem', reason: 'device', fix: { show: { settings: 'tc' } } });
    expect(err.detail).toMatch(/^Speakers is missing or failed to open/);
    expect(grace('tc-ltc-out-dead', err)).toBe(5000);
    expect(find('tc-ltc-out-dead', showCtx(on, { audio: { tcSink: 'gone' } })).detail).toMatch(/^The LTC device chosen in Settings is missing/);
    expect(run('tc-ltc-out-dead', showCtx(on, { audio: { tcSink: 'spk' } }))).toBeNull();
  });
  it('page without AudioContext.setSinkId (the browser build in Safari / Firefox): no false "not playing"', () => {
    // LTC OUT on the system default: the LTC context never left it, so the failed apply is no error of this choice
    expect(run('tc-ltc-out-dead', showCtx({ native: false }, on, { audio: { canPick: false, tcError: '' } }))).toBeNull();
    // a chosen LTC device: LTC plays on the default output instead, and that is what the finding says
    const f = find('tc-ltc-out-dead', showCtx({ native: false }, on, { S: { tcOutDev: 'spk' }, audio: { canPick: false, tcError: 'this host cannot route the timecode output (AudioContext.setSinkId missing)' } }));
    expect(f).toMatchObject({ severity: 'problem', reason: 'cannot-pick', fix: { show: { settings: 'tc' } } });
    expect(f.detail).toMatch(/^This StruKture cannot send LTC to a chosen output, so LTC OUT plays on the computer's default output — where the music plays — and not on Speakers/);
    expect(f.detail).not.toMatch(/setSinkId|missing or failed/);
  });
  it('page: the names are not readable yet → NOT CHECKED', () => {
    expect(skipOf('tc-ltc-out-dead', showCtx(on, { audio: { tcSink: 'gone' }, needs: { peek: { named: false } } }))).toMatch(/press CHECK NOW/);
    expect(skipOf('tc-ltc-out-dead', showCtx(on, { audio: { tcSink: 'gone' }, needs: { peek: null } }))).toMatch(/not readable yet/);
  });
  it('native: an error, StruKture TC Out not installed, a channel past the device\'s, a stall (warning)', () => {
    expect(find('tc-ltc-out-dead', showCtx(on, running({ state: 'error' }))).reason).toBe('device');
    const inst = find('tc-ltc-out-dead', showCtx({ mac: true, S: { tcOutOn: true, tcOutNative: 'StruKture TC Out' } }, running({ state: 'error' }), { tc: { nativeLtc: { tcDevice: { supported: true, installed: false } } } }));
    expect(inst.reason).toBe('not-installed');
    expect(inst.detail).toMatch(/^StruKture TC Out is not installed on this Mac/);
    const ch = find('tc-ltc-out-dead', showCtx({ S: { tcOutOn: true, tcOutCh: '4', tcOutNative: 'Interface' } }, running()));
    expect(ch.detail).toMatch(/^Interface has 2 outputs, but LTC is set to channel 4/);
    const stall = find('tc-ltc-out-dead', showCtx(on, running(), { memo: { ltcStillMs: 25000 } }));
    expect(stall).toMatchObject({ severity: 'warning', reason: 'stall' });
    expect(grace('tc-ltc-out-dead', stall)).toBe(0);
  });
  it('near miss: running, its frames moving, on a channel it has', () => {
    expect(run('tc-ltc-out-dead', showCtx({ S: { tcOutOn: true, tcOutCh: '2' } }, running(), { memo: { ltcStillMs: 5000 } }))).toBeNull();
  });
});

describe('tc-ltc-silent-songs', () => {
  const file = (side: 'auto' | 'left' | 'right' = 'auto') => ({ S: { tcOutOn: true, tcOutSource: 'file' as const, tcOutSide: side } });
  it('not in use with LTC source AUTO / GENERATE, LTC off, or native LTC', () => {
    expect(run('tc-ltc-silent-songs', showCtx({ S: { tcOutOn: true } }))).toBe('gated');
    expect(run('tc-ltc-silent-songs', showCtx({ S: { tcOutSource: 'file' } }))).toBe('gated');
    expect(run('tc-ltc-silent-songs', showCtx(file(), { tc: { nltc: true } }))).toBe('gated');
  });
  it('FILE with a plain stereo song: LTC goes silent during it — LTC SOURCE AUTO', () => {
    const f = find('tc-ltc-silent-songs', showCtx(file(), { songs: { list: [fxSong(), song(2, { channel: 'left', tcSide: 'right' })] } }));
    expect(f).toMatchObject({ severity: 'problem', title: 'LTC goes silent during 1 song', fix: { label: 'LTC SOURCE AUTO', act: 'ltc-source-auto', mcp: 'timecode_out {"ltcSource":"auto"}' } });
    expect(ids(f)).toEqual(['song:song_fx0000000001']);
    expect(f.subjects?.[0].fix?.show).toEqual({ setList: 'song_fx0000000001' });
  });
  it('a forced side on a plain stereo song sends its music as timecode', () => {
    const f = find('tc-ltc-silent-songs', showCtx(file('left')));
    expect(f.title).toBe('LTC sends music during 1 song');
    expect(f.detail).toMatch(/File timecode side LEFT sends one side of the music as timecode/);
  });
  it('near miss: every song carries a timecode side', () => {
    expect(run('tc-ltc-silent-songs', showCtx(file(), { songs: { list: [fxSong({ channel: 'left', tcSide: 'right' })] } }))).toBeNull();
  });
  it('a forced side that is an L / R song\'s music side sends its music as timecode; its timecode side does not', () => {
    const lSong = fxSong({ channel: 'left', tcSide: 'right' });
    const onMusic = find('tc-ltc-silent-songs', showCtx(file('left'), { songs: { list: [lSong] }, tc: { fileModes: { [lSong.id]: 'file' } } }));
    expect(onMusic.title).toBe('LTC sends music during 1 song');
    expect(ids(onMusic)).toEqual([`song:${lSong.id}`]);
    // LTC SOURCE AUTO would keep the forced side: the File timecode side is what mends it
    expect(onMusic.fix).toMatchObject({ label: 'OPEN SETTINGS › TIMECODE', show: { settings: 'tc' } });
    expect(onMusic.fix?.act).toBeUndefined();
    expect(run('tc-ltc-silent-songs', showCtx(file('right'), { songs: { list: [lSong] }, tc: { fileModes: { [lSong.id]: 'file' } } }))).toBeNull();
  });
  it('AUTO with a forced File timecode side: an L / R song whose music is on that side sends its music as LTC', () => {
    const auto = (side: 'auto' | 'left' | 'right') => ({ S: { tcOutOn: true, tcOutSource: 'auto' as const, tcOutSide: side } });
    // music on L, timecode on R; LEFT forced: AUTO plays the file's side, the forced one — the music (makeTcSource)
    const lSong = fxSong({ channel: 'left', tcSide: 'right' });
    const f = find('tc-ltc-silent-songs', showCtx(auto('left'), { songs: { list: [lSong, song(2)] } }));
    expect(f).toMatchObject({ severity: 'problem', title: 'LTC sends music during 1 song', reason: 'music-side', fix: { label: 'OPEN SETTINGS › TIMECODE', show: { settings: 'tc' } } });
    expect(ids(f)).toEqual([`song:${lSong.id}`]);
    expect(f.detail).toMatch(/^LTC source is AUTO, which plays the timecode side of a song that has one — and File timecode side is forced to LEFT\. Song One has its music on the left, so File timecode side LEFT sends the music as timecode/);
    expect(f.fix?.help).toMatch(/File timecode side is set/);
    // the timecode side forced, side AUTO, or GENERATE: nothing (a plain stereo song generates under AUTO)
    expect(run('tc-ltc-silent-songs', showCtx(auto('right'), { songs: { list: [lSong, song(2)] } }))).toBeNull();
    expect(run('tc-ltc-silent-songs', showCtx(auto('left'), { songs: { list: [song(2)] } }))).toBeNull();
    expect(run('tc-ltc-silent-songs', showCtx(auto('auto'), { songs: { list: [lSong] } }))).toBe('gated');
    expect(run('tc-ltc-silent-songs', showCtx({ S: { tcOutOn: true, tcOutSource: 'generate', tcOutSide: 'left' }, songs: { list: [lSong] } }))).toBe('gated');
  });
  it('FILE with a forced side on a stereo song and on an L song\'s music: LTC SOURCE AUTO, and the File timecode side as well', () => {
    const lSong = fxSong({ i: 1, id: 'song_l', name: 'Song L', channel: 'left', tcSide: 'right' });
    const f = find('tc-ltc-silent-songs', showCtx(file('left'), { songs: { list: [song(2), lSong] } }));
    expect(f.title).toBe('LTC sends music during 2 songs');
    expect(f).toMatchObject({ fix: { act: 'ltc-source-auto' }, also: { label: 'OPEN SETTINGS › TIMECODE' } });
  });
});

describe('tc-offset-missing', () => {
  const two = (b: Partial<ShowSong> = {}) => ({ songs: { list: [fxSong(), song(2, b)] } });
  it('not in use while nothing chases or sends timecode, or with no song present', () => {
    expect(run('tc-offset-missing', showCtx(two()))).toBe('gated');
    expect(run('tc-offset-missing', showCtx(chase(), { songs: { list: [fxSong({ missing: true })] } }))).toBe('gated');
  });
  it('two unset songs while chasing: a problem that names only the first as startable', () => {
    const f = find('tc-offset-missing', showCtx(chase(), two()));
    expect(f).toMatchObject({ severity: 'problem', title: '2 songs have no TC offset' });
    expect(f.detail).toMatch(/FOLLOW can start only the first of them, Song One,/);
    expect(f.detail).toMatch(/Song 2 never starts from the top on timecode/);
    expect(ids(f)).toEqual(['song:song_fx0000000001', 'song:song_2']);
    expect(f.fix).toMatchObject({ label: 'SET TC OFFSET', show: { setList: 'song_fx0000000001', setListTc: true } });
    expect(f.subjects?.[1].fix?.show).toEqual({ setList: 'song_2', setListTc: true });
  });
  it('one unset song while chasing: a warning', () => {
    const f = find('tc-offset-missing', showCtx(chase(), two({ tcOffset: '01:00:00:00' })));
    expect(f).toMatchObject({ severity: 'warning', title: '1 song has no TC offset' });
    expect(f.detail).toMatch(/^Song One is at 00:00:00:00/);
  });
  it('timecode out only: two unset songs are a note, one is nothing', () => {
    expect(find('tc-offset-missing', showCtx(mtcOut, two())).severity).toBe('info');
    expect(run('tc-offset-missing', showCtx(mtcOut, two({ tcOffset: '01:00:00:00' })))).toBeNull();
    // a missing song is not counted
    expect(run('tc-offset-missing', showCtx(mtcOut, two({ missing: true })))).toBeNull();
  });
  it('near miss: every song has its offset', () => {
    expect(run('tc-offset-missing', showCtx(chase(), { songs: { list: [fxSong({ tcOffset: '01:00:00:00' }), song(2, { tcOffset: '01:05:00:00' })] } }))).toBeNull();
  });
});

describe('the TC offsets at every rate in use — an engine at 25 while the project runs at 30', () => {
  const at25and30 = (a: string, b: string, aDur = 200) => showCtx(chase('25'), mtcOut, { songs: { list: [fxSong({ tcOffset: a, dur: aDur }), song(2, { tcOffset: b })] } });
  it('the rates in use: S.fps for the timecode out, the engine\'s for FOLLOW', () => {
    expect(at25and30('01:00:00:00', '01:10:00:00').tc.rates).toEqual(['30', '25']);
  });
  it('tc-offset-invalid: 01:00:00:29 is not a timecode at 25, with parseTc\'s reason', () => {
    const f = find('tc-offset-invalid', at25and30('01:00:00:29', '01:10:00:00'));
    expect(f).toMatchObject({ severity: 'problem', title: '1 TC offset is not valid timecode' });
    expect(f.detail).toMatch(/^Song One's offset 01:00:00:29 is not a timecode at 25 fps \(frames run 00–24 at 25\)\. It is read as typed, so the song starts at a shifted time on the house clock\./);
    // timecode out reads it at 30, where it is a timecode
    expect(f.detail).not.toMatch(/timecode out sends a shifted clock/);
    expect(find('tc-offset-invalid', showCtx(chase('25'), mtcOut, { S: { mtcIn: 'House MTC', mtcOut: 'Port A', fps: '25' }, songs: { list: [fxSong({ tcOffset: '01:00:00:29' })] } })).detail)
      .toMatch(/It is read as typed, so the song starts at a shifted time on the house clock, and timecode out sends a shifted clock\./);
    expect(f.fix).toMatchObject({ label: 'SET TC OFFSET', show: { setList: 'song_fx0000000001', setListTc: true } });
    // at 30 alone it is a timecode
    expect(run('tc-offset-invalid', showCtx(mtcOut, { songs: { list: [fxSong({ tcOffset: '01:00:00:29' })] } }))).toBeNull();
  });
  it('tc-offset-invalid: an offset StruKture cannot read at all', () => {
    const f = find('tc-offset-invalid', showCtx(chase(), { songs: { list: [fxSong({ tcOffset: 'soon' })] } }));
    expect(f.detail).toMatch(/cannot read it at all/);
    expect(run('tc-offset-invalid', showCtx({ songs: { list: [fxSong({ tcOffset: 'soon' })] } }))).toBe('gated');
  });
  it('tc-offset-invalid: whole-minute offsets on a 29.97 DF show read as typed — no problem, chasing or sending', () => {
    const df = (extra: DeepPartial<ShowCtx>) => showCtx(extra, { S: { fps: '29.97 DF' }, songs: { list: [fxSong({ tcOffset: '01:05:00:00' }), song(2, { tcOffset: '01:12:00:00' })] } });
    expect(run('tc-offset-invalid', df(chase('29.97 DF')))).toBeNull();
    expect(run('tc-offset-invalid', df(mtcOut))).toBeNull();
    // a frame that does not exist at any minute still is one
    expect(find('tc-offset-invalid', showCtx(chase('29.97 DF'), { songs: { list: [fxSong({ tcOffset: '01:05:00:30' })] } })).detail).toMatch(/is not a timecode at 29\.97 DF \(frames run 00–29 at 29\.97 DF\)/);
  });
  it('tc-offset-invalid: page LTC that plays the files\' own LTC (source FILE) reads no TC offset — nothing to judge', () => {
    // the project at 25, the files' LTC at 30: autoDetectLtc set offsets that are no timecode at 25
    const songs = { list: [fxSong({ channel: 'left', tcSide: 'right', tcOffset: '01:02:10:27' }), song(2, { channel: 'right', tcSide: 'left', tcOffset: '01:10:00:00' })] };
    expect(run('tc-offset-invalid', showCtx({ native: false, S: { fps: '25', tcOutOn: true, tcOutSource: 'file' }, songs }))).toBe('gated');
    expect(run('tc-offset-invalid', showCtx({ S: { fps: '25', tcOutOn: true, tcOutSource: 'file' }, songs }))).toBe('gated');
    // AUTO with one song that generates: only its offset is read
    const mixed = { list: [...songs.list, song(3, { tcOffset: '01:20:00:00' })] };
    expect(run('tc-offset-invalid', showCtx({ native: false, S: { fps: '25', tcOutOn: true }, songs: mixed }))).toBeNull();
    expect(find('tc-offset-invalid', showCtx({ native: false, S: { fps: '25', tcOutOn: true }, songs: { list: [...songs.list, song(3, { tcOffset: '01:20:00:29' })] } })).subjects?.map((s) => s.id)).toEqual(['song:song_3']);
  });
  it('offsets nothing reads are not judged: page LTC playing two files\' own LTC, a third song generated', () => {
    // A and B play the timecode side of their files (AUTO), C is a stereo song that LTC is generated for
    const fileSong = (n: number, tcOffset: string, over: Partial<ShowSong> = {}) => song(n, { channel: n % 2 ? 'left' : 'right', tcSide: n % 2 ? 'right' : 'left', tcOffset, ...over });
    const page = (list: ShowSong[]) => showCtx({ native: false, S: { tcOutOn: true }, songs: { list } });
    const gen = song(3, { tcOffset: '01:20:00:00' });
    expect(page([fileSong(1, '01:00:00:00'), fileSong(2, '01:00:00:00'), gen]).tc.tcOutAny).toBe(true);
    // the same start on two file-LTC songs: no clock carries it
    expect(run('tc-offset-duplicate', page([fileSong(1, '01:00:00:00'), fileSong(2, '01:00:00:00'), gen]))).toBeNull();
    // two file-LTC songs at 00:00:00:00: no generated LTC starts from zero
    expect(run('tc-offset-missing', page([fileSong(1, ''), fileSong(2, ''), gen]))).toBeNull();
    // a file-LTC song longer than its gap: its LTC is the file's, not its offset's
    expect(run('tc-range-overlap', page([fileSong(1, '01:00:00:00'), fileSong(2, '01:02:00:00'), gen]))).toBeNull();
    // the generated song itself is judged
    expect(find('tc-range-overlap', page([fileSong(1, '01:00:00:00'), song(3, { tcOffset: '01:30:00:00' }), fileSong(2, '01:32:00:00')])).title).toBe('Song 3 runs into Song 2\'s TC offset');
    expect(find('tc-offset-duplicate', page([fileSong(1, '01:00:00:00'), song(3, { tcOffset: '01:20:00:00' }), song(4, { tcOffset: '01:20:00:00' })])).severity).toBe('warning');
  });
  it('tc-offset-invalid: a song only FOLLOW reads is judged at the chasing engine\'s rate, not at the project\'s', () => {
    // FOLLOW at 30 reads every song; LTC OUT (project 25) generates only the stereo one — 01:00:00:27 is fine at 30
    const engine30 = chase('30', { S: { mtcIn: 'House MTC', fps: '25', tcOutOn: true } });
    const list = [song(1, { channel: 'left', tcSide: 'right', tcOffset: '01:00:00:27' }), song(2, { tcOffset: '01:10:00:00' })];
    const c = showCtx(engine30, { songs: { list } });
    expect(c.tc.rates).toEqual(['25', '30']);
    expect(run('tc-offset-invalid', c)).toBeNull();
    // the generated song is read at 25 too
    const g = find('tc-offset-invalid', showCtx(engine30, { songs: { list: [list[0], song(2, { tcOffset: '01:10:00:27' })] } }));
    expect(g.detail).toMatch(/^Song 2's offset 01:10:00:27 is not a timecode at 25 fps \(frames run 00–24 at 25\)\. It is read as typed, so timecode out sends a shifted clock\./);
  });
  it('tc-offset-duplicate: 01:00:00:25 and 01:00:01:00 clash at 25 only — a problem, FOLLOW reads at 25', () => {
    const f = find('tc-offset-duplicate', at25and30('01:00:00:25', '01:00:01:00'));
    expect(f).toMatchObject({ severity: 'problem', title: 'Two songs share a TC offset' });
    expect(f.detail).toMatch(/^Song One \(01:00:00:25\) and Song 2 \(01:00:01:00\) start at the same show-clock time at 25 fps\. FOLLOW only ever starts Song One/);
    expect(ids(f)).toEqual(['song:song_2']);
    // timecode out alone (30): no clash
    expect(run('tc-offset-duplicate', showCtx(mtcOut, { songs: { list: [fxSong({ tcOffset: '01:00:00:25' }), song(2, { tcOffset: '01:00:01:00' })] } }))).toBeNull();
  });
  it('tc-offset-duplicate: the same offset with timecode out only is a warning', () => {
    const f = find('tc-offset-duplicate', showCtx(mtcOut, { songs: { list: [fxSong({ tcOffset: '01:05:00:00' }), song(2, { tcOffset: '01:05:00:00' }), song(3, { tcOffset: '01:05:00:00' })] } }));
    expect(f).toMatchObject({ severity: 'warning', title: '3 songs share a TC offset' });
    expect(f.detail).toMatch(/^Song One, Song 2 and Song 3 all start at 01:05:00:00\. Timecode out sends the same clock for all of them/);
    expect(ids(f)).toEqual(['song:song_2', 'song:song_3']);
    expect(run('tc-offset-duplicate', showCtx(mtcOut, { songs: { list: [fxSong({ tcOffset: '01:05:00:00' })] } }))).toBe('gated');
    // unset songs are tc-offset-missing's
    expect(run('tc-offset-duplicate', showCtx(mtcOut, { songs: { list: [fxSong(), song(2)] } }))).toBeNull();
  });
  it('tc-range-overlap: a song longer than its gap — judged at every rate in use', () => {
    // 01:03:19:28 is 199.93 s in at 30, 200.12 s at 25: Song One (200 s) is cut at 30 only — the timecode out's rate
    const f = find('tc-range-overlap', at25and30('01:00:00:00', '01:03:19:28'));
    expect(f).toMatchObject({ severity: 'warning', title: 'Song One runs into Song 2\'s TC offset' });
    expect(f.detail).toMatch(/a follower that picks songs by timecode switches to Song 2 there/);
    expect(run('tc-range-overlap', showCtx(chase('25'), { songs: { list: [fxSong({ tcOffset: '01:00:00:00' }), song(2, { tcOffset: '01:03:19:28' })] } }))).toBeNull();
  });
});

describe('tc-range-overlap', () => {
  it('not in use while nothing chases or sends timecode', () => {
    expect(run('tc-range-overlap', showCtx({ songs: { list: [fxSong({ tcOffset: '01:00:00:00' }), song(2, { tcOffset: '01:02:00:00' })] } }))).toBe('gated');
  });
  it('FOLLOW switches to the next song where its offset starts; the subject opens that song\'s offset', () => {
    const f = find('tc-range-overlap', showCtx(chase(), { songs: { list: [fxSong({ tcOffset: '01:00:00:00' }), song(2, { tcOffset: '01:02:00:00' })] } }));
    expect(f.detail).toMatch(/^Song One lasts 3:20, but Song 2 starts 80 s before Song One ends on the show clock: FOLLOW switches to Song 2 there, so Song One's last 80 s never play from timecode\. Move Song 2's offset later\.$/);
    expect(f.subjects).toEqual([expect.objectContaining({ id: 'song:song_fx0000000001', label: 'Song One → Song 2', fix: expect.objectContaining({ show: { setList: 'song_2', setListTc: true } }) })]);
    expect(f.fix?.show).toEqual({ setList: 'song_2', setListTc: true });
  });
  it('the next song has no audio: FOLLOW finds no song there and pauses — it does not switch to it', () => {
    const f = find('tc-range-overlap', showCtx(chase(), { songs: { list: [fxSong({ tcOffset: '01:00:00:00' }), song(2, { tcOffset: '01:02:00:00', missing: true })] } }));
    expect(f.detail).toBe('Song One lasts 3:20, but Song 2 starts 80 s before Song One ends on the show clock: Song 2 has no audio (⚠ NO AUDIO), so there FOLLOW finds no song to play and pauses — Song One\'s last 80 s never play from timecode. Move Song 2\'s offset later.');
    expect(f.detail).not.toMatch(/switches to/);
  });
  it('near miss: it ends where the next one starts, its length is unknown, or it has no offset', () => {
    const list = (a: Partial<ShowSong>, b: string) => ({ songs: { list: [fxSong({ tcOffset: '01:00:00:00', ...a }), song(2, { tcOffset: b })] } });
    expect(run('tc-range-overlap', showCtx(chase(), list({}, '01:03:20:00')))).toBeNull();
    expect(run('tc-range-overlap', showCtx(chase(), list({ dur: null }, '01:02:00:00')))).toBeNull();
    expect(run('tc-range-overlap', showCtx(chase(), list({ tcOffset: '00:00:00:00' }, '00:01:00:00')))).toBeNull();
  });
});

describe('tc-in-not-working', () => {
  const mtcEng = (over: Partial<TcEngine> & { native?: NativeEngineState } = {}): DeepPartial<ShowCtx> => ({ tc: { engines: engines({ 1: { on: true, src: MTC_IN, ...over } }) } });
  const listed = { needs: { mtcPorts: { inputs: ['House MTC'], outputs: [] } } };
  it('not in use with no input engine, no Auto-play and no FOLLOW chip; live, 10 s grace', () => {
    expect(run('tc-in-not-working', showCtx())).toBe('gated');
    expect(run('tc-in-not-working', showCtx({ native: false }, mtcEng()))).toBe('gated');
    expect(def('tc-in-not-working')).toMatchObject({ live: true, graceMs: 10000, needs: ['mtcPorts'] });
  });
  it('(a) an engine that could not open its input: a warning, a problem when it chases', () => {
    const c = (follow: boolean) => showCtx({ S: { mtcIn: 'House MTC' } }, listed, mtcEng({ follow, native: nat({ sourceState: 'error', error: NATIVE_SENTINEL }) }));
    const w = find('tc-in-not-working', c(false));
    expect(w).toMatchObject({ severity: 'warning', title: 'Timecode in on ENG 2 is not working', fix: { label: 'OPEN TIMECODE', show: { panel: 'timecode' } } });
    expect(w.detail).toMatch(/^ENG 2 \(MTC\) could not open its MIDI input/);
    expect(ids(w)).toEqual(['engine:1']);
    expect(JSON.stringify(w)).not.toContain(NATIVE_SENTINEL);
    expect(find('tc-in-not-working', c(true)).severity).toBe('problem');
  });
  it('(b) an MTC engine with no input port chosen, or one that is not connected', () => {
    const none = find('tc-in-not-working', showCtx(listed, mtcEng()));
    expect(none.detail).toMatch(/no MTC input port is chosen/);
    expect(none.fix).toMatchObject({ label: 'OPEN SETTINGS › TIMECODE', show: { settings: 'tc' } });
    expect(find('tc-in-not-working', showCtx({ S: { mtcIn: 'Gone MTC' } }, listed, mtcEng())).detail).toMatch(/Gone MTC is not connected/);
    expect(run('tc-in-not-working', showCtx({ S: { mtcIn: 'House MTC' } }, listed, mtcEng()))).toBeNull();
    // the port list did not answer
    expect(skipOf('tc-in-not-working', showCtx({ S: { mtcIn: 'House MTC' }, needs: { mtcPorts: null } }, mtcEng()))).toMatch(/did not answer in time/);
  });
  it('(c) an LTC engine on a channel the capture does not have — only while the capture runs', () => {
    const beyond = 'LTC channel 5 is beyond the capture\'s 2 input(s) (Settings > AUDIO > Input channels)';
    const ltc = (captureActive: boolean) => showCtx({ tc: { engines: engines({ 2: { on: true, src: LTC_IN, native: nat({ error: beyond }) } }), ltc: { captureActive } } });
    const f = find('tc-in-not-working', ltc(true));
    expect(f.detail).toMatch(/^ENG 3 reads LTC on a channel the capture does not have/);
    expect(f.fix?.help).toMatch(/LTC input channel/);
    expect(run('tc-in-not-working', ltc(false))).toBeNull();
  });
  it('(d) Auto-play or a FOLLOW chip with no input engine on: a problem when a song has an offset', () => {
    const auto = find('tc-in-not-working', showCtx({ S: { tcAutoPlay: true } }));
    expect(auto).toMatchObject({ severity: 'warning', title: 'No timecode input engine is switched on' });
    expect(auto.detail).toMatch(/^Auto-play from timecode is on, and no timecode input engine is switched on/);
    expect(find('tc-in-not-working', showCtx({ S: { tcAutoPlay: true }, songs: { list: [fxSong({ tcOffset: '01:00:00:00' })] } })).severity).toBe('problem');
    const chip = find('tc-in-not-working', showCtx({ tc: { engines: engines({ 3: { follow: true } }) } }));
    expect(chip.detail).toMatch(/^ENG 4 has FOLLOW on but is switched off/);
    expect(ids(chip)).toEqual(['engine:3']);
  });
});

describe('tc-in-ltc-unreliable', () => {
  const ltcOn = (ltc: Partial<LtcStatus>, native: Partial<NativeEngineState> = {}) => showCtx({ tc: { engines: engines({ 2: { on: true, src: LTC_IN, rate: '25', native: nat(native) } }), ltc: { captureActive: true, ...ltc } } });
  it('not in use without an LTC engine on, or with the capture off', () => {
    expect(run('tc-in-ltc-unreliable', showCtx({ tc: { ltc: { captureActive: true, state: 'online', level: 0.02 } } }))).toBe('gated');
    expect(run('tc-in-ltc-unreliable', showCtx({ tc: { engines: engines({ 2: { on: true, src: LTC_IN } }), ltc: { state: 'online', level: 0.02 } } }))).toBe('gated');
  });
  it('(a) too quiet, or present but unreadable', () => {
    const f = find('tc-in-ltc-unreliable', ltcOn({ state: 'online', level: 0.03 }));
    expect(f).toMatchObject({ severity: 'warning', title: 'Incoming LTC is too quiet to read', fix: { show: { panel: 'timecode' } } });
    expect(f.detail).toMatch(/\(level 3 %\)/);
    expect(find('tc-in-ltc-unreliable', ltcOn({ state: 'online', level: 0.2, message: 'LTC present but unreadable for 4.2 s - raise the timecode feed (level 20%)' })).reason).toBe('weak');
  });
  it('the pre-roll — a signal on the channel but no LTC frame yet — is not "too quiet": nothing has been read at all', () => {
    // hum on a mic input, or program audio on the default loopback, before the house clock rolls: level inside 20–50 %
    expect(run('tc-in-ltc-unreliable', ltcOn({ state: 'offline', level: 0.3, message: 'signal on channel 1 but no LTC frames yet' }))).toBeNull();
    expect(run('tc-in-ltc-unreliable', ltcOn({ state: 'offline', level: 0.02, message: 'signal on channel 2 but no LTC frames yet' }))).toBeNull();
    // the rate note still shows while it waits
    expect(find('tc-in-ltc-unreliable', ltcOn({ state: 'offline', level: 0.3, message: 'signal on channel 1 but no LTC frames yet' }, { error: 'LTC measures 30 fps but the engine is set to 25 - set the engine rate to match' })).reason).toBe('rate');
  });
  it('(b) the rate note: the incoming LTC at another rate than the engine', () => {
    const f = find('tc-in-ltc-unreliable', ltcOn({ state: 'online', level: 0.3 }, { error: 'LTC measures 30 fps but the engine is set to 25 - set the engine rate to match' }));
    expect(f.title).toBe('Incoming LTC is at another frame rate');
    expect(f.detail).toBe('The incoming LTC runs at 30 fps, but ENG 3 is set to 25 fps, so song offsets are read at the wrong rate. Set the engine\'s rate to match.');
    expect(find('tc-in-ltc-unreliable', ltcOn({ state: 'online', level: 0.3, message: 'LTC measures 29.97 DF but the engine is set to 29.97 - set the engine rate to match' })).detail).toMatch(/runs at 29\.97 DF, but ENG 3 is set to 29\.97 NDF/);
  });
  it('near miss: locked at a good level', () => {
    expect(run('tc-in-ltc-unreliable', ltcOn({ state: 'online', level: 0.3, message: 'LTC 25 fps on channel 1' }))).toBeNull();
  });
});

describe('tc-two-clocks', () => {
  it('not in use while nothing chases', () => {
    expect(run('tc-two-clocks', showCtx({ ds: { on: true, follow: true } }))).toBe('gated');
  });
  it('(a) DECK SYNC FOLLOW beside timecode FOLLOW → OPEN DECK SYNC', () => {
    const f = find('tc-two-clocks', showCtx(chase(), { ds: { on: true, follow: true } }));
    expect(f).toMatchObject({ severity: 'warning', reason: 'deck', fix: { label: 'OPEN DECK SYNC', show: { panel: 'decksync' } } });
    expect(f.detail).toMatch(/^DECK SYNC FOLLOW and timecode FOLLOW are both on/);
  });
  it('(b) two chasing engines → OPEN TIMECODE; both at once: DECK SYNC first, TIMECODE also', () => {
    const two = { S: { mtcIn: 'House MTC' }, tc: { engines: engines({ 1: { on: true, src: MTC_IN, follow: true }, 3: { on: true, follow: true } }) } };
    const f = find('tc-two-clocks', showCtx(two));
    expect(f.detail).toMatch(/^ENG 2 and ENG 4 both chase/);
    expect(ids(f)).toEqual(['engine:1', 'engine:3']);
    expect(f.fix?.show).toEqual({ panel: 'timecode' });
    const both = find('tc-two-clocks', showCtx(two, { ds: { mix: true, follow: true } }));
    expect(both).toMatchObject({ fix: { show: { panel: 'decksync' } }, also: { show: { panel: 'timecode' } } });
  });
  it('near miss: one chasing engine, DECK SYNC FOLLOW off', () => {
    expect(run('tc-two-clocks', showCtx(chase()))).toBeNull();
  });
});

describe('tc-follow-waiting', () => {
  it('not in use while nothing chases', () => {
    expect(run('tc-follow-waiting', showCtx())).toBe('gated');
  });
  it('a note while no chasing engine is locked: the chase line, then what it means', () => {
    const f = find('tc-follow-waiting', showCtx(chase(), { tc: { chaseLine: 'ENG 2 · MTC (MIDI device) · WAITING' } }));
    expect(f).toMatchObject({ severity: 'info', fix: { show: { panel: 'timecode' } } });
    expect(f.detail).toMatch(/^ENG 2 · MTC \(MIDI device\) · WAITING\. No incoming clock is locked yet/);
    expect(def('tc-follow-waiting')).toMatchObject({ live: true, graceMs: 10000 });
  });
  it('near miss: the incoming clock is locked', () => {
    expect(run('tc-follow-waiting', showCtx(chase(), { tc: { incomingShowSec: 3600 } }))).toBeNull();
  });
});

describe('tc-out-loops-into-own-input', () => {
  const art = (over: DeepPartial<ShowCtx> = {}, follow = false) => showCtx({ S: { anTcOut: true }, tc: { engines: engines({ 3: { on: true, follow } }) } }, over);
  it('not in use without a Generator, or with no input engine of the protocol on', () => {
    expect(run('tc-out-loops-into-own-input', showCtx({ S: { anTcOut: true } }))).toBe('gated');
    expect(run('tc-out-loops-into-own-input', showCtx({ S: { anTcOut: true }, tc: { engines: engines({ 0: { on: false }, 3: { on: true } }) } }))).toBe('gated');
    expect(def('tc-out-loops-into-own-input').needs).toEqual(['nets']);
  });
  it('the defaults (127.0.0.1:6454 → 6454) loop back: a warning, a problem while that engine chases', () => {
    const f = find('tc-out-loops-into-own-input', art());
    expect(f).toMatchObject({ severity: 'warning', reason: 'artnet', fix: { show: { settings: 'tc' } }, also: { show: { panel: 'timecode' } } });
    expect(f.detail).toMatch(/^ENG 4 reads the Art-Net timecode StruKture itself sends \(out to 127\.0\.0\.1:6454, in on 6454\)/);
    expect(ids(f)).toEqual(['engine:3']);
    expect(find('tc-out-loops-into-own-input', art({}, true)).severity).toBe('problem');
  });
  it('an address of this computer, or a broadcast the input accepts; another port or a remote host is fine', () => {
    const nets = [{ name: 'Ethernet', description: '', address: '10.0.0.5', prefix: 24, gateway: '', up: true, kind: 'ethernet' as const, linkLocal: false }];
    expect(find('tc-out-loops-into-own-input', art({ S: { anHost: '10.0.0.5' }, needs: { nets } })).reason).toBe('artnet');
    expect(find('tc-out-loops-into-own-input', art({ S: { anHost: '10.0.0.255' }, needs: { nets } })).reason).toBe('artnet');
    expect(find('tc-out-loops-into-own-input', art({ S: { anHost: '255.255.255.255' }, needs: { nets: [] } })).reason).toBe('artnet');
    expect(run('tc-out-loops-into-own-input', art({ S: { anHost: '10.0.0.255', anBc: false }, needs: { nets } }))).toBeNull();
    expect(run('tc-out-loops-into-own-input', art({ S: { anHost: '10.0.0.9' }, needs: { nets } }))).toBeNull();
    expect(run('tc-out-loops-into-own-input', art({ S: { anIn: '6455' } }))).toBeNull();
    // the adapters did not answer: a remote-looking host cannot be judged
    expect(skipOf('tc-out-loops-into-own-input', art({ S: { anHost: '10.0.0.5' }, needs: { nets: null } }))).toMatch(/network adapters did not answer/);
  });
  it('MTC: the input is the output\'s port, or StruKture MTC itself', () => {
    const mtc = (mtcOut: string, mtcIn: string) => showCtx({ S: { mtcOut, mtcIn }, tc: { engines: engines({ 1: { on: true, src: MTC_IN } }) } });
    expect(find('tc-out-loops-into-own-input', mtc('loopMIDI Port', 'loopMIDI Port')).detail).toMatch(/^ENG 2 reads the MTC StruKture itself sends \(MTC output and MTC input are both loopMIDI Port\)/);
    expect(find('tc-out-loops-into-own-input', mtc('@strukture', 'StruKture MTC')).reason).toBe('mtc');
    expect(find('tc-out-loops-into-own-input', mtc('IAC Driver Bus 1', 'IAC Driver Bus 1')).severity).toBe('warning');
    expect(run('tc-out-loops-into-own-input', mtc('@strukture', 'House MTC'))).toBeNull();
  });
  it('MTC: a MIDI interface whose IN and OUT jacks share a name is no loop — a NOTE, never NOT READY while it chases', () => {
    // house MTC in on the UM-ONE's MIDI IN, chased; the Generator's MTC out on its MIDI OUT to the console
    const um = showCtx({ S: { mtcOut: 'UM-ONE', mtcIn: 'UM-ONE' }, needs: { mtcPorts: { inputs: ['UM-ONE'], outputs: ['UM-ONE'] } }, tc: { engines: engines({ 1: { on: true, src: MTC_IN, follow: true } }) } });
    const f = find('tc-out-loops-into-own-input', um);
    expect(f).toMatchObject({ severity: 'info', reason: 'mtc-name', title: 'MTC output and MTC input share one port name' });
    expect(f.detail).toMatch(/^MTC output and MTC input are both UM-ONE\. On a MIDI interface that is normal/);
    expect(f.detail).toMatch(/If UM-ONE is a virtual MIDI port \(a renamed loopMIDI port, say\), ENG 2 reads the MTC StruKture itself sends/);
    // beside a real Art-Net loop the loop counts, and the MTC port is only explained
    const both = find('tc-out-loops-into-own-input', showCtx({ S: { mtcOut: 'UM-ONE', mtcIn: 'UM-ONE', anTcOut: true }, tc: { engines: engines({ 1: { on: true, src: MTC_IN, follow: true }, 3: { on: true } }) } }));
    expect(both).toMatchObject({ severity: 'warning', reason: 'artnet' });
    expect(ids(both)).toEqual(['engine:3']);
    expect(both.detail).toMatch(/MTC output and MTC input are both UM-ONE\./);
  });
});

// ---------- the TIMECODE OUT dots [0.40.0] ----------

/** one output as its IN SYNC dot reads it (tcHealthSummary): MTC out, on and in step unless overridden */
const tcOut = (over: Partial<ShowTcOut> = {}): ShowTcOut => ({
  id: 'mtc', name: 'MTC', what: 'MTC out', on: true, hidden: false, clock: 'generator', measured: 'model', sync: 'ok', label: 'in step', reason: '', badForMs: 0,
  realigns60: 0, lastRealign: '', reseeks60: 0, ...over,
});
const redMtc = (badForMs: number) => tcOut({ sync: 'bad', label: 'nothing sent', reason: 'has sent nothing for 4 s', badForMs });
/** no live number in a title: no ms, s, %, times or rate other than ×1.00 */
const LIVE_NUMBER = /\d+(\.\d+)? ?(ms|s|%)\b|\d+ times|×(?!1\.00)\d/;

describe('tc-out-in-sync', () => {
  it('not in use while no timecode output is on (or every one is hidden)', () => {
    expect(run('tc-out-in-sync', showCtx())).toBe('gated');
    expect(run('tc-out-in-sync', showCtx({ tc: { health: [tcOut({ on: false, sync: 'off' }), tcOut({ id: 'artnet', hidden: true })] } }))).toBe('gated');
  });
  it('passes while the dots read in step, settling (wait) or stepping', () => {
    for (const sync of ['ok', 'wait', 'steps'] as const) expect(run('tc-out-in-sync', showCtx({ tc: { health: [tcOut({ sync })] } }))).toBeNull();
  });
  it('a red under 3 s is no finding yet; from 3 s it is a problem naming the output and why', () => {
    expect(run('tc-out-in-sync', showCtx({ tc: { health: [redMtc(2000)] } }))).toBeNull();
    const f = find('tc-out-in-sync', showCtx({ tc: { health: [redMtc(3000)] } }));
    expect(f).toMatchObject({ severity: 'problem', title: 'MTC out is not in sync with the music', reason: 'off-sync' });
    expect(f.detail).toMatch(/^MTC out has sent nothing for 4 s\. Lighting and video that follow it are off the music\. The dots see StruKture's side only/);
    expect(ids(f)).toEqual(['tc-out:mtc']);
    expect(f.fix).toMatchObject({ label: 'OPEN TIMECODE', show: { panel: 'timecode' } });
    expect(f.fix?.help).toContain('IN SYNC and 100 % SPEED dots');
  });
  it('two outputs out of sync: the check\'s own title, both named', () => {
    const f = find('tc-out-in-sync', showCtx({ tc: { health: [tcOut({ id: 'ltc', name: 'LTC', what: 'LTC out', clock: 'page', sync: 'bad', label: '55 ms off', reason: 'is 55 ms ahead of the music', badForMs: 4000 }), redMtc(5000)] } }));
    expect(f.title).toBe('Timecode out is not in sync with the music');
    expect(f.detail).toMatch(/^LTC out is 55 ms ahead of the music; MTC out has sent nothing for 4 s\. Lighting and video that follow them/);
    expect(ids(f)).toEqual(['tc-out:ltc', 'tc-out:mtc']);
  });
  it('re-aligning again and again is a warning, by what kind of jump', () => {
    const f = find('tc-out-in-sync', showCtx({ tc: { health: [tcOut({ id: 'ltc', name: 'LTC', what: 'LTC out', clock: 'page', realigns60: 4, lastRealign: 're-aligned' })] } }));
    expect(f).toMatchObject({ severity: 'warning', title: 'LTC out keeps re-aligning to the music', reason: 'realigns' });
    expect(f.detail).toContain('LTC out re-aligned 4 times in the last minute.');
    expect(f.detail).toContain('put LTC on the music\'s own interface');
    const s = find('tc-out-in-sync', showCtx({ tc: { health: [tcOut({ realigns60: 3, lastRealign: 'skipped ahead' })] } }));
    expect(s.title).toBe('MTC out keeps skipping ahead');
    expect(s.detail).toContain('StruKture\'s timer stalled for more than two frames');
    const two = find('tc-out-in-sync', showCtx({ tc: { health: [tcOut({ realigns60: 3, lastRealign: 're-aligned' }), tcOut({ id: 'artnet', name: 'ART-NET', what: 'Art-Net timecode out', realigns60: 3, lastRealign: 're-aligned' })] } }));
    expect(two.title).toBe('Timecode out keeps jumping');
    expect(two.detail.match(/Each time the Generator jumps/g)).toHaveLength(1);
    expect(run('tc-out-in-sync', showCtx({ tc: { health: [tcOut({ realigns60: 2 })] } }))).toBeNull();
  });
  it('is live and confirms nothing more (it holds 3 s itself)', () => {
    expect(def('tc-out-in-sync')).toMatchObject({ live: true, graceMs: 0 });
    // it never stands down as a whole: each dead-output check covers its own output only (refine)
    expect(def('tc-out-in-sync').suppressedBy).toBeUndefined();
  });
  it('leaves an output to the dead-output check of THAT output only — a silent LTC song never hides a red MTC [review 0.40.0 #21]', () => {
    const ltcSide = tcOut({ id: 'ltc', name: 'LTC', what: 'LTC out', clock: 'page', sync: 'bad', label: 'no timecode side', reason: 'has no timecode side for the active song', badForMs: 6000 });
    const c = showCtx({ tc: { health: [ltcSide, redMtc(5000)] } });
    const refine = def('tc-out-in-sync').refine!;
    // LTC FILE with a song that has no timecode side: the LTC is that check's, the MTC still reported
    const f = refine(c, new Set(['tc-ltc-silent-songs']))!;
    expect(ids(f)).toEqual(['tc-out:mtc']);
    expect(f).toMatchObject({ title: 'MTC out is not in sync with the music', reason: 'off-sync' });
    expect(f.detail).toMatch(/^MTC out has sent nothing for 4 s\./);
    // MTC's own check found something: only the LTC is left
    expect(ids(refine(c, new Set(['tc-mtc-out']))!)).toEqual(['tc-out:ltc']);
    // the silent songs explain only an LTC with no timecode side for the active song — an LTC 55 ms off stays
    const ltcOff = tcOut({ id: 'ltc', name: 'LTC', what: 'LTC out', clock: 'page', sync: 'bad', label: '55 ms off', reason: 'is 55 ms ahead of the music', badForMs: 4000 });
    expect(ids(refine(showCtx({ tc: { health: [ltcOff] } }), new Set(['tc-ltc-silent-songs']))!)).toEqual(['tc-out:ltc']);
    // the LTC device gone covers the LTC whatever it reads, Art-Net its own; all covered: nothing left
    expect(refine(showCtx({ tc: { health: [ltcOff, redMtc(5000)] } }), new Set(['tc-ltc-out-dead', 'tc-mtc-out']))).toBeNull();
    expect(ids(refine(showCtx({ tc: { health: [tcOut({ id: 'artnet', name: 'ART-NET', what: 'Art-Net timecode out', realigns60: 4, lastRealign: 're-aligned' }), tcOut({ realigns60: 3, lastRealign: 'skipped ahead' })] } }), new Set(['tc-artnet-out']))!)).toEqual(['tc-out:mtc']);
  });
  it('a whole pass: an LTC FILE song with no timecode side and MTC red for 5 s — both are reported [review 0.40.0 #21]', () => {
    const fileLtc = { S: { tcOutOn: true, tcOutSource: 'file' as const, tcOutSide: 'auto' as const } };
    const c = showCtx(fileLtc, mtcOut, { needs: { mtcPorts: { inputs: [], outputs: ['Port A'] } }, songs: { list: [fxSong(), song(2, { channel: 'left', tcSide: 'right' })] }, tc: { health: [redMtc(5000)] } });
    const ev = evaluateShowChecks(TIMECODE_CHECKS, c, { mem: new Map(), acks: {} });
    const ids2 = ev.items.map((i) => i.id);
    expect(ids2).toEqual(expect.arrayContaining(['tc-ltc-silent-songs', 'tc-out-in-sync']));
    expect(ev.items.find((i) => i.id === 'tc-out-in-sync')?.subjects.map((s) => s.id)).toEqual(['tc-out:mtc']);
  });
  it('minimised, it is carried — the output another check reports now stands down from what it carries; with nothing left it is kept as it was, so SHOW CHECK never reads OK over it [review 0.40.0 R16, S11]', () => {
    const ports = (outputs: string[]) => ({ needs: { mtcPorts: { inputs: [], outputs } } });
    const pass = (mem: PersistMem, ...over: DeepPartial<ShowCtx>[]) => evaluateShowChecks(TIMECODE_CHECKS, showCtx(mtcOut, ...over), { mem, acks: {} });
    const inSync = (ev: ReturnType<typeof evaluateShowChecks>) => ev.items.find((i) => i.id === 'tc-out-in-sync');
    const counted = (ev: ReturnType<typeof evaluateShowChecks>) => ev.items.filter((i) => i.state === 'counted').map((i) => i.id).sort();
    // shown: MTC has sent nothing for 5 s, its port is there — counted
    const p1 = pass(new Map(), ports(['Port A']), { tc: { health: [redMtc(5000)] } });
    expect(inSync(p1)?.state).toBe('counted');
    // minimised, then the MTC port is unplugged: tc-mtc-out is only confirming it — the carried red of MTC still counts
    const p2 = pass(p1.mem, ports([]), { hidden: true, perf: FX_PERF + 5000, tc: { health: [redMtc(10000)] } });
    expect(p2.items.find((i) => i.id === 'tc-mtc-out')?.state).toBe('checking');
    expect(inSync(p2)).toMatchObject({ state: 'counted', stale: expect.any(String), subjects: [{ id: 'tc-out:mtc' }] });
    expect(verdictOf(p2.items)).toBe('NOT READY');
    // tc-mtc-out counts: the carried one is still kept (one cause twice, rather than an OK over one it cannot look at)
    const p3 = pass(p2.mem, ports([]), { hidden: true, perf: FX_PERF + 15000, tc: { health: [redMtc(20000)] } });
    expect(counted(p3)).toEqual(['tc-mtc-out', 'tc-out-in-sync']);
    // the port back while still minimised: tc-mtc-out clears, and what was carried still counts — MTC may still carry a stopped clock
    const p4 = pass(p3.mem, ports(['Port A']), { hidden: true, perf: FX_PERF + 16000, tc: { health: [redMtc(21000)] } });
    expect(counted(p4)).toEqual(['tc-out-in-sync']);
    expect(verdictOf(p4.items)).toBe('NOT READY');
    // LTC and MTC carried: only the MTC goes; the LTC stays counted, as last seen, named alone
    const ltcOff = tcOut({ id: 'ltc', name: 'LTC', what: 'LTC out', clock: 'page', sync: 'bad', label: '55 ms off', reason: 'is 55 ms ahead of the music', badForMs: 4000 });
    const q1 = pass(new Map(), ports(['Port A']), { tc: { health: [ltcOff, redMtc(5000)] } });
    expect(inSync(q1)?.subjects.map((s) => s.id)).toEqual(['tc-out:ltc', 'tc-out:mtc']);
    const q2 = pass(q1.mem, ports([]), { hidden: true, perf: FX_PERF + 5000, tc: { health: [ltcOff, redMtc(10000)] } });
    expect(inSync(q2)).toMatchObject({ state: 'counted', title: 'LTC out is not in sync with the music' });
    expect(inSync(q2)?.stale).toBeTruthy();
    expect(inSync(q2)?.subjects.map((s) => s.id)).toEqual(['tc-out:ltc']);
    expect(inSync(q2)?.detail).toMatch(/^LTC out is 55 ms ahead of the music\. Lighting and video that follow it/);
    // the port back while still minimised: what it carries is whole again (its memory kept what it found)
    const q3 = pass(q2.mem, ports(['Port A']), { hidden: true, perf: FX_PERF + 6000, tc: { health: [ltcOff, redMtc(11000)] } });
    expect(inSync(q3)?.subjects.map((s) => s.id)).toEqual(['tc-out:ltc', 'tc-out:mtc']);
  });
});

describe('tc-out-deck-pitch', () => {
  const driving = (pitch: boolean, followPitchPercent: number | null, rate: number, extra: DeepPartial<ShowCtx> = {}): DeepPartial<ShowCtx>[] => [
    mtcOut, { ds: { on: true, follow: true, pitch }, transport: { deckSyncEngaged: true, followPitchPercent, rate } }, extra,
  ];
  it('not in use without DECK SYNC on with FOLLOW, without a timecode out, or in the browser', () => {
    expect(run('tc-out-deck-pitch', showCtx(mtcOut))).toBe('gated');
    expect(run('tc-out-deck-pitch', showCtx(mtcOut, { ds: { on: true, follow: false } }))).toBe('gated');
    expect(run('tc-out-deck-pitch', showCtx({ ds: { on: true, follow: true } }))).toBe('gated');
    expect(run('tc-out-deck-pitch', showCtx(...driving(true, 2, 1.02, { native: false })))).toBe('gated');
  });
  it('passes while DECK SYNC does not drive, or the deck plays within 0.05 % of ×1.00', () => {
    expect(run('tc-out-deck-pitch', showCtx(...driving(true, 2, 1.02, { transport: { deckSyncEngaged: false } })))).toBeNull();
    expect(run('tc-out-deck-pitch', showCtx(...driving(true, 0.03, 1.0003)))).toBeNull();
    expect(run('tc-out-deck-pitch', showCtx(...driving(true, null, 1)))).toBeNull();
  });
  it('PITCH on at ×1.015: the Generator\'s outputs step every 4 s — OPEN TIMECODE, never "PITCH off"', () => {
    const f = find('tc-out-deck-pitch', showCtx(...driving(true, 1.5, 1.015)));
    expect(f).toMatchObject({ severity: 'warning', title: 'DECK SYNC plays the music off ×1.00 — timecode out steps to catch up', reason: 'pitch' });
    expect(f.detail).toMatch(/^DECK SYNC follows the DJ's pitch \(\+1\.50 %\), so the music plays at ×1\.015\. MTC runs at ×1\.00 on the Generator and jumps about every 4 s/);
    expect(f.detail).toContain('LTC from this page follows the pitch smoothly');
    expect(f.detail).not.toMatch(/PITCH off/);
    expect(f.fix).toMatchObject({ label: 'OPEN TIMECODE', show: { panel: 'timecode' } });
    expect(grace('tc-out-deck-pitch', f)).toBe(10000);
    // only the page's LTC: it carries the pitch smoothly
    expect(run('tc-out-deck-pitch', showCtx({ S: { tcOutOn: true, tcOutSource: 'generate' }, ds: { on: true, follow: true, pitch: true }, transport: { deckSyncEngaged: true, followPitchPercent: 1.5, rate: 1.015 } }))).toBeNull();
  });
  it('PITCH off at 2 %: DECK SYNC re-seeks every 2 s and every output jumps — OPEN DECK SYNC', () => {
    const f = find('tc-out-deck-pitch', showCtx(...driving(false, 2, 1, { S: { tcOutOn: true } })));
    expect(f).toMatchObject({ title: 'DECK SYNC keeps seeking the music back onto the deck — every output jumps', reason: 'reseek' });
    expect(f.detail).toContain('seeks it back about every 2 s — every output jumps with it: MTC and LTC, ROUTING and the apps that follow StruKture');
    expect(f.detail).toContain('Switch PITCH on in DECK SYNC: the music then follows the deck\'s speed, and the LTC from this page with it, smoothly; MTC still steps to catch up, about every 2 s.');
    expect(f.fix).toMatchObject({ label: 'OPEN DECK SYNC', show: { panel: 'decksync' } });
    expect(f.fix?.help).toContain('PITCH sets whether the music follows');
  });
  it('PITCH off with TEMPO at ×1.02: set TEMPO back', () => {
    const f = find('tc-out-deck-pitch', showCtx(...driving(false, 2, 1.02)));
    expect(f).toMatchObject({ title: 'TEMPO is off ×1.00 while DECK SYNC drives — timecode out steps to catch up', reason: 'tempo' });
    expect(f.detail).toMatch(/^TEMPO is at ×1\.02 while DECK SYNC drives with PITCH off: .* MTC runs at ×1\.00 and jumps about every 2 s to catch up\. Set TEMPO back to ×1\.00\.$/);
    expect(f.fix).toMatchObject({ label: 'TEMPO ×1.00', act: 'tempo-unity' });
  });
  it('no title of the two checks carries a live number', () => {
    const titles = [
      def('tc-out-in-sync').title, def('tc-out-deck-pitch').title,
      find('tc-out-in-sync', showCtx({ tc: { health: [redMtc(9000)] } })).title,
      find('tc-out-in-sync', showCtx({ tc: { health: [tcOut({ realigns60: 7, lastRealign: 'skipped ahead' })] } })).title,
      find('tc-out-deck-pitch', showCtx(...driving(false, 2, 1.02))).title,
      find('tc-out-deck-pitch', showCtx(...driving(false, 2, 1))).title,
      find('tc-out-deck-pitch', showCtx(...driving(true, 1.5, 1.015))).title,
    ];
    for (const t of titles) expect([t, LIVE_NUMBER.test(t)]).toEqual([t, false]);
  });
});

// ---------- every finding: its shape, and never a host's own text ----------

const SHOW_TARGET_KEYS = ['panel', 'lane', 'cue', 'fromBeat', 'toBeat', 'settings', 'logFilter', 'move', 'route', 'guide', 'setList', 'setListTc', 'unrealRow'];
const TABS: string[] = SETTINGS_TABS.map(([k]) => k);

/** Shows that make every TIMECODE check find something (one or more per check). */
const SCENARIOS: DeepPartial<ShowCtx>[][] = [
  [mtcOut, { tc: { engines: engines({ 0: { on: false } }) } }],
  [{ S: { mtcOut: '@strukture', anTcOut: true, anHost: '' } }, { needs: { mtcPorts: { inputs: [], outputs: [] } } }],
  [mtcOut, { S: { anTcOut: true }, needs: { mtcPorts: { inputs: [], outputs: ['Port A'] } }, tc: { out: { engine: 0, timecode: '', mtc: outStat({ state: 'error' }), artnet: outStat({ state: 'error' }) } } }],
  [{ S: { tcOutOn: true, tcOutSource: 'file', tcOutSide: 'left' }, tc: { ltcHeard: true }, audio: { tcError: 'x', tcCable: { id: 'cable1', name: 'Strukture TC Out' } } }],
  [{ S: { tcOutOn: true, tcOutCh: '4' }, tc: { nltc: true, ltcHeard: true, engines: engines({ 0: { on: false } }), nativeLtc: { status: { state: 'running', device: 'Out', deviceType: 'CoreAudio', sampleRate: 48000, outputLatencyMs: 5, channels: 2, channel: 0, error: '', renderedFrames: 1 } } } }],
  [chase('25'), mtcOut, { songs: { list: [fxSong({ tcOffset: '01:00:00:25' }), song(2, { tcOffset: '01:00:01:00' }), song(3), song(4), song(5, { tcOffset: '01:30:00:00' }), song(6, { tcOffset: '01:32:00:00' })] }, tc: { chaseLine: 'ENG 2 · MTC (MIDI device) · WAITING' }, ds: { on: true, follow: true } }],
  [{ S: { tcAutoPlay: true }, songs: { list: [fxSong({ tcOffset: '01:00:00:00' })] } }],
  // the branches of 0.39.0's review: a Mac's own MTC port not made, AUTO with a forced side, no output picking, one MIDI port name
  [{ mac: true, S: { mtcOut: '@strukture', mtcIn: '@strukture' }, tc: { out: { engine: 0, timecode: '', mtc: outStat({ state: 'error' }), artnet: null } } }],
  [{ native: false, S: { tcOutOn: true, tcOutSide: 'left', tcOutDev: 'spk' }, audio: { canPick: false, tcError: 'x' }, songs: { list: [fxSong({ channel: 'left', tcSide: 'right' })] } }],
  [{ S: { mtcOut: 'UM-ONE', mtcIn: 'UM-ONE' }, needs: { mtcPorts: { inputs: ['UM-ONE'], outputs: ['UM-ONE'] } }, tc: { engines: engines({ 1: { on: true, src: MTC_IN, follow: true } }) } }],
  [{ S: { anTcOut: true, mtcOut: 'Port A', mtcIn: 'Port A' }, needs: { mtcPorts: { inputs: ['Port A'], outputs: ['Port A'] } }, tc: { engines: engines({ 1: { on: true, src: MTC_IN, follow: true, native: nat({ sourceState: 'error' }) }, 2: { on: true, src: LTC_IN, native: nat({ error: 'LTC measures 30 fps but the engine is set to 25 - set the engine rate to match' }) }, 3: { on: true, follow: true } }), ltc: { captureActive: true, state: 'online', level: 0.02 } } }],
  // the TIMECODE OUT dots [0.40.0]: an output red for 5 s; DECK SYNC driving with PITCH at +2 %
  [mtcOut, { tc: { health: [redMtc(5000)] } }],
  [mtcOut, { ds: { on: true, follow: true, pitch: true }, transport: { deckSyncEngaged: true, followPitchPercent: 2, rate: 1.02 } }],
];

/** Every finding and NOT CHECKED reason the checks give for a show. */
function everything(c: ShowCtx): { id: string; f: RawFinding }[] {
  const out: { id: string; f: RawFinding }[] = [];
  for (const d of TIMECODE_CHECKS) {
    if (!d.gate(c)) continue;
    const r = d.run(c);
    if (r && !isSkip(r)) out.push({ id: d.id, f: r });
  }
  return out;
}

function expectFix(where: string, fix: ShowFix | undefined | null): void {
  if (!fix) return;
  expect([where, fix.label]).toEqual([where, fix.label.toUpperCase()]);
  expect([where, fix.help.length >= 30, isGenericHelp(fix.help)]).toEqual([where, true, false]);
  if (fix.show) {
    for (const k of Object.keys(fix.show)) expect([where, k, SHOW_TARGET_KEYS.includes(k)]).toEqual([where, k, true]);
    if (fix.show.settings) expect([where, TABS.includes(fix.show.settings)]).toEqual([where, true]);
    if (fix.show.panel) expect([where, (PANEL_KEYS as string[]).includes(fix.show.panel)]).toEqual([where, true]);
  }
  if (fix.act) expect([where, SHOW_ACTIONS.includes(fix.act)]).toEqual([where, true]);
  if (fix.disabledWhilePlaying !== undefined) expect([where, fix.disabledWhilePlaying.length > 0]).toEqual([where, true]);
  expect([where, !!(fix.show || fix.act)]).toEqual([where, true]);
}

describe('every TIMECODE finding', () => {
  const found = SCENARIOS.flatMap((s) => everything(showCtx(...s)));

  it('the scenarios reach every check', () => {
    expect(new Set(found.map((x) => x.id))).toEqual(new Set(TIMECODE_CHECKS.map((d) => d.id)));
    expect(TIMECODE_CHECKS).toHaveLength(17);
  });

  it('is shaped as the panel and get_show_check need it', () => {
    for (const { id, f } of found) {
      expect([id, f.detail.length >= 40, /#[0-9a-f]{3,8}\b/i.test(f.detail)]).toEqual([id, true, false]);
      expect([id, (f.title ?? def(id).title).length > 0]).toEqual([id, true]);
      expectFix(`${id} fix`, f.fix);
      expectFix(`${id} also`, f.also);
      for (const s of f.subjects ?? []) {
        expect([id, /^(song|engine|route|[a-z-]+):/.test(s.id), s.label.length > 0]).toEqual([id, true, true]);
        expectFix(`${id} subject ${s.id}`, s.fix);
      }
    }
  });

  it('every def reads at least one slice, and its area is TIMECODE', () => {
    for (const d of TIMECODE_CHECKS) expect([d.id, d.area, d.reads.length > 0]).toEqual([d.id, 'TIMECODE', true]);
  });

  it('never echoes a host\'s own error text', () => {
    for (const s of SCENARIOS) {
      const c = showCtx(nativeSentinels(), ...s);
      for (const d of TIMECODE_CHECKS) {
        if (!d.gate(c)) continue;
        expect([d.id, JSON.stringify(d.run(c) ?? null).includes(NATIVE_SENTINEL)]).toEqual([d.id, false]);
      }
    }
    // the sentinel's own error states do find something (so the texts were really looked at)
    const c = showCtx(nativeSentinels(), mtcOut, { S: { anTcOut: true, tcOutOn: true }, needs: { mtcPorts: { inputs: [], outputs: ['Port A'] } }, tc: { nltc: true } });
    expect(everything(c).map((x) => x.id)).toEqual(expect.arrayContaining(['tc-mtc-out', 'tc-artnet-out', 'tc-ltc-out-dead']));
  });
});
