/**
 * Camera cuts for SHOTZ [0.61.0] - pure: the SHOTZ song that is StruKture's, a proposal (the cuts a model or the
 * operator lays out in the SHOTZ panel) checked against SHOTZ's cameras and the song, the camera runs the panel draws,
 * and the link calls SEND TO SHOTZ makes. The panel and its store are shotzPanelStore.ts; the link is shotzLink.ts.
 *
 * SHOTZ's cut (song_get, 2026-11-19): { id, number, sec, at (bar.beat), camera ("CAM 8"), cameraId, transition ("cut",
 * "mix 12f"), callText, note? }. A cut takes the camera from its time to the next cut. cuts_add takes { sec, camera (CAM
 * number or label), transition ("cut" | "mix N" | "dip N" | "wipe N", N frames), note } and numbers the cuts itself.
 */

export interface ShotzCamera {
  id: string; number: number; label: string; kind: string;
  /** the lens' focal length now (mm) and where the camera stands (m), when SHOTZ gave them (camera_list) */
  focalMm?: number | null; position?: number[] | null; lensId?: string | null; switcherInput?: number | null;
}
export interface ShotzCut { id: string; number: string; sec: number; at?: string; camera: string; cameraId: string; transition: string; callText?: string; note?: string; enabled?: boolean }
export interface ShotzSection { id: string; label: string; kind?: string; startSec: number; endSec: number; at?: string }
export interface ShotzSongDetail {
  id: string; title: string; track: number | null; durationSec: number; bpm: number | null;
  sections: ShotzSection[]; cuts: ShotzCut[];
  cutList: { id: string; name: string; origin?: string; program?: string } | null;
}
/** SHOTZ's link to StruKture on one of its songs (Song.sync): StruKture's song id and the sha256 of its audio */
export interface ShotzSongLink { shotzId: string; title: string; struktureId: string | null; sha256: string | null }

/** One cut of a proposal: where, which SHOTZ camera (its number), how it enters, why - and whether SEND takes it. */
export interface ProposedCut { sec: number; camera: number; transition: string; reason: string; on: boolean }
/** A moment the model heard and named (a vocal entry, the drop): shown on the HEARD row, never sent. */
export interface HeardNote { sec: number; text: string }
export interface Proposal {
  songId: string;
  cuts: ProposedCut[];
  notes: HeardNote[];
  /** the model's one-line idea for the song ("wides on the drops, tight on the verses") */
  summary: string;
  /** who made it: the MCP client's name, or "you" */
  by: string;
  at: number;
}

export const MAX_CUTS = 600;
export const MAX_NOTES = 200;
const MAX_TEXT = 200;
/** two cuts closer than this are one moment: refused */
export const SAME_MOMENT = 0.05;
/** a camera held shorter than this is flagged (not refused): a flash cut is a choice, but rarely one */
export const SHORT_HOLD = 0.75;

/** The SHOTZ song that is this StruKture song: its link names the same StruKture id - and, when both know it, the same
 * audio (sha256: StruKture's song is the pair). A name never decides. */
export function matchShotzSong(links: readonly ShotzSongLink[], song: { id: string; sha256?: string | null }): { shotzId: string | null; why: string | null } {
  const same = links.filter((l) => l.struktureId === song.id && (!song.sha256 || !l.sha256 || l.sha256 === song.sha256));
  if (same.length === 1) return { shotzId: same[0].shotzId, why: null };
  if (same.length > 1) return { shotzId: null, why: `${same.length} SHOTZ songs are linked to this song (${same.map((l) => `"${l.title}"`).join(', ')}) - keep one linked in SHOTZ` };
  const byId = links.filter((l) => l.struktureId === song.id);
  if (byId.length) return { shotzId: null, why: `SHOTZ's "${byId[0].title}" is linked to this song but to other audio - re-sync it in SHOTZ (File › Re-sync)` };
  return { shotzId: null, why: 'this song is not in the SHOTZ show - import it there (File › Import from StruKture…)' };
}

