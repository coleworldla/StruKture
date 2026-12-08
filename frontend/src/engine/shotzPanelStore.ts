/**
 * The SHOTZ panel's state [0.61.0]: what StruKture last read through SHOTZ's control link (shotzLink.ts) - the open
 * show, its cameras, which SHOTZ song is which StruKture song, the active song's cut list - and the PROPOSALS: cuts a
 * model (shotz_propose_cuts) or the operator lays out per song, shown as ghosts and changed here. Nothing reaches SHOTZ
 * until the operator presses SEND TO SHOTZ (Cole, 2026-11-19: "Review, then send"); a model has no tool that sends.
 *
 * Proposals are kept for the session (switching songs, closing the panel); once sent, the cuts are SHOTZ's, in its show.
 * Every read that fails and every proposal and send is one LOG line under `shotz`.
 */
import { create } from 'zustand';
import { useApp, type Song } from '@/store/app';
import { log, logRepeat } from '@/log/log';
import { E, songDataFor } from './state';
import { callShotz, readLinkConfig, ShotzLinkError, ShotzToolError, type LinkConfig, type LinkIo, type LinkProblem } from './shotzLink';
import { cameraRuns, checkProposal, clock, cutsReplaced, matchShotzSong, proposalWarnings, sendCalls, type HeardNote, type Proposal, type ProposedCut, type SendMode, type ShotzCamera, type ShotzCut, type ShotzSongDetail, type ShotzSongLink } from './shotzCuts';

export interface ShotzShow { name: string; file: string | null; armed: boolean; unsaved: boolean }

export interface ShotzPanelState {
  /** idle: not read yet · checking · ok: the link answered · problem: see `problem` */
  status: 'idle' | 'checking' | 'ok' | 'problem';
  problem: { kind: LinkProblem | 'tool'; message: string } | null;
  show: ShotzShow | null;
  cameras: ShotzCamera[];
  /** every SHOTZ song with its link to StruKture (Song.sync), as last read */
  links: ShotzSongLink[];
  /** the active song in SHOTZ: its SHOTZ id (null + why when it has none) and its cut list as last read */
  song: { songId: string; shotzId: string | null; why: string | null; detail: ShotzSongDetail | null } | null;
  /** per StruKture song id */
  proposals: Record<string, Proposal>;
  busy: 'refresh' | 'send' | null;
  lastSend: { songId: string; at: number; added: number; replaced: number; message: string; ok: boolean } | null;
  /** the operator's last camera change on a cut SHOTZ holds (setShotzCutCamera) */
  lastEdit: { songId: string; at: number; message: string; ok: boolean } | null;
  checkedAt: number;
}

const initial: ShotzPanelState = { status: 'idle', problem: null, show: null, cameras: [], links: [], song: null, proposals: {}, busy: null, lastSend: null, lastEdit: null, checkedAt: 0 };
export const useShotzPanel = create<ShotzPanelState>(() => ({ ...initial }));
const set = (patch: Partial<ShotzPanelState> | ((s: ShotzPanelState) => Partial<ShotzPanelState>)) => useShotzPanel.setState(patch);

/** Tests (and only tests) give the link another host. */
let io: LinkIo | undefined;
export function setShotzIo(next: LinkIo | undefined): void { io = next; }
export function resetShotzPanel(): void { useShotzPanel.setState({ ...initial, proposals: {} }); }

/** The active song in StruKture. */
export function activeSong(): Song | null {
  const a = useApp.getState();
  return a.songs[a.activeSong] ?? null;
}
export const songById = (id: string): Song | null => useApp.getState().songs.find((s) => s.id === id) ?? null;
/** A song's length in StruKture (its analysis', else the decoded file's): the span a proposal's cuts must lie in. SHOTZ
 * imports StruKture's songs on StruKture's own song seconds, so a time means the same moment in both. */
export function songDuration(id: string): number {
  const d = songDataFor(id);
  const a = id === E.songId ? E.A ?? d.analysis : d.analysis;
  return a?.dur ?? songById(id)?.dur ?? 0;
}

const call = <T,>(cfg: LinkConfig, name: string, args: Record<string, unknown> = {}) => callShotz<T>(cfg, name, args, { io });

interface Overview { show?: string; file?: string | null; armed?: boolean; unsaved?: boolean; setlist?: { tracks?: { songId: string }[] } | null; otherSongs?: { songId: string }[] }
interface RawCamera { id: string; number: number; label?: string; kind?: string; focalMm?: number; position?: number[]; lensId?: string; switcherInput?: number }
interface RawSong { id: string; title?: string; sync?: { id?: string; sha256?: string } | null }

