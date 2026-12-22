/**
 * CUE LANES [0.59.0] — the active song's cues laid out along the song, one lane a cue type: the seven departments, then
 * the show's own types (+ TYPE). The song's waveform runs on top, the playhead through every lane.
 *
 * - A lane's key (1 … 9, 0) — or a click on its name — drops a cue of that type where the song is heard at that moment:
 *   cue a show by tapping along while it plays. The keys act while this panel is the one in front.
 * - Drag a cue along its lane to move it; drag its right edge to give it a length (a block). A click moves the playhead
 *   to it and opens its card, as a CUE SHEET row does. A double-click on a lane adds a cue there.
 * - CUE OUT (header) sends each cue as OSC the moment CUE CALLER calls it GO.
 *
 * The cues are CUE SHEET's — the same list, the same undo — shown another way.
 */
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { E } from '@/engine/state';
import { cueColor, cueTint, deptName, useCues } from '@/engine/cues';
import { addCueType, beginCueEdit, cueLanes, dropCueOnLane, endCueEdit, moveCueTo, orphanTypes, removeCueType, setCueLength, type CueLane } from '@/engine/cueLanes';
import { CUE_TYPE_COLOURS, CUE_TYPE_NAME_MAX } from '@/engine/cueTypes';
import { cv } from '@/engine/draw';
import { markDirty, registerDrawer, registerRef } from '@/engine/tick';
import { seekTo } from '@/engine/clock';
import { handTimedPos } from '@/engine/handTimed';
import { useApp } from '@/store/app';
import { useSettings } from '@/settings/settings';
import { fmt } from '@/time/smpte';
import type { Cue } from '@/engine/state';
import './cueLanes.css';

/** the playhead through the waveform and every lane, moved by the frame loop (one ref callback, made once) */
const refPlayhead = (el: HTMLElement | null) => registerRef('ph_cuelanes', el);

export function CueLanesCaption() {
  useCues((s) => s.rev);
  const ready = useApp((s) => s.ready);
  useSettings((s) => s.set.cueTypes);
  if (!ready || !E.A) return null;
  const keyed = cueLanes().filter((l) => l.key).length;
  return <>{`${E.cues.length} cues · keys 1–${keyed >= 10 ? '0' : keyed} drop a cue on their lane`}</>;
}

/** CUE OUT: each cue sends as OSC when it is called GO. */
export function CueLanesExtras() {
  const on = useSettings((s) => s.set.cueOutOn);
  const addr = useSettings((s) => s.set.cueOutAddr);
  const dests = useSettings((s) => s.set.dests);
  const midi = useSettings((s) => s.set.cueMidiOn);
  const live = dests.filter((d) => d.on).length;
  return (
    <div className={`tc-follow${on ? ' on' : ''}`} role="button" aria-pressed={on} data-help-title="CUE OUT"
      data-help={`${on ? 'On' : 'Off'}. While on, the moment CUE CALLER calls a cue GO — the playhead ran into it while the song plays — one OSC message goes to every enabled destination of Settings › OSC & NETWORK (${live} now): ${addr || '/strukture/cue/{dept}'} with the cue's number in the song and its name. A seek past a cue sends nothing, and neither does a skipped cue. The address is Settings › OSC & NETWORK › Cue address. A MIDI note a cue type, for a lighting desk, is a switch of its own beside it: Cue MIDI notes (${midi ? 'on' : 'off'} now).`}
      onClick={() => useSettings.getState().update('cueOutOn', !on, 'Cue out')}>CUE OUT</div>
  );
}

