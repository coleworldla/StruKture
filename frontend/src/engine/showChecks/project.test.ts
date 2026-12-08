import { describe, expect, it } from 'vitest';
import { PROJECT_CHECKS } from './project';
import { engines, FX_NOW, fxVolume, NATIVE_SENTINEL, nativeSentinels, showCtx, type DeepPartial } from './fixtures';
import { isSkip } from './util';
import type { RawFinding, ShowCtx, ShowVolume, Skip } from './types';
import { itemKey, SHOW_ACTIONS, type ShowFix } from '../showCheckStore';
import { evaluateShowChecks } from '../showCheck';
import { SETTINGS_TABS } from '@/settings/settings';
import { PANEL_KEYS } from '@/dock/tree';
import { isGenericHelp } from '@/shell/hoverHelpContent';

/** 0.39.0 SHOW CHECK › PROJECT — the save, autosave and the set list (spec §3.1). */
const TARGET_KEYS = ['panel', 'lane', 'cue', 'fromBeat', 'toBeat', 'settings', 'logFilter', 'move', 'route', 'guide', 'setList', 'setListTc', 'unrealRow'];

/** The shape every finding keeps (§6.1): a real detail, SHOUTED buttons with specific help, real targets and actions. */
function expectShape(id: string, f: RawFinding): void {
  expect(f.detail.length, id).toBeGreaterThanOrEqual(40);
  expect(f.detail, id).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  const fixes = [f.fix, f.also, ...(f.subjects ?? []).map((s) => s.fix)].filter((x): x is ShowFix => !!x);
  for (const x of fixes) {
    expect(x.label, id).toBe(x.label.toUpperCase());
    expect(x.help.length, `${id} · ${x.label}`).toBeGreaterThanOrEqual(30);
    expect(isGenericHelp(x.help), `${id} · ${x.label}`).toBe(false);
    expect(!!(x.show || x.act), `${id} · ${x.label}`).toBe(true);
    for (const k of Object.keys(x.show ?? {})) expect(TARGET_KEYS, id).toContain(k);
    if (x.show?.settings) expect(SETTINGS_TABS.map(([v]) => v as string), id).toContain(x.show.settings);
    if (x.show?.panel) expect(PANEL_KEYS, id).toContain(x.show.panel);
    if (x.act) expect(SHOW_ACTIONS, id).toContain(x.act);
    if (x.disabledWhilePlaying !== undefined) expect(x.disabledWhilePlaying.length, id).toBeGreaterThan(0);
  }
}

const def = (id: string) => {
  const d = PROJECT_CHECKS.find((x) => x.id === id);
  if (!d) throw new Error(`no check ${id}`);
  return d;
};
/** 'gated' when the gate is false, else what run returns */
const check = (id: string, c: ShowCtx): RawFinding | Skip | null | 'gated' => (def(id).gate(c) ? def(id).run(c) : 'gated');
/** the finding (shape-checked), or a throw */
function finding(id: string, c: ShowCtx): RawFinding {
  const r = check(id, c);
  if (!r || r === 'gated' || isSkip(r)) throw new Error(`${id}: no finding (${JSON.stringify(r)})`);
  expectShape(id, r);
  return r;
}
const sev = (id: string, f: RawFinding) => f.severity ?? def(id).severity;
const clock = (ms: number) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

const FAILED: DeepPartial<ShowCtx> = { project: { dirty: true, saveFailure: { at: FX_NOW - 5000, reason: 'Access is denied' } } };
const chasing: DeepPartial<ShowCtx> = { tc: { engines: engines({ 1: { on: true, src: 'MTC (MIDI device)', follow: true } }) } };