/** SHOTZ's songs and their StruKture links: doc_get lists the songs, then each one's stored record carries its sync. */
async function readLinks(cfg: LinkConfig, ids: readonly string[]): Promise<ShotzSongLink[]> {
  const out: ShotzSongLink[] = [];
  for (const id of ids) {
    const s = await call<RawSong>(cfg, 'doc_get', { collection: 'songs', id });
    out.push({ shotzId: id, title: String(s.title ?? ''), struktureId: typeof s.sync?.id === 'string' ? s.sync.id : null, sha256: typeof s.sync?.sha256 === 'string' ? s.sync.sha256 : null });
  }
  return out;
}

function detailOf(raw: Record<string, unknown>): ShotzSongDetail {
  const r = raw as unknown as ShotzSongDetail & { cuts?: ShotzCut[] };
  return { id: String(r.id), title: String(r.title ?? ''), track: typeof r.track === 'number' ? r.track : null, durationSec: Number(r.durationSec) || 0, bpm: typeof r.bpm === 'number' ? r.bpm : null,
    sections: Array.isArray(r.sections) ? r.sections : [], cuts: Array.isArray(r.cuts) ? r.cuts : [], cutList: r.cutList ?? null };
}

function fail(e: unknown, quiet: boolean): void {
  const kind: LinkProblem | 'tool' = e instanceof ShotzLinkError ? e.kind : 'tool';
  const message = (e as Error).message || String(e);
  set({ status: kind === 'tool' ? 'ok' : 'problem', problem: { kind, message }, busy: null });
  if (!quiet) logRepeat('warn', 'shotz', `shotz-panel-${kind}`, `SHOTZ panel — ${message}`);
}

/**
 * Read SHOTZ again: its show and cameras, which of its songs are StruKture's (all of them when `songsAgain` or the set
 * changed), and the cut list of `songId` (default the active song). Quiet: no LOG line for a link that is not there.
 */
export async function refreshShotz(o: { songId?: string; songsAgain?: boolean; quiet?: boolean } = {}): Promise<void> {
  const songId = o.songId ?? activeSong()?.id ?? null;
  if (useShotzPanel.getState().busy === 'send') return;
  set({ busy: 'refresh', status: useShotzPanel.getState().status === 'ok' ? 'ok' : 'checking' });
  try {
    const cfg = await readLinkConfig(io);
    const ov = await call<Overview>(cfg, 'show_overview');
    const cams = await call<RawCamera[]>(cfg, 'camera_list');
    const cameras: ShotzCamera[] = (Array.isArray(cams) ? cams : []).map((c) => ({ id: c.id, number: c.number, label: c.label ?? '', kind: c.kind ?? '', focalMm: c.focalMm ?? null, position: c.position ?? null, lensId: c.lensId ?? null, switcherInput: c.switcherInput ?? null }))
      .sort((a, b) => a.number - b.number);
    const ids = [...(ov.setlist?.tracks ?? []).map((t) => t.songId), ...(ov.otherSongs ?? []).map((t) => t.songId)];
    const known = useShotzPanel.getState().links;
    const sameSet = known.length === ids.length && ids.every((id) => known.some((l) => l.shotzId === id));
    const links = o.songsAgain || !sameSet ? await readLinks(cfg, ids) : known;
    const show: ShotzShow = { name: String(ov.show ?? ''), file: ov.file ?? null, armed: ov.armed === true, unsaved: ov.unsaved === true };
    let song: ShotzPanelState['song'] = null;
    const s = songId ? songById(songId) : null;
    if (s) {
      const m = matchShotzSong(links, { id: s.id, sha256: s.fingerprint?.sha256 ?? null });
      song = { songId: s.id, shotzId: m.shotzId, why: m.why, detail: m.shotzId ? detailOf(await call<Record<string, unknown>>(cfg, 'song_get', { song: m.shotzId })) : null };
    }
    set({ status: 'ok', problem: null, show, cameras, links, song, busy: null, checkedAt: Date.now() });
  } catch (e) {
    fail(e, o.quiet === true);
  }
}

/** The proposal of a song, if it has one. */
export const proposalOf = (songId: string): Proposal | null => useShotzPanel.getState().proposals[songId] ?? null;

