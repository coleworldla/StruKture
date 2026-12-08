/** SHOW CHECK › PROJECT — the save, autosave, the set list [0.39.0], the drives the show writes to [0.40.0]. */
import type { ShowFix, ShowSubject } from '../showCheckStore';
import type { CheckDef, DiskRole, ShowCtx, ShowVolume } from './types';
import { DISK_FULL_BYTES, DISK_LOW_BYTES, dirnameOf, driveName, explorer, fmtBytes, osName } from './machine';
import { nameList, plural, skip, subject } from './util';

const HOST_LATE = 'the host did not answer in time — CHECK NOW again';

const MODELS: ShowFix = {
  label: 'OPEN SETTINGS › MODELS & PROJECT', show: { settings: 'models' },
  help: 'Open Settings › MODELS & PROJECT, where the StruKture home folder — its Projects and Songs folders — can be moved to another drive.',
};
const SAVE_AS_HERE: ShowFix = { label: 'SAVE AS…', act: 'save-as', help: 'Save the show to a new file on a drive that is connected — the save dialog opens. The current file stays as it was.' };

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const isAre = (n: number) => (n === 1 ? 'is' : 'are');

/** What the show writes on a drive, in words: each role on it with its path (a drive that is gone never holds the system's files). */
function rolePhrases(v: ShowVolume, os: string): string[] {
  const out: string[] = [];
  for (const r of v.roles) {
    const p = v.paths[r] ?? '';
    if (r === 'home') out.push(`the StruKture home folder (${p}) — each song's record, its stems and caches`);
    else if (r === 'project') out.push(`the show's file (${p})`);
    else if (r === 'system' && v.present) out.push(`${os} and StruKture's own files (${p})`);
  }
  return out;
}

/** SHOW FOLDER on a drive that is here: the home, else the show's folder, else the system's files. */
function showFolder(v: ShowVolume, mac: boolean): ShowFix | null {
  const os = osName(mac);
  const pick: [DiskRole, string | undefined, string][] = [
    ['home', v.paths.home, 'its Songs folder holds the stems and caches that take the most room'],
    ['project', v.paths.project ? dirnameOf(v.paths.project) : undefined, 'the show\'s own folder'],
    ['system', v.paths.system, `${os}'s own files and other programs' are usually what fills it`],
  ];
  const hit = pick.find(([r, p]) => v.roles.includes(r) && !!p);
  if (!hit) return null;
  const path = hit[1]!;
  return { label: 'SHOW FOLDER', act: 'reveal-folder', args: { path }, help: `Show ${path} in ${explorer(mac)} — ${hit[2]}.` };
}

/** a drive as a subject's key: its root lower-cased, without its trailing separator ('c:', '\\\\server\\share', '/volumes/stick', '/') */
const driveKey = (root: string) => root.toLowerCase().replace(/[\\/]+$/, '') || root.toLowerCase();

type DiskBranch = 'gone' | 'full' | 'low';
const BRANCH_RANK: Record<DiskBranch, number> = { gone: 0, full: 1, low: 2 };

