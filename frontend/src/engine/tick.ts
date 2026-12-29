import { gridBarBeatAt, bpmAt } from './tempoMap';
/**
 * rAF loop. Moves playheads and readouts by touching DOM nodes directly
 * (no React re-render per frame), exactly like the prototype's `tick()`.
 * Canvases register a redraw callback and are redrawn only when `dirty`;
 * the waveform additionally redraws every frame while following the playhead.
 */
import { applyLoop, duration, isScrubbing, now, onReachedEnd, useTransport } from './clock';
import { E } from './state';
import { specBuilding } from './bands';
import { trackValueAt } from './keyframes';
import { compiledGateOf, frameIndex, mappings, oscMonitor, routeIntsOf, routeLive, routingStreaming, routingTick } from './routing';
import { wholeNumber } from './routeInts';
import { gateFrame } from './gateRuntime';
import { gateWhyShort } from './gateState';
import { logOnce } from '@/log/log';
import { cueProgress } from './cues';
import { secAt } from './analysis';
import { wfPlayheadFrac } from './draw';
import { noteLiveValue, notesFollow, notesPlayheadX, updateActiveNotes } from './drawNotes';
import { kfPlayheadX } from './drawKf';
import { currentRtVals, rtLive, RT_LANES } from './realtime';
import { routedRtLanes, rtLastPacket } from './routing';
import { analyzerPlugins, analyzerVal, fullKey } from './analyzers';
import { lastEventText, nextInBars } from './perform';
import { livePushFrame, liveRunning } from './live';
import { transportOutTick } from './transportOut';
import { fillerLoopSec, fillerRunning, fillerTick } from './fillers';
import { kfFollow } from './kfView';
import { noteFrame } from './machineHealth';
import { hooks as backupHooks } from './backupHooks';
import { fmt, smpte } from '@/time/smpte';
import { useSettings } from '@/settings/settings';
import { useApp } from '@/store/app';
import { uiZoom } from '@/shell/uiScale';
import { skinVar } from '@/theme/skin';
import { setMeter, setStyle, setText } from './domWrite';

type RefKey = 'tempo_bpm' | 'top_bpm' | 'time' | 'smpte' | 'secname' | 'tc_gen' | 'oscmon' | 'secprog' | 'nextin' | 'phrnum' | 'lastev' | 'pf_time' | 'pf_smpte' | 'rt_osc'
  | `ph_${string}` | `b${number}` | `pf_b${number}` | `rt_${string}` | `rtm_${string}` | `rtv_${string}`
  | `extm_${string}` | `extv_${string}` | `extst_${string}`
  | `sncd_${string}` | `sncv_${string}` | `snct_${string}` | `kftv_${string}` | `map_${string}` | `mapio_${string}` | `mapg_${string}` | `cuep_${string}` | `cues_${string}`;
const refs = new Map<string, HTMLElement>();
const drawers = new Map<string, () => void>();
/**
 * Where the playhead stood — its time and posRev — when a frame last drew every drawer that paints it (the spectrum, the
 * LYRICS live word): a full frame, a note frame or a time frame. null once one of them drew alone somewhere else since (a
 * paused scrub's spectrum, playback), so the canvases no longer all show that place.
 */
let timeShownAt: { t: number; pos: number } | null = null;
const playheadNow = () => ({ t: now(), pos: useTransport.getState().posRev });
/** A drawer that paints the playhead time drew by itself: the rest may still show where timeShownAt says, it may not. */
function timeDrawnAlone(key: string): void {
  if ((key !== 'analysis' && key !== 'lyrics') || !timeShownAt) return;
  const p = playheadNow();
  if (p.t !== timeShownAt.t || p.pos !== timeShownAt.pos) timeShownAt = null;
}
let dirty = true;
let raf = 0;
/** the plugin status lines in REALTIME refresh at 4 Hz, the meters every frame */
let extStatusAt = 0;

export function registerRef(key: RefKey, el: HTMLElement | null): void {
  if (el) refs.set(key, el); else refs.delete(key);
  dirty = true;
}

/**
 * Readouts with a reader of their own (the TIMECODE tiles' digits [0.59.0]): every frame the loop asks each reader for
 * its text and writes it when it changed. One loop for the whole app — a component's own requestAnimationFrame would be
 * a second one. Registering marks nothing dirty: a readout is its own element's text, no canvas shows it. The reader is
 * the caller's (no import here: tick.ts stays out of the timecode engine's import tree).
 */
