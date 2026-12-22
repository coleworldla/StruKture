/**
 * The SHOTZ panel over MCP [0.61.0]: a model helps cut cameras for SHOTZ. It reads SHOTZ's cameras (their lenses and
 * places say wide or tight) and a song's cut list (shotz_status, shotz_cuts), hears the song with the earshot_* tools and
 * reads its sections, lyrics and beats, and PROPOSES cuts (shotz_propose_cuts): each with its camera, its transition and
 * why, plus the moments it heard. The proposal shows in the SHOTZ panel as ghost cuts the operator changes, and only the
 * operator's SEND TO SHOTZ writes it into SHOTZ (Cole: "Review, then send") - no tool here sends anything to SHOTZ.
 */
import type { McpTool } from './mcp';
import { bool, obj, only, str } from './mcpArgs';
import { resolveSongRef } from './songRef';
import { mcpCallingName } from './mcpStore';
import { clearProposal, proposalOf, refreshShotz, sendPreview, setProposal, songDuration, useShotzPanel } from './shotzPanelStore';
import { proposalWarnings } from './shotzCuts';

class ShotzMcpError extends Error {}

/** SHOTZ read again for this song; refused with the link's own words when it is not there. */
async function readFor(songId: string): Promise<void> {
  await refreshShotz({ songId, quiet: true });
  const st = useShotzPanel.getState();
  if (st.status !== 'ok') throw new ShotzMcpError(st.problem?.message ?? 'SHOTZ could not be read');
}

const who = (): string => mcpCallingName() || 'the model';

function cameraInfo() {
  return useShotzPanel.getState().cameras.map((c) => ({ number: c.number, label: c.label, kind: c.kind, focalMm: c.focalMm === null || c.focalMm === undefined ? null : Math.round(c.focalMm * 10) / 10,
    lens: c.lensId ?? null, position: c.position ? c.position.map((v) => Math.round(v * 100) / 100) : null, switcherInput: c.switcherInput ?? null }));
}

function proposalInfo(songId: string) {
  const p = proposalOf(songId);
  if (!p) return null;
  const len = songDuration(songId);
  return { by: p.by, summary: p.summary, cuts: p.cuts.map((c, i) => ({ index: i, sec: c.sec, camera: c.camera, transition: c.transition, reason: c.reason, on: c.on })),
    notes: p.notes, warnings: proposalWarnings(p.cuts, len) };
}

const SONG = { song: str('song id or name; default the active song') };