/** "cut", "mix 12" / "mix 12f", "dip 12", "wipe 12" → SHOTZ's form; null when it is none of those. */
export function normalTransition(v: unknown): string | null {
  if (v === undefined || v === null || v === '' || v === 'cut') return 'cut';
  if (typeof v !== 'string') return null;
  const m = /^\s*(mix|dip|wipe)\s+(\d{1,3})\s*f?\s*$/i.exec(v);
  if (!m) return /^\s*cut\s*$/i.test(v) ? 'cut' : null;
  const frames = Number(m[2]);
  return frames >= 1 && frames <= 250 ? `${m[1].toLowerCase()} ${frames}` : null;
}

/** A camera named by its CAM number ("3", "CAM 3", 3) or its label ("FOH A") → its number; null when SHOTZ has none. */
export function cameraNumber(cameras: readonly ShotzCamera[], ref: unknown): number | null {
  if (typeof ref === 'number') return cameras.some((c) => c.number === ref) ? ref : null;
  if (typeof ref !== 'string' || !ref.trim()) return null;
  const want = ref.trim();
  const n = /^(?:cam(?:era)?\s*)?(\d+)$/i.exec(want);
  if (n) return cameras.some((c) => c.number === Number(n[1])) ? Number(n[1]) : null;
  return cameras.find((c) => c.label.trim().toLowerCase() === want.toLowerCase())?.number ?? null;
}

export class ProposalError extends Error {}

const text = (v: unknown, what: string): string => {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') throw new ProposalError(`${what} must be text`);
  return v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, MAX_TEXT);
};

/**
 * A proposal as the panel keeps it, from what a model sent: each cut on a SHOTZ camera, inside the song, at its own
 * moment, with a transition SHOTZ takes; sorted by time. Warnings say what is allowed but worth a look (a very short
 * hold, the same camera twice in a row).
 */
export function checkProposal(input: { cuts: unknown; notes?: unknown }, o: { cameras: readonly ShotzCamera[]; durationSec: number }): { cuts: ProposedCut[]; notes: HeardNote[]; warnings: string[] } {
  if (!Array.isArray(input.cuts) || !input.cuts.length) throw new ProposalError('cuts must be a list of 1 or more cuts');
  if (input.cuts.length > MAX_CUTS) throw new ProposalError(`at most ${MAX_CUTS} cuts`);
  if (!o.cameras.length) throw new ProposalError('SHOTZ\'s show has no cameras');
  const len = o.durationSec;
  const cuts = input.cuts.map((raw, i): ProposedCut => {
    if (!raw || typeof raw !== 'object') throw new ProposalError(`cut ${i + 1} is not an object`);
    const c = raw as Record<string, unknown>;
    const sec = Number(c.sec);
    if (!Number.isFinite(sec) || sec < 0 || (len > 0 && sec >= len)) throw new ProposalError(`cut ${i + 1}: sec ${String(c.sec)} is not a time in the song (0 to ${len.toFixed(2)} s)`);
    const camera = cameraNumber(o.cameras, c.camera);
    if (camera === null) throw new ProposalError(`cut ${i + 1}: no SHOTZ camera ${JSON.stringify(c.camera)} (cameras: ${o.cameras.map((k) => `CAM ${k.number} ${k.label}`.trim()).join(', ')})`);
    const transition = normalTransition(c.transition);
    if (transition === null) throw new ProposalError(`cut ${i + 1}: transition must be "cut", "mix 12", "dip 12" or "wipe 12" (frames), not ${JSON.stringify(c.transition)}`);
    return { sec: Math.round(sec * 1000) / 1000, camera, transition, reason: text(c.reason, `cut ${i + 1}'s reason`), on: c.on === false ? false : true };
  }).sort((a, b) => a.sec - b.sec);
  for (let i = 1; i < cuts.length; i++) {
    if (cuts[i].sec - cuts[i - 1].sec < SAME_MOMENT) throw new ProposalError(`two cuts at ${cuts[i].sec.toFixed(3)} s - one cut a moment`);
  }
  const rawNotes = input.notes === undefined ? [] : input.notes;
  if (!Array.isArray(rawNotes) || rawNotes.length > MAX_NOTES) throw new ProposalError(`notes must be a list of at most ${MAX_NOTES}`);
  const notes = rawNotes.map((raw, i): HeardNote => {
    const n = (raw ?? {}) as Record<string, unknown>;
    const sec = Number(n.sec);
    if (!Number.isFinite(sec) || sec < 0 || (len > 0 && sec > len)) throw new ProposalError(`note ${i + 1}: sec is not a time in the song`);
    const t = text(n.text, `note ${i + 1}'s text`);
    if (!t) throw new ProposalError(`note ${i + 1} has no text`);
    return { sec: Math.round(sec * 1000) / 1000, text: t };
  }).sort((a, b) => a.sec - b.sec);
  return { cuts, notes, warnings: proposalWarnings(cuts, len) };
}