describe('SHOW CHECK › PROJECT', () => {
  it('has the three checks of §3.1 and the drives the show writes to [0.40.0], with their base severities, each reading its slices', () => {
    expect(PROJECT_CHECKS.map((d) => [d.id, d.area, d.severity])).toEqual([
      ['project-save-failed', 'PROJECT', 'problem'],
      ['project-unsaved-autosave-off', 'PROJECT', 'warning'],
      ['set-list-empty', 'PROJECT', 'info'],
      ['sys-disk-low', 'PROJECT', 'warning'],
      ['project-pulsenet-bundled-missing', 'PROJECT', 'warning'],
    ]);
    for (const d of PROJECT_CHECKS) expect(d.reads.length, d.id).toBeGreaterThan(0);
  });

  it('a fresh show finds nothing (autosave is on, so its check does not apply)', () => {
    const c = showCtx();
    expect(PROJECT_CHECKS.map((d) => [d.id, check(d.id, c)])).toEqual([['project-save-failed', null], ['project-unsaved-autosave-off', 'gated'], ['set-list-empty', null], ['sys-disk-low', null], ['project-pulsenet-bundled-missing', 'gated']]);
  });

  describe('project-save-failed', () => {
    it('is not in use without a started project with a location, or while one loads', () => {
      expect(check('project-save-failed', showCtx(FAILED, { project: { started: false } }))).toBe('gated');
      expect(check('project-save-failed', showCtx(FAILED, { project: { path: '' } }))).toBe('gated');
      expect(check('project-save-failed', showCtx(FAILED, { project: { loading: true } }))).toBe('gated');
    });

    it('a save that failed in this window, with changes since: a problem with SAVE AS… and the LOG lines', () => {
      const c = showCtx(FAILED);
      const f = finding('project-save-failed', c);
      expect(sev('project-save-failed', f)).toBe('problem');
      expect(f.title ?? def('project-save-failed').title).toBe('The show could not be saved');
      expect(f.detail).toBe(`The last save of Fixture failed (Access is denied). Every change since ${clock(c.project.savedAt)} exists only in this window — if StruKture closes or the computer restarts, it is lost. Save it to a folder you know works.`);
      expect(f.fix).toMatchObject({ label: 'SAVE AS…', act: 'save-as' });
      expect(f.fix?.disabledWhilePlaying).toBeUndefined();
      expect(f.also).toMatchObject({ label: 'WHY (LOG)', show: { logFilter: 'save failed' } });
      expect(f.subjects ?? []).toEqual([]);
      expect(def('project-save-failed').graceMs ?? 0).toBe(0);
    });

    it('no text after "save failed" and never saved: the detail says so plainly', () => {
      const f = finding('project-save-failed', showCtx(FAILED, { project: { savedAt: 0, name: '', saveFailure: { at: FX_NOW - 5000, reason: '' } } }));
      expect(f.detail).toMatch(/^The last save of the show failed\. Every change since it was opened exists only in this window/);
    });

    it('near misses: saved since, nothing unsaved, no failure, or a failure the LOG restored from the previous session', () => {
      expect(check('project-save-failed', showCtx(FAILED, { project: { savedAt: FX_NOW - 1000 } }))).toBeNull();
      expect(check('project-save-failed', showCtx(FAILED, { project: { dirty: false } }))).toBeNull();
      expect(check('project-save-failed', showCtx({ project: { dirty: true, saveFailure: null } }))).toBeNull();
      const c = showCtx(FAILED, { project: { savedAt: 0, saveFailure: { at: FX_NOW - 200_000, reason: 'Access is denied' } } });
      expect(c.project.saveFailure!.at).toBeLessThan(c.pageStart);
      expect(check('project-save-failed', c)).toBeNull();
    });
  });

  describe('project-unsaved-autosave-off', () => {
    const OFF: DeepPartial<ShowCtx> = { S: { autosave: false }, project: { dirty: true } };

    it('is not in use while autosave is on, or without a project with a location', () => {
      expect(check('project-unsaved-autosave-off', showCtx({ project: { dirty: true } }))).toBe('gated');
      expect(check('project-unsaved-autosave-off', showCtx(OFF, { project: { path: '' } }))).toBe('gated');
      expect(check('project-unsaved-autosave-off', showCtx(OFF, { project: { loading: true } }))).toBe('gated');
      expect(check('project-unsaved-autosave-off', showCtx(OFF, { project: { started: false } }))).toBe('gated');
    });

    it('unsaved changes with autosave off: a warning after 60 s, SAVE NOW and the Autosave row', () => {
      const f = finding('project-unsaved-autosave-off', showCtx(OFF));
      expect(sev('project-unsaved-autosave-off', f)).toBe('warning');
      expect(f.title ?? def('project-unsaved-autosave-off').title).toBe('Unsaved changes — autosave is off');
      expect(f.detail).toBe('Fixture has changes that are not in its file, and autosave is off, so nothing writes them for you. A crash or a closed window loses them.');
      expect(f.fix).toMatchObject({ label: 'SAVE NOW', act: 'save' });
      expect(f.also).toMatchObject({ label: 'AUTOSAVE', show: { settings: 'models' } });
      expect(def('project-unsaved-autosave-off').graceMs).toBe(60000);
      expect(finding('project-unsaved-autosave-off', showCtx(OFF, { project: { name: '' } })).detail).toMatch(/^The show has changes/);
    });

    it('near miss: nothing unsaved', () => {
      expect(check('project-unsaved-autosave-off', showCtx({ S: { autosave: false } }))).toBeNull();
    });

    it('a save that failed is the one item: its SAVE AS… is the way out, SAVE NOW would take the path that failed', () => {
      const ev = evaluateShowChecks(PROJECT_CHECKS, showCtx(OFF, FAILED), { mem: new Map(), acks: {} });
      expect(ev.items.map((i) => i.id)).toEqual(['project-save-failed']);
      expect(evaluateShowChecks(PROJECT_CHECKS, showCtx(OFF), { mem: new Map(), acks: {} }).items.map((i) => i.id)).toEqual(['project-unsaved-autosave-off']);
    });
  });

  describe('set-list-empty', () => {
    const EMPTY: DeepPartial<ShowCtx> = { songs: { list: [], data: {} } };

    it('is not in use without a project, or while one loads', () => {
      expect(check('set-list-empty', showCtx(EMPTY, { project: { started: false } }))).toBe('gated');
      expect(check('set-list-empty', showCtx(EMPTY, { project: { loading: true } }))).toBe('gated');
    });

    it('an empty set list is a note that opens SET LIST', () => {
      const c = showCtx(EMPTY);
      expect(c.tc.autoChase).toBe(false);
      const f = finding('set-list-empty', c);
      expect(sev('set-list-empty', f)).toBe('info');
      expect(f.title ?? def('set-list-empty').title).toBe('The set list is empty');
      expect(f.detail).toBe('There is nothing to play yet — add songs in SET LIST.');
      expect(f.fix).toMatchObject({ label: 'OPEN SET LIST', show: { setList: '' } });
      expect(f.fix?.act).toBeUndefined();
    });

    it('a problem while FOLLOW would start the songs: timecode, DECK SYNC or both', () => {
      const tc = finding('set-list-empty', showCtx(EMPTY, chasing));
      expect(sev('set-list-empty', tc)).toBe('problem');
      expect(tc.detail).toBe('There is nothing to play yet, and timecode FOLLOW is on — when the house clock starts, StruKture has no song to start. Add songs in SET LIST.');
      const deck = finding('set-list-empty', showCtx(EMPTY, { ds: { on: true, follow: true } }));
      expect(sev('set-list-empty', deck)).toBe('problem');
      expect(deck.detail).toMatch(/DECK SYNC FOLLOW is on — when the DJ starts a track,/);
      expect(finding('set-list-empty', showCtx(EMPTY, { ds: { mix: true, follow: true } })).severity).toBe('problem');
      expect(finding('set-list-empty', showCtx(EMPTY, chasing, { ds: { on: true, follow: true } })).detail).toMatch(/timecode FOLLOW and DECK SYNC FOLLOW are on — when the house clock or the DJ starts,/);
    });

    it('near misses: a song in the set; FOLLOW without DECK SYNC or MIX, or in the browser, leaves it a note', () => {
      expect(check('set-list-empty', showCtx(chasing))).toBeNull();
      expect(sev('set-list-empty', finding('set-list-empty', showCtx(EMPTY, { ds: { follow: true } })))).toBe('info');
      expect(sev('set-list-empty', finding('set-list-empty', showCtx(EMPTY, chasing, { native: false })))).toBe('info');
    });
  });

  describe('sys-disk-low [0.40.0]', () => {
    const GiB = 1024 ** 3;
    const disk = (...volumes: ShowVolume[]): DeepPartial<ShowCtx> => ({ needs: { disk: { volumes } } });
    const HOME = 'the StruKture home folder (C:\\Users\\fx\\Documents\\StruKture) — each song\'s record, its stems and caches';
    const ALL3 = `${HOME}, the show's file (C:\\Shows\\Fixture.struk) and Windows and StruKture's own files (C:\\Users\\fx\\AppData\\Local)`;
    const MOVE = ' or move the StruKture home to another drive in Settings › MODELS & PROJECT.';
    const title = (f: RawFinding) => f.title ?? def('sys-disk-low').title;

    it('in use in the desktop app with a show open, on a host that reads drives; it asks for them', () => {
      expect(check('sys-disk-low', showCtx({ native: false }))).toBe('gated');
      expect(check('sys-disk-low', showCtx({ hostHas: { fsVolumes: false } }))).toBe('gated');
      expect(check('sys-disk-low', showCtx({ project: { started: false } }))).toBe('gated');
      expect(check('sys-disk-low', showCtx({ project: { loading: true } }))).toBe('gated');
      // a show not saved yet still has the home and the system drive
      expect(check('sys-disk-low', showCtx({ project: { path: '' } }))).toBeNull();
      // storage, not a live reading: it counts at once, holds nothing, and is judged while minimised too
      const d = def('sys-disk-low');
      expect([d.needs, d.graceMs ?? 0, d.holdMs ?? 0, !!d.live]).toEqual([['disk'], 0, 0, false]);
    });

    it('the drives not read: NOT CHECKED, saying whether the host was late', () => {
      expect(check('sys-disk-low', showCtx({ needs: { disk: null } }))).toEqual({ skip: 'the drives the show writes to could not be read now — CHECK NOW again' });
      expect(check('sys-disk-low', showCtx({ needs: { disk: null, timedOut: ['disk'] } }))).toEqual({ skip: 'the host did not answer in time — CHECK NOW again' });
    });

    it('under 10 GB free: a warning naming what is on the drive, SHOW FOLDER on the home, the drive as its subject', () => {
      const f = finding('sys-disk-low', showCtx(disk(fxVolume({ freeBytes: 8.54 * GiB }))));
      expect(sev('sys-disk-low', f)).toBe('warning');
      expect(title(f)).toBe('A drive the show writes to is almost full');
      expect(f.detail).toBe(`C: (Windows) has 8.5 GB free of 953 GB, and ${ALL3} are on it. The stems of one song take a few hundred MB, so make room before doors —${MOVE}`);
      const show = { label: 'SHOW FOLDER', act: 'reveal-folder', args: { path: 'C:\\Users\\fx\\Documents\\StruKture' }, help: 'Show C:\\Users\\fx\\Documents\\StruKture in File Explorer — its Songs folder holds the stems and caches that take the most room.' };
      expect(f.fix).toEqual(show);
      expect(f.also).toMatchObject({ label: 'OPEN SETTINGS › MODELS & PROJECT', show: { settings: 'models' } });
      expect(f.subjects).toEqual([{ id: 'drive:c:', label: 'C: (Windows) · 8.5 GB free', fix: show }]);
    });

    it('under 2 GB free: a problem — saves can fail, Windows itself slows down; the Recycle Bin', () => {
      const f = finding('sys-disk-low', showCtx(disk(fxVolume({ freeBytes: 1.5 * GiB }))));
      expect(sev('sys-disk-low', f)).toBe('problem');
      expect(title(f)).toBe('A drive the show writes to is full');
      expect(f.detail).toBe(`C: (Windows) has 1.5 GB free of 953 GB. ${ALL3.charAt(0).toUpperCase()}${ALL3.slice(1)} are on it: a save, a song's record or a stem written there now can fail, and the changes then exist only in this window. Windows itself slows down below 2 GB and can stop the window. Make room on C: — empty the Recycle Bin, remove old stems or recordings —${MOVE}`);
      // a drive without the system's files says nothing of the system
      const d = finding('sys-disk-low', showCtx(disk(fxVolume({ freeBytes: 30 * GiB, roles: ['system'] }), fxVolume({ root: 'D:\\', label: 'Data', freeBytes: 0.5 * GiB, roles: ['home'], paths: { home: 'D:\\StruKture' } }))));
      expect(d.detail).toBe(`D: (Data) has 512 MB free of 953 GB. The StruKture home folder (D:\\StruKture) — each song's record, its stems and caches is on it: a save, a song's record or a stem written there now can fail, and the changes then exist only in this window. Make room on D: — empty the Recycle Bin, remove old stems or recordings —${MOVE}`);
      expect(d.subjects?.map((s) => s.id)).toEqual(['drive:d:']);
    });

    it('the drive the show is saved on is not connected: a problem, SAVE AS… onto a drive that is here', () => {
      const gone = fxVolume({ root: 'E:\\', label: '', kind: 'removable', present: false, freeBytes: 0, totalBytes: 0, roles: ['project'], paths: { project: 'E:\\Friday.struk' } });
      const f = finding('sys-disk-low', showCtx(disk(fxVolume({ roles: ['home', 'system'] }), gone)));
      expect(sev('sys-disk-low', f)).toBe('problem');
      expect(title(f)).toBe('The drive the show is saved on is not connected');
      expect(f.detail).toBe('The show\'s file (E:\\Friday.struk) is on E:, which is not connected now, so saving fails and every change exists only in this window. Plug the drive back in, or save the show onto a drive that is here.');
      expect(f.fix).toMatchObject({ label: 'SAVE AS…', act: 'save-as' });
      expect(f.also).toMatchObject({ label: 'OPEN SETTINGS › MODELS & PROJECT' });
      expect(f.subjects).toEqual([{ id: 'drive:e:', label: 'E: · not connected', fix: f.fix }]);
    });

    it('the home\'s drive gone: a problem, choose a home that is here in MODELS & PROJECT', () => {
      const home = fxVolume({ root: 'D:\\', label: '', present: false, freeBytes: 0, totalBytes: 0, roles: ['home'], paths: { home: 'D:\\StruKture' } });
      const f = finding('sys-disk-low', showCtx(disk(fxVolume({ roles: ['project', 'system'] }), home)));
      expect(title(f)).toBe('The drive of the StruKture home folder is not connected');
      expect(f.detail).toBe('The StruKture home folder (D:\\StruKture) — each song\'s record, its stems and caches is on D:, which is not connected now, so a song\'s record, its stems and caches cannot be written. Plug the drive back in, or choose a StruKture home on a drive that is here in Settings › MODELS & PROJECT.');
      expect(f.fix).toMatchObject({ label: 'OPEN SETTINGS › MODELS & PROJECT', show: { settings: 'models' } });
      expect(f.also).toBeUndefined();
      // the system's own files are always here: a system drive the host could not read is not "gone"
      expect(check('sys-disk-low', showCtx(disk(fxVolume({ roles: ['home', 'project'] }), fxVolume({ root: 'C:\\', present: false, roles: ['system'] }))))).toBeNull();
    });

    it('worst first: a gone drive, then a full one, then a low one; at most three sentences', () => {
      const v = (root: string, free: number, over: Partial<ShowVolume> = {}) => fxVolume({ root, label: '', freeBytes: free * GiB, roles: ['home'], paths: { home: `${root}StruKture` }, ...over });
      const f = finding('sys-disk-low', showCtx(disk(v('C:\\', 5), v('D:\\', 1), v('E:\\', 0, { present: false, totalBytes: 0 }), v('F:\\', 8))));
      expect(f.subjects?.map((s) => s.id)).toEqual(['drive:e:', 'drive:d:', 'drive:c:', 'drive:f:']);
      expect(f.detail).toMatch(/^The StruKture home folder \(E:\\StruKture\) — each song's record, its stems and caches is on E:, which is not connected now/);
      expect(f.detail).toMatch(/ 1 more drive too\.$/);
      expect(f.detail).not.toContain('F:');
      expect(f.reason).toBe('gone:gone@e:,full@d:,low@c:,low@f:');
    });

    it('SHOW FOLDER shows the home, else the show\'s folder, else the system\'s files', () => {
      const fixOf = (over: Partial<ShowVolume>) => finding('sys-disk-low', showCtx(disk(fxVolume({ freeBytes: 5 * GiB, ...over })))).fix;
      expect(fixOf({ roles: ['system', 'project'] })).toMatchObject({ args: { path: 'C:\\Shows' }, help: 'Show C:\\Shows in File Explorer — the show\'s own folder.' });
      expect(fixOf({ roles: ['system'] })).toMatchObject({ args: { path: 'C:\\Users\\fx\\AppData\\Local' }, help: 'Show C:\\Users\\fx\\AppData\\Local in File Explorer — Windows\'s own files and other programs\' are usually what fills it.' });
    });

    it('a Mac: decimal GB as Finder counts them, the volume by its name, the Trash, macOS', () => {
      const mac = fxVolume({ root: '/', label: 'Macintosh HD', freeBytes: 1.5e9, totalBytes: 500e9, paths: { home: '/Users/fx/Documents/StruKture', project: '/Users/fx/Shows/Fixture.struk', system: '/Users/fx/Library/Application Support' } });
      const f = finding('sys-disk-low', showCtx({ mac: true }, disk(mac)));
      expect(f.detail).toMatch(/^Macintosh HD has 1\.5 GB free of 500 GB\. /);
      expect(f.detail).toContain('macOS and StruKture\'s own files (/Users/fx/Library/Application Support)');
      expect(f.detail).toContain(' macOS itself slows down below 2 GB');
      expect(f.detail).toContain('Make room on Macintosh HD — empty the Trash,');
      expect(f.fix?.help).toBe('Show /Users/fx/Documents/StruKture in Finder — its Songs folder holds the stems and caches that take the most room.');
      expect(f.subjects?.map((s) => [s.id, s.label])).toEqual([['drive:/', 'Macintosh HD · 1.5 GB free']]);
      const stick = fxVolume({ root: '/Volumes/Stick', label: 'Stick', kind: 'removable', present: false, freeBytes: 0, totalBytes: 0, roles: ['project'], paths: { project: '/Volumes/Stick/Show.struk' } });
      expect(finding('sys-disk-low', showCtx({ mac: true }, disk(mac, stick))).subjects?.[0].id).toBe('drive:/volumes/stick');
    });

    it('the title carries no number, and ACKNOWLEDGE keys stay the same while the free space moves', () => {
      const a = finding('sys-disk-low', showCtx(disk(fxVolume({ freeBytes: 8.5 * GiB }))));
      const b = finding('sys-disk-low', showCtx(disk(fxVolume({ freeBytes: 7.25 * GiB }))));
      for (const f of [a, b]) expect(title(f)).not.toMatch(/\d/);
      expect(itemKey('sys-disk-low', sev('sys-disk-low', a), a.subjects ?? [])).toBe(itemKey('sys-disk-low', sev('sys-disk-low', b), b.subjects ?? []));
      expect(a.reason).toBe(b.reason);
    });
  });

  it('no text the host wrote reaches a finding (the save failure\'s own text is shown on purpose)', () => {
    const cases: [string, DeepPartial<ShowCtx>][] = [
      ['project-save-failed', FAILED],
      ['project-unsaved-autosave-off', { S: { autosave: false }, project: { dirty: true } }],
      ['set-list-empty', { songs: { list: [], data: {} }, ...chasing }],
      ['sys-disk-low', { needs: { disk: { volumes: [fxVolume({ freeBytes: 1024 ** 3 })] } } }],
    ];
    for (const [id, over] of cases) {
      const f = finding(id, showCtx(nativeSentinels(), over));
      expect(JSON.stringify(f), id).not.toContain(NATIVE_SENTINEL);
    }
  });

  // [0.62.0] the public builds carry no trained weights
  describe('project-pulsenet-bundled-missing', () => {
    const on = showCtx({ project: { started: true }, S: { pulseModel: 'BUNDLED' }, bundledPulseNet: false });

    it('warns when the project asks for BUNDLED and this build has no bundled model, and points at Settings › MODELS', () => {
      const f = finding('project-pulsenet-bundled-missing', on);
      expect(sev('project-pulsenet-bundled-missing', f)).toBe('warning');
      expect(f).toMatchObject({ fix: { show: { settings: 'models' } } });
      expect(f.detail).toContain('this build has none, so PulseNet runs OFF');
    });

    it('stays quiet when the build has the model, when it is not known yet, without BUNDLED or before a project starts', () => {
      for (const b of [true, null]) expect(check('project-pulsenet-bundled-missing', { ...on, bundledPulseNet: b })).toBe('gated');
      expect(check('project-pulsenet-bundled-missing', showCtx({ S: { pulseModel: 'OFF' }, bundledPulseNet: false }))).toBe('gated');
      expect(check('project-pulsenet-bundled-missing', showCtx({ project: { started: false }, S: { pulseModel: 'BUNDLED' }, bundledPulseNet: false }))).toBe('gated');
    });
  });
});
