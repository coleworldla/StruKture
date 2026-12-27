/**
 * STAGE DESIGN: what StruKture knows of EZY Stage Design, the lighting previz app on this computer, and the bakes it left.
 *
 * LIVE — while the panel is open, Stage Design is asked once a second (HTTP on 127.0.0.1; the port is in `link.json`) what
 * is open in it: the project, its fixture groups and their looks, whether it follows this playhead and sends DMX.
 * BAKE — the finished DMX of the songs lies in Documents\\StruKture\\Stage Design (stageDesignBake.ts). With PLAY BAKE on,
 * the active song's goes out with ROUTING's DMX frames (routing.setBakedDmx), whether the panel is open or not.
 *
 * Everything read here comes from outside: it is checked, and shown as text. Nothing is ever written to Stage Design.
 */
import { create } from 'zustand';
import { useApp, type Song } from '@/store/app';
import { fs, join } from '@/persist/fs';
import { sha256Hex } from '@/persist/hash';
import { usePrefs } from '@/persist/prefs';
import { log, logRepeat } from '@/log/log';
import { E } from './state';
import { fillerRunning } from './fillers';
import { setBakedDmx } from './routing';
import { makeBridgeHttp } from './bridgeHttp';
import { bakeOfSong, openBake, readBakeManifest, unpackBake, type BakeManifest, type OpenBake } from './stageDesignBake';

export interface BakeFile { path: string; manifest: BakeManifest }
/** What fixtures of a group can do besides the panel's own lanes. `marks`: values with a name; `span`: what 0 and 1 are, and in which unit. */
export interface StageParameter { name: string; group: string; marks: [number, string][]; span: [number, number, string] | null }
export interface StageGroup { name: string; fixtures: number; looks: { number: number; name: string }[]; parameters: StageParameter[] }
export interface StageDesignInfo {
  version: string;
  /** it follows this StruKture's playhead */
  linked: boolean;
  /** it sends DMX itself */
  sending: boolean;
  project: string | null;
  /** the id of the StruKture song that is open in it */
  song: string | null;
  groups: StageGroup[];
}
export interface StageDesignState {
  link: 'unknown' | 'closed' | 'open';
  info: StageDesignInfo | null;
  bakes: BakeFile[];
  /** the folder could be read at least once (it may still be empty) */
  scanned: boolean;
  /** why the active song's bake cannot be played; '' = it can, or there is none */
  problem: string;
  /** songs whose bake is in memory, ready to play */
  ready: string[];
}
export const useStageDesign = create<StageDesignState>(() => ({ link: 'unknown', info: null, bakes: [], scanned: false, problem: '', ready: [] }));

export const STAGE_DESIGN_FOLDER = 'Stage Design';
export const LINK_FORMAT = 'stage-design.link.1';
const RESCAN_MS = 4000;
const ASK_MS = 1000;
const MAX_JSON = 64 * 1024;
export const stageHttp = makeBridgeHttp();

export async function stageDesignDir(): Promise<string> {
  return join((await fs().specialPaths()).defaultHome, STAGE_DESIGN_FOLDER);
}

const activeSong = (): Song | null => { const a = useApp.getState(); return a.songs[a.activeSong] ?? null; };

// ---------- the bakes ----------

const read = new Map<string, { stamp: string; manifest: BakeManifest | null }>();
/** open bakes by the SHA-256 of their file */
const open = new Map<string, OpenBake>();
/** the bake each song plays now: a new one takes over only once it is read whole */
const playing = new Map<string, OpenBake>();
const failed = new Map<string, string>();

/** Read which bakes there are, then load the ones needed now. One run at a time; a call during one runs again after it. */
let scanning: Promise<void> | null = null, again = false;
export function refreshBakes(): Promise<void> {
  if (scanning) { again = true; return scanning; }
  scanning = (async () => { do { again = false; await scan(); await settle(); } while (again); })().finally(() => { scanning = null; });
  return scanning;
}

