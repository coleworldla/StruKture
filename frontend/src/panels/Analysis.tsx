import { useEffect, useRef, type PointerEvent as ReactPointerEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { E, type Band } from '@/engine/state';
import { anAddBand, anBand, anRecompute, anRemoveBand, AN_DB, AN_FMAX, AN_FMIN, AN_N, AN_PRESETS, activeSongData, bumpBands, useBands } from '@/engine/bands';
import { anGeom, anHit, drawAnalysis, setAnalysisCanvas, xf, yDb } from '@/engine/drawAnalysis';
import { FPS } from '@/engine/analysis';
import { duration, scrubStart } from '@/engine/clock';
import { markDirty, registerDrawer } from '@/engine/tick';
import { useApp } from '@/store/app';

interface AnDrag { bd: Band; zone: 'thr' | 'lo' | 'hi' | 'body' | 'lthr'; sx: number; sy: number; lo: number; hi: number; thr: number; y0?: number; LH?: number }

export function AnalysisCaption() {
  useBands((s) => s.rev);
  const ready = useApp((s) => s.ready);
  const d = activeSongData();
  if (!ready || !d || !E.A) return null;
  if (d.spec) return <>{E.bands.length} bands · {AN_N}-pt FFT · {FPS} fps</>;
  if (d.specBuilding) return <>building spectrogram {Math.round((d.specProg || 0) * 100)}%</>;
  return null;
}

export function AnalysisExtras() {
  const anMenu = useApp((s) => s.anMenu);
  const setAnMenu = useApp((s) => s.setAnMenu);
  return (
    <>
      <div className="sn-hint">drag edges = range · drag line = threshold · dbl-click = new band</div>
      <div style={{ position: 'relative', flex: 'none' }}>
        <div className="cbtn pink" data-help-title="Add band"
          data-help="Open the ADD BAND menu: a preset frequency range (SUB, BASS, KICK, VOCAL, HAT, AIR …) or CUSTOM. The new band is selected, finds hits above its threshold and becomes a BAND· routing source. Bands belong to the project and are shared with LIVE ANALYSIS."
          onClick={(e) => { e.stopPropagation(); setAnMenu(!anMenu); }}>+ BAND ▾</div>
        {anMenu && (
          <>
            <div className="scrim fixed" onClick={() => setAnMenu(false)} />
            <div className="an-menu">
              <div className="cap">ADD BAND</div>
              {AN_PRESETS.map((p) => (
                <div key={p[0]} className="an-mitem" data-help-title={`Add ${p[0]} band`}
                  data-help={`Add a ${p[0]} band from ${p[1]} to ${p[2]} Hz with a −12 dB threshold. It is selected for editing and routable as BAND·${p[0]}.`}
                  onClick={() => { anAddBand(null, p); setAnMenu(false); }}>
                  <span>{p[0]}</span><span className="an-mrange">{p[1]}–{p[2]} Hz</span>
                </div>
              ))}
              <div className="an-mitem" data-help-title="Add custom band"
                data-help="Add a band named BAND plus its number, spanning about 540–920 Hz around the middle of the spectrum. Drag its edges in the spectrum to set its range."
                onClick={() => { anAddBand(); setAnMenu(false); }}>
                <span>CUSTOM</span><span className="an-mrange">centre of view</span>
              </div>
            </div>
          </>
        )}
      </div>
    </>
  );
}

export function AnalysisPanel() {
  useBands((s) => s.rev);
  const ready = useApp((s) => s.ready);
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<AnDrag | null>(null);
  const dirtyBand = useRef<Band | null>(null);
  const throttle = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const cvEl = canvas.current;
    setAnalysisCanvas(cvEl);
    const draw = () => drawAnalysis(cvEl);
    registerDrawer('analysis', draw);
    const ro = new ResizeObserver(() => draw());
    if (cvEl) ro.observe(cvEl);
    return () => { registerDrawer('analysis', null); ro.disconnect(); setAnalysisCanvas(null); if (throttle.current) clearTimeout(throttle.current); };
  }, []);

  useEffect(() => { markDirty(); }, [ready]);

  const anDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left;
    const py = e.clientY - r.top;
    const hit = anHit(px, py, e.currentTarget);
    const g = anGeom(e.currentTarget);
    if (!hit || !g) return;
    if (hit.bd) E.anSel = hit.bd.id;
    if (hit.zone === 'lane') {
      const lw = g.w - g.LX - g.MW - 14;
      scrubStart(e, (x) => Math.max(0, Math.min(1, (x - g.LX) / lw)) * duration());
      bumpBands();
      return;
    }
    if (hit.zone === 'spec' || !hit.bd) { bumpBands(); return; }
    drag.current = { bd: hit.bd, zone: hit.zone as AnDrag['zone'], sx: px, sy: py, lo: hit.bd.lo, hi: hit.bd.hi, thr: hit.bd.thr, y0: hit.y0, LH: hit.LH };
    e.currentTarget.setPointerCapture(e.pointerId);
    bumpBands();
  };

  const anMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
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
    dirtyBand.current = bd;
    markDirty();
    if (!throttle.current) {
      throttle.current = setTimeout(() => { throttle.current = null; if (dirtyBand.current) anRecompute(dirtyBand.current); bumpBands(); }, 40);
    }
  };

  const anUp = () => {
    const d = drag.current;
    if (d) { drag.current = null; anRecompute(d.bd); bumpBands(); }
  };

  const anDbl = (e: ReactMouseEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - r.left;
    const py = e.clientY - r.top;
    const g = anGeom(e.currentTarget);
    if (!g || py >= g.specH - g.axisH) return;
    const hit = anHit(px, py, e.currentTarget);
    if (hit && hit.bd) return;
    anAddBand(xf(px, g));
  };

  const anCtx = (e: ReactMouseEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const r = e.currentTarget.getBoundingClientRect();
    const hit = anHit(e.clientX - r.left, e.clientY - r.top, e.currentTarget);
    if (hit && hit.bd) { E.anSel = hit.bd.id; anRemoveBand(); }
  };

  const b = ready && E.A ? anBand() : null;
  const upd = (fn: (v: number) => void) => (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!b) return;
    const v = parseFloat(e.target.value);
    if (Number.isNaN(v)) return;
    fn(v);
    anRecompute(b);
    bumpBands();
  };

  return (
    <>
      <div className="an-body">
        <canvas ref={canvas} onPointerDown={anDown} onPointerMove={anMove} onPointerUp={anUp} onPointerCancel={anUp} onDoubleClick={anDbl} onContextMenu={anCtx} />
      </div>
      <div className="an-footer">
        <div className="an-swatch" style={{ background: b ? b.color : '#575d6d' }} />
        <input className="an-name" value={b ? b.name : '—'} spellCheck={false} onChange={(e) => { if (b) { b.name = e.target.value; bumpBands(); } }} />
        <div className="an-field"><span>LO</span><input type="number" min={20} max={16000} step={1} value={b ? Math.round(b.lo) : 0} onChange={upd((v) => { b!.lo = Math.max(AN_FMIN, Math.min(b!.hi / 1.05, v)); })} /><span>Hz</span></div>
        <div className="an-field"><span>HI</span><input type="number" min={20} max={16000} step={1} value={b ? Math.round(b.hi) : 0} onChange={upd((v) => { b!.hi = Math.min(AN_FMAX, Math.max(b!.lo * 1.05, v)); })} /><span>Hz</span></div>
        <div className="an-field"><span>THR</span><input type="number" min={-36} max={0} step={1} className="thr" value={b ? Math.round(b.thr) : 0} onChange={upd((v) => { b!.thr = Math.max(-AN_DB, Math.min(0, v)); })} /><span>dB</span></div>
        <div className="an-field"><span>SMOOTH</span><input type="range" min={0} max={100} value={b ? Math.round((b.smooth || 0) * 100) : 0} onChange={upd((v) => { b!.smooth = v / 100; })} /></div>
        <div className="an-hits"><span>HITS</span> {b && b.hits ? b.hits.length : '—'}</div>
        <div style={{ flex: 1, minWidth: 6 }} />
        <div className="an-remove"
          data-help={`Delete the selected band${b ? ` (${b.name})` : ''} from the project — one undo step: Ctrl+Z brings it back as it was. Until then, routes reading it show MISSING in ROUTING. The last band cannot be removed; right-clicking a band in the spectrum does the same.`}
          onClick={() => anRemoveBand()}>✕ REMOVE BAND</div>
      </div>
    </>
  );
}
