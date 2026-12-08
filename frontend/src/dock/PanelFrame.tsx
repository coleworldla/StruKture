import { useCallback, type CSSProperties, type DragEvent, type PointerEvent, type ReactNode } from 'react';
import { PANEL_KEYS, PANEL_NAMES, zoneAt, type FloatRect, type PanelKey, type Rect, type Zone } from './tree';
import { PANEL_GROUPS } from './panelCatalog';
import { useApp } from '@/store/app';
import { wsRect } from '@/shell/wsRef';

export interface PanelFrameProps {
  panelKey: PanelKey;
  title: string;
  caption?: ReactNode;
  extras?: ReactNode;
  children: ReactNode;
  rect?: Rect;
  float?: FloatRect;
  maxed: boolean;
  hintZone: Zone | null;
  onDragStartPanel: (key: PanelKey, e: DragEvent<HTMLDivElement>) => void;
  onGripDown: (key: PanelKey, e: PointerEvent<HTMLDivElement>) => void;
}

const HINT_STYLE: Record<Zone, CSSProperties> = {
  left: { top: 0, bottom: 0, left: 0, right: '50%' },
  right: { top: 0, bottom: 0, left: '50%', right: 0 },
  top: { top: 0, bottom: '60%', left: 0, right: 0 },
  bottom: { top: '60%', bottom: 0, left: 0, right: 0 },
  center: { inset: '14%' },
};

/** The shared panel chrome: 28px header (grip · title · caption · extras · swap · ⛶ · ✕), body, drop hint, float grip. */
export function PanelFrame(p: PanelFrameProps) {
  const { panelKey: key, rect, float: fl, maxed } = p;
  const swapPanels = useApp((s) => s.swapPanels);
  const toggleMax = useApp((s) => s.toggleMax);
  const closePanel = useApp((s) => s.closePanel);
  const focusFloat = useApp((s) => s.focusFloat);
  const dockPanel = useApp((s) => s.dockPanel);
  const setDropHint = useApp((s) => s.setDropHint);

  let style: CSSProperties;
  if (maxed) style = { left: 0, top: 0, width: '100%', height: '100%' };
  else if (fl) style = { left: fl.x, top: fl.y, width: fl.w, height: fl.h, zIndex: fl.z || 30 };
  else if (rect) style = { left: `calc(${rect.l}% + 3px)`, top: `calc(${rect.t}% + 3px)`, width: `calc(${rect.w}% - 6px)`, height: `calc(${rect.h}% - 6px)` };
  else style = { display: 'none' };

  const over = useCallback((e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes('text/plain')) return;
    const wsr = wsRect();
    const M = 30;
    if (e.clientX - wsr.left < M || wsr.right - e.clientX < M || e.clientY - wsr.top < M || wsr.bottom - e.clientY < M) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    const rc = e.currentTarget.getBoundingClientRect();
    const zone = zoneAt(e.clientX - rc.left, e.clientY - rc.top, rc.width, rc.height);
    setDropHint({ p: key, zone });
  }, [key, setDropHint]);

  const drop = useCallback((e: DragEvent<HTMLDivElement>) => {
    const h = useApp.getState().dropHint;
    if (h && h.p === '__ws') return;
    e.preventDefault();
    e.stopPropagation();
    const from = e.dataTransfer.getData('text/plain') as PanelKey;
    if (from && PANEL_KEYS.includes(from)) dockPanel(from, key, h && h.p === key ? (h.zone as Zone) : 'center');
    else setDropHint(null);
  }, [key, dockPanel, setDropHint]);

  return (
    <div
      data-panel-key={key}
      className={`panel${key === 'perform' ? ' perform' : ''}${fl && !maxed ? ' floating' : ''}${maxed ? ' maxed' : ''}`}
      style={style}
      onDragOver={over}
      onDragLeave={() => { if (useApp.getState().dropHint) setDropHint(null); }}
      onDrop={drop}
      onPointerDown={fl ? () => focusFloat(key) : undefined}
    >
      <div
        className="phdr"
        draggable
        onDragStart={(e) => p.onDragStartPanel(key, e)}
        onDoubleClick={(e) => { if ((e.target as HTMLElement).closest('button,select,input,.ibtn,.cbtn')) return; toggleMax(key); }}
      >
        <div className="grip">⋮⋮</div>
        <div className="ptitle">{p.title}</div>
        {p.caption != null && <div className="pcap">{p.caption}</div>}
        <div className="spacer" />
        {p.extras}
        <select className="swap" value={key} onChange={(e) => swapPanels(key, e.target.value as PanelKey)} title="Swap this panel for another">
          {PANEL_GROUPS.map((group) => (
            <optgroup key={group.id} label={group.label}>
              {group.panels.map((k) => <option key={k} value={k}>{PANEL_NAMES[k]}</option>)}
            </optgroup>
          ))}
        </select>
        <div className="ibtn" onClick={() => toggleMax(key)} data-help-title={maxed ? 'Restore panel size' : 'Maximise panel'} data-help={maxed ? 'Return this panel to its previous docked or floating size.' : 'Fill the workspace with this panel. Click again to restore its previous size.'} title={maxed ? 'Restore' : 'Maximise'}>{maxed ? '▣' : '⛶'}</div>
        <div className="ibtn close" onClick={() => closePanel(key)} data-help-title="Close panel" data-help="Remove this panel from the workspace. Open it again from + PANEL; its song data stays in the project." title="Close">✕</div>
      </div>
      <div className="pbody">{p.children}</div>
      {p.hintZone && <div className="drophint" style={HINT_STYLE[p.hintZone]} />}
      {fl && !maxed && <div className="floatgrip" onPointerDown={(e) => p.onGripDown(key, e)} />}
    </div>
  );
}
