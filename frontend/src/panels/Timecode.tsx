/**
 * TIMECODE [0.59.0] — every timecode stream as a tile: the show clock, LTC / MTC / Art-Net timecode going out, and each
 * input in use. A tile shows the timecode running, its state, where it goes (or comes from) and its own switch; a click
 * opens that stream's part of Settings › TIMECODE under the tiles (the same rows, shown in both places).
 *
 * Underneath nothing moved: the eight engine slots, the native manager and Settings › TIMECODE are as they were. The
 * panel no longer shows the slots as rows — the first switched-on Generator is the SHOW CLOCK tile, an input slot shows
 * only while it is switched on (+ ADD INPUT switches one on, ✕ switches it off), and switching an output on makes sure the
 * show clock runs (ensureShowClock), so "no Generator switched on" is one button here instead of a row to find.
 *
 * With a LightAct row on for this computer (Settings › TRANSPORT) a LIGHTACT tile shows LightAct's own time, read over its API.
 */
import { useEffect, useRef, useState } from 'react';
import { addInputEngine, engineStatus, ensureShowClock, inputTiles, isBeta, lastGeneratorSample, lastMtcOut, mtcOutName, noteMtcOutOff, openTcSetupGuide, outClockText, outputEngineIndex, OWN_MTC_PORT, removeInputEngine, TC_INPUT_SRCS, TC_RATE_OPTS, tcSrcName, updateEngine, useTimecode, type TcEngine } from '@/engine/timecode';
import { ltcHeardWarning, nativeLtcHeardWarning, settingsRows, tcSettingsSection, useSettings, type SettingsRow, type TcSection } from '@/settings/settings';
import { Row as SettingsRowView } from '@/settings/SettingsOverlay';
import { refreshDevices, useDevices } from '@/settings/devices';
import { now, timecodeOutputState, useTransport } from '@/engine/clock';
import { nativeLtcLive, nativeLtcMode, useNativeLtc } from '@/engine/nativeLtc';
import { ltcLine, useLtcStatus } from '@/engine/ltcStatus';
import { normalizeSink, useAudioOutput } from '@/engine/audioOutput';
import { LtcMeter } from './LtcMeter';
import { registerReadout, registerRef } from '@/engine/tick';
import { useCommitFrame } from '@/shell/commitFrame';
import { useMidi } from '@/engine/midi';
import { useApp } from '@/store/app';
import { useTcHealth, type TcOutId } from '@/engine/tcHealth';
import { smpte } from '@/time/smpte';
import { lightactRowHere, timeDifference, timelineTime, useLightactTime } from '@/engine/lightactApiClock';
import { useLightactApi } from '@/engine/lightactApiStore';
import { lockWords, ownTimeHelp, useSyncLock } from '@/engine/lightactSync';
import { Readout } from '@/shell/Readout';
import { sendsOverApi } from '@/settings/transportPresets';

/**
 * The generator readout the frame loop writes, handed over by one ref callback made once: an inline `(el) => registerRef(…)`
 * is a new function every render, so React detaches it (null) and attaches the new one, and every registerRef marks every
 * canvas of the app dirty. This caption re-renders with the workspace, so a panel dragged over it repainted the whole app
 * on every move (~2 s a frame with a 200k-key KEYFRAMES lane on screen).
 */
const refTcGen = (el: HTMLElement | null) => registerRef('tc_gen', el);

