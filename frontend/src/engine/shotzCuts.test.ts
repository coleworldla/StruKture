import { describe, expect, it } from 'vitest';
import { cameraNumber, cameraRuns, checkProposal, clock, viewTimeLabel, cutsReplaced, matchShotzSong, normalTransition, proposalWarnings, ProposalError, sendCalls, type Proposal, type ShotzCamera, type ShotzCut } from './shotzCuts';

/** the cameras of Cole's SHOTZ show (show_overview, 2026-11-19) */
const CAMS: ShotzCamera[] = [
  { id: 'c1', number: 1, label: 'FOH A', kind: 'hard', focalMm: 70.8 }, { id: 'c2', number: 2, label: 'FOH B', kind: 'hard', focalMm: 120 },
  { id: 'c3', number: 3, label: 'JVC A', kind: 'ptz' }, { id: 'c8', number: 8, label: 'Handheld FX 3', kind: 'handheld' },
];
const cut = (id: string, sec: number, camera: string): ShotzCut => ({ id, number: id, sec, camera, cameraId: camera, transition: 'cut' });
const proposal = (cuts: Proposal['cuts']): Proposal => ({ songId: 's', cuts, notes: [], summary: '', by: 'Claude', at: 0 });

describe('SHOTZ cuts — the song SHOTZ has', () => {
  const links = [
    { shotzId: 'sng_a', title: '1 WILD STATIC bpm150', struktureId: 'song_2c6ce5681541', sha256: 'aa' },
    { shotzId: 'sng_b', title: '2 LATE HOURS', struktureId: 'song_other', sha256: 'bb' },
  ];
  it('by StruKture\'s own song id and the same audio — never by its name', () => {
    expect(matchShotzSong(links, { id: 'song_2c6ce5681541', sha256: 'aa' })).toEqual({ shotzId: 'sng_a', why: null });
    expect(matchShotzSong(links, { id: 'song_2c6ce5681541', sha256: null }).shotzId).toBe('sng_a');
    expect(matchShotzSong(links, { id: 'song_2c6ce5681541', sha256: 'zz' }).why).toMatch(/other audio - re-sync it in SHOTZ/);
    expect(matchShotzSong(links, { id: 'song_new' }).why).toMatch(/not in the SHOTZ show - import it there/);
    expect(matchShotzSong([...links, { ...links[0], shotzId: 'sng_c' }], { id: 'song_2c6ce5681541', sha256: 'aa' }).why).toMatch(/2 SHOTZ songs are linked/);
  });
});