/** One drive's sentence, title, fix and subject. */
function driveFinding(c: ShowCtx, v: ShowVolume, branch: DiskBranch): { sentence: string; title: string; fix: ShowFix; subject: ShowSubject } {
  const mac = c.mac;
  const os = osName(mac);
  const drive = driveName(v, mac);
  const phrases = rolePhrases(v, os);
  const what = `${cap(nameList(phrases, 3))} ${isAre(phrases.length)}`;
  const key = driveKey(v.root);
  if (branch === 'gone') {
    const project = v.roles.includes('project');
    // only the show's drive or the home's counts when it is gone (the system's own files are always here)
    const title = project ? 'The drive the show is saved on is not connected' : 'The drive of the StruKture home folder is not connected';
    const after = project ? 'so saving fails and every change exists only in this window. Plug the drive back in, or save the show onto a drive that is here.'
      : 'so a song\'s record, its stems and caches cannot be written. Plug the drive back in, or choose a StruKture home on a drive that is here in Settings › MODELS & PROJECT.';
    const fix = project ? SAVE_AS_HERE : MODELS;
    return { sentence: `${what} on ${drive}, which is not connected now, ${after}`, title, fix, subject: subject('drive', key, `${drive} · not connected`, fix) };
  }
  const free = fmtBytes(v.freeBytes, mac);
  const fix = showFolder(v, mac) ?? MODELS;
  const subj = subject('drive', key, `${drive} · ${free} free`, fix);
  if (branch === 'full') {
    const system = v.roles.includes('system');
    return {
      title: 'A drive the show writes to is full', fix, subject: subj,
      sentence: `${drive} has ${free} free of ${fmtBytes(v.totalBytes, mac)}. ${what} on it: a save, a song's record or a stem written there now can fail, and the changes then exist only in this window.${system ? ` ${os} itself slows down below 2 GB and can stop the window.` : ''} Make room on ${driveName(v, mac, false)} — empty the ${mac ? 'Trash' : 'Recycle Bin'}, remove old stems or recordings — or move the StruKture home to another drive in Settings › MODELS & PROJECT.`,
    };
  }
  return {
    title: 'A drive the show writes to is almost full', fix, subject: subj,
    sentence: `${drive} has ${free} free of ${fmtBytes(v.totalBytes, mac)}, and ${nameList(phrases, 3)} ${isAre(phrases.length)} on it. The stems of one song take a few hundred MB, so make room before doors — or move the StruKture home to another drive in Settings › MODELS & PROJECT.`,
  };
}

/** The show's name; `start` = at the start of a sentence. */
const showName = (c: ShowCtx, start = false) => c.project.name || (start ? 'The show' : 'the show');

/** A Date ms as the clock on the wall reads it (21:03). */
const clock = (ms: number): string => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/** What starts the songs by itself, and what it waits for (§3.0 autoChase). */
function follower(c: ShowCtx): { who: string; when: string } {
  if (c.tc.chasing && c.tc.deckFollow) return { who: 'timecode FOLLOW and DECK SYNC FOLLOW are', when: 'the house clock or the DJ starts' };
  if (c.tc.chasing) return { who: 'timecode FOLLOW is', when: 'the house clock starts' };
  return { who: 'DECK SYNC FOLLOW is', when: 'the DJ starts a track' };
}