export function TimecodeCaption() {
  // The workspace re-renders this caption; every such commit used to give the whole app a frame, and other drawers may have
  // relied on it, so a commit still asks for it — but for those whose only news is the drop hint of a panel being dragged
  // (read by the workspace's overlay DOM alone, no drawer; set by dragover / dragleave, which seek nothing; a drop that
  // docks or floats the panel changes the dock too: frame kept). These are the workspace's own inputs, so reading them
  // adds no render; a commit the App re-rendered re-renders the transport bar too, which gives that frame itself.
  const inputs = [useApp((s) => s.dock), useApp((s) => s.preset), useMidi((s) => s.status)];
  // (useCommitFrame: such a commit gets its frame when the next tick finds the paused spectrum and LYRICS showing another
  // time than the playhead's — after a paused seek or scrub, which mark nothing dirty)
  useCommitFrame(inputs, [useApp((s) => s.dropHint)]);
  return <span ref={refTcGen} style={{ fontFamily: '"Red Hat Mono",monospace', fontSize: 10, color: '#6ee7b7' }}>00:00:00:00</span>;
}

const NO_TC = '--:--:--:--';

/** the show clock as the transport's SMPTE readout shows it: the playhead plus the song's TC offset */
const readShowClock = (): string => {
  const a = useApp.getState();
  return smpte(now(), useSettings.getState().set.fps, a.songs[a.activeSong]?.tcOffset);
};

/** what the page's LTC carries: the music as heard plus the Timecode lead and the song's TC offset */
const readOutClock = (): string => outClockText();

/**
 * What the sending Generator carries (MTC, Art-Net timecode, a Mac's LTC): its own reading from the last poll, run on
 * to now while it runs — so the digits run smoothly yet stand still when the Generator does. A reading older than a
 * second is shown as it was (the bridge is not answering: nothing is made up). No reading yet (the browser, or no
 * Generator): the clock the outputs would carry.
 */
const readGenClock = (): string => {
  const g = lastGeneratorSample();
  if (!g) return outClockText();
  const age = (performance.now() - (g.t0 + g.t1) / 2) / 1000;
  return smpte(g.running && age >= 0 && age < 1 ? g.currentSec + age : g.currentSec, useSettings.getState().set.fps);
};

/**
 * Digits that run with a clock: the app's frame loop asks `read` every frame and writes the element when the text
 * changed (tick.ts registerReadout) — never a render, never a second animation loop, and nothing marked dirty.
 */
function RunningDigits({ read }: { read: () => string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    registerReadout(el, read);
    return () => registerReadout(el, null);
  }, [read]);
  return <div ref={ref} className="tc-digits">{read()}</div>;
}

type TileState = 'off' | 'armed' | 'live' | 'bad';
type OpenId = 'clock' | TcOutId | `in${number}`;

/** IN SYNC and 100 % SPEED of one output [0.40.0]: re-renders on its own reading (useTcHealth.rev), never the panel. */
function TcDots({ id }: { id: TcOutId }) {
  useTcHealth((s) => s.rev);
  const h = useTcHealth.getState().outputs[id];
  if (!h || h.hidden) return null;
  return (
    <span className="tc-dots">
      <span className={`tc-dot ${h.sync.state}`} data-help-title={`${h.name} · IN SYNC`} data-help={h.sync.help} aria-label={`${h.name} in sync: ${h.sync.label}`} />
      <span className={`tc-dot ${h.speed.state}`} data-help-title={`${h.name} · 100 % SPEED`} data-help={h.speed.help} aria-label={`${h.name} 100 % speed: ${h.speed.label}`} />
    </span>
  );
}

const OPEN_HELP = 'Click the tile to open its settings under the tiles — the same rows as Settings › TIMECODE; click it again to close them.';

