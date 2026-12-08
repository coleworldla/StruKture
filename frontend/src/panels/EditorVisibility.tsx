import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { setEditorVisibility, setKfPrefs, usePrefs, type EditorVisibilitySettings, type KfLayers, type TempoEditorName } from '@/persist/prefs';
import { markDirty } from '@/engine/tick';
import { refreshKeyframes } from '@/engine/keyframes';

const options: { key: keyof EditorVisibilitySettings; label: string }[] = [
  { key: 'grid', label: 'Beat grid' }, { key: 'tempo', label: 'BPM markers' }, { key: 'sections', label: 'Section markers' },
];
/** KEYFRAMES only: the music drawn under the lanes (prefs.kfLayers — each on until unticked). */
const layerOptions: { key: keyof KfLayers; label: string }[] = [
  { key: 'waveform', label: 'Waveform' }, { key: 'hits', label: 'Hits — kick · snare · hat' }, { key: 'cues', label: 'Cues' },
];
/** The view menu's CSS width (panels.css): its placement never assumes it narrower than it is drawn. */
const MENU_W = 210;
/** KEYFRAMES only [0.25.0]: VIEW ▾ EXPORT COST — the native-key chips on the lanes (prefs.kfCostChips, on until switched off). */
const EXPORT_COST_TITLE = 'native-key chips on lanes a LightAct export binds (≈ outlined: an estimate; solid: exact after PREVIEW EXPORT)';

/**
 * Where a popover opened from a button sits: below the button when its MEASURED height fits under it, else above it,
 * kept 8 px inside the window's top and 10 px inside its right edge — never placed on an assumed height, so a menu
 * that grew rows (VIEW ▾ in KEYFRAMES) or a footer low on the screen still opens fully on screen.
 */
export function placePopover(r: { left: number; top: number; bottom: number }, w: number, h: number): { left: number; top: number } {
  const vw = window.innerWidth, vh = window.innerHeight;
  const left = Math.max(8, Math.min(vw - w - 10, r.left));
  const top = r.bottom + 5 + h + 8 <= vh ? r.bottom + 5 : Math.max(8, r.top - 5 - h);
  return { left, top };
}

/**
 * While a footer popover is open, what closes it: a press outside it and its button, a window resize — and Esc, taken
 * on the document before anything else sees it (capture), so it closes the menu and does nothing else. A menu opened
 * with the pointer leaves the focus on the body (Space goes on playing), so its Esc reaches no handler of the menu's
 * own: without this it fell through to the window's Esc chain behind it and cleared the key selection, turned DRAW off,
 * closed EXPAND or dropped the SIGNAL NOTES selection, the menu left open. The focus goes back to the button only when
 * the keyboard is in the menu (opened from it, its first item focused): after the pointer it stays where it was.
 */
export function usePopoverDismiss(open: boolean, menu: RefObject<HTMLElement | null>, button: RefObject<HTMLElement | null>, close: (focus?: boolean) => void, held?: () => boolean): void {
  const closeRef = useRef(close);
  closeRef.current = close;
  const heldRef = useRef(held);
  heldRef.current = held;
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => { if (!menu.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) closeRef.current(); };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || heldRef.current?.()) return;
      e.preventDefault();
      e.stopPropagation();
      closeRef.current(!!menu.current?.contains(document.activeElement));
    };
    const resize = () => closeRef.current();
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', esc, true);
    window.addEventListener('resize', resize);
    return () => { document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', esc, true); window.removeEventListener('resize', resize); };
  }, [open, menu, button]);
}

/**
 * Portaled so the view menu remains usable inside narrow, docked panel toolbars. Opened with a pointer, the button lets
 * go of the focus (Space goes on playing); opened from the keyboard, the first checkbox takes it and Esc gives it back.
 * Esc closes it either way, and only it (usePopoverDismiss).
 */
