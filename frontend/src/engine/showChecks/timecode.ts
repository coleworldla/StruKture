/** SHOW CHECK › TIMECODE — timecode out and in, TC offsets, FOLLOW. [0.39.0] */
import { tcFps, tcToSec } from '@/time/smpte';
import { tcRanges } from '../tcFollow';
import { hostProblem } from '../oscHost';
import type { ShowFix, ShowSubject } from '../showCheckStore';
import type { CheckDef, RawFinding, ShowCtx, ShowEngine, ShowSong, ShowTcOut } from './types';
import { deckReseekEverySec, fmtRate, nameList, offsetProblem, plural, skip, songSubject, STOP_FIRST, subject, tcStepEverySec } from './util';
import { generatorOutputs } from './playback';
// a STANDBY holds its timecode out by design: MTC, Art-Net timecode, LTC and their IN SYNC dots are judged on the LIVE computer [0.43.0]
import { backupStandsDown } from './backup';

const ENG = (i: number) => `ENG ${i + 1}`;
const engNames = (slots: readonly number[]) => nameList(slots.map(ENG), 4);
/** '25' → '25 fps'; '29.97 DF' reads as it is */
const fpsText = (rate: string) => (/^\d+(\.\d+)?$/.test(rate) ? `${rate} fps` : rate);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const isMtc = (en: Pick<ShowEngine, 'src'>) => /^MTC/.test(en.src);
const isLtc = (en: Pick<ShowEngine, 'src'>) => /^LTC/.test(en.src);
/** 4:12 */
const mss = (sec: number) => { const t = Math.round(sec); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };
/** 38 s · 400 ms */
const span = (sec: number) => (sec >= 1 ? `${Math.round(sec)} s` : `${Math.max(1, Math.round(sec * 1000))} ms`);

/** A send error with nothing tried for longer than this may be gone (a network that came back): only the next send tells. */
const SEND_IDLE_MS = 60_000;

const OPEN_TIMECODE: ShowFix ={ label: 'OPEN TIMECODE', help: 'Open the TIMECODE panel: the show clock, each output and each input as a tile — its timecode, its state, FOLLOW and whether it is locked.', show: { panel: 'timecode' } };
/** OPEN SETTINGS › TIMECODE, saying what is set there (`many` = several things: "are set") */
const tcSettings = (what: string, many = false): ShowFix => ({ label: 'OPEN SETTINGS › TIMECODE', help: `Open Settings › TIMECODE, where ${what} ${many ? 'are' : 'is'} set.`, show: { settings: 'tc' } });
const REOPEN_MTC: ShowFix = { label: 'RE-OPEN MTC PORT', help: 'Close the MTC port and open it again — what setting MTC output to None and back does — without changing the show.', act: 'mtc-reopen' };
const OPEN_DECK_SYNC: ShowFix = { label: 'OPEN DECK SYNC', help: 'Open DECK SYNC, where its FOLLOW is switched on or off and set to the deck it follows.', show: { panel: 'decksync' } };
/** the TIMECODE OUT dots [0.40.0] */
const OPEN_TIMECODE_DOTS: ShowFix = { label: 'OPEN TIMECODE', show: { panel: 'timecode' }, help: 'Open the TIMECODE panel: each output\'s tile shows its IN SYNC and 100 % SPEED dots — hover a dot for what it found.' };
const TEMPO_UNITY: ShowFix = { label: 'TEMPO ×1.00', act: 'tempo-unity', disabledWhilePlaying: STOP_FIRST.music, help: 'Set the transport bar\'s TEMPO back to ×1.00, the speed the songs were recorded at.' };
const tcOutSubject = (o: ShowTcOut) => subject('tc-out', o.id, o.what, OPEN_TIMECODE_DOTS);
/** an output re-aligned / skipped ahead again and again: why, by what kind of jump and clock (tc-out-in-sync) */
function realignWhy(o: ShowTcOut): string {
  if (o.lastRealign === 'skipped ahead') return `Each time StruKture's timer stalled for more than two frames — the computer is busy (another program, a heavy panel) — and ${o.what} skipped ahead to catch up. SHOW CHECK › OUTPUTS reports StruKture's pauses; close what loads the computer.`;
  if (o.clock === 'page') return 'Each time the LTC jumps to get back on the music, and a follower sees a jump. The LTC device and the music\'s device run on two clocks that drift apart — put LTC on the music\'s own interface (a spare channel), or send the clock over Art-Net or MTC.';
  return 'Each time the Generator jumps to get back on the music, and MTC, Art-Net timecode and StruKture\'s own LTC jump with it — the computer\'s clock and the music\'s audio device drift apart faster than they should. Restart the audio device, or play the music on another interface.';
}

/**
 * The output another TIMECODE check already reports as not going out (`found`: the ids that found something this pass):
 * MTC to tc-mtc-out, Art-Net timecode to tc-artnet-out, LTC to tc-ltc-out-dead — and to tc-ltc-silent-songs while the
 * active song is one of the songs with no timecode side. Another output's finding never covers it.
 */
function coveredElsewhere(o: ShowTcOut, found: ReadonlySet<string>): boolean {
  if (o.id === 'mtc') return found.has('tc-mtc-out');
  if (o.id === 'artnet') return found.has('tc-artnet-out');
  return found.has('tc-ltc-out-dead') || (found.has('tc-ltc-silent-songs') && o.label === 'no timecode side');
}

/**
 * tc-out-in-sync over the outputs (`health`) no other check reports (coveredElsewhere). Its finding keeps the outputs it
 * judged (`basis`): carried while the window is minimised, it is refined again on them, never on a live reading that pauses
 */
function outInSync(health: readonly ShowTcOut[], found: ReadonlySet<string>): RawFinding | null {
  const live = health.filter((o) => o.on && !o.hidden && !coveredElsewhere(o, found));
  const bad = live.filter((o) => o.sync === 'bad' && o.badForMs >= 3000);
  if (bad.length) {
    return {
      reason: 'off-sync',
      ...(bad.length === 1 ? { title: `${bad[0].what} is not in sync with the music` } : {}),
      detail: `${cap(bad.map((o) => `${o.what} ${o.reason}`).join('; '))}. Lighting and video that follow ${bad.length === 1 ? 'it' : 'them'} are off the music. The dots see StruKture's side only, not what the receiver reads. The TIMECODE panel's OUT line shows them live — hover one for what it found.`,
      subjects: bad.map(tcOutSubject),
      fix: OPEN_TIMECODE_DOTS,
      basis: health,
    };
  }
  // jumps nobody asked for, again and again (DECK SYNC / TC FOLLOW re-seeks are tc-out-deck-pitch's and pb-tempo-off's)
  const re = live.filter((o) => o.realigns60 >= 3);
  if (!re.length) return null;
  const one = re.length === 1 ? re[0] : null;
  const heads = re.map((o) => `${cap(o.what)} ${o.lastRealign === 'skipped ahead' ? 'skipped ahead' : 're-aligned'} ${o.realigns60} times in the last minute.`);
  const whys = [...new Set(re.map(realignWhy))];
  return {
    severity: 'warning', reason: 'realigns',
    title: one ? (one.lastRealign === 'skipped ahead' ? `${one.what} keeps skipping ahead` : `${one.what} keeps re-aligning to the music`) : 'Timecode out keeps jumping',
    detail: `${heads.join(' ')} ${whys.join(' ')}`,
    subjects: re.map(tcOutSubject),
    fix: OPEN_TIMECODE_DOTS,
    basis: health,
  };
}