/** One cue on its lane: a flag at its moment, or a block as long as it lasts. */
function CueBlock({ c, dur }: { c: Cue; dur: number }) {
  const openCueCard = useApp((s) => s.openCueCard);
  const col = cueTint(c);
  const sel = E.cueSel === c.id;
  const grab = (mode: 'move' | 'len') => (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const el = e.currentTarget;
    const track = el.closest<HTMLElement>('.cln-track');
    if (!track) return;
    const w = Math.max(1, track.getBoundingClientRect().width);
    const x0 = e.clientX, t0 = c.t, len0 = c.dur ?? 0;
    let moved = false;
    el.setPointerCapture?.(e.pointerId);
    const done = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', cancel); };
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - x0;
      if (!moved) {
        if (Math.abs(dx) < 3) return;
        if (!beginCueEdit(c.id)) { done(); return; }
        moved = true;
      }
      const dt = (dx / w) * dur;
      if (mode === 'move') moveCueTo(c.id, t0 + dt); else setCueLength(c.id, len0 + dt);
    };
    const up = (ev: PointerEvent) => {
      done();
      if (moved) { endCueEdit(); return; }
      // a click, not a drag: the playhead goes to the cue and its card opens (as a CUE SHEET row)
      if (mode === 'move') { seekTo(c.t); E.cueSel = c.id; openCueCard(c.id, ev.clientX, ev.clientY); }
    };
    const cancel = () => { done(); if (moved) endCueEdit(); };
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', cancel);
  };
  const long = (c.dur ?? 0) > 0;
  return (
    <div className={`cln-cue${long ? ' long' : ''}${sel ? ' sel' : ''}`} style={{ left: `${(c.t / dur) * 100}%`, ...(long ? { width: `${((c.dur ?? 0) / dur) * 100}%` } : {}), borderLeftColor: col, ...(long ? { background: col + '33' } : {}) }}
      data-help-title={`${String(c.num ?? 0).padStart(2, '0')} · ${c.name}`}
      data-help={`${deptName(c.dept)} cue at ${fmt(c.t)}${long ? `, ${(c.dur ?? 0).toFixed(2)} s long` : ''}. Drag it along its lane to move it; drag its right edge to ${long ? 'change its length' : 'give it a length'}. A click moves the playhead to it and opens its card.`}
      onPointerDown={grab('move')} onDoubleClick={(e) => e.stopPropagation()}>
      <span className="cln-cuename" style={{ color: col }}>{c.name}</span>
      <div className="cln-len" onPointerDown={grab('len')} data-help-title={`Length of ${c.name}`}
        data-help={long ? `Drag to change how long ${c.name} lasts — to nothing, and it is a moment again.` : `Drag right to give ${c.name} a length: it becomes a block on its lane.`} />
    </div>
  );
}

/** + TYPE: one of the show's own cue types — a name, a colour. */
function AddType() {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [color, setColor] = useState<string>(CUE_TYPE_COLOURS[0]);
  const [why, setWhy] = useState('');
  if (!open) {
    return <div className="cbtn" data-help-title="Add a cue type" data-help="Give the show a cue type of its own — BUMP 1, CO2, FOLLOW SPOT, CONFETTI — after the eight departments: a lane here with its key, a chip in CUE SHEET and CUE CALLER, a choice on a cue's card. Saved with the show." onClick={() => setOpen(true)}>+ TYPE</div>;
  }
  const add = () => {
    const r = addCueType(name, color);
    if (typeof r === 'string') { setWhy(r); return; }
    setName(''); setWhy(''); setOpen(false);
  };
  return (
    <div className="cln-addtype">
      <input className="cln-typename" autoFocus value={name} maxLength={CUE_TYPE_NAME_MAX} spellCheck={false} placeholder="CO2, BUMP 1, FOLLOW SPOT…" aria-label="Cue type name"
        onChange={(e) => { setName(e.target.value); setWhy(''); }} onKeyDown={(e) => { if (e.key === 'Enter') add(); if (e.key === 'Escape') { setOpen(false); setWhy(''); } }} />
      {CUE_TYPE_COLOURS.map((c) => (
        <div key={c} className={`cln-sw${c === color ? ' on' : ''}`} style={{ background: c }} role="button" aria-label={`Colour ${c}`} data-help-title="Type colour" data-help="The colour of this type's lane, its cues and its chips." onClick={() => setColor(c)} />
      ))}
      <div className="cbtn cyan" data-help-title="Add the type" data-help="Add this cue type to the show." onClick={add}>ADD</div>
      <div className="cbtn" data-help-title="Cancel" data-help="Close this without adding a type." onClick={() => { setOpen(false); setWhy(''); }}>CANCEL</div>
      {why && <span className="cln-why" role="status">{why}</span>}
    </div>
  );
}

