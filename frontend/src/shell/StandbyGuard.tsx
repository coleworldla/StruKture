/**
 * BACKUP STRUKTURE [0.43.0] — the read-only wrapper around each panel body and the SET LIST drawer (§2.11). Off a STANDBY
 * it is a `display: contents` box and changes nothing. On a STANDBY, in a `readonly` panel, it shows a one-line strip at
 * the top of the body and stops every edit gesture in the capture phase — pointer and mouse presses, clicks (a React
 * `onClick` included), double and aux clicks, the context menu, keys, typing, drags, drops, paste and cut — unless its
 * target is inside `[data-standby-ok]` (the view controls a panel marks). Wheel, hover and pointer moves pass (zoom,
 * scroll, hover help), and so do a middle-button pan, a press on a scroll bar and the keys standbyAllowsKey names.
 *
 * The element stays the same box in every role (only its handlers and the strip come and go), so a takeover never
 * remounts a panel. In SHOW CHECK (a `view` panel) a STANDBY runs only the fixes that bring a view forward and CONNECT to
 * Arena (X20): the others are marked unavailable with the STANDBY hover and their clicks stopped.
 */
import { useEffect, useRef, type ReactNode, type SyntheticEvent } from 'react';
import type { PanelKey } from '@/dock/tree';
import { backupHost, useBackup } from '@/engine/backupStore';
import { useShowCheck, type ShowFix, type ShowReport } from '@/engine/showCheckStore';
import { isStandbyView, panelPolicy, standbyAllowsKey, standbyFixAllowed, standbyStrip, standbyStripHelp, STANDBY_EDIT_LINE, STANDBY_RUNS_THERE } from '@/engine/standbyPolicy';
import { logRepeat } from '@/log/log';

/** This computer is a STANDBY (BACKUP on, not LIVE): re-renders only when that changes. */
export function useStandby(): boolean {
  return useBackup((s) => isStandbyView(s));
}

/** The LIVE computer as the UI names it: its computer name from the session, else "the LIVE computer". */
export function useLiveHost(): string {
  return useBackup((s) => backupHost(s, 'live'));
}

/** A press on the element's own scroll bar (outside its client box): the scroll bar's, never an edit. */
function onScrollBar(e: SyntheticEvent): boolean {
  const el = e.target;
  const ne = e.nativeEvent as MouseEvent;
  if (!(el instanceof HTMLElement) || typeof ne.clientX !== 'number' || !(el.clientWidth > 0 || el.clientHeight > 0)) return false;
  const r = el.getBoundingClientRect();
  return (el.scrollHeight > el.clientHeight && ne.clientX - r.left >= el.clientLeft + el.clientWidth)
    || (el.scrollWidth > el.clientWidth && ne.clientY - r.top >= el.clientTop + el.clientHeight);
}

/** What the guard lets through on a STANDBY: the view controls, a middle-button pan, a scroll bar, the allowed keys. */
function passes(e: SyntheticEvent): boolean {
  const t = e.target;
  if (t instanceof Element && t.closest('[data-standby-ok]')) return true;
  const ne = e.nativeEvent as Partial<MouseEvent & KeyboardEvent>;
  if (typeof ne.button === 'number' && ne.button === 1 && /^(pointer|mouse|aux)/.test(e.type)) return true;
  if ((e.type === 'pointerdown' || e.type === 'mousedown') && onScrollBar(e)) return true;
  if ((e.type === 'keydown' || e.type === 'keypress') && typeof ne.key === 'string' && standbyAllowsKey(ne as KeyboardEvent)) return true;
  return false;
}

// ---------- SHOW CHECK on a STANDBY (X20) ----------

/** A fix button's aria-label (`<LABEL> — <title>`, panels/ShowCheck.tsx) → its fix, read from the report shown. */
function fixesByLabel(report: ShowReport | null): Map<string, ShowFix> {
  const out = new Map<string, ShowFix>();
  if (!report) return out;
  const add = (fix: ShowFix | null | undefined, title: string) => { if (fix) out.set(`${fix.label} — ${title}`, fix); };
  for (const item of report.items) {
    add(item.fix, item.title);
    add(item.also, item.title);
    for (const s of item.subjects) add(s.fix, s.label);
  }
  for (const n of report.notChecked) add(n.fix, n.title);
  return out;
}

const FIX_BUTTONS = 'button.sc-btn, button.sc-subj';
/** the attributes a held fix button had before the STANDBY marked it, to put back when it is LIVE again */
const marked = new WeakMap<HTMLElement, { aria: string | null; help: string | null }>();