export function EditorVisibility({ editor }: { editor: TempoEditorName }) {
  const settings = usePrefs((s) => s.editorVisibility[editor]);
  const layers = usePrefs((s) => s.kfLayers);
  const costChips = usePrefs((s) => s.kfCostChips);
  const label = editor === 'notes' ? 'Signal Notes' : 'Keyframes';
  const [anchor, setAnchor] = useState<{ left: number; top: number; bottom: number } | null>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null), menu = useRef<HTMLDivElement>(null);
  const byKeyboard = useRef(false), byPointer = useRef(false);
  const id = useId();
  const close = (focus = false) => { setAnchor(null); setPosition(null); if (focus) button.current?.focus(); };
  useLayoutEffect(() => {
    if (!anchor || !menu.current) return;
    const m = menu.current.getBoundingClientRect();
    setPosition(placePopover(anchor, Math.max(MENU_W, m.width), m.height));
  }, [anchor]);
  // from the keyboard, the first checkbox takes the focus once the placed menu is shown: it is drawn hidden until
  // measured, and Chromium / WebView2 will not focus an item of a hidden menu (keyed on the anchor, the focus came in
  // the frame before the menu was shown — and did nothing: the focus stayed on the button)
  useLayoutEffect(() => {
    if (position && byKeyboard.current) menu.current?.querySelector<HTMLInputElement>('input')?.focus();
  }, [position]);
  const open = !!anchor;
  usePopoverDismiss(open, menu, button, close);
  return <>
    <button ref={button} className="cbtn editor-view-button" aria-label={`${label} visibility`} aria-expanded={open} aria-controls={open ? id : undefined}
      title={editor === 'keyframes' ? 'Show or hide beat grid, BPM markers and sections — and the waveform, hits and cues under the lanes' : 'Show or hide beat grid, BPM markers and sections'}
      onPointerDown={(e) => e.stopPropagation()} onClick={(e) => {
        const pointer = e.detail > 0;
        if (pointer) e.currentTarget.blur();                            // (a pointer click leaves no footer control holding Space)
        if (open) { close(!pointer); return; }
        byKeyboard.current = !pointer; byPointer.current = pointer;
        const r = button.current!.getBoundingClientRect();
        setAnchor({ left: r.left, top: r.top, bottom: r.bottom });
      }} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') close(true); }}>VIEW ▾</button>
    {open && createPortal(<div ref={menu} id={id} className="editor-view-menu" role="group" aria-label={`${label} visibility options`} style={position ?? { left: 0, top: 0, visibility: 'hidden' }}
      onPointerDown={() => { byPointer.current = true; }}
      onBlur={(e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node) && !button.current?.contains(e.relatedTarget as Node)) close(); }}
      onKeyDown={(e) => { e.stopPropagation(); byPointer.current = false; }}>
      <strong>{label} visibility</strong>
      {options.map(({ key, label: text }) => <label key={key}><input type="checkbox" checked={settings[key]} onChange={(e) => { setEditorVisibility(editor, { [key]: e.target.checked }); markDirty(); if (byPointer.current) e.currentTarget.blur(); }} />{text}</label>)}
      {editor === 'keyframes' && layerOptions.map(({ key, label: text }) => <label key={key}><input type="checkbox" checked={layers[key]} onChange={(e) => {
        setKfPrefs({ kfLayers: { [key]: e.target.checked } });
        markDirty(); refreshKeyframes();                                // (the lanes move down or up with the strip: the list follows)
        if (byPointer.current) e.currentTarget.blur();
      }} />{text}</label>)}
      {/* EXPORT COST [0.25.0]: the lane list's chips, not the canvas — nothing under the lanes moves, the music strip keeps
          its layers (KfLayers) and height. A switch of its own (role checkbox), so the menu's ticks stay the guides' and
          the music's; remembered on this device with the other KEYFRAMES habits */}
      {editor === 'keyframes' && <button type="button" role="checkbox" aria-checked={costChips} className={`editor-view-toggle${costChips ? ' on' : ''}`} title={EXPORT_COST_TITLE}
        onClick={(e) => { setKfPrefs({ kfCostChips: !costChips }); if (byPointer.current) e.currentTarget.blur(); }}>
        <span className="editor-view-tick" aria-hidden="true">{costChips ? '✓' : ''}</span>EXPORT COST
      </button>}
      <p>Visibility only. Snapping still follows the BPM grid.{editor === 'keyframes' ? ' Waveform, hits and cues are drawn tempo-warped under the lanes.' : ''}</p>
    </div>, document.body)}
  </>;
}
