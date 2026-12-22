import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { E } from '@/engine/state';
import { addCue, clearCueNote, cueColor, cueList, cueOriginHelp, cueRefusedForFiller, cueTint, deleteCue, deptName, allDepts, exportCueCsv, filterCues, generateCues, useCueNote, useCues } from '@/engine/cues';
import { AdoptCuesButton } from './CueSheetAdopt';
import { ReaperCueButtons } from './CueSheetReaper';
import { now, seekTo } from '@/engine/clock';
import { FOLLOW_RESUME_MS, followTopIndex, nextCueIndex } from '@/engine/cueFollow';
import { setCueFollow, usePrefs } from '@/persist/prefs';
import { handTimedPos } from '@/engine/handTimed';
import { registerFrameHook, registerRef } from '@/engine/tick';
import { useCommitFrame } from '@/shell/commitFrame';
import { useMidi } from '@/engine/midi';
import { useApp } from '@/store/app';
import { useSettings } from '@/settings/settings';
import { fmt, smpte } from '@/time/smpte';

export function CueSheetCaption() {
  useCues((s) => s.rev);
  const ready = useApp((s) => s.ready);
  return <>{ready && E.A ? `${E.cues.length} cues · M = mark at playhead · dbl-click ruler = add` : ''}</>;
}

export function CueSheetExtras() {
  const openCueCard = useApp((s) => s.openCueCard);
  const ready = useApp((s) => s.ready);
  const dept = useApp((s) => s.cueFilter);
  const query = useApp((s) => s.cueQuery);
  useCues((s) => s.rev);
  const rows = ready ? filterCues(cueList(), dept, query) : [];
  const filtered = Boolean(dept || query.trim());
  // the position stamped when the button went down: onClick fires after the pointerup, so its own stamp landed the cue late
  // by however long the button was held
  const pressedAt = useRef<number | null>(null);
  return (
    <>
      {/* while playing, the cue lands where it was HEARD when the button went down (as M), not the render position ahead of it */}
      <div className="cbtn pink" data-help-shortcut="M"
        data-help="Add a GENERAL cue, numbered “Cue N”, where the playhead was heard when the button went down, and open its card to name it, pick a department and add notes."
        onPointerDown={(e) => { if (e.button === 0) pressedAt.current = handTimedPos(e.timeStamp); }}
        onClick={(e) => { const t = pressedAt.current ?? handTimedPos(e.timeStamp); pressedAt.current = null; if (cueRefusedForFiller()) return; const c = addCue(t); openCueCard(c.id); }}>+ MARK</div>
      <div className="cbtn cyan" data-help="Replace the generated cues with new ones from the analysis — VIDEO at 0:00, LIGHTING at every section, PYRO at the highest-energy section, an AUDIO outro fade 8 bars before the end. Cues you placed stay; one undo step." onClick={() => generateCues()}>GENERATE</div>
      {/* ADOPT CUES and the REAPER round trip [0.40.0]: each its own component, so this bar never re-renders on a DECK SYNC poll */}
      <AdoptCuesButton />
      <ReaperCueButtons />
      <div className="cbtn" data-help-title="To grandMA3" data-help="Write the show's cues as a grandMA3 plugin (an .xml and a .lua, side by side). Run on the desk, it builds one sequence a cue type that has cues — SK LIGHTING, SK PYRO … — with every cue of the show in order as an empty cue named with its song and its timecode, ready to program into. It takes the first free block of sequence numbers from 901, says which, and asks before it builds; it places no timecode events. Made from the plugin examples grandMA3 onPC 2.5.1 ships, and not yet run on a console: try it in a copy of the show first." onClick={() => { void import('@/engine/grandma3').then((m) => m.exportGrandMa3()); }}>TO GRANDMA3</div>
      <div className="cbtn" data-help-title="Paperwork" data-help="The show on paper: the set list, every song's cue sheet, and one cue sheet a cue type across the whole show (LIGHTING's cues, PYRO's cues …) as one .html page. Open it in a browser and print it — to paper, or Save as PDF; each sheet starts a page. Songs that were never loaded in this session list no cues." onClick={() => { void import('@/engine/paperwork').then((m) => m.exportPaperwork()); }}>PAPERWORK</div>
      <button className="cbtn" disabled={!rows.length} title="Export the cues currently shown, preserving their show numbers" onClick={() => void exportCueCsv(rows, filtered)}>{filtered ? 'CSV FILTERED' : 'CSV'}</button>
    </>
  );
}

