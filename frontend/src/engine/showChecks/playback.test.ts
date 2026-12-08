import { describe, expect, it } from 'vitest';
import { PLAYBACK_CHECKS } from './playback';
import { engines, factoryRoutes, fxSong, FX_PERF, NATIVE_SENTINEL, nativeSentinels, showCtx, type DeepPartial } from './fixtures';
import { isSkip, STOP_FIRST } from './util';
import { itemKey, SHOW_ACTIONS, verdictOf, type ShowFix, type ShowSeverity } from '../showCheckStore';
import { applyPersistence, evaluateShowChecks } from '../showCheck';
import { SETTINGS_TABS } from '@/settings/settings';
import { PANEL_KEYS } from '@/dock/tree';
import { isGenericHelp } from '@/shell/hoverHelpContent';
import type { CheckDef, RawFinding, ShowCtx, ShowLoad, Skip } from './types';

/**
 * 0.39.0 SHOW CHECK › PLAYBACK: LOOP, STEMS ▶ LISTEN, TEMPO, BLACKOUT and MIDI learn left on, the music going into a
 * virtual cable or to a device that is gone, Output channels sending a timecode side, learned MIDI controls not
 * listening. Each check over plain contexts (fixtures.ts): out of use, found, the near miss, its severities, its skips.
 */
const def = (id: string): CheckDef => {
  const d = PLAYBACK_CHECKS.find((x) => x.id === id);
  if (!d) throw new Error(`no check ${id}`);
  return d;
};
/** the check over `c`: 'n/a' when its gate is false */
const judge = (id: string, c: ShowCtx): RawFinding | Skip | null | 'n/a' => (def(id).gate(c) ? def(id).run(c) : 'n/a');
const found = (id: string, c: ShowCtx): RawFinding => {
  const r = judge(id, c);
  if (!r || r === 'n/a' || isSkip(r)) throw new Error(`${id}: expected a finding, got ${JSON.stringify(r)}`);
  return r;
};
const skipped = (id: string, c: ShowCtx): string => {
  const r = judge(id, c);
  if (!r || r === 'n/a' || !isSkip(r)) throw new Error(`${id}: expected a skip, got ${JSON.stringify(r)}`);
  return r.skip;
};
const severity = (id: string, f: RawFinding): ShowSeverity => f.severity ?? def(id).severity;
const title = (id: string, f: RawFinding): string => f.title ?? def(id).title;

// a song whose music is on one side and its timecode on the other
const leftSong = fxSong({ i: 1, id: 'song_l', name: 'Song L', channel: 'left', tcSide: 'right' });
const rightSong = fxSong({ i: 2, id: 'song_r', name: 'Song R', channel: 'right', tcSide: 'left' });
const cable = 'CABLE Input (VB-Audio Virtual Cable)';

/** One context per finding this area can produce: for the shape and native-string tests. */
const POSITIVES: [string, DeepPartial<ShowCtx>][] = [
  ['pb-loop-on', { transport: { loopOn: true, loopA: 10, loopB: 20 } }],
  ['pb-loop-on', { transport: { loopOn: true, loopA: 10, loopB: 260 } }],
  ['pb-stem-listen', { transport: { stemSolo: 'DRUMS' } }],
  ['pb-tempo-off', { transport: { rateV: 103 }, midi: { tempoBind: 'CC74·1' } }],
  ['pb-tempo-off', { transport: { rateV: 95 }, S: { mtcOut: 'Port A', anTcOut: true } }],
  ['pb-tempo-off', { transport: { rateV: 95 }, S: { mtcIn: 'House MTC' }, tc: { engines: engines({ 1: { on: true, src: 'MTC (MIDI device)', follow: true } }) } }],
  ['pb-blackout', { transport: { blackout: true }, S: { natOsc: true }, integrations: { arena: { connected: true } } }],
  ['pb-midi-learn-armed', { songs: { midiLearn: 'tempo', midiLearnName: 'Tempo' } }],
  ['pb-music-into-cable', { audio: { musicName: cable, musicIsCable: true } }],
  ['pb-music-into-cable', { S: { outDev: 'cab' }, audio: { outSink: 'cab', musicName: cable, musicIsCable: true } }],
  ['pb-output-device-missing', { S: { outDev: 'usb1' }, audio: { outSink: 'usb1', devices: [{ id: 'default', name: 'System default output' }, { id: 'usb1', name: 'USB Interface' }] } }],
  ['pb-output-device-missing', { audio: { error: 'NotFoundError' } }],
  ['pb-output-device-missing', { S: { outDev: 'usb1' }, audio: { canPick: false, error: 'x' } }],
  ['pb-output-channels', { S: { outCh: 'left' }, songs: { list: [fxSong(), rightSong] } }],
  ['pb-output-channels', { S: { outCh: 'stereo' }, songs: { list: [fxSong(), leftSong, rightSong] } }],
  ['pb-midi-controls', { midi: { mapSize: 2 } }],
  ['pb-midi-controls', { midi: { mapSize: 2, started: true, status: 'no MIDI inputs connected' }, S: { midiIn: 'Launch Control' } }],
  ['pb-midi-controls', { midi: { mapSize: 1, started: true, status: 'MIDI access denied' } }],
  ['sys-cpu-high', { needs: { load: { now: 0.9, avg10: 0.9, avg60: 0.9, peak60: 1, seconds: 60, cores: 8 } } }],
  ['sys-cpu-high', { routes: { streaming: true }, needs: { load: { now: 1, avg10: 1, avg60: 0.97, peak60: 1, seconds: 60, cores: 8 } } }],
  ['sys-cpu-high', { needs: { load: { now: 0.9, avg10: 0.96, avg60: 0.6, peak60: 1, seconds: 60, cores: 8 } } }],
];

