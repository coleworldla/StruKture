import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { E, type KfPoint } from '@/engine/state';
import { LANES } from '@/engine/draw';
import { drawEditor, drawPreview, ED_PAD, edHitIdx, editorPts, edPt } from '@/engine/drawNotes';
import { bakeFrom, bakePreset, BEHAVIORS, bezY, cfg, EASINGS, presetKey, presetVal, RECIPES, sampleShape, snCurveVal, spacedCurveName, useCurvePresets, type CurvePreset } from '@/engine/curves';
import { bumpNotes, findNote, pushUndo, useNotes } from '@/engine/notes';
import { duration, scrubStart, seekTo } from '@/engine/clock';
import { markDirty, registerDrawer, registerRef } from '@/engine/tick';
import { useApp } from '@/store/app';
import { wsSize, wsX, wsY } from '@/shell/wsRef';
import { useCommitFrame } from '@/shell/commitFrame';
import { uiZoom } from '@/shell/uiScale';
import { fmt } from '@/time/smpte';
import { log } from '@/log/log';
import { midiBind, midiCtx, midiFg, midiLearn as learnTarget, useMidi } from '@/engine/midi';
import type { CurvePayload } from '@/engine/curveTypes';
import { beginCurveDrag } from '@/shell/curveDrag';

const clone = <T,>(o: T): T => JSON.parse(JSON.stringify(o)) as T;
/** What dropping a shape does, for the tooltips of everything that can be dragged. */
const DRAG_TIP = 'onto a KEYFRAMES lane (on its curve between two keys: shapes that segment · anywhere else: stamps it over 4 beats · Shift always stamps) or onto the GENERATOR (WAVES › CURVE)';

/** Hover help for each source row: what the lane is (engine/analysis.ts, engine/curves.ts processed()). */
const SRC_HELP: Record<string, string> = {
  LYRICS: 'The LYRICS lane has no analysis curve or hits of its own — Envelope Follow stays at zero, Beat Pulse fires on every beat and Transient Pulse on every detected hit.',
  LOW: 'The low-frequency level of the mix — kick drum and sub.',
  MID: 'The midrange level of the mix.',
  HIGH: 'The high-frequency level of the mix — hats, cymbals and air.',
  BASS: 'The bass level of the mix — the bass line, a band above LOW.',
  ENERGY: 'The overall loudness of the whole mix.',
  VOCAL: 'An estimate of how strongly a voice is present at each moment.',
  BRIGHTNESS: 'How bright the mix sounds — the weight of its highs against the rest.',
  DENSITY: 'How busy the song is — how many onsets land around each moment.',
  KICK: 'The detected kick hits.',
  SNARE: 'The detected snare hits.',
  HAT: 'The detected hi-hat hits.',
};
const srcHelp = (name: string, kind: string): string => `${SRC_HELP[name] ?? `The ${name} lane.`} ${kind === 'events'
  ? 'Select it to shape how its hits fire: the event browser steps through them and the shape editor sets the pulse each one plays.'
  : kind === 'lyrics' ? 'Select it to give it a BEHAVIOR and easing.'
  : 'Select it to shape it: the preview shows its RAW analysis against the OUTPUT its BEHAVIOR, easing and BLEND LAYER make.'}`;

/** Hover help for each BEHAVIOR: the curve engine/curves.ts processed() makes from it. */
/** Why BEHAVIOR and BLEND LAYER cannot be changed while SIGNAL NOTE is the source. */
const NOTE_MODE_REASON = 'A signal note keeps its own curve — BEHAVIOR and BLEND LAYER shape analysis lanes. Pick a lane on the left to use them.';

const BEH_HELP: Record<string, string> = {
  'Envelope Follow': 'Follows the lane\'s analysis curve frame by frame, through the easing. On KICK, SNARE or HAT each hit plays the EVENT SHAPE at its strength, for as long as the hit lasts.',
  'Beat Pulse': 'Fires the EVENT SHAPE on every beat of the grid, lasting 90% of a beat at the tempo there. Each pulse is as tall as the lane\'s level on that beat (0.9 on a lane with no curve).',
  'Transient Pulse': 'Fires the EVENT SHAPE on every detected hit, as tall as the hit is strong, for the hit\'s length (at least 0.25 s). KICK, SNARE and HAT use their own hits; other lanes use all of them.',
  'Section Ramp': 'Ramps from 0 to 1 across each section, through the easing, and drops back to 0 where the next section starts.',
  'Marker Ramp': 'Ramps from 0 to 1 across every bar — downbeat to downbeat — through the easing, dropping back to 0 on each downbeat.',
  'Step Sequence': 'Holds one level per half-beat: the lane\'s average over that half-beat (onset strength on a lane with no curve), through the easing. GENERATOR › BEHAVIOR writes it as stepped keys.',
  'Manual Envelope': 'Ignores the audio: the envelope drawn in the shape editor is stretched across the whole song. The editor switches to MANUAL ENVELOPE so you can draw it.',
};

