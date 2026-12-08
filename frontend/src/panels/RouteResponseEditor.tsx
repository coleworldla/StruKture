import { useEffect, useMemo, useRef, useState } from 'react';
import { compileRouteResponse, defaultRouteResponse, responseShapeName, responseValue, validateRouteResponse, type RouteResponse, type RouteResponseShape } from '@/engine/routeResponse';
import { EASINGS, RECIPES, useCurvePresets } from '@/engine/curves';
import { curveName, type CurvePayload } from '@/engine/curveTypes';
import { easeString, slopesOfMode } from '@/engine/parameterEvaluation';
import { registerCurveDropTarget } from '@/shell/curveDrag';
import './routeResponse.css';

export function RouteResponseEditor({ routeId, initial, onApply, onCancel }: {
  routeId: string; initial?: RouteResponse; onApply: (r: RouteResponse | null) => { changed: boolean; error?: string }; onCancel: () => void;
}) {
  const [draft, setDraft] = useState<RouteResponse>(() => initial ?? defaultRouteResponse());
  const [error, setError] = useState('');
  const [dropHint, setDropHint] = useState('');
  const initialKey = useRef(JSON.stringify(initial));
  const stale = initialKey.current !== JSON.stringify(initial);
  const ref = useRef<HTMLDivElement>(null);
  const presets = useCurvePresets(s => s.presets);
  const checked = useMemo(() => validateRouteResponse(draft), [draft]);
  const compiled = useMemo(() => checked.ok ? compileRouteResponse(checked.response) : undefined, [checked]);
  const options: { id: string; label: string; shape: RouteResponseShape }[] = [
    ...['linear', 'smooth', 'easein', 'easeout', 'stepped'].map(mode => ({ id: `mode:${mode}`, label: mode.toUpperCase(), shape: { kind: 'ease' as const, mode } })),
    ...EASINGS.filter(e => e.fn).map(e => ({ id: `easing:${e.name}`, label: e.name, shape: { kind: 'curve' as const, payload: { kind: 'easing' as const, name: e.name } } })),
    ...RECIPES.map(name => ({ id: `recipe:${name}`, label: name, shape: { kind: 'curve' as const, payload: { kind: 'recipe' as const, name } } })),
    ...presets.map((preset, i) => ({ id: `preset:${i}`, label: `★ ${preset.name}`, shape: { kind: 'curve' as const, payload: { kind: 'preset' as const, preset } } })),
  ];
  const selected = options.find(o => JSON.stringify(o.shape) === JSON.stringify(draft.shape))?.id ?? 'frozen';
  const update = (patch: Partial<RouteResponse>) => { setDraft(d => ({ ...d, ...patch })); setError(''); };
  const take = (p: CurvePayload): RouteResponseShape | null => {
    const parsed = validateRouteResponse({ ...defaultRouteResponse(), shape: { kind: 'curve', payload: p } });
    return parsed.ok ? parsed.response.shape : null;
  };
  useEffect(() => registerCurveDropTarget({
    id: `response:${routeId}`, el: () => ref.current, priority: 30,
    hint: p => { const valid = take(p); const label = valid ? `RESPONSE · ${curveName(p)} · APPLY to use` : ''; setDropHint(label); return label ? { label } : null; },
    drop: p => { const shape = take(p); if (!shape) return false; setDraft(d => ({ ...d, shape })); return true; },
    leave: () => setDropHint(''),
  }), [routeId]);
  const commit = (r: RouteResponse | null) => {
    if (stale) return;
    const result = onApply(r);
    if (result.error) setError(result.error); else onCancel();
  };
  const pair = draft.shape.kind === 'ease' ? slopesOfMode(draft.shape.mode, false) : null;
  const line = Array.from({ length: 65 }, (_, i) => `${i ? 'L' : 'M'}${8 + i * 3},${104 - responseValue(i / 64, compiled) * 96}`).join(' ');
  return <div ref={ref} role="dialog" aria-label="Route RESPONSE" className={`rt-response-editor${dropHint ? ' drop' : ''}`} onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); onCancel(); } }}>
    <div className="rt-response-heading"><b>RESPONSE</b><span>Live output · drop a CURVE LAB shape here</span></div>
    <div className="rt-response-body">
      <svg viewBox="0 0 208 116" role="img" aria-label="Response input to output"><path className="rr-grid" d="M8,8V104H200 M8,104L200,8" /><path className="rr-shape" d={line} /><text x="8" y="114">IN 0</text><text x="180" y="114">1</text><text x="10" y="12">OUT 1</text></svg>
      <div className="rt-response-fields">
        <label>SHAPE<select aria-label="Response shape" value={selected} onChange={e => {
          const o = options.find(o => o.id === e.target.value);
          if (!o) return;
          const parsed = validateRouteResponse({ ...draft, shape: o.shape });
          if (parsed.ok) update({ shape: parsed.response.shape }); else setError(parsed.error);
        }}><option value="frozen">{responseShapeName(draft.shape)} · frozen</option>{options.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}</select></label>
        <div className="rr-numbers">{(['min', 'max', 'deadband'] as const).map(key => <label key={key}>{key === 'deadband' ? 'DEAD ZONE' : key.toUpperCase()}<input aria-label={key === 'deadband' ? 'DEAD ZONE' : key.toUpperCase()} type="number" min="0" max={key === 'deadband' ? '0.99' : '1'} step="0.01" value={draft[key]} onChange={e => update({ [key]: e.target.value === '' ? NaN : Number(e.target.value) })} /></label>)}</div>
        {pair && <div className="rr-numbers">{([0, 1] as const).map(end => <label key={end}>{end ? 'OUT SLOPE' : 'IN SLOPE'}<input aria-label={end ? 'OUT SLOPE' : 'IN SLOPE'} type="number" min="0" max="3" step="0.05" value={pair[end]} onChange={e => {
          const n = Number(e.target.value);
          if (e.target.value !== '' && Number.isFinite(n) && n >= 0 && n <= 3) update({ shape: { kind: 'ease', mode: easeString(end ? pair[0] : n, end ? n : pair[1]) } });
        }} /></label>)}</div>}
        <div className="rr-toggles"><label><input type="checkbox" aria-label="ENABLED" checked={draft.enabled} onChange={e => update({ enabled: e.target.checked })} />ENABLED</label><label><input type="checkbox" aria-label="INVERT" checked={draft.invert} onChange={e => update({ invert: e.target.checked })} />INVERT</label></div>
      </div>
    </div>
    {(stale || error || !checked.ok) && <p role="alert">{stale ? 'This response changed elsewhere. Cancel and reopen it.' : error || (!checked.ok ? checked.error : '')}</p>}
    {dropHint && <p>{dropHint}</p>}
    <div className="rt-response-actions"><button onClick={() => commit(null)} disabled={stale}>REMOVE</button><span /><button onClick={onCancel}>CANCEL</button><button className="rr-apply" disabled={stale || !checked.ok} onClick={() => { if (checked.ok) commit(checked.response); }}>APPLY</button></div>
  </div>;
}