export function CueLanesPanel() {
  useCues((s) => s.rev);
  const ready = useApp((s) => s.ready);
  useApp((s) => s.analysisRev);
  useSettings((s) => s.set.cueTypes);
  const wave = useRef<HTMLCanvasElement>(null);
  const body = useRef<HTMLDivElement>(null);
  // the position stamped when a lane's name went down: its click fires after the pointerup, later by however long it was held
  const pressedAt = useRef<number | null>(null);

  useEffect(() => {
    const draw = () => {
      const A = E.A;
      const g = cv(wave.current, 34);
      if (!A || !g) return;
      const { x, w, h } = g;
      const mid = h / 2, n = A.wpk.length;
      for (const s of A.sections) { x.fillStyle = s.color; x.globalAlpha = 0.5; x.fillRect((s.start / A.dur) * w, 0, 1, h); }
      x.globalAlpha = 1;
      x.fillStyle = '#5a6074';
      x.beginPath();
      for (let px = 0; px <= w; px++) { const y = mid - Math.max(0.5, A.wpk[Math.min(n - 1, Math.round((px / w) * (n - 1)))] * (mid - 2)); if (px === 0) x.moveTo(px, y); else x.lineTo(px, y); }
      for (let px = Math.floor(w); px >= 0; px--) x.lineTo(px, mid + Math.max(0.5, A.wpk[Math.min(n - 1, Math.round((px / w) * (n - 1)))] * (mid - 2)));
      x.closePath();
      x.fill();
    };
    registerDrawer('cuelanes', draw);
    const ro = new ResizeObserver(() => markDirty());
    if (body.current) ro.observe(body.current);
    return () => { registerDrawer('cuelanes', null); ro.disconnect(); };
  }, []);
  useEffect(() => { markDirty(); }, [ready]);

  const A = ready ? E.A : null;
  if (!A) return <div className="cln-body" ref={body}><div className="cln-empty">Load a song to lay out its cues.</div></div>;
  const dur = A.dur;
  const lanes: (CueLane & { orphan?: boolean })[] = [...cueLanes(), ...orphanTypes().map((id) => ({ id, name: deptName(id), color: cueColor(id), key: '', custom: false, orphan: true }))];
  const seek = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const el = e.currentTarget;
    const at = (x: number) => { const r = el.getBoundingClientRect(); seekTo(Math.max(0, Math.min(1, (x - r.left) / Math.max(1, r.width))) * dur); };
    at(e.clientX);
    el.setPointerCapture?.(e.pointerId);
    const move = (ev: PointerEvent) => at(ev.clientX);
    const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); };
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
  };
  return (
    <div className="cln-body" ref={body}>
      <div className="cln-area">
        <div className="cln-row cln-waverow">
          <div className="cln-side cln-songside"><span className="cln-song">{fmt(dur).slice(0, -3)}</span></div>
          <div className="cln-track cln-wave" onPointerDown={seek} data-help-title="Song" data-help="The whole song, its sections marked. Click or drag to move the playhead."><canvas ref={wave} /></div>
        </div>
        {lanes.map((lane) => {
          const cues = E.cues.filter((c) => c.dept === lane.id);
          return (
            <div key={lane.id} className="cln-row">
              <div className="cln-side" role="button" data-help-title={`${lane.name} lane`}
                data-help={`Drop a ${lane.name} cue where the song is heard now${lane.key ? ` — or press ${lane.key} while this panel is in front` : ''}. ${cues.length} in this song.${lane.orphan ? ' This type is no longer one of the show\'s: its cues keep it until you give them another on their card.' : ''}`}
                onPointerDown={(e) => { if (e.button === 0) pressedAt.current = handTimedPos(e.timeStamp); }}
                onClick={(e) => { const t = pressedAt.current ?? handTimedPos(e.timeStamp); pressedAt.current = null; dropCueOnLane(lane.id, t); }}>
                <div className="cln-dot" style={{ background: lane.color }} />
                <span className="cln-name">{lane.name}</span>
                <span className="cln-n">{cues.length || ''}</span>
                {lane.key && <span className="cln-key">{lane.key}</span>}
                {lane.custom && (
                  <span className="cln-x" role="button" aria-label={`Remove ${lane.name}`} data-help-title={`Remove ${lane.name}`}
                    data-help={`Take ${lane.name} out of the show's cue types. Its cues stay, on a lane of their own, until you give them another type.`}
                    onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); removeCueType(lane.id); }}>✕</span>
                )}
              </div>
              <div className="cln-track" data-help-title={`${lane.name} cues`} data-help={`${lane.name}'s cues along the song. Double-click to add one here.`}
                onDoubleClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); dropCueOnLane(lane.id, Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width))) * dur); }}>
                {cues.map((c) => <CueBlock key={c.id} c={c} dur={dur} />)}
              </div>
            </div>
          );
        })}
        <div className="cln-phwrap"><div className="playhead" ref={refPlayhead} /></div>
      </div>
      <div className="cln-foot"><AddType /></div>
    </div>
  );
}