const readouts = new Map<HTMLElement, { read: () => string; last: string }>();
export function registerReadout(el: HTMLElement, read: (() => string) | null): void {
  if (read) readouts.set(el, { read, last: el.textContent ?? '' }); else readouts.delete(el);
}

/**
 * Every-frame hooks [0.61.1]: a panel's own view that moves with the playhead (the SHOTZ panel's playhead line and its
 * FOLLOW) - run on every frame of the one loop, playing or paused, after the app's own playheads. Unlike a drawer, a hook
 * never waits for a dirty frame: it moves a line, it repaints nothing.
 */
const frameHooks = new Map<string, () => void>();
export function registerFrameHook(key: string, fn: (() => void) | null): void {
  if (fn) frameHooks.set(key, fn); else frameHooks.delete(key);
}

export function registerDrawer(key: string, fn: (() => void) | null): void {
  if (fn) drawers.set(key, fn); else drawers.delete(key);
  dirty = true;
}

/**
 * True when the canvases that paint the playhead time show where it stands now: the last frame that drew all of them drew
 * them at this time and this posRev (every paused seek, scrub start / end and reset bumps it), and none drew alone
 * elsewhere since. A stamp of full frames alone was not this: a partial frame — a paused scrub's spectrum, a note
 * crossing, the BPM editor's time layers — could draw the spectrum at 7.5, and a reset put the playhead back on the
 * stamp's 0.
 */
function timeLayersShowPlayhead(): boolean {
  if (!timeShownAt) return false;
  const p = playheadNow();
  return p.t === timeShownAt.t && p.pos === timeShownAt.pos;
}

let timeStaleAsk = false;
/**
 * A commit whose only news no drawer reads (useCommitFrame): the full frame 0.24.0 gave it on the next tick, unless that
 * tick finds the transport playing (the spectrum and LYRICS draw every frame then) or the time-painting canvases already
 * showing where the playhead stands (timeLayersShowPlayhead) — then the frame would change nothing. Decided by the frame,
 * never at the commit: 0.24.0's frame drew wherever the playhead was by then, and a seek, a scrub move (which bumps no
 * posRev) or a note frame can come between the two.
 */
export function markDirtyIfTimeStale(): void {
  timeStaleAsk = true;
}

export function markDirty(): void {
  dirty = true;
}

/**
 * The settings a drawer reads when it draws: the song waveforms' colour scheme (draw.ts currentWavePaint), and the frame rate (song time
 * in TC — the transport bar gives its frame too). A change asks for the full frame: useSettings.update only marks the
 * project unsaved, and 0.24.0's frame for it was incidental (the top bar's • flipping, now or at the autosave). Every other
 * setting reaches no canvas, and a slider in Settings still repaints nothing per move.
 */
const DRAWN_SETTINGS = ['scheme', 'fps'] as const;

let timeDirty = false;
/**
 * Redraw, on the next frame, only the drawers that paint the playhead time or step an animation per call (NOTE_FRAME) —
 * what a full frame would change on screen when nothing but the time may have moved (a paused seek marks nothing dirty).
 */
export function markTimeDirty(): void {
  timeDirty = true;
}

export function redrawNow(key?: string): void {
  if (key) {
    const fn = drawers.get(key);
    if (fn) { try { fn(); } catch { /* keep the loop alive */ } timeDrawnAlone(key); }
  } else dirty = true;
}

/** light layers asked for by name, each drawn alone on the next frame (redrawSoon) */
const soon = new Map<string, () => void>();

/**
 * Draw one light layer on the next frame, by itself — a KEYFRAMES hover repaints the layer stacked over its lanes (the
 * ring, the ghost, the readout), never every canvas of the app as markDirty does: a frame of the lanes costs as much as
 * the keys on screen (1.8 s with a 200k-key GENERATOR lane at FIT). Asked again under one key before that frame, it is
 * drawn once, as last asked. A frame that draws everything draws it too, after the drawers.
 */
export function redrawSoon(key: string, fn: () => void): void {
  soon.set(key, fn);
}

