import { secondsToBeat, beatToSeconds } from '@/engine/tempoMap';
import { songMidiToNotes, notesLanesToKeyframes } from '@/engine/midiNotes';
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { E } from '@/engine/state';
import { b2x, drawSigNotes, notesInRect, setNotesCanvas, SN_MIN_ROW, snClamp, snGeom, snHit, snLaneAtY, snRow, snSetZoom, snTempoGeom, x2b } from '@/engine/drawNotes';
import { addLane, addNote, bumpNotes, clearMultiSel, deleteNote, deleteNotes, discardLastUndo, findNote, gridLabel, pushUndo, refreshNotesView, renameLane, scrollNotesRows, setLaneHeight, setSnGrid, setSnSolo, SN_GRID_DIVS, snBounds, snGridDiv, snLegal, snMinDur, snSnap, snSnapOn, stepSnRowPx, toggleMultiSel, toggleSnSnap, totalBeats, undoHolds, undoTop, useNotes, markUnsavedSince } from '@/engine/notes';
import { moveLane, moveLaneTo } from '@/engine/lanes';
import { setKfPrefs, usePrefs } from '@/persist/prefs';
import { SN_CURVES } from '@/engine/curves';
import { autoNotes } from '@/engine/bands';
import { armLaneCapture, ensureLaneCaptureLoaded, laneCaptureStatus, laneCaptureToNotes, useLaneCapture } from '@/engine/laneCapture';
import { analyzerPlugins } from '@/engine/analyzers';
import { scrubStart, seekTo } from '@/engine/clock';
// (the playhead the notes are drawn with: a running FILLER's place in its loop [0.58.0])
import { engineNow as now } from '@/engine/fillers';
import { markDirty, registerDrawer, registerRef } from '@/engine/tick';
import { useApp } from '@/store/app';
import { wsSize, wsX, wsY } from '@/shell/wsRef';
import { midiBind, midiCtx, midiFg, useMidi } from '@/engine/midi';
import { EDITOR_TEMPO_H, editorTempoMarkerTime, hitEditorTempoMarker } from '@/engine/editorTempoMarkers';
import { openTempoEditor } from '@/engine/tempo';
import { EditorVisibility } from './EditorVisibility';
import { useCommitFrame } from '@/shell/commitFrame';
import { useUiScale } from '@/shell/uiScale';
import { copyNotes, noteClipboardCount, pasteNotesAt, selectedNoteIds, useNoteClipboard } from '@/engine/noteClipboard';
import { log } from '@/log/log';

/**
 * A note held by the pointer, as it was at the press. `moved`: past the 3 px dead zone. `pushed`: the undo step is
 * taken — at the note's first real change, never at the press: a click that selects a note is not an edit, and since a
 * push sets the song's redo aside, an empty step after Ctrl+Z threw the redo away. `top`: the history's top step right
 * after that push — the step is given back only while it is still the one on top.
 */
interface Drag { id: string; zone: 'left' | 'right' | 'body'; sx: number; sy: number; start: number; dur: number; lane: number; moved: boolean; pushed: boolean; top: object | null }
interface Pan { sx: number; off: number; scroll?: boolean; /** dragging the rows' scrollbar at the right edge */ vscroll?: boolean; moved?: boolean; beat?: number }
/** px at the right edge that grab the rows' scrollbar */
const VSCROLL_GRIP = 14;

/** Open a note's floating info card next to the note (prototype openCard). */
export function openNoteCard(nn: { id: string; start: number; dur: number; lane: number }, canvas: HTMLCanvasElement | null) {
  const app = useApp.getState();
  const i = app.snCards.length;
  let x = 150 + (i % 5) * 36;
  let y = 56 + (i % 5) * 30;
  const g = snGeom(canvas);
  if (canvas && g) {
    const nr = canvas.getBoundingClientRect();
    const ws = wsSize();
    const noteEnd = b2x(nn.start + nn.dur, g);
    const noteTop = snRow(nn.lane, g)?.top ?? g.RY;
    x = wsX(nr.left + noteEnd + 8);
    y = wsY(nr.top + noteTop);
    if (x > ws.w - 196) x = Math.max(0, wsX(nr.left + b2x(nn.start, g)) - 198);
    x = Math.max(0, Math.min(ws.w - 196, x));
    y = Math.max(0, Math.min(ws.h - 150, y));
  }
  app.openNoteCard(nn.id, x, y);
  markDirty();
}

/** SIGNAL NOTES' playhead, handed over once (see useCommitFrame) */
const refPlayhead = (el: HTMLElement | null) => registerRef('ph_notes', el);

export function SignalNotesCaption() {
  useNotes((s) => s.rev);
  const ready = useApp((s) => s.ready);
  return <>{ready && E.A ? `${E.notes.length} notes${E.snMulti.size ? ` · ${E.snMulti.size} selected` : ''} · ${totalBeats()} beats` : ''}</>;
}

/** Horseshoe magnet for the snap toggle. */
function MagnetIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M5 3v9a7 7 0 0 0 14 0V3" />
      <path d="M10 3v9a2 2 0 0 0 4 0V3" />
      <path d="M5 8h5M14 8h5" />
    </svg>
  );
}