/**
 * Each row's progress bar and state, handed to the frame loop by one ref callback per key, made once: an inline
 * `(el) => registerRef(…)` is a new function every render, so React detaches (null) and re-attaches every row's pair, and
 * every registerRef marks every canvas of the app dirty — each keystroke in the search repainted the whole app (~2 s with a
 * 200k-key KEYFRAMES lane on screen). A stable callback is called only when its row mounts (el) or unmounts (null). Kept per
 * cue id for the session (a few bytes a cue): dropping one on unmount would hand a row that comes back a new callback.
 */
/** the last ADOPT CUES / REAPER import note for this song [0.40.0]; the LOG keeps it */
function CueNoteLine({ songId }: { songId: string }) {
  const n = useCueNote((s) => s.note);
  if (!n || !songId || n.songId !== songId) return null;
  return (
    <div className={`cs-note${n.warn ? ' warn' : ''}`} role="status">
      <span>{n.text}{n.lines.map((l) => <span key={l} className="cs-note-line">{l}</span>)}</span>
      <span className="cs-note-x" data-help-title="Hide note" data-help="Hide this line. The LOG keeps it." onClick={clearCueNote}>✕</span>
    </div>
  );
}

const cueRefs = new Map<string, (el: HTMLElement | null) => void>();
function cueRef(key: `cuep_${string}` | `cues_${string}`): (el: HTMLElement | null) => void {
  let fn = cueRefs.get(key);
  if (!fn) { fn = (el) => registerRef(key, el); cueRefs.set(key, fn); }
  return fn;
}

/** the keys that scroll a list by hand: they pause FOLLOW like the wheel does */
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

/**
 * FOLLOW [0.61.4] (Cole, 2026-11-22: "during the show I'm doing like 20 things and can't scroll down to find the next
 * cue"): the list keeps the NEXT cue in view — the second row, with the cue that just went above it — while the song plays
 * and after any jump, and marks it NEXT (`data-next`). The frame loop does it straight on the DOM (no render a frame): the
 * mark moves when NEXT changes, the list scrolls when the top row (or the rows shown) changes. A hand scroll in the list —
 * the wheel, a touch, the scrollbar, the scroll keys — pauses it; it picks up again FOLLOW_RESUME_MS after the last touch,
 * or on a click. On by default, kept on this computer.
 */
function useCueFollow(rows: readonly { id: string; t: number }[]) {
  const follow = usePrefs((p) => p.cueFollow);
  const [paused, setPaused] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const shown = useRef({ ids: [] as string[], times: [] as number[] });
  shown.current = { ids: rows.map((c) => c.id), times: rows.map((c) => c.t) };
  const fs = useRef({ on: follow, paused: false, timer: 0, lastKey: '', smooth: false, markId: null as string | null, markEl: null as HTMLElement | null });
  fs.current.on = follow;
  const hookKey = `cue-follow${useId()}`;
  const resume = useCallback(() => { const f = fs.current; window.clearTimeout(f.timer); f.paused = false; f.lastKey = ''; setPaused(false); }, []);
  useEffect(() => { if (follow) fs.current.lastKey = ''; }, [follow]);
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const f = fs.current;
    const rowOf = (id: string | null): HTMLElement | null => {
      if (!id) return null;
      for (const el of Array.from(list.querySelectorAll<HTMLElement>('[data-cue]'))) if (el.dataset.cue === id) return el;
      return null;
    };
    const hand = (e: Event) => {
      if (e.type === 'pointerdown' && e.target !== list) return;     // a row's click jumps there; the scrollbar is the list itself
      if (e.type === 'keydown' && !SCROLL_KEYS.has((e as KeyboardEvent).key)) return;
      if (!f.on) return;
      f.paused = true;
      setPaused(true);
      window.clearTimeout(f.timer);
      f.timer = window.setTimeout(resume, FOLLOW_RESUME_MS);
    };
    const types = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
    for (const type of types) list.addEventListener(type, hand, { passive: true });
    // the height is told, not asked for: reading it in the frame loop lays the page out a second time every frame
    let height = list.clientHeight;
    const sized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => { height = list.clientHeight; });
    sized?.observe(list);
    registerFrameHook(hookKey, () => {
      const { ids, times } = shown.current;
      const t = now();
      const ni = nextCueIndex(times, t);
      const nextId = ni >= 0 ? ids[ni] : null;
      if (nextId !== f.markId || (f.markEl && !f.markEl.isConnected)) {
        if (f.markEl) delete f.markEl.dataset.next;
        f.markEl = rowOf(nextId);
        if (f.markEl) f.markEl.dataset.next = '';
        f.markId = nextId;
      }
      if (!f.on || f.paused) return;
      const ti = followTopIndex(times, t);
      // (the list's height too: a panel made smaller or taller scrolls again — a scroll asked while every row fitted moved nothing)
      const key = `${ti >= 0 ? ids[ti] : ''}|${ids.length}|${ids[0] ?? ''}|${sized ? height : list.clientHeight}`;
      if (key === f.lastKey) return;
      const row = ti >= 0 ? rowOf(ids[ti]) : null;
      if (ti >= 0 && !row) return;                                       // not on the page yet: the next frame
      f.lastKey = key;
      if (!row) return;
      const top = Math.max(0, row.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop);
      if (typeof list.scrollTo === 'function') list.scrollTo({ top, behavior: f.smooth ? 'smooth' : 'auto' }); else list.scrollTop = top;
      f.smooth = true;
    });
    return () => {
      for (const type of types) list.removeEventListener(type, hand);
      registerFrameHook(hookKey, null);
      sized?.disconnect();
      window.clearTimeout(f.timer);
      if (f.markEl) delete f.markEl.dataset.next;
      f.markEl = null; f.markId = null; f.lastKey = ''; f.smooth = false;
    };
  }, [hookKey, resume]);
  const button = (
    <button className={`cbtn cs-follow${follow ? (paused ? ' paused' : ' cyan') : ''}`} aria-pressed={follow}
      onClick={() => { if (follow && !paused) setCueFollow(false); else { resume(); setCueFollow(true); } }}
      data-help-title={follow && paused ? 'FOLLOW — paused' : 'FOLLOW'}
      data-help={follow && paused
        ? `You scrolled the list, so FOLLOW waits — it picks up again ${FOLLOW_RESUME_MS / 1000} s after you stop. Click to pick up now.`
        : follow
          ? 'On: the list keeps the NEXT cue in view while the song plays and after any jump — the second row, with the cue that just went above it. Scroll the list yourself and it waits until you stop. Click to turn it off. Kept on this computer.'
          : 'Off: the list stays where you scroll it. Click to keep the NEXT cue in view while the song plays. Kept on this computer.'}>
      {follow && paused ? 'PAUSED' : 'FOLLOW'}
    </button>
  );
  return { listRef, button };
}

