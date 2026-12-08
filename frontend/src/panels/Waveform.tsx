import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { cueHitAt, drawWf } from '@/engine/draw';
import { E, songDataFor } from '@/engine/state';
import { now, scrubStart, seekTo } from '@/engine/clock';
import { markDirty, registerDrawer, registerRef } from '@/engine/tick';
import { useApp } from '@/store/app';
import { openTempoEditor } from '@/engine/tempo';
import { TEMPO_COLOR, TEMPO_STRIP_H, WF_CUE_TOP, WF_SECTION_H, tempoMarkerHitAt } from '@/engine/tempoMarkerDrawing';
import { SectionSnapButton, SectionStrip } from './SectionStrip';
import { alignGridToKick, gridConfidence, gridOffsetBeats, setGridOffset } from '@/engine/gridNudge';
import { log } from '@/log/log';

/**
 * The grid onto the music [0.31.0]: ◂ / ▸ move the BPM / BEAT GRID by 1/16 beat (Shift: a whole beat — the bars), GRID says
 * how far it sits from the analysis, ALIGN KICK puts the line nearest the playhead on its kick (Shift: as beat 1), and the
 * ON GRID chip says how well the kicks line up — a click applies the move it suggests. Each move is one undo step and a LOG line.
 */
function GridControls({ ready }: { ready: boolean }) {
  useApp((s) => s.analysisRev);
  const A = E.A, songId = E.songId;
  if (!A || !songId) return null;
  const run = (fn: () => unknown) => { try { fn(); markDirty(); } catch (e) { log('warn', 'tempo', (e as Error).message); } };
  const off = gridOffsetBeats(A);
  const conf = gridConfidence(A, songDataFor(songId).buffer);
  const pct = conf.score === null ? null : Math.round(conf.score * 100);
  const level = pct === null ? '' : pct >= 80 ? ' good' : pct >= 50 ? ' fair' : ' poor';
  const sign = (v: number, d: number) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(d)}`;
  const fix = conf.suggestedOffsetBeats ?? 0;
  return (
    <>
      <button className="wf-follow wf-grid" disabled={!ready} data-help-title="Grid earlier" data-help="Move the BPM / BEAT GRID 1/16 beat earlier — beats, downbeats, PHASE·BEAT / BAR, the KEYFRAMES bars and the GENERATOR follow; keys and notes stay where they are. Shift: a whole beat, moving the bars. One undo step." onClick={(e) => run(() => setGridOffset(-(e.shiftKey ? 1 : 1 / 16)))}>◂</button>
      <span className="wf-gridoff" data-help-title="Grid offset" data-help={off === null ? 'How far the grid was moved from the analysis — nothing to compare it with on this song.' : `The grid sits ${sign(off, 2)} beat from where the analysis put it (0 = untouched).`}>GRID {off === null ? '—' : sign(off, 2)}</span>
      <button className="wf-follow wf-grid" disabled={!ready} data-help-title="Grid later" data-help="Move the BPM / BEAT GRID 1/16 beat later (Shift: a whole beat, moving the bars). One undo step." onClick={(e) => run(() => setGridOffset(e.shiftKey ? 1 : 1 / 16))}>▸</button>
      <button className="wf-follow" disabled={!ready} data-help-title="Align to kick" data-help="Put the grid line nearest the playhead on the kick there — its attack read from the audio, to about a millisecond. Shift: make that kick beat 1 of a bar (a drop the downbeats put late). One undo step." onClick={(e) => run(() => alignGridToKick(now(), { bar: e.shiftKey }))}>ALIGN KICK</button>
      {pct !== null && (
        <span className={`wf-gridconf${level}`} role="button"
          data-help-title="Grid confidence"
          data-help={`${pct}% of ${conf.kicks} kicks are on a grid line (within 0.1 beat); their offsets agree ${Math.round((conf.consistency ?? 0) * 100)}%, typically ${sign(conf.offsetMs ?? 0, 1)} ms from the lines (${conf.resolution === 'audio' ? 'read from the audio' : 'from the analysis frames, to 33 ms'}).${fix ? ` Click to move the grid ${sign(fix, 2)} beat onto them.` : ' Nothing to move.'}${conf.note ? ` ${conf.note}.` : ''}`}
          onClick={() => { if (fix) run(() => setGridOffset(fix)); }}>ON GRID {pct}%</span>
      )}
    </>
  );
}

interface WfDrag { sx: number; moved: boolean; vs: number }
const refPlayhead = (el: HTMLElement | null) => registerRef('ph_wf', el);

export function WaveformPanel() {
  const zoom = useApp((s) => s.wfZoom);
  const follow = useApp((s) => s.wfFollow);
  const setWfZoom = useApp((s) => s.setWfZoom);
  const setWfFollow = useApp((s) => s.setWfFollow);
  const rev = useApp((s) => s.analysisRev);
  const ready = useApp((s) => s.ready);
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<WfDrag | null>(null);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const [sectionView, setSectionView] = useState(() => ({ start: 0, end: E.A?.dur ?? 60 }));

  useEffect(() => {
    const cvEl = canvas.current;
    const draw = () => {
      drawWf(cvEl, E.songId ? songDataFor(E.songId).buffer : null, zoomRef.current, false);
      const start = E.wfVS, end = start + (E.wfVD || E.A?.dur || 60);
      setSectionView((view) => view.start === start && view.end === end ? view : { start, end });
    };
    registerDrawer('wf', draw);
    const ro = new ResizeObserver(() => draw());
    if (cvEl) ro.observe(cvEl);
    // wheel must be non-passive to stop the page from scrolling/zooming
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      if (!E.A || !cvEl) return;
      const r = cvEl.getBoundingClientRect();
      const fx = (e.clientX - r.left) / r.width;
      const vs = E.wfVS;
      const vd = E.wfVD || E.A.dur;
      const tAt = vs + fx * vd;
      let z = zoomRef.current * Math.pow(1.18, -Math.sign(e.deltaY));
      z = Math.max(1, Math.min(800, z));
      const nvd = E.A.dur / z;
      E.wfCenter = tAt - fx * nvd + nvd / 2;
      markDirty();
      useApp.getState().setWfZoom(z);
      useApp.getState().setWfFollow(false);
    };
    cvEl?.addEventListener('wheel', wheel, { passive: false });
    return () => { registerDrawer('wf', null); ro.disconnect(); cvEl?.removeEventListener('wheel', wheel); };
  }, []);

  useEffect(() => { markDirty(); }, [zoom, follow, rev]);

  const wfDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!E.A) return;
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left;
    const py = e.clientY - r.top;
    const vs = E.wfVS;
    const vd = E.wfVD || E.A.dur;
    const marker = tempoMarkerHitAt(E.A.tempoMap ?? [{ start: 0, bpm: E.A.bpm }], px, py, r.width, vs, vd);
    if (marker) { e.stopPropagation(); openTempoEditor(marker.start); return; }
    const cue = cueHitAt(px, py - (WF_CUE_TOP - WF_SECTION_H), r.width, vs, vd);
    if (cue) { e.stopPropagation(); useApp.getState().openCueCard(cue.id, e.clientX, e.clientY); seekTo(cue.t); return; }
    const phx = ((now() - vs) / vd) * r.width;
    if (Math.abs(px - phx) < 9 || zoomRef.current <= 1) { scrubStart(e, (x, rr) => vs + (x / rr.width) * vd); return; }
    drag.current = { sx: e.clientX, moved: false, vs };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const wfMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    if (!d || !E.A) return;
    const r = e.currentTarget.getBoundingClientRect();
    const dx = e.clientX - d.sx;
    if (Math.abs(dx) > 3) d.moved = true;
    if (d.moved) {
      const vd = E.wfVD || E.A.dur;
      E.wfCenter = Math.max(0, Math.min(E.A.dur, d.vs + vd / 2 - (dx / r.width) * vd));
      if (useApp.getState().wfFollow) useApp.getState().setWfFollow(false);
      markDirty();
    }
  };

  const wfUp = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    drag.current = null;
    if (d && !d.moved && E.A) {
      const r = e.currentTarget.getBoundingClientRect();
      const px = e.clientX - r.left;
      const vs = E.wfVS;
      const vd = E.wfVD || E.A.dur;
      seekTo(vs + (px / r.width) * vd);
    }
  };

  const wfDbl = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!E.A) return;
    const r = e.currentTarget.getBoundingClientRect();
    const py = e.clientY - r.top;
    if (py < 0 || py >= TEMPO_STRIP_H) return;
    const px = e.clientX - r.left;
    const vd = E.wfVD || E.A.dur;
    const marker = tempoMarkerHitAt(E.A.tempoMap ?? [{ start: 0, bpm: E.A.bpm }], px, py, r.width, E.wfVS, vd);
    openTempoEditor(marker?.start ?? E.wfVS + (px / r.width) * vd);
  };

  const zoom100 = Math.round((Math.log(zoom) / Math.log(800)) * 100);

  return (
    <>
      <div className="tl-secstrip wf-secstrip">
        <SectionStrip viewStart={sectionView.start} viewEnd={sectionView.end} onDragStart={() => setWfFollow(false)} />
      </div>
      <div className="wf-body">
        <canvas ref={canvas} title="Click a BPM marker to edit; double-click the green BPM strip to add a marker" onPointerDown={wfDown} onPointerMove={wfMove} onPointerUp={wfUp} onPointerCancel={wfUp} onDoubleClick={wfDbl} />
        <div className="playhead" ref={refPlayhead} />
      </div>
      <div className="wf-footer">
        <span className="dim">ZOOM</span>
        <input type="range" min={0} max={100} value={zoom100}
          onChange={(e) => {
            const z = Math.max(1, Math.pow(800, Number(e.target.value) / 100));
            if (!useApp.getState().wfFollow && E.A) E.wfCenter = E.wfVS + (E.wfVD || E.A.dur) / 2;
            markDirty();
            setWfZoom(z);
          }} />
        <span className="zoomtxt">×{zoom.toFixed(1)}</span>
        <div className={`wf-follow${follow ? ' on' : ''}`}
          data-help={follow
            ? 'On: the WAVEFORM view stays centred on the playhead while the song plays. Click to stop following and leave the view where it is — zooming with the wheel or dragging the view also switches it off.'
            : 'Off: the WAVEFORM view stays where you left it. Click to keep it centred on the playhead while the song plays. At ×1 zoom the whole song is in view, so following changes nothing.'}
          onClick={() => { markDirty(); setWfFollow(!follow); }}>FOLLOW PLAYHEAD</div>
        <SectionSnapButton />
        <button className="wf-follow" style={{ color: TEMPO_COLOR }} disabled={!ready} title="Add a BPM marker at the playhead; double-click the green BPM strip to add at another time" onClick={() => openTempoEditor(now())}>+ BPM</button>
        <GridControls ready={ready} />
        <div style={{ flex: 1 }} />
        <span className="dim">sample-accurate min/max peaks</span>
      </div>
    </>
  );
}