/** SHOW CLOCK: the clock every output sends — the first switched-on Generator. */
function ClockTile({ open, onOpen }: { open: boolean; onOpen: () => void }) {
  const engines = useTimecode((s) => s.engines);
  const playing = useTransport((s) => s.playing);
  const fps = useSettings((s) => s.set.fps);
  const song = useApp((s) => s.songs[s.activeSong]);
  const sender = outputEngineIndex(engines);
  const on = sender >= 0;
  const state: TileState = !on ? 'off' : playing ? 'live' : 'armed';
  return (
    <div className={`tc-tile tck-clock tcs-${state}${open ? ' tc-open' : ''}`} onClick={onOpen} data-help-title="SHOW CLOCK"
      data-help={on
        ? `The show clock: the song position plus the song's TC offset (set list ⋯ › Set TC offset) at ${fps} — what the transport's SMPTE readout shows, and what LTC, MTC and Art-Net timecode send (lined up with the music as heard). It runs with the transport on ENG ${sender + 1}. ${OPEN_HELP}`
        : 'The show clock is switched off (no Generator engine is on), so MTC and Art-Net timecode send nothing. SWITCH ON brings it back.'}>
      <div className="tc-tile-hd">
        <span className="tc-tile-name">SHOW CLOCK</span>
        <span className={`tc-chip tcs-${state}`}>{!on ? 'OFF' : playing ? 'RUNNING' : 'STOPPED'}</span>
        <span className="tc-fill" />
        <span className="tc-tag">{fps}</span>
      </div>
      <RunningDigits read={readShowClock} />
      {on
        ? <div className={`tc-where${song && !song.filler && !song.tcOffset ? ' tc-warn' : ''}`}>{!song ? 'no song loaded' : song.filler ? `${song.name} · a filler holds the song's frame` : song.tcOffset ? `${song.name} · starts at ${song.tcOffset}` : `${song.name} · no TC offset — starts at 00:00:00:00`}</div>
        : (
          <div className="tc-tile-row">
            <div className="cbtn cyan" data-help-title="Switch the show clock on" data-help="Switch a Generator engine on: timecode out then sends the show clock again. A Generator that is switched off comes back on; otherwise the first free engine becomes one."
              onClick={(e) => { e.stopPropagation(); ensureShowClock(); }}>SWITCH ON</div>
            <span className="tc-where tc-warn">timecode out sends nothing</span>
          </div>
        )}
    </div>
  );
}

