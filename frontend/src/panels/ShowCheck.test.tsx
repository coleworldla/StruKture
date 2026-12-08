/**
 * The SHOW CHECK panel [0.39.0], from reports published by hand (the registry is not involved): every state, the order of
 * areas and items, subject chips and +N MORE, fix buttons with the item's exact target, the ones that wait for the
 * transport to stop, ACKNOWLEDGE / UNDO, CHECK NOW and the run on opening — and hover help on every control in every state.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ShowCheckCaption, ShowCheckExtras, ShowCheckPanel } from './ShowCheck';
import { CHECKING_CHIP, chipOf, itemKey, publishShowReport, useShowCheck, verdictOf, type ShowFix, type ShowItem, type ShowReport, type ShowSubject } from '@/engine/showCheckStore';
import { useProject } from '@/engine/projectStore';
import { useTransport } from '@/engine/clock';
import { auditHoverHelp, resolveHoverHelp } from '@/shell/hoverHelpContent';

const calls = vi.hoisted(() => ({ show: [] as unknown[], fix: [] as [unknown, string][], run: [] as unknown[], acks: [] as string[], guide: 0, deepAt: 0 }));
vi.mock('@/engine/mcpView', () => ({ showInApp: async (t: unknown) => { calls.show.push(t); return { opened: [], focused: [], notes: [] }; } }));
vi.mock('@/engine/showCheckActions', () => ({ runShowFix: async (f: unknown, title: string) => { calls.fix.push([f, title]); return true; } }));
vi.mock('@/engine/showCheckGuide', () => ({ SHOW_CHECK_GUIDE: 'show-check--is-the-show-ready', openShowCheckGuide: () => { calls.guide++; } }));
// the runner as it is for ACKNOWLEDGE / UNDO, with no checks of its own, and its runs recorded instead of made
vi.mock('@/engine/showChecks', () => ({ SHOW_CHECKS: [], AREA_SUMMARIES: () => [], isSkip: (r: { skip?: unknown } | null) => !!r && typeof r.skip === 'string' }));
vi.mock('@/engine/showCheck', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/engine/showCheck')>();
  return {
    ...real,
    runShowCheck: async (r: unknown) => { calls.run.push(r); return null; },
    lastDeepRunAt: () => calls.deepAt,
    acknowledgeShowItem: (key: string) => { calls.acks.push(`+${key}`); return real.acknowledgeShowItem(key); },
    unacknowledgeShowItem: (key: string) => { calls.acks.push(`-${key}`); return real.unacknowledgeShowItem(key); },
  };
});

let host: HTMLDivElement;
let root: Root;

const SINCE = new Date(2026, 9, 17, 21, 3, 0).getTime();
const CHECKED_AT = new Date(2026, 9, 17, 21, 4, 12).getTime();

type ItemIn = Pick<ShowItem, 'id' | 'area' | 'severity' | 'title'> & Partial<ShowItem>;
function item(p: ItemIn): ShowItem {
  const subjects = p.subjects ?? [];
  return { key: itemKey(p.id, p.severity, subjects), detail: `${p.title} — what goes wrong on stage, in plain words.`, fix: null, since: SINCE,
    state: p.severity === 'info' ? 'note' : 'counted', ...p, subjects };
}
function report(items: ShowItem[], over: Partial<ShowReport> = {}): ShowReport {
  return { verdict: verdictOf(items), checkedAt: CHECKED_AT, deep: true, durationMs: 14, items, notChecked: [], checked: [], passed: 31, notApplicable: 26,
    factoryRoutes: 0, app: 'StruKture 0.39.0 (build 153)', platform: 'Windows', browser: false, hidden: false, show: 'Show', ...over };
}
const publish = (r: ShowReport | null) => act(() => { publishShowReport(r, r ? chipOf(r) : CHECKING_CHIP); });

const loopOff: ShowFix = { label: 'LOOP OFF', help: "Turn the transport's LOOP off — the song then plays through. Same as ↻ LOOP in the transport bar, or L. The I and O points stay.", act: 'loop-off' };
const openTc: ShowFix = { label: 'OPEN SETTINGS › TIMECODE', help: 'Open Settings › TIMECODE, where the MTC output is set.', show: { settings: 'tc' } };
const relink = (songId: string): ShowFix => ({ label: 'RELINK…', help: 'Choose the file of this song again — the song becomes the active one.', act: 'relink', args: { songId }, disabledWhilePlaying: 'Stop the transport first — it makes that song the active one.' });
const song = (n: number, fix?: ShowFix): ShowSubject => ({ id: `song:s${n}`, label: `Song ${n}`, songId: `s${n}`, ...(fix ? { fix } : {}) });

function renderPanel() {
  act(() => root.render(
    <div className="panel" data-panel-key="showcheck">
      <div className="phdr"><div className="ptitle">SHOW CHECK</div><div className="pcap"><span className="pcap small"><ShowCheckCaption /></span></div><ShowCheckExtras /></div>
      <ShowCheckPanel />
    </div>,
  ));
}
const caption = () => host.querySelector('.pcap.small')!.textContent;
const buttons = (text: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].filter((b) => b.textContent === text);
const button = (text: string) => buttons(text)[0];
const fold = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('.sc-foldbtn')].find((b) => b.textContent!.includes(label));
const areas = () => [...host.querySelectorAll('.sc-area h3')].map((h) => h.textContent);
const titles = (el: ParentNode = host) => [...el.querySelectorAll('.sc-title')].map((t) => t.textContent);
const audit = () => auditHoverHelp(host).map((x) => `${x.help.title}: ${x.help.description}`);
// vitest serves the original module to an import made from the same file while a mock factory call is still in flight:
// the mocked runner is loaded once before the tests, and the panel's own import on mount settles before each click
beforeAll(async () => { await import('@/engine/showCheck'); });
const click = async (el: HTMLElement) => { await act(async () => { await vi.dynamicImportSettled(); el.click(); await vi.dynamicImportSettled(); }); };

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  calls.show = []; calls.fix = []; calls.run = []; calls.acks = []; calls.guide = 0; calls.deepAt = Date.now();
  useShowCheck.setState({ report: null, chip: null, running: false, acks: {}, reportRev: 0, rev: 0 });
  useProject.setState({ booted: true, started: true, loading: false, name: 'Show', path: '/show.struk' });
  useTransport.setState({ playing: false });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount()); host.remove();
  useShowCheck.setState({ report: null, chip: null, running: false, acks: {}, reportRev: 0, rev: 0 });
  useProject.setState({ started: false });
  useTransport.setState({ playing: false });
  vi.unstubAllGlobals();
});

describe('SHOW CHECK panel', () => {
  it('without a project: says how to start, no controls but GUIDE', () => {
    useProject.setState({ started: false });
    renderPanel();
    expect(host.querySelector('.sc-body')!.textContent).toBe('Open or create a show — SHOW CHECK looks at it then.');
    expect(host.querySelectorAll('.sc-body button')).toHaveLength(0);
    expect([...host.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['GUIDE']);
    expect(caption()).toBe('open a project to check it');
    expect(audit()).toEqual([]);
  });

  it('before the first run: CHECKING…', () => {
    publish(null);
    renderPanel();
    expect(host.querySelector('.sc-verdict.idle[role="status"]')!.textContent).toContain('CHECKING…');
    expect(caption()).toBe('checking…');
    expect(audit()).toEqual([]);
  });

  it('OK: the calm block, what was checked (not in use dimmed, the example routes said), notes, the footer and the host', async () => {
    const r = report([
      item({ id: 'set-list-empty', area: 'PROJECT', severity: 'info', title: 'The set list is empty', fix: { label: 'OPEN SET LIST', help: 'Open SET LIST, where songs are added to the show.', show: { setList: '' } } }),
    ], {
      checked: [
        { area: 'PROJECT', what: 'Show · autosave on' }, { area: 'SONGS', what: '0 songs · 0 analysed' }, { area: 'PLAYBACK', what: 'TEMPO ×1.00 · music → the system default' },
        { area: 'TIMECODE', what: null }, { area: 'ROUTING', what: '0 routes on · 4 example routes from a new project are not judged — change one and it is' },
        { area: 'OUTPUTS', what: null }, { area: 'DECKS & LIVE', what: null }, { area: 'INTEGRATIONS', what: null }, { area: 'MCP', what: null },
      ],
      factoryRoutes: 4,
    });
    publish(r);
    renderPanel();
    const banner = host.querySelector('.sc-verdict')!;
    expect(banner.className).toBe('sc-verdict ok');
    expect(banner.getAttribute('role')).toBe('status');
    expect(banner.querySelector('.sc-vword')!.textContent).toBe('OK');
    expect(banner.querySelector('.sc-vline')!.textContent).toBe('Nothing that is in use needs you.');
    expect(banner.querySelector('.sc-vhost')!.textContent).toBe('StruKture 0.39.0 (build 153) · Windows');
    expect(host.querySelector('.sc-okhead')!.textContent).toBe('✓ Nothing that is in use needs you');
    expect(host.querySelector('.sc-fresh')!.textContent).toBe('Nothing is in use yet beyond playback — add songs to the SET LIST.');
    const lines = [...host.querySelectorAll('.sc-checked li')];
    expect(lines.map((l) => l.textContent)).toContain('ROUTING0 routes on · 4 example routes from a new project are not judged — change one and it is');
    expect(lines.filter((l) => l.classList.contains('off')).map((l) => l.firstElementChild!.textContent)).toEqual(['TIMECODE', 'OUTPUTS', 'DECKS & LIVE', 'INTEGRATIONS', 'MCP']);
    expect(lines.find((l) => l.classList.contains('off'))!.textContent).toBe('TIMECODEnot in use');
    // the note, under its area, with its fix and no ACKNOWLEDGE
    expect(areas()).toEqual(['PROJECT · 1 note']);
    expect(host.querySelector('.sc-sev')!.textContent).toBe('NOTE');
    expect(host.querySelector('.sc-since')!.textContent).toBe('since 21:03');
    expect(buttons('ACKNOWLEDGE')).toHaveLength(0);
    expect(host.querySelector('.sc-foot')!.textContent).toBe('31 checks passed · 26 do not apply to this show · SHOW CHECK only reads — it never changes the show; the buttons do only what they say.');
    expect(caption()).toBe('checked 21:04:12 · every 30 s');
    expect(audit()).toEqual([]);
    await click(button('OPEN SET LIST'));
    expect(calls.show).toEqual([{ setList: '' }]);
    expect(calls.fix).toEqual([]);
  });

  it('OK with songs and something in use: no "add songs" line', () => {
    publish(report([], { checked: [{ area: 'SONGS', what: '3 songs · 3 analysed' }, { area: 'TIMECODE', what: 'MTC out on StruKture MTC' }] }));
    renderPanel();
    expect(host.querySelector('.sc-okhead')).not.toBeNull();
    expect(host.querySelector('.sc-fresh')).toBeNull();
    expect(areas()).toEqual([]);
  });

  it('NOT READY: areas worst first, then AREA_ORDER; problems, warnings, notes inside an area', () => {
    publish(report([
      item({ id: 'pb-tempo-off', area: 'PLAYBACK', severity: 'warning', title: 'TEMPO is at ×1.04, not ×1.00' }),
      item({ id: 'mcp-dev-tools', area: 'MCP', severity: 'info', title: 'Developer tools are open to models' }),
      item({ id: 'tc-ltc-note', area: 'TIMECODE', severity: 'info', title: 'LTC IN runs at 25 fps' }),
      item({ id: 'tc-offset-dup', area: 'TIMECODE', severity: 'warning', title: 'Two songs start at the same TC offset' }),
      item({ id: 'tc-mtc-out', area: 'TIMECODE', severity: 'problem', title: 'The MTC port is missing', fix: openTc }),
      item({ id: 'song-no-audio', area: 'SONGS', severity: 'problem', title: '1 song has no audio' }),
      item({ id: 'set-list-empty', area: 'PROJECT', severity: 'info', title: 'A project note' }),
    ]));
    renderPanel();
    expect(host.querySelector('.sc-verdict')!.className).toBe('sc-verdict bad');
    expect(host.querySelector('.sc-vword')!.textContent).toBe('NOT READY');
    expect(host.querySelector('.sc-vline')!.textContent).toBe('2 problems — the show will not run as built. Fix these first.');
    expect(host.querySelector('.sc-ok')).toBeNull();
    expect(areas()).toEqual(['SONGS · 1 problem', 'TIMECODE · 1 problem · 1 warning · 1 note', 'PLAYBACK · 1 warning', 'PROJECT · 1 note', 'MCP · 1 note']);
    const tc = host.querySelector('section[aria-label="TIMECODE"]')!;
    expect(titles(tc)).toEqual(['The MTC port is missing', 'Two songs start at the same TC offset', 'LTC IN runs at 25 fps']);
    expect([...tc.querySelectorAll('.sc-sev')].map((s) => s.textContent)).toEqual(['PROBLEM', 'WARNING', 'NOTE']);
    expect([...tc.querySelectorAll('li.sc-item')].map((li) => li.className)).toEqual(['sc-item sev-problem', 'sc-item sev-warning', 'sc-item sev-info']);
    // ACKNOWLEDGE on the two warnings only
    expect(buttons('ACKNOWLEDGE').map((b) => b.getAttribute('aria-label'))).toEqual(['ACKNOWLEDGE — Two songs start at the same TC offset', 'ACKNOWLEDGE — TEMPO is at ×1.04, not ×1.00']);
    expect(audit()).toEqual([]);
  });

  it('NEEDS ATTENTION: the warnings line', () => {
    publish(report([item({ id: 'pb-tempo-off', area: 'PLAYBACK', severity: 'warning', title: 'TEMPO is at ×1.04, not ×1.00' })]));
    renderPanel();
    expect(host.querySelector('.sc-verdict')!.className).toBe('sc-verdict warn');
    expect(host.querySelector('.sc-vline')!.textContent).toBe('1 warning — the show runs, but something may not go out the way you built it.');
  });

  it('fix buttons: the action with the item\'s exact fix, or only its view; the label says what for', async () => {
    const also: ShowFix = { label: 'WHY (LOG)', help: 'Open the LOG filtered to the lines that say why.', show: { logFilter: 'save failed' } };
    publish(report([item({ id: 'pb-loop-on', area: 'PLAYBACK', severity: 'problem', title: 'LOOP is on — the song repeats 0:10–0:20', fix: loopOff, also })]));
    renderPanel();
    const primary = button('LOOP OFF');
    expect(primary.getAttribute('aria-label')).toBe('LOOP OFF — LOOP is on — the song repeats 0:10–0:20');
    expect(primary.dataset.help).toBe(loopOff.help);
    expect(primary.classList.contains('cyan')).toBe(true);
    await click(primary);
    expect(calls.fix).toEqual([[loopOff, 'LOOP is on — the song repeats 0:10–0:20']]);
    expect(calls.fix[0][0]).toBe(useShowCheck.getState().report!.items[0].fix);
    expect(calls.show).toEqual([]);
    await click(button('WHY (LOG)'));
    expect(calls.show).toEqual([{ logFilter: 'save failed' }]);
    expect(calls.fix).toHaveLength(1);
    expect(audit()).toEqual([]);
  });

  it('a fix that restarts the music waits while the transport plays: aria-disabled, its reason, no click', async () => {
    const fix = relink('s1');
    publish(report([item({ id: 'song-no-audio', area: 'SONGS', severity: 'problem', title: '1 song has no audio', fix, subjects: [song(1, fix)] })]));
    useTransport.setState({ playing: true });
    renderPanel();
    const btn = button('RELINK…');
    const chip = button('Song 1');
    for (const el of [btn, chip]) {
      expect(el.getAttribute('aria-disabled')).toBe('true');
      expect(el.dataset.helpDisabled).toBe('Stop the transport first — it makes that song the active one.');
      expect(resolveHoverHelp(el)!.disabledReason).toBe('Stop the transport first — it makes that song the active one.');
      await click(el);
    }
    expect(calls.fix).toEqual([]);
    expect(audit()).toEqual([]);
    act(() => useTransport.setState({ playing: false }));
    expect(btn.hasAttribute('aria-disabled')).toBe(false);
    expect(btn.hasAttribute('data-help-disabled')).toBe(false);
    await click(btn);
    await click(chip);
    expect(calls.fix).toEqual([[fix, '1 song has no audio'], [fix, 'Song 1']]);
  });

  it('BACKUP [0.43.0, X20]: on a STANDBY a fix that would change the show is held — aria-disabled with the STANDBY hover; a view fix acts', async () => {
    const fix = relink('s1');
    act(() => useShowCheck.setState({ standby: true }));
    try {
      publish(report([item({ id: 'song-no-audio', area: 'SONGS', severity: 'problem', title: '1 song has no audio', fix, subjects: [song(1, fix)] }),
        item({ id: 'mtc', area: 'TIMECODE', severity: 'problem', title: 'MTC is not going out', fix: openTc })]));
      renderPanel();
      for (const el of [button('RELINK…'), button('Song 1')]) {
        expect(el.getAttribute('aria-disabled')).toBe('true');
        expect(el.dataset.helpDisabled).toMatch(/^STANDBY — this runs on the LIVE computer/);
        await click(el);
      }
      expect(calls.fix).toEqual([]);
      const view = button('OPEN SETTINGS › TIMECODE');
      expect(view.hasAttribute('aria-disabled')).toBe(false);
      await click(view);
      expect(calls.show).toEqual([{ settings: 'tc' }]);
      expect(audit()).toEqual([]);
    } finally { act(() => useShowCheck.setState({ standby: false })); }
  });

  it('subject chips: six, then +N MORE; each runs its own fix, a song without one opens in SET LIST', async () => {
    const subjects = [song(1, relink('s1')), ...Array.from({ length: 7 }, (_, i) => song(i + 2))];
    publish(report([item({ id: 'song-not-analysed', area: 'SONGS', severity: 'warning', title: '8 songs will analyse when they start', subjects })]));
    renderPanel();
    const chips = () => [...host.querySelectorAll<HTMLButtonElement>('.sc-subj:not(.more)')];
    expect(chips().map((c) => c.textContent)).toEqual(['Song 1', 'Song 2', 'Song 3', 'Song 4', 'Song 5', 'Song 6']);
    const more = host.querySelector<HTMLButtonElement>('.sc-subj.more')!;
    expect(more.textContent).toBe('+2 MORE');
    expect(more.dataset.help).toBe('Show the other 2 songs this finding is about.');
    expect(chips()[1].dataset.help).toBe('Open Song 2 in SET LIST with its ⋯ menu.');
    expect(audit()).toEqual([]);
    await click(more);
    expect(chips().map((c) => c.textContent)).toHaveLength(8);
    expect(host.querySelector('.sc-subj.more')).toBeNull();
    await click(chips()[0]);
    expect(calls.fix).toEqual([[subjects[0].fix, 'Song 1']]);
    await click(chips()[7]);
    expect(calls.show).toEqual([{ setList: 's8' }]);
  });

  it('+N MORE names the drives and the timecode outputs of machine health and TIMECODE OUT as such [0.40.0]', () => {
    const drives = Array.from({ length: 8 }, (_, i) => ({ id: `drive:${String.fromCharCode(99 + i)}:`, label: `${String.fromCharCode(67 + i)}: · 1.5 GB free` }));
    const outs = Array.from({ length: 8 }, (_, i) => ({ id: `tc-out:o${i}`, label: `Output ${i}` }));
    publish(report([
      item({ id: 'sys-disk-low', area: 'PROJECT', severity: 'problem', title: 'A drive the show writes to is full', subjects: drives }),
      item({ id: 'tc-out-in-sync', area: 'TIMECODE', severity: 'problem', title: 'Timecode out is not in sync with the music', subjects: outs }),
    ]));
    renderPanel();
    expect([...host.querySelectorAll<HTMLButtonElement>('.sc-subj.more')].map((b) => b.dataset.help)).toEqual([
      'Show the other 2 drives this finding is about.', 'Show the other 2 timecode outputs this finding is about.',
    ]);
  });

  it('a route subject flashes its route; a subject with nothing to open is a label', async () => {
    publish(report([item({ id: 'rt-x', area: 'ROUTING', severity: 'warning', title: 'A route sends nothing', subjects: [
      { id: 'route:r1', label: 'KF·Dimmer → /dim', routeId: 'r1' }, { id: 'eng:2', label: 'ENG 3' },
    ] })]));
    renderPanel();
    expect(host.querySelector('span.sc-subj.static')!.textContent).toBe('ENG 3');
    await click(button('KF·Dimmer → /dim'));
    expect(calls.show).toEqual([{ route: 'r1' }]);
    expect(audit()).toEqual([]);
  });

  it('ACKNOWLEDGE moves a warning to ACKNOWLEDGED and the banner follows; UNDO brings it back', async () => {
    publish(report([
      item({ id: 'pb-tempo-off', area: 'PLAYBACK', severity: 'warning', title: 'TEMPO is at ×1.04, not ×1.00' }),
      item({ id: 'mcp-dev-tools', area: 'MCP', severity: 'info', title: 'Developer tools are open to models' }),
    ]));
    renderPanel();
    expect(host.querySelector('.sc-vword')!.textContent).toBe('NEEDS ATTENTION');
    const ack = button('ACKNOWLEDGE');
    expect(ack.dataset.help).toBe('Leave “TEMPO is at ×1.04, not ×1.00” for tonight: it stops counting toward the verdict until it changes (another song, route or port) or StruKture restarts. It stays listed under ACKNOWLEDGED, where UNDO brings it back. Never saved with the show.');
    await click(ack);
    expect(calls.acks).toEqual([`+${itemKey('pb-tempo-off', 'warning', [])}`]);
    expect(host.querySelector('.sc-vword')!.textContent).toBe('OK');
    expect(useShowCheck.getState().chip).toMatchObject({ verdict: 'OK', acknowledged: 1 });
    expect(areas()).toEqual(['MCP · 1 note']);
    const toggle = fold('ACKNOWLEDGED')!;
    expect(toggle.textContent).toBe('▸ ACKNOWLEDGED (1)');
    expect(toggle.dataset.help).toBe('Show the 1 warning acknowledged for tonight.');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(audit()).toEqual([]);
    await click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const section = host.querySelector('section[aria-label="ACKNOWLEDGED"]')!;
    expect(titles(section)).toEqual(['TEMPO is at ×1.04, not ×1.00']);
    expect(section.querySelector('li')!.className).toBe('sc-item sev-warning acknowledged');
    expect(buttons('ACKNOWLEDGE')).toHaveLength(0);
    const undo = button('UNDO');
    expect(undo.dataset.help).toBe('Count “TEMPO is at ×1.04, not ×1.00” toward the verdict again.');
    expect(audit()).toEqual([]);
    await click(undo);
    expect(calls.acks).toEqual([`+${itemKey('pb-tempo-off', 'warning', [])}`, `-${itemKey('pb-tempo-off', 'warning', [])}`]);
    expect(host.querySelector('.sc-vword')!.textContent).toBe('NEEDS ATTENTION');
    expect(fold('ACKNOWLEDGED')).toBeUndefined();
    expect(areas()).toEqual(['PLAYBACK · 1 warning', 'MCP · 1 note']);
  });

  it('a counted finding whose check could not run this time: still counted, saying it is the finding as last seen and why', () => {
    const why = 'the window is minimised — live readings pause while it is';
    publish(report([item({ id: 'tc-ltc-out-dead', area: 'TIMECODE', severity: 'problem', title: 'LTC out is not playing', stale: why })], {
      notChecked: [{ id: 'tc-ltc-out-dead', area: 'TIMECODE', title: 'LTC out is not playing', why }],
    }));
    renderPanel();
    expect(host.querySelector('.sc-vword')!.textContent).toBe('NOT READY');
    expect(areas()).toEqual(['TIMECODE · 1 problem']);
    expect(host.querySelector('.sc-stale')!.textContent).toBe(`Not checked again this time — ${why}. It counts as last seen until a check sees it gone.`);
    expect(audit()).toEqual([]);
    // a finding its check saw this time says nothing of the kind
    publish(report([item({ id: 'tc-ltc-out-dead', area: 'TIMECODE', severity: 'problem', title: 'LTC out is not playing' })]));
    expect(host.querySelector('.sc-stale')).toBeNull();
  });

  it('a problem has no ACKNOWLEDGE', () => {
    publish(report([item({ id: 'pb-stem-listen', area: 'PLAYBACK', severity: 'problem', title: 'STEMS ▶ LISTEN is on — the room hears DRUMS, not the mix' })]));
    renderPanel();
    expect(buttons('ACKNOWLEDGE')).toHaveLength(0);
  });

  it('BEING CONFIRMED: collapsed, then the pending findings dim with their countdown — they do not move the verdict', async () => {
    publish(report([item({ id: 'ds-no-players', area: 'DECKS & LIVE', severity: 'warning', title: 'No players on the DJ network', state: 'checking', confirmAt: Date.now() + 9000 })]));
    renderPanel();
    expect(host.querySelector('.sc-vword')!.textContent).toBe('OK');
    expect(areas()).toEqual([]);
    const toggle = fold('BEING CONFIRMED')!;
    expect(toggle.textContent).toBe('▸ BEING CONFIRMED (1)');
    expect(toggle.dataset.help).toBe('Show the 1 finding SHOW CHECK has just seen and is confirming — things that settle by themselves, like joining the DJ network. It does not count yet.');
    expect(titles()).toEqual([]);
    expect(audit()).toEqual([]);
    await click(toggle);
    expect(titles()).toEqual(['No players on the DJ network']);
    expect(host.querySelector('li.sc-item')!.className).toBe('sc-item sev-warning checking');
    expect(host.querySelector('.sc-since')!.textContent).toBe('checking again in 9 s');
    expect(buttons('ACKNOWLEDGE')).toHaveLength(0);
    expect(audit()).toEqual([]);
  });

  it('NOT CHECKED: collapsed, then each check with why and its fix', async () => {
    const midi: ShowFix = { label: 'START MIDI', help: 'Open MIDI now — the same as opening Settings › MIDI. Learned controls go live: a touched fader moves its control.', act: 'midi-start' };
    publish(report([], { notChecked: [
      { id: 'tc-mtc-out', area: 'TIMECODE', title: 'MTC output', why: 'the host did not answer in time — CHECK NOW again' },
      { id: 'pb-midi-controls', area: 'PLAYBACK', title: 'Learned MIDI controls', why: 'MIDI has not started', fix: midi },
    ] }));
    renderPanel();
    const toggle = fold('NOT CHECKED')!;
    expect(toggle.textContent).toBe('▸ NOT CHECKED (2)');
    expect(toggle.dataset.help).toBe('Show the 2 checks that apply to this show but could not run now, and why. They never count as OK.');
    await click(toggle);
    expect([...host.querySelectorAll('.sc-nc')].map((li) => li.textContent)).toEqual([
      'PLAYBACKLearned MIDI controls — MIDI has not startedSTART MIDI', 'TIMECODEMTC output — the host did not answer in time — CHECK NOW again',
    ]);
    expect(audit()).toEqual([]);
    await click(button('START MIDI'));
    expect(calls.fix).toEqual([[midi, 'Learned MIDI controls']]);
  });

  it('in the browser build: says what only the desktop app checks', () => {
    publish(report([], { browser: true, platform: '' }));
    renderPanel();
    expect(host.querySelector('.sc-vhost')!.textContent).toBe('StruKture 0.39.0 (build 153)browser page — timecode ports, network, decks and MCP are checked in the desktop app');
  });

  it('CHECK NOW: a deep operator run; CHECKING… and busy while a run is in flight', async () => {
    publish(report([]));
    renderPanel();
    const now = button('CHECK NOW');
    expect(now.dataset.help).toContain('including the slower reads');
    await click(now);
    expect(calls.run).toEqual([{ reason: 'check-now', deep: true, operator: true }]);
    act(() => useShowCheck.setState({ running: true }));
    const busy = button('CHECKING…');
    expect(busy.getAttribute('aria-disabled')).toBe('true');
    expect(busy.getAttribute('aria-busy')).toBe('true');
    expect(resolveHoverHelp(busy)!.disabledReason).toBe('SHOW CHECK is running — it takes a few seconds.');
    expect(caption()).toBe('checking…');
    expect(audit()).toEqual([]);
    await click(busy);
    expect(calls.run).toHaveLength(1);
    act(() => useShowCheck.setState({ running: false }));
    expect(caption()).toBe('checked 21:04:12 · every 30 s');
  });

  it('GUIDE opens the USER GUIDE at SHOW CHECK', async () => {
    publish(report([]));
    renderPanel();
    expect(button('GUIDE').dataset.help).toBe('Open the USER GUIDE at SHOW CHECK: what each verdict means, what the checks look at and what they cannot see.');
    await click(button('GUIDE'));
    expect(calls.guide).toBe(1);
  });

  it('opening the panel runs the slower reads only when the last deep run is older than a minute', async () => {
    publish(report([]));
    calls.deepAt = Date.now() - 30_000;
    await act(async () => { renderPanel(); await vi.dynamicImportSettled(); });
    expect(calls.run).toEqual([]);
    act(() => root.unmount());
    root = createRoot(host);
    calls.deepAt = Date.now() - 61_000;
    await act(async () => { renderPanel(); await vi.dynamicImportSettled(); });
    expect(calls.run).toEqual([{ reason: 'panel', deep: true, operator: true }]);
    expect(document.activeElement).toBe(document.body);
  });
});

describe('SHOW CHECK panel › this computer [0.40.0]', () => {
  it('the seven machine findings over a show with everything going wrong: their buttons show, every control has its hover help', async () => {
    const { showCtx, fxVolume, fxRoute, factoryRoutes, engines } = await import('@/engine/showChecks/fixtures');
    const { emptyMachine } = await import('@/engine/showChecks/derive');
    const { PROJECT_CHECKS } = await import('@/engine/showChecks/project');
    const { PLAYBACK_CHECKS } = await import('@/engine/showChecks/playback');
    const { OUTPUTS_CHECKS } = await import('@/engine/showChecks/outputs');
    const { DECKS_CHECKS } = await import('@/engine/showChecks/decks');
    const { evaluateShowChecks } = await import('@/engine/showCheck');
    const IDS = ['sys-disk-low', 'sys-cpu-high', 'sys-ui-stall', 'sys-host-slow', 'sys-capture-glitch', 'sys-audio-load', 'ess-cpu-high'];
    const defs = [...PROJECT_CHECKS, ...PLAYBACK_CHECKS, ...OUTPUTS_CHECKS, ...DECKS_CHECKS].filter((d) => IDS.includes(d.id));
    expect(defs.map((d) => d.id).sort()).toEqual([...IDS].sort());
    const perf = 100_000;
    const c = showCtx({
      S: { dests: [{ on: true, name: 'Wall', host: '10.0.0.9', port: '7000' }], tcOutOn: true },
      routes: { all: [...factoryRoutes(), fxRoute({ target: 'Wall' }), fxRoute({ target: 'Wall', curve: 'ess:rms', src: 'ESS·RMS' })], streaming: true },
      transport: { playing: true },
      es: { listen: true },
      tc: { nltc: true, engines: engines({ 2: { on: true, src: 'LTC (audio in)', follow: true } }), nativeLtc: { status: { state: 'running', device: 'LTC Interface', deviceType: 'ASIO', sampleRate: 48000, outputLatencyMs: 5, channels: 2, channel: 0, error: '', renderedFrames: 4800 } } },
      decks: { capture: { capturing: true, active: true, status: 'running', inputChannels: 2, source: 'system_loopback', devices: [] }, ess: { available: true, enabled: true, hearing: true, status: '', cpu: 120 } },
      integrations: { oscIn: { prefOn: true, on: true, port: 9010, portOpen: true } },
      needs: { disk: { volumes: [fxVolume({ freeBytes: 1.5 * 1024 ** 3 })] }, load: { now: 1, avg10: 1, avg60: 0.97, peak60: 1, seconds: 60, cores: 8 } },
      machine: {
        ...emptyMachine(), windowMs: 60_000, streamedMs: 50_000, heavy: ['importing songs'],
        pauses: [{ at: perf - 4000, ms: 1500, playing: true, cause: '', label: '' }, { at: perf - 12_000, ms: 1200, playing: true, cause: '', label: '' }], longestMs: 1500,
        host: { samples: 40, medianMs: 9, p95Ms: 450, maxMs: 2400, tcSlowShare: 0.3 }, oscInDropped: 7,
        capture: { ...emptyMachine().capture, running: true, gaps: 6, sinceMs: 40_000 }, ltcOut: { load: 0.5, xruns: 3 }, essDroppedSec: 2,
      },
    });
    // each one counted (its grace already over)
    const mem = new Map(defs.map((d) => [d.id, { firstSeen: perf - 60_000, lastSeen: perf - 1000, confirmed: true, last: { detail: '', fix: null } }]));
    const ev = evaluateShowChecks(defs, c, { mem, acks: {} });
    expect(ev.notChecked).toEqual([]);
    expect(ev.items.map((i) => [i.id, i.severity, i.state]).sort()).toEqual(IDS.map((id) => [id, 'problem', 'counted']).sort());
    publish(report(ev.items));
    renderPanel();
    for (const label of ['SHOW FOLDER', 'OPEN SETTINGS › MODELS & PROJECT', 'GUIDE', 'WHY (LOG)', 'OPEN OSC COMMANDS', 'OPEN REALTIME', 'OPEN SETTINGS › AUDIO', 'OPEN SETTINGS › TIMECODE', 'OPEN ESSENTIA', 'LISTEN OFF']) {
      expect([label, buttons(label).length > 0]).toEqual([label, true]);
    }
    expect(titles()).toEqual(expect.arrayContaining(['A drive the show writes to is full', 'The computer is at its limit while the show runs', 'StruKture keeps pausing while the show runs']));
    expect(audit()).toEqual([]);
  });
});
