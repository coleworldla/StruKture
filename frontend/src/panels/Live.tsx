import { useEffect, useRef, type PointerEvent as ReactPointerEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { E, type Band } from '@/engine/state';
import { anAddBand, anRecompute, AN_DB, AN_FMAX, AN_FMIN, bumpBands, useBands } from '@/engine/bands';
import { anGeom, anHit, xf, yDb } from '@/engine/drawAnalysis';
import { drawLive, setLiveCanvas } from '@/engine/drawLive';
import { liveStatus, refreshLiveDevices, setLiveSource, toggleLive, useLive } from '@/engine/live';
import { markDirty, registerDrawer } from '@/engine/tick';
import { useApp } from '@/store/app';
import { routeMenuSources } from '@/engine/routeFrom';
import { openRouteMenu } from '@/shell/routeMenuStore';
import { AnalysisExtras } from './Analysis';

interface AnDrag { bd: Band; zone: 'thr' | 'lo' | 'hi' | 'body' | 'lthr'; sx: number; sy: number; lo: number; hi: number; thr: number; y0?: number; LH?: number }

export function LiveCaption() {
  useLive((s) => s.rev);
  useBands((s) => s.rev);
  const st = liveStatus();
  return <span className="rt-status" style={{ color: st.fg }}><span className="rt-statusdot" style={{ background: st.fg }} />{st.text}{useLive.getState().running ? ` · ${E.bands.length} bands` : ''}</span>;
}

export function LiveExtras() {
  const running = useLive((s) => s.running);
  const source = useLive((s) => s.source);
  const devices = useLive((s) => s.devices);
  useLive((s) => s.rev);
  useEffect(() => { void refreshLiveDevices(); }, []);
  return (
    <>
      <select className="lv-src" value={source} title="live input" onChange={(e) => setLiveSource(e.target.value)}>
        {!devices.some((d) => d.id === source) && <option value={source}>{source === 'default' ? 'Default input' : source}</option>}
        {devices.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
      </select>
      <div className={`rt-arm${running ? ' on' : ''}`} data-help-title={running ? 'Stop live analysis' : 'Start live analysis'}
        data-help={running
          ? 'Stop analysing the input — band levels and the RT· lanes stop following it. In the desktop app this also stops the REALTIME capture, and with it any LTC (audio in) timecode decoding.'
          : 'Analyse the input picked to the left: the shared bands get live levels and hits, and the RT· lanes and their routes follow the input. In the desktop app it starts the REALTIME capture on that input; a browser asks for microphone access.'}
        onClick={toggleLive}>{running ? '■ STOP' : '● START'}</div>
      <AnalysisExtras />
    </>
  );
}

export function LivePanel() {
  useBands((s) => s.rev);
  const running = useLive((s) => s.running);
  const ready = useApp((s) => s.ready);
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<AnDrag | null>(null);

  useEffect(() => {
    const cvEl = canvas.current;
    setLiveCanvas(cvEl);
    const draw = () => drawLive(cvEl);
    registerDrawer('live', draw);
    const ro = new ResizeObserver(() => draw());
    if (cvEl) ro.observe(cvEl);
    return () => { registerDrawer('live', null); ro.disconnect(); setLiveCanvas(null); };
  }, []);

  useEffect(() => { markDirty(); }, [running, ready]);

  const down = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    // the left button only: a right-press opens the route menu (ctx), and must not drag the band it sits on [0.42.0]
    if (e.button !== 0) return;
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left;
    const py = e.clientY - r.top;
    const hit = anHit(px, py, e.currentTarget);
    if (!hit) return;
    if (hit.bd) E.anSel = hit.bd.id;
    if (hit.zone === 'spec' || hit.zone === 'lane' || !hit.bd) { bumpBands(); return; }
    drag.current = { bd: hit.bd, zone: hit.zone as AnDrag['zone'], sx: px, sy: py, lo: hit.bd.lo, hi: hit.bd.hi, thr: hit.bd.thr, y0: hit.y0, LH: hit.LH };
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
    bumpBands();
  };
  const move = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    if (!d) return;
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left;
    const py = e.clientY - r.top;
    const g = anGeom(e.currentTarget);
    if (!g) return;
    const bd = d.bd;
    const cl = (f: number) => Math.max(AN_FMIN, Math.min(AN_FMAX, f));
    if (d.zone === 'thr') bd.thr = Math.round(yDb(py, g));
    else if (d.zone === 'lthr') bd.thr = Math.round(Math.max(-AN_DB, Math.min(0, (1 - (py - (d.y0 ?? 0)) / (d.LH ?? 1)) * AN_DB - AN_DB)));
    else if (d.zone === 'lo') bd.lo = Math.round(cl(Math.min(xf(px, g), bd.hi / 1.05)));
    else if (d.zone === 'hi') bd.hi = Math.round(cl(Math.max(xf(px, g), bd.lo * 1.05)));
    else if (d.zone === 'body') {
      const ratio = xf(px, g) / xf(d.sx, g);
      let lo = d.lo * ratio;
      let hi = d.hi * ratio;
      if (lo < AN_FMIN) { hi *= AN_FMIN / lo; lo = AN_FMIN; }
      if (hi > AN_FMAX) { lo *= AN_FMAX / hi; hi = AN_FMAX; }
      bd.lo = Math.round(lo);
      bd.hi = Math.round(hi);
    }
    markDirty();
  };
  const up = () => {
    const d = drag.current;
    if (d) { drag.current = null; anRecompute(d.bd); bumpBands(); }
  };
  const dbl = (e: ReactMouseEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left;
    const py = e.clientY - r.top;
    const g = anGeom(e.currentTarget);
    if (!g || py >= g.specH - g.axisH) return;
    const hit = anHit(px, py, e.currentTarget);
    if (hit && hit.bd) return;
    anAddBand(xf(px, g));
  };
  // right-click a band: the route menu for its BAND· level [0.42.0] (ANALYSIS deletes a band there; LIVE ANALYSIS never
  // does). Off a band nothing opens, but WebView2's own menu (Refresh) stays away all the same
  const ctx = (e: ReactMouseEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const hit = anHit(e.clientX - r.left, e.clientY - r.top, e.currentTarget);
    if (!hit?.bd) { e.preventDefault(); return; }
    openRouteMenu(e, routeMenuSources(['an:' + hit.bd.id]).sources, 'LIVE ANALYSIS');
  };

  return (
    <div className="an-body">
      <canvas ref={canvas} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onDoubleClick={dbl} onContextMenu={ctx}
        data-help-title="LIVE ANALYSIS" data-help="The live input's spectrum with the shared bands on it, and each band's live level. Drag a band's edges, body or threshold; double-click an empty spot of the spectrum to add a band. Right-click a band to make an OSC, MIDI CC, MIDI NOTE or DMX route from its BAND· level." />
    </div>
  );
}
