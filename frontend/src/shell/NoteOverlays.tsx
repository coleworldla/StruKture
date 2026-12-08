import { useEffect, useRef } from 'react';
import { notesLanesToKeyframes } from '@/engine/midiNotes';
import { useApp } from '@/store/app';
import { E } from '@/engine/state';
import { quantizeNotes, addNote, bumpNotes, deleteNote, duplicateNote, findNote, pushUndo, setSnSolo, editLaneHeight, useNotes } from '@/engine/notes';
import { clearLaneNotes, deleteLane, laneMidi, laneMidiLearn, laneMidiUnbind, moveLane, moveLaneTo } from '@/engine/lanes';
import { laneWeight } from '@/engine/drawNotes';
import { useMidi } from '@/engine/midi';
import { editorPts, getNotesCanvas } from '@/engine/drawNotes';
import { markDirty, registerRef } from '@/engine/tick';
import { wsSize, wsX, wsY } from './wsRef';
import { uiZoom } from './uiScale';
import { openNoteCard } from '@/panels/SignalNotes';
import { useCommitFrame } from './commitFrame';
import { copyNotes, noteClipboardCount, pasteNotesAt, useNoteClipboard } from '@/engine/noteClipboard';
import { MODE_UI } from '@/engine/modeUi';
import { sourceForKey } from '@/engine/routeFrom';
import { openRouteMenuAt } from './routeMenuStore';

type CardRefKey = `sncd_${string}` | `sncv_${string}` | `snct_${string}`;
const cardRefs = new Map<CardRefKey, (el: HTMLElement | null) => void>();
/**
 * A card's live dot / bar / value, handed over by one ref callback per key (see useCommitFrame): React calls it only when
 * the card mounts or closes. Dropped on detach and kept again on attach, so closed cards leave nothing behind.
 */
function cardRef(key: CardRefKey): (el: HTMLElement | null) => void {
  let cb = cardRefs.get(key);
  if (!cb) {
    const f = (el: HTMLElement | null) => { registerRef(key, el); if (el) cardRefs.set(key, f); else if (cardRefs.get(key) === f) cardRefs.delete(key); };
    cardRefs.set(key, cb = f);
  }
  return cb;
}

/** Floating note info cards (workspace overlay). */
export function NoteCards() {
  const notesRev = useNotes((s) => s.rev);
  const cards = useApp((s) => s.snCards);
  const closeNoteCard = useApp((s) => s.closeNoteCard);
  const moveNoteCard = useApp((s) => s.moveNoteCard);
  const focusNoteCard = useApp((s) => s.focusNoteCard);
  const drag = useRef<{ id: string; dx: number; dy: number } | null>(null);
  // a commit with a card on screen keeps the full frame its refs gave, but a card dragged or brought to the front (only
  // x / y / z changed: DOM position, which no drawer reads — the frame loop reads the cards' ids alone); without a card
  // there was none
  const shown = cards.filter((cd) => findNote(cd.id));
  useCommitFrame([notesRev, cards.map((cd) => cd.id).join(' '), closeNoteCard, moveNoteCard, focusNoteCard], [cards], shown.length > 0);

  useEffect(() => {
    const move = (e: PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      const ws = wsSize();
      moveNoteCard(d.id, Math.max(0, Math.min(ws.w - 190, wsX(e.clientX) - d.dx)), Math.max(0, Math.min(ws.h - 30, wsY(e.clientY) - d.dy)));
    };
    const up = () => { drag.current = null; };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    return () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
  }, [moveNoteCard]);

  return (
    <>
      {cards.map((cd) => {
        const n = findNote(cd.id);
        if (!n) return null;
        const lane = E.lanes[n.lane];
        const col = lane?.color ?? '#ff4d8f';
        return (
          <div key={cd.id} className="ncard" style={{ left: cd.x, top: cd.y, zIndex: cd.z }}>
            <div className="ncard-hd" onPointerDown={(e) => { const rr = e.currentTarget.getBoundingClientRect(); drag.current = { id: cd.id, dx: (e.clientX - rr.left) / uiZoom(), dy: (e.clientY - rr.top) / uiZoom() }; focusNoteCard(cd.id); e.preventDefault(); }}>
              <div className="ncard-dot" ref={cardRef(`sncd_${cd.id}`)} />
              <div className="ncard-title" style={{ color: col }}>{n.label} · {lane?.name ?? '?'}</div>
              <div className="ncard-x" onClick={() => closeNoteCard(cd.id)}>✕</div>
            </div>
            <div className="ncard-body">
              <div className="ncard-row"><span>CURVE</span><span>{n.curve}</span></div>
              <div className="ncard-row"><span>VEL</span><span>{n.velocity.toFixed(2)}</span></div>
              <div className="ncard-row"><span>START / DUR</span><span>{n.start.toFixed(1)}b / {n.dur.toFixed(1)}b</span></div>
              <div className="ncard-row"><span>OUT</span><span>signal.{n.lane}</span></div>
              <div className="ncard-live"><span>LIVE</span><div className="ncard-bar"><div ref={cardRef(`sncv_${cd.id}`)} style={{ background: col }} /></div><span className="ncard-val" ref={cardRef(`snct_${cd.id}`)}>0.00</span></div>
            </div>
          </div>
        );
      })}
    </>
  );
}