export const PROJECT_CHECKS: CheckDef[] = [
  {
    // a save (Ctrl+S or the autosave, the same path) that failed in this window, with nothing saved since
    id: 'project-save-failed', area: 'PROJECT', title: 'The show could not be saved', severity: 'problem', reads: ['project'],
    gate: (c) => c.project.started && !!c.project.path && !c.project.loading,
    run: (c) => {
      const P = c.project;
      const f = P.saveFailure;
      // a failure the LOG restored from the previous session is not this window's
      if (!P.dirty || !f || f.at <= P.savedAt || f.at < c.pageStart) return null;
      const why = f.reason.trim() ? ` (${f.reason.trim()})` : '';
      const since = P.savedAt > 0 ? clock(P.savedAt) : 'it was opened';
      return {
        detail: `The last save of ${showName(c)} failed${why}. Every change since ${since} exists only in this window — if StruKture closes or the computer restarts, it is lost. Save it to a folder you know works.`,
        fix: { label: 'SAVE AS…', act: 'save-as', help: 'Save the show to a new file — the save dialog opens. The current file stays as it was.' },
        also: { label: 'WHY (LOG)', show: { logFilter: 'save failed' }, help: 'Open the LOG filtered to the save failures — the line says what the computer answered when StruKture tried to write the file.' },
      };
    },
  },
  {
    // scheduleAutosave returns early with autosave off: the changes wait for a save by hand
    id: 'project-unsaved-autosave-off', area: 'PROJECT', title: 'Unsaved changes — autosave is off', severity: 'warning', reads: ['project', 'settings'],
    gate: (c) => c.project.started && !!c.project.path && !c.project.loading && c.S.autosave === false,
    run: (c) => (!c.project.dirty ? null : {
      detail: `${showName(c, true)} has changes that are not in its file, and autosave is off, so nothing writes them for you. A crash or a closed window loses them.`,
      fix: { label: 'SAVE NOW', act: 'save', help: `Save ${showName(c)} in place now — the same as Ctrl+S. A rolling .bak keeps the save before it.` },
      also: { label: 'AUTOSAVE', show: { settings: 'models' }, help: 'Open Settings › MODELS & PROJECT, where Autosave (under PROJECT) writes the .struk in place 2 s after each edit burst.' },
    }),
    graceMs: 60000,
    // a save that failed already says the changes exist only in this window, and its SAVE AS… is the way out — SAVE NOW is the path that failed
    suppressedBy: ['project-save-failed'],
  },
  {
    // FOLLOW (timecode or DECK SYNC) has nothing to start
    id: 'set-list-empty', area: 'PROJECT', title: 'The set list is empty', severity: 'info', reads: ['project', 'songs', 'settings', 'timecode'],
    gate: (c) => c.project.started && !c.project.loading,
    run: (c) => {
      if (c.songs.list.length > 0) return null;
      const fix: ShowFix = { label: 'OPEN SET LIST', show: { setList: '' }, help: 'Open the SET LIST drawer — + Add songs to set picks audio files, + FROM LIBRARY brings songs back from the song library.' };
      if (!c.tc.autoChase) return { detail: 'There is nothing to play yet — add songs in SET LIST.', fix };
      const f = follower(c);
      return { severity: 'problem', reason: 'follow', detail: `There is nothing to play yet, and ${f.who} on — when ${f.when}, StruKture has no song to start. Add songs in SET LIST.`, fix };
    },
  },
  {
    // storage, not timing: a full or missing drive fails a save whether or not the show streams (Q5) [0.40.0]
    id: 'sys-disk-low', area: 'PROJECT', title: 'A drive the show writes to is almost full', severity: 'warning', reads: ['project'],
    needs: ['disk'],
    gate: (c) => c.native && c.hostHas.fsVolumes && c.project.started && !c.project.loading,
    run: (c) => {
      const d = c.needs.disk;
      if (!d) return skip(c.needs.timedOut.includes('disk') ? HOST_LATE : 'the drives the show writes to could not be read now — CHECK NOW again');
      const hits: { v: ShowVolume; branch: DiskBranch }[] = [];
      for (const v of d.volumes) {
        // a drive that is gone holds the home or the show (the system's own files are always here)
        if (!v.present) { if (v.roles.some((r) => r === 'home' || r === 'project')) hits.push({ v, branch: 'gone' }); continue; }
        if (v.totalBytes <= 0) continue;
        if (v.freeBytes < DISK_FULL_BYTES) hits.push({ v, branch: 'full' });
        else if (v.freeBytes < DISK_LOW_BYTES) hits.push({ v, branch: 'low' });
      }
      if (!hits.length) return null;
      hits.sort((a, b) => BRANCH_RANK[a.branch] - BRANCH_RANK[b.branch]);
      const parts = hits.map((h) => driveFinding(c, h.v, h.branch));
      const worst = hits[0].branch;
      const fix = parts[0].fix;
      return {
        severity: worst === 'low' ? 'warning' : 'problem',
        title: parts[0].title,
        reason: `${worst}:${hits.map((h) => `${h.branch}@${driveKey(h.v.root)}`).join(',')}`,
        detail: parts.slice(0, 3).map((p) => p.sentence).join(' ') + (parts.length > 3 ? ` ${plural(parts.length - 3, 'more drive')} too.` : ''),
        subjects: parts.map((p) => p.subject),
        fix,
        ...(fix.label === MODELS.label ? {} : { also: MODELS }),
      };
    },
  },
  {
    // [0.62.0] the public builds carry no trained weights: a project saved with BUNDLED runs PulseNet OFF there
    id: 'project-pulsenet-bundled-missing', area: 'PROJECT', title: 'PulseNet BUNDLED — not in this build', severity: 'warning', reads: ['project', 'settings'],
    gate: (c) => c.project.started && c.S.pulseModel === 'BUNDLED' && c.bundledPulseNet === false,
    run: () => ({
      detail: 'This project asks for the PulseNet model bundled with the app, and this build has none, so PulseNet runs OFF. Choose FILE and point it at a model of your own, or choose OFF.',
      fix: { label: 'OPEN SETTINGS › MODELS', show: { settings: 'models' }, help: 'Open Settings › MODELS & PROJECT and choose FILE or OFF for PulseNet.' },
    }),
  },
];
