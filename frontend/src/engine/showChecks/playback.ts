/** SHOW CHECK › PLAYBACK — LOOP, LISTEN, TEMPO, BLACKOUT, MIDI learn, the music output. [0.39.0] */
import { fmt } from '@/time/smpte';
import { hostProblem } from '../oscHost';
import type { ShowFix } from '../showCheckStore';
import type { CheckDef, ShowCtx, ShowNeeds, Skip } from './types';
import { nameList, plural, skip, songSubject, STOP_FIRST, tcStepEverySec } from './util';
import { CPU_MIN_SECONDS, CPU_PROBLEM, CPU_SPIKE, CPU_WARN, heavySentence, MACHINE_FIX_GUIDE, pct } from './machine';

/** useMidi.status as midi.ts sets it: the page has no Web MIDI, the user refused it, the request still waits */
const NO_WEB_MIDI = 'Web MIDI unavailable in this browser';
const MIDI_DENIED = 'MIDI access denied';
const MIDI_PENDING = 'requesting MIDI access…';

/** The output devices as the system lists them now (needs.peek), or why the music output cannot be judged. */
function outputs(c: ShowCtx): NonNullable<ShowNeeds['peek']> | Skip {
  const peek = c.needs.peek;
  if (!peek) return skip(c.needs.timedOut.includes('outputsPeek') ? 'the output device list did not answer in time — CHECK NOW again' : 'the audio outputs cannot be listed in this window');
  // before the media permission the outputs come back without names or ids
  if (!peek.named) return skip('the output device names are not readable yet — press CHECK NOW');
  return peek;
}

const isSkipped = (p: NonNullable<ShowNeeds['peek']> | Skip): p is Skip => 'skip' in p;

/** The timecode outputs StruKture's own Generator drives (§3.0 genOut): they run on the host's clock at ×1.00. (showChecks/timecode.ts reads it too [0.40.0]) */
export function generatorOutputs(c: ShowCtx): string[] {
  return [
    c.tc.mtcOn && 'MTC',
    !!c.S.anTcOut && hostProblem(c.S.anHost) === '' && 'Art-Net timecode',
    c.tc.nltc && !!c.S.tcOutOn && 'StruKture\'s own LTC',
  ].filter((o): o is string => typeof o === 'string');
}

const audioSettings = (help: string): ShowFix => ({ label: 'OPEN SETTINGS › AUDIO', show: { settings: 'audio' }, help });