/** Right-click menu on the Signal Notes grid. */
export function NoteMenu() {
  useNoteClipboard((s) => s.rev);
  const m = useApp((s) => s.ntMenu);
  const setNtMenu = useApp((s) => s.setNtMenu);
  const setSnSel = useApp((s) => s.setSnSel);
  const setSelLane = useApp((s) => s.setSelLane);
  if (!m) return null;
  const nn = m.noteId ? findNote(m.noteId) : undefined;
  const close = () => setNtMenu(null);
  const items: { name: string; icon: string; fg: string; run: () => void }[] = [];
  if (nn) {
    items.push(
      { name: 'Open info card', icon: '▣', fg: '#c6cbd8', run: () => { openNoteCard(nn, getNotesCanvas()); close(); } },
      { name: 'Duplicate note', icon: '⧉', fg: '#c6cbd8', run: () => { const c2 = duplicateNote(nn); setSnSel(c2.id); close(); } },
      { name: 'Edit in Curve Lab', icon: '∿', fg: '#c6cbd8', run: () => { setSnSel(nn.id); setSelLane('NOTE'); markDirty(); close(); } },
      { name: 'Delete note', icon: '✕', fg: '#f36f7c', run: () => { deleteNote(nn.id); close(); } },
    );
  }
  const multi = E.snMulti.size > 1 && (!nn || E.snMulti.has(nn.id)) ? E.snMulti.size : 0;
  if (nn || multi) {
    items.push({ name: multi ? `Snap ${multi} notes to grid` : 'Snap to grid', icon: '#', fg: '#c6cbd8',
      run: () => { quantizeNotes(multi ? E.snMulti : [nn!.id]); close(); } });
  }
  if (nn || multi) items.push({ name: multi ? `Copy ${multi} notes` : 'Copy note', icon: '⧉', fg: '#c6cbd8', run: () => { copyNotes(multi ? E.snMulti : [nn!.id]); close(); } });
  if (noteClipboardCount()) items.push({ name: 'Paste notes here', icon: '⧉', fg: '#7dd8ff', run: () => { pasteNotesAt(m.beat); close(); } });
  items.push({ name: 'Add note here', icon: '+', fg: '#c6cbd8', run: () => { const c2 = addNote(m.lane, m.beat, 2); setSnSel(c2.id); close(); } });
  return (
    <>
      <div className="scrim" onClick={close} onContextMenu={(e) => { e.preventDefault(); close(); }} />
      <div className="menu ntmenu" style={{ left: Math.max(0, Math.min(m.x, wsSize().w - 190)), top: Math.max(0, Math.min(m.y, wsSize().h - items.length * 28 - 16)), width: 182 }}>
        {items.map((it) => (
          <div key={it.name} className="item" style={{ color: it.fg }} onClick={it.run}>
            <div className="ico">{it.icon}</div>{it.name}
          </div>
        ))}
      </div>
    </>
  );
}