/** What is worth a look in a proposal: a camera held very briefly, the same camera cut to itself. */
export function proposalWarnings(cuts: readonly ProposedCut[], durationSec: number): string[] {
  const on = cuts.filter((c) => c.on);
  const out: string[] = [];
  on.forEach((c, i) => {
    const next = on[i + 1]?.sec ?? durationSec;
    if (next - c.sec < SHORT_HOLD) out.push(`${clock(c.sec)}: CAM ${c.camera} holds only ${(next - c.sec).toFixed(2)} s`);
    if (i > 0 && on[i - 1].camera === c.camera) out.push(`${clock(c.sec)}: cuts CAM ${c.camera} to itself`);
  });
  return out;
}

/** 83.25 → "1:23.25" */
export function clock(sec: number): string {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(2).padStart(5, '0')}`;
}

/**
 * The panel's view window, to the tenth and always with it: 215 → "3:35.0". One width for every time of a minute range,
 * so FOLLOW scrolling never changes the toolbar's width — a label that dropped the tenth on whole seconds wrapped the
 * toolbar once a second and bounced the whole song view up and down (0.61.1).
 */
export function viewTimeLabel(sec: number): string {
  const tenths = Math.round(Math.max(0, sec) * 10);
  const m = Math.floor(tenths / 600);
  return `${m}:${((tenths - m * 600) / 10).toFixed(1).padStart(4, '0')}`;
}

/** The camera on program from each cut to the next (the last to the song's end): what the panel's rows draw. */
export function cameraRuns<T extends { sec: number }>(cuts: readonly T[], durationSec: number): { cut: T; from: number; to: number }[] {
  const sorted = [...cuts].sort((a, b) => a.sec - b.sec);
  return sorted.map((cut, i) => ({ cut, from: cut.sec, to: Math.max(cut.sec, i + 1 < sorted.length ? sorted[i + 1].sec : durationSec) }));
}

export type SendMode = 'add' | 'replace';

/**
 * The link calls SEND TO SHOTZ makes: REPLACE first takes out SHOTZ's cuts in the stretch the proposal covers (its first
 * cut to its last, fades kept) - by their ids, as the panel last read them, so a cut list changed in SHOTZ since is
 * refused there ("not found") and nothing is written - then the proposal's cuts that are on go in. Each call is one undo
 * step in SHOTZ.
 */
export function sendCalls(p: Proposal, shotzSongId: string, mode: SendMode, existing: readonly ShotzCut[] = []): { name: string; args: Record<string, unknown> }[] {
  const on = p.cuts.filter((c) => c.on);
  if (!on.length) return [];
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const gone = mode === 'replace' ? cutsReplaced(existing, p) : [];
  if (gone.length) calls.push({ name: 'cuts_delete', args: { song: shotzSongId, ids: gone.map((c) => c.id), reveal: false } });
  calls.push({ name: 'cuts_add', args: { song: shotzSongId, cuts: on.map((c) => ({ sec: c.sec, camera: c.camera, transition: c.transition, ...(c.reason ? { note: c.reason } : {}) })), reveal: true } });
  return calls;
}

/** SHOTZ's cuts inside the stretch a REPLACE takes out. */
export function cutsReplaced(existing: readonly ShotzCut[], p: Proposal): ShotzCut[] {
  const on = p.cuts.filter((c) => c.on);
  if (!on.length) return [];
  const from = on[0].sec - 0.001, to = on[on.length - 1].sec + 0.001;
  return existing.filter((c) => c.sec >= from && c.sec <= to);
}
