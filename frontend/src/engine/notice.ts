/**
 * The live-show notice and the licence line [0.62.0]: shown once per computer (RiskNotice), in ABOUT STRUKTURE, on the
 * splash, and at the end of every release's notes. docs/LIVE_SHOW_NOTICE.md is its one canonical copy (notice.test.ts
 * holds these to it). No imports: the WEB REMOTE page and the splash read this file too.
 */

/** Raise when the notice's meaning changes: everyone sees it again once. */
export const NOTICE_VERSION = 1;
export const NOTICE_TITLE = 'USE AT YOUR OWN RISK';
export const NOTICE_LEAD = 'Use at your own risk.';
export const NOTICE_BODY = 'StruKture is free software, shared as is, with no warranty of any kind. It is made for live shows, but you are '
  + 'responsible for testing it on your own rig and having a backup plan. I\'m not liable for anything that happens during a show or '
  + 'because of it — a crash, a missed cue, wrong timecode, a light or video output doing something unexpected, lost work or anything else.';
export const NOTICE_ONCE_LINE = 'Shown once on this computer. Read it again in ABOUT STRUKTURE.';
export const NOTICE_SPLASH_LINE = 'Free software under the AGPL-3.0, with no warranty. You run your show at your own risk.';
export const LICENCE_LINE = 'Free software under the AGPL-3.0';
export const SOURCE_URL = 'https://github.com/coleworldla/StruKture';

/** The stored answer: the notice version this computer accepted (anything else reads as never). */
export function noticeAcceptedFrom(raw: unknown): number {
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? raw : 0;
}

/** Show it once start-up is done and the host has said whether to skip it, until this version is accepted. */
export function noticeDue(s: { bootDone: boolean; infoLoaded: boolean; acceptNotice: boolean; accepted: number }): boolean {
  return s.bootDone && s.infoLoaded && !s.acceptNotice && s.accepted < NOTICE_VERSION;
}
