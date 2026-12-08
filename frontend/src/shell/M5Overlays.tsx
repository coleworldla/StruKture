import { beatToSeconds, secondsToBeat } from '@/engine/tempoMap';
import { useEffect, useRef, useState } from 'react';
import { useApp } from '@/store/app';
import { E } from '@/engine/state';
import { bumpCues, cueColor, cueFrom, cueTint, deleteCue, deptName, allDepts, findCue, cueList, useCues } from '@/engine/cues';
import { now, seekTo } from '@/engine/clock';
import { pushUndo } from '@/engine/notes';
import { autoAddress, routeSourceMissing, routeSources, setRouteSource, useRouting } from '@/engine/routing';
import { markDirty } from '@/engine/tick';
import { useSettings } from '@/settings/settings';
import { fmt, smpte } from '@/time/smpte';
import { log } from '@/log/log';
import { wsSize, wsX, wsY } from './wsRef';
import { uiZoom } from './uiScale';
import { skinVar } from '@/theme/skin';

/** Floating cue cards (workspace overlay). */
export function CueCards() {
  useCues((s) => s.rev);
  const cards = useApp((s) => s.cueCards);
  const closeCueCard = useApp((s) => s.closeCueCard);
  const moveCueCard = useApp((s) => s.moveCueCard);
  const openCueCard = useApp((s) => s.openCueCard);
  const fps = useSettings((s) => s.set.fps);
  const song = useApp((s) => s.songs[s.activeSong]);
  const drag = useRef<{ id: string; dx: number; dy: number } | null>(null);

  useEffect(() => {
    const move = (e: PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      const ws = wsSize();
      moveCueCard(d.id, Math.max(0, Math.min(ws.w - 250, wsX(e.clientX) - d.dx)), Math.max(0, Math.min(ws.h - 30, wsY(e.clientY) - d.dy)));
    };
    const up = () => { drag.current = null; };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    return () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
  }, [moveCueCard]);

  return (
    <>
      {cards.map((cd) => {
        const c = findCue(cd.id);
        if (!c) return null;
        // the cue's own colour (rekordbox / REAPER, else its department's); the department's name keeps the department's [0.40.0]
        const col = cueTint(c);
        const dcol = cueColor(c.dept);
        return (
          <div key={cd.id} className="ccard" style={{ left: cd.x, top: cd.y, zIndex: cd.z, borderColor: col + '66', borderTopColor: col }}>
            <div className="ccard-hd" onPointerDown={(e) => { const rr = e.currentTarget.getBoundingClientRect(); drag.current = { id: cd.id, dx: (e.clientX - rr.left) / uiZoom(), dy: (e.clientY - rr.top) / uiZoom() }; openCueCard(cd.id); E.cueSel = cd.id; markDirty(); e.preventDefault(); }}>
              <div className="ccard-num" style={{ color: col }}>CUE {String(c.num ?? 0).padStart(2, '0')}</div>
              <div className="ccard-gen">{c.gen ? 'GENERATED' : cueFrom(c) === 'rb' ? 'REKORDBOX' : cueFrom(c) === 'reaper' ? 'REAPER' : cueFrom(c) === 'ableton' ? 'ABLETON LIVE' : ''}</div>
              <div style={{ flex: 1 }} />
              <div className="ccard-del" title="Delete cue" onClick={() => deleteCue(c.id)}>🗑︎</div>
              <div className="ccard-x" onClick={() => { closeCueCard(cd.id); if (E.cueSel === cd.id) E.cueSel = null; markDirty(); }}>✕</div>
            </div>
            <div className="ccard-body">
              <input className="ccard-name" value={c.name} placeholder="Cue name" spellCheck={false} style={{ borderColor: '#262a35' }}
                onFocus={(e) => { e.currentTarget.style.borderColor = skinVar(col); }} onBlur={(e) => { e.currentTarget.style.borderColor = skinVar('#262a35'); }}
                onChange={(e) => { c.name = e.target.value; bumpCues(); }} />
              <div className="ccard-depts">
                {allDepts().map(([v, name, dc]) => (
                  <div key={v} title={name} className="ccard-sw" style={{ background: dc, outline: c.dept === v ? '2px solid #e8eaf0' : '2px solid transparent' }} onClick={() => { c.dept = v; bumpCues(); }} />
                ))}
                <div style={{ flex: 1 }} />
                <div className="ccard-deptname" style={{ color: dcol }}>{deptName(c.dept)}</div>
              </div>
              <div className="ccard-timerow">
                <div className="ccard-tc" title="Seek to cue" onClick={() => seekTo(c.t)}>{smpte(c.t, fps, song?.tcOffset)}</div>
                <div className="ccard-time">{fmt(c.t)}</div>
                <div style={{ flex: 1 }} />
                <div className="ccard-btn" title="Nudge −1 beat" onClick={() => { c.t = Math.max(0, (E.A ? beatToSeconds(E.A, secondsToBeat(E.A, c.t) - 1) : c.t - 0.5)); cueList(); bumpCues(); }}>◀</div>
                <div className="ccard-btn" title="Nudge +1 beat" onClick={() => { c.t = Math.min(E.A?.dur ?? 60, (E.A ? beatToSeconds(E.A, secondsToBeat(E.A, c.t) + 1) : c.t + 0.5)); cueList(); bumpCues(); }}>▶</div>
                <div className="ccard-btn wide" title="Move cue to playhead" onClick={() => {
                  // (a cue already at the playhead is not moved: no step — an empty one would throw a pending Ctrl+Y away)
                  const t = now();
                  if (t === c.t) { log('info', 'cues', `"${c.name}" is already at the playhead (${fmt(t)})`); return; }
                  pushUndo(); c.t = t; cueList(); log('info', 'cues', `"${c.name}" moved to ${fmt(c.t)}`); bumpCues();
                }}>SET HERE</div>
              </div>
              <textarea className="ccard-notes" value={c.notes} rows={3} spellCheck={false} placeholder="Details — who fires it, what it triggers, safety notes…"
                onFocus={(e) => { e.currentTarget.style.borderColor = skinVar(col); }} onBlur={(e) => { e.currentTarget.style.borderColor = skinVar('#262a35'); }}
                onChange={(e) => { c.notes = e.target.value; bumpCues(); }} />
            </div>
          </div>
        );
      })}
    </>
  );
}