async function scan(): Promise<void> {
  try {
    const dir = await stageDesignDir();
    const files = (await fs().stat(dir)).exists ? (await fs().list(dir)).filter((f) => !f.isDir && /\.json$/i.test(f.name) && f.name !== 'link.json' && f.size <= MAX_JSON) : [];
    const bakes: BakeFile[] = [];
    for (const f of files) {
      const stamp = `${f.mtimeMs}:${f.size}`;
      let known = read.get(f.path);
      if (known?.stamp !== stamp) {
        let manifest: BakeManifest | null = null;
        try { manifest = readBakeManifest(JSON.parse(await fs().readText(f.path))); } catch { /* half written, or not JSON */ }
        read.set(f.path, known = { stamp, manifest });
      }
      if (known.manifest) bakes.push({ path: join(dir, known.manifest.dmx), manifest: known.manifest });
    }
    for (const path of read.keys()) if (!files.some((f) => f.path === path)) read.delete(path);
    const same = (list: readonly BakeFile[]) => list.map((b) => b.manifest.sha256 + b.manifest.made).join();
    const s = useStageDesign.getState();
    if (!s.scanned || same(s.bakes) !== same(bakes)) useStageDesign.setState({ bakes, scanned: true });
  } catch (e) {
    logRepeat('warn', 'stagedesign', 'stagedesign-folder', `STAGE DESIGN — its folder could not be read: ${(e as Error).message}`);
  }
}

/** The songs whose bake is wanted in memory: the active one, and the one after it, so that the next song starts lit. */
function wanted(): Song[] {
  const { songs, activeSong: at } = useApp.getState();
  return [songs[at], songs[at + 1]].filter((s): s is Song => !!s);
}

async function settle(): Promise<void> {
  const { bakes } = useStageDesign.getState();
  const songs = usePrefs.getState().stageDesignPlay ? wanted() : [];
  for (const id of playing.keys()) if (!songs.some((s) => s.id === id)) playing.delete(id);
  let problem = '';
  for (const song of songs) {
    const file = bakeOfSong(bakes, song);
    if (!file) { playing.delete(song.id); continue; }
    const why = await load(file);
    const bake = open.get(file.manifest.sha256);
    if (bake) playing.set(song.id, bake);
    if (why && song.id === activeSong()?.id) problem = why;
  }
  const used = new Set(playing.values());
  for (const [sha, bake] of open) if (!used.has(bake)) open.delete(sha);
  const s = useStageDesign.getState(), ready = [...playing.keys()];
  if (s.problem !== problem || s.ready.join() !== ready.join()) useStageDesign.setState({ problem, ready });
}

/** Bring a bake into memory; '' when it is there. One that is being written right now fails its check and is read again at the next scan. */
async function load(file: BakeFile): Promise<string> {
  const { sha256, unpacked, song } = file.manifest;
  if (open.has(sha256)) return '';
  try {
    const packed = await fs().readBinary(file.path);
    if ((await sha256Hex(packed)) !== sha256) throw new Error('its DMX file is not the one it was made with — bake it again');
    open.set(sha256, openBake(await unpackBake(packed, unpacked)));
    failed.delete(sha256);
    log('info', 'stagedesign', `BAKE of ${song.name} read · ${file.manifest.universes.length} universe${file.manifest.universes.length === 1 ? '' : 's'}`);
    return '';
  } catch (e) {
    const why = (e as Error).message;
    if (failed.get(sha256) !== why) { failed.set(sha256, why); log('warn', 'stagedesign', `BAKE of ${song.name} cannot be played: ${why}`); }
    return why;
  }
}

/** The bake that plays now: PLAY BAKE on, the song's bake read, and no filler over it. */
function current(): OpenBake | null {
  return usePrefs.getState().stageDesignPlay && E.songId && !fillerRunning() ? playing.get(E.songId) ?? null : null;
}
setBakedDmx({ at: (t) => current()?.at(t) ?? null, universes: () => current()?.universes ?? [] });