export function CueSheetPanel() {
  const rev = useCues((s) => s.rev);
  const ready = useApp((s) => s.ready);
  const cueFilter = useApp((s) => s.cueFilter);
  const setCueFilter = useApp((s) => s.setCueFilter);
  const query = useApp((s) => s.cueQuery);
  const setQuery = useApp((s) => s.setCueQuery);
  const openCueCard = useApp((s) => s.openCueCard);
  const fps = useSettings((s) => s.set.fps);
  // the show's own cue types [0.59.0]: their chips come and go with them
  const cueTypes = useSettings((s) => s.set.cueTypes);
  const song = useApp((s) => s.songs[s.activeSong]);
  const list = ready ? cueList() : [];
  const rows = filterCues(list, cueFilter, query);
  // Every commit of this panel used to give the whole app a frame (every row handed over again), and other drawers may have
  // relied on it — a cue edit, the workspace re-rendering it. So a commit still asks for it, but for those whose only news
  // is the search text, the department chip or the drop hint of a panel being dragged over the workspace: the first two
  // are read by this panel alone (CUE SHEET's rows and CSV; no drawer, no seek), the third by the workspace's overlay DOM
  // alone (a drop that docks or floats a panel changes the dock too: frame kept). A row the filter shows or hides still
  // registers or unregisters its pair, and that gives its frame as before. A commit the App re-rendered re-renders the
  // transport bar too, which gives that frame itself. dock / preset / MIDI status are the workspace's own inputs (no render added).
  const inputs = [rev, ready, fps, cueTypes, song, openCueCard, setCueFilter, setQuery, useApp((s) => s.dock), useApp((s) => s.preset), useMidi((s) => s.status)];
  // (useCommitFrame: such a commit gets its frame when the next tick finds the paused spectrum and LYRICS showing another
  // time than the playhead's — after a paused seek or scrub, which mark nothing dirty)
  useCommitFrame(inputs, [cueFilter, query, useApp((s) => s.dropHint)]);
  const follow = useCueFollow(rows);

  return (
    <>
      <div className="cs-search">
        <input type="search" aria-label="Search cues" placeholder="Search names, notes, departments…" value={query} onChange={(e) => setQuery(e.target.value)} />
        <span role="status">{rows.length} / {list.length}</span>
        {follow.button}
        {(query || cueFilter) && <button className="cbtn" data-help="Empty the search and drop the department filter, so every cue of this song shows again." onClick={() => { setQuery(''); setCueFilter(null); }}>CLEAR</button>}
      </div>
      <CueNoteLine songId={song?.id ?? ''} />
      <div className="cs-chips">
        <div className="cs-chip" title="every department" data-help-title="All departments"
          data-help={`Show the cues of every department — ${E.cues.length} in this song. The search box still narrows them.`} style={{ color: !cueFilter ? '#e8eaf0' : '#575d6d', background: !cueFilter ? '#e8eaf022' : 'transparent', borderColor: !cueFilter ? '#e8eaf066' : '#1c1f27' }}
          onClick={() => setCueFilter(null)}>
          ALL<span className="cs-chipn">{E.cues.length}</span>
        </div>
        {allDepts().map(([v, name, col]) => {
          const n = E.cues.filter((c) => c.dept === v).length;
          const on = cueFilter === v;
          return (
            <div key={v} className="cs-chip" style={{ color: on || !cueFilter ? '#e8eaf0' : '#575d6d', background: on ? col + '22' : 'transparent', borderColor: on ? col + '66' : '#1c1f27' }}
              data-help-title={`${name} cues`}
              data-help={on ? `Drop the ${name} filter and show every department again.` : `Show only ${name} cues — ${n} in this song. CSV then exports just the cues shown.`}
              onClick={() => setCueFilter(on ? null : v)}>
              <div className="cs-chipdot" style={{ background: col }} />{name}<span className="cs-chipn">{n}</span>
            </div>
          );
        })}
      </div>
      <div className="cs-head"><div>#</div><div>SMPTE</div><div>TIME</div><div>DEPT</div><div>CUE</div><div /></div>
      <div className="cs-list" ref={follow.listRef}>
        {rows.map((c) => {
          // the cue's own colour (rekordbox / REAPER, else its department's) for the row and its bar; the department label keeps the department's [0.40.0]
          const col = cueTint(c);
          const dcol = cueColor(c.dept);
          const sel = E.cueSel === c.id;
          return (
            <div key={c.id} className="cs-row" data-cue={c.id} style={{ background: sel ? '#171922' : 'transparent', borderLeftColor: sel ? col : 'transparent' }}
              data-help-title={`Cue ${String(c.num ?? 0).padStart(2, '0')} · ${c.name}`}
              data-help={`Move the playhead to ${fmt(c.t)} and open this cue’s card to edit its name, department, time and notes.${cueOriginHelp(c)}`}
              onClick={(e) => { seekTo(c.t); E.cueSel = c.id; openCueCard(c.id, e.clientX, e.clientY); }}>
              <div className="cs-num">{String(c.num ?? 0).padStart(2, '0')}</div>
              <div className="cs-tc">{smpte(c.t, fps, song?.tcOffset)}</div>
              <div className="cs-time">{fmt(c.t)}</div>
              <div className="cs-dept" style={{ color: dcol }}><div className="cs-chipdot" style={{ background: dcol }} />{deptName(c.dept)}</div>
              <div style={{ minWidth: 0 }}>
                <div className="cs-name">{c.name}</div>
                {c.notes && <div className="cs-notes">{c.notes}</div>}
                <div className="cs-prog">
                  <div className="cs-bar"><div ref={cueRef(`cuep_${c.id}`)} style={{ background: col }} /></div>
                  <div className="cs-state" ref={cueRef(`cues_${c.id}`)}>ARMED</div>
                </div>
              </div>
              <div className="cs-del" data-help-title="Delete cue" data-help={`Delete “${c.name}” from this song’s cues. Undo (Ctrl+Z) brings it back.`} onClick={(e) => { e.stopPropagation(); deleteCue(c.id); }}>✕</div>
            </div>
          );
        })}
        {ready && !E.cues.length && (
          <div className="cs-empty">No cues yet. Press <span style={{ color: '#e8eaf0' }}>M</span> to mark the playhead, double-click the Timeline ruler, or hit <span style={{ color: '#7dd8ff' }}>GENERATE</span> to seed cues from sections and energy peaks — or bring the DJ's rekordbox cues in with <span style={{ color: '#7dd8ff' }}>ADOPT CUES</span>, or a REAPER project's markers with <span style={{ color: '#7dd8ff' }}>FROM REAPER</span>.</div>
        )}
        {ready && list.length > 0 && !rows.length && <div className="cs-empty">No cues match. Change the search or clear the filters to show all cues.</div>}
      </div>
    </>
  );
}
