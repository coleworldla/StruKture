import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { planTransfer, type TransferSide } from './songTransfer';
import { applyTransfer, chooseSource, closeTransfer, openTransfer, setAlignRunner, useSongTransfer } from './songTransferStore';
import { sliceSegment } from './kfGen/util';
import { sampleKeys } from './parameterEvaluation';
import { secondsToBeat } from './tempoMap';
import { setActiveSong, songDataFor, type KfPoint, type KfTrack } from './state';
import { useApp } from '@/store/app';
import { logEntries } from '@/log/log';
import { TransferWorkDialog } from '@/shell/TransferWorkDialog';
import type { Alignment } from './songAlign';
import type { Analysis } from './analysis';

/*
 * 0.23.1 — the head of a transferred lane is the rest of the segment the new recording cut into.
 * Round 1 made it exact, but an S, an ease-in or a bend toward one was laid again at the editor's
 * 1e-4 — 13 to 27 keys where the transfer promises 1e-3 — and the dialog and the log still said
 * "one key at 0". The head is fitted to the transfer's 1e-3 now (a few keys), and both say what it is.
 */
let seq = 0;
const newId = (p: string) => `${p}_${++seq}`;
const lane = (id: string, name: string, keys: KfPoint[], o: Partial<KfTrack> = {}): KfTrack => ({ id, name, addr: '', color: '#7dd8ff', smooth: true, keys, ...o });
const side = (o: Partial<TransferSide> = {}): TransferSide => ({ name: 'OLD', timing: { beatDur: 0.5 }, duration: 200, tracks: [], groups: [], ...o });
const TARGET = () => side({ name: 'NEW', tracks: [lane('kt1', '', [])] });

/** The worst difference between the two lanes over the new song's seconds [from, to], sampled finely. */
function worst(src: KfTrack, out: KfTrack, offset: number, from: number, to: number): number {
  let w = 0;
  for (let i = 0; i <= 4000; i++) {
    const t = from + ((to - from) * i) / 4000;
    w = Math.max(w, Math.abs(sampleKeys(src.keys, secondsToBeat({ beatDur: 0.5 }, t + offset), src.smooth) - sampleKeys(out.keys, secondsToBeat({ beatDur: 0.5 }, t), out.smooth)));
  }
  return w;
}
const headOf = (out: KfTrack, end: number) => out.keys.filter((k) => k[0] < end - 1e-6);

describe('TRANSFER: the head is the rest of the cut segment, laid within 1e-3 in a few keys [0.23.1]', () => {
  it('an S cut half way: a few keys, not thirteen — and the lane says how many', () => {
    const s = side({ tracks: [lane('s', 'Smooth', [[0, 0, 'smooth'], [8, 1, 'linear'], [12, 0.5]])] });
    const plan = planTransfer(s, TARGET(), { offset: 2, newId });
    const out = plan.tracks.find((t) => t.name === 'Smooth')!;
    const head = headOf(out, 4);
    expect(head.length).toBeGreaterThan(1);
    expect(head.length).toBeLessThanOrEqual(5);
    expect(plan.lanes[0]).toMatchObject({ droppedBefore: 1, headKeys: head.length, keysOut: head.length + 2 });
    expect(worst(s.tracks[0], out, 2, 0, 4)).toBeLessThan(1e-3);
  });

  it('every cut point, ease and span: within 1e-3 of the old lane between the keys too, in at most nine keys', () => {
    // (fitted AT 1e-3 an S cut at beat 1.368 of 8 plays 1.09e-3 off between the fit's samples: the head is held tighter)
    for (const mode of ['smooth', 'easein', 'bend:-0.200', 'bend:-0.650', 'bend:-1.000']) for (const len of [8, 64]) for (const [v0, v1] of [[0, 1], [0.9, 0.2]]) {
      for (let f = 0.03; f < 1; f += 0.047) {
        const at = Math.round(f * len * 1e3) / 1e3;
        const s = side({ tracks: [lane('s', 'L', [[0, v0, mode], [len, v1, 'linear'], [len + 4, 0.5]])] });
        const plan = planTransfer(s, TARGET(), { offset: at * 0.5, newId });
        const out = plan.tracks[plan.tracks.length - 1];
        const why = `${mode} over ${len} beats cut at ${at}`;
        expect(plan.lanes[0].headKeys, why).toBeLessThanOrEqual(9);
        expect(headOf(out, len - at).length, why).toBe(plan.lanes[0].headKeys);
        expect(worst(s.tracks[0], out, at * 0.5, 0, (len - at) * 0.5), why).toBeLessThan(1e-3);
      }
    }
  });

  it('one key where the rest of the segment is one; none when the lane\'s own next key lands on the new start', () => {
    const s = side({ tracks: [
      lane('lin', 'Linear', [[0, 0, 'linear'], [8, 1]]),
      lane('out', 'Ease out', [[0, 0.2, 'easeout'], [8, 0.7]]),
      lane('bend', 'Bend', [[0, 0.1, 'bend:0.500'], [8, 0.9]]),
      lane('on', 'On the cut', [[0, 0.1, 'smooth'], [4, 0.9, 'linear'], [8, 0.2]]),
    ] });
    const plan = planTransfer(s, TARGET(), { offset: 2, newId });
    expect(plan.lanes.map((l) => [l.name, l.droppedBefore, l.headKeys])).toEqual([['Linear', 1, 1], ['Ease out', 1, 1], ['Bend', 1, 1], ['On the cut', 1, 0]]);
    expect(plan.tracks.find((t) => t.name === 'On the cut')!.keys).toEqual([[0, 0.9, 'linear'], [4, 0.2]]);
  });

  it('sliceSegment keeps its 1e-4 for everyone else: only a caller that states a bound gets another', () => {
    const k0: KfPoint = [0, 0, 'smooth'], k1: KfPoint = [8, 1];
    expect(sliceSegment(k0, k1, 4, 8)).toEqual(sliceSegment(k0, k1, 4, 8, 1e-4));
    expect(sliceSegment(k0, k1, 4, 8)).toHaveLength(13);
    expect(sliceSegment(k0, k1, 4, 8, 9e-4).length).toBeLessThan(6);
  });
});