describe('SHOW CHECK › PLAYBACK', () => {
  it('ten checks, each in PLAYBACK with what it reads; a fresh show finds nothing', () => {
    expect(PLAYBACK_CHECKS.map((d) => d.id)).toEqual(['pb-loop-on', 'pb-stem-listen', 'pb-tempo-off', 'pb-blackout', 'pb-midi-learn-armed', 'pb-music-into-cable', 'pb-output-device-missing', 'pb-output-channels', 'pb-midi-controls', 'sys-cpu-high']);
    for (const d of PLAYBACK_CHECKS) {
      expect(d.area).toBe('PLAYBACK');
      expect(d.reads.length).toBeGreaterThan(0);
      const r = judge(d.id, showCtx());
      expect([d.id, r === 'n/a' || r === null]).toEqual([d.id, true]);
    }
  });

  describe('pb-loop-on', () => {
    it('only while LOOP is on with an in point before the out point', () => {
      expect(judge('pb-loop-on', showCtx())).toBe('n/a');
      expect(judge('pb-loop-on', showCtx({ transport: { loopOn: false, loopA: 10, loopB: 20 } }))).toBe('n/a');
      expect(judge('pb-loop-on', showCtx({ transport: { loopOn: true, loopA: null, loopB: 20 } }))).toBe('n/a');
      expect(judge('pb-loop-on', showCtx({ transport: { loopOn: true, loopA: 20, loopB: 20 } }))).toBe('n/a');
    });
    it('a span inside the song: a problem, LOOP OFF', () => {
      const f = found('pb-loop-on', showCtx({ transport: { loopOn: true, loopA: 10, loopB: 20 } }));
      expect(severity('pb-loop-on', f)).toBe('problem');
      expect(title('pb-loop-on', f)).toBe('LOOP is on — the song repeats 0:10.00–0:20.00');
      expect(f.detail).toContain('When the playhead reaches 0:20.00 it jumps back to 0:10.00');
      expect(f.detail).not.toContain('past the end');
      expect(f.fix).toMatchObject({ label: 'LOOP OFF', act: 'loop-off' });
      expect(f.fix?.disabledWhilePlaying).toBeUndefined();
      // the out point on the last instant still wraps: now() stops at the song's end
      expect(severity('pb-loop-on', found('pb-loop-on', showCtx({ transport: { loopOn: true, loopA: 10, loopB: 200 } })))).toBe('problem');
    });
    it('an out point past this song\'s end: a warning — this song plays through, a longer one loops', () => {
      const f = found('pb-loop-on', showCtx({ transport: { loopOn: true, loopA: 190, loopB: 260 } }));
      expect(severity('pb-loop-on', f)).toBe('warning');
      expect(f.detail).toContain('(4:20.00 is past the end of Song One, so this song plays through — a longer one loops.)');
    });
  });

  describe('pb-stem-listen', () => {
    it('S or M on in STEMS: a problem, FULL MIX and OPEN STEMS', () => {
      expect(judge('pb-stem-listen', showCtx())).toBeNull();
      const f = found('pb-stem-listen', showCtx({ transport: { stemSolo: 'VOCALS' } }));
      expect(severity('pb-stem-listen', f)).toBe('problem');
      expect(title('pb-stem-listen', f)).toBe('STEMS: S or M is on — the room hears VOCALS, not the mix');
      expect(f.fix).toMatchObject({ label: 'FULL MIX', act: 'listen-off' });
      // several stems, or the mix without one [0.59.0]: the label says which
      expect(title('pb-stem-listen', found('pb-stem-listen', showCtx({ transport: { stemSolo: 'all but VOCALS' } })))).toBe('STEMS: S or M is on — the room hears all but VOCALS, not the mix');
      expect(f.also).toMatchObject({ label: 'OPEN STEMS', show: { panel: 'stems' } });
    });
  });

  describe('pb-tempo-off', () => {
    it('only with a song in the transport and DECK SYNC not driving it', () => {
      expect(judge('pb-tempo-off', showCtx({ songs: { playingId: null }, transport: { rateV: 90 } }))).toBe('n/a');
      expect(judge('pb-tempo-off', showCtx({ transport: { rateV: 90, deckSyncEngaged: true } }))).toBe('n/a');
      expect(judge('pb-tempo-off', showCtx({ transport: { rateV: 100 } }))).toBeNull();
    });
    it('off ×1.00 with no timecode out: a warning; TEMPO ×1.00 waits for the transport to stop', () => {
      const f = found('pb-tempo-off', showCtx({ transport: { rateV: 97 } }));
      expect(severity('pb-tempo-off', f)).toBe('warning');
      expect(title('pb-tempo-off', f)).toBe('TEMPO is at ×0.97, not ×1.00');
      expect(f.detail).toContain('Every song plays 3 % slower — and lower — than recorded');
      expect(f.detail).not.toContain('×1.00 and');
      expect(f.fix).toMatchObject({ label: 'TEMPO ×1.00', act: 'tempo-unity', disabledWhilePlaying: STOP_FIRST.music });
      expect(found('pb-tempo-off', showCtx({ transport: { rateV: 110 } })).detail).toContain('10 % faster — and higher');
    });
    it('a learned TEMPO control is named', () => {
      expect(found('pb-tempo-off', showCtx({ transport: { rateV: 97 }, midi: { tempoBind: 'CC74·1' } })).detail).toContain('A MIDI control is learned to TEMPO (CC74·1): a touched fader moves it.');
    });
    it('a problem while the Generator sends timecode: the outputs it drives are named', () => {
      const mtc = found('pb-tempo-off', showCtx({ transport: { rateV: 97 }, S: { mtcOut: 'Port A' } }));
      expect(severity('pb-tempo-off', mtc)).toBe('problem');
      expect(mtc.detail).toContain('MTC runs at ×1.00 and jumps every 2 s to catch up');
      const all = found('pb-tempo-off', showCtx({ transport: { rateV: 97 }, S: { mtcOut: 'Port A', anTcOut: true, tcOutOn: true }, tc: { nltc: true } }));
      expect(all.detail).toContain('MTC, Art-Net timecode and StruKture\'s own LTC run at ×1.00 and jump every 2 s');
      // Art-Net timecode with no complete host sends nothing; the page's own LTC follows TEMPO
      expect(severity('pb-tempo-off', found('pb-tempo-off', showCtx({ transport: { rateV: 97 }, S: { anTcOut: true, anHost: '' } })))).toBe('warning');
      expect(severity('pb-tempo-off', found('pb-tempo-off', showCtx({ transport: { rateV: 97 }, S: { tcOutOn: true } })))).toBe('warning');
      // no Generator switched on, or the browser: nothing goes out at ×1.00
      expect(severity('pb-tempo-off', found('pb-tempo-off', showCtx({ native: false, transport: { rateV: 97 }, S: { mtcOut: 'Port A' } })))).toBe('warning');
    });
    it('how often the clock jumps follows the tempo: closer to ×1.00, less often [0.40.0]', () => {
      expect(found('pb-tempo-off', showCtx({ transport: { rateV: 99 }, S: { mtcOut: 'Port A' } })).detail).toContain('MTC runs at ×1.00 and jumps every 4 s to catch up');
      expect(found('pb-tempo-off', showCtx({ transport: { rateV: 95 }, S: { mtcOut: 'Port A' } })).detail).toContain('jumps every 2 s');
    });
    it('a problem while timecode FOLLOW chases: FOLLOW has no rate of its own and keeps seeking the music back onto the clock', () => {
      const chase = { S: { mtcIn: 'House MTC' }, tc: { engines: engines({ 1: { on: true, src: 'MTC (MIDI device)', follow: true } }) } };
      const f = found('pb-tempo-off', showCtx(chase, { transport: { rateV: 95 } }));
      expect(severity('pb-tempo-off', f)).toBe('problem');
      expect(f.reason).toBe('follow');
      expect(f.detail).toContain('Timecode FOLLOW holds the playhead on the incoming clock, which runs at ×1.00: the music falls behind it, and FOLLOW seeks it back again and again');
      expect(found('pb-tempo-off', showCtx(chase, { transport: { rateV: 104 } })).detail).toContain('the music runs ahead of it');
      // with the Generator's timecode out too: both named
      const both = found('pb-tempo-off', showCtx(chase, { transport: { rateV: 95 }, S: { mtcOut: 'Port A' } }));
      expect(both.reason).toBe('follow+clock');
      expect(both.detail).toContain('MTC runs at ×1.00 and jumps every 2 s');
      // an engine with FOLLOW off does not chase: a warning, FOLLOW not named
      const off = found('pb-tempo-off', showCtx({ tc: { engines: engines({ 1: { on: true, src: 'MTC (MIDI device)' } }) }, transport: { rateV: 95 } }));
      expect(severity('pb-tempo-off', off)).toBe('warning');
      expect(off.detail).not.toContain('FOLLOW');
    });
  });

  describe('pb-blackout', () => {
    it('only while a route is on (the example routes count) or the realtime lanes go out', () => {
      const off = factoryRoutes().map((r) => ({ ...r, on: false }));
      expect(judge('pb-blackout', showCtx({ routes: { all: off }, transport: { blackout: true } }))).toBe('n/a');
      expect(def('pb-blackout').gate(showCtx({ routes: { all: off }, S: { natOsc: true } }))).toBe(true);
      expect(def('pb-blackout').gate(showCtx())).toBe(true);
      expect(judge('pb-blackout', showCtx())).toBeNull();
    });
    it('BLACKOUT on: a warning after 15 s that only opens PERFORM — it is never released from here', () => {
      const f = found('pb-blackout', showCtx({ transport: { blackout: true } }));
      expect(severity('pb-blackout', f)).toBe('warning');
      expect(title('pb-blackout', f)).toBe('BLACKOUT is on — every route sends 0');
      expect(f.detail).toContain('Every OSC, MIDI and DMX route is held at zero.');
      expect(f.fix).toMatchObject({ label: 'OPEN PERFORM', show: { panel: 'perform' } });
      expect(f.fix?.act).toBeUndefined();
      expect(def('pb-blackout').graceMs).toBe(15000);
      const both = found('pb-blackout', showCtx({ transport: { blackout: true }, S: { natOsc: true }, integrations: { arena: { arranged: ['song_fx0000000001'] } } }));
      expect(both.detail).toContain('route and the realtime lanes are held at zero, and RESOLUME TIMELINE tells Arena the show is stopped.');
    });
  });

  describe('pb-midi-learn-armed', () => {
    it('MIDI learn armed: a warning after 10 s, CANCEL LEARN', () => {
      expect(judge('pb-midi-learn-armed', showCtx())).toBeNull();
      const f = found('pb-midi-learn-armed', showCtx({ songs: { midiLearn: 'tempo', midiLearnName: 'Tempo' } }));
      expect(severity('pb-midi-learn-armed', f)).toBe('warning');
      expect(title('pb-midi-learn-armed', f)).toBe('MIDI learn is waiting on Tempo');
      expect(f.detail).toContain('touched on any MIDI input is learned to Tempo');
      expect(f.fix).toMatchObject({ label: 'CANCEL LEARN', act: 'learn-off' });
      expect(def('pb-midi-learn-armed').graceMs).toBe(10000);
      expect(found('pb-midi-learn-armed', showCtx({ songs: { midiLearn: 'tempo', midiLearnName: 'Tempo' }, S: { midiIn: 'Launch Control' } })).detail).toContain('on the MIDI input Launch Control');
    });
  });

  describe('pb-music-into-cable', () => {
    it('only with songs; it peeks at the outputs (and names them on CHECK NOW)', () => {
      expect(judge('pb-music-into-cable', showCtx({ songs: { list: [] } }))).toBe('n/a');
      expect(def('pb-music-into-cable').needs).toEqual(['outputsPeek', 'outputsRefresh']);
      expect(judge('pb-music-into-cable', showCtx())).toBeNull();
    });
    it('the system default is a cable: a problem that says how that happens', () => {
      const f = found('pb-music-into-cable', showCtx({ needs: { peek: { devices: [{ id: 'default', name: 'System default output' }], defaultName: cable, named: true } }, audio: { musicName: cable, musicIsCable: true } }));
      expect(severity('pb-music-into-cable', f)).toBe('problem');
      expect(title('pb-music-into-cable', f)).toBe('The music goes into a virtual audio cable — the room hears nothing');
      expect(f.detail).toContain(`The music output is ${cable}, a virtual audio cable`);
      expect(f.detail).toContain('the computer\'s default output');
      expect(f.fix).toMatchObject({ label: 'OPEN SETTINGS › AUDIO', show: { settings: 'audio' } });
    });
    it('a cable picked as the output device', () => {
      const f = found('pb-music-into-cable', showCtx({ S: { outDev: 'cab' }, audio: { outSink: 'cab', musicName: cable, musicIsCable: true } }));
      expect(f.detail).toContain('Pick your speakers or interface in Settings › AUDIO › Output device.');
      expect(f.detail).not.toContain('default output');
    });
    it('NOT CHECKED while the outputs cannot be read or named', () => {
      const music = { audio: { musicName: cable, musicIsCable: true } };
      expect(skipped('pb-music-into-cable', showCtx(music, { needs: { peek: null } }))).toBe('the audio outputs cannot be listed in this window');
      expect(skipped('pb-music-into-cable', showCtx(music, { needs: { peek: null, timedOut: ['outputsPeek'] } }))).toBe('the output device list did not answer in time — CHECK NOW again');
      expect(skipped('pb-music-into-cable', showCtx(music, { needs: { peek: { devices: [], defaultName: '', named: false } } }))).toBe('the output device names are not readable yet — press CHECK NOW');
    });
  });

  describe('pb-output-device-missing', () => {
    const chosen = { S: { outDev: 'usb1' }, audio: { outSink: 'usb1', devices: [{ id: 'default', name: 'System default output' }, { id: 'usb1', name: 'USB Interface' }] } };
    it('only with a device chosen, or an error selecting the output', () => {
      expect(judge('pb-output-device-missing', showCtx())).toBe('n/a');
      expect(def('pb-output-device-missing').gate(showCtx({ audio: { error: 'x' } }))).toBe(true);
      expect(def('pb-output-device-missing').graceMs).toBe(5000);
    });
    it('the chosen device not listed now: a problem, named from the list it was picked from', () => {
      const f = found('pb-output-device-missing', showCtx(chosen));
      expect(severity('pb-output-device-missing', f)).toBe('problem');
      expect(title('pb-output-device-missing', f)).toBe('The music output chosen for this show is not connected');
      expect(f.detail).toBe('Settings › AUDIO › Output device is USB Interface, but it is not connected now, so the music plays somewhere else. Reconnect it and pick it again, or pick another output.');
      expect(f.fix).toMatchObject({ label: 'OPEN SETTINGS › AUDIO', show: { settings: 'audio' } });
      expect(found('pb-output-device-missing', showCtx(chosen, { audio: { devices: [] } })).detail).toContain('is the chosen device, but');
    });
    it('the chosen device listed: nothing', () => {
      expect(judge('pb-output-device-missing', showCtx(chosen, { needs: { peek: { devices: [{ id: 'default', name: 'System default output' }, { id: 'usb1', name: 'USB Interface' }], defaultName: 'Speakers', named: true } } }))).toBeNull();
    });
    it('selecting it failed: a problem that never echoes the error', () => {
      const f = found('pb-output-device-missing', showCtx({ audio: { error: 'NotAllowedError: setSinkId' } }));
      expect(title('pb-output-device-missing', f)).toBe('The music output could not be selected');
      expect(f.detail).toContain('Output device is the system default, but it could not be selected');
      expect(f.detail).not.toContain('setSinkId');
      // an error stands without the device names
      expect(found('pb-output-device-missing', showCtx(chosen, { audio: { error: 'x' }, needs: { peek: null } })).detail).toContain('USB Interface, but it could not be selected');
    });
    it('a host that cannot pick an output (no setSinkId: the Mac, Safari, Firefox) says so — the music plays on the default', () => {
      // a project made on Windows with its interface chosen, opened where no output can be picked
      const f = found('pb-output-device-missing', showCtx(chosen, { audio: { canPick: false, error: 'this host cannot pick an output device' } }));
      expect(f.reason).toBe('cannot-pick');
      expect(title('pb-output-device-missing', f)).toBe('The music output chosen for this show cannot be used here');
      expect(f.detail).toBe('Settings › AUDIO › Output device is USB Interface, but this StruKture cannot send its music to a chosen device, so the music plays on the computer\'s default output. Pick System default there, and make that device the computer\'s sound output if the music should go to it.');
      expect(f.detail).not.toContain('this host cannot');
      // System default picked there: the context drops the choice's old error (it never left the default) — nothing to judge
      expect(judge('pb-output-device-missing', showCtx({ audio: { canPick: false, error: '' } }))).toBe('n/a');
    });
    it('NOT CHECKED while the outputs cannot be read or named', () => {
      expect(skipped('pb-output-device-missing', showCtx(chosen, { needs: { peek: null } }))).toBe('the audio outputs cannot be listed in this window');
      expect(skipped('pb-output-device-missing', showCtx(chosen, { needs: { peek: { devices: [{ id: '', name: 'Output 1' }], defaultName: '', named: false } } }))).toBe('the output device names are not readable yet — press CHECK NOW');
    });
  });

  describe('pb-output-channels', () => {
    it('only with Output channels not on MUSIC and a song with a timecode side', () => {
      expect(judge('pb-output-channels', showCtx({ songs: { list: [fxSong(), rightSong] } }))).toBe('n/a');
      expect(judge('pb-output-channels', showCtx({ S: { outCh: 'left' } }))).toBe('n/a');
    });
    it('LEFT with a song whose timecode is on the left: a problem about that song, OUTPUT CHANNELS: MUSIC waits for a stop', () => {
      const f = found('pb-output-channels', showCtx({ S: { outCh: 'left' }, songs: { list: [fxSong(), leftSong, rightSong] } }));
      expect(severity('pb-output-channels', f)).toBe('problem');
      expect(title('pb-output-channels', f)).toBe('Output channels LEFT plays a timecode side to the PA');
      expect(f.subjects?.map((s) => [s.id, s.songId])).toEqual([['song:song_r', 'song_r']]);
      expect(f.subjects?.[0].fix).toMatchObject({ show: { setList: 'song_r' } });
      expect(f.detail).toContain('Song R carries its timecode on the left: whenever it plays from its original file, the PA plays the timecode — a loud buzz.');
      expect(f.fix).toMatchObject({ label: 'OUTPUT CHANNELS: MUSIC', act: 'output-music', disabledWhilePlaying: STOP_FIRST.music });
      expect(f.also).toMatchObject({ label: 'LTC OUT', show: { settings: 'tc' } });
    });
    it('LEFT with only songs whose timecode is on the right: nothing (their music plays on both sides)', () => {
      expect(judge('pb-output-channels', showCtx({ S: { outCh: 'left' }, songs: { list: [fxSong(), leftSong] } }))).toBeNull();
      expect(severity('pb-output-channels', found('pb-output-channels', showCtx({ S: { outCh: 'right' }, songs: { list: [leftSong] } })))).toBe('problem');
    });
    it('STEREO: a warning about every song with a timecode side', () => {
      const f = found('pb-output-channels', showCtx({ S: { outCh: 'stereo' }, songs: { list: [fxSong(), leftSong, rightSong] } }));
      expect(severity('pb-output-channels', f)).toBe('warning');
      expect(title('pb-output-channels', f)).toBe('Output channels STEREO sends the timecode side on some songs only');
      expect(f.subjects?.map((s) => s.label)).toEqual(['Song L', 'Song R']);
      expect(f.detail).toContain('With STEREO, Song L and Song R send their timecode side out with the music only while decoded from the original file');
    });
  });

  describe('pb-midi-controls', () => {
    it('only with learned controls on this computer', () => {
      expect(judge('pb-midi-controls', showCtx())).toBe('n/a');
      expect(def('pb-midi-controls').graceMs).toBe(15000);
    });
    it('MIDI not started: a NOTE with START MIDI — a fresh launch with a learned map still reads OK', () => {
      const f = found('pb-midi-controls', showCtx({ midi: { mapSize: 3 } }));
      expect(severity('pb-midi-controls', f)).toBe('info');
      expect(title('pb-midi-controls', f)).toBe('Learned MIDI controls are not listening yet');
      expect(f.detail).toContain('the 3 controls learned on this computer (TEMPO, lanes, mood faders …) do nothing until it does');
      expect(f.fix).toMatchObject({ label: 'START MIDI', act: 'midi-start' });
      expect(verdictOf([{ state: 'note', severity: severity('pb-midi-controls', f) }])).toBe('OK');
      expect(found('pb-midi-controls', showCtx({ midi: { mapSize: 1 } })).detail).toContain('the 1 control learned on this computer (TEMPO, lanes, mood faders …) does nothing');
    });
    it('the chosen input not connected: a warning, OPEN SETTINGS › MIDI', () => {
      const f = found('pb-midi-controls', showCtx({ midi: { mapSize: 2, started: true, status: 'no MIDI inputs connected' }, S: { midiIn: 'Launch Control' } }));
      expect(severity('pb-midi-controls', f)).toBe('warning');
      expect(title('pb-midi-controls', f)).toBe('Learned MIDI controls have no input');
      expect(f.detail).toContain('Input device is Launch Control, but it is not connected');
      expect(f.fix).toMatchObject({ label: 'OPEN SETTINGS › MIDI', show: { settings: 'midi' } });
    });
    it('the input connected, or every input listened to: nothing', () => {
      expect(judge('pb-midi-controls', showCtx({ midi: { mapSize: 2, started: true, status: '1 MIDI input live', inputs: ['Launch Control'] }, S: { midiIn: 'Launch Control' } }))).toBeNull();
      expect(judge('pb-midi-controls', showCtx({ midi: { mapSize: 2, started: true, status: 'no MIDI inputs connected' } }))).toBeNull();
    });
    it('no MIDI access: a warning that never echoes the status', () => {
      const denied = found('pb-midi-controls', showCtx({ midi: { mapSize: 2, started: true, status: 'MIDI access denied' }, S: { midiIn: 'Launch Control' } }));
      expect(severity('pb-midi-controls', denied)).toBe('warning');
      expect(denied.detail).toContain('MIDI access was refused');
      expect(found('pb-midi-controls', showCtx({ midi: { mapSize: 2, started: true, status: 'Web MIDI unavailable in this browser' } })).detail).toContain('this browser has no Web MIDI');
    });
    it('NOT CHECKED while MIDI is still opening (the inputs are listed once access is granted)', () => {
      expect(skipped('pb-midi-controls', showCtx({ midi: { mapSize: 2, started: true, status: 'requesting MIDI access…' }, S: { midiIn: 'Launch Control' } }))).toBe('MIDI is still opening — its inputs are not listed yet');
    });
  });

  describe('sys-cpu-high [0.40.0]', () => {
    const load = (avg60: number, avg10 = avg60, over: Partial<ShowLoad> = {}): DeepPartial<ShowCtx> => ({ needs: { load: { now: avg10, avg10, avg60, peak60: Math.max(avg10, avg60), seconds: 60, cores: 8, ...over } } });
    const TAIL = ' At 100 % the music can drop out, and StruKture\'s OSC, MIDI and DMX go out late. Close programs the show does not need.';

    it('in use in the desktop app on a host that reads the load; it asks for it, a live reading held 30 s', () => {
      expect(judge('sys-cpu-high', showCtx({ native: false }))).toBe('n/a');
      expect(judge('sys-cpu-high', showCtx({ hostHas: { machineLoad: false } }))).toBe('n/a');
      expect(def('sys-cpu-high')).toMatchObject({ needs: ['load'], holdMs: 30000, live: true, reads: ['machine', 'routes'] });
    });

    it('NOT CHECKED while the load is not read, or read for under 5 s', () => {
      expect(skipped('sys-cpu-high', showCtx({ needs: { load: null } }))).toBe('this computer\'s load could not be read now — CHECK NOW again');
      expect(skipped('sys-cpu-high', showCtx({ needs: { load: null, timedOut: ['load'] } }))).toBe('the host did not answer in time — CHECK NOW again');
      expect(skipped('sys-cpu-high', showCtx(load(0.99, 0.99, { seconds: 4 })))).toBe('this computer\'s load is read from StruKture\'s start on — CHECK NOW in a few seconds');
    });

    it('busy but under the limits: nothing', () => {
      expect(judge('sys-cpu-high', showCtx(load(0.84, 0.94)))).toBeNull();
    });

    it('85 % over the minute: a warning — a problem from 95 % only while the show streams', () => {
      const w = found('sys-cpu-high', showCtx(load(0.88)));
      expect([severity('sys-cpu-high', w), w.reason, title('sys-cpu-high', w)]).toEqual(['warning', 'sustained', 'The computer is close to its limit']);
      expect(w.detail).toBe(`This computer's processors have been 88 % busy over the last minute (8 cores).${TAIL}`);
      expect(w.fix).toMatchObject({ label: 'GUIDE', show: { guide: 'machine-health' } });
      const stopped = found('sys-cpu-high', showCtx(load(0.97)));
      expect(severity('sys-cpu-high', stopped)).toBe('warning');
      const live = found('sys-cpu-high', showCtx(load(0.97), { routes: { streaming: true } }));
      expect([severity('sys-cpu-high', live), live.reason, title('sys-cpu-high', live)]).toEqual(['problem', 'sustained', 'The computer is at its limit while the show runs']);
      // no core count from the host: none said
      expect(found('sys-cpu-high', showCtx(load(0.9, 0.9, { cores: 0 }))).detail).toMatch(/^This computer's processors have been 90 % busy over the last minute\. At 100 %/);
    });

    it('a 10 s spike: a warning that must hold 20 s before it counts', () => {
      const f = found('sys-cpu-high', showCtx(load(0.6, 0.96)));
      expect([severity('sys-cpu-high', f), f.reason]).toEqual(['warning', 'spike']);
      expect(f.detail).toBe(`This computer's processors have been 96 % busy for the last 10 seconds (60 % over the minute).${TAIL}`);
      const d = def('sys-cpu-high');
      let mem = applyPersistence(new Map(), [{ def: d, finding: f }], FX_PERF).mem;
      expect(applyPersistence(mem, [{ def: d, finding: f }], FX_PERF + 10_000).out[0].state).toBe('checking');
      mem = applyPersistence(mem, [{ def: d, finding: f }], FX_PERF + 10_000).mem;
      expect(applyPersistence(mem, [{ def: d, finding: f }], FX_PERF + 20_000).out[0].state).toBe('counted');
      // sustained counts at once
      const s = found('sys-cpu-high', showCtx(load(0.9)));
      expect(applyPersistence(new Map(), [{ def: d, finding: s }], FX_PERF).out[0].state).toBe('counted');
    });

    it('StruKture\'s own heavy jobs are named, and letting them finish is the other way out', () => {
      const f = found('sys-cpu-high', showCtx(load(0.9), { machine: { heavy: ['separating "Song One" into stems', 'transcribing lyrics'] } }));
      expect(f.detail).toBe('This computer\'s processors have been 90 % busy over the last minute (8 cores). At 100 % the music can drop out, and StruKture\'s OSC, MIDI and DMX go out late. StruKture itself is separating "Song One" into stems and transcribing lyrics right now. Close programs the show does not need, or let StruKture finish first.');
    });

    it('the title carries no number; ACKNOWLEDGE keys stay the same while the load moves; minimised it is NOT CHECKED', () => {
      const a = found('sys-cpu-high', showCtx(load(0.88)));
      const b = found('sys-cpu-high', showCtx(load(0.91)));
      expect(title('sys-cpu-high', a)).not.toMatch(/\d/);
      expect(itemKey('sys-cpu-high', severity('sys-cpu-high', a), a.subjects ?? [])).toBe(itemKey('sys-cpu-high', severity('sys-cpu-high', b), b.subjects ?? []));
      const ev = evaluateShowChecks([def('sys-cpu-high')], showCtx(load(0.9), { hidden: true }), { mem: new Map(), acks: {} });
      expect(ev.notChecked).toEqual([{ id: 'sys-cpu-high', area: 'PLAYBACK', title: 'The computer is close to its limit', why: 'the window is minimised — live readings pause while it is' }]);
    });
  });

  describe('every finding', () => {
    const SHOW_KEYS = ['panel', 'lane', 'cue', 'fromBeat', 'toBeat', 'settings', 'logFilter', 'move', 'route', 'guide', 'setList', 'setListTc', 'unrealRow'];
    const tabs = SETTINGS_TABS.map(([v]) => v as string);
    const checkFix = (where: string, fix: ShowFix) => {
      expect([where, fix.label]).toEqual([where, fix.label.toUpperCase()]);
      expect([where, fix.help.length >= 30, isGenericHelp(fix.help)]).toEqual([where, true, false]);
      if (fix.act) expect([where, SHOW_ACTIONS.includes(fix.act)]).toEqual([where, true]);
      if (fix.disabledWhilePlaying !== undefined) expect([where, fix.disabledWhilePlaying.length > 0]).toEqual([where, true]);
      if (fix.show) {
        for (const k of Object.keys(fix.show)) expect([where, SHOW_KEYS.includes(k)]).toEqual([where, true]);
        if (fix.show.settings) expect([where, tabs.includes(fix.show.settings)]).toEqual([where, true]);
        if (fix.show.panel) expect([where, PANEL_KEYS.includes(fix.show.panel)]).toEqual([where, true]);
      }
      expect([where, !!fix.act || !!fix.show]).toEqual([where, true]);
    };

    it('covers every check', () => {
      expect([...new Set(POSITIVES.map(([id]) => id))].sort()).toEqual(PLAYBACK_CHECKS.map((d) => d.id).sort());
    });
    it('reads as the panel needs it: a detail of a sentence or more, no colour codes, SHOUTED buttons with specific help', () => {
      for (const [id, over] of POSITIVES) {
        const f = found(id, showCtx(over));
        const where = `${id}: ${f.detail}`;
        expect([where, f.detail.length >= 40, /#[0-9a-f]{3,8}\b/i.test(f.detail)]).toEqual([where, true, false]);
        expect([where, f.fix !== null]).toEqual([where, true]);
        if (f.fix) checkFix(where, f.fix);
        if (f.also) checkFix(where, f.also);
        for (const s of f.subjects ?? []) {
          expect([where, /^(song|route|[a-z]+):/.test(s.id), s.label.length > 0]).toEqual([where, true, true]);
          if (s.fix) checkFix(`${where} › ${s.label}`, s.fix);
        }
      }
    });
    it('never shows the host\'s own error texts', () => {
      for (const [id, over] of POSITIVES) {
        const r = judge(id, showCtx(nativeSentinels(), over));
        expect([id, JSON.stringify(r).includes(NATIVE_SENTINEL)]).toEqual([id, false]);
      }
      // the sentinel in the audio error alone is a finding of its own, and it says nothing of the text
      const f = found('pb-output-device-missing', showCtx(nativeSentinels()));
      expect(JSON.stringify(f)).not.toContain(NATIVE_SENTINEL);
      for (const d of PLAYBACK_CHECKS) {
        const r = judge(d.id, showCtx(nativeSentinels()));
        expect([d.id, JSON.stringify(r ?? null).includes(NATIVE_SENTINEL)]).toEqual([d.id, false]);
      }
    });
  });
});