describe('SHOTZ cuts — a proposal', () => {
  it('names cameras by number, "CAM n" or label, and transitions as SHOTZ takes them', () => {
    expect([cameraNumber(CAMS, 2), cameraNumber(CAMS, 'CAM 8'), cameraNumber(CAMS, 'cam3'), cameraNumber(CAMS, 'foh a'), cameraNumber(CAMS, 5), cameraNumber(CAMS, 'Jib')]).toEqual([2, 8, 3, 1, null, null]);
    expect([normalTransition(undefined), normalTransition('cut'), normalTransition('mix 12'), normalTransition('Dip 6f'), normalTransition('wipe 0'), normalTransition('fade 12'), normalTransition(12)]).toEqual(['cut', 'cut', 'mix 12', 'dip 6', null, null, null]);
  });

  it('sorts the cuts, keeps reasons and heard moments, and flags short holds and a camera cut to itself', () => {
    const r = checkProposal({ cuts: [{ sec: 64, camera: 'FOH B', reason: 'drop: wide on the band' }, { sec: 0, camera: 1 }, { sec: 64.5, camera: 'CAM 2', transition: 'mix 12' }], notes: [{ sec: 32, text: 'vocal in' }] }, { cameras: CAMS, durationSec: 180 });
    expect(r.cuts.map((c) => [c.sec, c.camera, c.transition, c.reason, c.on])).toEqual([[0, 1, 'cut', '', true], [64, 2, 'cut', 'drop: wide on the band', true], [64.5, 2, 'mix 12', '', true]]);
    expect(r.notes).toEqual([{ sec: 32, text: 'vocal in' }]);
    expect(r.warnings).toEqual(['1:04.00: CAM 2 holds only 0.50 s', '1:04.50: cuts CAM 2 to itself']);
  });

  it('refuses what SHOTZ could not take: an unknown camera, a time outside the song, two cuts at one moment', () => {
    const bad = (input: Record<string, unknown>) => () => checkProposal(input as { cuts: unknown }, { cameras: CAMS, durationSec: 180 });
    expect(bad({ cuts: [{ sec: 1, camera: 'Jib' }] })).toThrow(/no SHOTZ camera "Jib" \(cameras: CAM 1 FOH A, CAM 2 FOH B/);
    expect(bad({ cuts: [{ sec: 180, camera: 1 }] })).toThrow(/not a time in the song/);
    expect(bad({ cuts: [{ sec: 10, camera: 1 }, { sec: 10.02, camera: 2 }] })).toThrow(/one cut a moment/);
    expect(bad({ cuts: [{ sec: 10, camera: 1, transition: 'fade' }] })).toThrow(/transition must be/);
    expect(bad({ cuts: [] })).toThrow(ProposalError);
    expect(bad({ cuts: [{ sec: 1, camera: 1 }], notes: [{ sec: 1 }] })).toThrow(/has no text/);
  });

  it('draws each camera from its cut to the next, the last to the song\'s end', () => {
    expect(cameraRuns([{ sec: 30 }, { sec: 0 }], 100).map((r) => [r.from, r.to])).toEqual([[0, 30], [30, 100]]);
    expect(clock(83.25)).toBe('1:23.25');
    expect(proposalWarnings([{ sec: 0, camera: 1, transition: 'cut', reason: '', on: true }, { sec: 1, camera: 1, transition: 'cut', reason: '', on: false }], 10)).toEqual([]);
  });
});

describe('SHOTZ cuts — SEND TO SHOTZ', () => {
  const p = proposal([
    { sec: 10, camera: 2, transition: 'cut', reason: 'verse: tight', on: true },
    { sec: 20, camera: 3, transition: 'mix 12', reason: '', on: false },
    { sec: 30, camera: 8, transition: 'cut', reason: 'drop', on: true },
  ]);
  const shotz = [cut('q1', 0, 'CAM 1'), cut('q2', 10, 'CAM 3'), cut('q3', 25, 'CAM 2'), cut('q4', 30, 'CAM 1'), cut('q5', 31, 'CAM 2')];

  it('ADD: one cuts_add with the cuts that are on, each with its reason as the note', () => {
    expect(sendCalls(p, 'sng_a', 'add', shotz)).toEqual([{ name: 'cuts_add', args: { song: 'sng_a', reveal: true, cuts: [{ sec: 10, camera: 2, transition: 'cut', note: 'verse: tight' }, { sec: 30, camera: 8, transition: 'cut', note: 'drop' }] } }]);
  });

  it('REPLACE: SHOTZ\'s cuts in the stretch the proposal covers go first, by their ids', () => {
    expect(cutsReplaced(shotz, p).map((c) => c.id)).toEqual(['q2', 'q3', 'q4']);
    const calls = sendCalls(p, 'sng_a', 'replace', shotz);
    expect(calls.map((c) => c.name)).toEqual(['cuts_delete', 'cuts_add']);
    expect(calls[0].args).toEqual({ song: 'sng_a', ids: ['q2', 'q3', 'q4'], reveal: false });
    expect(sendCalls(p, 'sng_a', 'replace', []).map((c) => c.name)).toEqual(['cuts_add']);
    expect(sendCalls(proposal(p.cuts.map((c) => ({ ...c, on: false }))), 'sng_a', 'add')).toEqual([]);
  });
});

describe('SHOTZ panel — the view window label', () => {
  // 0.61.1 dropped the tenth on whole seconds ("3:35" vs "3:34.1"): as FOLLOW scrolled, the label changed width once a
  // second, the toolbar's hint wrapped and unwrapped, and the whole song view jumped 17 px up and down (Cole, 2026-11-19)
  it('keeps one width for every time in the same minute range, whole seconds included', () => {
    const widths = new Set<number>();
    for (let t = 60; t < 599.9; t += 0.05) widths.add(viewTimeLabel(t).length);
    expect([...widths]).toEqual([6]);
    expect(viewTimeLabel(215)).toBe('3:35.0');
    expect(viewTimeLabel(214.06)).toBe('3:34.1');
    expect(viewTimeLabel(59.96)).toBe('1:00.0');
    expect(viewTimeLabel(-1)).toBe('0:00.0');
  });
});
