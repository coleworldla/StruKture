import { describe, expect, it } from 'vitest';
import { dirnameOf, diskRows, driveName, fmtBytes, fmtMs, groupVolumes, heavyJobs, machineReport, outputsInUse, type DiskRow } from './machine';
import { emptyMachine } from './derive';
import { fxApp, fxRoute, factoryRoutes, fxVolume, showCtx } from './fixtures';

/** 0.40.0 SHOW CHECK › this computer: the drives the show writes to, as the context reader asks and groups them. */
const GiB = 1024 ** 3;
const vol = (root: string, over: Record<string, unknown> = {}) => ({ path: '', present: true, root, label: 'Disk', kind: 'fixed', freeBytes: 100 * GiB, totalBytes: 500 * GiB, ...over });

describe('diskRows', () => {
  it('the home, the show\'s folder and the system — empty paths left out', () => {
    expect(diskRows({ home: 'C:\\Users\\fx\\Documents\\StruKture', projectPath: 'D:\\Shows\\Friday\\Friday.struk', system: 'C:\\Users\\fx\\AppData\\Local' })).toEqual([
      { role: 'home', path: 'C:\\Users\\fx\\Documents\\StruKture' },
      { role: 'project', path: 'D:\\Shows\\Friday', file: 'D:\\Shows\\Friday\\Friday.struk' },
      { role: 'system', path: 'C:\\Users\\fx\\AppData\\Local' },
    ]);
    expect(diskRows({ home: '', projectPath: '', system: '  ' })).toEqual([]);
    expect(diskRows({ home: '/Users/fx/Documents/StruKture', projectPath: '', system: '' }).map((r) => r.role)).toEqual(['home']);
  });

  it('the project row asks the .struk\'s folder; a show at a drive\'s root asks the root', () => {
    expect(diskRows({ home: '', projectPath: '/Volumes/Stick/Show.struk', system: '' })).toEqual([{ role: 'project', path: '/Volumes/Stick', file: '/Volumes/Stick/Show.struk' }]);
    expect(diskRows({ home: '', projectPath: 'E:\\Show.struk', system: '' })[0].path).toBe('E:\\');
    // a bare file name has no folder to ask
    expect(diskRows({ home: '', projectPath: 'Show.struk', system: '' })).toEqual([]);
  });

  it('dirnameOf, either separator', () => {
    expect(dirnameOf('C:\\Shows\\A.struk')).toBe('C:\\Shows');
    expect(dirnameOf('C:\\A.struk')).toBe('C:\\');
    expect(dirnameOf('/A.struk')).toBe('/');
    expect(dirnameOf('/Users/fx/A.struk')).toBe('/Users/fx');
    expect(dirnameOf('\\\\server\\share\\A.struk')).toBe('\\\\server\\share');
    expect(dirnameOf('A.struk')).toBe('');
  });

  it('never more than 16 rows', () => {
    // (three roles give three rows at most; the cap holds whatever is added later)
    expect(diskRows({ home: 'a/b', projectPath: 'c/d/e.struk', system: 'f/g' }).length).toBeLessThanOrEqual(16);
  });
});

describe('groupVolumes', () => {
  const rows: DiskRow[] = [
    { role: 'home', path: 'C:\\Users\\fx\\Documents\\StruKture' },
    { role: 'project', path: 'E:\\Shows', file: 'E:\\Shows\\Fixture.struk' },
    { role: 'system', path: 'C:\\Users\\fx\\AppData\\Local' },
  ];

  it('one volume per drive, case-insensitive, its roles and paths merged — the project path is the .struk itself', () => {
    const v = groupVolumes(rows, [vol('C:\\', { label: 'Windows' }), vol('E:\\', { kind: 'removable', label: 'SHOWS', freeBytes: GiB }), vol('c:\\')]);
    expect(v).toEqual([
      { root: 'C:\\', label: 'Windows', kind: 'fixed', present: true, freeBytes: 100 * GiB, totalBytes: 500 * GiB, roles: ['home', 'system'],
        paths: { home: 'C:\\Users\\fx\\Documents\\StruKture', system: 'C:\\Users\\fx\\AppData\\Local' } },
      { root: 'E:\\', label: 'SHOWS', kind: 'removable', present: true, freeBytes: GiB, totalBytes: 500 * GiB, roles: ['project'], paths: { project: 'E:\\Shows\\Fixture.struk' } },
    ]);
  });

  it('answers pair with the rows by index: a short list leaves the last rows out, a bad answer is skipped', () => {
    expect(groupVolumes(rows, [vol('C:\\')]).map((v) => v.roles)).toEqual([['home']]);
    expect(groupVolumes(rows, [null, 'x', vol('C:\\'), vol('', { present: false })]).map((v) => v.roles)).toEqual([['system']]);
    expect(groupVolumes(rows, 'not a list')).toEqual([]);
    expect(groupVolumes([], [vol('C:\\')])).toEqual([]);
  });

  it('a drive that is not connected stands as its own volume, never merged with a present one', () => {
    const v = groupVolumes(rows, [vol('C:\\'), vol('E:\\', { present: false, freeBytes: 0, totalBytes: 0, kind: 'nope' }), vol('C:\\')]);
    expect(v[1]).toMatchObject({ root: 'E:\\', present: false, freeBytes: 0, totalBytes: 0, kind: 'unknown', roles: ['project'] });
    // a stick that is gone, whose path the host reads on the system disk's root
    const mac: DiskRow[] = [{ role: 'home', path: '/Volumes/Stick/StruKture' }, { role: 'system', path: '/Users/fx/Library' }];
    expect(groupVolumes(mac, [vol('/', { present: false }), vol('/')]).map((x) => [x.root, x.present, x.roles])).toEqual([['/', false, ['home']], ['/', true, ['system']]]);
  });
});

