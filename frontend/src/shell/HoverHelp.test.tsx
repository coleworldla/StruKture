import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HoverHelp, HOVER_HELP_DELAY_MS, HOVER_HELP_LEAVE_MS } from './HoverHelp';
import { auditHoverHelp, findHelpControl, hoverHelpPosition, isGenericHelp, resolveHoverHelp } from './hoverHelpContent';
import { useTransport } from '@/engine/clock';

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount()); host.remove(); document.body.classList.remove('cd-dragging');
  vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});
const render = (children: ReactNode) => act(() => root.render(<>{children}<HoverHelp /></>));
const tip = () => document.querySelector<HTMLElement>('[role="tooltip"]');
const advance = (ms = HOVER_HELP_DELAY_MS) => act(() => vi.advanceTimersByTime(ms));
const pointer = (el: Element | Window, type = 'pointerover', relatedTarget: EventTarget | null = null, buttons = 0, pointerType = 'mouse') => act(() => {
  const event = new MouseEvent(type, { bubbles: true, relatedTarget, buttons });
  Object.defineProperty(event, 'pointerType', { value: pointerType }); el.dispatchEvent(event);
});
const key = (value: string) => {
  const event = new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true });
  act(() => window.dispatchEvent(event)); return event;
};
const button = () => host.querySelector<HTMLButtonElement>('button')!;
const mutations = async () => { await act(async () => { await Promise.resolve(); }); };