function putProposal(songId: string, p: Proposal | null): void {
  set((s) => {
    const proposals = { ...s.proposals };
    if (p) proposals[songId] = p; else delete proposals[songId];
    return { proposals };
  });
}

/**
 * A model's (or the operator's) cuts for a song, checked against SHOTZ's cameras and the song's length: the panel's new
 * proposal (replacing the one it had, unless `keep`: then they are merged in time). Throws ProposalError for a bad one.
 */
export function setProposal(songId: string, input: { cuts: unknown; notes?: unknown; summary?: unknown }, o: { by: string; durationSec: number; keep?: boolean }): { proposal: Proposal; warnings: string[] } {
  const st = useShotzPanel.getState();
  const checked = checkProposal(input, { cameras: st.cameras, durationSec: o.durationSec });
  const was = o.keep ? proposalOf(songId) : null;
  let cuts = checked.cuts;
  let notes = checked.notes;
  if (was) {
    cuts = [...was.cuts.filter((c) => !checked.cuts.some((n) => Math.abs(n.sec - c.sec) < 0.05)), ...checked.cuts].sort((a, b) => a.sec - b.sec);
    notes = [...was.notes, ...checked.notes].sort((a, b) => a.sec - b.sec);
  }
  const summary = typeof input.summary === 'string' ? input.summary.trim().slice(0, 300) : (was?.summary ?? '');
  const proposal: Proposal = { songId, cuts, notes, summary, by: o.by, at: Date.now() };
  putProposal(songId, proposal);
  const warnings = proposalWarnings(cuts, o.durationSec);
  const s = songById(songId);
  log('info', 'shotz', `SHOTZ · ${o.by} proposed ${cuts.length} cut${cuts.length === 1 ? '' : 's'} for ${s?.name ?? songId}${notes.length ? ` and ${notes.length} heard moment${notes.length === 1 ? '' : 's'}` : ''} — review them in the SHOTZ panel; nothing was sent to SHOTZ`);
  return { proposal, warnings };
}

/** The operator's own changes to a proposal's cut (camera, transition, on/off, time, reason). */
export function editProposedCut(songId: string, index: number, patch: Partial<ProposedCut>): void {
  const p = proposalOf(songId);
  if (!p || !p.cuts[index]) return;
  const cuts = p.cuts.map((c, i) => (i === index ? { ...c, ...patch } : c)).sort((a, b) => a.sec - b.sec);
  putProposal(songId, { ...p, cuts, by: p.by === 'you' || p.by.endsWith('+ you') ? p.by : `${p.by} + you` });
}
export function removeProposedCut(songId: string, index: number): void {
  const p = proposalOf(songId);
  if (!p) return;
  putProposal(songId, { ...p, cuts: p.cuts.filter((_c, i) => i !== index) });
}
/** + CUT: a cut of the operator's at a time (the playhead), on the camera after the one on program there. */
export function addProposedCut(songId: string, sec: number, camera?: number): void {
  const st = useShotzPanel.getState();
  if (!st.cameras.length) return;
  const p = proposalOf(songId) ?? { songId, cuts: [], notes: [], summary: '', by: 'you', at: Date.now() };
  if (p.cuts.some((c) => Math.abs(c.sec - sec) < 0.05)) return;
  const before = p.cuts.filter((c) => c.on && c.sec < sec).pop();             // the camera on program there
  const nums = st.cameras.map((c) => c.number);
  const cam = camera ?? (before ? nums[(nums.indexOf(before.camera) + 1) % nums.length] : nums[0]);
  putProposal(songId, { ...p, cuts: [...p.cuts, { sec: Math.round(sec * 1000) / 1000, camera: cam, transition: 'cut', reason: '', on: true }].sort((a, b) => a.sec - b.sec), by: p.by === 'you' || p.by.endsWith('+ you') ? p.by : `${p.by} + you` });
}
export function clearProposal(songId: string, by = 'you'): void {
  const had = proposalOf(songId);
  putProposal(songId, null);
  if (had) log('info', 'shotz', `SHOTZ · ${by} cleared the proposal for ${songById(songId)?.name ?? songId} (${had.cuts.length} cut${had.cuts.length === 1 ? '' : 's'}) — SHOTZ was not touched`);
}

