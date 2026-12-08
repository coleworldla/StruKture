/**
 * KEYBOARD SHORTCUTS — HELP, F1 and the native Edit / Help menus. Read-only: the keys
 * the app answers to, as useKeyboard.ts handles them, and the gestures of ROUTING and the FILLERS. It sits on the
 * app's dialog scrim (.st-scrim), so the KEYFRAMES shortcuts stay off the lanes behind it while it is open.
 * Esc or a click outside closes it; the Esc goes to it alone, not to a selection behind it.
 */
import { useEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import './keyboardShortcuts.css';

export const useShortcutsDialog = create<{ open: boolean }>(() => ({ open: false }));
export function openShortcuts(): void { useShortcutsDialog.setState({ open: true }); }
export function closeShortcuts(): void { useShortcutsDialog.setState({ open: false }); }

type Row = [keys: string, does: string];
export const SHORTCUT_GROUPS: { title: string; context: string; rows: Row[] }[] = [
  { title: 'EVERYWHERE', context: 'Transport and project commands. Editing keys act on the current editor; text fields keep their own typing.', rows: [
    ['F1', 'Open this searchable keyboard shortcut reference — finish an open dialog or pointer gesture first'],
    ['Space', 'Play / pause — refused while a FILLER is the active entry: it has no song to play'],
    ['I · O · L', 'Loop in · loop out (while playing, where you heard it) · loop on/off'],
    ['M', 'Cue at the playhead — while playing, where you heard it'],
    ['1 … 9 · 0', 'CUE LANES in front: a cue on that lane (VIDEO, LIGHTING … then your own types), where you heard it'],
    ['[ · ]', 'Previous / next lyric word'],
    ['{ · }', 'Previous / next lyric line'],
    ['Delete / Backspace', 'Delete the selected keys or notes'],
    ['Esc', 'Cancel a MIDI learn first, then close a dialog or menu, then clear the selection, then show every lane again, then close SET LIST'],
    ['Ctrl-Z', "Undo — the active song's last step; the keys it touched come back selected"],
    ['Ctrl-Shift-Z · Ctrl-Y', 'Redo — the step you undid, while nothing in the song has changed since'],
    ['Ctrl-S · Ctrl-Shift-S', 'Save · save as'],
    ['Ctrl-O · Ctrl-N', 'Open · new project'],
    ['Ctrl-+ · Ctrl-− · Ctrl-0', 'UI scale up · down · reset'],
    ['Scroll · Shift-scroll', 'Zoom · pan in the grids and timelines'],
  ] },
  { title: 'SIGNAL NOTES', context: 'Click in SIGNAL NOTES to make it the active editor.', rows: [
    ['G', 'Magnet on/off'],
    ['Ctrl-A', 'Select every note'],
    ['Ctrl-C · Ctrl-V', 'Copy the selected notes · paste them at the playhead'],
    ['Shift-drag', 'Marquee select'],
    ['Alt while dragging a note', 'Bypass the magnet for that drag'],
  ] },
  { title: 'KEYFRAMES', context: 'Click in KEYFRAMES to activate these shortcuts. Select keys before nudging or changing their shapes.', rows: [
    ['F', 'Key at the playhead on the selected lane — from another panel only a lane you picked in KEYFRAMES; with KEYFRAMES in front and none picked, the first lane'],
    ['Ctrl-C · Ctrl-X · Ctrl-V', 'Copy · cut · paste keys at the playhead'],
    ['Ctrl-A · Ctrl-Shift-A', 'Every key of the selected lane · of every lane on screen'],
    ['← →', 'Nudge the selection by the GRID division with SNAP (Alt or SNAP off: 1/16 beat; Shift: 4 beats)'],
    ['↑ ↓', 'Nudge values by 0.01 (Shift 0.1)'],
    ['1 – 5', "Interpolation of the selected keys' segments: Linear · Smooth · Stepped · Ease In · Ease Out (a cut is left alone)"],
    ['Ctrl-↑ · Ctrl-↓', 'Bend the selected segments up / down by 0.1 (Shift 0.25) — one undo step per burst'],
    ['Ctrl-Shift-V · Ctrl-Alt-V', "PASTE EASE onto the selected keys' segments (right-click a segment › Copy ease first)"],
    ['Z', 'Frame the range first — else the selection, else the loop, else the section at the playhead, else the song'],
    ['Page Up · Page Down', 'Previous / next section — paused: the playhead moves there; playing or chasing timecode: only the view'],
    ['Shift-Page Up · Shift-Page Down', 'Range the previous / next section — the playhead or the view moves as Page Up / Page Down move it'],
    ['Double-click a section in the band', 'Select it as a range (Shift: add to the range)'],
    ['Shift-drag on the ruler', 'Paint a range — on the bar with SNAP (Alt: off the bar)'],
    ['Delete · Ctrl-X · Ctrl-C · Ctrl-V with a range', 'Clear · cut · copy · paste into the range, across its lanes — a range and a key selection never exist together'],
    ['Esc', 'Let go of the range, then the keys'],
    ['Middle-drag', 'Pan the lanes (Shift-scroll and the scroll bar too)'],
    ['G', 'SNAP on/off — the grid and the SNAP TO targets together'],
    ['D', 'DRAW pencil on/off'],
    ['Shift-drag', 'Marquee select'],
    ['Alt-click', 'Delete a key'],
  ] },
  { title: 'EASE PAD', context: 'Focus the pad in the KEY dialog or KEYFRAMES inspector. These arrows change slopes, not key positions.', rows: [
    ['← → · ↑ ↓', 'Change the start slope S0 · end slope S1 by 0.05 (Shift: 0.25) — one undo step per burst'],
    ['Home · End', 'Set both slopes to Linear (1, 1) · Smooth (0, 0)'],
    ['Alt while dragging the pad', 'Bypass the named-shape magnets'],
  ] },
  { title: 'GENERATOR', context: 'These keys work in the generator gallery search field.', rows: [
    ['↑ ← · ↓ →', 'Highlight the previous · next generator in the search results'],
    ['Enter', 'Pick the highlighted generator'],
    ['Esc', 'Clear the search first; with no search, leave the field and return to the current generator'],
  ] },
  // LIVE OVERRIDE and BEAT GATES [0.42.0]
  { title: 'ROUTING', context: 'Click a ROUTING row\'s live value (IN → OUT); right-click works on the live values of the panels named.', rows: [
    ['Double-click a live value', 'OVERRIDE — the route sends the OUT it shows; type or drag another; double-click again or ✕ RELEASE to release it'],
    ['Enter on a live value', 'OVERRIDE on / off, as a double-click'],
    ['Drag the meter while overridden', 'Change the OVERRIDE (a MIDI NOTE route sends it when you let go)'],
    ['Right-click a live value', 'Make an OSC, MIDI CC, MIDI NOTE or DMX route from its source — REALTIME, KEYFRAMES and SIGNAL NOTES lanes, ESSENTIA, DECK VIEWER, LIVE ANALYSIS, and ROUTING itself (with OVERRIDE)'],
    ['Esc · Enter in the GATE editor', 'CANCEL · APPLY when the GATE is valid'],
  ] },
  // FILLER slots [0.58.0]: a filler's row and button, its learned MIDI button, and what the keys do while a filler is the
  // active entry (after ROUTING: the chord searches read the first rows, and no row here answers "paste ease" or "bend")
  { title: 'FILLERS', context: 'A FILLER\'s SET LIST row and PERFORM › FILLERS button — then what the keys do while a filler is the active entry: running, or stopped by PANIC.', rows: [
    ['Click a filler', 'Start it now — the punt: the song stops, the filler\'s routes and loops send on the live beat (SET LIST, SET TRACKER or PERFORM › FILLERS); a click on the running filler does nothing'],
    ['Right-click a filler or PERFORM\'s ↩ SONG', 'MIDI learn its button — the next note or CC you send is bound; right-click again or Esc cancels'],
    ['Shift-right-click a filler or ↩ SONG', 'Unbind its MIDI button (with nothing bound, a learn starts instead)'],
    ['A learned pad or button', 'Start that filler — a note-on, or a CC as it rises through 64; the button learned on ↩ SONG goes back to the song'],
    ['↩ SONG', 'Back to the song that was playing before the filler, else the set list\'s first song (PERFORM › FILLERS, the filler\'s ⋯)'],
    ['Drag a filler row', 'Move it in the running order, as a song\'s row — it lands above the row you drop it on'],
    ['Space · ▶', 'Refused, with a LOG line — a filler has no song to play: pick a song in SET LIST (stopped by PANIC: a click on the filler starts it again)'],
    ['I · O · L', 'Refused, with a LOG line — a filler loops its own LOOP bars (its ⋯); loop points belong to songs (the transport\'s ↻ LOOP too)'],
    ['M', 'Refused, with a LOG line — a filler has no cues; CUE CALLER calls the songs\' cues'],
    ['Click or drag to move the playhead', 'Ignored, with a LOG line — a filler plays on the live beat and has no playhead to move (KEYFRAMES\' band, ruler and lanes, SIGNAL NOTES, the transport\'s mini waveform, PERFORM\'s CUE QUEUE)'],
    ['Page Up · Page Down', 'KEYFRAMES while a filler runs: only the view goes to the previous / next section, as while playing; with Shift that section becomes the range, and again only the view moves'],
    ['F · Ctrl-V · PASTE', 'Act at the running filler\'s place in its loop — and so do KEYFRAMES\' right-click "at the playhead" items and MOVE LIBRARY\'s PLAYHEAD'],
    ['PANIC', 'Stops the running filler too; DECK SYNC FOLLOW then holds — it starts and brings back nothing until the deck plays another track, or you start a song or a filler'],
  ] },
];

/** Match familiar spellings as well as the symbols printed in the reference. */
function searchable(text: string): string {
  return text.toLowerCase().replace(/command|cmd|⌘/g, 'ctrl').replace(/control/g, 'ctrl')
    .replace(/arrowleft|←/g, ' left ').replace(/arrowright|→/g, ' right ')
    .replace(/arrowup|↑/g, ' up ').replace(/arrowdown|↓/g, ' down ')
    .replace(/escape/g, 'esc').replace(/[+·−–—-]/g, ' ').replace(/\s+/g, ' ').trim();
}

export function KeyboardShortcutsDialog() {
  const open = useShortcutsDialog((s) => s.open);
  const modal = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState(''), [category, setCategory] = useState('ALL');
  useEffect(() => {
    if (!open) return;
    // the keyboard comes into the dialog while it is up (the start screen's name field has it at launch: an Enter there
    // made a project behind the dialog) and goes back where it was when it closes
    const was = document.activeElement as HTMLElement | null;
    setQuery(''); setCategory('ALL'); search.current?.focus();
    // capture, and stopped there: this Esc closes the dialog and nothing else (not a key selection or EXPAND behind it)
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeShortcuts(); return; }
      if (e.key !== 'Tab') return;
      const stops = [...(modal.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled)') ?? [])];
      const first = stops[0], last = stops.at(-1);
      if (!modal.current?.contains(document.activeElement)) { e.preventDefault(); (e.shiftKey ? last : first)?.focus(); }
      else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => { window.removeEventListener('keydown', onKey, true); if (was?.isConnected) was.focus(); };
  }, [open]);
  useEffect(() => { if (results.current) results.current.scrollTop = 0; }, [query, category]);
  if (!open) return null;
  const terms = searchable(query).split(' ').filter(Boolean);
  // A chord such as Ctrl+Up searches the keys themselves, not incidental prose like "scale up".
  const chord = terms.some((t) => ['ctrl', 'shift', 'alt'].includes(t))
    && terms.every((t) => t.length === 1 || ['ctrl', 'shift', 'alt', 'left', 'right', 'up', 'down', 'enter', 'esc', 'space', 'delete', 'backspace', 'home', 'end', 'page'].includes(t));
  const groups = SHORTCUT_GROUPS.filter((g) => category === 'ALL' || g.title === category).map((g) => ({ ...g,
    rows: g.rows.filter(([keys, does]) => { const text = searchable(chord ? keys : `${g.title} ${keys} ${does}`); return terms.every((t) => chord || t.length === 1 ? text.split(/\W+/).includes(t) : text.includes(t)); }),
  })).filter((g) => g.rows.length);
  const count = groups.reduce((sum, g) => sum + g.rows.length, 0);
  return (
    <div className="st-scrim about-scrim ks-scrim" onClick={closeShortcuts}>
      <div ref={modal} tabIndex={-1} className="about-modal ks-modal" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
        <header className="ks-header"><div><div className="about-name">KEYBOARD SHORTCUTS</div><p className="ks-note">Find a key, command or editor.</p></div><button type="button" className="ks-close" aria-label="Close keyboard shortcuts" title="Close keyboard shortcuts and return to your work (Esc)" onClick={closeShortcuts}>✕</button></header>
        <div className="ks-tools">
          <div className="ks-search-row"><input ref={search} type="search" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search keyboard shortcuts" placeholder="Search shortcuts — e.g. paste, loop, Ctrl+S" spellCheck={false} title="Search shortcut keys, commands or editor names" />{query && <button type="button" className="ks-clear" title="Clear the shortcut search" onClick={() => { setQuery(''); search.current?.focus(); }}>CLEAR</button>}</div>
          <div className="ks-categories" role="group" aria-label="Shortcut categories">{['ALL', ...SHORTCUT_GROUPS.map((g) => g.title)].map((title) => <button type="button" key={title} aria-pressed={category === title} title={title === 'ALL' ? 'Show shortcuts for every editor' : `Show ${title.toLowerCase()} shortcuts`} onClick={() => setCategory(title)}>{title}</button>)}</div>
          <div className="ks-count" role="status">{count} shortcut{count === 1 ? '' : 's'}{query && ' found'}</div>
        </div>
        <div ref={results} className="ks-results">
        {groups.map((g) => (
          <section className="ks-group" key={g.title} aria-label={`${g.title} shortcuts`}>
            <h2 className="ks-title">{g.title}</h2><p className="ks-context">{g.context}</p>
            {g.rows.map(([keys, does]) => (
              <div className="ks-row" key={g.title + keys}><kbd className="ks-keys">{keys}</kbd><span className="ks-does">{does}</span></div>
            ))}
          </section>
        ))}
        {!count && <div className="ks-empty"><b>No shortcuts found</b><p>Try a command such as “copy” or select ALL categories.</p><button type="button" className="ks-clear" title="Clear the search and show every shortcut category" onClick={() => { setQuery(''); setCategory('ALL'); search.current?.focus(); }}>SHOW ALL SHORTCUTS</button></div>}
        </div>
        <footer className="ks-footer">Ctrl also accepts Cmd for project and standard edit commands. Bend and Paste Ease use Ctrl. <span>Esc closes this page.</span></footer>
      </div>
    </div>
  );
}