export function SignalNotesExtras() {
  const [, force] = useForce();
  usePrefs((s) => s.rev);
  const follow = usePrefs((s) => s.snFollow);
  useLaneCapture((s) => s.rev);
  const activeSong = useApp((s) => s.activeSong);
  const analysisRev = useApp((s) => s.analysisRev);
  // a song's saved capture (<song folder>/AudioSlice/capture.json) comes back into memory when the song is active —
  // looked for at every activation (each bumps analysisRev), also one that keeps its place in the set: a relink, a
  // project opened at its first song
  useEffect(() => { void ensureLaneCaptureLoaded(E.songId); }, [activeSong, analysisRev]);
  const cap = laneCaptureStatus();
  const pluginOn = analyzerPlugins().some((p) => p.enabled() && p.capture !== false);   // [0.51.0] a plugin that is never recorded does not make the chip usable
  const snap = snSnapOn();
  const grid = snGridDiv();
  const zoomTxt = `×${E.snZoom.toFixed(1)}`;
  const g = snGeom();
  const rowsTxt = E.snSolo != null ? 'SOLO' : E.snRowPx && g ? `${Math.round(g.layout.base)}px` : 'ROWS';
  return (
    <>
      <div className="sn-snap" title={`Magnet: ${snap ? 'ON — ' : 'OFF — '}note drags, edge trims, double-click and MIDI-pad adds snap to the ${gridLabel(grid)} grid (G toggles · hold Alt to bypass while dragging · right-click a note › Snap to grid)`}>
        <div className={`sn-mag${snap ? ' on' : ''}`} data-help-title={snap ? 'Magnet on' : 'Magnet off'} data-help-shortcut="G"
          data-help={snap
            ? `Note drags, edge trims, double-click adds and MIDI-pad notes land on the ${gridLabel(grid)} grid. Click to place notes freely. Hold Alt while dragging to bypass it once. Remembered on this device.`
            : `Notes land where you put them, in 0.01-beat steps. Click to snap note drags, edge trims, double-click adds and MIDI-pad notes to the ${gridLabel(grid)} grid chosen beside it. Remembered on this device.`}
          onClick={() => toggleSnSnap()}><MagnetIcon /></div>
        {/* the select lets go of focus once a grid is picked: a focused select counts as typing, so Space would stop playing and ← / → would change the grid */}
        <select className={`sn-grid${snap ? ' on' : ''}`} value={String(grid)} onChange={(e) => { setSnGrid(Number(e.target.value)); e.currentTarget.blur(); }}>
          {SN_GRID_DIVS.map((d) => <option key={d.div} value={String(d.div)}>{d.label}</option>)}
        </select>
      </div>
      <div className="sn-zoom">
        <div className="sn-zbtn" data-help-title="Zoom out" data-help="Zoom the notes out 1.5× around the middle of the view, as far as the whole song. The wheel over the notes zooms around the pointer — Ctrl-wheel once the rows overflow."
          onClick={() => { snSetZoom(E.snZoom / 1.5); markDirty(); force(); }}>−</div>
        <div className="sn-ztxt">{zoomTxt}</div>
        <div className="sn-zbtn" data-help-title="Zoom in" data-help="Zoom the notes in 1.5× around the middle of the view, down to about a quarter beat across. The wheel over the notes zooms around the pointer — Ctrl-wheel once the rows overflow."
          onClick={() => { snSetZoom(E.snZoom * 1.5); markDirty(); force(); }}>+</div>
        <button type="button" className="sn-zfit" title="Zoom to four beats around the playhead"
          onKeyDown={(e) => { if (e.key === ' ' || e.key === 'Enter') e.stopPropagation(); }} onClick={() => { const g = snGeom(); if (!g || !E.A) return; snSetZoom(totalBeats() / 4, secondsToBeat(E.A, now()), g.GX + g.gw / 4); markDirty(); force(); }}>4 BEATS</button>
        <div className="sn-zfit" data-help="Zoom all the way out so the whole song fits the notes view. Row heights stay as they are."
          onClick={() => { E.snZoom = 1; E.snOff = 0; markDirty(); force(); }}>FIT</div>
        <div className="sn-zfit" style={follow ? { color: '#ff4d8f' } : undefined}
          title={follow ? 'FOLLOW is on: while playing zoomed in, the view pages ahead whenever the playhead leaves it. Click to keep the view where you put it. Remembered on this device.' : 'FOLLOW is off: the view stays put while playing. Click to page the view along with the playhead when zoomed in. Remembered on this device.'}
          onClick={() => { const on = !usePrefs.getState().snFollow; setKfPrefs({ snFollow: on }); log('info', 'notes', on ? 'view FOLLOW on — the notes view pages along with the playhead when zoomed in' : 'view FOLLOW off — the notes view stays where you leave it'); markDirty(); }}>FOLLOW</div>
      </div>
      <div className="sn-zoom" title="Row height: − / + make every lane's row shorter or taller. Once the rows no longer fit, the wheel over the notes scrolls them (Ctrl-wheel zooms), so does the wheel over the lane names, and the bar at the right edge drags. Drag a lane's lower edge for that lane alone; right-click a lane name for the lane menu; ⤢ shows one lane by itself, Esc brings the others back.">
        <div className="sn-zbtn" data-help-title="Shorter rows"
          data-help={E.snSolo != null ? 'Does nothing while one lane is shown alone — click SOLO beside it (or press Esc) to bring every lane back first.' : "Make every lane's row shorter, a step at a time, until the rows fit the panel again. A lane given its own height keeps its proportion. View only — not saved with the project."}
          onClick={() => { if (g && E.snSolo == null) stepSnRowPx(-1, g.layout.base, g.layout.fit); }}>−</div>
        <div className="sn-ztxt" onClick={() => { if (E.snSolo != null) setSnSolo(null); }} style={E.snSolo != null ? { color: '#ff4d8f', cursor: 'pointer' } : undefined}
          data-help-title={E.snSolo != null ? 'Show all lanes' : undefined} data-help={E.snSolo != null ? 'Bring every lane back — one lane is shown alone now. Esc does the same.' : undefined}>{rowsTxt}</div>
        <div className="sn-zbtn" data-help-title="Taller rows"
          data-help={E.snSolo != null ? 'Does nothing while one lane is shown alone — click SOLO beside it (or press Esc) to bring every lane back first.' : "Make every lane's row taller, a normal row up to 260 px. Once the rows no longer fit, the wheel over the notes or the lane names scrolls them. View only — not saved with the project."}
          onClick={() => { if (g && E.snSolo == null) stepSnRowPx(1, g.layout.base, g.layout.fit); }}>+</div>
      </div>
      <EditorVisibility editor="notes" />
      <div className="sn-hint">scroll = zoom (rows when they overflow · ctrl-scroll = zoom) · drag = pan · shift-drag = select · Ctrl-A = all · dbl-click = info / add · alt-drag = no snap · right-click a lane = lane menu</div>
      <div className={`cbtn${cap.recording ? ' rec' : cap.armed ? ' armed' : ''}`}
        title={pluginOn
          ? 'AudioSlice → notes, step 1: arm, then play the song. While it plays, every lane the AudioSlice plugin receives (hits, stem levels, pitch, beats) is recorded against the song time as heard. Stop when done; the count is the recorded events for this song and the capture is saved in the song\'s folder under AudioSlice (capture.json), so it survives a restart. Arm again to add to it.'
          : 'Switch the AudioSlice plugin on first (Settings › PLUGINS) — capture records the plugin\'s lanes while the song plays'}
        style={pluginOn ? undefined : { opacity: 0.45 }}
        onClick={() => armLaneCapture(!cap.armed)}>{cap.text}</div>
      <div className="cbtn cyan" title="AudioSlice → notes, step 2: the captured lanes become notes on their own AS· lanes — one note per hit (velocity = strength, shortened to fit before the next), one note per stretch of stem level / pitch (velocity = peak, the envelope baked into the curve, long stretches cut at their dips). Each hit lane's delay is measured against the song's own analysis. Re-run replaces the AS· notes it made before; your own notes stay. Ctrl-Z undoes."
        style={cap.count ? undefined : { opacity: 0.45 }}
        onClick={() => { void ensureLaneCaptureLoaded(E.songId).then(() => { laneCaptureToNotes(); }); }}>⚡ AS → NOTES</div>
      <div className="cbtn cyan" title="Generate notes from the ANALYSIS bands: each detected hit becomes a note, velocity from level above threshold, curve detected from the envelope (hit / pluck / slow / hold / ramp). Re-run after tuning bands — replaces earlier auto notes, keeps hand-made ones."
        onClick={() => autoNotes()}>⚡ AUTO</div>
      <div className="cbtn cyan" data-help-title="Song MIDI → notes"
        data-help={E.A ? `The song's MIDI — what the MIDI panel shows and Extract MIDI writes: ${E.A.events.KICK.length} kick, ${E.A.events.SNARE.length} snare, ${E.A.events.HAT.length} hi-hat hits and ${E.A.bassNotes.length} bass notes — becomes notes on MIDI·KICK, MIDI·SNARE, MIDI·HAT and MIDI·BASS lanes, made when missing. Every note is the same plain linear ramp: from 0 at note-on straight up to its MIDI velocity at note-off. A bass note is named by its pitch. Re-run replaces the notes it made before; your own notes stay. One undo step.` : 'Load an analysed song first — its MIDI comes from the analysis.'}
        style={E.A ? undefined : { opacity: 0.45 }}
        onClick={() => { songMidiToNotes(); }}>♪ MIDI → NOTES</div>
      <div className="cbtn cyan" data-help-title="Notes → KEYFRAMES"
        data-help="The lanes of the selected notes — or, with none selected, every lane with notes in this song — become KEYFRAMES lanes that play what they send: 0 between notes, each note's curve times its velocity while it lasts, a cut at each edge. A lane sent before gets its keys replaced; otherwise a new KEYFRAMES lane is named after the notes lane. Right-click a lane name to send just that lane. One undo step."
        onClick={() => { const ids = new Set(selectedNoteIds()); const lanes = ids.size ? E.notes.filter((n) => ids.has(n.id)).map((n) => n.lane) : E.notes.map((n) => n.lane); notesLanesToKeyframes(lanes); }}>→ KEYFRAMES</div>
      <div className="cbtn pink" data-help-title="Add lane" data-help="Add an empty lane at the bottom of SIGNAL NOTES. Lanes are shared by every song in the project; the notes on them stay per song. One undo step."
        onClick={() => addLane()}>+ LANE</div>
    </>
  );
}