/** What SEND would do now for a song: the cuts that go in, the SHOTZ cuts a REPLACE takes out, why it cannot. */
export function sendPreview(songId: string, mode: SendMode): { on: number; replaced: ShotzCut[]; blocked: string | null } {
  const st = useShotzPanel.getState();
  const p = proposalOf(songId);
  const on = p?.cuts.filter((c) => c.on).length ?? 0;
  const detail = st.song?.songId === songId ? st.song.detail : null;
  const blocked = st.status !== 'ok' ? (st.problem?.message ?? 'SHOTZ has not been read yet — REFRESH')
    : st.show?.armed ? 'SHOTZ\'s show is ARMED: it takes no edits while live'
      : !st.song || st.song.songId !== songId ? 'REFRESH first: SHOTZ was read for another song'
        : !st.song.shotzId ? (st.song.why ?? 'this song is not in the SHOTZ show')
          : !on ? 'no cut of the proposal is on' : null;
  return { on, replaced: mode === 'replace' && p && detail ? cutsReplaced(detail.cuts, p) : [], blocked };
}

/**
 * SEND TO SHOTZ: the proposal's cuts that are on, into the song's cut list in SHOTZ - added to SHOTZ's own, or (REPLACE)
 * in place of SHOTZ's cuts in the stretch the proposal covers. SHOTZ is read again first, so what is replaced is what it
 * holds now; each call is one undo step in SHOTZ's editor. The proposal stays, so a second look is one click away.
 */
export async function sendToShotz(songId: string, mode: SendMode): Promise<void> {
  if (useShotzPanel.getState().busy) return;
  await refreshShotz({ songId, quiet: true });
  const st = useShotzPanel.getState();
  const p = proposalOf(songId);
  const pre = sendPreview(songId, mode);
  const name = songById(songId)?.name ?? songId;
  if (pre.blocked || !p || !st.song?.shotzId || !st.song.detail) {
    const message = pre.blocked ?? 'nothing to send';
    set({ lastSend: { songId, at: Date.now(), added: 0, replaced: 0, message, ok: false } });
    log('warn', 'shotz', `SEND TO SHOTZ · ${name} — not sent: ${message}`);
    return;
  }
  set({ busy: 'send' });
  const cfg = await readLinkConfig(io).catch((e) => { fail(e, false); return null; });
  if (!cfg) return;
  const calls = sendCalls(p, st.song.shotzId, mode, st.song.detail.cuts);
  let replaced = 0;
  let added = 0;
  try {
    for (const c of calls) {
      const r = await call<{ deleted?: number; added?: unknown[] }>(cfg, c.name, c.args);
      if (c.name === 'cuts_delete') replaced = Number(r.deleted) || 0;
      if (c.name === 'cuts_add') added = Array.isArray(r.added) ? r.added.length : 0;
    }
    const where = st.song.detail.cutList?.name ? ` (${st.song.detail.cutList.name})` : '';
    const message = mode === 'replace' && replaced
      ? `${replaced} of SHOTZ's cut${replaced === 1 ? '' : 's'} replaced by ${added} — two undo steps in SHOTZ`
      : `${added} cut${added === 1 ? '' : 's'} added — one undo step in SHOTZ`;
    set({ busy: null, lastSend: { songId, at: Date.now(), added, replaced, message, ok: true } });
    log('info', 'shotz', `SEND TO SHOTZ · ${name}${where} — ${message} · SHOTZ's show is unsaved until it is saved there`);
  } catch (e) {
    const why = (e as Error).message;
    const message = replaced ? `SHOTZ took out ${replaced} cut${replaced === 1 ? '' : 's'} but refused the new ones: ${why} — undo once in SHOTZ to get them back` : `SHOTZ refused: ${why}`;
    set({ busy: null, lastSend: { songId, at: Date.now(), added: 0, replaced, message, ok: false } });
    log('warn', 'shotz', `SEND TO SHOTZ · ${name} — ${message}`);
    if (e instanceof ShotzLinkError) fail(e, true);
  }
  await refreshShotz({ songId, quiet: true });
}

const camLabel = (c: ShotzCamera) => `CAM ${c.number}${c.label ? ` ${c.label}` : ''}`;

/**
 * The operator's right-click on a cut SHOTZ holds [0.61.3] (Cole, 2026-11-19: "right click the shot and change cameras
 * then that'll also reflect in shotz" - for tidying while he reviews): the cut takes another camera in SHOTZ's cut list,
 * in place - SHOTZ's cuts_update keeps its time, number, transition, call text and note; one undo step in SHOTZ. Written
 * on the operator's click alone: no MCP tool reaches it. The lane shows the new camera at once and is read back from
 * SHOTZ after the call, so a refusal puts it back as SHOTZ has it. SHOTZ takes no edits while ARMED.
 */