describe('the words the machine checks share [0.40.0]', () => {
  it('fmtBytes: GB of 1024³ on Windows as File Explorer counts them, of 10⁹ on a Mac as Finder does', () => {
    expect(fmtBytes(400 * GiB, false)).toBe('400 GB');
    expect(fmtBytes(400 * GiB, true)).toBe('429 GB');
    expect(fmtBytes(8.54 * GiB, false)).toBe('8.5 GB');
    expect(fmtBytes(1.5e9, true)).toBe('1.5 GB');
    expect(fmtBytes(1.5e9, false)).toBe('1.4 GB');
    expect(fmtBytes(730 * 1024 ** 2, false)).toBe('730 MB');
    expect(fmtBytes(730e6, true)).toBe('730 MB');
    expect(fmtBytes(0, false)).toBe('0 MB');
  });

  it('fmtMs: whole ms under 10, tens of ms under a second, tenths of seconds after', () => {
    expect(fmtMs(0.2)).toBe('1 ms');
    expect(fmtMs(6.4)).toBe('6 ms');
    expect(fmtMs(344)).toBe('340 ms');
    expect(fmtMs(996)).toBe('1000 ms');
    expect(fmtMs(1234)).toBe('1.2 s');
    expect(fmtMs(12_000)).toBe('12.0 s');
  });

  it('driveName: Windows the root and its label, a share as it is; a Mac the volume\'s name', () => {
    expect(driveName({ root: 'C:\\', label: 'Windows' }, false)).toBe('C: (Windows)');
    expect(driveName({ root: 'C:\\', label: 'Windows' }, false, false)).toBe('C:');
    expect(driveName({ root: 'E:\\', label: '' }, false)).toBe('E:');
    expect(driveName({ root: '\\\\nas\\shows\\', label: '' }, false)).toBe('\\\\nas\\shows');
    expect(driveName({ root: '/Volumes/Stick', label: 'Stick' }, true)).toBe('Stick');
    expect(driveName({ root: '/', label: '' }, true)).toBe('/');
  });

  it('heavyJobs: in this order, at most four, the songs named in straight quotes', () => {
    const none = { stems: [], lyrics: false, stemEngine: false, essBatch: false, essSong: '', importing: false };
    expect(heavyJobs(none)).toEqual([]);
    expect(heavyJobs({ ...none, stems: ['Opener'] })).toEqual(['separating "Opener" into stems']);
    expect(heavyJobs({ ...none, stems: ['A', 'B'], essSong: 'C', importing: true })).toEqual(['separating "A" and "B" into stems', 'analysing "C" in ESSENTIA', 'importing songs']);
    expect(heavyJobs({ stems: ['A'], lyrics: true, stemEngine: true, essBatch: true, essSong: 'C', importing: true })).toEqual([
      'separating "A" into stems', 'transcribing lyrics', 'setting up the stem engine', 'analysing the set list in ESSENTIA',
    ]);
  });

  it('outputsInUse: user routes, a TRANSPORT app that is sent to, the realtime lanes with a destination, FOLLOW', () => {
    expect(outputsInUse(showCtx())).toBe(false);
    expect(outputsInUse(showCtx({ routes: { all: [...factoryRoutes(), fxRoute()] } }))).toBe(true);
    expect(outputsInUse(showCtx({ routes: { apps: [fxApp()] } }))).toBe(true);
    expect(outputsInUse(showCtx({ routes: { apps: [fxApp({ chase: true })] } }))).toBe(false);
    expect(outputsInUse(showCtx({ S: { natOsc: true, dests: [{ on: true, name: 'Wall', host: '10.0.0.9', port: '7000' }] } }))).toBe(true);
    expect(outputsInUse(showCtx({ ds: { on: true, follow: true } }))).toBe(true);
  });
});