// ---------- what the dialog and the log say ----------

const BEAT = 0.5;
const analysis = (dur: number): Analysis => ({ dur, sr: 48000, bpm: 120, beatDur: BEAT, flux: new Float32Array(Math.round(dur * 30)), beats: [], downbeats: [], totalBeats: Math.round(dur / BEAT), sections: [], events: {}, allEvents: [], bassNotes: [], C: {}, pitchData: new Float32Array(0), wpk: new Float32Array(0) }) as unknown as Analysis;
const buffer = (dur: number) => ({ sampleRate: 48000, duration: dur, numberOfChannels: 1, length: Math.round(dur * 48000), getChannelData: () => new Float32Array(16) }) as unknown as AudioBuffer;
const aligned = (offset: number): Alignment => ({ offset, peak: 1, spread: 0, windows: [{ at: 4, offset, peak: 1 }], matched: 1, unmatched: [], sameMaster: true, disagrees: false, from: 'samples', note: 'The same master.' });

let root: Root | undefined;
let host: HTMLDivElement | undefined;
let oldId = '';

describe('TRANSFER WORK: the dialog and the log say what the head is [0.23.1]', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    setAlignRunner(async (req) => aligned(req.guess ?? 2));
    closeTransfer();
    useApp.setState({ songs: [], activeSong: 0 });
    const i = useApp.getState().addSong({ name: 'SHOW_OLD', dur: 60, bpm: 120, nEv: 0, source: '' });
    oldId = useApp.getState().songs[i].id;
    const od = songDataFor(oldId);
    od.analysis = analysis(60); od.buffer = buffer(60);
    od.kfTracks = [lane('kt_s', 'Wash', [[0, 0, 'smooth'], [8, 1, 'linear'], [12, 0.5]]), lane('kt_l', 'Strobe', [[0, 0, 'linear'], [8, 1]])];
    od.paramGroups = [];
    const j = useApp.getState().addSong({ name: 'SHOW_NEW', dur: 58, bpm: 120, nEv: 0, source: '' });
    const newId2 = useApp.getState().songs[j].id;
    const nd = songDataFor(newId2);
    nd.analysis = analysis(58); nd.buffer = buffer(58);
    nd.kfTracks = [lane('kt1', '', [])];
    useApp.setState({ activeSong: j });
    setActiveSong(newId2);
  });
  afterEach(() => {
    if (root) act(() => { root!.unmount(); });
    root = undefined; host?.remove(); host = undefined;
    closeTransfer();
    vi.unstubAllGlobals();
  });

  it('each lane says the rest of its segment plays from 0 — one key, or a few with its ease laid again — and the log says it too', async () => {
    openTransfer();
    await chooseSource(oldId);
    const plan = useSongTransfer.getState().plan!;
    const wash = plan.lanes.find((l) => l.name === 'Wash')!;
    expect(wash.headKeys).toBeGreaterThan(1);
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
    act(() => { root!.render(createElement(TransferWorkDialog)); });
    const rows = [...host.querySelectorAll('.la-rtext')].map((r) => r.textContent ?? '');
    expect(rows).toEqual([
      `${wash.keysOut} keys · 1 lived before the new start: the rest of the segment they were in plays from 0 — ${wash.headKeys} keys, its ease laid again`,
      '2 keys · 1 lived before the new start: the rest of the segment they were in plays from 0 — one key',
    ]);
    expect(host.textContent).not.toContain('one key at 0 holds');
    act(() => { applyTransfer(); });
    const line = logEntries().map((e) => e.msg).filter((m) => m.startsWith('transfer ·')).pop()!;
    expect(line).toContain(`2 keys lived before the new start: the rest of the segment they were in plays from 0 (${wash.headKeys + 1} keys — an ease laid again)`);
    expect(line).not.toContain('became one key at 0');
  });
});
