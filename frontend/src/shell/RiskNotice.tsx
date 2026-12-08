/**
 * USE AT YOUR OWN RISK [0.62.0] — the live-show notice, shown once on each computer after start-up (the splash has
 * closed and the start screen is up). Only I UNDERSTAND closes it: Esc and a click beside it do nothing, and Tab stays
 * on it. The answer is this computer's (prefs), never the show's. ABOUT STRUKTURE shows the same words any time;
 * STRUKTURE_ACCEPT_NOTICE=1 on the host skips it.
 */
import { useEffect, useRef } from 'react';
import { useBoot } from '@/engine/bootSteps';
import { useAppInfo } from '@/engine/appInfo';
import { NOTICE_BODY, NOTICE_LEAD, NOTICE_ONCE_LINE, NOTICE_TITLE, NOTICE_VERSION, noticeDue } from '@/engine/notice';
import { setNoticeAccepted, usePrefs } from '@/persist/prefs';

export function RiskNotice() {
  const bootDone = useBoot((s) => s.done);
  const infoLoaded = useAppInfo((s) => s.loaded);
  const acceptNotice = useAppInfo((s) => s.acceptNotice);
  const accepted = usePrefs((s) => s.noticeAccepted);
  const due = noticeDue({ bootDone, infoLoaded, acceptNotice, accepted });
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!due) return;
    // the keyboard comes to I UNDERSTAND (the start screen's name field had it) and goes back when it closes; Esc is
    // caught first and stops here, and Tab has nowhere else to go
    const was = document.activeElement as HTMLElement | null;
    button.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); return; }
      if (e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); button.current?.focus(); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => { window.removeEventListener('keydown', onKey, true); if (was?.isConnected) was.focus(); };
  }, [due]);
  if (!due) return null;
  return (
    <div className="st-scrim about-scrim notice-scrim">
      <div className="about-modal notice-modal" role="dialog" aria-modal="true" aria-labelledby="notice-title">
        <div className="notice-title" id="notice-title">{NOTICE_TITLE}</div>
        <div className="notice-text"><b>{NOTICE_LEAD}</b> {NOTICE_BODY}</div>
        <button ref={button} type="button" className="cbtn pink notice-ok" onClick={() => setNoticeAccepted(NOTICE_VERSION)}>I UNDERSTAND</button>
        <div className="notice-once">{NOTICE_ONCE_LINE}</div>
      </div>
    </div>
  );
}