describe('machineReport', () => {
  it('the fresh show: the load in percent, the drives with what they hold, a quiet minute', () => {
    const r = machineReport(showCtx());
    expect(r).toEqual({
      cpu: { now: 12, last10s: 15, lastMinute: 14, peak: 40, cores: 8 },
      drives: [{ drive: 'C: (Windows)', kind: 'fixed', present: true, freeBytes: 400 * GiB, totalBytes: 953 * GiB, uses: ['home', 'project', 'system'] }],
      pauses: { windowSec: 60, streamedSec: 0, slowSec: 0, count: 0, longestMs: 0, whileYouEdited: 0, whileLoading: 0, whileChecking: 0, rateSkips: [] },
      host: { samples: 0, medianMs: 0, p95Ms: 0, longestMs: 0, timecodeSlowPct: 0, oscInDropped: 0 },
      capture: null, ltcOut: null, essentia: null, busyWith: [],
    });
  });

  it('nothing read (the browser, a host that did not answer): null, never a pass', () => {
    const r = machineReport(showCtx({ native: false, needs: { disk: null, load: null } }));
    expect(r).toMatchObject({ cpu: null, drives: null, capture: null, ltcOut: null, essentia: null });
  });

  it('the pauses by what they overlapped, the skipped sends, the engine, the capture, LTC out, ESSENTIA and the heavy jobs', () => {
    const pause = (cause: '' | 'edit' | 'load' | 'check', ms = 400) => ({ at: 90_000, ms, playing: true, cause, label: cause === 'load' ? 'loading "A"' : '' });
    const c = showCtx({
      decks: { capture: { capturing: true, active: true, status: 'running', inputChannels: 2, source: 'dev:In', devices: [] }, ess: { available: true, enabled: true, hearing: true, status: '', cpu: 87.4 } },
      es: { listen: true }, S: { tcOutOn: true }, tc: { nltc: true },
      machine: {
        ...emptyMachine(), windowMs: 45_400, streamedMs: 30_600, slowMs: 12_400, pauses: [pause(''), pause('edit'), pause('edit'), pause('load', 1300), pause('check')], longestMs: 1300,
        rateSkips: [{ dest: 'Wall', hz: 60, skipped: 36, longestMs: 600 }],
        host: { samples: 120, medianMs: 6.4, p95Ms: 31.6, maxMs: 812.2, tcSlowShare: 0.034 }, oscInDropped: 4,
        capture: { running: true, juce: false, device: 'In', load: -1, sinceMs: 30_000, gaps: 2, overflows: 1, xruns: 0 },
        ltcOut: { load: 0.42, xruns: 1 }, essDroppedSec: 0.25, heavy: ['transcribing lyrics'],
      },
    });
    expect(machineReport(c)).toMatchObject({
      pauses: { windowSec: 45, streamedSec: 31, slowSec: 12, count: 5, longestMs: 1300, whileYouEdited: 2, whileLoading: 1, whileChecking: 1, rateSkips: [{ destination: 'Wall', skipped: 36 }] },
      host: { samples: 120, medianMs: 6, p95Ms: 32, longestMs: 812, timecodeSlowPct: 3, oscInDropped: 4 },
      capture: { gaps: 2, overflows: 1, xruns: 0, loadPct: null },
      ltcOut: { loadPct: 42, xruns: 1 },
      essentia: { cpuPct: 87, droppedSec: 0.3 },
      busyWith: ['transcribing lyrics'],
    });
  });

  it('a drive that is gone, on a Mac', () => {
    const r = machineReport(showCtx({ mac: true, needs: { disk: { volumes: [fxVolume({ root: '/Volumes/Stick', label: 'Stick', kind: 'removable', present: false, freeBytes: 0, totalBytes: 0, roles: ['project'] })] } } }));
    expect(r.drives).toEqual([{ drive: 'Stick', kind: 'removable', present: false, freeBytes: 0, totalBytes: 0, uses: ['project'] }]);
  });
});