describe('hover help resolution', () => {
  it('prefers explicit help, names context, and keeps a disabled reason separate', () => {
    render(<section className="panel"><div className="ptitle">LIBRARY</div><button disabled title="Old copy" data-help-title="Place move" data-help="Write the previewed keys in one undo step." data-help-shortcut="Ctrl+Enter" data-help-disabled="Choose a destination lane first.">PLACE</button></section>);
    expect(resolveHoverHelp(button())).toEqual({ title: 'Place move', context: 'LIBRARY', description: 'Write the previewed keys in one undo step.', shortcut: 'Ctrl+Enter', disabled: true, disabledReason: 'Choose a destination lane first.' });
  });
  it('resolves nested SVG content to its action, but never borrows a surrounding action for a field', () => {
    render(<div role="button" data-help="Open choices."><svg><path data-testid="icon" /></svg><input aria-label="Name" /><button data-help="off">Ignore</button></div>);
    expect(findHelpControl(host.querySelector('path'))).toBe(host.querySelector('[role="button"]'));
    expect(findHelpControl(host.querySelector('input'))).toBeNull();
    expect(findHelpControl(button())).toBeNull();
  });
  it('covers generator chips, pattern cells, keyframe controls and settings actions without relying on CSS cursors', () => {
    render(<><div className="panel"><div className="ptitle">GENERATOR</div><div className="gn-row"><div className="gn-lbl">DIVISION</div><div className="gn-chip">1/4</div></div><div className="gn-pcell" /></div><div className="kf-snap">SNAP</div><div className="st-action"><div>EXPORT</div></div></>);
    for (const selector of ['.gn-chip', '.gn-pcell', '.kf-snap', '.st-action > div']) {
      const el = host.querySelector<HTMLElement>(selector)!; expect(findHelpControl(el)).toBe(el);
    }
    expect(resolveHoverHelp(host.querySelector('.gn-chip')!)?.description).toContain('1/4 for DIVISION');
    expect(resolveHoverHelp(host.querySelector('.gn-pcell')!)?.description).toContain('hit, a held note and a rest');
  });
  it('supplements Space transport titles and avoids falsely promising Escape closes a panel', () => {
    render(<><div className="transport"><div className="play" title="Space">▶</div></div><div className="ibtn close" title="Close">✕</div><div className="ibtn" title="Maximise">⛶</div></>);
    const play = host.querySelector<HTMLElement>('.play')!;
    expect(resolveHoverHelp(play)).toMatchObject({ title: 'Play', description: 'Start playback from the current playhead position.', shortcut: 'Space' });
    play.classList.add('on'); expect(resolveHoverHelp(play)?.title).toBe('Pause');
    expect(resolveHoverHelp(host.querySelector('.close')!)?.shortcut).toBeUndefined();
    expect(resolveHoverHelp(host.querySelector('.ibtn:not(.close)')!)?.description).toContain('Expand this panel');
  });
  it('limits interpolation shortcuts to the keyframe editor and labels checkboxes from their label', () => {
    render(<><div className="panel"><div className="ptitle">KEYFRAMES</div><button>Ease Out</button></div><div className="panel"><div className="ptitle">CURVE LAB</div><button>Ease Out</button></div><label><input type="checkbox" />WITH KEYS</label></>);
    const buttons = host.querySelectorAll<HTMLButtonElement>('button');
    expect(resolveHoverHelp(buttons[0])?.shortcut).toBe('5');
    expect(resolveHoverHelp(buttons[1])?.shortcut).toBeUndefined();
    expect(resolveHoverHelp(host.querySelector('input')!)?.title).toBe('WITH KEYS');
  });
  it('a switch or control with no help of its own reads its row: the row label and the row description', () => {
    render(<div className="st-modal"><div className="st-row"><div className="lblcol"><div className="lbl">Autosave</div><div className="desc">Write the .struk in place 2 s after each edit burst</div></div><div className="toggle" /></div>
      <div className="st-dest"><div className="toggle" /><input className="st-text" defaultValue="Notch" /></div>
      <div className="st-row"><div className="lblcol"><div className="lbl">Engine folder</div><div className="desc">Private Python environment</div></div><div className="st-thing" style={{ cursor: 'pointer' }}>REVEAL</div></div></div>);
    const toggles = host.querySelectorAll<HTMLElement>('.toggle');
    expect(resolveHoverHelp(toggles[0])).toMatchObject({ title: 'Autosave on / off', description: 'Switch Autosave on or off — Write the .struk in place 2 s after each edit burst' });
    expect(resolveHoverHelp(toggles[1])).toMatchObject({ title: 'Notch on / off', description: 'Switch Notch on or off. The switch shows its current state.' });
    expect(resolveHoverHelp(host.querySelector<HTMLElement>('.st-thing')!)?.description).toBe('Engine folder: Private Python environment');
  });
  it('the audit lists only controls whose help is still generic or untitled', () => {
    render(<div className="panel"><div className="ptitle">ROUTING</div><div className="cbtn">⚡ RESOLUME</div><div className="cbtn" data-help="Add the five Resolume routes.">OK</div><div className="rt-searchx" style={{ cursor: 'pointer' }}>✕</div><div className="rt-searchx" style={{ cursor: 'pointer' }} data-help-title="Clear search" data-help="Empty the source filter.">✕</div></div>);
    const found = auditHoverHelp(host).map((x) => x.help.title);
    expect(found).toEqual(['RESOLUME', 'Control']);
    expect(isGenericHelp('Run this action in ROUTING. Additional options or a result appear here when applicable.')).toBe(true);
    expect(isGenericHelp('Add the five Resolume routes.')).toBe(false);
  });
  it('clamps both edges and flips above a bottom-edge anchor, including a zoomed visual viewport', () => {
    const anchor = { left: 285, right: 315, top: 185, bottom: 205 };
    expect(hoverHelpPosition(anchor, { width: 120, height: 80 }, { width: 320, height: 220 })).toEqual({ left: 190, top: 96 });
    expect(hoverHelpPosition({ left: -20, right: 0, top: -20, bottom: 0 }, { width: 120, height: 80 }, { left: 20, top: 30, width: 200, height: 150 })).toEqual({ left: 30, top: 40 });
  });
});

