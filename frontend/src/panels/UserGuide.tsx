/**
 * USER GUIDE [0.33.2]: the guide of this very version, offline. The app build renders docs/USER_GUIDE.md into one HTML
 * file — its chapters, its own search, its links — and this panel shows it. A model's get_guide (with FOLLOW THE MODEL)
 * and `show { guide }` open it at a section; ONLINE opens the newest guide on GitHub in the browser.
 */
import { useEffect, useRef } from 'react';
import { GUIDE_HTML } from '@/engine/guide';
import { useViewFocus } from '@/engine/viewFocus';
import { GUIDE_URL, openUrl } from '@/engine/appInfo';
import { useSkin } from '@/theme/skin';
import './userGuide.css';

/**
 * Where a click on a link in the guide goes: a link into the guide itself — its chapter list, a section, "Back to the
 * beginning" — stays in the panel; a page somewhere else (GitHub, the releases) opens in the browser. The app serves
 * its pages from https://juce.backend/ on Windows, so "https" alone does not say a link leaves the guide — its origin does.
 */
export function guideLinkTarget(href: string, guideHref: string): 'panel' | 'browser' {
  try {
    const link = new URL(href, guideHref);
    if (link.origin === new URL(guideHref).origin) return 'panel';
    return /^https?:$/.test(link.protocol) ? 'browser' : 'panel';
  } catch { return 'panel'; }
}

export function UserGuidePanel() {
  const focus = useViewFocus((s) => s.guide);
  const skin = useSkin((s) => s.skin);
  const frame = useRef<HTMLIFrameElement>(null);
  const loaded = useRef(false);
  /** a section asked for before the guide had loaded: shown once it has */
  const pending = useRef('');

  const goTo = (anchor: string) => {
    const w = frame.current?.contentWindow;
    if (!w || !loaded.current) { pending.current = anchor; return; }
    try {
      const el = anchor ? w.document.getElementById(anchor) : null;
      // a jump, not the guide's smooth scroll: a section can be a hundred screens away
      if (el) { el.scrollIntoView({ block: 'start', behavior: 'instant' }); w.history.replaceState(null, '', `#${anchor}`); }
      else if (!anchor) w.scrollTo({ top: 0, behavior: 'instant' });
    } catch { if (frame.current) frame.current.src = `${GUIDE_HTML}#${anchor}`; }
  };

  useEffect(() => {
    if (!focus) return;
    useViewFocus.setState({ guide: null });
    goTo(focus.anchor);
  }, [focus]);

  // a divider or a floating panel dragged across the guide: the frame would swallow the pointer and the drag would stop,
  // so it ignores the pointer while a press that started outside it is held
  useEffect(() => {
    const down = () => { if (frame.current) frame.current.style.pointerEvents = 'none'; };
    const up = () => { if (frame.current) frame.current.style.pointerEvents = ''; };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    return () => { window.removeEventListener('pointerdown', down, true); window.removeEventListener('pointerup', up, true); window.removeEventListener('pointercancel', up, true); };
  }, []);

  // the guide wears the app's skin [0.36.0] — it has a dark, a MIDDAY and a light theme (its own theme button still flips
  // it until the skin changes or the guide reloads)
  const wearSkin = () => {
    try { const d = frame.current?.contentWindow?.document; if (d?.documentElement) d.documentElement.dataset.theme = skin; } catch { /* not the guide's own document */ }
  };
  useEffect(() => { if (loaded.current) wearSkin(); }, [skin]);

  const onLoad = () => {
    loaded.current = true;
    const w = frame.current?.contentWindow;
    if (!w) return;
    wearSkin();
    try {
      // a link out of the guide opens in the browser; one inside it (a chapter, a section) moves the panel as it always does
      w.document.addEventListener('click', (e) => {
        const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
        if (!a || guideLinkTarget(a.href, w.location.href) !== 'browser') return;
        e.preventDefault();
        openUrl(a.href);
      });
    } catch { /* not the guide's own document */ }
    if (pending.current) { const a = pending.current; pending.current = ''; goTo(a); }
  };

  return (
    <div className="guide-panel">
      <iframe ref={frame} className="guide-frame" title="StruKture user guide" src={GUIDE_HTML} onLoad={onLoad} />
    </div>
  );
}

export function UserGuideCaption() {
  return <span className="pcap small">THIS VERSION · OFFLINE</span>;
}

export function UserGuideExtras() {
  return (
    <div className="cbtn" data-help-title="The newest guide online"
      data-help="Open the newest user guide on GitHub in your browser. It can describe features this version does not have yet — the panel shows the guide of the version you run."
      onClick={() => openUrl(GUIDE_URL)}>ONLINE ↗</div>
  );
}

/** Open USER GUIDE (floating when it is not in the workspace) at a section, or where it was. */
export function openUserGuide(anchor?: string): void {
  void import('@/engine/mcpView').then((m) => m.showInApp(anchor ? { panel: 'guide', guide: anchor } : { panel: 'guide' }));
}
