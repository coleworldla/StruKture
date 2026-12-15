/**
 * TOUCHDESIGNER BRIDGE — the Strukture Timeline component in TouchDesigner holds every set-list song as a scene of its
 * own keys and plays it from show timecode; this panel edits, bakes, verifies and shows those scenes. Layout C (spec
 * §6.1): a title bar (TouchDesigner's project, the timecode it reads and how well, ⚙ CONNECTION), a thin show strip of
 * the scenes by timecode with the playhead, the set list as compact rows on the left and the selected scene's inspector
 * on the right (its still, Start TC, scene COMP, target, lanes → parameters, BAKE and the last bake's numbers).
 *
 * The rules are in engine/tdBridge.ts, the actions (each writes a LOG line) in engine/tdStore.ts. With BACKUP on, a
 * STANDBY computer shows everything and writes nothing: its write controls are disabled and say why.
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { log } from '@/log/log';
import { useApp, type Song } from '@/store/app';
import { useSettings } from '@/settings/settings';
import { smpte } from '@/time/smpte';
import { useKeyframes } from '@/engine/keyframes';
import { trackKey, useMoods } from '@/engine/moods';
import { songContextFor } from '@/engine/songContext';
import { parseTdLaneName, resolveOpPath, TD_GPU_HOT, tdGpuOf, tdGpuSceneOf, tdLaneLabel, tdLaneParWord, tdOutputOf, tdPreviewOf, tdReadsThroughClock, tdShowRateHint, tdShowRateMismatch, tdShowRunning, tdSourceLabel, tdStartSec, type TdResolvedBinding, type TdSceneState } from '@/engine/tdBridge';
import {
  addTdScenesForAll, assignSceneComp, bakeTdAll, bakeTdSong, chooseTdProject, connectTd, createTdLanes, disconnectTd, inspectTdOp, linkLane, loadTdThumbs, measureTdLatency, newSceneComp, openTdProject, plannedRemovals, previewInTd, removeTdScene,
  revealTdComponent, selectTdSong, sendTdTimes, setBindingRange, setStartTc, setTarget, setTdLatency, setTdSettings, setTdThumbnail, shortenTdLaneNames, tdBindings, tdBindingsOutsideInTd, tdBindingsOutsideOf, tdForeignLanes, tdLiveReason, tdRecord, tdSceneOverlapOf, tdSetListLengths, tdShortenPlan,
  tdSongStates, unlinkLane, useTouchDesigner, TD_ADD_SCENES_HOLDS, TD_MEASURE_SPREAD_MS, TD_NEW_SCENE_HOLDS, type TdBusy,
} from '@/engine/tdStore';
import { trackLabel, type KfTrack } from '@/engine/state';
import type { TdClockState, TdGpuSceneState, TdPar, TdSceneSummary, TdSceneTemplate, TdStatus } from '@/engine/tdProtocol';
import { effectiveEngine, outputEngineIndex, TC_ENGINE_COUNT, useTimecode } from '@/engine/timecode';
import { followable } from '@/engine/tcFollow';
import { sendArtnetTimecodeToTd, tdTcSent, tdTimecodeGap } from '@/engine/tdTimecodeFeed';
import { useStandby } from '@/shell/StandbyGuard';
import { basename } from '@/persist/paths';
import './touchDesignerBridge.css';

type TdClockSource = TdStatus['clock']['source'];
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** an action's failure is its result (the store already wrote the LOG line), never the connection's error */
const actionFailed = (action: string, e: unknown) => useTouchDesigner.setState({ actionError: { action, text: errText(e) } });
const run = (p: Promise<unknown>, action = 'TOUCHDESIGNER BRIDGE') => { void p.catch((e) => { if (useTouchDesigner.getState().actionError?.text !== errText(e)) actionFailed(action, e); }); };
const isLive = (e: unknown) => !!e && typeof e === 'object' && (e as { code?: unknown }).code === 'LIVE';
/** how long a "show is running — click again" stays armed */
const ARM_MS = 6000;
const nn = (i: number) => String(i + 1).padStart(2, '0');
const fmtLen = (sec: number | null | undefined) => {
  if (!sec || !Number.isFinite(sec) || sec <= 0) return '—';
  const m = Math.floor(sec / 60), s = Math.floor(sec - m * 60);
  return `${m}:${String(s).padStart(2, '0')}`;
};
const fmtAt = (sec: number) => { const m = Math.floor(sec / 60); const s = sec - m * 60; return `${m}:${s < 10 ? '0' : ''}${s.toFixed(1)}`; };
const fmtE = (v: number) => (v === 0 ? '0' : !Number.isFinite(v) ? '∞' : v.toExponential(0));
const parentOf = (p: string) => p.slice(0, p.lastIndexOf('/')) || '/';
const songNameOf = (id: string) => useApp.getState().songs.find((x) => x.id === id)?.name ?? id;
const clockTime = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? iso : d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }); };

const STANDBY_HELP = 'STANDBY — only the LIVE computer writes to TouchDesigner and edits the show: do this on the LIVE computer. This one shows what TouchDesigner holds.';
const busyHelp = (b: TdBusy) => `The bridge is busy (${(b ?? '').toUpperCase()}) — wait for it to finish.`;
const NOT_CONNECTED = 'CONNECT to TouchDesigner first: ⚙ CONNECTION, with the Strukture Timeline component in the open TouchDesigner project.';

type RowState = TdSceneState | 'NO SCENE';
const ST_CLASS: Record<RowState, string> = { BAKED: 'st-baked', STALE: 'st-stale', INCOMPLETE: 'st-stale', 'NOT BAKED': 'st-notbaked', 'NO LANES': 'st-nolanes', 'NOT IN SET LIST': 'st-stray', 'NO SCENE': 'st-nolanes' };
const ST_HELP: Record<RowState, string> = {
  BAKED: 'TouchDesigner holds the scene exactly as the lanes make it now: every bound lane baked, read back through TouchDesigner and verified.',
  STALE: "TouchDesigner holds an older bake: the lanes, bindings or scene COMP changed since, the read-back did not verify, the Start TC or the length moved (SEND TIMES fixes those alone) or TouchDesigner now runs at another rate — BAKE it again. A MOODS fader never makes a scene STALE: moods are not baked.",
  INCOMPLETE: 'TouchDesigner plays the scene without some of its bound lanes: the last bake left them out (the inspector names them and why — an operator or parameter TouchDesigner does not have, one in export or expression mode, another kind now). Fix them in TouchDesigner or LINK them again, then BAKE.',
  'NOT BAKED': 'Lanes are bound to TouchDesigner parameters, but TouchDesigner holds no scene of the song yet — BAKE it.',
  'NO LANES': 'No lane of the song is linked to a TouchDesigner parameter: LINK a lane, or CREATE LANES from the target COMP. BAKE still gives TouchDesigner a scene of no lanes, which switches its scene COMP on at its Start TC.',
  'NOT IN SET LIST': 'TouchDesigner holds this scene, but no song in this set list has its id — BAKE ALL removes it after naming it; REMOVE does now.',
  'NO SCENE': 'The song has no scene COMP in TouchDesigner yet — + ADD SCENE picks one or makes a new one.',
};

const PROBLEM: Record<NonNullable<TdResolvedBinding['problem']>, (r: TdResolvedBinding) => string> = {
  'no-op': (r) => `TouchDesigner has no operator ${r.binding.op}`,
  'no-par': (r) => `${r.binding.op} has no parameter ${r.binding.par}`,
  'not-drivable': (r) => `${r.binding.op} › ${r.binding.par} cannot be driven (a text, pulse or similar parameter)`,
  kind: (r) => `${r.binding.op} › ${r.binding.par} is another kind of parameter now — LINK it again`,
  menu: (r) => `${r.binding.op} › ${r.binding.par} lists other entries than when it was LINKed — LINK it again`,
};

/** what a song's record says, cheaply, for knowing when the states must be worked out again */
function recordSig(song: Song): string {
  const r = tdRecord(song.id);
  if (!r) return `${song.id}:`;
  return `${song.id}:${r.sceneComp ?? ''}|${r.target ?? ''}|${r.bake?.version ?? ''}|${r.bake?.verified ? 1 : 0}|${r.bindings.map((b) => `${b.laneId},${b.op},${b.par},${b.kind},${b.lo},${b.hi}`).join(';')}`;
}

