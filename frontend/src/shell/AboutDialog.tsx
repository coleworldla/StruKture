/**
 * About StruKture — the pink S, the name, version and build, links to the
 * release notes and the user guide, COPY VERSION for a bug report; from 0.62.0
 * the licence line, the live-show notice, SOURCE and THIRD-PARTY NOTICES. Opened
 * from Help › About StruKture, the S in the top bar, or Settings › LOOK.
 */
import { useEffect, useRef } from 'react';
import { closeAbout, openUrl, RELEASES_URL, SOURCE_URL, useAbout, useAppInfo, versionLine } from '@/engine/appInfo';
import { LICENCE_LINE, NOTICE_BODY, NOTICE_LEAD } from '@/engine/notice';
import { openUserGuide } from '@/panels/UserGuide';
import { copyText } from '@/engine/resolume';
import { log } from '@/log/log';

export function AboutDialog() {
  const open = useAbout((s) => s.open);
  const info = useAppInfo();
  const modal = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    // the keyboard comes into the dialog while it is up (the start screen's name field has it at launch: its own keys
    // swallowed the Esc, and an Enter made a project behind the dialog) and goes back where it was when it closes;
    // the Esc is caught first and stops here — it closes About and nothing behind it
    const was = document.activeElement as HTMLElement | null;
    modal.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeAbout(); } };
    window.addEventListener('keydown', onKey, true);
    return () => { window.removeEventListener('keydown', onKey, true); if (was?.isConnected) was.focus(); };
  }, [open]);
  if (!open) return null;
  return (
    <div className="st-scrim about-scrim" onClick={closeAbout}>
      <div ref={modal} tabIndex={-1} className="about-modal" onClick={(e) => e.stopPropagation()}>
        <div className="about-close" title="close (Esc)" onClick={closeAbout}>✕</div>
        <div className="about-logo">S</div>
        <div className="about-name">STRUKTURE</div>
        <div className="about-version">{info.version ? `Version ${info.version}` : 'Version …'}{info.build ? ` · build ${info.build}` : ''}</div>
        <div className="about-tag">Show control for live music: song analysis, Signal Notes, keyframes, cues and lyrics, streamed as OSC, MIDI and timecode to the media server. Offline, on your machine.</div>
        <div className="about-licence">{LICENCE_LINE}</div>
        <div className="about-notice"><b>{NOTICE_LEAD}</b> {NOTICE_BODY}</div>
        <div className="about-links">
          <div className="cbtn cyan" onClick={() => openUrl(RELEASES_URL)}>RELEASE NOTES</div>
          <div className="cbtn" onClick={() => { closeAbout(); openUserGuide(); }}>USER GUIDE</div>
          <div className="cbtn" title="StruKture's source on GitHub" onClick={() => openUrl(SOURCE_URL)}>SOURCE</div>
          <div className="cbtn" title="the open-source software StruKture is built with, and its licences" onClick={() => { closeAbout(); openUserGuide('open-source-notices'); }}>THIRD-PARTY NOTICES</div>
          <div className="cbtn" title="copies the name, version, build and platform for a report" onClick={() => {
            const text = `${versionLine(info)}${info.platform ? ` · ${info.platform}` : ''}`;
            void copyText(text).then((ok) => log(ok ? 'info' : 'warn', 'app', ok ? `${text} copied` : 'clipboard unavailable'));
          }}>COPY VERSION</div>
        </div>
        <div className="about-foot">{info.platform ? `${info.platform} · ` : ''}© 2026 StruKture</div>
      </div>
    </div>
  );
}