/** The loop's frames, counted (a frame's first act), and the last one that drew every drawer — a full frame. */
let frameNo = 0;
let fullFrameNo = -1;
/** The frame the loop is on, or last ran between two: what a layer asked for with redrawSoon stamps its ask with. */
export function frameNow(): number {
  return frameNo;
}
/**
 * True when a full frame drew every drawer after an ask stamped `asked` (frameNow): a layer that is itself a drawer's
 * frame — KEYFRAMES' lanes frame (drawKf's requestKfLanesFrame), 1.8 s at 200k keys — skips a second draw of what the full
 * frame of the same tick just drew. An ask made during that frame's own drawers is not answered by it (it may have come
 * after the drawer it asks for): false.
 */
export function fullFrameSince(asked: number): boolean {
  return fullFrameNo > asked;
}

/** the playheads that stand at a fraction of their strip's width */
const PH_KEYS = ['ph_mini', 'ph_tl', 'ph_prev', 'ph_midi', 'ph_stems', 'ph_cuelanes', 'ph_wf'] as const;
/** Every strip's width is read before the first playhead moves: a read after a write makes the browser lay the page out again, once per strip. */
function setPlayheads(at: (key: (typeof PH_KEYS)[number]) => number | null) {
  const px = PH_KEYS.map((key) => {
    const strip = refs.get(key)?.parentElement;
    const frac = strip ? at(key) : null;
    return strip && frac != null ? frac * strip.clientWidth : null;
  });
  PH_KEYS.forEach((key, i) => movePlayhead(refs.get(key), px[i]));
}

function movePlayhead(el: HTMLElement | undefined, px: number | null) {
  if (!el) return;
  if (px == null) { setStyle(el, 'display', 'none'); return; }
  setStyle(el, 'display', 'block');
  setStyle(el, 'left', '0');
  setStyle(el, 'willChange', 'transform');
  setStyle(el, 'transform', `translateX(${px}px)`);
}

/** What a frame whose only news is the sounding notes draws: SIGNAL NOTES, and the drawers that read the playhead time or
 *  animate per call (so they look as they did when a note crossing redrew everything). A literal — no other module read. */
const NOTE_FRAME: ReadonlySet<string> = new Set(['notes', 'analysis', 'live', 'lyrics', 'tlLyrics']);