/** the song's scene COMP was given in TouchDesigner (StruKture took it: newer than its own) */
function FromTd({ at }: { at?: string }) {
  return (
    <span className="tdb-fromtd" data-help-title="from TD"
      data-help={`Someone gave this song its scene COMP in TouchDesigner${at ? ` (${clockTime(at)} on TouchDesigner's clock)` : ''}, after StruKture's own choice had reached it: StruKture took it, with the lanes bound under the old scene COMP moved along — saved with the project, in the LOG, and Ctrl+Z in the song gives the one before back (TouchDesigner is then told to drop it). Giving the song a scene COMP here makes it StruKture's again. BAKE the song so its scene switches the new COMP on.`}>from TD</span>
  );
}

const OVERLAP_HELP = 'TouchDesigner switches a scene COMP off (it stops cooking) while its song does not play. A scene COMP that holds another song\'s scene COMP switches that one off with it, so the scene inside can go black while it plays. Give each song a COMP of its own, side by side (songs may share one COMP), then BAKE them. SHOW CHECK counts it as a problem.';

const GPU_HELP: Record<TdGpuSceneState, string> = {
  live: 'its scene plays now, loaded on the graphics card',
  preroll: 'loaded and cooking ahead of its Start TC (Pre-roll), so it is ready when its time comes',
  tail: 'its song has ended; it cooks on for its Tail, then TouchDesigner unloads it',
  unloading: 'TouchDesigner is taking it off the graphics card, a little each frame',
  unloaded: 'off the graphics card: TouchDesigner loads it again ahead of its Start TC',
  loaded: 'on the graphics card, not playing',
};

/** the song's scene COMP in TouchDesigner's GPU monitor: its state and memory (nothing from a component without one) */
function GpuState({ comp }: { comp: string | null | undefined }) {
  const st = useTouchDesigner((s) => (s.connected ? s.status : null));
  const g = tdGpuSceneOf(st, comp);
  if (!g) return null;
  return (
    <span className={`tdb-row-gpu g-${g.state}`} data-help-title={`GPU · ${g.label}`}
      data-help={`The scene COMP ${comp} in TouchDesigner's GPU monitor: ${GPU_HELP[g.state]}${g.mb !== null ? `; it holds ${g.mb} MB of the card's memory` : ''}.`}>{g.label}</span>
  );
}

/** the song's scene COMP contains, or is inside, another song's: a scene can go black */
function SceneOverlap({ songId, nameOf, block = false }: { songId: string; nameOf: (id: string) => string; block?: boolean }) {
  const o = tdSceneOverlapOf(songId);
  if (!o.contains.length && !o.inside.length) return null;
  const list = (ids: string[]) => ids.map(nameOf).join(', ');
  const text = [o.contains.length ? `contains the scene of ${list(o.contains)}` : '', o.inside.length ? `inside the scene of ${list(o.inside)}` : ''].filter(Boolean).join(' · ');
  return <span className={block ? 'tdb-bad tdb-overlap' : 'tdb-row-warn'} data-help-title="Scene COMPs inside each other" data-help={`${nameOf(songId)}'s scene COMP ${text}. ${OVERLAP_HELP}`}>{block ? `SCENE COMP ${text} — it can black that scene out: give each song a COMP of its own.` : text}</span>;
}

const OUTSIDE_HELP = 'TouchDesigner cooks and shows a song\'s scene COMP while it plays and can switch other COMPs off, so an operator outside the scene COMP may not cook or be on screen — the scene plays without it. Put the operator inside the scene COMP and LINK the lane to it (giving a song another scene COMP moves the lanes bound under the old one along), then BAKE. SHOW CHECK counts it as a problem.';

/** the song's lanes drive operators outside its scene COMP (StruKture's bindings, and TouchDesigner's count) */
function BindingsOutside({ songId, block = false }: { songId: string; block?: boolean }) {
  useTouchDesigner((s) => s.rev);
  const own = tdBindingsOutsideOf(songId);
  const td = tdBindingsOutsideInTd(songId);
  const n = Math.max(own.length, td);
  if (!n) return null;
  const list = own.length ? own.map((x) => `${x.lane} → ${x.op}`).join(', ') : `${td} channel${td === 1 ? '' : 's'}, as TouchDesigner counts them`;
  const text = `${n} lane${n === 1 ? '' : 's'} outside the scene COMP`;
  return <span className={block ? 'tdb-bad tdb-outside' : 'tdb-row-out'} data-help-title="Lanes outside the scene COMP" data-help={`${list}. ${OUTSIDE_HELP}`}>{block ? `${text.toUpperCase()}: ${list} — move them inside it, or LINK them again.` : text}</span>;
}

function Thumb({ url, className = '', children }: { url?: string; className?: string; children?: ReactNode }) {
  return <div className={`tdb-th${url ? '' : ' none'}${className ? ` ${className}` : ''}`} style={url ? { backgroundImage: `url("${url}")` } : undefined}>{children}</div>;
}

export function TouchDesignerBridgeCaption() {
  const connected = useTouchDesigner((s) => s.connected);
  const busy = useTouchDesigner((s) => s.busy);
  const p = useTouchDesigner((s) => s.progress);
  const n = useTouchDesigner((s) => s.status?.scenes.length ?? 0);
  if (busy === 'bake' || busy === 'bakeAll') return <span className="pcap small">{busy === 'bakeAll' ? 'BAKE ALL' : 'BAKE'} {p?.pct ?? 0} %</span>;
  return <span className="pcap small">{connected ? `TouchDesigner connected · ${n} scene${n === 1 ? '' : 's'}` : 'set-list scenes → TouchDesigner · bake · timecode'}</span>;
}

// ---------- title bar ----------

/** TOUCHDESIGNER PROJECT: the .toe of this StruKture project (kept with it), CHOOSE… and OPEN IN TOUCHDESIGNER */
function ProjectRow() {
  const proj = useSettings((x) => x.set.tdProject ?? '');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const name = proj ? basename(proj) : '';
  const choose = () => { setMsg(null); chooseTdProject().catch((e) => setMsg({ ok: false, text: errText(e) })); };
  const open = () => {
    setMsg(null);
    openTdProject().then((r) => setMsg(r.alreadyOpen ? { ok: true, text: `${name} is already open in TouchDesigner — nothing started.` } : null)).catch((e) => setMsg({ ok: false, text: errText(e) }));
  };
  return (
    <div className="tdb-proj">
      <span className="tdb-lbl">TOUCHDESIGNER PROJECT</span>
      <div className="tdb-conn-row">
        <span className={`tdb-proj-path${proj ? '' : ' none'}`} data-help-title="TOUCHDESIGNER PROJECT"
          data-help={proj ? `${proj} — the TouchDesigner project OPEN IN TOUCHDESIGNER starts. Kept with this StruKture project, so each show opens its own.` : 'No TouchDesigner project is chosen for this StruKture project yet: CHOOSE… its .toe.'}>{proj ? name : 'none chosen'}</span>
        <button className="tdb-btn small" onClick={choose} data-help-title="CHOOSE…" data-help="Choose the show's TouchDesigner project (.toe). It is kept with this StruKture project, so each project opens its own.">CHOOSE…</button>
        <button className="tdb-btn cy" disabled={!proj} onClick={open}
          data-help-title="OPEN IN TOUCHDESIGNER" data-help="Start TouchDesigner on this computer with the project (StruKture finds TouchDesigner, and says so when it is not installed). When the component already answers from this project nothing starts. StruKture then connects by itself (AUTO CONNECT) once the Strukture Timeline component in the project answers."
          data-help-disabled="CHOOSE… a TouchDesigner project (.toe) first.">OPEN IN TOUCHDESIGNER</button>
      </div>
      {msg && <span className={msg.ok ? 'tdb-result' : 'tdb-bad'}>{msg.text}</span>}
    </div>
  );
}

/** after OPEN IN TOUCHDESIGNER, until the component answers */
function OpeningNote({ path }: { path: string }) {
  return (
    <div className="tdb-opening">
      <span>TouchDesigner is starting with <b>{basename(path)}</b> — StruKture connects once the Strukture Timeline component answers. {"Load strukture_timeline.tox (GET COMPONENT) into the project if it isn't there yet."}</span>
      <button className="tdb-btn small cy" onClick={() => { void revealTdComponent(); }}
        data-help-title="GET COMPONENT" data-help="Show strukture_timeline.tox in File Explorer: drag it into the TouchDesigner project, switch its Server on and save the project. StruKture connects as soon as it answers.">GET COMPONENT</button>
    </div>
  );
}

function ConnectionPopover({ onClose }: { onClose: () => void }) {
  const s = useTouchDesigner();
  const [host, setHost] = useState(s.host);
  const [port, setPort] = useState(String(s.port));
  const [pin, setPin] = useState(s.pin);
  const apply = () => {
    const n = Math.round(Number(port));
    setTdSettings({ host, port: n > 0 && n < 65536 ? n : s.port, pin });
    if (!(n > 0 && n < 65536)) setPort(String(s.port));
  };
  return (
    <div className="tdb-conn" data-standby-ok="">
      <div className="tdb-conn-row"><span className="tdb-lbl">CONNECTION</span><span className="tdb-sp" />
        <button className="tdb-btn small" onClick={onClose} data-help-title="Close" data-help="Close the CONNECTION settings (host, port and PIN are kept on this computer, the TOUCHDESIGNER PROJECT with the project).">✕</button></div>
      <div className="tdb-conn-grid">
        <span className="tdb-lbl">HOST</span>
        <input className="tdb-field small" value={host} spellCheck={false} onChange={(e) => setHost(e.target.value)} onBlur={apply} onKeyDown={(e) => { if (e.key === 'Enter') apply(); }}
          data-help-title="HOST" data-help="The computer TouchDesigner runs on: 127.0.0.1 for this one (TouchDesigner's link answers IPv4 only, so not localhost), else its address on the show network (an address typed with :port sets the PORT too). Kept on this computer." />
        <span className="tdb-lbl">PORT</span>
        <input className="tdb-field small num" value={port} inputMode="numeric" onChange={(e) => setPort(e.target.value)} onBlur={apply} onKeyDown={(e) => { if (e.key === 'Enter') apply(); }}
          data-help-title="PORT" data-help="The Strukture Timeline component's Port, on its Link page: 47940 unless it was changed there." />
        <span className="tdb-lbl">PIN</span>
        <input className="tdb-field small" type="password" value={pin} spellCheck={false} autoComplete="off" placeholder="none" onChange={(e) => setPin(e.target.value)} onBlur={apply} onKeyDown={(e) => { if (e.key === 'Enter') apply(); }}
          data-help-title="PIN" data-help="The PIN set on the component's Link page. Leave it empty while the component listens for This Computer Only. Once it listens on All Adapters with a PIN, every request carries it — StruKture on this computer too, because TouchDesigner cannot prove a request comes from the same computer." />
      </div>
      <div className="tdb-conn-row">
        {!s.connected
          ? <button className="tdb-btn pk" disabled={s.busy === 'connect'} onClick={() => { apply(); run(connectTd()); }}
            data-help-title="CONNECT" data-help="Talk to the Strukture Timeline component: read its status (TouchDesigner's version, its rate, the timecode it reads, the scenes it holds) and the operators the songs' bindings reach, then its status twice a second. StruKture connects again by itself at the next start until you DISCONNECT."
            data-help-disabled="Connecting — wait for TouchDesigner to answer.">{s.busy === 'connect' ? 'CONNECTING…' : 'CONNECT'}</button>
          : <button className="tdb-btn" onClick={disconnectTd} data-help-title="DISCONNECT" data-help="Stop talking to TouchDesigner. Its scenes keep playing from timecode; StruKture no longer connects at start until you CONNECT again.">DISCONNECT</button>}
        <label className="tdb-check" data-help-title="AUTO CONNECT" data-help="At start, StruKture looks for this TouchDesigner by itself and connects once it answers (quietly while it is not open). A successful CONNECT ticks it; DISCONNECT unticks it.">
          <input type="checkbox" checked={s.autoConnect} onChange={(e) => setTdSettings({ autoConnect: e.target.checked })} data-help-title="AUTO CONNECT" data-help="Connect to this TouchDesigner by itself at start." /> AUTO CONNECT
        </label>
      </div>
      <div className="tdb-conn-row">
        <button className="tdb-btn cy" onClick={() => { void revealTdComponent(); }}
          data-help-title="GET COMPONENT" data-help="Show strukture_timeline.tox — the Strukture Timeline component this StruKture carries, in Helpers\touchdesigner of its install folder — in File Explorer. Drag it into the TouchDesigner project (or copy it to the TouchDesigner computer first), save the project and switch the component's Server on. The one file works in any project, without the rest of the kit.">GET COMPONENT</button>
        <span className="tdb-note">the .tox for TouchDesigner, from StruKture's install folder</span>
      </div>
      <LatencyRow />
      <ProjectRow />
      <div className="tdb-note">Put the <b>Strukture Timeline</b> component in the TouchDesigner project (GET COMPONENT and drag its .tox in, or TAB › Struks › Timeline with the Struks kit), switch its <b>Server</b> on, then CONNECT. The host, port and PIN are kept on this computer; each song's scene goes with the project.</div>
    </div>
  );
}

function LatencyRow() {
  const s = useTouchDesigner();
  const standby = useStandby();
  const c = s.status?.clock;
  const m = s.latency;
  const busy = s.busy;
  const measureBlock = !s.connected ? NOT_CONNECTED : busy ? busyHelp(busy) : null;
  const setBlock = standby ? STANDBY_HELP : measureBlock;
  const err = s.actionError && (s.actionError.action === 'MEASURE LATENCY' || s.actionError.action === 'LATENCY') ? s.actionError.text : null;
  const lead = m && m.medianMs < 0;
  return (
    <div className="tdb-conn-lat">
      <div className="tdb-conn-row">
        <span className="tdb-lbl">LATENCY</span>
        <span className="tdb-val" data-help-title="Latency" data-help="TouchDesigner's Latency (ms) now: what the component adds to the timecode it reads while that runs.">{s.connected && c?.latencyMs !== undefined ? `${c.latencyMs} ms` : '—'}</span>
        <span className="tdb-sp" />
        <button className="tdb-btn" disabled={!!measureBlock} onClick={() => run(measureTdLatency(), 'MEASURE LATENCY')}
          data-help-title="MEASURE LATENCY" data-help={`While StruKture plays a song and TouchDesigner follows its timecode (LTC/MTC, Art-Net or CHOP seconds, LOCKED), StruKture reads TouchDesigner's show time for about 3 s against the song position its speakers play at the same moment, and shows how much later TouchDesigner is than the sound beyond what its Latency makes up — the median of the readings. It changes nothing: SET sends it. Refused, with the reason, while StruKture is stopped or not at ×1.00, while TouchDesigner is not LOCKED to show timecode, or when the readings spread over more than ${TD_MEASURE_SPREAD_MS} ms. On a real rig LTC through an audio input measured about 150 ms, Art-Net about 20 ms.`}
          data-help-disabled={measureBlock ?? undefined}>{busy === 'measure' ? 'MEASURING…' : 'MEASURE LATENCY'}</button>
      </div>
      {m && (
        <div className="tdb-conn-row">
          <span className="tdb-note">TouchDesigner {lead ? 'leads' : 'trails'} the sound by <b>{Math.round(Math.abs(m.medianMs))} ms</b> {lead ? 'with' : 'beyond'} its {m.currentMs} ms · {m.samples} readings, spread {Math.round(m.spreadMs)} ms{m.clamped ? ` · held to 0–500` : ''}</span>
          <span className="tdb-sp" />
          <button className="tdb-btn pk" disabled={!!setBlock} onClick={() => run(setTdLatency(m.proposedMs), 'LATENCY')}
            data-help-title="SET" data-help={`Make TouchDesigner's Latency ${m.proposedMs} ms — its ${m.currentMs} ms and the ${Math.round(m.medianMs)} ms measured — so its scenes play with the sound StruKture plays. It takes effect at once, show running or not.${m.clamped ? ' The Latency it needs is outside the 0 to 500 ms TouchDesigner takes: this is the nearest — check the timecode path.' : ''}`}
            data-help-disabled={setBlock ?? undefined}>{busy === 'latency' ? 'SETTING…' : `SET ${m.proposedMs} ms`}</button>
        </div>
      )}
      {err && <span className="tdb-warn">{err}</span>}
    </div>
  );
}

function TitleBar() {
  const s = useTouchDesigner();
  const [open, setOpen] = useState(false);
  const st = s.status;
  const c = st?.clock;
  const pill = s.connected && st ? { cls: 'ok', text: st.project || st.name } : s.busy === 'connect' ? { cls: 'wait', text: 'CONNECTING…' } : s.autoConnect ? { cls: 'wait', text: 'WAITING FOR TOUCHDESIGNER' } : { cls: '', text: 'NOT CONNECTED' };
  const source = !c ? 'TC' : tdReadsThroughClock(c.source) && c.source !== 'chop' ? `${tdSourceLabel(c.source)} · ${c.fps}` : tdSourceLabel(c.source);
  const pv = s.connected ? tdPreviewOf(st) : null;
  const out = s.connected ? tdOutputOf(st) : null;
  const gpu = s.connected ? tdGpuOf(st) : null;
  const pvName = pv ? (useApp.getState().songs.find((x) => x.id === pv.id)?.name ?? st?.scenes.find((x) => x.id === pv.id)?.name ?? pv.id) : '';
  return (
    <div className="tdb-bar">
      <span className={`tdb-pill ${pill.cls}`} data-help-title="TouchDesigner" data-help={s.connected && st ? `Connected to the ${st.name} component in TouchDesigner's project ${st.project}${st.projectSaved ? '' : ' — a project that was never saved: save it in TouchDesigner so bakes survive a restart'}.` : 'Not talking to TouchDesigner: ⚙ CONNECTION sets where it is, then CONNECT.'}>
        <span className="tdb-dot" />{pill.text}</span>
      {s.connected && st && <span className="tdb-ver">TD {st.td} · {st.component} · {st.rate} fps{!st.projectSaved && <b> · project never saved</b>}</span>}
      <span className="tdb-sp" />
      {s.connected && st && st.overridden.length > 0 && (
        <span className="tdb-drops" data-help-title="BY HAND" data-help={`Parameters someone moved by hand in TouchDesigner: they stop following the timeline until ↩ BACK TO TIMELINE on the component, or the next scene. ${st.overridden.map((o) => `${o.op} › ${o.par}`).join(', ')}`}>↩ {st.overridden.length} BY HAND</span>
      )}
      {gpu && (
        <span className={`tdb-lbl tdb-gpu${gpu.hot ? ' hot' : ''}`} data-help-title="GPU"
          data-help={`TouchDesigner's graphics card${gpu.name ? `, ${gpu.name}` : ''}, as the component reads it${gpu.source === 'nvml' ? ' (NVIDIA\'s own figures)' : gpu.source === 'td' ? ' (TouchDesigner\'s figures)' : ''}: its load, VRAM used of the card's and temperature${gpu.powerW !== null ? `, drawing ${Math.round(gpu.powerW)} W` : ''}. ${gpu.hot ? `Hot now — ${gpu.why.join(', ')}: the show output can drop frames; SHOW CHECK warns.` : `It turns red at load ${TD_GPU_HOT.loadPct} %, VRAM ${TD_GPU_HOT.vramPct} % or ${TD_GPU_HOT.tempC} °C.`} Each song's scene shows its GPU state and memory in the set list.`}>{gpu.label}</span>
      )}
      {out && <span className="tdb-lbl tdb-out" data-help-title="Output" data-help={`The resolution every scene of the component renders at (its output, set on the component), and its shape: thumbnails here keep that shape.${out.fit ? ` A scene of another shape fills it by ${out.fit}.` : ''}`}>{out.label}</span>}
      <span className="tdb-lbl" data-help-title="Clock source" data-help="Where the component takes its time from (its Clock Source): LTC/MTC through its Timecode OP or ART-NET timecode — StruKture's TIMECODE OUT, or the show's — with the rate it reads, CHOP SECONDS (a CHOP channel of show seconds), INTERNAL (its own show clock) or PROJECT (TouchDesigner's own timeline).">{source}</span>
      <span className={`tdb-tc${c?.tc ? '' : ' idle'}`} data-help-title="Timecode" data-help="The timecode the component reads now, as SMPTE. Scenes start where their Start TC says.">{c?.tc ?? '--:--:--:--'}</span>
      {c && s.connected && <span className={`tdb-lock lk-${c.state.toLowerCase()}`} data-help-title={c.state} data-help={c.state === 'LOCKED' ? 'Timecode arrives steadily and the component plays from it.' : c.state === 'FREEWHEEL' ? 'Timecode stopped arriving a moment ago: the component carries on at its rate for a short while, then lets go.' : c.state === 'LOST' ? 'No timecode: the component holds the last frame. Check the timecode cable or TIMECODE OUT.' : 'The component runs on TouchDesigner\'s internal clock (a preview, or Clock Source Internal).'}>{c.state}</span>}
      {c && s.connected && <TimecodeFeed clock={c} />}
      {c && s.connected && c.held && <span className="tdb-lock lk-held" data-help-title="HELD" data-help="Timecode is stopped and held (StruKture stopped under HOLD): the scene stands still on its frame, and thumbnails and previews are allowed.">HELD</span>}
      {c && s.connected && c.dropouts > 0 && <span className="tdb-drops" data-help-title="Dropouts" data-help="How many times timecode stopped arriving since the component started.">{c.dropouts} DROPOUT{c.dropouts === 1 ? '' : 'S'}</span>}
      {c && s.connected && (c.glitches ?? 0) > 0 && <span className="tdb-drops" data-help-title="Glitches" data-help="Timecode readings the component refused since it started: a frame with impossible fields, or a jump the readings after it did not confirm (an LTC decoder fed too short an audio buffer reads a flipped bit now and then). The scene runs on through them; many mean the timecode path needs a look.">{c.glitches} GLITCH{c.glitches === 1 ? '' : 'ES'}</span>}
      {c && s.connected && (c.jumps ?? 0) > 0 && <span className="tdb-drops" data-help-title="Jumps" data-help="Jumps of the timecode the component followed since it started: a jump the readings after it confirmed (a cue, a skip, StruKture moving to another song). The scenes jump with it; a jump you did not make means the timecode source moved.">{c.jumps} JUMP{c.jumps === 1 ? '' : 'S'}</span>}
      {c && s.connected && tdReadsThroughClock(c.source) && c.latencyMs !== undefined && (
        <span className="tdb-ver" data-help-title="Latency" data-help="The component's Latency (ms): what it adds to the timecode it reads while that runs, because a reading arrives later than the sound it goes with (decoding, an audio buffer, a virtual cable). ⚙ CONNECTION › MEASURE LATENCY measures it while StruKture plays, and SET sends it.">LATENCY {c.latencyMs} ms</span>
      )}
      {pv && (
        <span className="tdb-lock lk-preview" data-help-title="PREVIEW" data-help={`TouchDesigner plays ${pvName} on its own time (a preview), apart from the show clock, at ${fmtAt(pv.time)}${pv.playing ? ', running' : ', still'}. STOP ends it and the show clock drives again.`}>PREVIEW · {pvName}</span>
      )}
      {pv && (
        <button className="tdb-btn small" disabled={!!s.busy} onClick={() => run(previewInTd(null), 'PREVIEW')} data-help-title="STOP PREVIEW"
          data-help="End TouchDesigner's preview: the show clock drives the scenes again." data-help-disabled={busyHelp(s.busy)}>STOP</button>
      )}
      <span data-standby-ok="">
        <button className={`tdb-btn tdb-gear${open ? ' on' : ''}`} onClick={() => setOpen(!open)} data-help-title="⚙ CONNECTION" data-help="Where TouchDesigner is (host, port), its PIN, CONNECT / DISCONNECT and AUTO CONNECT — kept on this computer, not in the project — and the TOUCHDESIGNER PROJECT to open, kept with the project.">⚙ CONNECTION</button>
      </span>
      {open && <ConnectionPopover onClose={() => setOpen(false)} />}
    </div>
  );
}

/**
 * [0.63.1] The component waits for timecode StruKture does not send (TIMECODE OUT is kept with each project and starts
 * off): say which, with TURN ON ART-NET TC OUT for an ART-NET clock, OPEN TIMECODE for LTC / MTC. SHOW CHECK says it too
 * (td-no-timecode).
 */
function TimecodeFeed({ clock }: { clock: { source: TdClockSource; state: TdClockState } }) {
  const standby = useStandby();
  const anTcOut = useSettings((x) => x.set.anTcOut);
  const anHost = useSettings((x) => x.set.anHost);
  const tcOutOn = useSettings((x) => x.set.tcOutOn);
  const mtcOut = useSettings((x) => x.set.mtcOut);
  const gen = useTimecode((x) => outputEngineIndex(x.engines) >= 0);
  useSettings((x) => x.set.tcAutoPlay); // Auto-play makes every input engine chase: re-read when it changes
  const chasing = useTimecode((x) => x.engines.slice(0, TC_ENGINE_COUNT).some((en) => followable(effectiveEngine(en))));
  const elsewhere = useTouchDesigner((x) => x.clockElsewhere);
  const gap = tdTimecodeGap(clock, tdTcSent({ anTcOut, anHost, tcOutOn, mtcOut }, gen), { chasing, elsewhere });
  if (!gap) return null;
  const keeps = 'each project keeps its own TIMECODE OUT, and a new project starts with it off';
  if (gap === 'artnet') {
    return (
      <>
        <span className="tdb-lock lk-lost tdb-nofeed" data-help-title="NO ART-NET TC SENT"
          data-help={`The component reads Art-Net timecode (its Clock Source), but StruKture sends none: ART-NET OUT is off or no Generator runs — ${keeps}. TURN ON ART-NET TC OUT switches it on, to the computer TouchDesigner runs on. SHOW CHECK says it too.`}>NO ART-NET TC SENT</span>
        <button className="tdb-btn small warn" disabled={standby} onClick={() => run(sendArtnetTimecodeToTd().then((r) => { if (typeof r === 'string') throw new Error(r); }), 'TURN ON ART-NET TC OUT')} data-help-title="TURN ON ART-NET TC OUT"
          data-help="Switch Art-Net timecode out on (Settings › TIMECODE, kept with the project) to TouchDesigner's IP address — a broadcast address already set for the show network stays — and the show clock's Generator with it when none runs. When ART-NET OUT is already on, only the show clock starts. The LOG says where it now goes."
          data-help-disabled={STANDBY_HELP}>TURN ON ART-NET TC OUT</button>
      </>
    );
  }
  const openTimecode = () => { const a = useApp.getState(); a.setSettingsTab('tc'); a.openSettings(true); };
  return (
    <>
      <span className="tdb-lock lk-lost tdb-nofeed" data-help-title="NO TIMECODE SENT"
        data-help={`The component reads LTC or MTC through its Timecode OP, but StruKture sends no timecode: every TIMECODE OUT is off — ${keeps}. OPEN TIMECODE opens Settings › TIMECODE, where LTC OUT or MTC OUT goes on. SHOW CHECK says it too.`}>NO TIMECODE SENT</span>
      <span data-standby-ok="">
        <button className="tdb-btn small warn" onClick={openTimecode} data-help-title="OPEN TIMECODE"
          data-help="Open Settings › TIMECODE, where LTC OUT and MTC OUT are switched on and their audio device or MIDI port picked — the one TouchDesigner's Timecode OP reads.">OPEN TIMECODE</button>
      </span>
    </>
  );
}

// ---------- show strip ----------

interface StripEntry { id: string; name: string; tc: string; start: number; len: number; stray: boolean }

function ShowStrip({ entries, selected }: { entries: StripEntry[]; selected: string | null }) {
  const status = useTouchDesigner((s) => s.status);
  const connected = useTouchDesigner((s) => s.connected);
  const thumbs = useTouchDesigner((s) => s.thumbs);
  if (!entries.length) return <div className="tdb-strip"><span className="tdb-strip-empty">The show strip shows every scene by its Start TC once songs have scenes.</span></div>;
  const t0 = Math.min(...entries.map((e) => e.start));
  let t1 = Math.max(...entries.map((e) => e.start + Math.max(0, e.len)));
  if (t1 - t0 < 1) t1 = t0 + 60;
  const x = (t: number) => 1 + (98 * (t - t0)) / (t1 - t0);
  const act = connected ? status?.active ?? null : null;
  const heldAct = act ? status?.scenes.find((h) => h.id === act.id) : undefined;
  const ph = act && heldAct ? heldAct.startSec + act.time : connected ? status?.clock.seconds ?? null : null;
  return (
    <div className="tdb-strip" data-standby-ok="">
      {entries.map((e) => (
        <div key={e.id} className={`tdb-blk${thumbs[e.id] ? '' : ' none'}${e.stray ? ' stray' : ''}${act?.id === e.id ? ' on' : ''}${selected === e.id ? ' sel' : ''}`}
          style={{ left: `${x(e.start)}%`, width: `${Math.max(0.6, x(e.start + Math.max(0, e.len)) - x(e.start))}%`, ...(thumbs[e.id] ? { backgroundImage: `url("${thumbs[e.id].dataUrl}")` } : {}) }}
          onClick={() => selectTdSong(e.id)}
          data-help-title={e.name} data-help={`${e.name}: starts at ${e.tc} on show timecode and runs ${fmtLen(e.len)}${e.stray ? ' — its song is not in this set list' : ''}${act?.id === e.id ? ' — playing now' : ''}. Blocks that overlap are songs whose timecode ranges overlap. Click to show it in the inspector.`}>
          {!thumbs[e.id] && <span>{e.name}</span>}
        </div>
      ))}
      {ph !== null && ph >= t0 && ph <= t1 && <div className={`tdb-ph${act ? '' : ' idle'}`} style={{ left: `${x(ph)}%` }} />}
    </div>
  );
}

// ---------- operator picker ----------

function OpPicker({ start, what, onPick, onClose }: { start: string; what: string; onPick: (path: string) => void; onClose: () => void }) {
  const connected = useTouchDesigner((s) => s.connected);
  const [path, setPath] = useState(start || '/project1');
  const [draft, setDraft] = useState(start || '/project1');
  const [err, setErr] = useState('');
  const inspect = useTouchDesigner((s) => s.inspects[path]);
  useEffect(() => {
    if (!connected || inspect) return;
    let live = true;
    inspectTdOp(path).then(() => { if (live) setErr(''); }).catch((e) => { if (live) setErr(errText(e)); });
    return () => { live = false; };
  }, [path, connected, inspect]);
  const go = (p: string) => { setPath(p); setDraft(p); setErr(''); };
  return (
    <div className="tdb-picker">
      <div className="tdb-pop-row">
        <span className="tdb-lbl">{what}</span>
        <input className="tdb-field small" style={{ flex: '1 1 160px', width: 'auto' }} value={draft} spellCheck={false} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') go(draft.trim() || '/'); }}
          data-help-title="Operator path" data-help="The COMP whose children are listed. Type a path and press Enter to list another." />
        <button className="tdb-btn small" disabled={!connected} onClick={() => onPick(path)} data-help-title="USE THIS" data-help={`Use ${path} itself as the ${what.toLowerCase()}.`} data-help-disabled={NOT_CONNECTED}>USE THIS</button>
        <button className="tdb-btn small" onClick={onClose} data-help-title="CLOSE" data-help="Close the list without picking.">CLOSE</button>
      </div>
      {!connected && <span className="tdb-warn">{NOT_CONNECTED}</span>}
      {err && <span className="tdb-bad">{err}</span>}
      <div className="tdb-pick-list">
        {path !== '/' && (
          <div className="tdb-pick up" onClick={() => go(parentOf(path))} data-help-title="Up" data-help={`List ${parentOf(path)}, the COMP ${path} is in.`}>
            <span className="tdb-pick-name">↑ {parentOf(path)}</span>
          </div>
        )}
        {inspect?.children.map((c) => (
          <div key={c.path} className="tdb-pick" onClick={() => onPick(c.path)} data-help-title={c.name} data-help={`Use ${c.path} (${c.type}) as the ${what.toLowerCase()}.`}>
            <span className="tdb-pick-name">{c.name}</span>
            <span className="tdb-pick-type">{c.type}</span>
            <button className="tdb-btn small" onClick={(e) => { e.stopPropagation(); go(c.path); }} data-help-title="Open" data-help={`List the COMPs inside ${c.path}.`}>▸</button>
          </div>
        ))}
        {inspect && !inspect.children.length && <span className="tdb-empty">{path} holds no COMPs.</span>}
        {!inspect && connected && !err && <span className="tdb-empty">Reading {path}…</span>}
      </div>
    </div>
  );
}

// ---------- set list ----------

/** what TouchDesigner makes a new scene COMP from (an older component copies its template for all of them but EMPTY) */
const SCENE_TEMPLATES: { value: TdSceneTemplate; label: string; help: string }[] = [
  { value: true, label: 'DEFAULT', help: 'a copy of TouchDesigner\'s Default Template' },
  { value: '2d', label: '2D', help: 'a copy of the component\'s 2D scene template' },
  { value: '3d', label: '3D', help: 'a copy of the component\'s 3D scene template' },
  { value: 'custom', label: 'CUSTOM', help: 'a copy of your own Scene Template (the component\'s Template COMP)' },
  { value: false, label: 'EMPTY', help: 'an empty COMP' },
];
const templateKey = (v: TdSceneTemplate) => String(v);
const templateLabel = (v: TdSceneTemplate) => {
  const x = SCENE_TEMPLATES.find((t) => t.value === v);
  return x ? (x.value === false ? 'nothing (an empty COMP)' : `the ${x.label} template`) : String(v);
};

function TemplateChoice({ value, onChange, disabled, disabledHelp }: { value: TdSceneTemplate; onChange: (v: TdSceneTemplate) => void; disabled?: boolean; disabledHelp?: string }) {
  return (
    <select className="tdb-sel tdb-tpl" value={templateKey(value)} disabled={disabled} aria-label="Scene template"
      onChange={(e) => onChange(SCENE_TEMPLATES.find((x) => templateKey(x.value) === e.target.value)?.value ?? true)}
      data-help-title="Scene template" data-help={`What TouchDesigner makes each new scene COMP from: ${SCENE_TEMPLATES.map((x) => `${x.label} — ${x.help}`).join('; ')}. A Strukture Timeline that knows only DEFAULT and EMPTY (1.2.0) refuses 2D, 3D and CUSTOM: StruKture then asks it for DEFAULT and says so. One older still (1.1.0) copies its Template COMP for every choice, EMPTY too.`}
      data-help-disabled={disabled ? disabledHelp : undefined}>
      {SCENE_TEMPLATES.map((x) => <option key={templateKey(x.value)} value={templateKey(x.value)}>{x.label}</option>)}
    </select>
  );
}

function AddScene({ list, rootGuess, standby, template, onTemplate, onClose }: {
  list: Song[]; rootGuess: () => string; standby: boolean; template: TdSceneTemplate; onTemplate: (v: TdSceneTemplate) => void; onClose: () => void;
}) {
  const connected = useTouchDesigner((s) => s.connected);
  const busy = useTouchDesigner((s) => s.busy);
  const status = useTouchDesigner((s) => s.status);
  const free = list.filter((x) => !tdRecord(x.id)?.sceneComp);
  const [songId, setSongId] = useState(free[0]?.id ?? '');
  const [picking, setPicking] = useState(false);
  const [armed, setArmed] = useState(false);
  const song = free.find((x) => x.id === songId);
  const done = (id: string) => { selectTdSong(id); onClose(); };
  // NEW SCENE COMP while TouchDesigner plays the show: a second click
  const newLive = tdShowRunning(status) ? tdLiveReason(status, TD_NEW_SCENE_HOLDS) : null;
  const arm = () => { setArmed(true); window.setTimeout(() => setArmed(false), ARM_MS); };
  const make = () => {
    if (newLive && !armed) { arm(); return; }
    setArmed(false);
    newSceneComp(songId, template, { confirmLive: !!newLive }).then(() => done(songId)).catch((e) => { if (isLive(e)) arm(); else if (useTouchDesigner.getState().actionError?.text !== errText(e)) actionFailed('NEW SCENE', e); });
  };
  return (
    <div className="tdb-pop">
      <div className="tdb-pop-row"><span className="tdb-pop-h">+ ADD SCENE</span><span className="tdb-sp" />
        <button className="tdb-btn small" onClick={onClose} data-help-title="CANCEL" data-help="Close without adding a scene.">CANCEL</button></div>
      {!free.length
        ? <span className="tdb-note">Every set-list song has a scene. A song added to the set list shows up here to get one.</span>
        : <>
          <div className="tdb-pop-row">
            <span className="tdb-lbl">1 · SONG</span>
            <select className="tdb-sel" value={songId} onChange={(e) => { setSongId(e.target.value); setPicking(false); }} data-help-title="Song" data-help="A set-list song that has no scene yet. In this version every scene is a set-list song.">
              {free.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
          </div>
          <div className="tdb-pop-row">
            <span className="tdb-lbl">2 · SCENE COMP</span>
            <button className="tdb-btn" disabled={!song || standby} onClick={() => setPicking(!picking)} data-help-title="PICK…" data-help="Pick the COMP in TouchDesigner that is this song's look (it cooks while the scene plays and is switched off otherwise). Songs may share one rig COMP or have their own."
              data-help-disabled={standby ? STANDBY_HELP : 'Choose a song first.'}>PICK…</button>
            <button className={`tdb-btn ${armed ? 'warn' : 'cy'}`} disabled={!song || standby || !connected || !!busy} onClick={make}
              data-help-title="NEW SCENE COMP" data-help="TouchDesigner makes a new COMP named after the song under the component's Scenes Root — from the template chosen beside it (DEFAULT, 2D, 3D, CUSTOM or EMPTY) — and it becomes the song's scene COMP. While TouchDesigner plays the show it asks for a second click: making a COMP can drop frames there."
              data-help-disabled={standby ? STANDBY_HELP : busy ? busyHelp(busy) : !connected ? NOT_CONNECTED : 'Choose a song first.'}>{armed ? 'NEW SCENE COMP NOW' : 'NEW SCENE COMP'}</button>
            <TemplateChoice value={template} onChange={onTemplate} disabled={standby} disabledHelp={STANDBY_HELP} />
          </div>
          {armed && newLive && <span className="tdb-warn">{newLive} — show is running: click NEW SCENE COMP NOW to make it anyway.</span>}
          {picking && song && <OpPicker start={rootGuess()} what="SCENE COMP" onClose={() => setPicking(false)} onPick={(p) => run(assignSceneComp(song.id, p).then(() => done(song.id)), 'SCENE COMP')} />}
        </>}
    </div>
  );
}

// ---------- inspector ----------

function PathField({ value, label, help, disabled, disabledHelp, onCommit }: { value: string; label: string; help: string; disabled: boolean; disabledHelp: string; onCommit: (v: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => { if (draft !== null && draft.trim() !== value) onCommit(draft.trim()); setDraft(null); };
  return (
    <input className="tdb-field small" value={draft ?? value} placeholder="none" spellCheck={false} disabled={disabled} aria-label={label}
      onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') commit(); else if (e.key === 'Escape') setDraft(null); }}
      data-help-title={label} data-help={help} data-help-disabled={disabled ? disabledHelp : undefined} />
  );
}

function StartTcField({ song, length, disabled }: { song: Song; length: string; disabled: boolean }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [refused, setRefused] = useState('');
  const commit = () => {
    if (draft === null) return;
    const v = draft.trim();
    setDraft(null);
    if (v === song.tcOffset) { setRefused(''); return; }
    try { setStartTc(song.id, v); setRefused(''); } catch (e) {
      setRefused(errText(e));
      log('warn', 'touchdesigner', `START TC ${song.name} — refused ${v || '(empty)'}: ${errText(e)}`);
    }
  };
  return (
    <>
      <input className="tdb-field tc" aria-label="START TC" value={draft ?? song.tcOffset} spellCheck={false} disabled={disabled}
        onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') commit(); else if (e.key === 'Escape') { setDraft(null); setRefused(''); } }}
        data-help-title="START TC" data-help={"Where the song's scene starts on show timecode — the song's set-list TC offset, so LightAct, SHOW CHECK and TIMECODE OUT read the same value. Type HH:MM:SS:FF at the set list's rate and press Enter. SEND TIMES then moves it in TouchDesigner without baking keys again."}
        data-help-disabled={disabled ? STANDBY_HELP : undefined} />
      <span className="tdb-result" data-help-title="Length" data-help="The song's length: its scene runs this long from its Start TC.">{length}</span>
      {refused && <span className="tdb-bad tdb-tc-refused">{refused} — kept {song.tcOffset}</span>}
    </>
  );
}

function LinkEditor({ songId, lane, label, row, target, standby, onClose }: { songId: string; lane: KfTrack; label: string; row: TdResolvedBinding | undefined; target: string | null; standby: boolean; onClose: () => void }) {
  const connected = useTouchDesigner((s) => s.connected);
  const targetInspect = useTouchDesigner((s) => (target ? s.inspects[target] : undefined));
  const [op, setOp] = useState(row ? (resolveOpPath(row.binding.op, target) ?? row.binding.op) : (target ?? ''));
  const path = resolveOpPath(op, target);
  const inspect = useTouchDesigner((s) => (path ? s.inspects[path] : undefined));
  const [par, setPar] = useState(row?.binding.par ?? '');
  const [lo, setLo] = useState<string | null>(null);
  const [hi, setHi] = useState<string | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    if (!connected || !path || inspect) return;
    let live = true;
    inspectTdOp(path).catch((e) => { if (live) setErr(errText(e)); });
    return () => { live = false; };
  }, [connected, path, inspect]);
  const pars = inspect?.pars ?? [];
  const laneWord = tdLaneParWord(label).toLowerCase();
  const chosen = par || pars.find((p) => p.drivable && (p.name.toLowerCase() === laneWord || p.label.toLowerCase() === laneWord))?.name || pars.find((p) => p.drivable)?.name || '';
  const fail = (what: string, e: unknown) => { setErr(errText(e)); log('warn', 'touchdesigner', `${what} ${label} — ${errText(e)}`); };
  const doLink = () => { try { linkLane(songId, lane.id, path ?? op, chosen); setErr(''); onClose(); } catch (e) { fail('LINK', e); } };
  const doRange = (l: number, h: number) => { try { setBindingRange(songId, lane.id, l, h); setErr(''); } catch (e) { fail('RANGE', e); } };
  const ops = target ? [target, ...(targetInspect?.children.map((c) => c.path) ?? [])] : [];
  return (
    <div className="tdb-link">
      <div className="tdb-link-h">{label} → {row ? `${row.binding.op} › ${row.binding.par}${row.from === 'name' ? ' (by its name)' : ' (LINKED)'}` : 'not linked'}</div>
      {row?.problem && <span className="tdb-warn">{PROBLEM[row.problem](row)}</span>}
      <div className="tdb-pop-row">
        <span className="tdb-lbl">OPERATOR</span>
        <input className="tdb-field small" style={{ flex: '1 1 150px', width: 'auto' }} value={op} spellCheck={false} disabled={standby} onChange={(e) => { setOp(e.target.value); setPar(''); }}
          data-help-title="Operator" data-help="The operator whose parameter the lane drives: a full path (/project1/geo1), or a name under the song's TARGET COMP. Any operator in the project can be driven." data-help-disabled={standby ? STANDBY_HELP : undefined} />
        {ops.length > 1 && (
          <select className="tdb-sel" value={ops.includes(path ?? '') ? path ?? '' : ''} disabled={standby} onChange={(e) => { if (e.target.value) { setOp(e.target.value); setPar(''); } }}
            data-help-title="Under the target" data-help="The TARGET COMP and the COMPs inside it, to fill the operator in." data-help-disabled={standby ? STANDBY_HELP : undefined}>
            <option value="">under the target…</option>
            {ops.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        )}
      </div>
      <div className="tdb-pop-row">
        <span className="tdb-lbl">PARAMETER</span>
        <select className="tdb-sel" value={chosen} disabled={standby || !pars.length} onChange={(e) => setPar(e.target.value)}
          data-help-title="Parameter" data-help="The parameter the lane drives: a number takes the lane's 0…1 onto its range; a toggle, an integer or a menu steps. Text and pulse parameters cannot be driven (listed greyed)."
          data-help-disabled={standby ? STANDBY_HELP : !connected ? NOT_CONNECTED : 'TouchDesigner lists no parameter of that operator (yet).'}>
          {pars.map((p) => <option key={p.name} value={p.name} disabled={!p.drivable}>{p.label}{p.label !== p.name ? ` (${p.name})` : ''} · {p.kind ?? (p.reason ? 'cannot drive' : '—')}</option>)}
          {!pars.length && <option value="">{connected ? 'no parameters read' : 'not connected'}</option>}
        </select>
        <button className="tdb-btn cy small" disabled={standby || !chosen} onClick={doLink} data-help-title="LINK" data-help="Bind this lane to the parameter (saved with the project; it wins over the lane's name). A number gets the parameter's slider range; change it under RANGE."
          data-help-disabled={standby ? STANDBY_HELP : 'Pick an operator TouchDesigner lists and one of its parameters first.'}>LINK</button>
        {row?.from === 'saved' && <button className="tdb-btn small" disabled={standby} onClick={() => { try { unlinkLane(songId, lane.id); onClose(); } catch (e) { fail('UNLINK', e); } }}
          data-help-title="UNLINK" data-help="Forget this link. A lane named “<op> › <par>” then binds by its name again." data-help-disabled={STANDBY_HELP}>UNLINK</button>}
        <button className="tdb-btn small" onClick={onClose} data-help-title="CLOSE" data-help="Close the link editor.">CLOSE</button>
      </div>
      {row && (row.binding.kind === 'float' || row.binding.kind === 'int') && (
        <div className="tdb-pop-row">
          <span className="tdb-lbl">RANGE</span>
          <input className="tdb-field small num" value={lo ?? String(row.binding.lo)} disabled={standby} onChange={(e) => setLo(e.target.value)} onBlur={() => { if (lo !== null) { doRange(Number(lo), row.binding.hi); setLo(null); } }}
            data-help-title="LO" data-help="The parameter's value when the lane is at 0 (an integer: the first whole number it steps through). Saved as a LINK." data-help-disabled={standby ? STANDBY_HELP : undefined} />
          <span className="tdb-result">..</span>
          <input className="tdb-field small num" value={hi ?? String(row.binding.hi)} disabled={standby} onChange={(e) => setHi(e.target.value)} onBlur={() => { if (hi !== null) { doRange(row.binding.lo, Number(hi)); setHi(null); } }}
            data-help-title="HI" data-help="The parameter's value when the lane is at 1 (below LO runs it backwards; an integer: the last whole number it steps through). Saved as a LINK." data-help-disabled={standby ? STANDBY_HELP : undefined} />
        </div>
      )}
      {err && <span className="tdb-bad">{err}</span>}
    </div>
  );
}

function CreateLanes({ songId, target, sceneComp, onClose }: { songId: string; target: string | null; sceneComp: string | null; onClose: () => void }) {
  const connected = useTouchDesigner((s) => s.connected);
  const targetInspect = useTouchDesigner((s) => (target ? s.inspects[target] : undefined));
  const sceneInspect = useTouchDesigner((s) => (sceneComp ? s.inspects[sceneComp] : undefined));
  const [op, setOp] = useState(sceneComp ?? target ?? '');
  const inspect = useTouchDesigner((s) => s.inspects[op]);
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [err, setErr] = useState('');
  useEffect(() => {
    if (!connected || inspect) return;
    let live = true;
    inspectTdOp(op).catch((e) => { if (live) setErr(errText(e)); });
    return () => { live = false; };
  }, [connected, op, inspect]);
  const pars = inspect?.pars ?? [];
  const chosen = pars.filter((p) => p.drivable && picked[p.name]).map((p) => p.name);
  // the scene COMP and what is in it first (their lanes are named after the scene COMP), then the TARGET and its COMPs
  const ops = [...new Set([sceneComp, ...(sceneInspect?.children.map((c) => c.path) ?? []), target, ...(targetInspect?.children.map((c) => c.path) ?? [])].filter((x): x is string => !!x))];
  const range = (p: TdPar) => (p.kind === 'menu' ? `${p.menuNames?.length ?? 0} entries` : p.kind === 'toggle' ? 'on/off' : `${p.normMin}..${p.normMax}`);
  const create = () => {
    try { createTdLanes(songId, op, chosen); onClose(); } catch (e) { setErr(errText(e)); log('warn', 'touchdesigner', `CREATE LANES — ${errText(e)}`); }
  };
  return (
    <div className="tdb-link">
      <div className="tdb-pop-row">
        <span className="tdb-lbl">CREATE LANES FROM</span>
        <select className="tdb-sel" value={op} onChange={(e) => { setOp(e.target.value); setPicked({}); }} data-help-title="Operator" data-help="The song's scene COMP or a COMP inside it — its lanes are named after the scene COMP — or the TARGET COMP or a COMP inside it, whose parameters get lanes.">
          {ops.map((p) => <option key={p} value={p}>{p}</option>)}
        </select>
      </div>
      <div className="tdb-pick-list">
        {pars.map((p) => (
          <label key={p.name} className={`tdb-pick-par${p.drivable ? '' : ' off'}`} data-help-title={`${p.label} (${p.name})`} data-help={p.drivable ? `Tick to make a lane for it, LINKED to ${p.name} (${range(p)})${p.kind === 'float' ? ', a value lane' : ', a CHOICE lane that steps'}.` : `Cannot be driven: ${p.reason ?? 'not a number, toggle or menu'}.`}>
            <input type="checkbox" checked={!!picked[p.name]} disabled={!p.drivable} onChange={(e) => setPicked({ ...picked, [p.name]: e.target.checked })}
              data-help-title={p.label} data-help="Make a lane for this parameter." data-help-disabled={p.reason ?? 'This parameter cannot be driven.'} />
            <span className="tdb-pick-name">{p.label}{p.label !== p.name ? ` (${p.name})` : ''}</span>
            <span className="tdb-pick-type">{p.kind ?? 'text'} · {range(p)}</span>
          </label>
        ))}
        {!pars.length && <span className="tdb-empty">{connected ? (inspect ? 'This operator has no parameters StruKture can list.' : `Reading ${op}…`) : NOT_CONNECTED}</span>}
      </div>
      <div className="tdb-pop-row">
        <button className="tdb-btn cy" disabled={!chosen.length} onClick={create} data-help-title="CREATE" data-help="Make the ticked lanes in this song, each LINKED to its parameter and named short: “<scene COMP name> › <parameter>”, with the operator's path under the scene COMP in the middle for one inside it. A toggle, integer or menu becomes a CHOICE lane. A parameter a lane drives already is left out. One undo step."
          data-help-disabled="Tick at least one parameter.">CREATE {chosen.length || ''}</button>
        <button className="tdb-btn small" onClick={() => setPicked(Object.fromEntries(pars.filter((p) => p.drivable).map((p) => [p.name, true])))} disabled={!pars.some((p) => p.drivable)}
          data-help-title="ALL" data-help="Tick every parameter that can be driven." data-help-disabled="Nothing here can be driven.">ALL</button>
        <button className="tdb-btn small" onClick={onClose} data-help-title="CANCEL" data-help="Close without making lanes.">CANCEL</button>
      </div>
      {err && <span className="tdb-bad">{err}</span>}
    </div>
  );
}

function Inspector({ song, index, state, held, standby, rootGuess }: { song: Song; index: number; state: RowState; held: TdSceneSummary | undefined; standby: boolean; rootGuess: (songId: string) => string }) {
  const s = useTouchDesigner();
  useKeyframes((k) => k.rev);
  const id = song.id;
  const rec = tdRecord(id);
  const ctx = songContextFor(id);
  const len = ctx?.duration || song.dur || held?.length || 0;
  const fps = useSettings((x) => x.set.fps);
  const live = s.connected && s.status?.active?.id === id;
  const thumb = s.thumbs[id];
  const target = rec?.target ?? null;
  const targetInspect = target ? s.inspects[target] : undefined;
  const [pick, setPick] = useState<null | 'scene' | 'target'>(null);
  const [creating, setCreating] = useState(false);
  const [openLane, setOpenLane] = useState<string | null>(null);
  const [thumbOpen, setThumbOpen] = useState(false);
  const [at, setAt] = useState(String(rec?.thumbAt ?? held?.thumbAt ?? 5));
  const [thumbMsg, setThumbMsg] = useState('');
  // TouchDesigner's own status says what it previews (it survives a song switch, a re-init, a preview that ended itself)
  const previewing = s.connected && tdPreviewOf(s.status)?.id === id;
  const [armed, setArmed] = useState<string | null>(null);
  const moods = useMoods((m) => m.moods);
  const tried = useRef(new Set<string>());
  useEffect(() => {
    if (!s.connected || !target || targetInspect || tried.current.has(target)) return;
    tried.current.add(target);
    void inspectTdOp(target).catch(() => undefined);
  }, [s.connected, target, targetInspect]);

  const b = tdBindings(id);
  const lanes = ctx?.tracks ?? [];
  const rowOf = new Map(b.rows.map((r) => [r.lane.id, r]));
  const atNum = Number(at);
  const atOk = Number.isFinite(atNum) && atNum >= 0 && (!len || atNum <= len);
  const busy = s.busy;
  const write = (extra: string | null) => (standby ? STANDBY_HELP : busy ? busyHelp(busy) : extra);
  const thumbBlock = write(!s.connected ? NOT_CONNECTED : !held ? 'TouchDesigner holds no scene of this song yet — BAKE it first: TouchDesigner grabs a scene it holds.' : null);
  const bakeBlock = write(!s.connected ? NOT_CONNECTED : !rec?.sceneComp ? 'The song has no scene COMP — PICK one (or + ADD SCENE) first.' : null);
  // SHORTEN LANE NAMES: what it would change, from what TouchDesigner listed of the song's operators
  const shorten = tdShortenPlan(id);
  const shortenN = shorten.lanes.length + shorten.linkOnly.length;
  const shortenBlock = write(!s.connected ? NOT_CONNECTED : shortenN ? null
    : shorten.skipped.length ? `No lane to shorten that TouchDesigner has listed: ${shorten.skipped.map((x) => `${x.lane} — ${x.reason}`).join('; ')}.` : 'Every bound lane of this song has its short name (or a name of its own).');
  const rep = s.lastBake?.songId === id ? s.lastBake : null;
  // the scene COMP NEW SCENE COMP made for this song, while it is still the song's
  const newScene = s.lastNewScene?.songId === id && s.lastNewScene.path === rec?.sceneComp && (s.lastNewScene.template !== undefined || s.lastNewScene.warnings?.length || s.lastNewScene.note) ? s.lastNewScene : null;
  // what the last scene COMP change moved of this song's lanes, while that COMP is still the song's
  const repoint = s.lastRepoint?.songId === id && s.lastRepoint.to === rec?.sceneComp?.trim().replace(/\/+$/, '') ? s.lastRepoint : null;
  const foreign = tdForeignLanes(id);
  const wantLen = tdSetListLengths()[id] ?? null;
  const staleWhy = state !== 'STALE' || !held ? '' : held.startTc !== song.tcOffset ? `TouchDesigner has it at ${held.startTc}, the set list at ${song.tcOffset} — SEND TIMES moves it without baking.`
    : wantLen !== null && (held.length === null || Math.abs(held.length - wantLen) > 1e-6) ? `TouchDesigner ends it after ${fmtLen(held.length)}, the set list after ${fmtLen(wantLen)} (its end, or the next song's Start TC) — SEND TIMES sends the length without baking.`
      : s.status && held.rate !== s.status.rate ? `Baked at ${held.rate} fps; TouchDesigner runs at ${s.status.rate} fps now — BAKE again.`
        : 'The lanes, bindings or scene COMP changed since the bake (or its read-back did not verify) — BAKE again.';
  const leftOut = state === 'INCOMPLETE' ? rec?.bake?.leftOut ?? [] : [];
  // MOODS are not baked: the faders up that reshape a bound lane here, so what TouchDesigner plays is not news
  const boundKeys = new Set(b.rows.map((r) => trackKey(r.lane)));
  const moodsUp = moods.filter((m) => m.weight > 0 && Object.keys(m.mods).some((k) => boundKeys.has(k)));
  const liveWhy = tdLiveReason(s.status);
  const bake = () => {
    if (liveWhy && armed !== 'bake') { setArmed('bake'); window.setTimeout(() => setArmed((a) => (a === 'bake' ? null : a)), ARM_MS); return; }
    setArmed(null);
    bakeTdSong(id, { confirmLive: !!liveWhy }).catch((e) => {
      if (isLive(e)) { setArmed('bake'); window.setTimeout(() => setArmed((a) => (a === 'bake' ? null : a)), ARM_MS); } else if (useTouchDesigner.getState().actionError?.text !== errText(e)) actionFailed(`BAKE ${song.name}`, e);
    });
  };

  const grab = () => {
    setThumbMsg('');
    setTdThumbnail(id, atNum).catch((e) => setThumbMsg(errText(e)));
  };
  const preview = () => {
    setThumbMsg('');
    previewInTd(previewing ? null : id, previewing ? undefined : atOk ? atNum : 0).catch((e) => setThumbMsg(errText(e)));
  };

  return (
    <div className="tdb-insp">
      <div className="tdb-insp-pic">
        <Thumb url={thumb?.dataUrl}>
          {!thumb && <span className="tdb-thnone">{held?.thumb ? 'LOADING THE STILL…' : 'NO THUMBNAIL YET — SET THUMBNAIL… GRABS ONE IN TOUCHDESIGNER'}</span>}
        </Thumb>
        {thumb && <span className="tdb-result" data-help-title="Thumbnail" data-help="The still TouchDesigner grabbed of the scene, and the moment of the song it shows. It also shows in the set list and on the show strip.">still @ {fmtAt(thumb.at)} · grabbed by TouchDesigner</span>}
        <div className="tdb-row-btns">
          <button className={`tdb-btn${thumbOpen ? ' on' : ''}`} disabled={standby} onClick={() => setThumbOpen(!thumbOpen)}
            data-help-title="SET THUMBNAIL…" data-help="Choose the moment of the scene its still is taken at (5 s in unless you change it), then GRAB: TouchDesigner shows the scene there, renders one frame and keeps it beside the project. Allowed only while show timecode is stopped or held, so a grab never disturbs a running show."
            data-help-disabled={STANDBY_HELP}>SET THUMBNAIL…</button>
          <button className="tdb-btn" disabled={!!thumbBlock && !(previewing && s.connected && !standby)} onClick={preview}
            data-help-title={previewing ? 'STOP PREVIEW' : 'PREVIEW IN TD'} data-help={previewing ? 'End the preview TouchDesigner plays: its show clock drives the scenes again.' : "TouchDesigner plays the scene on its own time at the thumbnail's moment, apart from the show clock, so you can look at it in TouchDesigner. Refused while show timecode runs; a preview started while timecode was held ends by itself once timecode moves."}
            data-help-disabled={thumbBlock ?? undefined}>{previewing ? 'STOP PREVIEW' : 'PREVIEW IN TD'}</button>
        </div>
        {thumbOpen && (
          <div className="tdb-thumb-at">
            <span className="tdb-lbl">AT</span>
            <input className="tdb-field small num" value={at} inputMode="decimal" disabled={standby} onChange={(e) => setAt(e.target.value)}
              data-help-title="Thumbnail moment" data-help={`Seconds into the song the still is taken at (0 to ${fmtLen(len)}).`} data-help-disabled={STANDBY_HELP} />
            <span className="tdb-result">s</span>
            <button className="tdb-btn cy" disabled={!!thumbBlock || !atOk} onClick={grab}
              data-help-title="GRAB" data-help="TouchDesigner grabs the scene's picture at this moment and StruKture shows it here, in the set list and on the show strip. TouchDesigner refuses while show timecode runs and answers BUSY while another still is being made: its sentence shows here and in the LOG."
              data-help-disabled={thumbBlock ?? `The moment must be between 0 and ${fmtLen(len)}.`}>{busy === 'thumb' ? 'GRABBING…' : 'GRAB'}</button>
          </div>
        )}
        {thumbMsg && <span className="tdb-warn">TouchDesigner: {thumbMsg}</span>}
      </div>

      <div className="tdb-insp-main">
        <div className="tdb-insp-name">
          <b>{nn(index)} {song.name}</b>
          {live && <span className="tdb-live" data-help-title="LIVE" data-help="Timecode is inside this scene now: TouchDesigner plays it.">LIVE</span>}
          <span className={`tdb-state ${ST_CLASS[state]}`} data-help-title={state} data-help={ST_HELP[state]}>{state}</span>
        </div>
        {!s.connected && <span className="tdb-note">1 ⚙ CONNECTION to the component in TouchDesigner · 2 + ADD SCENE for each song · 3 LINK lanes to parameters (or CREATE LANES) · 4 BAKE (or BAKE ALL) · 5 SEND TIMES after a Start TC changes.</span>}
        <div className="tdb-kv">
          <span className="tdb-lbl">START TC</span>
          <StartTcField key={id} song={song} disabled={standby} length={len ? `${fmtLen(len)} · ends ${smpte(len, fps, song.tcOffset)}` : '—'} />
          <span className="tdb-lbl">SCENE COMP</span>
          <PathField key={`sc${id}`} value={rec?.sceneComp ?? ''} label="SCENE COMP" disabled={standby} disabledHelp={STANDBY_HELP}
            help="The COMP in TouchDesigner that is the song's look: it cooks while the scene plays (and in its pre-roll and tail) and is switched off otherwise. Type a path and press Enter, or PICK."
            onCommit={(v) => run(assignSceneComp(id, v), 'SCENE COMP')} />
          <span className="tdb-kv-btns">
            {rec?.sceneAssignedBy === 'td' && <FromTd at={rec.sceneAssignedAt} />}
            <button className={`tdb-btn small${pick === 'scene' ? ' on' : ''}`} disabled={standby} onClick={() => setPick(pick === 'scene' ? null : 'scene')}
              data-help-title="PICK" data-help="Pick the song's scene COMP from what TouchDesigner lists under the Scenes Root (or anywhere in the project)." data-help-disabled={STANDBY_HELP}>PICK</button>
          </span>
          <span className="tdb-lbl">TARGET</span>
          <PathField key={`tg${id}`} value={target ?? ''} label="TARGET" disabled={standby} disabledHelp={STANDBY_HELP}
            help="The COMP a lane's bare operator name is under (a lane “geo1 › tx” drives <target>/geo1 › tx), and where CREATE LANES looks. Lanes with a full path drive any operator."
            onCommit={(v) => run(setTarget(id, v))} />
          <span className="tdb-kv-btns">
            {targetInspect && <span className="tdb-result" data-help-title="Parameters" data-help="Parameters of the target TouchDesigner lists that a lane can drive.">{targetInspect.pars.filter((p) => p.drivable).length} pars</span>}
            <button className={`tdb-btn small${pick === 'target' ? ' on' : ''}`} disabled={standby} onClick={() => setPick(pick === 'target' ? null : 'target')}
              data-help-title="PICK" data-help="Pick the target COMP from what TouchDesigner lists." data-help-disabled={STANDBY_HELP}>PICK</button>
          </span>
        </div>
        <SceneOverlap songId={id} nameOf={songNameOf} block />
        <BindingsOutside songId={id} block />
        {newScene && (
          <span className="tdb-result" data-help-title="NEW SCENE COMP" data-help="What TouchDesigner made the song's scene COMP from, as it says, and what it noticed while making it (in its words, in the LOG too).">
            {newScene.template !== undefined && <>made by TouchDesigner from {templateLabel(newScene.template)}</>}
            {newScene.note && <span className="tdb-warn">{newScene.note}</span>}
            {newScene.warnings?.map((w, i) => <span key={i} className="tdb-warn tdb-td-warn">TouchDesigner: {w}</span>)}
          </span>
        )}
        {repoint && (
          <span className="tdb-result tdb-repoint" data-help-title="Lanes moved with the scene COMP" data-help="Giving the song another scene COMP moved its lanes bound to the old one, or inside it, to the same paths under the new one — checked against what TouchDesigner lists there, or unchecked when it did not answer (BAKE reads them) — and StruKture's own lane names followed. A lane whose parameter the new COMP lacks stays on the old one. A TARGET in the old scene COMP moves along the same way. One undo step with the scene COMP change; the LOG has it.">
            {repoint.moved.length > 0 && <>{repoint.moved.length} lane{repoint.moved.length === 1 ? '' : 's'} now drive{repoint.moved.length === 1 ? 's' : ''} {repoint.to}{repoint.moved.some((m) => !m.checked) ? ` (${repoint.moved.filter((m) => !m.checked).length} unchecked)` : ''}</>}
            {repoint.left.map((l) => <span key={l.lane} className="tdb-warn">{l.lane} still drives {l.op} › {l.par} — {l.reason}</span>)}
            {repoint.target && (repoint.target.reason ? <span className="tdb-warn">TARGET stays {repoint.target.from} — {repoint.target.reason}</span> : <span>{repoint.moved.length > 0 ? ' · ' : ''}TARGET now {repoint.target.to}{repoint.target.checked ? '' : ' (unchecked)'}</span>)}
          </span>
        )}
        {foreign.length > 0 && <span className="tdb-warn" data-help-title="Named for another scene COMP" data-help="These lanes are named like another song's scene COMP (“<its name> › …”) and bind to nothing here — copied from another song without their bindings? LINK each one to this song's parameter (or name it for this song's scene COMP); BAKE leaves them out until then.">NOT BOUND: {foreign.join(', ')} — named for another song's scene COMP: LINK them here.</span>}
        {pick && (
          <OpPicker key={pick} start={pick === 'scene' ? rootGuess(id) : (target ?? rec?.sceneComp ?? rootGuess(id))} what={pick === 'scene' ? 'SCENE COMP' : 'TARGET'} onClose={() => setPick(null)}
            onPick={(p) => { setPick(null); if (pick === 'scene') run(assignSceneComp(id, p), 'SCENE COMP'); else run(setTarget(id, p)); }} />
        )}

        <div className="tdb-lbl">LANES → PARS <span className="tdb-result">· {b.rows.filter((r) => !r.problem).length} of {lanes.length} bound</span></div>
        <div className="tdb-lanes">
          {lanes.map((lane, i) => {
            const row = rowOf.get(lane.id);
            const cls = row ? (row.problem ? 'prob' : 'ok') : 'free';
            const label = trackLabel(lane, i);
            const p = parseTdLaneName(label);
            const short = p ? `${p.op.split('/').pop()} › ${p.par}` : label;
            return (
              <button key={lane.id} className={`tdb-lane ${cls}${openLane === lane.id ? ' open' : ''}`} onClick={() => setOpenLane(openLane === lane.id ? null : lane.id)}
                data-help-title={label}
                data-help={row ? (row.problem ? `${PROBLEM[row.problem](row)}. Click to LINK it again.` : `Drives ${row.binding.op} › ${row.binding.par}${row.binding.kind === 'float' ? ` on ${row.binding.lo}..${row.binding.hi}` : ` (${row.binding.kind}, stepped)`} — ${row.from === 'name' ? 'bound by its name' : 'LINKED by hand'}.${row.alt ? ` Its name reads two ways: ${row.binding.op} under the TARGET (taken, as such a name read before the short names) and ${row.alt} in the scene COMP — LINK it to choose.` : ''} Click to change it.`) : 'Not bound to a TouchDesigner parameter (its name names none: “<scene COMP> › <parameter>” or “<op> › <par>”): click to LINK it by hand.'}>
                {row && !row.problem ? short : label}
              </button>
            );
          })}
          {!lanes.length && <span className="tdb-result">The song has no KEYFRAMES lanes yet — CREATE LANES, or add lanes in KEYFRAMES.</span>}
        </div>
        {openLane && lanes.find((l) => l.id === openLane) && (
          <LinkEditor key={openLane} songId={id} lane={lanes.find((l) => l.id === openLane)!} label={tdLaneLabel(lanes, openLane)} row={rowOf.get(openLane)} target={target} standby={standby} onClose={() => setOpenLane(null)} />
        )}

        <div className="tdb-row-btns">
          <button className={`tdb-btn${creating ? ' on' : ''}`} disabled={standby || (!target && !rec?.sceneComp) || !s.connected} onClick={() => setCreating(!creating)}
            data-help-title="CREATE LANES…" data-help="Make KEYFRAMES lanes from the parameters of the scene COMP, the TARGET or a COMP inside either: numbers as value lanes with their ranges, toggles and menus as CHOICE lanes, each LINKED and named short — “<scene COMP name> › <parameter>”."
            data-help-disabled={standby ? STANDBY_HELP : !s.connected ? NOT_CONNECTED : 'Give the song a SCENE COMP or a TARGET first.'}>CREATE LANES…</button>
          <button className="tdb-btn" disabled={!!shortenBlock} onClick={() => run(shortenTdLaneNames(id), 'SHORTEN LANE NAMES')}
            data-help-title="SHORTEN LANE NAMES" data-help={`Give the song's lanes made before the short names (“<op> › <par> [lo..hi]”) the short ones — “<scene COMP name> › <parameter>” — after storing each one's binding exactly as it binds now: a bake makes the same keys, under the new names (BAKE again so TouchDesigner shows them). Reads the song's operators from TouchDesigner first. One undo step.${shortenN ? ` ${shortenN} lane${shortenN === 1 ? '' : 's'} now.` : ''}`}
            data-help-disabled={shortenBlock ?? undefined}>SHORTEN LANE NAMES</button>
          <button className={`tdb-btn ${armed === 'bake' ? 'warn' : 'pk'}`} disabled={!!bakeBlock} onClick={bake}
            data-help-title="BAKE" data-help="Bake the song's bound lanes as TouchDesigner's own keys, as the song keeps them: every frame at TouchDesigner's rate is checked against the lanes (within 0.01 % of each parameter's range) before anything is sent, the scene swaps in whole (the old one plays until the new one is in), then TouchDesigner's own values are read back and compared. MOODS are not baked — a fader is a live layer. A lane TouchDesigner cannot take is left out and named (INCOMPLETE); a song with no linked lane bakes a scene that only switches its COMP on. While TouchDesigner plays the show it asks for a second click: a bake can drop frames there."
            data-help-disabled={bakeBlock ?? undefined}>{busy === 'bake' ? 'BAKING…' : armed === 'bake' ? 'BAKE NOW' : 'BAKE'}</button>
        </div>
        {armed === 'bake' && liveWhy && <span className="tdb-warn">{liveWhy} — show is running: click BAKE NOW to bake anyway.</span>}
        {moodsUp.length > 0 && <span className="tdb-note">MOODS up — not baked: {moodsUp.map((m) => `${m.name} ${Math.round(m.weight * 100)} %`).join(', ')} reshape{moodsUp.length === 1 ? 's' : ''} lanes here as StruKture plays them; TouchDesigner plays the keys as the song keeps them.</span>}
        {creating && (target || rec?.sceneComp) && <CreateLanes songId={id} target={target} sceneComp={rec?.sceneComp ?? null} onClose={() => setCreating(false)} />}

        <div className="tdb-lbl">BAKE</div>
        {rec?.bake
          ? <span className={`tdb-result${rec.bake.verified ? ' ok' : ''}`} data-help-title="Last bake" data-help="The last bake StruKture made of this song: when, how many channels and keys, the worst difference the audit found (a share of a parameter's range) and whether TouchDesigner's read-back matched.">
            baked {clockTime(rec.bake.at)} · {rec.bake.channels} ch · {rec.bake.keys.toLocaleString()} keys · worst {fmtE(rec.bake.worstError)} · {rec.bake.verified ? 'read back ✓' : rec.bake.leftOut?.length ? `INCOMPLETE — ${rec.bake.leftOut.length} lane${rec.bake.leftOut.length === 1 ? '' : 's'} left out` : 'NOT VERIFIED'}</span>
          : <span className="tdb-result">Not baked from this project yet.</span>}
        {rep?.verified && <span className="tdb-result">TouchDesigner read back at {rep.verified.samples.toLocaleString()} moments · largest difference {fmtE(rep.verified.maxDifference)} of a range{rep.timed ? ` · ${rep.timed} frames at a jump` : ''}</span>}
        {(rep && rep.refused.length ? rep.refused : leftOut).map((x) => <span key={x.lane} className="tdb-warn">left out {x.lane}: {x.reason}</span>)}
        {rep?.sidecar && <span className="tdb-warn">It plays, but {rep.sidecar}</span>}
        {rep?.warnings?.map((w, i) => <span key={i} className="tdb-warn tdb-td-warn" data-help-title="TouchDesigner says" data-help="What the component noticed about the scene it took, in its words. The scene plays all the same; the LOG has it too.">TouchDesigner: {w}</span>)}
        {rep?.notes?.map((n, i) => <span key={`n${i}`} className="tdb-warn tdb-bake-note" data-help-title="Lanes to look at" data-help="What StruKture noticed about the song's lanes at the bake: lanes driving operators outside the scene COMP, a name that reads two ways, lanes named for another song's scene COMP. The scene was baked all the same; the LOG has it too.">{n}</span>)}
        {rep?.error && <span className="tdb-bad">{rep.error}</span>}
        {held && <span className="tdb-result">TouchDesigner holds {held.channels} channel{held.channels === 1 ? '' : 's'} · {held.keys.toLocaleString()} keys · baked {clockTime(held.bakedAt)} at {held.rate} fps</span>}
        {staleWhy && <span className="tdb-warn">{staleWhy}</span>}
        {held?.editedInTd && <span className="tdb-warn">Its keys were edited in TouchDesigner's Animation Editor — the next BAKE overwrites them.</span>}
        {held && held.missing.length > 0 && <span className="tdb-warn">TouchDesigner cannot find what these drive: {held.missing.map((c) => rec?.bake?.lanes?.[c] ?? c).join(', ')}</span>}
      </div>
    </div>
  );
}

function StrayInspector({ h, standby }: { h: TdSceneSummary; standby: boolean }) {
  const thumb = useTouchDesigner((s) => s.thumbs[h.id]);
  const busy = useTouchDesigner((s) => s.busy);
  return (
    <div className="tdb-insp">
      <div className="tdb-insp-pic">
        <Thumb url={thumb?.dataUrl}>{!thumb && <span className="tdb-thnone">NO THUMBNAIL</span>}</Thumb>
      </div>
      <div className="tdb-insp-main">
        <div className="tdb-insp-name"><b>{h.name}</b><span className="tdb-state st-stray" data-help-title="NOT IN SET LIST" data-help={ST_HELP['NOT IN SET LIST']}>NOT IN SET LIST</span></div>
        <div className="tdb-kv">
          <span className="tdb-lbl">START TC</span><span className="tdb-field">{h.startTc}</span><span className="tdb-result">{fmtLen(h.length)}</span>
          <span className="tdb-lbl">SCENE COMP</span><span className="tdb-field small">{h.sceneComp || '—'}</span><span />
        </div>
        <span className="tdb-note">TouchDesigner holds this scene, but no song in this set list has its id ({h.id}): a re-bounced song gets a new id, a removed song leaves its scene behind, and another StruKture project may bake into the same TouchDesigner. BAKE ALL removes it after naming it; REMOVE does now.</span>
        <div className="tdb-row-btns">
          <button className="tdb-btn warn" disabled={standby || !!busy} onClick={() => run(removeTdScene(h.id))}
            data-help-title="REMOVE" data-help={`TouchDesigner forgets the scene ${h.name} and its backup file beside the project.`} data-help-disabled={standby ? STANDBY_HELP : busyHelp(busy)}>REMOVE</button>
        </div>
      </div>
    </div>
  );
}

// ---------- the panel ----------

export function TouchDesignerBridgePanel() {
  const s = useTouchDesigner();
  const kfRev = useKeyframes((k) => k.rev);
  const songs = useApp((a) => a.songs);
  const activeIdx = useApp((a) => a.activeSong);
  const fps = useSettings((x) => x.set.fps);
  const standby = useStandby();
  const [adding, setAdding] = useState(false);
  const [confirm, setConfirm] = useState<{ id: string; name: string }[] | null>(null);
  const [armedAll, setArmedAll] = useState(false);
  const [armedScenes, setArmedScenes] = useState(false);
  // what new scene COMPs are made from (NEW SCENE COMP and ADD SCENES FOR ALL SONGS share it)
  const [template, setTemplate] = useState<TdSceneTemplate>(true);

  const list = useMemo(() => songs.filter((x) => !x.filler), [songs]);
  const scenes = s.status?.scenes;
  const recSig = list.map(recordSig).join('\n');
  const scenesSig = (scenes ?? []).map((x) => `${x.id}|${x.bakeVersion}|${x.startTc}|${x.rate}|${x.length}`).join(';');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const states = useMemo(() => tdSongStates(), [kfRev, recSig, scenesSig, s.status?.rate, s.inspects, fps, songs]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const strays = useMemo(() => plannedRemovals(), [scenesSig, songs]);
  const thumbSig = (scenes ?? []).map((x) => `${x.id}:${x.thumb ? 1 : 0}:${x.thumbAt ?? ''}`).join(';');
  useEffect(() => { if (s.connected && thumbSig) void loadTdThumbs(); }, [s.connected, thumbSig]);

  const heldOf = (id: string) => scenes?.find((x) => x.id === id);
  const activeId = songs[activeIdx]?.id;
  const selected = s.selected && (list.some((x) => x.id === s.selected) || strays.some((x) => x.id === s.selected))
    ? s.selected : (list.find((x) => x.id === activeId)?.id ?? list[0]?.id ?? null);
  const rowState = (song: Song): RowState => (!tdRecord(song.id)?.sceneComp && !heldOf(song.id) ? 'NO SCENE' : states[song.id] ?? 'NOT BAKED');

  const entries: StripEntry[] = [
    ...list.filter((x) => tdRecord(x.id)?.sceneComp || heldOf(x.id)).map((x) => ({
      id: x.id, name: x.name, tc: x.tcOffset, start: tdStartSec(x.tcOffset, fps), len: songContextFor(x.id)?.duration || x.dur || heldOf(x.id)?.length || 0, stray: false,
    })),
    ...strays.map((x) => { const h = heldOf(x.id); return { id: x.id, name: x.name, tc: h?.startTc ?? '', start: h?.startSec ?? 0, len: h?.length ?? 0, stray: true }; }),
  ];

  const rootGuess = (songId: string): string => {
    const own = tdRecord(songId)?.sceneComp;
    if (own) return parentOf(own);
    const other = [...list.map((x) => tdRecord(x.id)?.sceneComp), ...(scenes ?? []).map((x) => x.sceneComp)].find((p) => p && p.startsWith('/'));
    return other ? parentOf(other) : '/project1';
  };

  const baked = list.filter((x) => states[x.id] === 'BAKED').length;
  const stale = list.filter((x) => states[x.id] === 'STALE').length;
  const withScene = list.filter((x) => !x.missing && tdRecord(x.id)?.sceneComp).length;
  const busy = s.busy;
  const writeBlock = (extra: string | null) => (standby ? STANDBY_HELP : busy ? busyHelp(busy) : extra);
  const allBlock = writeBlock(!s.connected ? NOT_CONNECTED : !withScene ? 'No set-list song has a scene yet — + ADD SCENE first.' : null);
  const timesBlock = writeBlock(!s.connected ? NOT_CONNECTED : !scenes?.length ? 'TouchDesigner holds no scene yet — BAKE first.' : null);
  const liveWhy = tdShowRunning(s.status) ? tdLiveReason(s.status) : null;
  const armAll = () => { setArmedAll(true); window.setTimeout(() => setArmedAll(false), ARM_MS); };
  const doBakeAll = (confirmRemove: boolean) => {
    setArmedAll(false);
    bakeTdAll({ confirmRemove, confirmLive: !!liveWhy }).catch((e) => { if (isLive(e)) armAll(); else if (useTouchDesigner.getState().actionError?.text !== errText(e)) actionFailed('BAKE ALL', e); });
  };
  const bakeAll = () => {
    if (liveWhy && !armedAll) { armAll(); return; }
    const rm = plannedRemovals();
    if (rm.length) { setArmedAll(false); setConfirm(rm); } else doBakeAll(false);
  };
  const all = s.lastBakeAll;
  const nameOf = (id: string) => songs.find((x) => x.id === id)?.name ?? scenes?.find((x) => x.id === id)?.name ?? id;
  // ADD SCENES FOR ALL SONGS: a second click while TouchDesigner plays the show
  const noScene = list.filter((x) => !tdRecord(x.id)?.sceneComp).length;
  const scenesBlock = writeBlock(!s.connected ? NOT_CONNECTED : !noScene ? 'Every set-list song has a scene COMP.' : null);
  const scenesLive = tdShowRunning(s.status) ? tdLiveReason(s.status, TD_ADD_SCENES_HOLDS) : null;
  const armScenes = () => { setArmedScenes(true); window.setTimeout(() => setArmedScenes(false), ARM_MS); };
  const addScenes = () => {
    if (scenesLive && !armedScenes) { armScenes(); return; }
    setArmedScenes(false);
    addTdScenesForAll({ confirmLive: !!scenesLive, template }).catch((e) => { if (isLive(e)) armScenes(); else if (useTouchDesigner.getState().actionError?.text !== errText(e)) actionFailed('ADD SCENES', e); });
  };
  const adds = s.lastAddScenes;

  const selSong = list.find((x) => x.id === selected);
  const selStray = !selSong && selected ? heldOf(selected) : undefined;
  const rateOff = tdShowRateMismatch(s.status, fps);
  // the thumbnail boxes keep the shape of TouchDesigner's output (16:9 until it says)
  const output = s.connected ? tdOutputOf(s.status) : null;

  return (
    <div className="tdb-body" style={{ '--tdb-ar': String(output?.ratio ?? 16 / 9) } as CSSProperties}>
      <TitleBar />
      {s.opening && !s.connected && <OpeningNote path={s.opening} />}
      {s.error && !s.connected && (
        <div className="tdb-error">
          <span>{s.error}</span>
          <button className="tdb-btn small" onClick={() => useTouchDesigner.setState({ error: '' })} data-help-title="Dismiss" data-help="Hide this message (it stays in the LOG).">✕</button>
        </div>
      )}
      {s.actionError && (
        <div className="tdb-error">
          <span>{s.actionError.action}: {s.actionError.text}</span>
          <button className="tdb-btn small" onClick={() => useTouchDesigner.setState({ actionError: null })} data-help-title="Dismiss" data-help="Hide this message (it stays in the LOG). It is what the last action got back, not the connection's state.">✕</button>
        </div>
      )}
      {s.connected && s.status?.status && <div className="tdb-statusline" data-help-title="TouchDesigner says" data-help="The component's own status sentence: it names what to fix, and is empty when all is well.">{s.status.status}</div>}
      {s.connected && rateOff && (
        <div className="tdb-statusline" data-help-title="SHOW RATE" data-help="The component bakes and plays scenes at its Show Rate (its SETTINGS › CLOCK), one scene frame each timecode frame. Set it to the set list's timecode rate, press MATCH there so TouchDesigner cooks one frame a show frame, then BAKE ALL: the scenes are baked again at that rate.">{tdShowRateHint(rateOff)}</div>
      )}
      {s.connected && s.setlistTooOld && (
        <div className="tdb-statusline">
          <span data-help-title="SET LIST" data-help="StruKture sends the set list to the Strukture Timeline component on every connect and whenever it changes, and takes the scene COMPs given to songs in TouchDesigner. This component is too old to take it: everything else works, but scene COMPs set in TouchDesigner do not come back here. GET COMPONENT shows the new strukture_timeline.tox: load it into the project in place of this one, then CONNECT again.">This Strukture Timeline is too old to take the set list (scene COMPs set in TouchDesigner do not come back) — GET COMPONENT. </span>
          <button className="tdb-btn small cy" onClick={() => { void revealTdComponent(); }}
            data-help-title="GET COMPONENT" data-help="Show strukture_timeline.tox in File Explorer: drag it into the TouchDesigner project in place of the old one, switch its Server on and save the project.">GET COMPONENT</button>
        </div>
      )}
      {s.progress && (busy === 'bake' || busy === 'bakeAll' || busy === 'scenes') && (
        <div className="tdb-progress">
          <div className="tdb-pbar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={s.progress.pct}><div style={{ width: `${s.progress.pct}%` }} /></div>
          <span className="tdb-pct">{s.progress.pct} %</span>
          <span className="tdb-ptext">{s.progress.text}</span>
        </div>
      )}
      <ShowStrip entries={entries} selected={selected} />
      <div className="tdb-main">
        <div className="tdb-list">
          <div className="tdb-list-head"><span className="tdb-lbl">SET LIST</span><em>{list.length} song{list.length === 1 ? '' : 's'} · {baked} baked{stale ? ` · ${stale} stale` : ''}</em></div>
          <div className={`tdb-rows${s.connected ? '' : ' off'}`} data-standby-ok="">
            {list.map((song, i) => {
              const st = rowState(song);
              const live = s.connected && s.status?.active?.id === song.id;
              return (
                <div key={song.id} className={`tdb-row${selected === song.id ? ' on' : ''}${st === 'NO SCENE' ? ' dim' : ''}`} onClick={() => selectTdSong(song.id)}
                  data-help-title={song.name} data-help={`${song.name} · Start TC ${song.tcOffset} · ${st}: ${ST_HELP[st]}${s.connected ? '' : ' (TouchDesigner is not connected, so what it holds is not known.)'} Click to show it in the inspector.`}>
                  <span className="tdb-row-n">{nn(i)}</span>
                  <Thumb url={s.thumbs[song.id]?.dataUrl} />
                  <span className="tdb-row-name">{song.name}{tdRecord(song.id)?.sceneAssignedBy === 'td' && <FromTd at={tdRecord(song.id)?.sceneAssignedAt} />}{live && <span className="tdb-live">LIVE</span>}
                    <GpuState comp={tdRecord(song.id)?.sceneComp} />
                    <SceneOverlap songId={song.id} nameOf={nameOf} />
                    <BindingsOutside songId={song.id} /></span>
                  <span className="tdb-row-tc">{song.tcOffset}</span>
                  <span className={`tdb-state ${ST_CLASS[st]}`}>{st}</span>
                </div>
              );
            })}
            {!list.length && <div className="tdb-empty">The set list has no songs yet. Add songs in SET LIST; each one can have a scene in TouchDesigner.</div>}
            {strays.length > 0 && <div className="tdb-sub">NOT IN SET LIST</div>}
            {strays.map((x) => {
              const h = heldOf(x.id);
              return (
                <div key={x.id} className={`tdb-row stray${selected === x.id ? ' on' : ''}`} onClick={() => selectTdSong(x.id)} data-help-title={x.name} data-help={`${x.name}: ${ST_HELP['NOT IN SET LIST']}`}>
                  <span className="tdb-row-n">—</span>
                  <Thumb url={s.thumbs[x.id]?.dataUrl} />
                  <span className="tdb-row-name">{x.name}<span className="tdb-row-sub">{h?.startTc ?? ''}</span></span>
                  <span className="tdb-state st-stray">NOT IN SET LIST</span>
                  <button className="tdb-btn small warn" disabled={standby || !!busy} onClick={(e) => { e.stopPropagation(); run(removeTdScene(x.id)); }}
                    data-help-title="REMOVE" data-help={`TouchDesigner forgets the scene ${x.name} (its song is not in this set list) and its backup file beside the project.`}
                    data-help-disabled={standby ? STANDBY_HELP : busyHelp(busy)}>REMOVE</button>
                </div>
              );
            })}
          </div>
          <div className="tdb-actions">
            <button className={`tdb-btn${adding ? ' on' : ''}`} disabled={standby} onClick={() => { setAdding(!adding); setConfirm(null); }}
              data-help-title="+ ADD SCENE" data-help="Give a set-list song a scene: pick the song, then its scene COMP in TouchDesigner (PICK) or let TouchDesigner make one (NEW SCENE COMP, from the template chosen beside it). A scene with no lanes, once baked, only switches its COMP on."
              data-help-disabled={STANDBY_HELP}>+ ADD SCENE</button>
            <button className={`tdb-btn${armedScenes ? ' warn' : ''}`} disabled={!!scenesBlock} onClick={addScenes}
              data-help-title="ADD SCENES FOR ALL SONGS" data-help={`TouchDesigner makes a new scene COMP for every set-list song without one (${noScene} now), named after the song under the component's Scenes Root — from the template chosen beside it (DEFAULT, 2D, 3D, CUSTOM or EMPTY) — one song at a time, and each becomes the song's scene COMP. Songs with one are left as they are; FILLER slots have none. What was made, skipped or refused shows below and in the LOG. While TouchDesigner plays the show it asks for a second click: making COMPs can drop frames there.`}
              data-help-disabled={scenesBlock ?? undefined}>{busy === 'scenes' ? 'ADDING SCENES…' : armedScenes ? 'ADD SCENES NOW' : 'ADD SCENES FOR ALL SONGS'}</button>
            <TemplateChoice value={template} onChange={setTemplate} disabled={standby || busy === 'scenes'} disabledHelp={standby ? STANDBY_HELP : busyHelp(busy)} />
            <button className={`tdb-btn ${armedAll ? 'warn' : 'cy'}`} disabled={!!allBlock} onClick={bakeAll}
              data-help-title="BAKE ALL" data-help="Bake every set-list song that has a scene, in set-list order, then send the order, Start TCs and lengths. TouchDesigner ends up matching the set list exactly: scenes of songs no longer in it are removed — named first, and only after you confirm. Stops at the first song TouchDesigner does not answer for, and marks nothing baked that was not verified. While TouchDesigner plays the show it asks for a second click: a bake can drop frames there."
              data-help-disabled={allBlock ?? undefined}>{busy === 'bakeAll' ? 'BAKING ALL…' : armedAll ? 'BAKE ALL NOW' : 'BAKE ALL'}</button>
            <button className="tdb-btn" disabled={!!timesBlock} onClick={() => run(sendTdTimes())}
              data-help-title="SEND TIMES" data-help="Send the set list's order, every Start TC and every length to the scenes TouchDesigner holds, without baking keys again — after Start TCs or the set list changed. A scene's length runs to the next set-list song's Start TC at most, whether that song has a scene or not, so TouchDesigner never plays a scene on into the next song."
              data-help-disabled={timesBlock ?? undefined}>SEND TIMES</button>
          </div>
          {armedAll && liveWhy && <span className="tdb-warn">{liveWhy} — show is running: click BAKE ALL NOW to bake every song anyway.</span>}
          {armedScenes && scenesLive && <span className="tdb-warn">{scenesLive} — show is running: click ADD SCENES NOW to make them anyway.</span>}
          {adds && busy !== 'scenes' && (
            <div className={`tdb-allsum${adds.failed.length || adds.stoppedAt ? ' bad' : ''}`}>
              ADD SCENES — {adds.made.length} made · {adds.skipped.length} skipped · {adds.failed.length} failed{adds.stoppedAt ? ` · TouchDesigner stopped answering at ${nameOf(adds.stoppedAt)}` : ''}
              {adds.failed.map((x) => <div key={x.songId}>{x.name}: {x.error}</div>)}
              {adds.made.filter((x) => x.warnings?.length).map((x) => <div key={x.songId} className="tdb-td-warn">{x.name} — TouchDesigner: {x.warnings!.join('; ')}</div>)}
            </div>
          )}
          {confirm && (
            <div className="tdb-confirm">
              <span>BAKE ALL bakes the {withScene} set-list song{withScene === 1 ? '' : 's'} with a scene, in set-list order, and sends every Start TC. It also <b>removes {confirm.length} scene{confirm.length === 1 ? '' : 's'}</b> TouchDesigner holds of songs no longer in this set list: <b>{confirm.map((x) => x.name).join(', ')}</b>.</span>
              <div className="tdb-row-btns">
                <button className="tdb-btn warn" disabled={!!allBlock} onClick={() => { setConfirm(null); doBakeAll(true); }}
                  data-help-title="BAKE ALL AND REMOVE" data-help={`Remove ${confirm.map((x) => x.name).join(', ')} from TouchDesigner, then bake every set-list song with a scene and send the Start TCs.`}
                  data-help-disabled={allBlock ?? undefined}>BAKE ALL AND REMOVE</button>
                <button className="tdb-btn small" onClick={() => setConfirm(null)} data-help-title="CANCEL" data-help="Change nothing: no scene is removed and nothing is baked.">CANCEL</button>
              </div>
            </div>
          )}
          {adding && <AddScene list={list} rootGuess={() => rootGuess('')} standby={standby} template={template} onTemplate={setTemplate} onClose={() => setAdding(false)} />}
          {all && busy !== 'bakeAll' && (
            <div className={`tdb-allsum${all.stoppedAt || all.timesError || all.reports.some((r) => !r.ok) ? ' bad' : ''}`}>
              {all.stoppedAt === 'confirm' ? 'BAKE ALL waited: scenes of songs no longer in the set list would be removed.'
                : `BAKE ALL — ${all.reports.filter((r) => r.ok).length} of ${all.reports.length} baked · ${all.removed.length} removed · ${all.skipped.length} skipped${all.stoppedAt ? ` · stopped at ${nameOf(all.stoppedAt)}: ${all.stopReason ?? 'TouchDesigner did not answer'}` : ''}`}
              {all.reports.filter((r) => !r.ok).map((r) => <div key={r.songId}>{nameOf(r.songId)}: {r.error}</div>)}
              {all.timesError && <div>The set list's order, Start TCs and lengths did not go over ({all.timesError}) — SEND TIMES.</div>}
            </div>
          )}
        </div>
        {selSong
          ? <Inspector key={selSong.id} song={selSong} index={list.indexOf(selSong)} state={rowState(selSong)} held={heldOf(selSong.id)} standby={standby} rootGuess={rootGuess} />
          : selStray
            ? <StrayInspector key={selStray.id} h={selStray} standby={standby} />
            : <div className="tdb-insp"><span className="tdb-note">Pick a song in the set list to see its scene.</span></div>}
      </div>
    </div>
  );
}