function engineSubject(en: Pick<ShowEngine, 'i' | 'src'>, fix: ShowFix = { ...OPEN_TIMECODE, help: `Open the TIMECODE panel, where ${ENG(en.i)}'s source, rate and FOLLOW chip are.` }): ShowSubject {
  return subject('engine', en.i, `${ENG(en.i)} · ${en.src}`, fix);
}

function setTcOffset(s: Pick<ShowSong, 'id' | 'name'>): ShowFix {
  return { label: 'SET TC OFFSET', help: `Open SET LIST with ${s.name}'s TC offset field, ready to type the show-clock time it starts at.`, show: { setList: s.id, setListTc: true } };
}
const offsetSubject = (s: Pick<ShowSong, 'id' | 'name'>) => songSubject(s, setTcOffset(s));

/** SWITCH ON A GENERATOR as showCheckActions does it: a Generator slot that is off, else the first slot that is off; every slot on → OPEN TIMECODE. */
function generatorFix(c: ShowCtx): ShowFix {
  const en = c.tc.engines.find((e) => e.src === 'Generator' && !e.on) ?? c.tc.engines.find((e) => !e.on);
  if (!en) return { ...OPEN_TIMECODE, help: 'Open the TIMECODE panel: every engine is in use as an input and none is a Generator — remove an input there (✕ on its tile), then SWITCH ON on the SHOW CLOCK tile.' };
  const help = en.src === 'Generator'
    ? `Switch ${ENG(en.i)}, the Generator, back on in TIMECODE: timecode out then carries the show clock from it.`
    : `Make ${ENG(en.i)}, which is switched off, a Generator and switch it on in TIMECODE: timecode out then carries the show clock from it.`;
  return { label: 'SWITCH ON A GENERATOR', help, act: 'generator-on', show: { panel: 'timecode' }, mcp: 'timecode_out {"generator":true}' };
}

/** Every rate offsets are read at, the chasing engines' first (a clash there is what FOLLOW does). */
const rateOrder = (c: ShowCtx) => [...new Set([...(c.tc.chasing ? c.tc.chaseRates : []), ...c.tc.rates])];
/** the present songs at 00:00:00:00 whose offset something reads (FOLLOW, the Generator, the page's LTC generating it) */
const unsetSongs = (c: ShowCtx) => { const r = tcRanges(c.songs.list, c.S.fps); return c.songs.present.filter((s) => r[s.i]?.unset && c.tc.offsetsRead[s.id]); };
const offsetsInUse = (c: ShowCtx) => (c.tc.chasing || c.tc.tcOutAny) && c.songs.present.length > 0;
/**
 * Timecode out carries this song's TC offset (at S.fps): the Generator's outputs, or the page's LTC OUT generating its
 * LTC from the show clock — page LTC that plays the file's own timecode side reads no offset (clock.ts tcBranchMode).
 */
const outReads = (c: ShowCtx, s: ShowSong) => c.tc.genOut || (!!c.S.tcOutOn && !c.tc.nltc && c.tc.ltcModes[s.id] === 'generate');
/** something reads this song's offset at `rate`: FOLLOW at a chasing engine's rate, timecode out at S.fps */
const readAt = (c: ShowCtx, s: ShowSong, rate: string) => (c.tc.chasing && c.tc.chaseRates.includes(rate)) || (rate === c.S.fps && outReads(c, s));

const ipv4 = (s: string): number | null => {
  const p = s.split('.');
  if (p.length !== 4 || p.some((x) => !/^\d{1,3}$/.test(x) || Number(x) > 255)) return null;
  return p.reduce((a, x) => a * 256 + Number(x), 0);
};
const broadcastOf = (address: string, prefix: number): string | null => {
  const ip = ipv4(address);
  if (ip === null || !(prefix > 0 && prefix < 32)) return null;
  const host = 2 ** (32 - prefix) - 1;
  const b = ip - (ip % (host + 1)) + host;
  return [24, 16, 8, 0].map((sh) => Math.floor(b / 2 ** sh) % 256).join('.');
};

/** Art-Net timecode sent to `host` lands on this computer's own input: loopback, one of its addresses, or a broadcast the input accepts. null = the adapters are not known. */
function reachesSelf(c: ShowCtx, hostIn: string): boolean | null {
  const h = hostIn.trim().toLowerCase();
  if (/^127\./.test(h) || h === 'localhost') return true;
  if (c.S.anBc && h === '255.255.255.255') return true;
  const nets = c.needs.nets;
  if (!nets) return null;
  if (nets.some((n) => n.address.toLowerCase() === h)) return true;
  return !!c.S.anBc && nets.some((n) => broadcastOf(n.address, n.prefix) === h);
}

/** The documented LTC rate note (TimecodeEngineManager.cpp:176): the measured rate and the engine's, nothing else of the host's text. */
const RATE_NOTE = /^LTC measures (\d+(?:\.\d+)? (?:fps|DF)) but the engine is set to (\d+(?:\.\d+)?(?:DF)?)(?:\s|$)/;
const NATIVE_RATE: Record<string, string> = { '29.97': '29.97 NDF', '29.97DF': '29.97 DF' };
const nativeRateText = (key: string) => NATIVE_RATE[key] ?? `${key} fps`;