function heldFix(btn: HTMLElement, fixes: Map<string, ShowFix>): boolean {
  const fix = fixes.get(btn.getAttribute('aria-label') ?? '');
  return !!fix && !standbyFixAllowed(fix);
}

function unmark(btn: HTMLElement): void {
  const was = marked.get(btn);
  if (!was) return;
  marked.delete(btn);
  delete btn.dataset.standbyHeld;
  if (was.aria === null) btn.removeAttribute('aria-disabled'); else btn.setAttribute('aria-disabled', was.aria);
  if (was.help === null) btn.removeAttribute('data-help-disabled'); else btn.setAttribute('data-help-disabled', was.help);
}

/** Mark the fix buttons a STANDBY holds (and only those); what the panel itself set comes back when they are released. */
function markFixes(root: HTMLElement, on: boolean): void {
  const fixes = on ? fixesByLabel(useShowCheck.getState().report) : new Map<string, ShowFix>();
  root.querySelectorAll<HTMLElement>(FIX_BUTTONS).forEach((btn) => {
    if (!on || !heldFix(btn, fixes)) { unmark(btn); return; }
    const help = btn.getAttribute('data-help-disabled');
    // first marked, or the panel set its own state since (a fix that waits while playing): that is what comes back
    if (!marked.has(btn) || help !== STANDBY_RUNS_THERE) marked.set(btn, { aria: btn.getAttribute('aria-disabled'), help });
    btn.dataset.standbyHeld = '1';
    if (btn.getAttribute('aria-disabled') !== 'true') btn.setAttribute('aria-disabled', 'true');
    if (help !== STANDBY_RUNS_THERE) btn.setAttribute('data-help-disabled', STANDBY_RUNS_THERE);
  });
}

// ---------- the guard ----------

export function StandbyGuard({ panelKey, children }: { panelKey: PanelKey; children?: ReactNode }): ReactNode {
  const standby = useStandby();
  const role = useBackup((s) => s.role);
  const host = useLiveHost();
  const box = useRef<HTMLDivElement>(null);
  const guard = standby && panelPolicy(panelKey) === 'readonly';
  const fixes = standby && panelKey === 'showcheck';

  // SHOW CHECK's fix buttons: marked while this computer stands by, as the panel renders them
  useEffect(() => {
    const el = box.current;
    if (!el || !fixes) return;
    markFixes(el, true);
    const mo = new MutationObserver(() => markFixes(el, true));
    mo.observe(el, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-label', 'aria-disabled', 'data-help-disabled'] });
    const unsub = useShowCheck.subscribe((s, p) => { if (s.report !== p.report) markFixes(el, true); });
    return () => { mo.disconnect(); unsub(); markFixes(el, false); };
  }, [fixes]);

  const stop = (e: SyntheticEvent) => {
    if (passes(e)) return;
    e.preventDefault();
    e.stopPropagation();
    const k = e.nativeEvent as Partial<KeyboardEvent>;
    // one line a press, folded ×N while it repeats (a click is a pointerdown, a mousedown and a click: said once)
    if (e.type === 'pointerdown' || (e.type === 'keydown' && !k.repeat) || e.type === 'drop' || e.type === 'paste') logRepeat('info', 'backup', 'standby-edit', STANDBY_EDIT_LINE);
  };
  const stopFix = (e: SyntheticEvent) => {
    const btn = e.target instanceof Element ? e.target.closest<HTMLElement>(FIX_BUTTONS) : null;
    if (!btn || !heldFix(btn, fixesByLabel(useShowCheck.getState().report))) return;
    e.preventDefault();
    e.stopPropagation();
    logRepeat('info', 'backup', 'standby-fix', `${STANDBY_RUNS_THERE} Press it there; this computer follows.`);
  };
  const g = guard ? stop : undefined;
  return (
    <div ref={box} style={{ display: 'contents' }} data-standby={guard ? 'readonly' : undefined}
      onPointerDownCapture={g} onMouseDownCapture={g} onMouseUpCapture={g} onClickCapture={guard ? stop : fixes ? stopFix : undefined}
      onDoubleClickCapture={g} onAuxClickCapture={g} onContextMenuCapture={g} onKeyDownCapture={g} onKeyPressCapture={g}
      onBeforeInputCapture={g} onInputCapture={g} onChangeCapture={g} onDragStartCapture={g} onDropCapture={g} onPasteCapture={g} onCutCapture={g}>
      {guard && <div className="sbstrip" data-standby-ok="" data-help-title="STANDBY" data-help={standbyStripHelp(host)}>{standbyStrip(role, host)}</div>}
      {children}
    </div>
  );
}