function useForce(): [number, () => void] {
  const rev = useNotes((s) => s.rev);
  return [rev, bumpNotes];
}

export function SignalNotesPanel() {
  const clipRev = useNoteClipboard((s) => s.rev);
  const notesRev = useNotes((s) => s.rev);
  const prefsRev = usePrefs((s) => s.rev);
  const showTempo = usePrefs((s) => s.editorVisibility.notes.tempo);
  const analysisRev = useApp((s) => s.analysisRev);
  const uiScale = useUiScale((s) => s.pct / 100);
  const snSel = useApp((s) => s.snSel);
  const ready = useApp((s) => s.ready);
  const laneDragOver = useApp((s) => s.laneDragOver);
  const midiLearn = useApp((s) => s.midiLearn);
  const midiRev = useMidi((s) => s.rev);
  const setSnSel = useApp((s) => s.setSnSel);
  const setSelLane = useApp((s) => s.setSelLane);
  const setNtMenu = useApp((s) => s.setNtMenu);
  const setLaneMenu = useApp((s) => s.setLaneMenu);
  const setLaneDragOver = useApp((s) => s.setLaneDragOver);
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<Drag | null>(null);
  const pan = useRef<Pan | null>(null);
  const marquee = useRef<{ x0: number; y0: number; additive: boolean } | null>(null);
  const marqueeBase = useRef<string[]>([]);
  /** a lane's lower edge under the pointer: `w0` its row weight at the press (undefined = normal), `pushed` / `depth` as a note drag's */
  const rowResize = useRef<{ lane: number; y0: number; h0: number; base: number; w0: number | undefined; pushed: boolean; top: object | null } | null>(null);
  const [sized, setSized] = useState(0);
  const selRef = useRef(snSel);
  selRef.current = snSel;

  useEffect(() => {
    const cvEl = canvas.current;
    setNotesCanvas(cvEl);
    const draw = () => drawSigNotes(cvEl, selRef.current);
    registerDrawer('notes', draw);
    const ro = new ResizeObserver(() => { draw(); setSized((n) => n + 1); });   // the lane column mirrors the canvas rows
    if (cvEl) ro.observe(cvEl);
    const wheel = (e: WheelEvent) => {
      const g = snGeom(cvEl);
      if (!g || !cvEl) return;
      e.preventDefault();
      const r = cvEl.getBoundingClientRect();
      const px = e.clientX - r.left;
      const overflow = g.layout.total > g.layout.viewH + 0.5;
      if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        E.snOff += ((e.deltaX || e.deltaY) / (g.gw * E.snZoom)) * totalBeats();
        snClamp();
      } else if (overflow && !(e.ctrlKey || e.metaKey || e.altKey)) {
        // rows taller than the panel: the wheel scrolls them; Ctrl / Alt-wheel keeps zooming
        scrollNotesRows(e.deltaY, g.layout.total - g.layout.viewH);
        refreshNotesView();
        return;
      } else {
        snSetZoom(E.snZoom * Math.pow(1.15, -Math.sign(e.deltaY)), x2b(px, g), px);
      }
      bumpNotes();
    };
    cvEl?.addEventListener('wheel', wheel, { passive: false });
    return () => { registerDrawer('notes', null); ro.disconnect(); cvEl?.removeEventListener('wheel', wheel); setNotesCanvas(null); };
  }, []);

  useEffect(() => { markDirty(); }, [snSel, ready, prefsRev, analysisRev, uiScale]);
  // every commit keeps the full frame it had, but a lane drag's drop marker (laneDragOver: a DOM border, flipped at every
  // row crossed — and between a row and its name field) — the drop itself moves the lane, and that marks the frame dirty
  useCommitFrame([clipRev, notesRev, prefsRev, showTempo, analysisRev, uiScale, snSel, ready, midiLearn, midiRev, sized, setSnSel, setSelLane, setNtMenu, setLaneMenu, setLaneDragOver], [laneDragOver]);

  const ntDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left;
    const py = e.clientY - r.top;
    const g0 = snGeom(e.currentTarget);
    if (!g0) return;
    if (py < g0.RY) {
      if (!E.A || py < 0 || px < g0.GX || px > g0.w) return;
      if (usePrefs.getState().editorVisibility.notes.tempo && py < EDITOR_TEMPO_H) {
        const marker = hitEditorTempoMarker(E.A, px, py, snTempoGeom(g0));
        if (marker) { e.stopPropagation(); openTempoEditor(marker.start); return; }
      }
      const A = E.A;
      scrubStart(e, (x) => beatToSeconds(A, x2b(x, g0)));
      return;
    }
    const hit = snHit(px, py, e.currentTarget);
    const mod = e.shiftKey || e.ctrlKey || e.metaKey;
    if (hit && mod) {
      // ctrl / shift-click: add or remove this note from the multi-selection
      toggleMultiSel(hit.nn.id);
      setSnSel(hit.nn.id);
      setSelLane('NOTE');
      return;
    }
    if (!hit && mod && g0 && px > g0.GX && py > g0.RY) {
      // shift-drag on empty space: marquee selection
      marquee.current = { x0: px, y0: py, additive: e.ctrlKey || e.metaKey };
      marqueeBase.current = e.ctrlKey || e.metaKey ? [...E.snMulti] : [];
      if (!(e.ctrlKey || e.metaKey)) E.snMulti = new Set();
      E.snMarquee = { x0: px, y0: py, x1: px, y1: py };
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
      markDirty();
      return;
    }
    if (hit) {
      if (!E.snMulti.has(hit.nn.id) && E.snMulti.size) clearMultiSel();
      drag.current = { id: hit.nn.id, zone: hit.zone, sx: px, sy: py, start: hit.nn.start, dur: hit.nn.dur, lane: hit.nn.lane, moved: false, pushed: false, top: null };
      e.currentTarget.setPointerCapture(e.pointerId);
      setSnSel(hit.nn.id);
      setSelLane('NOTE');
      markDirty();
    } else if (g0 && px > g0.w - VSCROLL_GRIP && py > g0.RY && g0.layout.total > g0.layout.viewH + 0.5) {
      // the rows' scrollbar: drag it, or jump to where you pressed
      const L = g0.layout;
      const trackH = Math.max(1, g0.h - g0.RY);
      const thumbH = Math.max(14, trackH * (L.viewH / L.total));
      const thumbY = g0.RY + (L.scroll / Math.max(1, L.total - L.viewH)) * (trackH - thumbH);
      if (py < thumbY || py > thumbY + thumbH) { E.snScrollY = Math.max(0, Math.min(L.total - L.viewH, ((py - g0.RY - thumbH / 2) / Math.max(1, trackH - thumbH)) * (L.total - L.viewH))); }
      pan.current = { sx: py, off: Math.max(0, Math.min(L.total - L.viewH, E.snScrollY)), vscroll: true };
      e.currentTarget.setPointerCapture(e.pointerId);
      markDirty();
    } else if (g0 && px > g0.GX && py > g0.h - 8 && E.snZoom > 1) {
      pan.current = { sx: px, off: E.snOff, scroll: true };
      e.currentTarget.setPointerCapture(e.pointerId);
    } else if (g0 && E.A && px > g0.GX && (py < g0.RY || E.snZoom <= 1 || Math.abs(px - b2x(secondsToBeat(E.A, now()), g0)) < 8)) {
      const A = E.A;
      scrubStart(e, (x) => beatToSeconds(A, x2b(x, g0)));
    } else if (g0 && px > g0.GX) {
      pan.current = { sx: px, off: E.snOff, moved: false, beat: x2b(px, g0) };
      e.currentTarget.setPointerCapture(e.pointerId);
    }
  };

  const ntMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left;
    const py = e.clientY - r.top;
    const mq = marquee.current;
    if (mq) {
      const g = snGeom(e.currentTarget);
      if (!g) return;
      E.snMarquee = { x0: mq.x0, y0: mq.y0, x1: px, y1: py };
      const inside = notesInRect(mq.x0, mq.y0, px, py, g);
      E.snMulti = new Set(mq.additive ? [...marqueeBase.current, ...inside] : inside);
      markDirty();
      return;
    }
    const p = pan.current;
    if (p) {
      const g = snGeom(e.currentTarget);
      if (!g) return;
      if (p.vscroll) {
        const L = g.layout;
        const trackH = Math.max(1, g.h - g.RY);
        const thumbH = Math.max(14, trackH * (L.viewH / L.total));
        E.snScrollY = Math.max(0, Math.min(L.total - L.viewH, p.off + ((py - p.sx) / Math.max(1, trackH - thumbH)) * (L.total - L.viewH)));
        markDirty();
        return;
      }
      const dx = px - p.sx;
      if (Math.abs(dx) > 3) p.moved = true;
      if (p.scroll) E.snOff = p.off + (dx / g.gw) * totalBeats();
      else E.snOff = p.off - (dx / (g.gw * E.snZoom)) * totalBeats();
      snClamp();
      markDirty();
      return;
    }
    const d = drag.current;
    if (!d) return;
    // a Ctrl+Z under the held pointer took the drag's step and put the note back: the drag is over, as in KEYFRAMES [0.64.0]
    if (d.pushed && d.top && !undoHolds(d.top)) { drag.current = null; return; }
    // a 3 px dead zone, as KEYFRAMES has: a click, or a hand that trembles with the magnet off, is not a move
    if (!d.moved) { if (Math.hypot(px - d.sx, py - d.sy) < 3) return; d.moved = true; }
    const g = snGeom(e.currentTarget);
    const nn = findNote(d.id);
    if (!nn || !g) return;
    const dB = ((px - d.sx) / (g.gw * E.snZoom)) * totalBeats();
    const free = e.altKey; // Alt bypasses the magnet for this drag
    const minDur = snMinDur(free);
    // where the note goes, worked out first: the undo step is taken right before its first real change
    let { lane, start, dur } = nn;
    if (d.zone === 'body') {
      lane = snLaneAtY(py, g);
      start = snLegal(lane, nn.id, snSnap(d.start + dB, free), nn.dur);
    } else if (d.zone === 'left') {
      const end = d.start + d.dur;
      const [lo] = snBounds(nn.lane, nn.id, d.start, end);
      start = Math.max(lo, Math.min(end - minDur, snSnap(d.start + dB, free)));
      dur = end - start;
    } else {
      const [, hi] = snBounds(nn.lane, nn.id, nn.start, d.start + d.dur);
      const ne = snSnap(d.start + d.dur + dB, free);
      dur = Math.max(minDur, Math.min(hi - nn.start, ne - nn.start));
    }
    if (lane === nn.lane && start === nn.start && dur === nn.dur) return;
    if (!d.pushed) { pushUndo(); d.pushed = true; d.top = undoTop(); }
    nn.lane = lane;
    nn.start = start;
    nn.dur = dur;
    markDirty();
  };

  const ntUp = () => {
    if (marquee.current) {
      marquee.current = null;
      E.snMarquee = null;
      const n = E.snMulti.size;
      if (n) { const first = E.notes.find((nn) => E.snMulti.has(nn.id)); if (first) { setSnSel(first.id); setSelLane('NOTE'); } }
      bumpNotes();
      return;
    }
    const p = pan.current;
    if (p) {
      pan.current = null;
      if (p.vscroll) { refreshNotesView(); return; }
      if (!p.scroll && !p.moved && p.beat != null && E.A) seekTo(beatToSeconds(E.A, p.beat));
      bumpNotes();
      return;
    }
    const d = drag.current;
    if (d) {
      drag.current = null;
      const nn = findNote(d.id);
      if (d.pushed && !(nn && nn.start === d.start && nn.dur === d.dur && nn.lane === d.lane)) { bumpNotes(); return; }
      // dragged back to where it was: not an edit — the step goes back, and the redo it set aside with it (unless a Ctrl+Z
      // under the held pointer took it already: never another step); a click took none, and marks nothing unsaved
      // (another step on top — a MIDI pad note, an MCP edit — keeps this one: the note is back all the same, so a save under
      // the hand has to be written again, notes.markUnsavedSince)
      if (d.pushed) { if (undoTop() === d.top) discardLastUndo(); else markUnsavedSince(d.top); }
      refreshNotesView();
    }
  };

  const ntDbl = (e: ReactMouseEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left;
    const py = e.clientY - r.top;
    const g = snGeom(e.currentTarget);
    if (!g || px < g.GX || px > g.w || py < 0 || !E.A) return;
    if (usePrefs.getState().editorVisibility.notes.tempo && py < EDITOR_TEMPO_H) {
      const viewport = snTempoGeom(g);
      const marker = hitEditorTempoMarker(E.A, px, py, viewport);
      e.stopPropagation(); openTempoEditor(marker?.start ?? editorTempoMarkerTime(E.A, px, viewport)); return;
    }
    if (py < g.RY) return;
    const hit = snHit(px, py, e.currentTarget);
    if (hit) { openNoteCard(hit.nn, e.currentTarget); return; }
    const lane = snLaneAtY(py, g);
    const nn = addNote(lane, snSnap(x2b(px, g), e.altKey), 2);
    setSnSel(nn.id);
  };

  const ntCtx = (e: ReactMouseEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left;
    const py = e.clientY - r.top;
    const g = snGeom(e.currentTarget);
    if (!g || !E.A || px < g.GX || px > g.w || py < g.RY || py > g.h) return;
    const hit = snHit(px, py, e.currentTarget);
    const lane = snLaneAtY(py, g);
    const beat = snSnap(x2b(px, g), e.altKey);
    const ws = wsSize();
    setNtMenu({ x: Math.min(ws.w - 150, wsX(e.clientX)), y: Math.min(ws.h - 190, wsY(e.clientY)), noteId: hit ? hit.nn.id : null, lane, beat });
    if (hit) { if (!E.snMulti.has(hit.nn.id)) clearMultiSel(); setSnSel(hit.nn.id); }
  };

  const sn = findNote(snSel);
  const snColor = sn ? (E.lanes[sn.lane]?.color ?? '#575d6d') : '#575d6d';
  const velTag = midiBind('vel');
  const multiN = E.snMulti.size;
  const copyCount = selectedNoteIds().length;
  const pasteCount = noteClipboardCount();
  // the lane column follows the canvas rows (heights, one lane alone, scroll); before the first layout it lists every lane evenly
  const geom = snGeom(canvas.current);
  const RY = 20 + (showTempo ? EDITOR_TEMPO_H : 0);
  const rows = geom ? geom.layout.rows : E.lanes.map((_, i) => ({ lane: i, top: RY + i * 40, h: 40 }));
  const overflow = !!geom && geom.layout.total > geom.layout.viewH + 0.5;

  const beginRowResize = (e: ReactPointerEvent<HTMLDivElement>, lane: number, h: number) => {
    if (e.button !== 0 || !geom) return;
    e.stopPropagation(); e.preventDefault();
    // the undo snapshot waits for the first real change (KEYFRAMES' grip does the same): a click on the grip is not an edit
    rowResize.current = { lane, y0: e.clientY, h0: h, base: geom.layout.base, w0: E.lanes[lane]?.h, pushed: false, top: null };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const moveRowResize = (e: ReactPointerEvent<HTMLDivElement>) => {
    const rr = rowResize.current;
    const l = rr && E.lanes[rr.lane];
    if (!rr || !l) return;
    if (rr.pushed && rr.top && !undoHolds(rr.top)) { rowResize.current = null; return; }   // (undone under the grip: over, as a note drag)
    const w = Math.max(SN_MIN_ROW, rr.h0 + (e.clientY - rr.y0)) / rr.base;
    if (Math.abs(w - (l.h ?? 1)) < 0.005) return;                    // under setLaneHeight's 0.01 step: no change
    if (!rr.pushed) { pushUndo(); rr.pushed = true; rr.top = undoTop(); }
    setLaneHeight(rr.lane, w);
  };
  const endRowResize = () => {
    const rr = rowResize.current;
    if (!rr) return;
    rowResize.current = null;
    if (rr.pushed && E.lanes[rr.lane]?.h !== rr.w0) { bumpNotes(); return; }
    // dragged back to the height it had (or held at its limit): the step goes back, with the redo it set aside — while it
    // is still the one on top, as a note drag's
    if (rr.pushed) { if (undoTop() === rr.top) discardLastUndo(); else markUnsavedSince(rr.top); }
    refreshNotesView();
  };

  return (
    <>
      <div className="sn-body">
        <canvas ref={canvas} onPointerDown={ntDown} onPointerMove={ntMove} onPointerUp={ntUp} onPointerCancel={ntUp} onDoubleClick={ntDbl} onContextMenu={ntCtx} />
        <div className="sn-lanes" style={{ top: RY / uiScale, width: 104 / uiScale }}
          onWheel={(e) => { if (overflow && geom) { scrollNotesRows(e.deltaY, geom.layout.total - geom.layout.viewH); refreshNotesView(); } }}>
          {rows.map((r) => {
            const i = r.lane;
            const l = E.lanes[i];
            if (!l) return null;
            const soloed = E.snSolo === i;
            return (
              <div key={i} data-lane={i} className={`sn-lane${midiLearn === `lane:${i}` ? ' learn' : midiBind(`lane:${i}`) ? ' bound' : ''}${soloed ? ' solo' : ''}`} draggable
                style={{ top: (r.top - RY) / uiScale, height: r.h / uiScale, borderTop: laneDragOver === i ? '2px solid #ff4d8f' : '2px solid transparent' }}
                title="right-click: lane menu (show alone, move, row height, MIDI learn, delete) · drag the grip to reorder · drag the lower edge: row height"
                onDragStart={(e) => { if ((e.target as HTMLElement).classList?.contains('sn-lrsz')) { e.preventDefault(); return; } e.stopPropagation(); e.dataTransfer.setData('snlane/idx', String(i)); e.dataTransfer.effectAllowed = 'move'; }}
                onDragOver={(e) => { if (e.dataTransfer.types.includes('snlane/idx')) { e.preventDefault(); e.stopPropagation(); if (useApp.getState().laneDragOver !== i) setLaneDragOver(i); } }}
                onDragLeave={() => { if (useApp.getState().laneDragOver === i) setLaneDragOver(null); }}
                onDrop={(e) => { const from = Number(e.dataTransfer.getData('snlane/idx')); if (Number.isNaN(from)) return; e.preventDefault(); e.stopPropagation(); setLaneDragOver(null); moveLaneTo(from, i); }}
                onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); const ws = wsSize(); setLaneMenu({ x: Math.min(ws.w - 262, wsX(e.clientX)), y: Math.min(ws.h - 330, wsY(e.clientY)), lane: i }); }}>
                <div className="sn-lgrip">⋮⋮</div>
                <input value={l.name} spellCheck={false} style={{ color: l.color }} onChange={(e) => renameLane(i, e.target.value)} onPointerDown={(e) => e.stopPropagation()} />
                <div className="sn-larrow sn-lsolo" title={soloed ? 'show all lanes (Esc)' : 'show only this lane'}
                  data-help-title={soloed ? 'Show all lanes' : 'Show lane alone'} data-help-shortcut={soloed ? 'Esc' : undefined}
                  data-help={soloed ? 'Bring every lane back.' : `Show only ${l.name || 'this lane'}, filling the notes view; ⤡ or Esc brings the other lanes back. View only — nothing is hidden for good.`} style={{ color: soloed ? '#ff4d8f' : '#575d6d' }} onClick={() => setSnSolo(soloed ? null : i)}>{soloed ? '⤡' : '⤢'}</div>
                {!soloed && <div className="sn-larrow" style={{ color: i === 0 ? '#2a2e3a' : '#575d6d' }} data-help-title="Move lane up"
                  data-help={i === 0 ? 'This is already the top lane. Drag a lane by its ⋮⋮ grip to put it anywhere.' : `Move ${l.name || 'this lane'} one row up. Lanes are shared by the whole project, so its notes in every song move with it — one undo step.`}
                  onClick={() => moveLane(i, -1)}>▲</div>}
                {!soloed && <div className="sn-larrow" style={{ color: i === E.lanes.length - 1 ? '#2a2e3a' : '#575d6d' }} data-help-title="Move lane down"
                  data-help={i === E.lanes.length - 1 ? 'This is already the bottom lane. Drag a lane by its ⋮⋮ grip to put it anywhere.' : `Move ${l.name || 'this lane'} one row down. Lanes are shared by the whole project, so its notes in every song move with it — one undo step.`}
                  onClick={() => moveLane(i, 1)}>▼</div>}
                {/* (a double-click on a row already at its normal height changes nothing: no step) */}
                <div className="sn-lrsz" draggable={false} title="drag: this lane's row height · double-click: back to normal"
                  onPointerDown={(e) => beginRowResize(e, i, r.h)} onPointerMove={moveRowResize} onPointerUp={endRowResize} onPointerCancel={endRowResize}
                  onDoubleClick={(e) => { e.stopPropagation(); if (E.lanes[i]?.h === undefined) return; pushUndo(); setLaneHeight(i, 1, true); }} />
              </div>
            );
          })}
        </div>
        <div className="playhead" style={{ left: 110 }} ref={refPlayhead} />
      </div>
      <div className="sn-footer">
        <button type="button" className={`sn-fbtn${copyCount ? '' : ' off'}`} style={{ background: 'transparent', font: 'inherit' }} disabled={!copyCount}
          title="Copy selected notes, including timing, lanes, velocity and shape · Ctrl/Cmd-C" onKeyDown={(e) => { if (e.key === ' ' || e.key === 'Enter') e.stopPropagation(); }} onClick={() => copyNotes()}>COPY NOTES{copyCount > 1 ? ` ${copyCount}` : ''}</button>
        <button type="button" className={`sn-fbtn paste${pasteCount && ready ? '' : ' off'}`} style={{ background: 'transparent', font: 'inherit', color: pasteCount && ready ? '#7dd8ff' : '#575d6d' }} disabled={!pasteCount || !ready}
          title="Paste copied notes at the playhead on their original lanes · Ctrl/Cmd-V" onKeyDown={(e) => { if (e.key === ' ' || e.key === 'Enter') e.stopPropagation(); }} onClick={() => { if (E.A) pasteNotesAt(secondsToBeat(E.A, now())); }}>PASTE NOTES</button>
        <input className="sn-name" value={sn ? sn.label : 'no selection'} spellCheck={false} title="note name — type to rename" style={{ color: snColor }}
          onChange={(e) => { if (sn) { sn.label = e.target.value; bumpNotes(); } }} />
        <select className="sn-select" value={sn ? String(sn.lane) : '0'} onChange={(e) => { if (sn) { sn.lane = Number(e.target.value); sn.start = snLegal(sn.lane, sn.id, sn.start, sn.dur); bumpNotes(); } }}>
          {E.lanes.map((l, i) => <option key={i} value={String(i)}>{l.name}</option>)}
        </select>
        <select className="sn-select" value={sn ? sn.curve : 'pluck'} onChange={(e) => { if (sn) { pushUndo(); sn.curve = e.target.value; delete sn.kf; bumpNotes(); } }}>
          {SN_CURVES.map((cn) => <option key={cn} value={cn}>{cn}</option>)}
          {sn && !(SN_CURVES as readonly string[]).includes(sn.curve) && <option value={sn.curve}>{sn.curve}</option>}
        </select>
        <div className="sn-vel" title="right-click: MIDI learn (shift-right-click unbinds)" onContextMenu={midiCtx('vel')}>
          <span style={{ color: midiFg('vel', midiLearn) }}>VEL{velTag ? ` · ${velTag}` : ''}</span>
          <input type="range" min={0} max={100} value={sn ? Math.round(sn.velocity * 100) : 0} onChange={(e) => { if (sn) { sn.velocity = Number(e.target.value) / 100; bumpNotes(); } }} />
          <input type="number" min={0} max={1} step={0.01} value={sn ? sn.velocity.toFixed(2) : ''} placeholder="—"
            onChange={(e) => { const v = parseFloat(e.target.value); if (sn && !Number.isNaN(v)) { sn.velocity = Math.max(0, Math.min(1, v)); bumpNotes(); } }} />
        </div>
        <div className="sn-ro"><span>START</span> {sn ? sn.start.toFixed(1) + 'b' : '—'} <span>DUR</span> {sn ? sn.dur.toFixed(1) + 'b' : '—'}</div>
        <div style={{ flex: 1, minWidth: 6 }} />
        <div className="sn-out">out: {sn ? `signal.${sn.lane}` : '—'}</div>
        <div className="sn-fbtn" data-help={sn ? "Open a floating card beside the selected note: its curve, velocity, start and length, output, and a live meter of its value. Double-clicking a note opens one too." : 'Select a note first — this opens its floating info card beside it. Double-clicking a note opens one too.'}
          onClick={() => { if (sn) openNoteCard(sn, canvas.current); }}>INFO</div>
        <div className="sn-fbtn" data-help={sn ? "Copy the selected note's curve, drawn shape and velocity — not its timing or lane — for PASTE SHAPE. Separate from COPY NOTES." : "Select a note first — this copies its curve, drawn shape and velocity for PASTE SHAPE."}
          onClick={() => { if (sn) { E.clipCurve = { curve: sn.curve, kf: sn.kf ? JSON.parse(JSON.stringify(sn.kf)) : null, velocity: sn.velocity }; bumpNotes(); } }}>COPY SHAPE</div>
        <div className="sn-fbtn paste" style={{ color: E.clipCurve ? '#7dd8ff' : '#575d6d' }}
          data-help={E.clipCurve ? `Give the selected note the copied curve (${E.clipCurve.curve}), drawn shape and velocity; its timing and lane stay. Acts on the one note shown in this footer — one undo step.` : 'Nothing copied yet — use COPY SHAPE on a note, then select another note and paste.'}
          onClick={() => { if (sn && E.clipCurve) { pushUndo(); sn.curve = E.clipCurve.curve; sn.velocity = E.clipCurve.velocity; if (E.clipCurve.kf) sn.kf = JSON.parse(JSON.stringify(E.clipCurve.kf)); else delete sn.kf; bumpNotes(); } }}>PASTE SHAPE</div>
        <div className="sn-fbtn del" title={multiN ? `delete the ${multiN} selected notes (Delete key)` : 'delete this note (Delete key)'}
          onClick={() => { if (multiN) { deleteNotes(E.snMulti); setSnSel(E.notes[0] ? E.notes[0].id : null); } else if (sn) { deleteNote(sn.id); setSnSel(E.notes[0] ? E.notes[0].id : null); } }}>
          {multiN ? `DELETE ${multiN}` : 'DELETE'}
        </div>
      </div>
    </>
  );
}