export const TIMECODE_CHECKS: CheckDef[] = [
  {
    // only the first switched-on Generator carries MTC / Art-Net (timecode.ts:83, :219); native LTC renders silence without one
    id: 'tc-no-generator', area: 'TIMECODE', title: 'Timecode out is on, but no Generator is — nothing is sent', severity: 'problem',
    reads: ['settings', 'timecode'], graceMs: 3000,
    gate: (c) => c.native && (c.tc.mtcOn || !!c.S.anTcOut || (c.tc.nltc && !!c.S.tcOutOn)),
    run: (c) => {
      if (c.tc.gen >= 0) return null;
      const outs = [c.tc.mtcOn && 'MTC', !!c.S.anTcOut && 'Art-Net timecode', c.tc.nltc && !!c.S.tcOutOn && 'LTC'].filter((x): x is string => !!x);
      return {
        detail: `${nameList(outs, 3)} out ${outs.length > 1 ? 'send' : 'sends'} the clock of the first switched-on Generator engine, and none is on — the lighting desk and media servers get no timecode.`,
        fix: generatorFix(c),
      };
    },
  },
  {
    // the host opens the MTC port only on a configure, and syncNative skips an unchanged one (timecode.ts:227-228)
    id: 'tc-mtc-out', area: 'TIMECODE', title: 'MTC is not going out', severity: 'problem',
    reads: ['settings', 'timecode'], needs: ['mtcPorts'], graceMs: 5000,
    gate: (c) => c.native && c.tc.mtcOn && !backupStandsDown(c),
    run: (c) => {
      const { S, tc } = c;
      const ports = c.needs.mtcPorts;
      const own = S.mtcOut === tc.ownMtcPort;
      const name = own ? tc.ownMtcName : S.mtcOut;
      // on a Mac StruKture makes its own port itself (MtcTimecodeService): no port to look for — only C, whether it was made
      const macOwn = own && c.mac;
      // the port is opened by the Generator's configure: with none on there is nothing to re-open (tc-no-generator says so)
      const reopen = tc.gen >= 0 ? { also: REOPEN_MTC } : {};
      const opens = 'it opens once a Generator engine is switched on';
      if (ports && own && !macOwn && !ports.outputs.some((n) => n.toLowerCase() === tc.ownMtcName.toLowerCase())) {
        return {
          reason: 'own', ...reopen,
          detail: `MTC output is ${tc.ownMtcName}, but no MIDI port of that name exists on this computer, so nothing receives MTC. Make a virtual MIDI port named exactly "${tc.ownMtcName}" and keep its app running — the setup guide shows how — ${tc.gen >= 0 ? 'then RE-OPEN MTC PORT' : opens}.`,
          fix: { label: 'SETUP GUIDE', help: `Open the USER GUIDE at Set up timecode out, step by step — it shows how to make the "${tc.ownMtcName}" MIDI port.`, show: { guide: tc.setupGuide } },
        };
      }
      if (ports && !own && !ports.outputs.includes(S.mtcOut)) {
        return {
          reason: 'port', ...reopen,
          detail: `The MTC port ${name} is not connected now, so nothing receives MTC — ${tc.gen >= 0 ? 'reconnect it and RE-OPEN MTC PORT, or pick another port' : `reconnect it or pick another port; ${opens}`}.`,
          fix: { ...tcSettings('the MTC output'), mcp: 'timecode_out {"mtcOutput":"…"}' },
        };
      }
      // judged even when the port list did not answer. The MTC service's own state stands while the port is not open (or
      // could not be made); the engine's output is rewritten at every send — 'online' on a tick with no quarter frame due,
      // 'idle' with no error under SILENT while stopped — so it shows a failed open only now and then
      const m = tc.gen >= 0 ? tc.out?.mtc : null;
      const down = tc.gen >= 0 && tc.mtcOutState === 'error';
      if (down || (m && (m.state === 'error' || m.lastError !== ''))) {
        if (macOwn) {
          return {
            reason: 'own-mac',
            detail: `StruKture makes its own MIDI port, ${tc.ownMtcName}, on this Mac, and this time it could not, so nothing receives MTC. RE-OPEN MTC PORT makes it again; if that fails too, restart StruKture.`,
            fix: { ...REOPEN_MTC, help: `Close StruKture's own MIDI port and make ${tc.ownMtcName} again — what setting MTC output to None and back does — without changing the show.` },
          };
        }
        return {
          reason: 'open',
          detail: `The MTC port ${name} is there, but StruKture could not open it — a port made after StruKture set MTC up stays closed until it is opened again, and another program may hold it.`,
          fix: REOPEN_MTC,
        };
      }
      return ports || macOwn ? null : skip('the MIDI port list did not answer in time — CHECK NOW again');
    },
  },
  {
    // syncNative holds Art-Net timecode back until the host is complete (timecode.ts): with an incomplete one nothing goes out
    id: 'tc-artnet-out', area: 'TIMECODE', title: 'Art-Net timecode is not going out', severity: 'problem',
    reads: ['settings', 'timecode'], graceMs: (f) => (f.reason === 'host' ? 0 : 5000),
    gate: (c) => c.native && !!c.S.anTcOut && !backupStandsDown(c),
    run: (c) => {
      const { S, tc } = c;
      const host = (S.anHost ?? '').trim();
      const fix: ShowFix = { ...tcSettings('Art-Net timecode out'), mcp: 'timecode_out {"artnetHost":"…"}' };
      if (hostProblem(S.anHost) !== '') {
        return { reason: 'host', detail: `Art-Net timecode out is on, but its host ${host ? `"${host}" is incomplete` : 'is empty'}, so nothing is sent. Type the receiver's IP address — 127.0.0.1 for an app on this computer.`, fix };
      }
      const a = tc.gen >= 0 ? tc.out?.artnet : null;
      if (a && (a.state === 'error' || a.lastError !== '')) {
        const target = `${host}:${Number(S.anPort) || 6454}`;
        // under SILENT nothing is sent while stopped, and only a send clears the error: one from before the address
        // changed is not the new address's (the host:port SHOW CHECK first saw it for), which is tried at the next play
        const seen = tc.outErrorSeen.artnet;
        if (!tc.outSendsNow && seen && seen.target !== target) {
          return skip(`Art-Net timecode goes out only while the transport plays (SILENT), and ${target} has not been tried yet — press play to test it`);
        }
        // the same address, nothing tried for a minute: the cause may be gone (a network that came back) — the next play tells
        if (!tc.outSendsNow && seen && seen.idleMs >= SEND_IDLE_MS) {
          return {
            severity: 'warning', reason: 'stale', fix,
            detail: `The last Art-Net timecode send to ${target} failed, and SILENT has sent nothing since the transport stopped, so the next play shows whether it gets out now — a network or receiver that is back clears this then. If it still fails: use 127.0.0.1 for an app on this computer, or the receiver's IP or its network's broadcast address.`,
          };
        }
        return {
          reason: 'send',
          detail: `Sending Art-Net timecode to ${target} ${tc.outSendsNow ? 'fails' : 'failed the last time it went out (SILENT sends nothing while stopped; play tries again)'} — no network of this computer reaches that address, or it is wrong. Use 127.0.0.1 for an app on this computer, or the receiver's IP or its network's broadcast address.`,
          fix,
        };
      }
      return null;
    },
  },
  {
    // ltcHeardWarning / nativeLtcHeardWarning (settings.ts:344-354) — their own text is not shown
    id: 'tc-ltc-heard', area: 'TIMECODE', title: 'LTC goes out with the music — the audience will hear it', severity: 'problem',
    reads: ['settings', 'timecode', 'audio'], needs: ['outputsPeek'],
    gate: (c) => !!c.S.tcOutOn,
    run: (c) => {
      if (!c.tc.ltcHeard) return null;
      const cable = c.audio.tcCable;
      // a cable the music itself goes to would keep the LTC on the music's output
      const usable = !!cable && (c.tc.nltc ? !!cable.name : !!cable.id && cable.id !== c.audio.outSink);
      const fix: ShowFix = usable && cable
        ? {
          label: `SEND LTC TO ${cable.name.toUpperCase()}`, act: 'ltc-to-cable', args: { device: cable.id ? { id: cable.id, name: cable.name } : { name: cable.name } },
          help: `Make ${cable.name} the LTC device, on both channels: the LTC goes into that virtual cable, where the app that follows reads it as its audio input, and never to the speakers.`,
        }
        : tcSettings('LTC OUT\'s device and channel', true);
      return {
        detail: 'LTC out plays on the music\'s own output, and not on a spare channel 3 or higher, so the room hears a loud buzz under every song. Send it to another output, to a virtual audio cable for an app on this computer, or to a spare channel.',
        fix,
      };
    },
  },
  {
    // page: applyTimecodeDevice's error or a chosen device gone; native: the output's status, its channel count, or a frame counter that stands still
    id: 'tc-ltc-out-dead', area: 'TIMECODE', title: 'LTC out is not playing', severity: 'problem',
    reads: ['settings', 'timecode', 'audio'], needs: ['outputsPeek', 'outputsRefresh'], live: true,
    // the native status starts as 'starting'; a stall is already two samples 20 s apart
    graceMs: (f) => (f.reason === 'stall' ? 0 : 5000),
    gate: (c) => !!c.S.tcOutOn && !backupStandsDown(c),
    run: (c) => {
      const { S, tc, audio } = c;
      const fix = tcSettings('LTC OUT\'s device and channel', true);
      const gone = 'so no LTC reaches the follower.';
      const again = 'Reconnect it, or pick it again in Settings › TIMECODE › LTC OUT.';
      if (!tc.nltc) {
        const peek = c.needs.peek;
        const name = peek?.devices.find((d) => d.id === audio.tcSink)?.name || audio.devices.find((d) => d.id === audio.tcSink)?.name
          || (audio.tcSink === 'default' ? 'the system default output' : 'the LTC device chosen in Settings');
        // no AudioContext.setSinkId (Safari, Firefox): the LTC context plays on the system default, whatever is chosen —
        // with the system default chosen that is where it should go (tcError is '' then: the context never left it)
        if (audio.tcSink !== 'default' && !audio.canPick) {
          return {
            reason: 'cannot-pick',
            detail: `This StruKture cannot send LTC to a chosen output, so LTC OUT plays on the computer's default output — where the music plays — and not on ${name}: no LTC reaches the follower there. Pick System default in Settings › TIMECODE › LTC OUT${c.native ? '' : ', or run the StruKture desktop app, which sends LTC to any output'}.`,
            fix,
          };
        }
        const missing = audio.tcSink !== 'default' && !!peek?.named && !peek.devices.some((d) => d.id === audio.tcSink);
        if (audio.tcError !== '' || missing) return { reason: 'device', detail: `${cap(name)} is missing or failed to open, ${gone} ${again}`, fix };
        if (audio.tcSink !== 'default' && !peek?.named) return skip('the output device names are not readable yet — press CHECK NOW');
        return null;
      }
      const st = tc.nativeLtc.status;
      const dev = S.tcOutNative || 'the default output';
      if (st?.state === 'error') {
        const td = tc.nativeLtc.tcDevice;
        if (/strukture tc out/i.test(S.tcOutNative) && td?.supported && !td.installed) {
          return { reason: 'not-installed', detail: `${S.tcOutNative} is not installed on this Mac, ${gone} INSTALL it in Settings › TIMECODE › LTC OUT, or pick another output.`, fix };
        }
        return { reason: 'device', detail: `${cap(dev)} is missing or failed to open, ${gone} ${again}`, fix };
      }
      if (st?.state === 'running' && /^[1-8]$/.test(S.tcOutCh) && Number(S.tcOutCh) > (st.channels || 2)) {
        return { reason: 'channel', detail: `${cap(dev)} has ${st.channels || 2} outputs, but LTC is set to channel ${S.tcOutCh}, ${gone} Pick BOTH or a channel it has in Settings › TIMECODE › LTC OUT.`, fix };
      }
      // renderedFrames counts every callback (NativeLtcOutput.cpp:189), silent or not
      if (st?.state === 'running' && c.memo.ltcStillMs >= 20000) {
        return { reason: 'stall', severity: 'warning', detail: `${cap(dev)} stopped playing — its device no longer calls back, ${gone} ${again}`, fix };
      }
      return null;
    },
  },
  {
    // FILE plays each song's timecode side (clock.ts:270-277): a plain stereo song has none; a forced side sends music on a
    // stereo song, and on an L / R song when it is the music's side rather than the timecode's (tcSideFor). AUTO plays the
    // file's side of an L / R song too — the forced one (makeTcSource), so there a forced music side sends music as well
    id: 'tc-ltc-silent-songs', area: 'TIMECODE', title: 'LTC goes silent — or sends music — during some songs', severity: 'problem',
    reads: ['settings', 'timecode', 'songs'],
    gate: (c) => !!c.S.tcOutOn && !c.tc.nltc && (c.S.tcOutSource === 'file' || (c.S.tcOutSource !== 'generate' && c.S.tcOutSide !== 'auto')),
    run: (c) => {
      const side = c.S.tcOutSide;
      const file = c.S.tcOutSource === 'file';
      // what LTC OUT plays for each song under the source as set ('file' its file's side, null silence)
      const mode = c.tc.ltcModes;
      const silent = c.songs.present.filter((s) => mode[s.id] === null);
      // a forced side on a stereo song (FILE only: AUTO generates for it), or on an L / R song's music side
      const stereo = side === 'auto' ? [] : c.songs.present.filter((s) => mode[s.id] === 'file' && s.channel === 'stereo');
      const onMusic = side === 'auto' ? [] : c.songs.present.filter((s) => mode[s.id] === 'file' && s.tcSide !== null && s.tcSide !== side);
      const music = [...stereo, ...onMusic];
      const songs = [...silent, ...music];
      if (!songs.length) return null;
      const n = plural(songs.length, 'song');
      const title = silent.length && music.length ? `LTC goes silent — or sends music — during ${n}` : silent.length ? `LTC goes silent during ${n}` : `LTC sends music during ${n}`;
      const names = (xs: ShowSong[]) => nameList(xs.map((s) => s.name), 3);
      const parts = [file ? 'LTC source is FILE, so LTC comes from each file\'s timecode side.' : `LTC source is AUTO, which plays the timecode side of a song that has one — and File timecode side is forced to ${side.toUpperCase()}.`];
      if (silent.length) parts.push(`${names(silent)} ${silent.length === 1 ? 'has' : 'have'} none: during ${silent.length === 1 ? 'it' : 'them'} the follower gets no LTC.`);
      if (stereo.length) parts.push(`On ${names(stereo)}, File timecode side ${side.toUpperCase()} sends one side of the music as timecode.`);
      if (onMusic.length) parts.push(`${names(onMusic)} ${onMusic.length === 1 ? 'has its' : 'have their'} music on the ${side}, so File timecode side ${side.toUpperCase()} sends the music as timecode, not the timecode side.`);
      if (file && (silent.length || stereo.length)) parts.push('AUTO generates LTC for songs without a timecode side and plays the file\'s side where there is one.');
      if (onMusic.length) parts.push('File timecode side AUTO plays the side opposite each song\'s music channel (L / R in SET LIST).');
      const menu = (s: ShowSong): ShowFix => ({ label: 'OPEN IN SET LIST', help: `Open SET LIST with ${s.name}'s ⋯ menu, where its music channel L / R says which side of its file is timecode.`, show: { setList: s.id } });
      const auto: ShowFix = { label: 'LTC SOURCE AUTO', help: 'Set Settings › TIMECODE › LTC source to AUTO: each file\'s timecode side where it has one, LTC generated from the show clock for every other song.', act: 'ltc-source-auto', mcp: 'timecode_out {"ltcSource":"auto"}' };
      const sideFix: ShowFix = { ...tcSettings('LTC OUT\'s File timecode side'), help: 'Open Settings › TIMECODE, where LTC OUT › File timecode side is set — AUTO plays each song\'s timecode side, the one opposite its music channel.' };
      // LTC SOURCE AUTO mends the silent and the stereo songs; only File timecode side AUTO mends a forced music side
      const sourceFixes = file && (silent.length > 0 || stereo.length > 0);
      return {
        title, detail: parts.join(' '), subjects: songs.map((s) => songSubject(s, menu(s))),
        reason: [silent.length && 'silent', stereo.length && 'stereo', onMusic.length && 'music-side'].filter(Boolean).join('+'),
        fix: sourceFixes ? auto : sideFix,
        ...(sourceFixes && onMusic.length ? { also: sideFix } : {}),
      };
    },
  },
  {
    // unset songs share the range from 0 and only the first present one is the fallback (songAtShowTime, tcFollow.ts:64-75)
    id: 'tc-offset-missing', area: 'TIMECODE', title: 'Songs have no TC offset', severity: 'problem',
    reads: ['settings', 'timecode', 'songs'],
    gate: offsetsInUse,
    run: (c) => {
      const unset = unsetSongs(c);
      const n = unset.length;
      if (!n) return null;
      const title = `${plural(n, 'song')} ${n === 1 ? 'has' : 'have'} no TC offset`;
      const names = nameList(unset.map((s) => s.name), 3);
      const subjects = unset.map(offsetSubject);
      const fix = setTcOffset(unset[0]);
      if (c.tc.chasing && n >= 2) {
        const rest = unset.slice(1).map((s) => s.name);
        return {
          severity: 'problem', title, subjects, fix,
          detail: `${names} are ${n === 2 ? 'both' : 'all'} at 00:00:00:00. FOLLOW can start only the first of them, ${unset[0].name}, and only while the incoming clock runs within its length of 00:00:00:00 — ${nameList(rest, 3)} never ${rest.length === 1 ? 'starts' : 'start'} from the top on timecode.`,
        };
      }
      if (c.tc.chasing) {
        return {
          severity: 'warning', title, subjects, fix,
          detail: `${unset[0].name} is at 00:00:00:00, so FOLLOW starts it only while the incoming clock runs within its length of 00:00:00:00 and no other song matches — a house clock that starts at 01:00:00:00 never starts it.`,
        };
      }
      if (c.tc.tcOutAny && c.songs.list.length >= 2 && n >= 2) {
        return {
          severity: 'info', title, subjects, fix,
          detail: `${names} ${n === 2 ? 'both' : 'all'} send timecode from 00:00:00:00, so a follower that picks songs by timecode cannot tell them apart.`,
        };
      }
      return null;
    },
  },
  {
    // parseTc at every rate in use (smpte.ts:63) — a 29.97 DF label on a dropped frame reads fine (offsetProblem); tcToSec
    // reads the offset as typed. Only offsets something reads: a song whose LTC is its file's own side has none in use
    id: 'tc-offset-invalid', area: 'TIMECODE', title: 'TC offsets are not valid timecode', severity: 'problem',
    reads: ['settings', 'timecode', 'songs'],
    gate: offsetsInUse,
    run: (c) => {
      const bad: { s: ShowSong; rate: string; reason: string }[] = [];
      for (const s of c.songs.present) {
        if (!s.tcOffset.trim() || s.tcOffset === '00:00:00:00' || !c.tc.offsetsRead[s.id]) continue;
        // only the rates its offset is read at: FOLLOW's for every song, S.fps where timecode out carries it
        for (const rate of c.tc.rates.filter((r) => readAt(c, s, r))) {
          const reason = offsetProblem(s.tcOffset, rate);
          if (reason) { bad.push({ s, rate, reason }); break; }
        }
      }
      if (!bad.length) return null;
      const [b] = bad;
      const off = b.s.tcOffset.trim();
      // what reads it at the rate it fails at: FOLLOW (a chasing engine's rate), timecode out (S.fps)
      const shifted = [
        c.tc.chasing && c.tc.chaseRates.includes(b.rate) && 'the song starts at a shifted time on the house clock',
        b.rate === c.S.fps && outReads(c, b.s) && 'timecode out sends a shifted clock',
      ].filter(Boolean).join(', and ');
      const read = tcToSec(off, tcFps(b.rate).fps) === 0
        ? 'StruKture cannot read it at all, so the song counts as having no TC offset'
        : `It is read as typed, so ${shifted}`;
      const others = bad.slice(1).map((x) => x.s.name);
      return {
        title: `${bad.length === 1 ? '1 TC offset is' : `${bad.length} TC offsets are`} not valid timecode`,
        detail: `${b.s.name}'s offset ${off} is not a timecode at ${fpsText(b.rate)} (${b.reason}). ${read}.${others.length ? ` The offsets of ${nameList(others, 3)} are not valid either.` : ''} Retype ${others.length ? 'them' : 'it'}, or check the frame rate.`,
        subjects: bad.map((x) => offsetSubject(x.s)),
        fix: setTcOffset(b.s),
      };
    },
  },
  {
    // songAtShowTime returns the first song of a shared start; tcRanges dedupes starts (tcFollow.ts:53)
    id: 'tc-offset-duplicate', area: 'TIMECODE', title: 'Two songs share a TC offset', severity: 'problem',
    reads: ['settings', 'timecode', 'songs'],
    gate: (c) => (c.tc.chasing || c.tc.tcOutAny) && c.songs.present.length >= 2,
    run: (c) => {
      const chaseRates = c.tc.chasing ? c.tc.chaseRates : [];
      const groups: { rate: string; songs: ShowSong[]; chase: boolean }[] = [];
      const seen = new Set<string>();
      for (const rate of rateOrder(c)) {
        const ranges = tcRanges(c.songs.list, rate);
        const by = new Map<number, ShowSong[]>();
        for (const s of c.songs.present) {
          const r = ranges[s.i];
          // a song whose offset nothing reads at this rate (page LTC playing its file's own side) shares no clock
          if (!r || r.unset || !readAt(c, s, rate)) continue;
          const k = Math.round(r.start * 1000);
          by.set(k, [...(by.get(k) ?? []), s]);
        }
        for (const g of by.values()) {
          const key = g.map((s) => s.id).join(',');
          if (g.length < 2 || seen.has(key)) continue;
          seen.add(key);
          groups.push({ rate, songs: g, chase: chaseRates.includes(rate) });
        }
      }
      if (!groups.length) return null;
      const first = groups.find((g) => g.chase) ?? groups[0];
      const [a, ...rest] = first.songs;
      const at = c.tc.rates.length > 1 ? ` at ${fpsText(first.rate)}` : '';
      const same = rest.every((s) => s.tcOffset.trim() === a.tcOffset.trim());
      const who = same
        ? `${nameList(first.songs.map((s) => s.name), 3)} ${first.songs.length === 2 ? 'both' : 'all'} start at ${a.tcOffset.trim()}${at}.`
        : `${nameList(first.songs.map((s) => `${s.name} (${s.tcOffset.trim()})`), 3)} start at the same show-clock time${at}.`;
      const effect = first.chase
        ? `FOLLOW only ever starts ${a.name}, the first in the set list${first.songs.every((s) => outReads(c, s)) ? `, and timecode out sends the same clock for ${first.songs.length === 2 ? 'both' : 'all of them'}` : ''}.`
        : `Timecode out sends the same clock for ${first.songs.length === 2 ? 'both' : 'all of them'}, so a follower that picks songs by timecode cannot tell them apart.`;
      const moved = new Map<string, ShowSong>();
      for (const g of groups) for (const s of g.songs.slice(1)) moved.set(s.id, s);
      const others = [...moved.values()].filter((s) => !first.songs.includes(s)).map((s) => s.name);
      const involved = new Set(groups.flatMap((g) => g.songs.map((s) => s.id))).size;
      return {
        severity: groups.some((g) => g.chase) ? 'problem' : 'warning',
        title: groups.length === 1 ? (involved === 2 ? 'Two songs share a TC offset' : `${involved} songs share a TC offset`) : `${involved} songs share TC offsets`,
        detail: `${who} ${effect} Give ${nameList(rest.map((s) => s.name), 3)} ${rest.length === 1 ? 'its own offset' : 'their own offsets'}.${others.length ? ` ${nameList(others, 3)} ${others.length === 1 ? 'shares' : 'share'} a start with another song too.` : ''}`,
        subjects: [...moved.values()].map(offsetSubject),
        fix: setTcOffset(rest[0]),
      };
    },
  },
  {
    // a range ends at the next start (tcFollow.ts:57-58): a song longer than its gap is cut there — a missing song's start
    // cuts it too, and songAtShowTime then skips that song, so FOLLOW finds none and pauses
    id: 'tc-range-overlap', area: 'TIMECODE', title: 'A song runs into the next song\'s TC offset', severity: 'warning',
    reads: ['settings', 'timecode', 'songs'],
    gate: offsetsInUse,
    run: (c) => {
      const hits: { a: ShowSong; b: ShowSong; over: number; chase: boolean }[] = [];
      const seen = new Set<string>();
      for (const rate of rateOrder(c)) {
        const ranges = tcRanges(c.songs.list, rate);
        const frame = 1 / tcFps(rate).fps;
        for (const a of c.songs.present) {
          const r = ranges[a.i];
          // A's clock comes from its offset: FOLLOW's at a chase rate, or timecode out's (not a file's own LTC)
          if (seen.has(a.id) || !r || r.unset || r.dur == null || !readAt(c, a, rate)) continue;
          const over = r.start + r.dur - r.end;
          if (!(over > frame)) continue;
          const b = c.songs.list.find((s) => s.i !== a.i && !ranges[s.i].unset && Math.abs(ranges[s.i].start - r.end) < 1e-6);
          if (!b) continue;
          seen.add(a.id);
          hits.push({ a, b, over, chase: c.tc.chasing && c.tc.chaseRates.includes(rate) });
        }
      }
      if (!hits.length) return null;
      const { a, b, over, chase } = hits[0];
      const effect = !chase
        ? `a follower that picks songs by timecode switches to ${b.name} there, ${span(over)} before ${a.name} ends`
        : b.missing
          ? `${b.name} has no audio (⚠ NO AUDIO), so there FOLLOW finds no song to play and pauses — ${a.name}'s last ${span(over)} never play from timecode`
          : `FOLLOW switches to ${b.name} there, so ${a.name}'s last ${span(over)} never play from timecode`;
      const more = hits.slice(1).map((h) => h.a.name);
      return {
        title: `${a.name} runs into ${b.name}'s TC offset${more.length ? ` (+${more.length} more)` : ''}`,
        detail: `${a.name} lasts ${mss(a.dur ?? 0)}, but ${b.name} starts ${span(over)} before ${a.name} ends on the show clock: ${effect}.${more.length ? ` ${nameList(more, 3)} ${more.length === 1 ? 'runs' : 'run'} into the next offset too.` : ''} Move ${b.name}'s offset later.`,
        subjects: hits.map((h) => songSubject(h.a, setTcOffset(h.b), `${h.a.name} → ${h.b.name}`)),
        fix: setTcOffset(b),
      };
    },
  },
  {
    // an input engine that cannot open (engineStatus ERROR, timecode.ts:166), an MTC input missing, an LTC channel the capture lacks; or FOLLOW with no input on
    id: 'tc-in-not-working', area: 'TIMECODE', title: 'Timecode in is not working', severity: 'problem',
    reads: ['settings', 'timecode', 'songs'], needs: ['mtcPorts'], graceMs: 10000, live: true,
    gate: (c) => c.native && (c.tc.engines.some((en) => en.on && en.input) || !!c.S.tcAutoPlay || c.tc.engines.some((en) => en.follow && en.input)),
    run: (c) => {
      const { S, tc } = c;
      const ports = c.needs.mtcPorts;
      const on = tc.engines.filter((en) => en.on && en.input);
      if (!on.length) {
        const followOff = tc.engines.filter((en) => en.follow && en.input && !en.on);
        if (!S.tcAutoPlay && !followOff.length) return null;
        const ranges = tcRanges(c.songs.list, S.fps);
        const why = S.tcAutoPlay ? 'Auto-play from timecode is on' : `${engNames(followOff.map((en) => en.i))} ${followOff.length === 1 ? 'has FOLLOW on but is' : 'have FOLLOW on but are'} switched off`;
        return {
          reason: 'none-on', severity: c.songs.present.some((s) => !ranges[s.i]?.unset) ? 'problem' : 'warning',
          title: 'No timecode input engine is switched on',
          detail: `${why}, and no timecode input engine is switched on, so no song starts from timecode.`,
          subjects: followOff.map((en) => engineSubject(en)), fix: OPEN_TIMECODE,
        };
      }
      const fails: { en: ShowEngine; why: 'a' | 'b' | 'c'; text: string }[] = [];
      let unknown = false;
      for (const en of on) {
        const kind = isMtc(en) ? 'MTC' : isLtc(en) ? 'LTC' : en.src === 'Art-Net' ? 'Art-Net' : 'the DJ network';
        const input = isMtc(en) ? 'MIDI input' : isLtc(en) ? 'audio input' : 'network port';
        if (en.native?.sourceState === 'error') {
          fails.push({ en, why: 'a', text: `${ENG(en.i)} (${kind}) could not open its ${input} — another program may hold it — so it reads no clock${en.chases ? ', and FOLLOW starts nothing' : ''}.` });
          continue;
        }
        if (isMtc(en)) {
          const none = !S.mtcIn || S.mtcIn === 'None';
          if (none || (ports && !ports.inputs.includes(S.mtcIn))) {
            fails.push({ en, why: 'b', text: `${ENG(en.i)} reads MTC, but ${none ? 'no MTC input port is chosen' : `${S.mtcIn} is not connected`}, so it reads no clock.` });
            continue;
          }
          if (!ports) unknown = true;
        }
        // the capture being off is live-capture-needed's
        if (isLtc(en) && tc.ltc.captureActive && /LTC channel is off|is beyond the capture/.test(en.native?.error || tc.ltc.message)) {
          fails.push({ en, why: 'c', text: `${ENG(en.i)} reads LTC on a channel the capture does not have, so it reads no clock.` });
        }
      }
      if (!fails.length) return unknown ? skip('the MIDI port list did not answer in time — CHECK NOW again') : null;
      const fixFor = (why: 'a' | 'b' | 'c', en: ShowEngine): ShowFix => (why === 'a' ? { ...OPEN_TIMECODE, help: `Open the TIMECODE panel, where ${ENG(en.i)}'s source, rate and FOLLOW chip are.` }
        : why === 'b' ? tcSettings('the MTC input') : tcSettings('the LTC input channel'));
      return {
        reason: fails.map((f) => `${f.why}${f.en.i}`).join(','),
        severity: fails.some((f) => f.en.chases) ? 'problem' : 'warning',
        title: `Timecode in on ${engNames(fails.map((f) => f.en.i))} is not working`,
        detail: fails.map((f) => f.text).join(' '),
        subjects: fails.map((f) => engineSubject(f.en, fixFor(f.why, f.en))),
        fix: fails[0].why === 'a' ? OPEN_TIMECODE : fixFor(fails[0].why, fails[0].en),
      };
    },
  },
  {
    // a weak or noisy feed (TimecodeEngineManager.cpp:145, :171) and the rate note (:176-178), which nothing shows today.
    // "signal on channel N but no LTC frames yet" is no weak feed: no frame has come at all — the house clock has not
    // rolled, or the channel carries something else — and its level may be any (tc-follow-waiting says FOLLOW waits)
    id: 'tc-in-ltc-unreliable', area: 'TIMECODE', title: 'Incoming LTC is not reliable', severity: 'warning',
    reads: ['timecode'], graceMs: 10000, live: true,
    gate: (c) => c.native && c.tc.engines.some((en) => en.on && isLtc(en)) && c.tc.ltc.captureActive,
    run: (c) => {
      const { ltc, engines } = c.tc;
      const ltcEngines = engines.filter((en) => en.on && isLtc(en));
      const weak = (ltc.state === 'online' && ltc.level > 0 && ltc.level < 0.05) || c.tc.ltcFeed === 'unreadable';
      let rate: { x: string; y: string; en: ShowEngine } | null = null;
      for (const en of ltcEngines) {
        const m = RATE_NOTE.exec(en.native?.error ?? '');
        if (m) { rate = { x: m[1], y: m[2], en }; break; }
      }
      if (!rate) { const m = RATE_NOTE.exec(ltc.message); if (m) rate = { x: m[1], y: m[2], en: ltcEngines[0] }; }
      if (!weak && !rate) return null;
      const rateText = rate ? `The incoming LTC runs at ${rate.x}, but ${ENG(rate.en.i)} is set to ${nativeRateText(rate.y)}, so song offsets are read at the wrong rate. Set the engine's rate to match.` : '';
      const fix: ShowFix = { ...OPEN_TIMECODE, help: 'Open the TIMECODE panel: the LTC IN tile shows the input level and the rate it reads at.' };
      if (weak) {
        return {
          reason: rate ? 'weak+rate' : 'weak', title: 'Incoming LTC is too quiet to read', fix,
          subjects: ltcEngines.map((en) => engineSubject(en)),
          detail: `A signal arrives on the LTC input, but StruKture cannot read it reliably (level ${Math.round(ltc.level * 100)} %) — the chase may drop out. Raise the timecode feed into the capture input; aim for 20–50 % on the TIMECODE panel's LTC meter.${rateText ? ` ${rateText}` : ''}`,
        };
      }
      return { reason: 'rate', title: 'Incoming LTC is at another frame rate', detail: rateText, subjects: rate ? [engineSubject(rate.en)] : [], fix };
    },
  },
  {
    // runFollow returns while DECK SYNC drives (timecode.ts:385); two chasing engines both seek the playhead
    id: 'tc-two-clocks', area: 'TIMECODE', title: 'Two clocks drive the playhead', severity: 'warning',
    reads: ['settings', 'timecode'],
    gate: (c) => c.tc.chasing,
    run: (c) => {
      const { tc } = c;
      const many = tc.chasers.length > 1;
      if (!tc.deckFollow && !many) return null;
      const chasers = tc.engines.filter((en) => tc.chasers.includes(en.i));
      const deck = 'DECK SYNC FOLLOW and timecode FOLLOW are both on: while a deck plays, DECK SYNC drives and timecode FOLLOW does nothing. Keep the one the show runs on.';
      const engs = `${engNames(tc.chasers)} ${tc.chasers.length === 2 ? 'both' : 'all'} chase; two clocks that differ make the playhead jump between them. Keep FOLLOW on one engine${c.S.tcAutoPlay ? ' — Auto-play from timecode makes every switched-on input engine chase' : ''}.`;
      const f: RawFinding = {
        reason: `${tc.deckFollow ? 'deck' : ''}${many ? 'engines' : ''}`,
        detail: tc.deckFollow ? (many ? `${deck} ${engs}` : deck) : engs,
        subjects: many ? chasers.map((en) => engineSubject(en)) : [],
        fix: tc.deckFollow ? OPEN_DECK_SYNC : OPEN_TIMECODE,
      };
      if (tc.deckFollow && many) f.also = OPEN_TIMECODE;
      return f;
    },
  },
  {
    // incomingShowSec: no chasing engine locked or stopped (timecode.ts:398-407) — normal before the house clock rolls
    id: 'tc-follow-waiting', area: 'TIMECODE', title: 'FOLLOW is waiting for timecode', severity: 'info',
    reads: ['timecode'], graceMs: 10000, live: true,
    gate: (c) => c.tc.chasing,
    run: (c) => (c.tc.incomingShowSec !== null ? null : {
      detail: `${c.tc.chaseLine ? `${c.tc.chaseLine}. ` : ''}No incoming clock is locked yet; songs start when it arrives — normal before the house clock rolls.`,
      fix: OPEN_TIMECODE,
    }),
  },
  {
    // the defaults 127.0.0.1:6454 → 6454 loop back (settings.ts:137). MTC out and in on one port loop only on StruKture
    // MTC or a virtual MIDI cable (tc.mtcLoop): a MIDI interface lists its MIDI IN and MIDI OUT jacks by one name, and
    // nothing comes back on those unless they are cabled together — a port of any other name is only a NOTE
    id: 'tc-out-loops-into-own-input', area: 'TIMECODE', title: 'StruKture\'s timecode out comes back into its own timecode input', severity: 'warning',
    reads: ['settings', 'timecode'], needs: ['nets'],
    gate: (c) => c.native && c.tc.gen >= 0 && ((!!c.S.anTcOut && c.tc.engines.some((en) => en.on && en.src === 'Art-Net')) || (c.tc.mtcOn && c.tc.engines.some((en) => en.on && isMtc(en)))),
    run: (c) => {
      const { S, tc } = c;
      const loops: { kind: 'artnet' | 'mtc'; engines: ShowEngine[]; text: string }[] = [];
      let unknown = false;
      const artIn = tc.engines.filter((en) => en.on && en.src === 'Art-Net');
      if (S.anTcOut && artIn.length && hostProblem(S.anHost) === '' && (Number(S.anPort) || 6454) === (Number(S.anIn) || 6454)) {
        const self = reachesSelf(c, S.anHost);
        if (self === null) unknown = true;
        else if (self) loops.push({ kind: 'artnet', engines: artIn, text: `the Art-Net timecode StruKture itself sends (out to ${S.anHost.trim()}:${Number(S.anPort) || 6454}, in on ${Number(S.anIn) || 6454})` });
      }
      const mtcEngines = tc.engines.filter((en) => en.on && isMtc(en));
      const mtc = tc.mtcLoop && mtcEngines.length ? tc.mtcLoop : null;
      if (mtc && mtc.kind !== 'unknown') {
        loops.push({ kind: 'mtc', engines: mtcEngines, text: `the MTC StruKture itself sends (MTC output and MTC input are both ${mtc.port})` });
      }
      // one name, no driver it can be told by: a MIDI interface (fine) or a renamed virtual port (a loop)
      const maybe = mtc?.kind === 'unknown' ? mtc.port : '';
      const maybeText = (who: string) => `MTC output and MTC input are both ${maybe}. On a MIDI interface that is normal — its MIDI OUT and MIDI IN are separate jacks, and nothing comes back unless they are cabled together. If ${maybe} is a virtual MIDI port (a renamed loopMIDI port, say), ${who} the MTC StruKture itself sends: then give the output and the input different ports.`;
      const mtcWho = `${engNames(mtcEngines.map((en) => en.i))} ${mtcEngines.length === 1 ? 'reads' : 'read'}`;
      if (!loops.length) {
        if (unknown) return skip('this computer\'s network adapters did not answer in time — CHECK NOW again');
        if (!maybe) return null;
        return {
          severity: 'info', reason: 'mtc-name', title: 'MTC output and MTC input share one port name',
          detail: maybeText(mtcWho),
          subjects: mtcEngines.map((en) => engineSubject(en)),
          fix: tcSettings('the MTC output and input', true),
          also: OPEN_TIMECODE,
        };
      }
      const engines = loops.flatMap((l) => l.engines);
      const reads = loops.map((l) => `${engNames(l.engines.map((en) => en.i))} ${l.engines.length === 1 ? 'reads' : 'read'} ${l.text}`).join(', and ');
      const where = loops.length > 1 ? 'the timecode outputs and inputs' : loops[0].kind === 'mtc' ? 'the MTC output and input' : 'Art-Net timecode out and the Art-Net input port';
      return {
        reason: loops.map((l) => l.kind).join(','),
        severity: engines.some((en) => en.chases) ? 'problem' : 'warning',
        detail: `${reads}. A chasing engine then follows its own clock, and a house clock on the same port arrives mixed with it. Move the output or the input to another port or address — or switch the input engine off.${maybe ? ` ${maybeText(mtcWho)}` : ''}`,
        subjects: engines.map((en) => engineSubject(en)),
        fix: tcSettings(where, true),
        also: OPEN_TIMECODE,
      };
    },
  },
  {
    // the TIMECODE OUT dots' IN SYNC (tcHealth.ts tcHealthSummary) [0.40.0]: StruKture's side only (X30); the dead-output
    // checks above say why nothing goes out on THEIR output, so this one leaves only that output to them (refine)
    id: 'tc-out-in-sync', area: 'TIMECODE', title: 'Timecode out is not in sync with the music', severity: 'problem',
    reads: ['timecode', 'transport'], live: true, graceMs: 0,
    gate: (c) => c.tc.health.some((o) => o.on && !o.hidden) && !backupStandsDown(c),
    run: (c) => outInSync(c.tc.health, new Set()),
    // carried (minimised): on the outputs it was found on, so an output another check reports now stands down from it
    // (every one reported elsewhere: the carried finding is kept as it was — showCheck.ts)
    refine: (c, found, carried) => (!carried ? outInSync(c.tc.health, found) : Array.isArray(carried.basis) ? outInSync(carried.basis as ShowTcOut[], found) : carried),
  },
  {
    // DECK SYNC drives the transport off ×1.00 (X32): PITCH on — the Generator's outputs step to catch up; PITCH off —
    // DECK SYNC re-seeks the ×1.00 music onto the deck and every output jumps. Gated on "could apply" (X11)
    id: 'tc-out-deck-pitch', area: 'TIMECODE', title: 'DECK SYNC plays the music off ×1.00 — timecode out steps to catch up', severity: 'warning',
    reads: ['transport', 'timecode', 'settings'], graceMs: 10000,
    gate: (c) => c.native && c.ds.on && c.ds.follow && c.tc.tcOutAny,
    run: (c) => {
      if (!c.transport.deckSyncEngaged) return null;
      const p = c.transport.followPitchPercent;
      if (p == null || Math.abs(p) < 0.05) return null;
      const r = c.transport.rate;
      const outs = c.tc.genOut ? generatorOutputs(c) : [];
      const one = outs.length === 1;
      const signed = `${p > 0 ? '+' : ''}${p.toFixed(2)}`;
      if (c.ds.pitch) {
        // the page's LTC carries the pitch smoothly: only the Generator's outputs step
        if (Math.abs(r - 1) < 0.0005 || !outs.length) return null;
        return {
          reason: 'pitch',
          detail: `DECK SYNC follows the DJ's pitch (${signed} %), so the music plays at ×${fmtRate(r)}. ${nameList(outs, 3)} ${one ? 'runs' : 'run'} at ×1.00 on the Generator and ${one ? 'jumps' : 'jump'} about every ${tcStepEverySec(r)} s to catch up, so lighting and video that follow ${one ? 'it' : 'them'} skip.${!c.tc.nltc ? ' LTC from this page follows the pitch smoothly — give a follower that can read LTC the LTC instead.' : ''} The steps are the price of MTC and Art-Net timecode while the DJ rides the pitch.`,
          fix: OPEN_TIMECODE_DOTS,
        };
      }
      if (Math.abs(r - 1) >= 0.0005) {
        return {
          reason: 'tempo', title: 'TEMPO is off ×1.00 while DECK SYNC drives — timecode out steps to catch up',
          detail: `TEMPO is at ×${fmtRate(r)} while DECK SYNC drives with PITCH off: the music drifts off the deck and DECK SYNC seeks it back${outs.length ? `, and ${nameList(outs, 3)} ${one ? 'runs' : 'run'} at ×1.00 and ${one ? 'jumps' : 'jump'} about every ${tcStepEverySec(r)} s to catch up` : ''}. Set TEMPO back to ×1.00.`,
          fix: TEMPO_UNITY,
        };
      }
      const pageLtc = !!c.S.tcOutOn && !c.tc.nltc;
      const all = [...generatorOutputs(c), ...(pageLtc ? ['LTC'] : [])];
      return {
        reason: 'reseek', title: 'DECK SYNC keeps seeking the music back onto the deck — every output jumps',
        detail: `The DJ's deck plays at ${signed} % but PITCH is off, so the music plays at ×1.00, drifts off the deck and DECK SYNC seeks it back about every ${deckReseekEverySec(p)} s — every output jumps with it: ${all.length ? `${nameList(all, 3)}, ` : ''}ROUTING and the apps that follow StruKture. Switch PITCH on in DECK SYNC: the music then follows the deck's speed${pageLtc ? ', and the LTC from this page with it, smoothly' : ''}${outs.length ? `; ${nameList(outs, 3)} still ${one ? 'steps' : 'step'} to catch up, about every ${tcStepEverySec(1 + p / 100)} s` : ''}.`,
        fix: { ...OPEN_DECK_SYNC, help: 'Open DECK SYNC, where PITCH sets whether the music follows the DJ\'s pitch fader.' },
      };
    },
  },
];