/** Hover help for each BLEND LAYER mode (engine/curves.ts processed()). */
const MODE_HELP: Record<'ADD' | 'MULT' | 'MAX', string> = {
  ADD: 'Adds the BLEND LAYER lane, scaled by the amount, onto this lane\'s output — capped at 1.',
  MULT: 'Multiplies the output by the BLEND LAYER lane — at 100% it comes through only where both are up; a lower amount lets more of the output through.',
  MAX: 'Takes the higher of the output and the BLEND LAYER lane, scaled by the amount, at every moment.',
};

function pathFor(fn: (t: number) => number): string {
  const pts: string[] = [];
  for (let i = 0; i <= 24; i++) {
    const t2 = i / 24;
    const v = Math.max(-0.25, Math.min(1.25, fn(t2)));
    pts.push(`${(2 + t2 * 30).toFixed(1)},${(20 - v * 18).toFixed(1)}`);
  }
  return 'M' + pts.join(' L');
}

export function CurveLabCaption() {
  useNotes((s) => s.rev);
  useApp((s) => s.curvesRev);
  const selLane = useApp((s) => s.selLane);
  const snSel = useApp((s) => s.snSel);
  const blendLane = useApp((s) => s.blendLane);
  const blendMode = useApp((s) => s.blendMode);
  const ready = useApp((s) => s.ready);
  const sn = findNote(snSel);
  let txt = '';
  if (selLane === 'NOTE') txt = sn ? `${sn.label} → ${sn.curve}${sn.kf && sn.kf.length > 1 ? ` → ${sn.kf.length} keys` : ''} → signal.${sn.lane}` : 'no note selected';
  else if (ready && E.A) { const c = cfg(selLane); txt = `${selLane} → ${c.behavior.toUpperCase()} → ${c.easing}${blendLane !== 'none' ? ` → ${blendMode} ${blendLane}` : ''}`; }
  return <>{txt}</>;
}

/**
 * `drag`: the shape as it travels when the tile is dragged — taken at the moment the drag starts (a BEZIER's handles, CUSTOM's points).
 * `tip`: said before the click / drag line of the tile's tooltip.
 */
interface Tile { key: string; name: string; path: string; sel: boolean; user?: boolean; tip?: string; pick: () => void; drag: () => CurvePayload; ctx?: (e: ReactMouseEvent) => void }

/** A ☆ tile's right-click menu: where it opens (layout px of the zoomed app root — it is `position: fixed`) and the preset it is for. */
interface StarMenu { x: number; y: number; p: CurvePreset }
const STAR_MENU_W = 196;

/**
 * The preview's playhead, handed to the frame loop by a ref callback made once: an inline `(el) => registerRef(…)` is a
 * new function every render, so React detaches it (null) and attaches the new one — and every registerRef marks every
 * canvas of the app dirty.
 */
const refPlayhead = (el: HTMLElement | null) => registerRef('ph_prev', el);