/** Right-click menu on a lane name in SIGNAL NOTES: every lane action in one place, MIDI learn included. */
export function LaneMenu() {
  const m = useApp((s) => s.laneMenu);
  const setLaneMenu = useApp((s) => s.setLaneMenu);
  const midiLearning = useApp((s) => s.midiLearn);
  useMidi((s) => s.rev);
  useNotes((s) => s.rev);
  if (!m) return null;
  const i = m.lane;
  const lane = E.lanes[i];
  if (!lane) return null;
  const close = () => setLaneMenu(null);
  const count = E.notes.filter((n) => n.lane === i).length;
  const soloed = E.snSolo === i;
  const midi = laneMidi(i);
  const last = E.lanes.length - 1;
  const items: { name: string; icon: string; fg: string; run: () => void; help?: string }[] = [
    { name: 'Rename (edit the name in the list)', icon: '✎', fg: '#c6cbd8', run: () => { close(); requestAnimationFrame(() => { const el = document.querySelector<HTMLInputElement>(`.sn-lane[data-lane="${i}"] input`); el?.focus(); el?.select(); }); } },
    { name: soloed ? 'Show all lanes' : 'Show only this lane', icon: soloed ? '⤡' : '⤢', fg: soloed ? '#ff4d8f' : '#c6cbd8', run: () => { setSnSolo(soloed ? null : i); close(); } },
  ];
  if (!soloed) {
    if (i > 0) items.push({ name: 'Move up', icon: '▲', fg: '#c6cbd8', run: () => { moveLane(i, -1); close(); } });
    if (i < last) items.push({ name: 'Move down', icon: '▼', fg: '#c6cbd8', run: () => { moveLane(i, 1); close(); } });
    if (i > 0) items.push({ name: 'Move to top', icon: '⤒', fg: '#c6cbd8', run: () => { moveLaneTo(i, 0); close(); } });
    if (i < last) items.push({ name: 'Move to bottom', icon: '⤓', fg: '#c6cbd8', run: () => { moveLaneTo(i, last); close(); } });
  }
  const w = laneWeight(lane);
  items.push(
    // (one step only when the height changes: at ×6 or ×0.5 the row stays, and an empty step would throw a pending Ctrl+Y away)
    { name: `Taller row${w !== 1 ? ` (×${w})` : ''}`, icon: '↕', fg: '#c6cbd8', run: () => { editLaneHeight(i, w * 1.5); close(); } },
    { name: 'Shorter row', icon: '↕', fg: '#c6cbd8', run: () => { editLaneHeight(i, w / 1.5); close(); } },
  );
  if (w !== 1) items.push({ name: 'Normal row height', icon: '↕', fg: '#c6cbd8', run: () => { editLaneHeight(i, 1); close(); } });
  items.push({ name: midi.learning ? 'MIDI learn: waiting for a pad or knob…' : midi.bound ? `MIDI learn again (now ${midi.bound})` : 'MIDI learn (pad adds a note at the playhead, knob = velocity)', icon: '♪', fg: midi.learning ? '#ff4d8f' : midi.bound ? '#ffc94d' : '#c6cbd8', run: () => { laneMidiLearn(i); close(); } });
  if (midi.bound) items.push({ name: `Unbind MIDI (${midi.bound})`, icon: '♪', fg: '#ffc94d', run: () => { laneMidiUnbind(i); close(); } });
  // the route menu where this one stood [0.42.0]
  items.push({ name: 'Make a route from this lane… (OSC, MIDI CC, MIDI NOTE, DMX)', icon: '↗', fg: '#7dd8ff',
    help: `Open the route menu for NOTE·${lane.name}: OSC, MIDI CC, MIDI NOTE — each note played for its own length — or DMX.`,
    run: () => { const src = sourceForKey('sn:' + i); close(); if (src) openRouteMenuAt(m.x, m.y, [src], 'SIGNAL NOTES'); } });
  if (count) {
    // the KEYFRAMES lane sent from this one before, if any: sending again replaces its keys
    const sent = E.kfTracks.find((t) => t.fromNotes === lane.name);
    items.push({ name: sent ? `Update KEYFRAMES lane “${sent.name}” (${count} note${count === 1 ? '' : 's'})` : `Send to KEYFRAMES (${count} note${count === 1 ? '' : 's'} → a lane of keys)`, icon: '⇢', fg: '#7dd8ff', run: () => { notesLanesToKeyframes([i]); close(); } });
  }
  if (count) items.push({ name: `Delete this song's ${count} note${count === 1 ? '' : 's'} here`, icon: '✕', fg: '#f36f7c', run: () => { clearLaneNotes(i); close(); } });
  if (E.lanes.length > 1) items.push({ name: 'Delete lane (every song)', icon: '✕', fg: '#f36f7c', run: () => { deleteLane(i); close(); } });
  const ws = wsSize();
  return (
    <>
      <div className="scrim" onClick={close} onContextMenu={(e) => { e.preventDefault(); close(); }} />
      <div className="menu ntmenu" style={{ left: Math.max(0, Math.min(m.x, ws.w - 262)), top: Math.max(0, Math.min(m.y, ws.h - (items.length + 1) * 28 - 16)), width: 254 }}>
        <div className="cap" style={{ color: lane.color }}>{lane.name.toUpperCase()} · {count} NOTE{count === 1 ? '' : 'S'} · signal.{i}{midi.bound ? ` · ${midi.bound}` : ''}{midiLearning === `lane:${i}` ? ' · LEARNING' : ''}</div>
        {items.map((it) => (
          <div key={it.name} className="item" style={{ color: it.fg }} onClick={it.run} {...(it.help ? { 'data-help-title': it.name, 'data-help': it.help } : {})}>
            <div className="ico">{it.icon}</div>{it.name}
          </div>
        ))}
      </div>
    </>
  );
}

