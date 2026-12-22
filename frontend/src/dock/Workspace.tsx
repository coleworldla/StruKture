import { useCallback, useEffect, useMemo, useRef, type CSSProperties, type DragEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { PanelFrame } from './PanelFrame';
import { isVisible, layoutInfo, PANEL_KEYS, PRESETS, type Divider, type PanelKey, type Rect, type Zone } from './tree';
import { PANELS } from '@/panels/registry';
import { LogCaption, LogHeaderExtras } from '@/log/LogPanel';
import { useApp } from '@/store/app';
import { wsRef } from '@/shell/wsRef';
import { PresetMenu } from '@/shell/PresetMenu';
import { InterpMenu, LaneMenu, NoteCards, NoteMenu } from '@/shell/NoteOverlays';
import { KfMenu } from '@/shell/KfMenus';
import { CurveDragGhost } from '@/shell/CurveDragGhost';
import { MoveDragOverlay } from '@/shell/MoveDragOverlay';
import { CueCards, SourcePicker } from '@/shell/M5Overlays';
import { RouteFromValueMenu } from '@/shell/RouteFromValueMenu';
import { SectionEditor, SectionMenu } from '@/shell/SectionOverlays';
import { midiName, useMidi } from '@/engine/midi';
import { uiZoom } from '@/shell/uiScale';
import { StandbyGuard } from '@/shell/StandbyGuard';
import { Guard } from '@/shell/Guard';

/** the workspace's menus, cards and drag pictures, each under its own Guard */
const OVERLAYS = {
  'The section editor': SectionEditor, 'The section menu': SectionMenu, 'The note cards': NoteCards, 'The cue cards': CueCards,
  'The note menu': NoteMenu, 'The lane menu': LaneMenu, 'The curve menu': InterpMenu, 'The KEYFRAMES menu': KfMenu,
  'The source list': SourcePicker, 'The route menu': RouteFromValueMenu, 'The layout menu': PresetMenu,
  'The dragged curve': CurveDragGhost, 'The dragged move': MoveDragOverlay,
};

interface DivDrag { div: Divider; a0: number; b0: number; startPx: number; startPy: number }
interface FloatResize { key: PanelKey; sx: number; sy: number; w0: number; h0: number }

/** Cursor offset inside the dragged panel at dragstart, so a float lands under the cursor. */
let dragOff = { dx: 60, dy: 14 };

export function Workspace() {
  const dock = useApp((s) => s.dock);
  const dropHint = useApp((s) => s.dropHint);
  const ready = useApp((s) => s.ready);
  const preset = useApp((s) => s.preset);
  const midiLearn = useApp((s) => s.midiLearn);
  const midiStatus = useMidi((s) => s.status);
  const setDropHint = useApp((s) => s.setDropHint);
  const dockEdge = useApp((s) => s.dockEdge);
  const floatAt = useApp((s) => s.floatAt);
  const resizeDivider = useApp((s) => s.resizeDivider);
  const resizeFloat = useApp((s) => s.resizeFloat);
  const focusFloat = useApp((s) => s.focusFloat);
  const resetLayout = useApp((s) => s.resetLayout);
  const setMidiLearn = useApp((s) => s.setMidiLearn);

  const li = useMemo(() => layoutInfo(dock.layout), [dock.layout]);
  const divDrag = useRef<DivDrag | null>(null);
  const floatResize = useRef<FloatResize | null>(null);

  useEffect(() => {
    const move = (e: PointerEvent) => {
      const d = divDrag.current;
      const ws = wsRef.current;
      if (d && ws) {
        const r = ws.getBoundingClientRect();
        const px = d.div.dir === 'row' ? e.clientX - d.startPx : e.clientY - d.startPy;
        const extentPx = (d.div.extent / 100) * (d.div.dir === 'row' ? r.width : r.height);
        resizeDivider(d.div, d.a0, d.b0, (px / Math.max(1, extentPx)) * 100);
      }
      const g = floatResize.current;
      if (g) resizeFloat(g.key, g.w0 + (e.clientX - g.sx) / uiZoom(), g.h0 + (e.clientY - g.sy) / uiZoom());
    };
    const up = () => { divDrag.current = null; floatResize.current = null; };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); };
  }, [resizeDivider, resizeFloat]);

  const onDragStartPanel = useCallback((key: PanelKey, e: DragEvent<HTMLDivElement>) => {
    e.dataTransfer.setData('text/plain', key);
    e.dataTransfer.effectAllowed = 'move';
    const pr = e.currentTarget.parentElement!.getBoundingClientRect();
    dragOff = { dx: (e.clientX - pr.left) / uiZoom(), dy: (e.clientY - pr.top) / uiZoom() };
    if (useApp.getState().dock.floats[key]) focusFloat(key);
  }, [focusFloat]);

  const onGripDown = useCallback((key: PanelKey, e: ReactPointerEvent<HTMLDivElement>) => {
    const fl = useApp.getState().dock.floats[key];
    if (!fl) return;
    e.preventDefault();
    e.stopPropagation();
    focusFloat(key);
    floatResize.current = { key, sx: e.clientX, sy: e.clientY, w0: fl.w, h0: fl.h };
  }, [focusFloat]);

  const wsOver = useCallback((e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes('text/plain')) return;
    e.preventDefault();
    const ws = wsRef.current;
    if (!ws) return;
    const r = ws.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    const M = 30;
    if (x < M) { setDropHint({ p: '__ws', zone: 'left' }); return; }
    if (x > r.width - M) { setDropHint({ p: '__ws', zone: 'right' }); return; }
    if (y < M) { setDropHint({ p: '__ws', zone: 'top' }); return; }
    if (y > r.height - M) { setDropHint({ p: '__ws', zone: 'bottom' }); return; }
    const st = useApp.getState().dock;
    const overDock = Object.entries(li.rects).some(([k, rc]) => {
      if (st.maxPanel && st.maxPanel !== k) return false;
      if (st.floats[k as PanelKey]) return false;
      const rr = rc as Rect;
      return x >= (rr.l / 100) * r.width && x <= ((rr.l + rr.w) / 100) * r.width && y >= (rr.t / 100) * r.height && y <= ((rr.t + rr.h) / 100) * r.height;
    });
    const overFloat = Object.values(st.floats).some((f) => f && x >= f.x && x <= f.x + f.w && y >= f.y && y <= f.y + f.h);
    if (overDock || overFloat) return;
    setDropHint({ p: '__float', zone: 'float', x: x / uiZoom(), y: y / uiZoom() });
  }, [li, setDropHint]);

  const wsDrop = useCallback((e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const from = e.dataTransfer.getData('text/plain') as PanelKey;
    const h = useApp.getState().dropHint;
    if (!from || !PANEL_KEYS.includes(from)) { setDropHint(null); return; }
    const r = wsRef.current!.getBoundingClientRect();
    if (h && h.p === '__ws') { dockEdge(from, h.zone); return; }
    const prev = useApp.getState().dock.floats[from];
    const w = prev ? prev.w : 460;
    const hh = prev ? prev.h : 340;
    let x = (e.clientX - r.left) / uiZoom() - dragOff.dx;
    let y = (e.clientY - r.top) / uiZoom() - dragOff.dy;
    x = Math.max(0, Math.min(r.width / uiZoom() - w, x));
    y = Math.max(0, Math.min(Math.max(0, r.height / uiZoom() - 40), y));
    floatAt(from, x, y, w, hh);
  }, [dockEdge, floatAt, setDropHint]);

  const layoutEmpty = ready && !dock.layout && Object.keys(dock.floats).length === 0;

  // drop-hint overlay geometry (prototype crossZoneStyle / crossBtns)
  let crossZone: CSSProperties | null = null;
  let crossGhost: CSSProperties | null = null;
  let crossBtns: { style: CSSProperties; on: boolean }[] = [];
  if (dropHint && ready) {
    if (dropHint.p === '__ws') {
      crossZone = ({ left: { left: 0, top: 0, bottom: 0, width: '26%' }, right: { right: 0, top: 0, bottom: 0, width: '26%' }, top: { top: 0, left: 0, right: 0, height: '30%' }, bottom: { bottom: 0, left: 0, right: 0, height: '30%' } } as Record<string, CSSProperties>)[dropHint.zone];
    } else if (dropHint.p === '__float') {
      crossGhost = { left: Math.round(dropHint.x - 40), top: Math.round(dropHint.y - 12) };
    } else {
      const ws = wsRef.current;
      const wr = { w: ws?.clientWidth || 1200, h: ws?.clientHeight || 700 };
      const fl = dock.floats[dropHint.p];
      const rc = fl ? { l: (fl.x / wr.w) * 100, t: (fl.y / wr.h) * 100, w: (fl.w / wr.w) * 100, h: (fl.h / wr.h) * 100 } : li.rects[dropHint.p];
      if (rc) {
        const ccx = rc.l + rc.w / 2;
        const ccy = rc.t + rc.h / 2;
        const O = 54;
        const mk = (z: Zone, ox: number, oy: number) => ({ on: dropHint.zone === z, style: { left: `calc(${ccx}% + ${ox}px)`, top: `calc(${ccy}% + ${oy}px)` } as CSSProperties });
        crossBtns = [mk('center', 0, 0), mk('left', -O, 0), mk('right', O, 0), mk('top', 0, -O), mk('bottom', 0, O)];
      }
    }
  }

  return (
    <div ref={(el) => { wsRef.current = el; }} className="ws" onDragOver={wsOver} onDrop={wsDrop}>
      {ready && PANEL_KEYS.map((key) => {
        const fl = dock.floats[key];
        const rect = li.rects[key];
        const maxed = dock.maxPanel === key;
        const show = (!!rect || !!fl) && (!dock.maxPanel || maxed || !!fl) && isVisible(dock, key);
        if (!show) return null;
        const def = PANELS[key];
        // the header's parts: one that fails leaves its place empty
        const part = (el: ReactNode) => el != null && <Guard name={`${def.title}'s header`} quiet>{el}</Guard>;
        const hintZone = dropHint && dropHint.p === key ? (dropHint.zone as Zone) : null;
        return (
          <PanelFrame key={key} panelKey={key} title={def.title}
            caption={part(key === 'log' ? <LogCaption /> : def.caption?.()) || null}
            extras={part(key === 'log' ? <LogHeaderExtras /> : def.extras?.())}
            rect={rect} float={fl} maxed={maxed} hintZone={hintZone}
            onDragStartPanel={onDragStartPanel} onGripDown={onGripDown}>
            {/* BACKUP [0.43.0]: on a STANDBY a read-only body (the LIVE computer edits the show); off one, nothing changes */}
            <Guard name={def.title}><StandbyGuard panelKey={key}>{def.body()}</StandbyGuard></Guard>
          </PanelFrame>
        );
      })}

      {crossZone && <div className="cross-zone" style={crossZone} />}
      {crossGhost && <div className="cross-ghost" style={crossGhost} />}
      {crossBtns.map((b, i) => <div key={i} className={`cross-btn${b.on ? ' on' : ''}`} style={b.style} />)}

      {!dock.maxPanel && li.divs.map((d, i) => (
        <div key={i}
          className={`divider ${d.dir}`}
          style={d.dir === 'row'
            ? { left: `calc(${d.x}% - 3px)`, top: `${d.y}%`, height: `${d.len}%` }
            : { left: `${d.x}%`, top: `calc(${d.y}% - 3px)`, width: `${d.len}%` }}
          onPointerDown={(e) => {
            e.preventDefault();
            const node = nodeSizes(dock.layout, d.path);
            divDrag.current = { div: d, a0: node[d.idx], b0: node[d.idx + 1], startPx: e.clientX, startPy: e.clientY };
          }}
        />
      ))}

      {layoutEmpty && (
        <div className="empty">
          <div>
            <div className="msg">Workspace is empty</div>
            <div className="pinkbtn" onClick={() => { if (!PRESETS[preset] && !useApp.getState().userLayouts[preset]) useApp.getState().choosePreset('STUDIO'); else resetLayout(); }}>RESTORE LAYOUT</div>
          </div>
        </div>
      )}

      {midiLearn && (
        <div className="toast">
          <div className="pulse" />
          <div className="t">MIDI LEARN</div>
          <div className="m">{midiName(midiLearn)} — move a knob or hit a pad</div>
          <div className="s">{midiStatus}</div>
          <div className="esc" onClick={() => setMidiLearn(null)}>ESC</div>
        </div>
      )}

      {Object.entries(OVERLAYS).map(([name, Overlay]) => <Guard key={name} name={name} quiet><Overlay /></Guard>)}
    </div>
  );
}

function nodeSizes(tree: ReturnType<typeof useApp.getState>['dock']['layout'], path: number[]): number[] {
  let n = tree;
  for (const i of path) {
    if (!n || n.t !== 's') return [50, 50];
    n = n.ch[i];
  }
  return n && n.t === 's' ? n.sz : [50, 50];
}
