import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LICENCE_LINE, NOTICE_BODY, NOTICE_LEAD, NOTICE_ONCE_LINE, NOTICE_SPLASH_LINE, NOTICE_TITLE, NOTICE_VERSION, SOURCE_URL } from './notice';

// (the tests run in frontend/)
const repo = resolve(process.cwd(), '..');

describe('the live-show notice [0.62.0]', () => {
  it('is the paragraph in docs/LIVE_SHOW_NOTICE.md, word for word', () => {
    const doc = readFileSync(resolve(repo, 'docs', 'LIVE_SHOW_NOTICE.md'), 'utf8').trim().replace(/\*\*/g, '');
    expect(doc).toBe(`${NOTICE_LEAD} ${NOTICE_BODY}`);
  });

  it('says what the design says, exactly', () => {
    expect(NOTICE_VERSION).toBe(1);
    expect(NOTICE_LEAD).toBe('Use at your own risk.');
    expect(NOTICE_BODY).toBe('StruKture is free software, shared as is, with no warranty of any kind. It is made for live shows, but you are '
      + 'responsible for testing it on your own rig and having a backup plan. I\'m not liable for anything that happens during a show or '
      + 'because of it — a crash, a missed cue, wrong timecode, a light or video output doing something unexpected, lost work or anything else.');
    expect(NOTICE_TITLE).toBe('USE AT YOUR OWN RISK');
    expect(NOTICE_ONCE_LINE).toBe('Shown once on this computer. Read it again in ABOUT STRUKTURE.');
    expect(NOTICE_SPLASH_LINE).toBe('Free software under the AGPL-3.0, with no warranty. You run your show at your own risk.');
    expect(LICENCE_LINE).toBe('Free software under the AGPL-3.0');
    expect(SOURCE_URL).toBe('https://github.com/coleworldla/StruKture');
  });

  it('heads the README and CONTRIBUTING, and the README names both licences', () => {
    const readme = readFileSync(resolve(repo, 'README.md'), 'utf8');
    const contributing = readFileSync(resolve(repo, 'CONTRIBUTING.md'), 'utf8');
    expect(readme).toContain(NOTICE_LEAD);
    expect(readme).toContain(NOTICE_BODY);
    expect(contributing).toContain(NOTICE_BODY);
    expect(readme).toContain('AGPL-3.0-or-later');
    for (const folder of ['unreal', 'touchdesigner', 'notch', 'disguise', 'rust', 'cpp/src'])
      expect(readme).toContain(`\`${folder}/\``);
  });

  it('leaves the owner\'s release steps out of the public repo', () => {
    const ignore = readFileSync(resolve(repo, '.gitignore'), 'utf8').split(/\r?\n/);
    expect(ignore).toContain('CLAUDE.local.md');
    expect(ignore).toContain('*.local.test.ts');
    const agents = readFileSync(resolve(repo, 'AGENTS.md'), 'utf8');
    expect(agents).not.toContain('release.ps1 -Version');
    expect(agents).not.toContain('Never publish a release');
  });

  it('is the line the native splash draws, word for word (it draws before the interface exists)', () => {
    const splash = readFileSync(resolve(repo, 'cpp', 'juce_app', 'src', 'boot', 'SplashWindow.cpp'), 'utf8');
    expect(splash).toContain(`kSplashLine = "${NOTICE_SPLASH_LINE}"`);
  });
});
