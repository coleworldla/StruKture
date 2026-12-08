/**
 * 0.24.0 — KEYBOARD SHORTCUTS lists every key the app answers to (useKeyboard.ts), the new KEYFRAMES keys included:
 * 1–5, Ctrl-↑ / Ctrl-↓, PASTE EASE, Z, Page Up / Page Down, the middle-drag pan, and redo — which 0.23.1 listed as
 * not available yet. The arrows name the GRID division, G names what SNAP switches. 0.25.0 adds the KEYFRAMES range's
 * rows (the band double-click, the ruler's Shift-drag, Shift+Page Up / Page Down, Esc, the range's clipboard keys),
 * and Z frames the range first. 0.58.0 adds FILLERS — a filler's row and PERFORM button, its MIDI button, and what the keys
 * do while a filler is the active entry — and EVERYWHERE's Space and Esc say what a FILLER and a MIDI learn change.
 */
import { describe, expect, it } from 'vitest';
import { SHORTCUT_GROUPS } from './KeyboardShortcutsDialog';

const group = (title: string) => SHORTCUT_GROUPS.find((g) => g.title === title)!;
const does = (title: string, keys: string) => group(title).rows.find(([k]) => k === keys)?.[1];

describe('the KEYBOARD SHORTCUTS table', () => {
  it('redo is there, and available', () => {
    const redo = does('EVERYWHERE', 'Ctrl-Shift-Z · Ctrl-Y');
    expect(redo).toMatch(/^Redo/);
    expect(redo).not.toMatch(/not available/i);
  });

  it('KEYFRAMES lists every key it answers to', () => {
    const keys = group('KEYFRAMES').rows.map(([k]) => k);
    expect(keys).toEqual(expect.arrayContaining([
      '1 – 5', 'Ctrl-↑ · Ctrl-↓', 'Z', 'Page Up · Page Down', 'Middle-drag', 'Ctrl-Shift-V · Ctrl-Alt-V', 'G', '← →', 'F', 'D',
    ]));
    expect(new Set(keys).size).toBe(keys.length);                      // no key listed twice in the group
  });

  it('each new row says what the key does', () => {
    expect(does('KEYFRAMES', '1 – 5')).toMatch(/Linear · Smooth · Stepped · Ease In · Ease Out/);
    expect(does('KEYFRAMES', '1 – 5')).toMatch(/cut is left alone/);
    expect(does('KEYFRAMES', 'Ctrl-↑ · Ctrl-↓')).toMatch(/0\.1 \(Shift 0\.25\).*one undo step per burst/);
    expect(does('KEYFRAMES', 'Ctrl-Shift-V · Ctrl-Alt-V')).toMatch(/^PASTE EASE.*Copy ease/);
    // (0.25.0: Z frames the KEYFRAMES range first — the pin moved from /^Frame the selection/ on purpose)
    expect(does('KEYFRAMES', 'Z')).toMatch(/^Frame the range first — else the selection, else the loop, else the section at the playhead, else the song$/);
    expect(does('KEYFRAMES', 'Page Up · Page Down')).toMatch(/paused: the playhead moves there; playing or chasing timecode: only the view/);
    expect(does('KEYFRAMES', 'Middle-drag')).toMatch(/^Pan the lanes/);
    expect(does('KEYFRAMES', '← →')).toBe('Nudge the selection by the GRID division with SNAP (Alt or SNAP off: 1/16 beat; Shift: 4 beats)');
    expect(does('KEYFRAMES', 'G')).toBe('SNAP on/off — the grid and the SNAP TO targets together');
  });

  it('0.25.0: the KEYFRAMES range rows — making one, its keys, Esc and Shift+Page Up / Page Down', () => {
    const keys = group('KEYFRAMES').rows.map(([k]) => k);
    expect(keys).toEqual(expect.arrayContaining([
      'Double-click a section in the band', 'Shift-drag on the ruler', 'Shift-Page Up · Shift-Page Down', 'Esc', 'Delete · Ctrl-X · Ctrl-C · Ctrl-V with a range',
    ]));
    expect(new Set(keys).size).toBe(keys.length);
    expect(does('KEYFRAMES', 'Double-click a section in the band')).toBe('Select it as a range (Shift: add to the range)');
    expect(does('KEYFRAMES', 'Shift-drag on the ruler')).toMatch(/^Paint a range.*\(Alt: off the bar\)$/);
    expect(does('KEYFRAMES', 'Shift-Page Up · Shift-Page Down')).toMatch(/^Range the previous \/ next section/);
    expect(does('KEYFRAMES', 'Esc')).toBe('Let go of the range, then the keys');
    expect(does('KEYFRAMES', 'Delete · Ctrl-X · Ctrl-C · Ctrl-V with a range')).toMatch(/^Clear · cut · copy · paste into the range/);
    expect(does('KEYFRAMES', 'Z')).toMatch(/^Frame the range first/);
    // the key rows without a range stay as they were: Ctrl-C / X / V on keys, Page Up / Page Down to a section
    expect(does('KEYFRAMES', 'Ctrl-C · Ctrl-X · Ctrl-V')).toBe('Copy · cut · paste keys at the playhead');
    expect(does('KEYFRAMES', 'Page Up · Page Down')).toMatch(/^Previous \/ next section/);
  });

  it('0.42.0: ROUTING — LIVE OVERRIDE on a live value, the route menu, and the GATE editor\'s Esc and Enter', () => {
    const g = group('ROUTING');
    expect(g.context).toBe('Click a ROUTING row\'s live value (IN → OUT); right-click works on the live values of the panels named.');
    expect(g.rows).toEqual([
      ['Double-click a live value', 'OVERRIDE — the route sends the OUT it shows; type or drag another; double-click again or ✕ RELEASE to release it'],
      ['Enter on a live value', 'OVERRIDE on / off, as a double-click'],
      ['Drag the meter while overridden', 'Change the OVERRIDE (a MIDI NOTE route sends it when you let go)'],
      ['Right-click a live value', 'Make an OSC, MIDI CC, MIDI NOTE or DMX route from its source — REALTIME, KEYFRAMES and SIGNAL NOTES lanes, ESSENTIA, DECK VIEWER, LIVE ANALYSIS, and ROUTING itself (with OVERRIDE)'],
      ['Esc · Enter in the GATE editor', 'CANCEL · APPLY when the GATE is valid'],
    ]);
    const keys = g.rows.map(([k]) => k);
    expect(new Set(keys).size).toBe(keys.length);                      // no key listed twice in the group
    // (D9: the override is OVERRIDE — never "pin" or "hold")
    for (const [k, d] of g.rows) expect(k + d).not.toMatch(/\b(pin|hold)/i);
  });

  it('0.58.0: FILLERS — a filler\'s row and PERFORM button, its MIDI button, and the keys while a filler is the active entry', () => {
    const g = group('FILLERS');
    expect(g.context).toBe('A FILLER\'s SET LIST row and PERFORM › FILLERS button — then what the keys do while a filler is the active entry: running, or stopped by PANIC.');
    const keys = g.rows.map(([k]) => k);
    expect(keys).toEqual([
      'Click a filler', 'Right-click a filler or PERFORM\'s ↩ SONG', 'Shift-right-click a filler or ↩ SONG', 'A learned pad or button', '↩ SONG', 'Drag a filler row',
      'Space · ▶', 'I · O · L', 'M', 'Click or drag to move the playhead', 'Page Up · Page Down', 'F · Ctrl-V · PASTE', 'PANIC',
    ]);
    expect(new Set(keys).size).toBe(keys.length);                      // no key listed twice in the group
    // the punt, and the click on the running filler that does nothing (SET LIST, SET TRACKER, PERFORM)
    expect(does('FILLERS', 'Click a filler')).toMatch(/^Start it now — the punt:.*SET LIST, SET TRACKER or PERFORM › FILLERS.*a click on the running filler does nothing$/);
    // MIDI learn: right-click learns, again (or Esc) cancels; shift-right-click unbinds, or learns with nothing bound
    expect(does('FILLERS', 'Right-click a filler or PERFORM\'s ↩ SONG')).toMatch(/^MIDI learn its button.*right-click again or Esc cancels$/);
    expect(does('FILLERS', 'Shift-right-click a filler or ↩ SONG')).toBe('Unbind its MIDI button (with nothing bound, a learn starts instead)');
    expect(does('FILLERS', 'A learned pad or button')).toMatch(/a note-on, or a CC as it rises through 64/);
    // the behaviour contract: PLAY, the loop points and M refused, the playhead's moves ignored — each with a LOG line
    for (const k of ['Space · ▶', 'I · O · L', 'M']) expect(does('FILLERS', k)).toMatch(/^Refused, with a LOG line — /);
    expect(does('FILLERS', 'Space · ▶')).toContain('stopped by PANIC: a click on the filler starts it again');
    expect(does('FILLERS', 'I · O · L')).toContain('a filler loops its own LOOP bars (its ⋯); loop points belong to songs');
    expect(does('FILLERS', 'M')).toBe('Refused, with a LOG line — a filler has no cues; CUE CALLER calls the songs\' cues');
    expect(does('FILLERS', 'Click or drag to move the playhead')).toMatch(/^Ignored, with a LOG line — a filler plays on the live beat and has no playhead to move \(.*PERFORM's CUE QUEUE\)$/);
    expect(does('FILLERS', 'Page Up · Page Down')).toMatch(/^KEYFRAMES while a filler runs: only the view/);
    expect(does('FILLERS', 'F · Ctrl-V · PASTE')).toMatch(/^Act at the running filler's place in its loop.*MOVE LIBRARY's PLAYHEAD$/);
    expect(does('FILLERS', 'PANIC')).toBe('Stops the running filler too; DECK SYNC FOLLOW then holds — it starts and brings back nothing until the deck plays another track, or you start a song or a filler');
    // after ROUTING, so the chord searches ("ctrl up", "cmd s") still find KEYFRAMES' and EVERYWHERE's rows first; and no
    // row of it answers the "paste ease" or "bend" searches the reference page's tests pin to one row
    const titles = SHORTCUT_GROUPS.map((x) => x.title);
    expect(titles.indexOf('FILLERS')).toBe(titles.indexOf('ROUTING') + 1);
    for (const [k, d] of g.rows) {
      const text = `${g.title} ${k} ${d}`.toLowerCase();
      expect([k, text.includes('paste') && text.includes('ease')]).toEqual([k, false]);
      expect([k, text.includes('bend')]).toEqual([k, false]);
    }
  });

  it('0.58.0: EVERYWHERE — Space says PLAY is refused while a FILLER is the active entry; Esc cancels a MIDI learn first', () => {
    expect(does('EVERYWHERE', 'Space')).toBe('Play / pause — refused while a FILLER is the active entry: it has no song to play');
    expect(does('EVERYWHERE', 'Esc')).toMatch(/^Cancel a MIDI learn first, then close a dialog or menu, then clear the selection/);
    expect(does('EVERYWHERE', 'Esc')).toMatch(/then close SET LIST$/);
  });

  it('prose: em dashes and › in the rows, never a double hyphen', () => {
    for (const g of SHORTCUT_GROUPS) for (const [k, d] of g.rows) {
      expect(k + d).not.toMatch(/--/);
    }
    expect(does('KEYFRAMES', 'Ctrl-Shift-V · Ctrl-Alt-V')).toMatch(/›/);
  });
});
