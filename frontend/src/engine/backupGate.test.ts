/**
 * BACKUP STRUKTURE [0.43.0] — the page holds (H1, H2): every hold starts from the boot user script; a held MIDI port
 * drops note-ons and CCs silently and never throws, passes exactly the note-offs of notes it really sent (once), and
 * drops CC 123; a LIVE page frozen over a second is MIDI-suspect until a beat newer than the freeze says LIVE.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { backupOn, confirmBeat, heldMidiPort, heldTotals, isStandbyNow, lastMidiSentAt, midiSuspect, noteFrame, onHoldsChanged, outputsHeld, pageHz, resetBackupGateForTest, setMonoMap, setPageHolds, takeHeldCounts } from './backupGate';
import { fakeMidiPort, perfClock } from '@/test/gateTestKit';

const HELD = { osc: true, dmx: true, midi: true, audio: true };
const bootWith = (b: Window['__STRUKTURE_BACKUP_BOOT__']) => { window.__STRUKTURE_BACKUP_BOOT__ = b; resetBackupGateForTest(); };

beforeEach(() => resetBackupGateForTest());
afterEach(() => { delete window.__STRUKTURE_BACKUP_BOOT__; resetBackupGateForTest(); });

describe('the boot script\'s word', () => {
  it('BACKUP on: every path held, a STANDBY until the host says otherwise', () => {
    bootWith({ enabled: true, designation: 'BACKUP', holds: HELD, standbyAudio: 'silent' });
    expect(backupOn()).toBe(true);
    expect(isStandbyNow()).toBe(true);
    expect((['osc', 'dmx', 'midi', 'audio'] as const).map(outputsHeld)).toEqual([true, true, true, true]);
  });

  it('BACKUP off, or no boot script (a browser, 0.42.0): nothing held, never a STANDBY', () => {
    bootWith({ enabled: false });
    expect([backupOn(), isStandbyNow(), outputsHeld('midi'), outputsHeld('audio')]).toEqual([false, false, false, false]);
    bootWith(undefined);
    expect([backupOn(), isStandbyNow(), outputsHeld('osc')]).toEqual([false, false, false]);
  });

  it('the host\'s holds and role: LIVE opens them, off switches BACKUP off; a listener hears each change once', () => {
    bootWith({ enabled: true, holds: HELD });
    const seen: boolean[] = [];
    onHoldsChanged((h) => seen.push(h.midi));
    setPageHolds({ osc: false, dmx: false, midi: false, audio: false }, 'live', 5);
    expect([isStandbyNow(), outputsHeld('midi')]).toEqual([false, false]);
    setPageHolds({ osc: false, dmx: false, midi: false, audio: false }, 'live', 5);
    setPageHolds({ midi: true }, 'standby', 6);
    setPageHolds({}, 'off');
    expect([backupOn(), outputsHeld('midi')]).toEqual([false, false]);
    expect(seen).toEqual([false, true, false]);
  });
});

describe('H1: a held MIDI port', () => {
  const held = () => { bootWith({ enabled: true, holds: HELD }); };
  const open = () => setPageHolds({ midi: false }, 'live', 3);

  it('drops note-ons and CCs silently, counts them, and never throws — even over a port that throws', () => {
    held();
    const raw = fakeMidiPort('Out A');
    const p = heldMidiPort(raw);
    expect(() => { p.send([0x90, 60, 100]); p.send([0xb0, 7, 64]); }).not.toThrow();
    expect(raw.sent).toEqual([]);
    expect(takeHeldCounts().midi).toBe(2);
    expect(takeHeldCounts().midi).toBe(0);
    const throwing = heldMidiPort({ name: 'broken', send: (_d: number[]) => { throw new Error('port closed'); } });
    expect(() => throwing.send([0x90, 61, 90])).not.toThrow();
    expect(heldTotals().midi).toBe(3);
  });

  it('open: the bytes go out as before and a throw propagates', () => {
    bootWith({ enabled: false });
    const raw = fakeMidiPort();
    heldMidiPort(raw).send([0x90, 60, 100]);
    expect(raw.sent).toEqual([[0x90, 60, 100]]);
    const throwing = heldMidiPort({ name: 'broken', send: (_d: number[]) => { throw new Error('port closed'); } });
    expect(() => throwing.send([0x90, 60, 100])).toThrow('port closed');
  });

  it('a note-off of a note it really sent passes once; a note-off of a note sent while held does not; CC 123 is dropped', () => {
    bootWith({ enabled: true, holds: HELD });
    open();
    const raw = fakeMidiPort();
    const p = heldMidiPort(raw);
    p.send([0x90, 60, 100]);                                       // really sent
    setPageHolds({ midi: true }, 'standby', 4);
    p.send([0x91, 62, 90]);                                        // held: never sounded
    p.send([0x80, 60, 0]);                                         // passes: its note-on left
    p.send([0x80, 60, 0]);                                         // a second time: dropped
    p.send([0x81, 62, 0]);                                         // its note-on was held: dropped
    p.send([0xb0, 123, 0]);                                        // ALL NOTES OFF: dropped
    expect(raw.sent).toEqual([[0x90, 60, 100], [0x80, 60, 0]]);
  });

  it('a note-on with velocity 0 is a note-off; a send of several messages passes only its own note-offs', () => {
    bootWith({ enabled: true, holds: HELD });
    open();
    const raw = fakeMidiPort();
    const p = heldMidiPort(raw);
    p.send([0x90, 60, 100, 0x90, 64, 100]);
    setPageHolds({ midi: true }, 'standby', 4);
    p.send([0x90, 60, 0, 0xb0, 1, 10, 0x80, 64, 0, 0x80, 65, 0]);
    expect(raw.sent).toEqual([[0x90, 60, 100, 0x90, 64, 100], [0x90, 60, 0, 0x80, 64, 0]]);
  });

  it('remembers when a byte last left (BACKUP switched on says whether the page sends): a held byte does not count', () => {
    const perf = perfClock(5000);
    try {
      bootWith({ enabled: false });
      expect(lastMidiSentAt()).toBe(-Infinity);
      const p = heldMidiPort(fakeMidiPort());
      p.send([0x90, 60, 100]);
      expect(lastMidiSentAt()).toBe(5000);
      setPageHolds({ midi: true }, 'standby', 4);
      perf.at(6000);
      p.send([0x90, 61, 100]);
      expect(lastMidiSentAt()).toBe(5000);
    } finally { perf.restore(); }
  });

  it('the same port gives the same wrapper, and everything but send reads through', () => {
    const raw = Object.assign(fakeMidiPort('Port 7'), { id: 'p7', state: 'connected' });
    const a = heldMidiPort(raw);
    expect(heldMidiPort(raw)).toBe(a);
    expect(heldMidiPort(a)).toBe(a);
    expect([a.name, (a as typeof raw).id, (a as typeof raw).state]).toEqual(['Port 7', 'p7', 'connected']);
  });
});

describe('MIDI suspect after a freeze', () => {
  it('a 1.2 s frame gap on a LIVE page makes MIDI suspect until a beat newer than the freeze says LIVE; an older beat does not clear it', () => {
    bootWith({ enabled: true, holds: HELD });
    setPageHolds({ osc: false, dmx: false, midi: false, audio: false }, 'live', 3);
    setMonoMap((perf) => perf / 1000 + 100);                     // native mono = perf s + 100
    noteFrame(10000);
    noteFrame(10016);
    expect(midiSuspect()).toBe(false);
    noteFrame(11216);                                              // 1.2 s with no frame
    expect(midiSuspect()).toBe(true);
    const raw = fakeMidiPort();
    heldMidiPort(raw).send([0x90, 60, 100]);
    expect(raw.sent).toEqual([]);                                  // suspect: held although LIVE
    expect(confirmBeat({ role: 'live', monoSec: 100 + 10.5 }, 11220)).toBeNull();   // queued before the freeze
    expect(midiSuspect()).toBe(true);
    expect(confirmBeat({ role: 'live', monoSec: 100 + 11.3 }, 11300)).toBeNull();   // cleared, suspect only 84 ms: no LOG line
    expect(midiSuspect()).toBe(false);
    heldMidiPort(raw).send([0x90, 60, 100]);
    expect(raw.sent).toEqual([[0x90, 60, 100]]);
  });

  it('cleared after more than 2 s, the time is said once; a beat of another role clears it too; a STANDBY is never suspect', () => {
    bootWith({ enabled: true, holds: HELD });
    setPageHolds({ midi: false }, 'live', 3);
    setMonoMap((perf) => perf / 1000);
    noteFrame(1000);
    noteFrame(2500);
    expect(midiSuspect()).toBe(true);
    expect(confirmBeat({ role: 'live', monoSec: 5 }, 5000)).toBe(2500);
    noteFrame(9000);
    expect(midiSuspect()).toBe(true);
    expect(confirmBeat({ role: 'standby', monoSec: 1 }, 9100)).toBeNull();
    expect(midiSuspect()).toBe(false);
    setPageHolds({ midi: true }, 'standby', 4);
    noteFrame(20000);
    expect(midiSuspect()).toBe(false);
  });

  it('the page\'s frame rate over the last second', () => {
    for (let t = 0; t <= 1000; t += 1000 / 60) noteFrame(5000 + t);
    expect(pageHz(6000)).toBeCloseTo(60, 0);
  });
});