export async function setShotzCutCamera(songId: string, cutId: string, camera: number): Promise<{ ok: boolean; message: string }> {
  const st = useShotzPanel.getState();
  const name = songById(songId)?.name ?? songId;
  const done = (ok: boolean, message: string) => {
    set({ lastEdit: { songId, at: Date.now(), ok, message } });
    return { ok, message };
  };
  const song = st.song?.songId === songId ? st.song : null;
  const cut = song?.detail?.cuts.find((c) => c.id === cutId) ?? null;
  const cam = st.cameras.find((c) => c.number === camera) ?? null;
  const blocked = st.status !== 'ok' ? (st.problem?.message ?? 'SHOTZ has not been read yet — REFRESH')
    : st.show?.armed ? 'SHOTZ\'s show is ARMED: it takes no edits while live'
      : st.busy === 'send' ? 'a send to SHOTZ is running'
        : !song ? 'REFRESH first: SHOTZ was read for another song'
          : !song.shotzId ? (song.why ?? 'this song is not in the SHOTZ show')
            : !cut ? 'SHOTZ no longer has that cut — REFRESH'
              : !cam ? `SHOTZ has no CAM ${camera}` : null;
  if (blocked || !song?.shotzId || !song.detail || !cut || !cam) {
    const message = blocked ?? 'nothing to change';
    log('warn', 'shotz', `SHOTZ · camera change in ${name} — not sent: ${message}`);
    return done(false, message);
  }
  if (cut.cameraId === cam.id) return done(true, `already on ${camLabel(cam)}`);
  const was = st.cameras.find((c) => c.id === cut.cameraId);
  const detail = song.detail;
  // the lane shows the new camera now; the read below brings SHOTZ's own word back either way
  set((s) => (s.song?.songId === songId && s.song.detail
    ? { song: { ...s.song, detail: { ...s.song.detail, cuts: s.song.detail.cuts.map((c) => (c.id === cutId ? { ...c, camera: `CAM ${cam.number}`, cameraId: cam.id } : c)) } } }
    : {}));
  let out: { ok: boolean; message: string };
  try {
    const cfg = await readLinkConfig(io);
    await call(cfg, 'cuts_update', { song: song.shotzId, cuts: [{ id: cutId, camera: cam.number }], ...(detail.cutList?.id ? { cutListId: detail.cutList.id } : {}), reveal: false });
    const message = `cut ${cut.number} at ${clock(cut.sec)} in ${name} → ${camLabel(cam)}${was ? ` (was ${camLabel(was)})` : ''} — one undo step in SHOTZ`;
    log('info', 'shotz', `SHOTZ · ${message}; its show is unsaved until it is saved there`);
    out = done(true, message);
  } catch (e) {
    const message = `SHOTZ refused: ${(e as Error).message}`;
    log('warn', 'shotz', `SHOTZ · camera change on cut ${cut.number} in ${name} — ${message}`);
    out = done(false, message);
    if (e instanceof ShotzLinkError) fail(e, true);
  }
  await refreshShotz({ songId, quiet: true });
  return out;
}

/** A prompt for the operator's model: what ASK CLAUDE copies. */
export function askPrompt(song: Song | null): string {
  const name = song?.name ?? 'the active song';
  return `In StruKture, cut cameras for "${name}" in the SHOTZ panel: read shotz_status for SHOTZ's cameras (their lenses say wide or tight), listen to the song with the earshot tools and read its sections, lyrics and beats, then propose the cuts with shotz_propose_cuts — a reason for each cut, the moments you heard as notes. I review them in the panel and send them to SHOTZ myself.`;
}

/** The camera runs of SHOTZ's cut list and of the proposal (on cuts only), for the panel's rows. */
export function runsFor(songId: string, durationSec: number): { shotz: ReturnType<typeof cameraRuns<ShotzCut>>; proposed: ReturnType<typeof cameraRuns<ProposedCut>> } {
  const st = useShotzPanel.getState();
  const detail = st.song?.songId === songId ? st.song.detail : null;
  const p = proposalOf(songId);
  return { shotz: cameraRuns(detail?.cuts.filter((c) => c.enabled !== false) ?? [], durationSec), proposed: cameraRuns(p?.cuts.filter((c) => c.on) ?? [], durationSec) };
}

export type { HeardNote, Proposal, ProposedCut, SendMode };
export { clock };
export const isToolError = (e: unknown): boolean => e instanceof ShotzToolError;