const INTERP = MODE_UI.map(m => [m.mode, m.mode === 'smooth' ? 'Bezier' : m.label, m.glyph] as const);

/** Right-click menu on a shape-editor point: segment interpolation. */
export function InterpMenu() {
  const m = useApp((s) => s.edMenu);
  const setEdMenu = useApp((s) => s.setEdMenu);
  const selLane = useApp((s) => s.selLane);
  const snSel = useApp((s) => s.snSel);
  if (!m) return null;
  // (KEYFRAMES has its own right-click dialog, shell/KfMenus.tsx)
  const pts = editorPts(selLane, findNote(snSel));
  const ti = Math.max(0, Math.min(m.i, pts.length - 2));
  const cur = pts[ti] ? pts[ti][2] || 'linear' : 'linear';
  const close = () => setEdMenu(null);
  return (
    <>
      <div className="scrim" onClick={close} onContextMenu={(e) => { e.preventDefault(); close(); }} />
      <div className="menu ntmenu" style={{ left: m.x, top: m.y, width: 118 }}>
        <div className="cap">INTERPOLATION</div>
        {INTERP.map(([v, name, mark]) => (
          <div key={v} className="item" style={{ color: cur === v ? '#ff4d8f' : '#c6cbd8' }}
            onClick={() => {
              const p = pts[ti];
              // a pick that changes nothing is no edit; only a note's own baked curve is in an undo step (a lane's CURVE
              // LAB shape lives outside the history, an unbaked note's points are a throwaway default) — and a push sets
              // the song's redo aside, so an empty step would throw a Ctrl+Y away
              const note = selLane === 'NOTE' ? findNote(snSel) : undefined;
              const own = !!note && note.kf === pts;
              if (p && (p[2] || 'linear') !== v && (selLane !== 'NOTE' || own)) {
                if (own) pushUndo();
                p[2] = v; markDirty(); bumpNotes();
              }
              close();
            }}>
            <div className="ico" style={{ width: 10 }}>{mark}</div>{name}
          </div>
        ))}
      </div>
    </>
  );
}