describe('global hover and focus lifecycle', () => {
  it('waits for intent, cancels a brief pass, and displays a native disabled button reason', () => {
    render(<button disabled data-help="Restore this snapshot." title="This snapshot belongs to a different song.">RESTORE</button>);
    pointer(button()); advance(300); expect(tip()).toBeNull();
    pointer(button(), 'pointerout', document.body); advance(); expect(tip()).toBeNull();
    pointer(button()); advance(HOVER_HELP_DELAY_MS - 1); expect(tip()).toBeNull();
    advance(1); expect(tip()?.textContent).toContain('Restore this snapshot.'); expect(tip()?.textContent).toContain('UnavailableThis snapshot belongs to a different song.');
  });
  it('shows a nested title description and restores all native titles and existing ARIA on leave', () => {
    render(<button title="Parent explanation" aria-describedby="existing"><span title="Child explanation">ICON</span><span title="Sibling explanation">SAVE</span></button>);
    const child = host.querySelector('span')!, sibling = host.querySelectorAll('span')[1];
    pointer(child); advance(); expect(tip()?.textContent).toContain('Child explanation');
    expect([button().title, child.title, sibling.title]).toEqual(['', '', '']);
    expect(button().getAttribute('aria-describedby')).toContain(`existing ${tip()?.id}`);
    pointer(child, 'pointerout', document.body); advance(HOVER_HELP_LEAVE_MS);
    expect(tip()).toBeNull(); expect([button().title, child.title, sibling.title]).toEqual(['Parent explanation', 'Child explanation', 'Sibling explanation']); expect(button().getAttribute('aria-describedby')).toBe('existing');
  });
  it('lets the pointer cross into and remain over the help card, then closes after leaving it', () => {
    render(<button title="Read this explanation">READ</button>); pointer(button()); advance();
    const card = tip()!; pointer(button(), 'pointerout', document.body); pointer(document.body); advance(80); expect(tip()).toBe(card);
    pointer(document.body, 'pointerout', card); pointer(card); advance(2000); expect(tip()).toBe(card);
    pointer(card, 'pointerdown', null, 1); pointer(card, 'pointerup'); expect(tip()).toBe(card);
    pointer(card, 'pointerout', document.body); advance(HOVER_HELP_LEAVE_MS - 1); expect(tip()).not.toBeNull(); advance(1); expect(tip()).toBeNull();
  });
  it('updates nested titled details without flicker and returns to the parent explanation', () => {
    render(<button title="Parent explanation"><span title="Nested explanation">icon</span>ACTION</button>);
    pointer(button()); advance(); const card = tip(); expect(card?.textContent).toContain('Parent explanation');
    const child = host.querySelector('span')!; pointer(button(), 'pointerout', child); pointer(child); expect(tip()).toBe(card); expect(tip()?.textContent).toContain('Nested explanation');
    pointer(child, 'pointerout', button()); pointer(button()); expect(tip()).toBe(card); expect(tip()?.textContent).toContain('Parent explanation');
    expect([button().title, child.title]).toEqual(['', '']);
  });
  it('supports keyboard focus and Escape without swallowing keyboard events or reopening under the same pointer', () => {
    render(<><button title="First action explanation">FIRST</button><button title="Second action explanation">SECOND</button></>);
    act(() => button().focus()); advance(); expect(tip()?.textContent).toContain('First action explanation');
    expect(key('Escape').defaultPrevented).toBe(false); expect(tip()).toBeNull();
    pointer(button()); advance(); expect(tip()).toBeNull();
    const second = host.querySelectorAll<HTMLButtonElement>('button')[1]; act(() => second.focus()); advance(); expect(tip()?.textContent).toContain('Second action explanation');
    act(() => second.blur()); advance(HOVER_HELP_LEAVE_MS); // The pointer is still over FIRST, so moving away ends its ownership too.
    pointer(button(), 'pointerout', document.body); advance(HOVER_HELP_LEAVE_MS); expect(tip()).toBeNull();
  });
  it('suppresses help from pointer press until release and throughout HTML and curve drags', () => {
    render(<><button title="Action explanation">ACTION</button><div className="cbtn">OTHER</div></>);
    pointer(button()); advance(); expect(tip()).not.toBeNull(); pointer(button(), 'pointerdown', null, 1); expect(tip()).toBeNull();
    const other = host.querySelector('.cbtn')!; pointer(other, 'pointerover', null, 1); advance(); expect(tip()).toBeNull();
    pointer(window, 'pointerup'); pointer(other); advance(); expect(tip()).not.toBeNull();
    act(() => document.dispatchEvent(new Event('dragstart', { bubbles: true }))); expect(tip()).toBeNull(); pointer(button()); advance(); expect(tip()).toBeNull();
    act(() => document.dispatchEvent(new Event('dragend', { bubbles: true }))); pointer(button()); advance(); expect(tip()).not.toBeNull();
    document.body.classList.add('cd-dragging'); advance(100); expect(tip()).toBeNull(); pointer(other); advance(); expect(tip()).toBeNull();
  });
  it('ignores touch exploration and clears pending or visible help on scroll and blur', () => {
    render(<button title="Action explanation">ACTION</button>);
    pointer(button(), 'pointerover', null, 0, 'touch'); advance(); expect(tip()).toBeNull();
    pointer(button()); act(() => window.dispatchEvent(new Event('blur'))); advance(); expect(tip()).toBeNull();
    pointer(button()); advance(); expect(tip()).not.toBeNull(); act(() => document.dispatchEvent(new Event('scroll'))); expect(tip()).toBeNull(); expect(button().title).toBe('Action explanation');
  });
  it('waits until focus-induced scrolling settles before showing the focused button help', () => {
    render(<div><button title="Focused action explanation">ACTION</button></div>);
    act(() => button().focus()); advance(100);
    act(() => host.dispatchEvent(new Event('scroll'))); advance(HOVER_HELP_DELAY_MS - 1); expect(tip()).toBeNull();
    act(() => host.dispatchEvent(new Event('scroll'))); advance(HOVER_HELP_DELAY_MS - 1); expect(tip()).toBeNull();
    advance(1); expect(tip()?.textContent).toContain('Focused action explanation');
    // The one-time focus allowance ends after help appears; a later scroll dismisses it.
    act(() => host.dispatchEvent(new Event('scroll'))); advance(1000); expect(tip()).toBeNull();
  });
  it.each(['wheel', 'pointer', 'Escape'])('keeps %s dismissal effective during focus-induced scrolling', (action) => {
    render(<button title="Focused action explanation">ACTION</button>);
    act(() => button().focus()); advance(100);
    if (action === 'wheel') act(() => host.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 100 })));
    else if (action === 'pointer') { pointer(host, 'pointerdown', null, 1); pointer(window, 'pointerup'); }
    else key('Escape');
    act(() => host.dispatchEvent(new Event('scroll'))); advance(1000); expect(tip()).toBeNull(); expect(button().title).toBe('Focused action explanation');
  });
  it('follows changed native help while visible and restores the latest title when removed', async () => {
    render(<button title="Initial explanation">ACTION</button>); const el = button(); pointer(el); advance();
    el.setAttribute('title', 'Updated explanation'); await mutations(); expect(tip()?.textContent).toContain('Updated explanation'); expect(el.title).toBe('');
    el.setAttribute('aria-describedby', `${el.getAttribute('aria-describedby')} new-owner`);
    act(() => root.render(<HoverHelp />)); advance(100); expect(tip()).toBeNull(); expect(el.title).toBe('Updated explanation'); expect(el.getAttribute('aria-describedby')).toBe('new-owner');
  });
  it('cleans up listeners, pending timers and absent title attributes on unmount', () => {
    render(<button data-help="Explicit explanation">ACTION</button>); const el = button(); pointer(el); advance(); expect(el.getAttribute('title')).toBe('');
    act(() => root.render(<button data-help="Explicit explanation">ACTION</button>)); expect(tip()).toBeNull(); expect(el.hasAttribute('title')).toBe(false); expect(el.hasAttribute('aria-describedby')).toBe(false);
    pointer(el); advance(1000); expect(tip()).toBeNull(); expect(vi.getTimerCount()).toBe(0);
  });
  it('does not activate controls, write playback state, prevent shortcuts or interfere with clicks', () => {
    const click = vi.fn(), before = useTransport.getState(), writes = vi.spyOn(useTransport, 'setState');
    render(<div className="transport"><button className="play" title="Space" onClick={click}>▶</button></div>);
    pointer(button()); advance(); act(() => button().focus()); advance(); expect(click).not.toHaveBeenCalled(); expect(writes).not.toHaveBeenCalled(); expect(useTransport.getState()).toBe(before);
    expect(key(' ' ).defaultPrevented).toBe(false); expect(key('F1').defaultPrevented).toBe(false); expect(tip()).not.toBeNull();
    act(() => button().click()); expect(click).toHaveBeenCalledTimes(1); expect(writes).not.toHaveBeenCalled(); expect(useTransport.getState()).toBe(before);
  });
});