export const PLAYBACK_CHECKS: CheckDef[] = [
  {
    // applyLoop wraps at now() >= loopB, and now() stops at the song's end: a span past it never wraps this song
    id: 'pb-loop-on', area: 'PLAYBACK', title: 'LOOP is on — the song repeats', severity: 'problem', reads: ['transport', 'songs'],
    gate: (c) => { const T = c.transport; return T.loopOn && T.loopA != null && T.loopB != null && T.loopB > T.loopA; },
    run: (c) => {
      const T = c.transport;
      const a = fmt(T.loopA ?? 0), b = fmt(T.loopB ?? 0);
      const within = (T.loopB ?? 0) <= T.dur;
      const song = c.songs.list.find((s) => s.id === c.songs.playingId)?.name ?? 'this song';
      return {
        severity: within ? 'problem' : 'warning', reason: within ? 'wraps' : 'past-end',
        title: `LOOP is on — the song repeats ${a}–${b}`,
        detail: `When the playhead reaches ${b} it jumps back to ${a}, every time. The loop stays on across song changes, so other songs loop at the same seconds, and apps that follow StruKture loop with it.${within ? '' : ` (${b} is past the end of ${song}, so this song plays through — a longer one loops.)`}`,
        fix: { label: 'LOOP OFF', act: 'loop-off', help: 'Turn the transport\'s LOOP off — the song then plays through. Same as ↻ LOOP in the transport bar, or L. The I and O points stay.' },
      };
    },
  },
  {
    // S / M in STEMS [0.59.0; ▶ LISTEN before]: it ends with its song, so it is the song loaded now that plays a part
    id: 'pb-stem-listen', area: 'PLAYBACK', title: 'STEMS: S or M is on — the room hears a part of the song, not the mix', severity: 'problem', reads: ['transport'],
    gate: () => true,
    run: (c) => {
      const solo = c.transport.stemSolo;
      if (solo === null) return null;
      return {
        title: `STEMS: S or M is on — the room hears ${solo}, not the mix`,
        detail: `The STEMS panel plays ${solo} instead of this song's full mix — its separated stems, or a filtered approximation where the song has none. It ends when another song is loaded.`,
        fix: { label: 'FULL MIX', act: 'listen-off', help: `Switch every S and M in STEMS off — the song plays its full mix again. The same as ■ FULL MIX in the STEMS header.` },
        also: { label: 'OPEN STEMS', show: { panel: 'stems' }, help: `Open the STEMS panel, where the lit S and M buttons show what the room hears (${solo}) — ■ FULL MIX in its header ends it.` },
      };
    },
  },
  {
    // DECK SYNC sets the rate itself while it drives the transport; the Generator runs on the host's clock at ×1.00
    // and is re-seeked every 2 s while playing, so its timecode steps whenever TEMPO is off ×1.00. Timecode FOLLOW has
    // no rate of its own: it re-seeks the playhead whenever it is 40 ms off the incoming clock (tcFollow.ts followTick)
    id: 'pb-tempo-off', area: 'PLAYBACK', title: 'TEMPO is not at ×1.00', severity: 'warning', reads: ['transport', 'songs', 'timecode', 'settings'],
    gate: (c) => !!c.songs.playingId && !c.transport.deckSyncEngaged,
    run: (c) => {
      const v = c.transport.rateV;
      if (v === 100) return null;
      const slower = v < 100;
      const outs = c.tc.genOut ? generatorOutputs(c) : [];
      const one = outs.length === 1;
      const follow = c.tc.chasing;
      const chase = follow ? ` Timecode FOLLOW holds the playhead on the incoming clock, which runs at ×1.00: the music ${slower ? 'falls behind' : 'runs ahead of'} it, and FOLLOW seeks it back again and again — the room hears a jump every few seconds.` : '';
      // how often the 2 s drift check jumps it at this rate (tcStepEverySec, one formula with the TIMECODE OUT dots) [0.40.0]
      const clock = outs.length ? ` ${nameList(outs, 3)} ${one ? 'runs' : 'run'} at ×1.00 and ${one ? 'jumps' : 'jump'} every ${tcStepEverySec(v / 100)} s to catch up, so lighting and video that follow the clock skip.` : '';
      const fader = c.midi.tempoBind ? ` A MIDI control is learned to TEMPO (${c.midi.tempoBind}): a touched fader moves it.` : '';
      return {
        severity: follow || outs.length ? 'problem' : 'warning', reason: [follow && 'follow', outs.length > 0 && 'clock'].filter(Boolean).join('+') || 'tempo',
        title: `TEMPO is at ×${(v / 100).toFixed(2)}, not ×1.00`,
        detail: `Every song plays ${Math.abs(v - 100)} % ${slower ? 'slower' : 'faster'} — and ${slower ? 'lower' : 'higher'} — than recorded, and a song change keeps it.${chase}${clock}${fader}`,
        fix: { label: 'TEMPO ×1.00', act: 'tempo-unity', disabledWhilePlaying: STOP_FIRST.music, help: 'Set the transport bar\'s TEMPO back to ×1.00, the speed the songs were recorded at.' },
      };
    },
  },
  {
    // BLACKOUT is always a press (its own, or PANIC's while something streams), so the example routes count here; it is never saved
    id: 'pb-blackout', area: 'PLAYBACK', title: 'BLACKOUT is on — every route sends 0', severity: 'warning', reads: ['transport', 'routes', 'settings'],
    gate: (c) => c.routes.all.some((r) => r.on) || !!c.S.natOsc,
    run: (c) => {
      if (!c.transport.blackout) return null;
      const arena = c.integrations.arena.connected || c.integrations.arena.arranged.length > 0;
      return {
        detail: `Every OSC, MIDI and DMX route${c.S.natOsc ? ' and the realtime lanes are' : ' is'} held at zero${arena ? ', and RESOLUME TIMELINE tells Arena the show is stopped' : ''}. BLACKOUT is never saved — it was pressed in this session, or PANIC switched it on because something still streamed (the LOG says which). Release it in PERFORM when the rig should follow the show again.`,
        fix: { label: 'OPEN PERFORM', show: { panel: 'perform' }, help: 'Open PERFORM, where ■ BLACKOUT releases the routes. SHOW CHECK never releases BLACKOUT for you — it is released where it was pressed.' },
      };
    },
    graceMs: 15000,
  },
  {
    // the next CC or note on a listening input binds the armed target (onMidi)
    id: 'pb-midi-learn-armed', area: 'PLAYBACK', title: 'MIDI learn is waiting on a control', severity: 'warning', reads: ['songs'],
    gate: () => true,
    run: (c) => {
      const target = c.songs.midiLearn;
      if (!target) return null;
      const control = c.songs.midiLearnName || target;
      const input = c.S.midiIn && c.S.midiIn !== c.midi.noInput ? `the MIDI input ${c.S.midiIn}` : 'any MIDI input';
      return {
        title: `MIDI learn is waiting on ${control}`,
        detail: `The next fader, knob or pad touched on ${input} is learned to ${control} — a stray touch during the show re-binds it.`,
        fix: { label: 'CANCEL LEARN', act: 'learn-off', help: `Stop MIDI learn on ${control} without binding anything — the same as Esc. A control already learned to it keeps its binding.` },
      };
    },
    graceMs: 10000,
  },
  {
    // the music output by name — the system default's own name when it is the default; a cable reaches no speaker
    id: 'pb-music-into-cable', area: 'PLAYBACK', title: 'The music goes into a virtual audio cable — the room hears nothing', severity: 'problem', reads: ['songs', 'audio', 'settings'],
    gate: (c) => c.songs.list.length > 0,
    needs: ['outputsPeek', 'outputsRefresh'],
    run: (c) => {
      const peek = outputs(c);
      if (isSkipped(peek)) return peek;
      const name = c.audio.musicName;
      if (!name || !c.audio.musicIsCable) return null;
      const byDefault = c.audio.outSink === 'default';
      return {
        reason: byDefault ? 'default' : 'chosen',
        detail: `The music output is ${name}, a virtual audio cable — nobody in the room hears the show.${byDefault
          ? ' It is the computer\'s default output (installing a cable can do that): set the computer\'s sound output back to your speakers, or pick them in Settings › AUDIO › Output device.'
          : ' Pick your speakers or interface in Settings › AUDIO › Output device.'}`,
        fix: audioSettings('Open Settings › AUDIO, where PLAYBACK › Output device picks the speakers or the interface the music plays on.'),
      };
    },
  },
  {
    // applyOutputDevice's error for the output chosen now (the context drops one of an earlier choice, and the default's
    // while the music never left it); a saved device that is not listed now plays nowhere it was meant to
    id: 'pb-output-device-missing', area: 'PLAYBACK', title: 'The music output chosen for this show is not connected', severity: 'problem', reads: ['audio', 'settings'],
    gate: (c) => c.audio.outSink !== 'default' || c.audio.error !== '',
    // the refresh too: without the names the ids are blank, and the NOT CHECKED line says to press CHECK NOW
    needs: ['outputsPeek', 'outputsRefresh'],
    run: (c) => {
      const sink = c.audio.outSink;
      const peek = c.needs.peek;
      const name = sink === 'default' ? 'the system default' : [...(peek?.devices ?? []), ...c.audio.devices].find((d) => d.id === sink)?.name ?? 'the chosen device';
      // no AudioContext.setSinkId (Safari, Firefox, the Mac's WebKit): every choice fails and the music plays on the system default
      if (sink !== 'default' && !c.audio.canPick) {
        return {
          reason: 'cannot-pick', title: 'The music output chosen for this show cannot be used here',
          detail: `Settings › AUDIO › Output device is ${name}, but this StruKture cannot send its music to a chosen device, so the music plays on the computer's default output. Pick System default there, and make that device the computer's sound output if the music should go to it.`,
          fix: audioSettings('Open Settings › AUDIO, where PLAYBACK › Output device is set back to System default — the only output this StruKture can play on.'),
        };
      }
      const missing = sink !== 'default' && !!peek?.named && !peek.devices.some((d) => d.id === sink);
      if (!missing && c.audio.error === '') {
        const p = outputs(c);
        if (isSkipped(p)) return p;
        return null;
      }
      return {
        reason: missing ? 'missing' : 'error',
        // the device may be there and still refuse (or it is the system default): not "not connected"
        ...(missing ? {} : { title: 'The music output could not be selected' }),
        detail: `Settings › AUDIO › Output device is ${name}, but ${missing ? 'it is not connected now' : 'it could not be selected'}, so the music plays somewhere else. Reconnect it and pick it again, or pick another output.`,
        fix: audioSettings('Open Settings › AUDIO, where PLAYBACK › Output device picks where the music plays — ↻ REFRESH DEVICES reads the list again once it is plugged back in.'),
      };
    },
    graceMs: 5000,
  },
  {
    // pickPlaybackBuffer plays the original decode for STEREO / LEFT / RIGHT — kept only for a song decoded while active
    id: 'pb-output-channels', area: 'PLAYBACK', title: 'Output channels plays a timecode side to the PA', severity: 'problem', reads: ['songs', 'settings'],
    gate: (c) => c.S.outCh !== 'music' && c.songs.list.some((s) => s.channel !== 'stereo'),
    run: (c) => {
      const mode = c.S.outCh;
      // LEFT / RIGHT: the songs whose timecode is on that side; STEREO: every song with a timecode side
      const hit = c.songs.list.filter((s) => (mode === 'stereo' ? s.tcSide !== null : s.tcSide === mode));
      if (!hit.length) return null;
      const subjects = hit.map((s) => songSubject(s, { label: 'OPEN IN SET LIST', show: { setList: s.id }, help: `Open SET LIST with ${s.name}'s ⋯ menu, where L / ST / R sets which side of its file is the music.` }));
      const names = nameList(hit.map((s) => s.name));
      const one = hit.length === 1;
      const keep = 'Keep Output channels on MUSIC, and send the timecode side with Settings › TIMECODE › LTC OUT.';
      const fix: ShowFix = { label: 'OUTPUT CHANNELS: MUSIC', act: 'output-music', disabledWhilePlaying: STOP_FIRST.music, help: 'Set Settings › AUDIO › Output channels to MUSIC: each song plays only its music channel (L / ST / R in SET LIST) on both speakers, never its timecode side.' };
      const also: ShowFix = { label: 'LTC OUT', show: { settings: 'tc' }, help: 'Open Settings › TIMECODE, where LTC OUT sends the timecode — the file\'s own side or one generated from the show clock — to its own device or channel, apart from the music.' };
      if (mode === 'stereo') {
        return {
          severity: 'warning', reason: 'stereo', subjects, fix, also,
          title: 'Output channels STEREO sends the timecode side on some songs only',
          detail: `With STEREO, ${names} ${one ? 'sends its' : 'send their'} timecode side out with the music only while decoded from the original file — after a pre-load or a restart ${one ? 'it plays' : 'they play'} the music on both sides, so the reader gets timecode on some songs only. ${keep}`,
        };
      }
      return {
        reason: 'side', subjects, fix, also,
        title: `Output channels ${mode.toUpperCase()} plays a timecode side to the PA`,
        detail: `Output channels is ${mode.toUpperCase()}, and ${names} ${one ? 'carries its' : 'carry their'} timecode on the ${mode}: whenever ${one ? 'it plays' : 'one of them plays'} from its original file, the PA plays the timecode — a loud buzz. ${keep}`,
      };
    },
  },
  {
    // the map is per computer and does nothing until initMidi runs (Settings › MIDI, the MIDI panel or a MIDI learn)
    id: 'pb-midi-controls', area: 'PLAYBACK', title: 'Learned MIDI controls are not listening yet', severity: 'warning', reads: ['midi', 'settings'],
    gate: (c) => c.midi.mapSize > 0,
    run: (c) => {
      const M = c.midi;
      const learned = `the ${plural(M.mapSize, 'control')} learned on this computer`;
      const nothing = M.mapSize === 1 ? 'does nothing' : 'do nothing';
      const settings: ShowFix = { label: 'OPEN SETTINGS › MIDI', show: { settings: 'midi' }, help: 'Open Settings › MIDI, where DEVICES › Input device picks the controller\'s input and the Web MIDI line says whether StruKture can reach MIDI.' };
      if (!M.started) {
        return {
          severity: 'info', reason: 'not-started',
          detail: `StruKture has not opened MIDI since it started, so ${learned} (TEMPO, lanes, mood faders …) ${nothing} until it does. Press START MIDI if a controller plays part of the show.`,
          fix: { label: 'START MIDI', act: 'midi-start', help: 'Open MIDI now — the same as opening Settings › MIDI. Learned controls go live: a touched fader moves its control.' },
        };
      }
      if (M.status === NO_WEB_MIDI || M.status === MIDI_DENIED) {
        return {
          reason: 'no-access', title: 'Learned MIDI controls have no input', fix: settings,
          detail: `This StruKture has no MIDI access — ${M.status === NO_WEB_MIDI ? 'this browser has no Web MIDI' : 'MIDI access was refused'} — so ${learned} ${nothing}.`,
        };
      }
      const want = c.S.midiIn;
      if (!want || want === M.noInput || M.inputs.includes(want)) return null;
      // the inputs are listed once access is granted: until then a chosen input is not missing, it is not known yet
      if (M.status === MIDI_PENDING) return skip('MIDI is still opening — its inputs are not listed yet');
      return {
        reason: 'input-gone', title: 'Learned MIDI controls have no input', fix: settings,
        detail: `Settings › MIDI › Input device is ${want}, but it is not connected, so ${learned} ${nothing} — plug the controller in, or pick another input.`,
      };
    },
    graceMs: 15000,
  },
  {
    // this computer's processors as the host samples them once a second (machineLoad) [0.40.0]: a problem only while the
    // show streams; a spike must hold 20 s before it counts
    id: 'sys-cpu-high', area: 'PLAYBACK', title: 'The computer is close to its limit', severity: 'warning', reads: ['machine', 'routes'],
    needs: ['load'],
    gate: (c) => c.native && c.hostHas.machineLoad,
    run: (c) => {
      const L = c.needs.load;
      if (!L) return skip(c.needs.timedOut.includes('load') ? 'the host did not answer in time — CHECK NOW again' : 'this computer\'s load could not be read now — CHECK NOW again');
      if (L.seconds < CPU_MIN_SECONDS) return skip('this computer\'s load is read from StruKture\'s start on — CHECK NOW in a few seconds');
      const problem = c.routes.streaming && L.avg60 >= CPU_PROBLEM;
      const sustained = L.avg60 >= CPU_WARN;
      if (!sustained && L.avg10 < CPU_SPIKE) return null;
      const heavy = c.machine.heavy.length > 0;
      const first = sustained
        ? `This computer's processors have been ${pct(L.avg60)} % busy over the last minute${L.cores ? ` (${plural(L.cores, 'core')})` : ''}.`
        : `This computer's processors have been ${pct(L.avg10)} % busy for the last 10 seconds (${pct(L.avg60)} % over the minute).`;
      return {
        severity: problem ? 'problem' : 'warning', reason: sustained ? 'sustained' : 'spike',
        ...(problem ? { title: 'The computer is at its limit while the show runs' } : {}),
        detail: `${first} At 100 % the music can drop out, and StruKture's OSC, MIDI and DMX go out late.${heavySentence(c)} Close programs the show does not need${heavy ? ', or let StruKture finish first' : ''}.`,
        fix: MACHINE_FIX_GUIDE,
      };
    },
    graceMs: (f) => (f.reason === 'spike' ? 20000 : 0), holdMs: 30000, live: true,
  },
];
