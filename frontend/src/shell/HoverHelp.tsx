import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { findHelpControl, hoverHelpPosition, resolveHoverHelp, type HoverHelpContent } from './hoverHelpContent';
import './hoverHelp.css';

export const HOVER_HELP_DELAY_MS = 450;
export const HOVER_HELP_LEAVE_MS = 180;
interface VisibleHelp { control: HTMLElement; help: HoverHelpContent }

/** Global, read-only UI help. It deliberately imports no stores or playback modules. */
export function HoverHelp() {
  const id = `hover-help-${useId().replace(/:/g, '')}`;
  const [visible, setVisible] = useState<VisibleHelp | null>(null);
  const [position, setPosition] = useState({ left: 10, top: 10 });
  const card = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!visible || !card.current) return;
    const viewport = window.visualViewport;
    setPosition(hoverHelpPosition(visible.control.getBoundingClientRect(), card.current.getBoundingClientRect(), {
      width: viewport?.width ?? window.innerWidth, height: viewport?.height ?? window.innerHeight,
      left: viewport?.offsetLeft, top: viewport?.offsetTop,
    }));
  }, [visible]);

  useEffect(() => {
    let alive = true, held = false, htmlDrag = false;
    let candidate: HTMLElement | null = null, origin: Element | null = null;
    let pointer: HTMLElement | null = null, focus: HTMLElement | null = null, insideCard = false;
    let focusScrollPending: HTMLElement | null = null;
    let blocked: HTMLElement | null = null, shown: HTMLElement | null = null;
    let showTimer: ReturnType<typeof setTimeout> | undefined, leaveTimer: ReturnType<typeof setTimeout> | undefined;
    let restore: (() => void) | undefined, refresh: (() => void) | undefined;
    const dragHeld = () => held || htmlDrag || document.body.classList.contains('cd-dragging') || !!document.querySelector('[data-ui-dragging="true"]');
    const clearShow = () => { clearTimeout(showTimer); showTimer = undefined; };
    const clearLeave = () => { clearTimeout(leaveTimer); leaveTimer = undefined; };
    const hide = () => {
      clearShow(); clearLeave(); restore?.(); restore = undefined; refresh = undefined; shown = null;
      if (alive) setVisible(null);
    };
    const show = (control: HTMLElement, target: Element) => {
      if (!alive || dragHeld() || blocked === control || !control.isConnected || control.closest('[hidden],[inert],[aria-hidden="true"]')) return;
      const style = getComputedStyle(control);
      if (style.display === 'none' || style.visibility === 'hidden') return;
      const help = resolveHoverHelp(control, target);
      if (!help) return;
      if (focusScrollPending === control) focusScrollPending = null;
      restore?.(); shown = control;
      const titles = new Map<Element, string | null>();
      const suppress = (el: Element) => {
        if (!titles.has(el)) titles.set(el, el.getAttribute('title'));
        if (el.getAttribute('title') !== '') el.setAttribute('title', '');
      };
      suppress(control); // an empty title also blocks inherited native titles
      control.querySelectorAll('[title]').forEach(suppress);
      const describedBy = (control.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
      control.setAttribute('aria-describedby', [...new Set([...describedBy, id])].join(' '));
      refresh = () => {
        const next = resolveHoverHelp(control, origin && control.contains(origin) ? origin : control, titles);
        if (!next) hide();
        else if (alive) setVisible(old => old?.control === control && JSON.stringify(old.help) !== JSON.stringify(next) ? { control, help: next } : old);
      };
      const observer = new MutationObserver(records => {
        for (const record of records) {
          if (record.type === 'attributes' && record.attributeName === 'title' && record.target instanceof Element) {
            const value = record.target.getAttribute('title');
            if (value !== '') { titles.set(record.target, value); suppress(record.target); }
          }
        }
        control.querySelectorAll('[title]').forEach(suppress);
        refresh?.();
      });
      observer.observe(control, { subtree: true, childList: true, attributes: true, attributeFilter: ['title', 'data-help', 'data-help-title', 'data-help-shortcut', 'data-help-disabled', 'disabled', 'aria-disabled', 'aria-label', 'class'] });
      restore = () => {
        observer.disconnect();
        for (const [el, value] of titles) if (el.getAttribute('title') === '') { if (value === null) el.removeAttribute('title'); else el.setAttribute('title', value); }
        const left = (control.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(x => x && x !== id);
        if (left.length) control.setAttribute('aria-describedby', left.join(' ')); else control.removeAttribute('aria-describedby');
      };
      setVisible({ control, help });
    };
    const schedule = (control: HTMLElement | null, target: Element | null) => {
      clearLeave();
      if (!control || !target || dragHeld() || control === blocked) { if (!insideCard) hide(); return; }
      if (candidate === control && (shown === control || showTimer !== undefined)) { origin = target; refresh?.(); return; }
      hide(); candidate = control; origin = target;
      showTimer = setTimeout(() => { showTimer = undefined; show(control, origin ?? control); }, HOVER_HELP_DELAY_MS);
    };
    const leave = () => {
      clearShow(); clearLeave();
      leaveTimer = setTimeout(() => { leaveTimer = undefined; if (!insideCard && !pointer && !focus) { hide(); candidate = null; } }, HOVER_HELP_LEAVE_MS);
    };
    const isCard = (target: EventTarget | null) => target instanceof Node && !!card.current?.contains(target);
    const over = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return;
      if (event.buttons) { held = true; hide(); return; }
      if (isCard(event.target)) { insideCard = true; clearLeave(); return; }
      insideCard = false;
      const next = findHelpControl(event.target);
      if (next !== blocked) blocked = null;
      pointer = next;
      // Crossing the physical gap to the card first enters its surrounding page. Keep
      // the grace timer alive there, and preserve keyboard-owned help while focused.
      if (!next) { if (!focus) leave(); return; }
      schedule(next, event.target instanceof Element ? event.target : next);
    };
    const out = (event: PointerEvent) => {
      const next = event.relatedTarget;
      if (isCard(next)) { insideCard = true; clearLeave(); return; }
      if (next instanceof Node && pointer?.contains(next)) return;
      if (blocked === pointer) blocked = null;
      insideCard = false; pointer = null;
      if (!focus) leave();
    };
    const focusIn = (event: FocusEvent) => {
      focus = findHelpControl(event.target);
      focusScrollPending = !dragHeld() ? focus : null;
      if (focus !== blocked) blocked = null;
      schedule(focus, event.target instanceof Element ? event.target : focus);
    };
    const focusOut = (event: FocusEvent) => {
      if (event.relatedTarget instanceof Node && focus?.contains(event.relatedTarget)) return;
      focus = null; focusScrollPending = null;
      if (!pointer && !insideCard) leave();
    };
    const down = (event: PointerEvent) => { if (isCard(event.target)) return; held = true; focusScrollPending = null; blocked = candidate; hide(); };
    const up = () => { held = false; };
    const dragStart = () => { htmlDrag = true; hide(); };
    const dragEnd = () => { htmlDrag = false; };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { blocked = candidate; hide(); }
      // Never prevent a key or stop its propagation: existing dialog/edit commands own it.
    };
    const blur = () => { held = false; htmlDrag = false; pointer = null; focus = null; focusScrollPending = null; insideCard = false; candidate = null; blocked = null; hide(); };
    const wheel = (event: WheelEvent) => {
      if (isCard(event.target)) return;
      focusScrollPending = null; blocked = candidate; hide();
    };
    const scroll = (event: Event) => {
      if (isCard(event.target)) return;
      // focus() / Tab can scroll the newly focused button into view after focusin.
      // Restart its normal delay after each scroll rather than permanently blocking it.
      // A wheel or pointer press cancels this allowance; it also ends once help is shown.
      if (focus && focusScrollPending === focus && focus.contains(document.activeElement) && !dragHeld() && blocked !== focus) {
        hide(); schedule(focus, document.activeElement); return;
      }
      blocked = candidate; hide();
    };
    document.addEventListener('pointerover', over, true);
    document.addEventListener('pointerout', out, true);
    document.addEventListener('pointerdown', down, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    document.addEventListener('focusin', focusIn, true);
    document.addEventListener('focusout', focusOut, true);
    document.addEventListener('dragstart', dragStart, true);
    document.addEventListener('dragend', dragEnd, true);
    window.addEventListener('keydown', key, true);
    window.addEventListener('blur', blur);
    window.addEventListener('resize', blur);
    document.addEventListener('scroll', scroll, true);
    document.addEventListener('wheel', wheel, { capture: true, passive: true });
    const guard = setInterval(() => { if (shown && (!shown.isConnected || dragHeld())) hide(); }, 100);
    return () => {
      alive = false; hide(); clearInterval(guard);
      document.removeEventListener('pointerover', over, true);
      document.removeEventListener('pointerout', out, true);
      document.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
      document.removeEventListener('focusin', focusIn, true);
      document.removeEventListener('focusout', focusOut, true);
      document.removeEventListener('dragstart', dragStart, true);
      document.removeEventListener('dragend', dragEnd, true);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('blur', blur);
      window.removeEventListener('resize', blur);
      document.removeEventListener('scroll', scroll, true);
      document.removeEventListener('wheel', wheel, true);
    };
  }, [id]);

  return visible ? createPortal(<div ref={card} id={id} role="tooltip" data-hover-help-card="true" className="hover-help" style={position}>
    <div className="hover-help-context">{visible.help.context}</div>
    <div className="hover-help-heading"><strong>{visible.help.title}</strong>{visible.help.shortcut && <kbd>{visible.help.shortcut}</kbd>}</div>
    <p>{visible.help.description}</p>
    {visible.help.disabled && <div className="hover-help-unavailable"><b>Unavailable</b><span>{visible.help.disabledReason}</span></div>}
    <div className="hover-help-foot">Esc to dismiss</div>
  </div>, document.body) : null;
}