/** LTC OUT · MTC OUT · ART-NET OUT: what StruKture sends on one output, and its switch. */
function OutTile({ id, open, onOpen, setOpen }: { id: TcOutId; open: boolean; onOpen: () => void; setOpen: (open: boolean) => void }) {
  const engines = useTimecode((s) => s.engines);
  useTimecode((s) => s.rev);
  const S = useSettings((s) => s.set);
  const playing = useTransport((s) => s.playing);
  useNativeLtc((s) => s.rev);
  useAudioOutput((s) => s.rev);
  const update = useSettings.getState().update;
  const out = useTimecode.getState().out;
  const sender = outputEngineIndex(engines);
  const native = nativeLtcMode();
  const hold = S.tcHold !== false;

  let name: string, on: boolean, live: boolean, err = '', where: string, warn = '', help: string, read = readGenClock, needsClock = true;
  let toggle: () => void;
  if (id === 'ltc') {
    name = 'LTC OUT';
    on = !!S.tcOutOn;
    needsClock = native;
    read = native ? readGenClock : readOutClock;
    const ts = timecodeOutputState();
    // a Mac: StruKture's audio engine plays the LTC (nativeLtc.ts), the page's branch stays off
    live = native ? on && sender >= 0 && nativeLtcLive(playing, hold) : !!ts.generator || ts.holding || (on && playing && ts.mode === 'file' && ts.hasTc);
    err = !on ? '' : native ? (useNativeLtc.getState().status?.state === 'error' ? useNativeLtc.getState().status!.error || 'the device did not open' : '') : useAudioOutput.getState().tcError || ts.error;
    const dev = native ? S.tcOutNative || 'Default output' : useAudioOutput.getState().devices.find((d) => d.id === normalizeSink(S.tcOutDev))?.name || 'System default output';
    where = `${dev}${S.tcOutCh && S.tcOutCh !== 'both' ? ` · CH ${S.tcOutCh}` : ''} · ${S.tcOutLevelDb ?? -10} dBFS`;
    warn = (native ? nativeLtcHeardWarning(S) : ltcHeardWarning(S)) ? 'LTC shares the music\'s output — you will hear it' : '';
    help = on
      ? (native ? `LTC from StruKture's audio engine, generated from the show clock, to ${S.tcOutNative || 'the default output'}.` : `LTC on an audio output (${S.tcOutSource === 'generate' ? 'generated from the show clock' : S.tcOutSource === 'file' ? 'the file\'s timecode side' : 'the file\'s side when it has one, generated otherwise'}).`)
      : 'LTC out is off: timecode as audio, for an LTC input (LightAct: Devices › Audio Input › Parse LTC).';
    toggle = () => { update('tcOutOn', !on, 'LTC out'); if (!on && native) ensureShowClock(); };
  } else if (id === 'mtc') {
    name = 'MTC OUT';
    on = !!S.mtcOut && S.mtcOut !== 'None';
    live = on && out?.mtc?.state === 'online';
    err = on ? out?.mtc?.lastError || '' : '';
    where = on ? mtcOutName(S.mtcOut) : 'no MIDI output picked';
    help = on ? `MTC (MIDI timecode) to ${mtcOutName(S.mtcOut)}.` : 'MTC out is off: MIDI timecode, for a MIDI input (LightAct: Devices › MIDI Receiver). Switching it on sends to the port it used last, or StruKture MTC.';
    toggle = () => {
      if (on) { noteMtcOutOff(S.mtcOut); update('mtcOut', 'None', 'MTC output'); return; }
      update('mtcOut', lastMtcOut() || OWN_MTC_PORT, 'MTC output');
      ensureShowClock();
      setOpen(true); // the port is the one thing to check
    };
  } else {
    name = 'ART-NET OUT';
    on = !!S.anTcOut;
    live = on && out?.artnet?.state === 'online';
    err = on ? out?.artnet?.lastError || (!S.anHost ? 'no host to send to' : '') : '';
    where = `${S.anHost || '(no host)'}:${S.anPort || '6454'}`;
    help = on ? `Art-Net timecode (ArtTimeCode, one packet a frame) to ${where}.` : 'Art-Net timecode out is off: timecode over the network, nothing to install (LightAct: Tools › DMX In › Art-Net).';
    toggle = () => { update('anTcOut', !on, 'Art-Net timecode out'); if (!on) { ensureShowClock(); if (!S.anHost) setOpen(true); } };
  }
  const noClock = on && needsClock && sender < 0;
  const state: TileState = !on ? 'off' : err ? 'bad' : noClock ? 'armed' : live ? 'live' : 'armed';
  const chip = !on ? 'OFF' : err ? 'ERROR' : noClock ? 'NO CLOCK' : live ? 'ON' : 'ARMED';
  const chipHelp = !on ? help
    : err ? `${help} ⚠ ${err}.`
    : noClock ? `${help} The show clock is off, so nothing is sent — SWITCH ON on the SHOW CLOCK tile.`
    : live ? `${help} Sending now${playing ? '' : ' — HOLD repeats the frame the playhead stands on'}.`
    : `${help} Armed: it sends on play${hold ? '' : ' (SILENT while the transport stands)'}.`;
  return (
    <div className={`tc-tile tck-${id} tcs-${state}${open ? ' tc-open' : ''}`} onClick={onOpen} data-help-title={name} data-help={`${chipHelp} ${OPEN_HELP}`}>
      <div className="tc-tile-hd">
        <span className="tc-tile-name">{name}</span>
        <span className={`tc-chip tcs-${state}`}>{chip}</span>
        <TcDots id={id} />
        <span className="tc-fill" />
        <div className={`mini-toggle${on ? ' on' : ''}`} role="switch" aria-checked={on} aria-label={`${name} on / off`} data-help-title={`${name} on / off`}
          data-help={on ? `Switch ${name} off: it stops sending. Its device and settings stay.` : `Switch ${name} on${needsClock ? ' — the show clock is switched on with it when it is off' : ''}. ${help}`}
          onClick={(e) => { e.stopPropagation(); toggle(); }}><div /></div>
      </div>
      {on ? <RunningDigits read={read} /> : <div className="tc-digits">{NO_TC}</div>}
      <div className={`tc-where${err || warn ? ' tc-warn' : ''}`} title={err || warn || where}>{err ? `⚠ ${err}` : warn ? `⚠ ${warn}` : where}</div>
    </div>
  );
}