function tick() {
  frameNo++;
  // FILLER [0.58.0]: its clock follows the live beat; while it runs, the active entry is sampled at its place in its loop
  fillerTick(performance.now());
  const filler = fillerRunning();
  const t = filler ? fillerLoopSec() : now();
  const dur = duration();
  const playing = useTransport.getState().playing;
  // machine health [0.40.0]: the gap since the last frame (rAF or the 50 ms fallback) — a pause while the show streams
  noteFrame(performance.now(), routingStreaming(playing), playing);
  // BACKUP [0.43.0]: the page holds' frame clock, then a STANDBY's follower — before the loop wrap and the sends below
  backupHooks.frame?.(performance.now());
  const app = useApp.getState();
  if (playing && t >= dur - 0.001) onReachedEnd();
  applyLoop();
  // Looping can change now(): TIMELINE's viewport and tick must use the same side of the wrap.
  const tlTime = filler ? t : now();
  // Follow TIMELINE before painting, without invalidating unrelated canvases.
  try { drawers.get('tlFollow')?.(); } catch (err) { console.error(err); }

  if (timeStaleAsk) { timeStaleAsk = false; if (!useTransport.getState().playing && !timeLayersShowPlayhead()) dirty = true; }
  if (playing && notesFollow(t)) dirty = true;
  if (kfFollow(t, playing)) dirty = true;   // every frame: a pause is how KEYFRAMES FOLLOW knows play started again
  // the sounding notes changed: only SIGNAL NOTES paints them (E.active is read by drawSigNotes alone), so its canvas is
  // redrawn below with the few drawers that paint the playhead time or step an animation on every call (the spectrum,
  // the LYRICS live word, the LIVE bars' decay) — which a paused seek across a note used to refresh as a side effect —
  // instead of every canvas of the app (~2 s with a 200k-key KEYFRAMES lane on screen). The rest draw only what an edit
  // changed, so their pixels were the same. A frame that draws everything draws them with the rest, once.
  const notesActive = updateActiveNotes();
  const liveAn = liveRunning();
  if (liveAn) livePushFrame();

  const timeFrame = timeDirty; timeDirty = false;
  if (dirty) {
    dirty = false;
    // (the WAVEFORM follows here too: a full frame while playing drew the view one follow sample late, and a pause on the
    // next tick left it there — 0.24.1's own full frames, a scheme pick, must never leave it behind where 0.24.0 was not)
    if (playing && app.wfFollow && drawers.has('wf')) E.wfCenter = t;
    drawers.forEach((fn, key) => { if (key !== 'tlFollow') { try { fn(); } catch (err) { console.error(err); } } });
    timeShownAt = playheadNow();
    fullFrameNo = frameNo;
  } else if (notesActive || timeFrame) {
    // (in the drawers' own order, like a full frame; the WAVEFORM is not drawn, as 0.24.0's full frame for a note crossing
    // drew it at the view it already had)
    drawers.forEach((fn, k) => { if (NOTE_FRAME.has(k)) { try { fn(); } catch (err) { console.error(err); } } });
    timeShownAt = playheadNow();
  } else {
    if (playing && app.wfFollow && drawers.has('wf')) {
      E.wfCenter = t;
      try { drawers.get('wf')!(); } catch (err) { console.error(err); }
    }
    // the live spectrum animates while playing, scrubbing or building
    if ((playing || isScrubbing() || specBuilding()) && drawers.has('analysis')) {
      try { drawers.get('analysis')!(); } catch (err) { console.error(err); }
      timeDrawnAlone('analysis');
    }
    if (liveAn && drawers.has('live')) {
      try { drawers.get('live')!(); } catch (err) { console.error(err); }
    }
    // LYRICS follows the sung word while playing
    if (playing && drawers.has('lyrics')) {
      try { drawers.get('lyrics')!(); } catch (err) { console.error(err); }
      timeDrawnAlone('lyrics');
    }
    // The compact reader also follows paused seeks; it updates only when the line or word changes.
    try { drawers.get('tlLyrics')?.(); } catch (err) { console.error(err); }
  }
  if (soon.size) {
    const layers = [...soon.values()];
    soon.clear();
    for (const fn of layers) { try { fn(); } catch (err) { console.error(err); } }
  }

  const frac = t / dur;
  const tlFrac = E.tlVD > 0 ? (tlTime - E.tlVS) / E.tlVD : tlTime / dur;
  const kfX = kfPlayheadX(t), notesX = notesPlayheadX(t);
  setPlayheads((key) => (key === 'ph_tl' ? (tlFrac >= 0 && tlFrac <= 1 ? tlFrac : null) : key === 'ph_wf' ? wfPlayheadFrac() : frac));
  movePlayhead(refs.get('ph_kf'), kfX == null ? null : kfX / uiZoom());
  movePlayhead(refs.get('ph_notes'), notesX == null ? null : notesX / uiZoom());

  // routing meters + OSC / MIDI streaming + MON strip run with or without a song
  // (capture and LIVE ANALYSIS feed the rt: / an: sources on an empty set list)
  const fi = frameIndex(t);
  // BEAT GATES [0.42.0]: edges first, every frame, on the post-loop playhead — the meters below read this frame's gates.
  // Neither the edge engine nor the meters may stop the sends after them (X1): a throw is one LOG line, the frame goes on
  try { gateFrame(tlTime, performance.now()); } catch (err) { logOnce('warn', 'routing', 'gate-engine', `BEAT GATES: the edge engine failed this frame — ${err instanceof Error ? err.message : String(err)}; routes still send`); }
  try {
    const gfi = frameIndex(tlTime);
    for (const m of mappings()) {
      const el = refs.get(`map_${m.id}`), io = refs.get(`mapio_${m.id}`), g = refs.get(`mapg_${m.id}`);
      if (!el && !io && !g) continue;
      const L = routeLive(m, tlTime, gfi);
      const out = L.value ?? 0;
      if (el) setMeter(el, out);
      if (io) setText(io, `IN ${(L.input ?? 0).toFixed(3)} → OUT ${routeIntsOf(m) ? wholeNumber(out, routeIntsOf(m)) : out.toFixed(3)}`);
      if (g) {
        // only what changed: the state and its words, never a colour (the CSS reads data-state)
        const state = L.gate?.open ? 'open' : 'closed';
        const text = L.gate?.open ? '● OPEN' : L.gate ? `○ ${gateWhyShort(L.gate.why ?? 'between', compiledGateOf(m)?.trigger)}` : '○ off';
        if (g.dataset.state !== state) g.dataset.state = state;
        if (g.textContent !== text) g.textContent = text;
      }
    }
  } catch (err) { logOnce('warn', 'routing', 'gate-engine', `ROUTING's live values failed this frame — ${err instanceof Error ? err.message : String(err)}; routes still send`); }
  routingTick(t, playing);
  transportOutTick(t, playing);
  // BACKUP [0.43.0]: the page's 20 Hz push to the native peer (rate-limited inside)
  backupHooks.pushFrame?.(performance.now());
  const mon = refs.get('oscmon');
  if (mon) setText(mon, routingStreaming(playing) ? (oscMonitor.join('   ') || '…') : E.A ? 'idle — press play or start live capture to stream' : 'idle — start live capture (REALTIME · LIVE ANALYSIS) or load a song');

  // keyframe track meters, cue progress
  if (E.A) {
    for (const tr of E.kfTracks) { const el = refs.get(`kftv_${tr.id}`); if (el) setMeter(el, trackValueAt(tr, t)); }
    if (E.cues.length) {
      const sorted = [...E.cues].sort((a, b) => a.t - b.t);
      sorted.forEach((c, i) => {
        const pe = refs.get(`cuep_${c.id}`);
        const se = refs.get(`cues_${c.id}`);
        if (!pe && !se) return;
        const { p, st, fg } = cueProgress(c, sorted, i, t, dur);
        if (pe) { setMeter(pe, p); setStyle(pe, 'opacity', st.startsWith('DONE') ? '.45' : '1'); }
        if (se) { setText(se, st); setStyle(se, 'color', skinVar(fg, 'text')); }
      });
    }
  }

  const time = refs.get('time');
  if (time) setText(time, fmt(t));
  const pfTime = refs.get('pf_time');
  if (pfTime) setText(pfTime, fmt(t));
  const sm = refs.get('smpte');
  const tcGen = refs.get('tc_gen');
  const pfSm = refs.get('pf_smpte');
  if (sm || tcGen || pfSm) {
    const song = app.songs[app.activeSong];
    const s = smpte(t, useSettings.getState().set.fps, song?.tcOffset);
    if (sm) setText(sm, s);
    if (tcGen) setText(tcGen, s);
    if (pfSm) setText(pfSm, s);
  }
  frameHooks.forEach((fn) => { try { fn(); } catch (err) { console.error(err); } });
  // the TIMECODE tiles' digits [0.59.0]: each reader's text, written when it changed
  readouts.forEach((r, el) => {
    try { const s = r.read(); if (s !== r.last) { r.last = s; el.textContent = s; } } catch (err) { console.error(err); }
  });
  const A = E.A;
  const secname = refs.get('secname');
  // REALTIME: lane meters, event dots and the OSC footer follow capture / LIVE ANALYSIS with or without a song
  const live = rtLive();
  const rv = currentRtVals(fi);
  for (const [k] of RT_LANES) {
    const v = live ? rv[k] : 0;
    const m = refs.get(`rtm_${k}`);
    if (m) setMeter(m, v);
    const vt = refs.get(`rtv_${k}`);
    if (vt) setText(vt, v.toFixed(2));
  }
  const dot = (key: string, on: boolean, color: string) => { const el = refs.get(key); if (el) setStyle(el, 'background', skinVar(on ? color : '#262a35')); };
  dot('rt_onset', live && rv.onset >= 0.45, '#6ee7b7');
  dot('rt_drums', live && rv.drumsLikelihood >= 0.55, '#6ee7b7');
  // beat / bar / phrase pulses need the song's grid; dark without one
  const beatsInLive = A ? gridBarBeatAt(A, t) : 0;   // bars from a downbeat [0.31.0]
  const phase = (b: number, period: number) => ((b % period) + period) % period;
  dot('rt_bp', live && !!A && phase(beatsInLive, 1) < 0.2, '#6ee7b7');
  dot('rt_brp', live && !!A && phase(beatsInLive, 4) < 0.2, '#ffc94d');
  dot('rt_php', live && !!A && phase(beatsInLive, 32) < 0.4, '#b48cff');
  const ro = refs.get('rt_osc');
  if (ro) setText(ro, rtLastPacket ? `${rtLastPacket} · ${RT_LANES.length} lanes` : useSettings.getState().set.natOsc ? `OSC streaming · ${RT_LANES.length} lanes` : `OSC via ROUTING · ${routedRtLanes()} lane route${routedRtLanes() === 1 ? '' : 's'}`);
  // external analyzer plugins (REALTIME block): meters and values every frame, the status line at 4 Hz, only while the block is mounted
  const nowMs = performance.now();
  const extStatus = nowMs - extStatusAt > 250;
  for (const p of analyzerPlugins()) {
    const stEl = refs.get(`extst_${p.id}`);
    if (!stEl || !p.enabled()) continue;
    if (extStatus) { const st = p.status(); setText(stEl, st.text); setStyle(stEl, 'color', skinVar(st.fg, 'text')); }
    for (const lane of p.lanes()) {
      const k = fullKey(p.id, lane.key);
      const v = analyzerVal(k, nowMs);
      const m = refs.get(`extm_${k}`);
      if (m) setMeter(m, v);
      const vt = refs.get(`extv_${k}`);
      if (vt) setText(vt, v.toFixed(2));
    }
  }
  if (extStatus) extStatusAt = nowMs;
  if (A) {
    const speed = useTransport.getState().rateV / 100;
    const bpm = bpmAt(A, t);
    const tempo = refs.get('tempo_bpm');
    if (tempo) setText(tempo, `×${speed.toFixed(2)} ${(bpm * speed).toFixed(2)}`);
    const topBpm = refs.get('top_bpm');
    if (topBpm) setText(topBpm, bpm.toFixed(2));
    const si = secAt(A.sections, t);
    const sec = A.sections[si];
    if (secname && sec) setText(secname, sec.name);
    if (si !== app.secIdx) app.setSecIdx(si);
    const bi = Math.floor(gridBarBeatAt(A, t));
    const beatPh = phase(gridBarBeatAt(A, t), 1);
    for (let i = 0; i < 4; i++) {
      const on = ((bi % 4) + 4) % 4 === i;
      const bg = on ? (beatPh < 0.3 ? '#ff4d8f' : '#e8eaf0') : '#262a35';
      const el = refs.get(`b${i}`);
      if (el) setStyle(el, 'background', skinVar(bg));
      const pf = refs.get(`pf_b${i}`);
      if (pf) setStyle(pf, 'background', skinVar(bg));
    }
    // PERFORM: phrase number, section progress, bars to next section, last event
    const beatsIn = Math.max(0, gridBarBeatAt(A, t));
    const phr = refs.get('phrnum');
    if (phr) setText(phr, String(Math.floor(beatsIn / 32) + 1));
    const sp = refs.get('secprog');
    if (sp && sec) setMeter(sp, (t - sec.start) / (sec.end - sec.start));
    const ni = refs.get('nextin');
    if (ni && sec) setText(ni, nextInBars(A, si, t));
    const le = refs.get('lastev');
    if (le) { const txt = lastEventText(A, t); if (txt) setText(le, txt); }
    // note info cards: live dot / bar / value
    for (const cd of app.snCards) {
      const nn = E.notes.find((n) => n.id === cd.id);
      if (!nn) continue;
      const { act, v } = noteLiveValue(nn);
      const de = refs.get(`sncd_${cd.id}`);
      if (de) setStyle(de, 'background', skinVar(act ? (E.lanes[nn.lane]?.color ?? '#ff4d8f') : '#262a35'));
      const ve = refs.get(`sncv_${cd.id}`);
      if (ve) setMeter(ve, v);
      const te = refs.get(`snct_${cd.id}`);
      if (te) setText(te, v.toFixed(2));
    }
  } else if (secname) {
    setText(secname, '—');
  }
}

let lastFrame = 0;

/**
 * rAF drives the loop; a 20 Hz interval takes over whenever frames stop
 * (occluded / minimised window, hidden WebView) so OSC · MIDI streaming,
 * cue progress and the clocks keep running while the UI is not painted.
 */
export function startTick(): () => void {
  const loop = () => { raf = requestAnimationFrame(loop); lastFrame = performance.now(); tick(); };
  loop();
  const fallback = setInterval(() => { if (performance.now() - lastFrame > 120) { try { tick(); } catch (err) { console.error(err); } } }, 50);
  const unsettle = useSettings.subscribe((s, prev) => { if (DRAWN_SETTINGS.some((k) => !Object.is(s.set[k], prev.set[k]))) dirty = true; });
  return () => { cancelAnimationFrame(raf); clearInterval(fallback); unsettle(); };
}