// ---------- the app itself ----------

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === 'string' ? v.slice(0, 200) : '');

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
function readParameters(v: unknown): StageParameter[] {
  const seen = new Set<string>(), named = (n: string) => !!n && !/[›>]/.test(n) && !seen.has(n) && !!seen.add(n);
  return (Array.isArray(v) ? v : []).filter(isObject).slice(0, 200).filter((p) => named(text(p.name).trim())).map((p) => ({
    name: text(p.name).trim(), group: text(p.group).trim(),
    marks: (Array.isArray(p.marks) ? p.marks : []).slice(0, 64).filter((m): m is [number, string] => Array.isArray(m) && finite(m[0]) && m[0] >= 0 && m[0] <= 1 && !!text(m[1]).trim()).map((m) => [m[0], text(m[1]).trim()]),
    span: Array.isArray(p.span) && finite(p.span[0]) && finite(p.span[1]) ? [p.span[0], p.span[1], text(p.span[2])] : null,
  }));
}

/** Stage Design's answer (`GET /api/strukture/plugin`), checked. Null when something else answers on that port. */
export function readStageInfo(v: unknown): StageDesignInfo | null {
  if (!isObject(v) || v.app !== 'EZY Stage Design') return null;
  const groups = (Array.isArray(v.groups) ? v.groups : []).filter(isObject).slice(0, 500).filter((g) => text(g.name).trim()).map((g) => ({
    name: text(g.name).trim(), fixtures: Number.isInteger(g.fixtures) ? (g.fixtures as number) : 0,
    looks: (Array.isArray(g.looks) ? g.looks : []).filter(isObject).filter((l) => Number.isInteger(l.number) && (l.number as number) >= 1 && (l.number as number) <= 99).map((l) => ({ number: l.number as number, name: text(l.name) })),
    parameters: readParameters(g.parameters),
  }));
  return { version: text(v.version), linked: v.linked === true, sending: v.sending === true, project: isObject(v.project) ? text(v.project.name) || null : null, song: text(v.song) || null, groups };
}

let address = '';
export async function askStageDesign(): Promise<void> {
  let info: StageDesignInfo | null = null;
  // a port that no longer answers may have changed: read it again
  for (const fresh of address ? [false, true] : [true]) {
    if (fresh) address = await readAddress();
    if (!address) break;
    const r = await stageHttp.request({ method: 'GET', url: `${address}/api/strukture/plugin`, timeoutMs: 2000 });
    if (r.ok) { try { info = readStageInfo(JSON.parse(r.body)); } catch { /* not ours */ } }
    if (info) break;
  }
  const link = info ? 'open' : 'closed', s = useStageDesign.getState();
  if (s.link !== link || JSON.stringify(s.info) !== JSON.stringify(info)) useStageDesign.setState({ link, info });
}

async function readAddress(): Promise<string> {
  try {
    const said: unknown = JSON.parse(await fs().readText(join(await stageDesignDir(), 'link.json')));
    const url = isObject(said) && said.format === LINK_FORMAT ? text(said.url) : '';
    return /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(url) ? url : '';        // this computer, and nothing else
  } catch { return ''; }
}

/** While the panel is open: ask Stage Design, and look for new bakes. Returns what ends it. */
export function watchStageDesign(): () => void {
  let on = true, timer: ReturnType<typeof setTimeout> | undefined, scanned = 0;
  const turn = async () => {
    try {
      await askStageDesign();
      if (performance.now() - scanned >= RESCAN_MS || !scanned) { scanned = performance.now(); await refreshBakes(); }
    } finally { if (on) timer = setTimeout(() => { void turn(); }, ASK_MS); }
  };
  void turn();
  return () => { on = false; clearTimeout(timer); };
}

let installed = false;
/** At start: with PLAY BAKE on, the bakes of the active song and the next are kept ready, panel or no panel. */
export function installStageDesign(): void {
  if (installed) return;
  installed = true;
  useApp.subscribe((s, p) => { if (s.activeSong !== p.activeSong || s.songs !== p.songs) void refreshBakes(); });
  usePrefs.subscribe((s, p) => { if (s.stageDesignPlay !== p.stageDesignPlay) void refreshBakes(); });
  setInterval(() => { if (usePrefs.getState().stageDesignPlay) void refreshBakes(); }, RESCAN_MS);
  if (usePrefs.getState().stageDesignPlay) void refreshBakes();
}

/** The songs of the set list that have no bake (fillers have none by nature). */
export function songsWithoutBake(songs: readonly Song[], bakes: readonly BakeFile[]): Song[] {
  return songs.filter((s) => !s.filler && !bakeOfSong(bakes, s));
}