export const SHOTZ_TOOLS: McpTool[] = [
  {
    name: 'shotz_status',
    description: 'SHOTZ (the 3D concert shot planner) as the SHOTZ panel reads it through SHOTZ\'s control link: whether the link answers, the open show (name, ARMED, unsaved), every camera (CAM number, label, kind hard / ptz / handheld, focal length now in mm - a long lens is tight, a short one wide - lens id, position in metres, switcher input), and for the song (default the active song) the SHOTZ song it is (matched by StruKture\'s own song id), its cut list in short and the proposal the panel holds. Start here before proposing cuts.',
    inputSchema: obj(SONG),
    run: async (a) => {
      only(a, ['song']);
      const { song } = resolveSongRef(a.song);
      await refreshShotz({ songId: song.id, quiet: true });
      const st = useShotzPanel.getState();
      const d = st.song?.songId === song.id ? st.song : null;
      return {
        link: st.status === 'ok' ? 'ok' : st.problem?.message ?? st.status,
        show: st.show, cameras: cameraInfo(),
        song: { id: song.id, name: song.name, lengthSec: Math.round(songDuration(song.id) * 1000) / 1000,
          shotz: d?.shotzId ? { id: d.shotzId, title: d.detail?.title, track: d.detail?.track, cutList: d.detail?.cutList?.name ?? null, cuts: d.detail?.cuts.length ?? 0 } : null,
          why: d?.why ?? null },
        proposal: proposalInfo(song.id),
        how: 'Hear the song (earshot_* tools; get_analysis / get_song for sections and beats; the lyrics), then shotz_propose_cuts. The operator reviews the ghost cuts in the SHOTZ panel and sends them to SHOTZ; you cannot send.',
      };
    },
  },
  {
    name: 'shotz_cuts',
    description: 'The song\'s cut list in SHOTZ as it is now: each cut\'s number, time (song seconds and bar.beat), camera, transition and note, and SHOTZ\'s sections for the song. A cut keeps its camera on program until the next cut.',
    inputSchema: obj(SONG),
    run: async (a) => {
      only(a, ['song']);
      const { song } = resolveSongRef(a.song);
      await readFor(song.id);
      const d = useShotzPanel.getState().song;
      // (the panel reads no song while it sends, or was asked for another meanwhile)
      if (d && d.songId !== song.id) throw new ShotzMcpError(`the SHOTZ panel is busy with another song: "${song.name}" was not read — ask again in a moment`);
      if (!d?.shotzId || !d.detail) throw new ShotzMcpError(d?.why ?? 'this song is not in the SHOTZ show');
      return { song: song.name, shotzSong: d.detail.title, cutList: d.detail.cutList, sections: d.detail.sections.map((s) => ({ label: s.label, kind: s.kind, startSec: s.startSec, endSec: s.endSec, at: s.at })),
        cuts: d.detail.cuts.map((c) => ({ number: c.number, sec: c.sec, at: c.at, camera: c.camera, transition: c.transition, ...(c.note ? { note: c.note } : {}), ...(c.enabled === false ? { enabled: false } : {}) })) };
    },
  },
  {
    name: 'shotz_proposal',
    description: 'The proposal the SHOTZ panel holds for the song now - with the operator\'s changes (a camera swapped, a cut switched off or moved): each cut\'s index, time, camera, transition, reason and whether it is on; the heard moments; warnings (a very short hold, a camera cut to itself); and what SEND TO SHOTZ would replace in SHOTZ.',
    inputSchema: obj(SONG),
    run: (a) => {
      only(a, ['song']);
      const { song } = resolveSongRef(a.song);
      const pre = sendPreview(song.id, 'replace');
      return { song: song.name, proposal: proposalInfo(song.id), send: { cuts: pre.on, wouldReplace: pre.replaced.map((c) => ({ number: c.number, sec: c.sec, camera: c.camera })), blocked: pre.blocked } };
    },
  },
  {
    name: 'shotz_propose_cuts',
    description: 'Propose camera cuts for a song: they appear in the SHOTZ panel as ghost cuts on the song, each with its reason, for the operator to change and send to SHOTZ (nothing is sent here). cuts: [{ sec (song seconds), camera (CAM number like 3 or "CAM 3", or a label like "FOH A"), transition ("cut" default, "mix 12", "dip 12", "wipe 12" = frames), reason (why this camera now: "drop: wide on the band", "vocal re-enters: tight") }] - a cut holds its camera until the next one, so begin with a cut at 0. notes: [{ sec, text }] - the moments you heard (vocal entry, drop, breakdown, a hit), shown on the HEARD row. summary: one line on the idea of the cut. keep: true merges into the panel\'s proposal instead of replacing it (a cut within 50 ms of a new one gives way). Refused: a camera SHOTZ does not have, a time outside the song, two cuts at one moment, an unknown transition.',
    inputSchema: obj({
      ...SONG,
      cuts: { type: 'array', items: { type: 'object', properties: { sec: { type: 'number' }, camera: { type: ['number', 'string'] }, transition: { type: 'string' }, reason: { type: 'string' } }, required: ['sec', 'camera'], additionalProperties: false } },
      notes: { type: 'array', items: { type: 'object', properties: { sec: { type: 'number' }, text: { type: 'string' } }, required: ['sec', 'text'], additionalProperties: false } },
      summary: str('one line: the idea of the cut'),
      keep: bool('merge into the proposal the panel holds (default false: replace it)'),
    }, ['cuts']),
    run: async (a) => {
      only(a, ['song', 'cuts', 'notes', 'summary', 'keep']);
      const { song } = resolveSongRef(a.song);
      if (!useShotzPanel.getState().cameras.length || useShotzPanel.getState().song?.songId !== song.id) await readFor(song.id);
      const len = songDuration(song.id);
      if (!(len > 0)) throw new ShotzMcpError(`${song.name}'s length is not known yet - open the song once`);
      const { proposal, warnings } = setProposal(song.id, { cuts: a.cuts, notes: a.notes, summary: a.summary }, { by: who(), durationSec: len, keep: a.keep === true });
      const st = useShotzPanel.getState();
      return { song: song.name, proposed: proposal.cuts.length, notes: proposal.notes.length, warnings,
        shotz: st.song?.songId === song.id && st.song.shotzId ? { cutsNow: st.song.detail?.cuts.length ?? 0 } : { notInShow: st.song?.why ?? null },
        next: 'The SHOTZ panel shows the ghost cuts; the operator reviews them and presses SEND TO SHOTZ. shotz_proposal reads their changes.' };
    },
  },
  {
    name: 'shotz_clear_proposal',
    description: 'Clear the proposal the SHOTZ panel holds for the song (SHOTZ itself is not touched).',
    inputSchema: obj(SONG),
    run: (a) => {
      only(a, ['song']);
      const { song } = resolveSongRef(a.song);
      const had = proposalOf(song.id)?.cuts.length ?? 0;
      clearProposal(song.id, who());
      return { song: song.name, cleared: had };
    },
  },
];
