import { memo, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { E, songDataFor } from '@/engine/state';
import { now, seekTo, togglePlay, useTransport } from '@/engine/clock';
import { bpmAt, validateTempoMap, type TempoRange } from '@/engine/tempoMap';
import { fitTempoAnchors, mergeTempoSpan } from '@/engine/tempoEditing';
import type { TempoDetectionResult } from '@/engine/tempoDetection';
import { analyzeTempo } from '@/engine/tempoAnalysis';
import { setSongTempoMap } from '@/engine/tempo';
import { FPS } from '@/engine/analysis';
import { fmtShort } from '@/time/smpte';
import { useApp } from '@/store/app';
import { TempoOverview } from './TempoOverview';
import './TempoEditor.css';

const numberValue = (value: string) => value === '' ? NaN : Number(value);
const displayNumber = (n: number, digits?: number) => Number.isFinite(n) ? digits === undefined ? n : Number(n.toFixed(digits)) : '';
const roundTime = (t: number) => Math.round(t * 1000) / 1000;
const markerTime = (t: number) => {
  if (!Number.isFinite(t) || t < 0) return '—';
  const ms = Math.round(t * 1000);
  return `${Math.floor(ms / 60000).toString().padStart(2, '0')}:${((ms % 60000) / 1000).toFixed(3).padStart(6, '0')}`;
};

interface MarkerRowProps { index: number; start: number; bpm: number; selected: boolean; optionRef?: RefObject<HTMLButtonElement | null>; onChoose: (index: number, start: number) => void }

/** One draft row. Primitive props and a stable onChoose let a BPM keystroke re-render only the row it edits — every
 * row was rebuilt per keystroke before, which cost tens of milliseconds at 200 ranges. */
const MarkerRow = memo(function MarkerRow({ index, start, bpm, selected, optionRef, onChoose }: MarkerRowProps) {
  return <button ref={optionRef} role="option" aria-selected={selected} tabIndex={selected ? 0 : -1} aria-label={'Marker ' + (index + 1) + ': ' + markerTime(start) + ', ' + displayNumber(bpm, 2) + ' BPM'} className={'tempo-marker-item' + (selected ? ' selected' : '')} onClick={() => onChoose(index, start)}>
    <span className="tempo-marker-number">{index + 1}</span><span>{markerTime(start)}</span><span className="tempo-marker-bpm">{displayNumber(bpm, 2)} <small>BPM</small></span>
  </button>;
});

export function TempoEditor({ close, initialTime }: { close: () => void; initialTime?: number }) {
  const A = E.A!;
  const song = useApp((s) => s.songs[s.activeSong]);
  const playing = useTransport((s) => s.playing);
  const [rows, setRows] = useState<TempoRange[]>(() => {
    // a new grid's Beat 1 is the analysis' first DOWNBEAT, where PHASE·BAR counts bars from [0.31.0] (its first beat put bars a beat late)
    const map = (A.tempoMap || [{ start: 0, bpm: A.bpm, anchor: A.downbeats[0] ?? A.beats[0] ?? 0 }]).map((r) => ({ ...r }));
    if (initialTime !== undefined && initialTime > 0 && initialTime < A.dur && !map.some((r) => Math.abs(r.start - initialTime) < 0.01)) {
      const t = roundTime(initialTime);
      return fitTempoAnchors([...map, { start: t, bpm: bpmAt(A, t), anchor: t }], A.dur);
    }
    return map;
  });
  const [selectedIndex, setSelectedIndex] = useState(() => {
    const requested = initialTime === undefined ? -1 : rows.findIndex((r) => Math.abs(r.start - initialTime) < 0.01);
    return requested >= 0 ? requested : rows.reduce((index, r, i) => r.start <= (initialTime ?? now()) ? i : index, 0);
  });
  const activeIndex = Math.min(selectedIndex, rows.length - 1);
  const marker = rows[activeIndex];
  // The overview's portal target exists from the first render, so the overview (and its waveform) mounts once —
  // a ref-set slot was null on the first render, and the inline-then-portal switch remounted it. The placeholder's
  // ref swaps it into place during the layout phase, before any effect measures or focuses.
  // KEEP the placeholder's siblings before it unconditional (today: header and intro) and never render it
  // conditionally: React still holds the detached placeholder, so inserting a sibling before it (insertBefore) or
  // removing it on its own (removeChild) would throw NotFoundError. Only unmounting the whole dialog removes it.
  const [overviewSlot] = useState(() => { const slot = document.createElement('div'); slot.className = 'tempo-song-overview-slot'; return slot; });
  const placeOverviewSlot = useCallback((node: HTMLDivElement | null) => { node?.replaceWith(overviewSlot); }, [overviewSlot]);
  const [focusRequest, setFocusRequest] = useState(() => ({ time: initialTime ?? now(), serial: 0 }));
  const loop = useTransport.getState();
  const hasLoop = loop.loopA != null && loop.loopB != null && loop.loopB > loop.loopA;
  const [start, setStart] = useState(hasLoop ? loop.loopA! : 0);
  const [end, setEnd] = useState(hasLoop ? Math.min(A.dur, loop.loopB!) : A.dur);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [minBpm, setMinBpm] = useState(80);
  const [maxBpm, setMaxBpm] = useState(180);
  const [newStart, setNewStart] = useState(roundTime(initialTime ?? now()));
  const [result, setResult] = useState<TempoDetectionResult | null>(null);
  const [resultSpan, setResultSpan] = useState<[number, number]>([start, end]);
  const [checked, setChecked] = useState<Set<number>>(new Set());
  const preview = useMemo(() => {
    try {
      let map = validateTempoMap(rows, A.dur);
      if (result?.markers.length && checked.size) map = mergeTempoSpan(map, result.markers.filter((_, i) => checked.has(i)), resultSpan[0], resultSpan[1], A.dur);
      return map;
    } catch { return rows; }
  }, [A, rows, result, resultSpan, checked]);
  const dialog = useRef<HTMLElement>(null);
  const selectedOption = useRef<HTMLButtonElement>(null);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => { selectedOption.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); }, [activeIndex, rows.length]);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const focusFirst = () => dialog.current?.focus();
    const keepFocus = (e: FocusEvent) => { if (dialog.current && !dialog.current.contains(e.target as Node)) focusFirst(); };
    focusFirst(); document.addEventListener('focusin', keepFocus);
    return () => { controller.current?.abort(); document.removeEventListener('focusin', keepFocus); previous?.focus(); };
  }, []);
  const fail = (e: unknown) => setError(e instanceof Error ? e.message : String(e));
  const reveal = useCallback((t: number) => {
    if (!Number.isFinite(t)) return;
    setFocusRequest((r) => ({ time: t, serial: r.serial + 1 })); setNewStart(roundTime(t)); seekTo(t);
  }, []);
  // Read at click time, so select stays one function across edits and the memo'd overview labels keep their props.
  const rowsRef = useRef(rows); rowsRef.current = rows;
  const select = useCallback((t: number) => {
    const index = rowsRef.current.findIndex((r) => Math.abs(r.start - t) < 0.001);
    if (index >= 0) setSelectedIndex(index);
    reveal(t);
  }, [reveal]);
  const choose = useCallback((i: number, t: number) => { setSelectedIndex(i); reveal(t); }, [reveal]);
  const seek = useCallback((t: number) => { seekTo(t); setNewStart(roundTime(t)); }, []);
  const span = useCallback((a: number, b: number) => { setStart(a); setEnd(b); setResult(null); setNotice(''); setError(''); }, []);
  /** A patch that changes nothing (ALIGN START on an aligned marker, a repeated value) keeps the same rows, so the
   * preview and the overview do not recompute; the error still clears as before. */
  const update = (i: number, patch: Partial<TempoRange>) => {
    setRows((rs) => rs[i] && (Object.keys(patch) as (keyof TempoRange)[]).every((k) => Object.is(rs[i][k], patch[k])) ? rs : rs.map((r, j) => i === j ? { ...r, ...patch } : r)); setError('');
  };
  const add = (t = newStart) => {
    try {
      const map = validateTempoMap(rows, A.dur);
      const exists = map.find((r) => Math.abs(r.start - t) < 0.01);
      if (exists) { select(exists.start); return; }
      const next = validateTempoMap(fitTempoAnchors([...map, { start: t, bpm: bpmAt({ ...A, tempoMap: map }, t), anchor: t }], A.dur), A.dur);
      setRows(next); setSelectedIndex(next.findIndex((r) => r.start === t)); reveal(t); setError(''); setNotice('Marker added to draft. Set its BPM and Beat 1, then Apply grid.');
    } catch (e) { fail(e); }
  };
  const analyze = async (auto: boolean) => {
    const abort = new AbortController(); controller.current?.abort(); controller.current = abort;
    setError(''); setNotice(''); setResult(null); setProgress(0); setBusy(true);
    try {
      if (!Number.isFinite(start + end) || start < 0 || end > A.dur || end - start < 4) throw new Error('Choose at least four seconds between In and Out, inside the song.');
      if (!Number.isFinite(minBpm + maxBpm) || minBpm < 30 || maxBpm > 300 || minBpm >= maxBpm) throw new Error('BPM limits must be 30–300, with minimum below maximum.');
      const next = await analyzeTempo(A.flux, FPS, { start, end, minBpm, maxBpm, auto, signal: abort.signal, onProgress: setProgress });
      if (abort.signal.aborted) return;
      setResult(next); setResultSpan([start, end]); setChecked(new Set(next.markers.map((_, i) => i)));
      setNotice(next.markers.length ? `${next.markers.length} suggested BPM marker${next.markers.length === 1 ? '' : 's'} · ${next.beats.length} beat ticks. Review, then use selected markers.` : 'No markers suggested. You can still add a marker manually.');
    } catch (e) { if (!abort.signal.aborted) fail(e); }
    finally { if (!abort.signal.aborted) setBusy(false); }
  };
  const cancelAnalysis = () => { controller.current?.abort(); setBusy(false); setNotice('Analysis cancelled. Draft markers are unchanged.'); };
  const useResult = () => {
    try {
      const replacements = result!.markers.filter((_, i) => checked.has(i)).map(({ start, bpm, anchor }) => ({ start, bpm, anchor }));
      if (!replacements.length) return;
      const next = mergeTempoSpan(rows, replacements, resultSpan[0], resultSpan[1], A.dur);
      setRows(next); setSelectedIndex(next.findIndex((r) => r.start === replacements[0].start)); reveal(replacements[0].start);
      setError(''); setNotice('Suggestions added to the draft. Review BPM and Beat 1, then Apply grid.'); setResult(null);
    } catch (e) { fail(e); }
  };
  const remove = () => {
    if (activeIndex <= 0) return;
    const next = rows.filter((_, i) => i !== activeIndex);
    const index = Math.min(activeIndex, next.length - 1);
    setRows(next); setSelectedIndex(index); reveal(next[index].start); setError('');
  };
  const setMarkerSpan = () => {
    try {
      const map = validateTempoMap(rows, A.dur), index = map.findIndex((r) => r.start === marker.start);
      span(marker.start, map[index + 1]?.start ?? A.dur);
      setNotice('In/Out set to this range. Choose Analyze In/Out or Auto detect changes.');
    } catch (e) { fail(e); }
  };
  const apply = () => { try { setSongTempoMap(rows); close(); } catch (e) { fail(e); } };
  return createPortal(
    <div className="tempo-backdrop" onKeyDown={(e) => {
      e.stopPropagation();
      if (e.key === 'Escape') close();
      if (e.key === 'Tab') {
        const focusable = Array.from(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled):not([tabindex="-1"]), input:not(:disabled), select:not(:disabled)') ?? []);
        const first = focusable[0], last = focusable[focusable.length - 1];
        if (e.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) { e.preventDefault(); last?.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
      }
    }}>
      <section ref={dialog} tabIndex={-1} className="tempo-editor" role="dialog" aria-modal="true" aria-label="BPM markers and beat grid">
        <header className="tempo-header"><div><strong>BPM / BEAT GRID</strong><span className="tempo-song">{song?.name} · {fmtShort(A.dur)}</span></div><button onClick={close} aria-label="Close BPM editor">CLOSE</button></header>
        <p className="tempo-intro">Place a marker where tempo changes. Align Beat 1 in the detail view. Changes stay in this draft until you apply.</p>
        <div className="tempo-song-overview-slot" ref={placeOverviewSlot} />
        <div className="tempo-workspace">
          <aside className="tempo-marker-sidebar" aria-label="Tempo marker navigator">
            <div className="tempo-section-heading"><strong>DRAFT BPM MARKERS <span>({rows.length})</span></strong><button onClick={() => add()} disabled={busy}>+ ADD MARKER</button></div>
            <div className="tempo-marker-list" role="listbox" aria-label="Draft BPM markers" onKeyDown={(e) => {
              let index = activeIndex;
              if (e.key === 'ArrowDown') index = Math.min(rows.length - 1, index + 1);
              else if (e.key === 'ArrowUp') index = Math.max(0, index - 1);
              else if (e.key === 'Home') index = 0;
              else if (e.key === 'End') index = rows.length - 1;
              else return;
              e.preventDefault(); setSelectedIndex(index); reveal(rows[index].start);
              e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="option"]')[index]?.focus();
            }}>
              {rows.map((r, i) => <MarkerRow key={i} index={i} start={r.start} bpm={r.bpm} selected={i === activeIndex} optionRef={i === activeIndex ? selectedOption : undefined} onChoose={choose} />)}
            </div>
            <div className="tempo-marker-add"><button onClick={() => add(roundTime(now()))} disabled={busy}>+ AT PLAYHEAD</button><label>NEW START (SEC)<input aria-label="New marker start seconds" type="number" min={0} max={A.dur} step={0.001} value={displayNumber(newStart, 3)} disabled={busy} onChange={(e) => setNewStart(numberValue(e.target.value))} /></label></div>
            <div className="tempo-selected-marker">
              <div className="tempo-section-heading"><strong>SELECTED MARKER</strong><button className="tempo-remove" aria-label={'Remove marker ' + (activeIndex + 1)} disabled={activeIndex === 0 || busy} onClick={remove}>REMOVE</button></div>
              <div className="tempo-marker-fields">
                <label>START (SEC)<input aria-label={'Marker ' + (activeIndex + 1) + ' start seconds'} type="number" min={0} max={A.dur} step={0.001} disabled={activeIndex === 0 || busy} value={displayNumber(marker.start, 3)} onChange={(e) => { const t = numberValue(e.target.value); update(activeIndex, { start: t, ...(marker.anchor === marker.start ? { anchor: t } : {}) }); }} /></label>
                <label>BPM<input aria-label={'Marker ' + (activeIndex + 1) + ' BPM'} type="number" min={30} max={300} step={0.01} disabled={busy} value={displayNumber(marker.bpm)} onChange={(e) => update(activeIndex, { bpm: numberValue(e.target.value) })} /></label>
                <label>BEAT 1 (SEC)<input aria-label={'Marker ' + (activeIndex + 1) + ' beat 1 seconds'} title="Audio time used as Beat 1 for this range. An anchor outside the range preserves phase. Blank uses continuous phase." placeholder="Continuous" type="number" step={0.001} disabled={busy} value={marker.anchor === undefined ? '' : displayNumber(marker.anchor, 3)} onChange={(e) => update(activeIndex, { anchor: e.target.value === '' ? undefined : Number(e.target.value) })} /></label>
              </div>
            </div>
          </aside>
          <div className="tempo-detail-column">
            <TempoOverview analysis={A} buffer={E.songId ? songDataFor(E.songId).buffer : null} start={start} end={end} rows={preview} beats={A.beats} onSpan={span} onSeek={seek} onMarker={select} disabled={busy} overviewSlot={overviewSlot} focusRequest={focusRequest} />
            <div className="tempo-marker-actions" aria-label="Selected marker actions">
              <button title="Set Beat 1 to the marker start" disabled={busy} onClick={() => update(activeIndex, { anchor: marker.start })}>ALIGN START</button>
              <button title="Set Beat 1 to the current playhead" disabled={busy} onClick={() => update(activeIndex, { anchor: roundTime(now()) })}>BEAT 1 HERE</button>
              <button title="Seek to the selected marker and show beat detail" disabled={!Number.isFinite(marker.start)} onClick={() => reveal(marker.start)}>SEEK</button>
              <button aria-label={'Halve marker ' + (activeIndex + 1) + ' BPM'} disabled={busy || marker.bpm < 60} onClick={() => update(activeIndex, { bpm: marker.bpm / 2 })}>÷2</button>
              <button aria-label={'Double marker ' + (activeIndex + 1) + ' BPM'} disabled={busy || marker.bpm > 150} onClick={() => update(activeIndex, { bpm: marker.bpm * 2 })}>×2</button>
              <button title="Set analysis In/Out to this marker’s full range" disabled={busy} onClick={setMarkerSpan}>SET IN/OUT</button>
            </div>
            <section className="tempo-analysis" aria-label="Analyze tempo range">
              <div className="tempo-section-heading"><strong>ANALYSIS RANGE</strong><span className="tempo-hint">Zoom and pan keep In/Out fixed.</span></div>
              <div className="tempo-analysis-controls">
                <div className="tempo-bound-field"><label>IN (SEC)<input aria-label="Analysis In seconds" type="number" min={0} max={A.dur} step={0.001} value={displayNumber(start, 3)} disabled={busy} onChange={(e) => span(numberValue(e.target.value), end)} /></label><button disabled={busy} onClick={() => span(roundTime(now()), end)}>IN AT PLAYHEAD</button></div>
                <div className="tempo-bound-field"><label>OUT (SEC)<input aria-label="Analysis Out seconds" type="number" min={0} max={A.dur} step={0.001} value={displayNumber(end, 3)} disabled={busy} onChange={(e) => span(start, numberValue(e.target.value))} /></label><button disabled={busy} onClick={() => span(start, roundTime(now()))}>OUT AT PLAYHEAD</button></div>
                <button disabled={busy} onClick={() => { const t = useTransport.getState(); if (t.loopA != null && t.loopB != null) span(t.loopA, t.loopB); else setError('Set transport In and Out points first.'); }}>USE LOOP</button><button disabled={busy} onClick={() => span(0, A.dur)}>WHOLE SONG</button>
              </div>
              <div className="tempo-analysis-controls tempo-analysis-run">
                <label>MIN BPM<input aria-label="Estimate minimum BPM" type="number" min={30} max={299} disabled={busy} value={displayNumber(minBpm)} onChange={(e) => { setMinBpm(numberValue(e.target.value)); setResult(null); }} /></label>
                <label>MAX BPM<input aria-label="Estimate maximum BPM" type="number" min={31} max={300} disabled={busy} value={displayNumber(maxBpm)} onChange={(e) => { setMaxBpm(numberValue(e.target.value)); setResult(null); }} /></label>
                <button disabled={busy} onClick={() => void analyze(false)}>ANALYZE IN/OUT</button><button className="tempo-auto-detect" disabled={busy} onClick={() => void analyze(true)}>AUTO DETECT CHANGES</button><button className="tempo-play" onClick={togglePlay}>{playing ? 'PAUSE' : 'PLAY'}</button>
              </div>
              {busy && <div className="tempo-analysis-progress"><progress aria-label="Tempo analysis progress" max={1} value={progress} /><button onClick={cancelAnalysis}>STOP ANALYSIS</button></div>}
              {result && result.markers.length > 0 && <div className="tempo-results">
                <div className="tempo-results-title"><strong>SUGGESTED MARKERS</strong><span>{fmtShort(resultSpan[0])} – {fmtShort(resultSpan[1])}</span><button onClick={() => { setResult(null); setNotice('Suggestions discarded. Draft markers are unchanged.'); }}>DISCARD</button><button disabled={!checked.size} onClick={useResult}>USE SELECTED MARKERS</button></div>
                <p>Review Beat 1 by ear; detection finds the pulse, not necessarily a bar downbeat.</p>
                <div className="tempo-suggestion-list">
                  {result.markers.map((r, i) => <div className="tempo-suggestion" key={i}><label><input type="checkbox" checked={checked.has(i)} onChange={() => setChecked((set) => { const next = new Set(set); if (next.has(i)) next.delete(i); else next.add(i); return next; })} />{markerTime(r.start)}</label><strong>{r.bpm} BPM</strong><span>Beat 1: {r.anchor.toFixed(3)} s</span><span>{r.strength >= 0.65 ? 'Strong' : r.strength >= 0.35 ? 'Moderate' : 'Weak'} rhythmic support</span><button onClick={() => reveal(r.anchor)}>SEEK BEAT</button></div>)}
                </div>
              </div>}
              {result?.warnings.map((warning, i) => <p key={i} className="tempo-warning">{warning}</p>)}
            </section>
          </div>
        </div>
        {error && <p role="alert" className="tempo-error">{error}</p>}
        <p role="status" className="tempo-status">{busy ? 'Analyzing rhythm… ' + Math.round(progress * 100) + '%' : notice}</p>
        <footer className="tempo-footer"><span>Note endpoints and key times stay fixed. Ctrl+Z undoes Apply.</span><button onClick={close}>CANCEL</button><button className="tempo-apply" disabled={busy || !!result?.markers.length} title={result?.markers.length ? 'Use or discard the suggestions first' : 'Apply draft BPM markers and beat grid'} onClick={apply}>APPLY GRID</button></footer>
      </section>
    </div>, document.body);
}