/** LIGHTACT: where the song's timeline stands by LightAct's own clock, and how far that is from StruKture. To look at only. */
function LightactTile() {
  const app = lightactRowHere(useSettings((s) => s.set.transportApps) ?? []);
  const { song, timeline, state: runs } = useLightactTime(app);
  const link = useLightactApi();
  const fps = useSettings((s) => s.set.fps);
  const lock = useSyncLock((s) => (app && s.rows[app.id]) || null);
  const up = link.state === 'connected';
  // (a show over OSC or timecode does without the API: nothing is wrong when it is not there)
  if (!app || link.state === 'off' || (!up && !sendsOverApi(app))) return null;
  const lost = up && !link.stalled && lock?.phase === 'lost';
  const state: TileState = link.state === 'down' || lost ? 'bad' : timeline && runs === 'playing' && !link.stalled ? 'live' : 'armed';
  const chip = link.state === 'down' ? 'NOT CONNECTED' : !up ? 'CONNECTING' : link.stalled ? 'NOT ANSWERING' : !timeline ? 'NO TIMELINE' : lost ? 'OUT OF STEP' : (runs || '…').toUpperCase();
  return (
    <div className={`tc-tile tck-la tcs-${state}`} data-help-title="LIGHTACT"
      onClick={() => { const a = useApp.getState(); a.setSettingsTab('transport'); a.openSettings(true); }}
      data-help={`LightAct's own time: where the song's timeline stands by LightAct's clock, counted like the SHOW CLOCK, and how far it is from StruKture. ${ownTimeHelp(app)} Click the tile for Settings › TRANSPORT, where LightAct's row is.`}>
      <div className="tc-tile-hd">
        <span className="tc-tile-name">LIGHTACT</span>
        <span className={`tc-chip tcs-${state}`}>{chip}</span>
      </div>
      <Readout className="tc-digits" read={() => { const t = timeline && timelineTime(timeline.id); return t ? smpte(t.time, fps, song?.tcOffset) : NO_TC; }} />
      <div className="tc-where">
        {!up ? 'its API does not answer' : !link.project ? 'no project open in LightAct' : !song ? 'no song loaded'
          : !timeline ? `${song.name} has no ${song.filler ? '' : 'sure '}timeline in ${link.project.name || 'the open project'}`
          : <>{timeline.name}{!song.filler && <>{' · '}{lock ? lockWords(app.id) : <Readout read={() => timeDifference(timeline.id, song.id)} />}</>}</>}
      </div>
    </div>
  );
}

const IN_NAME: Record<string, string> = {
  'LTC (audio in)': 'LTC IN', 'MTC (MIDI device)': 'MTC IN', 'Art-Net': 'ART-NET IN', 'Pro DJ Link': 'PRO DJ LINK', 'StageLinQ': 'STAGELINQ', 'External CHOP': 'EXT FEED',
};
/** what an input reads, for its tile and for + ADD INPUT */
const IN_DOES: Record<string, string> = {
  'LTC (audio in)': 'LTC decoded from the REALTIME capture (Settings › AUDIO picks the device), starting the capture when it is not running',
  'MTC (MIDI device)': 'MTC from the MTC input picked in Settings › TIMECODE',
  'Art-Net': 'Art-Net timecode on the input port set in Settings › TIMECODE',
  'Pro DJ Link': 'one player\'s playhead over Pro DJ Link (CDJ-3000s to the millisecond, older players on rekordbox\'s beat grid), on the connection DECK SYNC › NETWORK sets up — BETA. To make the set list follow the decks, use the DECK SYNC panel',
  'StageLinQ': 'a deck position from StageLinQ BeatInfo — BETA',
  'External CHOP': 'nothing natively — a placeholder from older projects; remove it',
};
const IN_SECTIONS: Record<string, TcSection[]> = {
  'LTC (audio in)': ['ltcIn', 'follow'], 'MTC (MIDI device)': ['mtcIn', 'follow'], 'Art-Net': ['artnetIn', 'follow'],
};

