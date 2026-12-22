/**
 * The SHOTZ panel's store and its MCP tools against a fake SHOTZ control link that answers as the real one did
 * (2026-11-19: show_overview, camera_list, doc_get, song_get, cuts_add, cuts_delete): a model proposes, the operator
 * changes and sends, and nothing reaches SHOTZ before SEND.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { useApp, type Song } from '@/store/app';
import { logEntries } from '@/log/log';
import { addProposedCut, editProposedCut, proposalOf, refreshShotz, resetShotzPanel, sendPreview, sendToShotz, setShotzCutCamera, setShotzIo, useShotzPanel } from './shotzPanelStore';
import { SHOTZ_TOOLS } from './mcpShotz';
import { setMcpCalling } from './mcpStore';
import type { HttpAnswer, LinkIo } from './shotzLink';

const SONG_ID = 'song_2c6ce5681541';
interface FakeCut { id: string; number: string; sec: number; camera: string; cameraId: string; transition: string; callText: string; note?: string }

function fakeShotz() {
  const state = {
    armed: false,
    cuts: [{ id: 'q1', number: '1', sec: 0, camera: 'CAM 1', cameraId: 'c1', transition: 'cut', callText: '' }, { id: 'q2', number: '2', sec: 40, camera: 'CAM 8', cameraId: 'c8', transition: 'cut', callText: '' }] as FakeCut[],
    calls: [] as { name: string; args: Record<string, unknown> }[],
  };
  const cams = [{ id: 'c1', number: 1, label: 'FOH A', kind: 'hard', focalMm: 70.8, position: [0.644, 2.5, 30.95] }, { id: 'c2', number: 2, label: 'FOH B', kind: 'hard', focalMm: 150 }, { id: 'c8', number: 8, label: 'Handheld FX 3', kind: 'handheld' }];
  const songs: Record<string, { id: string; title: string; sync?: { id: string; sha256: string } }> = {
    sng_a: { id: 'sng_a', title: '1 WILD STATIC bpm150', sync: { id: SONG_ID, sha256: 'aa' } },
    sng_b: { id: 'sng_b', title: '2 LATE HOURS bpm131', sync: { id: 'song_other', sha256: 'bb' } },
  };
  const ok = (v: unknown, isError = false): HttpAnswer => ({ ok: true, status: 200, body: JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v) }], ...(isError ? { isError: true } : {}) } }) });
  const io: LinkIo = {
    appData: async () => 'C:\\Users\\fx\\AppData\\Roaming',
    readText: async () => JSON.stringify({ enabled: true, port: 47990, token: 'tok' }),
    http: async (req) => {
      const { params } = JSON.parse(req.body) as { params: { name: string; arguments: Record<string, unknown> } };
      const a = params.arguments;
      state.calls.push({ name: params.name, args: a });
      switch (params.name) {
        case 'show_overview': return ok({ show: 'BF Tour', file: 'C:/show.shotz', armed: state.armed, unsaved: false, setlist: { tracks: [{ songId: 'sng_a' }, { songId: 'sng_b' }] }, otherSongs: [] });
        case 'camera_list': return ok(cams);
        case 'doc_get': return ok(songs[String(a.id)]);
        case 'song_get': return ok({ id: a.song, title: songs[String(a.song)].title, track: 1, durationSec: 180, bpm: 150, sections: [{ id: 'x', label: 'INTRO', startSec: 0, endSec: 20 }], cutList: { id: 'cl', name: 'Cut v1', origin: 'manual' }, cuts: state.cuts });
        case 'cuts_add': {
          if (state.armed) return ok('the show is ARMED', true);
          const added = (a.cuts as { sec: number; camera: number; note?: string }[]).map((c, i) => ({ id: `n${i}`, number: `n${i}`, sec: c.sec, camera: `CAM ${c.camera}`, cameraId: `c${c.camera}`, transition: 'cut', callText: '', note: c.note }));
          state.cuts = [...state.cuts, ...added].sort((x, y) => x.sec - y.sec);
          return ok({ added, cutListId: 'cl', undo: 'Claude: add' });
        }
        case 'cuts_delete': {
          const ids = a.ids as string[];
          state.cuts = state.cuts.filter((c) => !ids.includes(c.id));
          return ok({ deleted: ids.length, fadesDeleted: 0, cutListId: 'cl', undo: 'Claude: delete' });
        }
        case 'cuts_update': {
          if (state.armed) return ok('the show is ARMED', true);
          for (const u of a.cuts as { id: string; camera?: number }[]) {
            const c = state.cuts.find((x) => x.id === u.id);
            if (!c) return ok(`no cut ${u.id}`, true);
            if (u.camera !== undefined) { c.camera = `CAM ${u.camera}`; c.cameraId = `c${u.camera}`; }
          }
          return ok({ updated: (a.cuts as unknown[]).length, undo: 'Claude: edit' });
        }
        default: return ok(`unknown tool: ${params.name}`, true);
      }
    },
  };
  return { state, io };
}

const tool = (name: string) => SHOTZ_TOOLS.find((t) => t.name === name)!;
let fake: ReturnType<typeof fakeShotz>;
const writes = () => fake.state.calls.filter((c) => c.name === 'cuts_add' || c.name === 'cuts_delete' || c.name === 'cuts_update');

beforeEach(() => {
  fake = fakeShotz();
  setShotzIo(fake.io);
  resetShotzPanel();
  useApp.setState({ songs: [{ id: SONG_ID, name: '1 WILD STATIC bpm150', dur: 180, bpm: 150, nEv: null, tcOffset: '', source: '', fingerprint: { sha256: 'aa', size: 1, durationSec: 180 } } as Song], activeSong: 0, ready: true });
});

describe('the SHOTZ panel', () => {
  it('reads SHOTZ\'s show and cameras and finds the song by StruKture\'s own id', async () => {
    await refreshShotz();
    const st = useShotzPanel.getState();
    expect([st.status, st.show?.name, st.cameras.map((c) => c.number), st.song?.shotzId, st.song?.detail?.cuts.length]).toEqual(['ok', 'BF Tour', [1, 2, 8], 'sng_a', 2]);
    const status = await tool('shotz_status').run({}) as { cameras: { number: number; focalMm: number | null }[]; song: { shotz: { id: string; cuts: number } } };
    expect(status.cameras.map((c) => [c.number, c.focalMm])).toEqual([[1, 70.8], [2, 150], [8, null]]);
    expect(status.song.shotz).toMatchObject({ id: 'sng_a', cuts: 2 });
  });

  it('a model proposes: ghost cuts with reasons in the panel, a LOG line - and nothing sent to SHOTZ', async () => {
    setMcpCalling('Claude');
    const out = await tool('shotz_propose_cuts').run({ cuts: [{ sec: 0, camera: 'FOH A', reason: 'intro: wide' }, { sec: 32, camera: 2, reason: 'vocal in: tight' }, { sec: 64, camera: 'CAM 8', transition: 'mix 12', reason: 'drop' }], notes: [{ sec: 32, text: 'vocal in' }], summary: 'wide on the drops' }) as { proposed: number; warnings: string[] };
    setMcpCalling(null);
    expect(out.proposed).toBe(3);
    const p = proposalOf(SONG_ID)!;
    expect([p.by, p.summary, p.cuts.map((c) => [c.sec, c.camera, c.transition]), p.notes]).toEqual(['Claude', 'wide on the drops', [[0, 1, 'cut'], [32, 2, 'cut'], [64, 8, 'mix 12']], [{ sec: 32, text: 'vocal in' }]]);
    expect(writes()).toEqual([]);
    expect(logEntries().at(-1)?.msg).toMatch(/^SHOTZ · Claude proposed 3 cuts for 1 WILD STATIC bpm150 and 1 heard moment — review them in the SHOTZ panel; nothing was sent to SHOTZ$/);
    await expect(Promise.resolve().then(() => tool('shotz_propose_cuts').run({ cuts: [{ sec: 1, camera: 'Jib' }] }))).rejects.toThrow(/no SHOTZ camera "Jib"/);
    expect(proposalOf(SONG_ID)!.cuts).toHaveLength(3);
    await tool('shotz_propose_cuts').run({ cuts: [{ sec: 100, camera: 1, reason: 'bridge' }], keep: true });
    expect(proposalOf(SONG_ID)!.cuts.map((c) => c.sec)).toEqual([0, 32, 64, 100]);
  });

  it('the operator changes cuts; SEND adds the ones that are on to SHOTZ\'s cut list, in one call', async () => {
    await tool('shotz_propose_cuts').run({ cuts: [{ sec: 10, camera: 1, reason: 'a' }, { sec: 20, camera: 2, reason: 'b' }, { sec: 30, camera: 8, reason: 'c' }] });
    editProposedCut(SONG_ID, 1, { on: false });
    editProposedCut(SONG_ID, 2, { camera: 2 });
    addProposedCut(SONG_ID, 50);                                                    // after CAM 2 on program: the next camera, CAM 8
    expect(proposalOf(SONG_ID)!.by).toBe('the model + you');
    const read = await tool('shotz_proposal').run({}) as { send: { cuts: number; wouldReplace: { sec: number }[] } };
    expect(read.send.cuts).toBe(3);
    await sendToShotz(SONG_ID, 'add');
    expect(writes().map((c) => [c.name, (c.args.cuts as { sec: number; camera: number }[]).map((x) => [x.sec, x.camera])])).toEqual([['cuts_add', [[10, 1], [30, 2], [50, 8]]]]);
    expect(useShotzPanel.getState().lastSend).toMatchObject({ ok: true, added: 3, message: '3 cuts added — one undo step in SHOTZ' });
    expect(useShotzPanel.getState().song?.detail?.cuts.length).toBe(5);
  });

  it('REPLACE takes out SHOTZ\'s cuts in the proposal\'s stretch first; ARMED takes nothing', async () => {
    await tool('shotz_propose_cuts').run({ cuts: [{ sec: 30, camera: 2 }, { sec: 60, camera: 1 }] });
    await refreshShotz();
    expect(sendPreview(SONG_ID, 'replace').replaced.map((c) => c.id)).toEqual(['q2']);
    await sendToShotz(SONG_ID, 'replace');
    expect(writes().map((c) => c.name)).toEqual(['cuts_delete', 'cuts_add']);
    expect(writes()[0].args).toMatchObject({ ids: ['q2'] });
    expect(useShotzPanel.getState().lastSend?.message).toBe('1 of SHOTZ\'s cut replaced by 2 — two undo steps in SHOTZ');
    fake.state.armed = true;
    fake.state.calls = [];
    await sendToShotz(SONG_ID, 'add');
    expect(writes()).toEqual([]);
    expect(useShotzPanel.getState().lastSend).toMatchObject({ ok: false, message: 'SHOTZ\'s show is ARMED: it takes no edits while live' });
  });

  it('a right-click changes the camera of a cut SHOTZ holds, in place - one cuts_update; ARMED takes nothing', async () => {
    await refreshShotz();
    const r = await setShotzCutCamera(SONG_ID, 'q2', 2);
    expect(r).toMatchObject({ ok: true });
    expect(writes()).toEqual([{ name: 'cuts_update', args: { song: 'sng_a', cuts: [{ id: 'q2', camera: 2 }], cutListId: 'cl', reveal: false } }]);
    expect(fake.state.cuts.map((c) => [c.id, c.sec, c.camera])).toEqual([['q1', 0, 'CAM 1'], ['q2', 40, 'CAM 2']]);
    expect(useShotzPanel.getState().song?.detail?.cuts.find((c) => c.id === 'q2')?.cameraId).toBe('c2');
    expect(logEntries().at(-1)?.msg).toBe('SHOTZ · cut 2 at 0:40.00 in 1 WILD STATIC bpm150 → CAM 2 FOH B (was CAM 8 Handheld FX 3) — one undo step in SHOTZ; its show is unsaved until it is saved there');
    fake.state.calls = [];
    expect(await setShotzCutCamera(SONG_ID, 'q2', 2)).toMatchObject({ ok: true, message: 'already on CAM 2 FOH B' });
    expect(await setShotzCutCamera(SONG_ID, 'q2', 5)).toMatchObject({ ok: false, message: 'SHOTZ has no CAM 5' });
    expect(writes()).toEqual([]);
    fake.state.armed = true;
    await refreshShotz();
    fake.state.calls = [];
    const armed = await setShotzCutCamera(SONG_ID, 'q1', 8);
    expect(armed).toMatchObject({ ok: false, message: 'SHOTZ\'s show is ARMED: it takes no edits while live' });
    expect(writes()).toEqual([]);
    expect(fake.state.cuts[0].camera).toBe('CAM 1');
    expect(useShotzPanel.getState().lastEdit).toMatchObject({ songId: SONG_ID, ok: false });
  });

  it('SHOTZ refusing a camera change puts the lane back as SHOTZ has it', async () => {
    await refreshShotz();
    fake.state.cuts = fake.state.cuts.filter((c) => c.id !== 'q2');          // gone in SHOTZ since the last read
    const r = await setShotzCutCamera(SONG_ID, 'q2', 1);
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/^SHOTZ refused: .*no cut q2/);
    expect(useShotzPanel.getState().song?.detail?.cuts.map((c) => c.id)).toEqual(['q1']);
  });

  it('shotz_cuts never answers with another song\'s cuts: while the panel sends, SHOTZ is not read for the song asked for [0.64.0]', async () => {
    useApp.setState((s) => ({ songs: [...s.songs, { id: 'song_other', name: 'LATE HOURS', dur: 100, fingerprint: { sha256: 'bb', size: 1, durationSec: 100 } } as Song] }));
    await refreshShotz();
    useShotzPanel.setState({ busy: 'send' });
    await expect(tool('shotz_cuts').run({ song: 'song_other' })).rejects.toThrow(/busy with another song.*ask again/);
    expect((await tool('shotz_cuts').run({ song: SONG_ID }) as { cuts: unknown[] }).cuts).toHaveLength(2);
    useShotzPanel.setState({ busy: null });
    expect(await tool('shotz_cuts').run({ song: 'song_other' })).toMatchObject({ song: 'LATE HOURS', shotzSong: '2 LATE HOURS bpm131' });
  });

  it('a song SHOTZ does not have, and a link that is off, say why', async () => {
    useApp.setState({ songs: [{ id: 'song_new', name: 'NEW', dur: 100, fingerprint: { sha256: 'cc', size: 1, durationSec: 100 } } as Song], activeSong: 0 });
    await refreshShotz();
    expect(useShotzPanel.getState().song?.why).toMatch(/not in the SHOTZ show - import it there/);
    expect(sendPreview('song_new', 'add').blocked).toMatch(/not in the SHOTZ show/);
    setShotzIo({ ...fake.io, readText: async () => JSON.stringify({ enabled: false }) });
    await refreshShotz({ quiet: true });
    expect(useShotzPanel.getState()).toMatchObject({ status: 'problem', problem: { kind: 'off' } });
    await expect(tool('shotz_cuts').run({})).rejects.toThrow(/link is switched off/);
  });
});