export function CurveLabPanel() {
  const notesRev = useNotes((s) => s.rev);
  const curvesRev = useApp((s) => s.curvesRev);
  const selLane = useApp((s) => s.selLane);
  const snSel = useApp((s) => s.snSel);
  const selEv = useApp((s) => s.selEv);
  const blendLane = useApp((s) => s.blendLane);
  const blendMode = useApp((s) => s.blendMode);
  const blendAmt = useApp((s) => s.blendAmt);
  const midiLearn = useApp((s) => s.midiLearn);
  const midiRev = useMidi((s) => s.rev);
  const ready = useApp((s) => s.ready);
  const setSelLane = useApp((s) => s.setSelLane);
  const setSelEv = useApp((s) => s.setSelEv);
  const setBlendLane = useApp((s) => s.setBlendLane);
  const setBlendMode = useApp((s) => s.setBlendMode);
  const setBlendAmt = useApp((s) => s.setBlendAmt);
  const setEdMenu = useApp((s) => s.setEdMenu);
  const bumpCurves = useApp((s) => s.bumpCurves);
  const presets = useCurvePresets((s) => s.presets);
  const fromProject = useCurvePresets((s) => s.fromProject);
  const addPreset = useCurvePresets((s) => s.add);
  const removePreset = useCurvePresets((s) => s.remove);
  const [starMenu, setStarMenu] = useState<StarMenu | null>(null);
  // Every commit of this panel used to hand the playhead over again, and so repaint every canvas on the next frame — the
  // stable ref no longer does it, so a commit asks for that frame itself (useCommitFrame): every one but those where only
  // the ☆ menu opened or closed (a DOM menu no drawer reads), which get it only when the next tick finds the paused spectrum
  // and LYRICS showing another time than the playhead's (a paused seek, scrub or reset since: this frame is what shows them
  // at the new time). A parent's render still gives its frame.
  useCommitFrame([notesRev, curvesRev, selLane, snSel, selEv, blendLane, blendMode, blendAmt, midiLearn, midiRev, ready, setSelLane, setSelEv, setBlendLane, setBlendMode, setBlendAmt, setEdMenu, bumpCurves, presets, fromProject, addPreset, removePreset], [starMenu]);
  const prev = useRef<HTMLCanvasElement>(null);
  const editor = useRef<HTMLCanvasElement>(null);
  const stateRef = useRef({ selLane, snSel, blendLane, blendMode, blendAmt });
  stateRef.current = { selLane, snSel, blendLane, blendMode, blendAmt };

  useEffect(() => {
    const drawP = () => { const s = stateRef.current; drawPreview(prev.current, s.selLane, findNote(s.snSel), { lane: s.blendLane, mode: s.blendMode, amt: s.blendAmt }); };
    const drawE = () => { const s = stateRef.current; drawEditor(editor.current, s.selLane, findNote(s.snSel)); };
    registerDrawer('prev', drawP);
    registerDrawer('editor', drawE);
    const ro = new ResizeObserver(() => { drawP(); drawE(); });
    if (prev.current) ro.observe(prev.current);
    if (editor.current) ro.observe(editor.current);
    return () => { registerDrawer('prev', null); registerDrawer('editor', null); ro.disconnect(); };
  }, []);

  useEffect(() => { markDirty(); }, [selLane, snSel, blendLane, blendMode, blendAmt, ready]);

  // Esc lets go of the ☆ menu and of nothing else (the capture phase, before the app's keys see it)
  useEffect(() => {
    if (!starMenu) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setStarMenu(null); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [starMenu]);

  const noteMode = selLane === 'NOTE';
  const sn = findNote(snSel);
  const A = E.A;
  // a signal note has no lane config: cfg('NOTE') made one that nothing read (behaviour clicks went nowhere) and the project saved
  const c = ready && A && !noteMode ? cfg(selLane) : null;
  const curveLanes = LANES.filter((l) => l.name !== 'WAVEFORM');

  // ---------- event browser ----------
  const evList = A ? (A.events[selLane as 'KICK' | 'SNARE' | 'HAT'] || A.events.KICK) : [];
  const evLane = A && A.events[selLane as 'KICK' | 'SNARE' | 'HAT'] ? selLane : 'KICK';
  const ev = evList[Math.min(selEv, Math.max(0, evList.length - 1))];
  const goEvent = (i: number) => { const e = evList[i]; setSelEv(i); if (e) seekTo(e.t); markDirty(); };

  // ---------- shape editor ----------
  const ensureBaked = () => {
    if (!noteMode) return true;
    if (!sn) return false;
    if (!sn.kf || sn.kf.length < 2) { pushUndo(); bakePreset(sn); }
    return true;
  };
  const edDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!ensureBaked()) return;
    const pts = editorPts(selLane, sn);
    const { mx, my } = edPt(e);
    const bi = edHitIdx(pts, mx, my, 0.08);
    E.dragIdx = bi;
    if (bi >= 0) { E.edLast = bi; e.currentTarget.setPointerCapture(e.pointerId); markDirty(); }
  };
  const edMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (E.dragIdx < 0) return;
    const pts = editorPts(selLane, sn);
    const r = e.currentTarget.getBoundingClientRect();
    const P = ED_PAD;
    let mx = Math.max(0, Math.min(1, (e.clientX - r.left - P) / (r.width - 2 * P)));
    const my = Math.max(0, Math.min(1, 1 - (e.clientY - r.top - P) / (r.height - 2 * P)));
    const i = E.dragIdx;
    if (i === 0) mx = 0;
    if (i === pts.length - 1) mx = 1;
    if (i > 0) mx = Math.max(mx, pts[i - 1][0] + 0.01);
    if (i < pts.length - 1) mx = Math.min(mx, pts[i + 1][0] - 0.01);
    pts[i] = [mx, my, pts[i][2]];
    markDirty();
  };
  const edUp = () => { if (E.dragIdx >= 0) { E.dragIdx = -1; markDirty(); bumpNotes(); } E.dragIdx = -1; };
  const edDbl = (e: ReactMouseEvent<HTMLCanvasElement>) => {
    if (!ensureBaked()) return;
    const pts = editorPts(selLane, sn);
    const { mx, my } = edPt(e);
    const bi = edHitIdx(pts, mx, my);
    if (bi > 0 && bi < pts.length - 1) pts.splice(bi, 1);
    else if (bi === -1) { pts.push([mx, my]); pts.sort((a, b) => a[0] - b[0]); }
    markDirty();
    bumpNotes();
  };
  const edCtx = (e: ReactMouseEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const pts = editorPts(selLane, sn);
    const { mx, my } = edPt(e);
    const bi = edHitIdx(pts, mx, my);
    if (bi < 0) return;
    const ws = wsSize();
    setEdMenu({ x: Math.min(ws.w - 130, wsX(e.clientX)), y: Math.min(ws.h - 150, wsY(e.clientY)), i: bi });
  };

  // ---------- tiles ----------
  const bz = c ? c.bez || (c.bez = [0.25, 0.1, 0.75, 0.9]) : [0.25, 0.1, 0.75, 0.9];
  /** the lane's handles as they are when a drag starts (a preset may have replaced the array since this render) */
  const bezNow = (): [number, number, number, number] => { const b = (c && c.bez) || bz; return [b[0], b[1], b[2], b[3]]; };
  const tiles: Tile[] = [];
  for (const rn of RECIPES) {
    const sel = noteMode ? !!(sn && !(sn.kf && sn.kf.length > 1) && sn.curve === rn) : !!(c && c.easing === rn);
    tiles.push({ key: 'r:' + rn, name: rn.toUpperCase(), path: pathFor((t) => snCurveVal(rn, t)), sel,
      drag: () => ({ kind: 'recipe', name: rn }),
      pick: () => { if (noteMode) { if (sn) { pushUndo(); sn.curve = rn; delete sn.kf; bumpNotes(); } } else if (c) { c.easing = rn; bumpCurves(); markDirty(); } } });
  }
  for (const e of EASINGS) {
    const disp = e.name.replace(/^ease/, '');
    const sel = noteMode ? !!(sn && !(sn.kf && sn.kf.length > 1) && sn.curve.replace(/ /g, '') === disp) : !!(c && c.easing === e.name);
    const fn = e.fn ? e.fn : e.name === 'BEZIER' ? (t: number) => bezY(t, bz[0], bz[1], bz[2], bz[3]) : (t: number) => (c ? sampleShape(c.manual, t) : t);
    tiles.push({ key: 'e:' + e.name, name: disp, path: pathFor(fn), sel,
      drag: (): CurvePayload => e.fn ? { kind: 'easing', name: e.name }
        : e.name === 'BEZIER' ? { kind: 'bezier', name: 'BEZIER', bez: bezNow() }
        : { kind: 'points', name: 'CUSTOM', pts: c ? clone(c.manual) : [[0, 0, 'linear'], [1, 1]] },
      pick: () => {
        if (noteMode) { if (sn && e.fn) { pushUndo(); sn.curve = spacedCurveName(disp); delete sn.kf; bumpNotes(); } }
        else if (c) { c.easing = e.name; bumpCurves(); markDirty(); }
      } });
  }
  // ★ this device's presets, then ☆ the open project's own (not on this device: shown and saved with the project, never
  // copied onto the device unless the user keeps it — its right-click › Keep on this computer). The thumbnail and the
  // drag are presetVal: a lane preset draws and drops as its lane played (CUSTOM's own points, not a sine)
  presets.forEach((p, pi) => {
    const own = !!fromProject[pi];
    tiles.push({ key: 'u:' + pi, name: (own ? '☆ ' : '★ ') + p.name, path: pathFor((t) => presetVal(p, t)), sel: false, user: true,
      tip: own ? 'this preset came with the project — this device\'s library does not have it · right-click: keep it on this computer (★), or remove it from the project' : undefined,
      drag: () => ({ kind: 'preset', preset: clone(p) }),
      // a step only for the note it changes, as the RECIPES and EASINGS tiles take one — a lane's CURVE LAB config is in no
      // step, and with no note selected nothing changes (it pushed first, either way: Ctrl+Z popped a step that gave back nothing)
      pick: () => {
        if (noteMode) {
          if (!sn) return;
          pushUndo();
          if (p.kind === 'note') { sn.curve = p.curve || 'pluck'; if (p.kf) sn.kf = clone(p.kf); else delete sn.kf; }
          else { sn.curve = (RECIPES as readonly string[]).includes(p.easing || '') ? p.easing! : 'ramp'; sn.kf = bakeFrom(p); }
          bumpNotes();
        } else if (c) {
          if (p.kind === 'lane') { c.easing = p.easing || 'easeOutCubic'; if (p.bez) c.bez = clone(p.bez); if (p.manual) c.manual = clone(p.manual); }
          else { c.easing = 'MANUAL'; c.manual = clone(p.kf || [[0, 0], [1, 1]]) as KfPoint[]; }
          bumpCurves(); markDirty();
        }
        log('info', 'curves', `applied preset · ${p.name}`);
      },
      // a ☆ opens its menu (keep it, or remove it); a ★ has nothing to keep — its right-click is the delete
      ctx: (e) => {
        e.preventDefault();
        if (own) { const z = uiZoom(); setStarMenu({ x: Math.max(0, Math.min(window.innerWidth - STAR_MENU_W * z, e.clientX)) / z, y: Math.max(0, Math.min(window.innerHeight - 90 * z, e.clientY)) / z, p }); }
        else if (window.confirm(`Delete curve preset "${p.name}"?`)) removePreset(pi);
      } });
  });
  /**
   * Where the ☆ `p` is in the list now, found by what it is (a project opened while its menu was up changes the list) —
   * -1 when it is gone or no longer the project's own, and then the menu does nothing.
   */
  const ownAt = (p: CurvePreset) => {
    const { presets: list, fromProject: own } = useCurvePresets.getState();
    const k = presetKey(p);
    const at = list.findIndex((q) => presetKey(q) === k);
    return at >= 0 && own[at] ? at : -1;
  };
  /**
   * ☆ › Keep on this computer: the project's preset goes onto the device as it is — the same name and shape, so it IS the
   * preset (★ from now on, in every project) and not a copy beside it. The tooltip used to say "pick it, then + SAVE", and
   * + SAVE's name prompt offers "<LANE> curve": the copy was another preset, and the ☆ stayed.
   */
  const keepStar = (p: CurvePreset) => {
    setStarMenu(null);
    if (ownAt(p) >= 0) addPreset(clone(p));
  };
  const removeStar = (p: CurvePreset) => {
    setStarMenu(null);
    if (ownAt(p) < 0 || !window.confirm(`Remove curve preset "${p.name}" from this project?`)) return;
    const at = ownAt(p);
    if (at >= 0) removePreset(at);
  };
  const saveCurvePreset = () => {
    const nm = (window.prompt('Preset name', noteMode && sn ? `${sn.curve} edit` : `${selLane} curve`) || '').trim();
    if (!nm) return;
    let p: CurvePreset;
    if (noteMode) { if (!sn) return; p = { name: nm, kind: 'note', curve: sn.curve, kf: sn.kf ? clone(sn.kf) : null }; }
    else if (c) p = { name: nm, kind: 'lane', easing: c.easing, bez: c.bez ? clone(c.bez) : null, manual: c.manual ? clone(c.manual) : null };
    else return;
    addPreset(p);
  };

  // the shape editor's curve as it stands, to drag: the note's own keys (or its preset, baked), else the lane's event shape / manual envelope
  const editorShape = (): CurvePayload | null => {
    if (noteMode) {
      if (!sn) return null;
      if (sn.kf && sn.kf.length > 1) return { kind: 'points', name: `${sn.label || 'note'} curve`, pts: clone(sn.kf) };
      const pts: KfPoint[] = [];
      for (let i = 0; i <= 32; i++) { const t = i / 32; const pt: KfPoint = [t, Math.round(snCurveVal(sn.curve, t) * 1000) / 1000]; if (i < 32) pt.push('linear'); pts.push(pt); }
      return { kind: 'points', name: sn.curve, pts };
    }
    if (!c) return null;
    return c.behavior === 'Manual Envelope' ? { kind: 'points', name: `${selLane} manual envelope`, pts: clone(c.manual) } : { kind: 'points', name: `${selLane} event shape`, pts: clone(c.shape) };
  };
  const dragEditorShape = (e: ReactPointerEvent) => { const p = editorShape(); if (p) beginCurveDrag(p, e); };

  const shapeTitle = noteMode ? 'NOTE CURVE — drag to keyframe' : c && c.behavior === 'Manual Envelope' ? 'MANUAL ENVELOPE' : 'EVENT SHAPE';
  const evLabel = ev ? `${evLane} ${Math.min(selEv, evList.length - 1) + 1} / ${evList.length}` : 'no events';
  const blendOpts = [{ v: 'none', name: '— no layer —' }, ...curveLanes.filter((l) => l.kind === 'curve' && l.name !== selLane).map((l) => ({ v: l.name, name: l.name }))];
  const snColor = sn ? (E.lanes[sn.lane]?.color ?? '#575d6d') : '#575d6d';

  return (
    <div className="cl-body">
      <div className="cl-src">
        <div className={`cl-srcrow${noteMode ? ' on' : ''}`} onClick={() => { setSelLane('NOTE'); markDirty(); }}
          data-help="Edit the selected signal note's own curve — the preview shows its signal lane with the note highlighted, and a RECIPES & EASING tile or a point drawn in the shape editor changes that note only. Select a note in SIGNAL NOTES first.">
          <div className="cl-dot" style={{ background: snColor }} />
          <div className="cl-srcname">SIGNAL NOTE</div>
        </div>
        {curveLanes.map((l) => (
          <div key={l.name} className={`cl-srcrow${selLane === l.name ? ' on' : ''}`} onClick={() => { setSelLane(l.name); setSelEv(0); markDirty(); }}
            data-help={srcHelp(l.name, l.kind)}>
            <div className="cl-dot" style={{ background: l.color }} />
            <div className="cl-srcname">{l.name}</div>
          </div>
        ))}
      </div>
      <div className="cl-mid">
        <div className="cl-prev" onPointerDown={(e) => scrubStart(e, (px, r) => (px / r.width) * duration())}>
          <canvas ref={prev} />
          {!noteMode && c && (
            // the preview itself scrubs the transport: only this grip drags (and its press never reaches the scrub)
            <div className="cl-grip cl-prevgrip" title={`drag ${selLane}'s behaviour (${c.behavior}): onto a KEYFRAMES lane it is baked over the section under the drop · onto the GENERATOR it picks BEHAVIOR with ${selLane}`}
              onPointerDown={(e) => { e.stopPropagation(); beginCurveDrag({ kind: 'behavior', lane: selLane }, e); }}>⠿</div>
          )}
          <div className="playhead" ref={refPlayhead} />
        </div>
        <div className="cl-evrow">
          {(noteMode ? !!sn : !!c) && <div className="cl-grip" title={`drag this shape ${DRAG_TIP}`} onPointerDown={dragEditorShape}>⠿</div>}
          <div className="cl-shapetitle">{shapeTitle}</div>
          <div className="cl-evbtn" title="Event browser — previous hit. Steps through the detected hits on this lane; the playhead follows so you can audition how the shape below fires on each hit." onClick={() => goEvent(Math.max(0, selEv - 1))}
            data-help-title="Previous hit" data-help="Step back to the previous detected hit — the playhead jumps to it so you can hear how the shape below fires there. A lane without hits of its own steps through KICK's.">‹</div>
          <div className="cl-evlabel" title="Event browser: hit index / total hits on this lane. The playhead jumps to each hit so you hear the shape below on that hit.">{evLabel}</div>
          <div className="cl-evbtn" title="Event browser — next hit" onClick={() => goEvent(Math.min(evList.length - 1, selEv + 1))}
            data-help-title="Next hit" data-help="Step on to the next detected hit — the playhead jumps to it so you can hear how the shape below fires there. A lane without hits of its own steps through KICK's.">›</div>
        </div>
        <div className="cl-editor">
          <canvas ref={editor} onPointerDown={edDown} onPointerMove={edMove} onPointerUp={edUp} onPointerCancel={edUp} onDoubleClick={edDbl} onContextMenu={edCtx} />
          <div className="cl-midibtns">
            {(['edY', 'edX'] as const).map((t) => (
              <div key={t} className={`cl-midibtn${midiLearn === t ? ' learn' : midiBind(t) ? ' bound' : ''}`}
                title={t === 'edY' ? 'MIDI learn: knob → selected point value (shift-right-click to unbind)' : 'MIDI learn: knob → selected point time (shift-right-click to unbind)'}
                onClick={() => learnTarget(t)} onContextMenu={midiCtx(t)}>
                {t === 'edY' ? 'MIDI Y' : 'MIDI X'}{midiBind(t) ? ` · ${midiBind(t)}` : ''}
              </div>
            ))}
          </div>
          <div className="cl-edhint">dbl-click add/remove · right-click point = interp</div>
        </div>
        <div className="cl-ro">
          <div><span>START</span> {ev ? fmt(ev.t) : '—'}</div>
          <div><span>DUR</span> {ev ? ev.dur.toFixed(2) + 's' : '—'}</div>
          <div><span>INT</span> {ev ? ev.intensity.toFixed(2) : '—'}</div>
        </div>
      </div>
      <div className="cl-rail">
        <div>
          <div className="cl-head">BEHAVIOR</div>
          <div className="cl-behaviors">
            {BEHAVIORS.map((b) => (
              <div key={b} className={`cl-beh${c && c.behavior === b ? ' on' : ''}${noteMode ? ' off' : ''}`} onClick={() => { if (c) { c.behavior = b; bumpCurves(); markDirty(); } }}
                aria-disabled={noteMode || undefined} data-help-disabled={noteMode ? NOTE_MODE_REASON : undefined}
                data-help={`${BEH_HELP[b] ?? 'A CURVE LAB behaviour.'}${noteMode ? '' : ` Click to use it on ${selLane}.`}`}>{b}</div>
            ))}
          </div>
        </div>
        <div>
          <div className="cl-headrow">
            <div className="cl-head" style={{ marginBottom: 0 }}>RECIPES &amp; EASING</div>
            <div className="cl-count">{presets.length ? `${presets.length} saved` : ''}</div>
            <div className="cl-save" title="Save the current curve as a reusable preset (right-click a ★ preset to delete it · a ☆ one — the project's — to keep it on this computer or remove it)" onClick={saveCurvePreset}>+ SAVE</div>
          </div>
          <div className="cl-grid">
            {tiles.map((t) => (
              <div key={t.key} className={`cl-tile${t.sel ? ' on' : ''}${t.user ? ' user' : ''}`} title={`${t.tip ? `${t.tip} · ` : ''}click: use it here · drag it ${DRAG_TIP}`}
                onPointerDown={(e) => beginCurveDrag(t.drag(), e)} onClick={t.pick} onContextMenu={t.ctx}>
                <svg width="30" height="18" viewBox="0 0 34 22"><path d={t.path} fill="none" stroke={t.sel ? '#ff4d8f' : t.user ? '#ffc94d' : '#8a90a0'} strokeWidth="1.8" /></svg>
                <div className="cl-tilename">{t.name}</div>
              </div>
            ))}
          </div>
        </div>
        {c && c.easing === 'BEZIER' && (
          <div>
            <div className="cl-head">BEZIER HANDLES</div>
            <div className="cl-box">
              {['P1 X', 'P1 Y', 'P2 X', 'P2 Y'].map((nm, i) => (
                <div key={nm} className="cl-bezrow" title="right-click: MIDI learn (shift-right-click unbinds)" onContextMenu={midiCtx(`bez${i}`)}>
                  <span className="cl-bezname" style={{ color: midiFg(`bez${i}`, midiLearn) }}>{nm}</span>
                  <input type="range" min={0} max={100} value={Math.round(bz[i] * 100)} onChange={(e) => { bz[i] = Number(e.target.value) / 100; bumpCurves(); markDirty(); }} />
                  <input type="number" min={0} max={1} step={0.01} value={bz[i].toFixed(2)} onChange={(e) => { const v = parseFloat(e.target.value); if (!Number.isNaN(v)) { bz[i] = Math.max(0, Math.min(1, v)); bumpCurves(); markDirty(); } }} />
                </div>
              ))}
              <div className="cl-bezstr">cubic-bezier({bz.map((v) => v.toFixed(2)).join(', ')})</div>
            </div>
          </div>
        )}
        <div>
          <div className="cl-head" title="Optional: mix a second analysis lane into this lane's output curve. ADD sums, MULT gates (only fires when both are up), MAX takes the louder. Leave on '— no layer —' to output the lane as-is.">BLEND LAYER <span style={{ color: '#3a3f4d' }}>(optional)</span></div>
          {/* the blend layer mixes into the selected ANALYSIS lane; a signal note's preview ignores it, and editing it here only
              changed what the next lane picked would do — so with SIGNAL NOTE selected it is shown, but cannot be changed */}
          <div className={`cl-box${noteMode ? ' cl-off' : ''}`} style={{ gap: 7 }} data-help-row={noteMode ? 'BLEND LAYER' : undefined}>
            {noteMode && <div className="cl-offnote">{NOTE_MODE_REASON}</div>}
            <select className="cl-select" value={blendLane} disabled={noteMode} onChange={(e) => { setBlendLane(e.target.value); markDirty(); }}>
              {blendOpts.map((o) => <option key={o.v} value={o.v}>{o.name}</option>)}
            </select>
            <div className="cl-modes">
              {(['ADD', 'MULT', 'MAX'] as const).map((m) => <div key={m} className={`cl-mode${blendMode === m ? ' on' : ''}${noteMode ? ' off' : ''}`} onClick={() => { if (noteMode) return; setBlendMode(m); markDirty(); }}
                aria-disabled={noteMode || undefined} data-help-disabled={noteMode ? NOTE_MODE_REASON : undefined}
                data-help={`${MODE_HELP[m]}${blendLane === 'none' ? ' Pick a layer in the menu above for it to take effect.' : ''}`}>{m}</div>)}
            </div>
            <div className="cl-blendamt" title="right-click: MIDI learn (shift-right-click unbinds)" onContextMenu={midiCtx('blend')}>
              <span className="cl-blendtag" style={{ color: midiLearn === 'blend' ? '#ff4d8f' : '#ffc94d' }}>{midiBind('blend')}</span>
              <input type="range" min={0} max={100} value={Math.round(blendAmt * 100)} disabled={noteMode} onChange={(e) => { setBlendAmt(Number(e.target.value) / 100); markDirty(); }} />
              <input type="number" min={0} max={100} step={1} value={Math.round(blendAmt * 100)} disabled={noteMode} onChange={(e) => { const v = parseFloat(e.target.value); if (!Number.isNaN(v)) { setBlendAmt(Math.max(0, Math.min(100, v)) / 100); markDirty(); } }} />
            </div>
          </div>
        </div>
      </div>
      {starMenu && (
        <>
          <div className="scrim fixed cl-starscrim" onClick={() => setStarMenu(null)} onContextMenu={(e) => { e.preventDefault(); setStarMenu(null); }} />
          <div className="menu ntmenu cl-starmenu" style={{ position: 'fixed', left: starMenu.x, top: starMenu.y, width: STAR_MENU_W }}>
            <div className="cap">☆ {starMenu.p.name.toUpperCase()} · THIS PROJECT'S</div>
            <div className="item" title="Add it to this computer's presets as it is — it shows as ★ from now on, in every project" onClick={() => keepStar(starMenu.p)}>
              <div className="ico">★</div>Keep on this computer
            </div>
            <div className="item" style={{ color: '#f36f7c' }} title="Take it out of this project (the next save leaves it out)" onClick={() => removeStar(starMenu.p)}>
              <div className="ico">✕</div>Remove from this project
            </div>
          </div>
        </>
      )}
    </div>
  );
}