/** One input in use: the incoming timecode, its lock, FOLLOW, the rate it is expected at, and ✕ to remove it. */
function InTile({ en, i, open, onOpen }: { en: TcEngine; i: number; open: boolean; onOpen: () => void }) {
  useTimecode((s) => s.rev);
  const autoPlay = useSettings((s) => s.set.tcAutoPlay);
  const S = useSettings((s) => s.set);
  const ltc = useLtcStatus((s) => s.ltc);
  const n = useTimecode.getState().native[i] ?? null;
  const src = tcSrcName(en.src);
  const name = IN_NAME[src] ?? src.toUpperCase();
  const { status: raw, stFg } = engineStatus(en, n);
  // the browser's status model (v0.2 · ARMED, v0.3 · SCAN) reads as what it means: waiting for timecode
  const status = /^v0\./.test(raw) ? 'WAITING' : raw;
  const locked = !!n?.inputLocked;
  const state: TileState = locked ? 'live' : n?.sourceState === 'error' ? 'bad' : 'armed';
  const chases = src !== 'External CHOP';
  const follow = !!en.follow || !!autoPlay;
  const isLtc = src === 'LTC (audio in)';
  const where = isLtc ? ltcLine(ltc).text.replace(/^LTC · /, '')
    : src === 'MTC (MIDI device)' ? `${!S.mtcIn || S.mtcIn === 'None' ? 'no MTC input picked' : S.mtcIn}${!locked && n?.error ? ` · ${n.error}` : ''}`
    : src === 'Art-Net' ? `port ${S.anIn || '6454'}${!locked && n?.error ? ` · ${n.error}` : ''}`
    : !locked && n?.error ? n.error : IN_DOES[src]?.split(' — ')[0] ?? '';
  return (
    <div className={`tc-tile tck-in tcs-${state}${open ? ' tc-open' : ''}`} onClick={onOpen} data-help-title={`${name} · ENG ${i + 1}`}
      data-help={`ENG ${i + 1} reads ${IN_DOES[src] ?? 'its source'}. ${status === 'LOCKED' ? 'It is locked on the incoming timecode.' : `Now: ${status}.`}${chases ? ' With FOLLOW (or Auto-play) the transport chases it.' : ''} ${OPEN_HELP}`}>
      <div className="tc-tile-hd">
        <span className="tc-tile-name">{name}</span>
        <span className="tc-chip" style={{ color: stFg, borderColor: stFg }}>{status}</span>
        <span className="tc-fill" />
        <div className="tc-x" role="button" aria-label={`Remove ${name}`} data-help-title={`Remove ${name}`}
          data-help={`Switch ENG ${i + 1} off and take this tile away: StruKture stops reading ${src}${follow && chases ? ' and stops chasing it' : ''}. Its frame rate is kept for the next time — + ADD INPUT brings it back.`}
          onClick={(e) => { e.stopPropagation(); removeInputEngine(i); }}>✕</div>
      </div>
      <div className="tc-digits">{n?.timecode || NO_TC}</div>
      <div className="tc-where" style={isLtc ? { color: ltcLine(ltc).fg } : undefined} title={where}>{where}</div>
      {isLtc && <LtcMeter compact />}
      <div className="tc-tile-row" onClick={(e) => e.stopPropagation()}>
        {chases && (
          <div className={`tc-follow${follow ? ' on' : ''}`} data-help-title={autoPlay ? 'AUTO' : 'FOLLOW'}
            data-help={autoPlay ? 'Auto-play is on (Settings › TIMECODE): every input chases the incoming timecode. Switch Auto-play off there to choose per input with FOLLOW.' : 'FOLLOW: StruKture\'s transport chases this incoming timecode — the song whose TC offset range covers it is activated and kept on the incoming time, and the apps in Settings › TRANSPORT follow along.'}
            onClick={() => updateEngine(i, { follow: !en.follow })}>{autoPlay ? 'AUTO' : 'FOLLOW'}</div>
        )}
        <select className="tc-rate" aria-label={`${name} frame rate`} value={en.rate} data-help-title={`${name} frame rate`}
          data-help="The frame rate this input is expected at. LTC follows the measured rate once it is locked; MTC and Art-Net name their own rate."
          onChange={(e) => updateEngine(i, { rate: e.target.value })}>
          {TC_RATE_OPTS.map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
        <span className="tc-tag">ENG {i + 1}{n?.rate && locked ? ` · reads ${n.rate}` : ''}</span>
      </div>
    </div>
  );
}

/** + ADD INPUT: the sources not in use yet, each once. */
function AddInputTile({ onAdded, empty }: { onAdded: (i: number) => void; empty: boolean }) {
  const engines = useTimecode((s) => s.engines);
  const [picking, setPicking] = useState(false);
  const used = new Set(inputTiles(engines).map(({ en }) => tcSrcName(en.src)));
  const free = TC_INPUT_SRCS.filter((s) => !used.has(s));
  if (!free.length) return null;
  if (!picking) {
    return (
      <div className="tc-tile tck-add" data-help-title="Add an input" data-help="Read another clock: LTC from an audio input, MTC, Art-Net timecode, or a DJ player's playhead. The input shows as a tile with the incoming timecode; FOLLOW on it makes the transport chase it."
        onClick={() => setPicking(true)}>
        <span className="tc-add-plus">+ ADD INPUT</span>
        {empty && <span className="tc-where">no input — StruKture runs on its own clock</span>}
      </div>
    );
  }
  return (
    <div className="tc-tile tck-add tc-picking">
      {free.map((src) => (
        <div key={src} className="tc-add-item" data-help-title={`Add ${src}`} data-help={`Add an input that reads ${IN_DOES[src]}.`}
          onClick={() => { setPicking(false); const i = addInputEngine(src); if (i >= 0) onAdded(i); }}>
          {src}{isBeta(src) && <span className="tc-tag">BETA</span>}
        </div>
      ))}
      <div className="tc-add-item tc-cancel" data-help-title="Cancel" data-help="Close this list without adding an input." onClick={() => setPicking(false)}>CANCEL</div>
    </div>
  );
}

const OUT_DRAWER: Record<'clock' | TcOutId, { title: string; omit: (r: SettingsRow) => boolean }> = {
  // the panel's own SETUP GUIDE… button stands for the action; each output's switch is on its tile
  clock: { title: 'SHOW CLOCK — every output sends it', omit: (r) => r.kind === 'action' && r.label.includes('STEP-BY-STEP') },
  ltc: { title: 'LTC OUT — audio', omit: (r) => r.kind === 'toggle' && r.label === 'LTC out' },
  mtc: { title: 'MTC OUT — MIDI timecode', omit: () => false },
  artnet: { title: 'ART-NET TIMECODE OUT', omit: (r) => r.kind === 'toggle' && r.label === 'Art-Net timecode out' },
};

/** A tile's settings: the rows of its part of Settings › TIMECODE, live — one control, two doors. */
function TcDrawer({ title, sections, omit, onClose }: { title: string; sections: TcSection[]; omit: (r: SettingsRow) => boolean; onClose: () => void }) {
  const store = useSettings();
  // the rows read these: ports and adapters, the outputs' status lines, the LTC line, the devices, the transport
  useDevices((s) => s.rev);
  useTimecode((s) => s.rev);
  useLtcStatus((s) => s.rev);
  useAudioOutput((s) => s.rev);
  useNativeLtc((s) => s.rev);
  useMidi((s) => s.rev);
  useTransport((s) => s.playing);
  useEffect(() => { void refreshDevices(); }, []);
  const all = settingsRows('tc', store);
  const rows = sections.flatMap((id) => tcSettingsSection(all, id)).filter((r) => !omit(r));
  return (
    <div className="tc-drawer">
      <div className="tc-drawer-hd">
        <span>{title}</span>
        <span className="tc-fill" />
        <div className="tc-x" role="button" aria-label="Close these settings" data-help-title="Close" data-help="Close these settings. They stay as you set them; Settings › TIMECODE shows the same rows." onClick={onClose}>✕</div>
      </div>
      {rows.map((r, i) => <SettingsRowView key={i} r={r} />)}
    </div>
  );
}

export function TimecodePanel() {
  const engines = useTimecode((s) => s.engines);
  const protocolStatus = useTimecode((s) => s.protocolStatus);
  const [open, setOpenId] = useState<OpenId | null>(null);
  const flip = (id: OpenId) => () => setOpenId((o) => (o === id ? null : id));
  const inputs = inputTiles(engines);
  const openIn = open && open.startsWith('in') ? inputs.find(({ i }) => `in${i}` === open) : undefined;
  const openOut = open === 'clock' || open === 'ltc' || open === 'mtc' || open === 'artnet' ? open : null;
  const settings = () => { const a = useApp.getState(); a.setSettingsTab('tc'); a.openSettings(true); };
  return (
    <div className="tc-body">
      <div className="tc-sec">OUT<span>StruKture is the clock — LightAct, consoles, media servers</span></div>
      <div className="tc-grid">
        <ClockTile open={open === 'clock'} onOpen={flip('clock')} />
        {(['ltc', 'mtc', 'artnet'] as const).map((id) => (
          <OutTile key={id} id={id} open={open === id} onOpen={flip(id)} setOpen={(o) => setOpenId(o ? id : null)} />
        ))}
        <LightactTile />
      </div>
      {openOut && <TcDrawer title={OUT_DRAWER[openOut].title} sections={[openOut]} omit={OUT_DRAWER[openOut].omit} onClose={() => setOpenId(null)} />}
      <div className="tc-sec">IN<span>follow another clock</span></div>
      <div className="tc-grid">
        {inputs.map(({ en, i }) => <InTile key={i} en={en} i={i} open={open === `in${i}`} onOpen={flip(`in${i}`)} />)}
        <AddInputTile empty={!inputs.length} onAdded={(i) => setOpenId(`in${i}`)} />
      </div>
      {openIn && (
        <TcDrawer title={`${IN_NAME[tcSrcName(openIn.en.src)] ?? tcSrcName(openIn.en.src)} · ENG ${openIn.i + 1}`} sections={IN_SECTIONS[tcSrcName(openIn.en.src)] ?? ['follow']}
          omit={(r) => r.kind === 'toggle' && r.label === 'SMPTE in transport'} onClose={() => setOpenId(null)} />
      )}
      <div className="tc-note tc-foot">
        <span>The two dots after each output: IN SYNC (it carries the music's position — StruKture's side only) and 100 % SPEED (×1.00) — hover one for what it found.{protocolStatus ? ` · ${protocolStatus}` : ''}</span>
        <div className="cbtn" data-help="Open Settings › TIMECODE: every row the tiles open, with the notes that explain them — LTC, MTC and Art-Net timecode out, the frame rate, the lead, what the outputs do while the transport stands, and the inputs." onClick={settings}>ALL TIMECODE SETTINGS…</div>
        <div className="cbtn" data-help="Open the USER GUIDE at the step-by-step timecode setup: which output to use, what to install (loopMIDI, VB-CABLE, StruKture TC Out), LightAct's side, how to check it works and what to do when it does not." onClick={openTcSetupGuide}>SETUP GUIDE…</div>
      </div>
    </div>
  );
}