/** Searchable source picker for a routing row. */
export function SourcePicker() {
  const pick = useApp((s) => s.srcPick);
  const q = useApp((s) => s.srcPickQ);
  const setSrcPick = useApp((s) => s.setSrcPick);
  const setSrcPickQ = useApp((s) => s.setSrcPickQ);
  const mappings = useRouting((s) => s.mappings);
  // ADDRESS STAYS / FOLLOWS, chosen per opening of the picker
  const [keepSel, setKeepSel] = useState<{ id: string; keep: boolean } | null>(null);
  if (!pick) return null;
  const m = mappings.find((x) => x.id === pick.id);
  // an automatic address follows the source; it stays by default when this pick replaces a source that is gone —
  // the receiver already listens on that address
  const follows = !!m && m.addrAuto !== false;
  const keep = keepSel && keepSel.id === pick.id ? keepSel.keep : !!m && routeSourceMissing(m.curve);
  const pq = q.trim().toLowerCase();
  const items = routeSources().filter((o) => !pq || o.name.toLowerCase().includes(pq) || o.group.includes(pq)).map((o) => {
    const dot = o.name.indexOf('·');
    return { ...o, label: dot > 0 ? o.name.slice(dot + 1) : o.name, grp: dot > 0 ? o.name.slice(0, dot) : '', cur: !!m && m.curve === o.v };
  });
  const choose = (o: typeof items[number]) => {
    if (m) setRouteSource(m.id, o, follows && keep);
    setSrcPick(null);
  };
  const close = () => setSrcPick(null);
  return (
    <>
      <div className="scrim" onClick={close} onContextMenu={(e) => { e.preventDefault(); close(); }} />
      <div className="srcpick" style={{ left: pick.x, top: pick.y }}>
        <div className="srcpick-search">
          <span>⌕</span>
          <input autoFocus value={q} placeholder="search sources… (Enter picks first)" spellCheck={false}
            onChange={(e) => setSrcPickQ(e.target.value)}
            onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') close(); else if (e.key === 'Enter' && items[0]) choose(items[0]); }} />
        </div>
        <div className="srcpick-list">
          {items.map((o) => (
            <div key={o.v} className="srcpick-item" style={{ background: o.cur ? '#171922' : 'transparent' }} onClick={() => choose(o)}>
              <div className="cl-dot" style={{ background: o.color }} />
              <div className="srcpick-grp">{o.grp}</div>
              <div className="srcpick-label" style={{ color: o.cur ? '#ff4d8f' : '#e8eaf0' }}>{o.label}</div>
            </div>
          ))}
          {!items.length && <div className="srcpick-empty">no sources match</div>}
        </div>
        {m && (follows
          ? <div className={`srcpick-addr${keep ? ' keep' : ''}`} onClick={() => setKeepSel({ id: pick.id, keep: !keep })}
              title={keep ? `the route keeps ${m.addr} whatever you pick — for a lane that replaces another while the receiver listens on this address (↺ on the row lets it follow again) · click: the address follows the source` : `the address is automatic: it is renamed after the source you pick (now ${autoAddress(m)}) · click: keep ${m.addr}`}>
              <span className="srcpick-addrchip">{keep ? 'ADDRESS STAYS' : 'ADDRESS FOLLOWS'}</span><span className="srcpick-addrval">{keep ? m.addr : 'renamed after the source'}</span>
            </div>
          : <div className="srcpick-addr keep off" title={`this address was typed or kept by hand, so it stays (↺ on the row makes it automatic again)`}>
              <span className="srcpick-addrchip">ADDRESS STAYS</span><span className="srcpick-addrval">{m.addr}</span>
            </div>)}
      </div>
    </>
  );
}
