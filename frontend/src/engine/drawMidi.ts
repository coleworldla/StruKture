/**
 * MIDI panel piano roll (prototype drawMidi / drawNoteInsp): three drum rows
 * (HAT F#1 · SNARE D1 · KICK C1) over the pitched bass notes, click-to-select
 * with an inspector footer showing three 8-point envelopes for the selection.
 */
import { E } from './state';
import type { AnEvent, BassNote } from './analysis';
import { cv, grid } from './draw';
import { evCurveAround } from './curves';
import { fmt } from '@/time/smpte';

export interface MidiHit { x0: number; x1: number; y0: number; y1: number; id: string; ev?: AnEvent; note?: BassNote; name?: string; color: string }

const NN = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const ROWS: { name: string; color: string; kind: 'HAT' | 'SNARE' | 'KICK' }[] = [
  { name: 'HAT F#1', color: '#7dd8ff', kind: 'HAT' }, { name: 'SNARE D1', color: '#ffc94d', kind: 'SNARE' }, { name: 'KICK C1', color: '#ff5c33', kind: 'KICK' },
];

let hits: MidiHit[] = [];
let canvas: HTMLCanvasElement | null = null;

export function setMidiCanvas(c: HTMLCanvasElement | null): void { canvas = c; }

export function drawMidi(c: HTMLCanvasElement | null = canvas, selNote: string | null): void {
  const g = cv(c);
  if (!g) return;
  const { x, w, h } = g;
  const A = E.A;
  hits = [];
  if (!A) return;
  grid(x, w, h);
  const dur = A.dur;
  const drumH = Math.round(h * 0.42);
  const rh = drumH / 3;
  ROWS.forEach((r, ri) => {
    const y = ri * rh;
    x.fillStyle = '#ffffff05';
    if (ri % 2) x.fillRect(0, y, w, rh);
    A.events[r.kind].forEach((ev, ei) => {
      const px = (ev.t / dur) * w;
      const id = `d${ri}-${ei}`;
      const sel = selNote === id;
      x.fillStyle = sel ? '#fff' : r.color;
      x.globalAlpha = sel ? 1 : 0.45 + ev.intensity * 0.55;
      x.fillRect(px, y + 5, Math.max(3, (ev.dur / dur) * w * 0.5), rh - 10);
      x.globalAlpha = 1;
      const [nm, note] = r.name.split(' ');
      hits.push({ x0: px, x1: px + 6, y0: y, y1: y + rh, id, ev, name: `${note} · ${nm}`, color: r.color });
    });
    x.font = '9px "Red Hat Mono",monospace';
    const tw = x.measureText(r.name).width;
    x.fillStyle = '#0e0f13d0';
    x.fillRect(2, y + 3, tw + 8, 13);
    x.fillStyle = '#8a90a0';
    x.fillText(r.name, 6, y + 13);
  });
  x.strokeStyle = '#262a35';
  x.beginPath();
  x.moveTo(0, drumH + 0.5);
  x.lineTo(w, drumH + 0.5);
  x.stroke();
  const midis = A.bassNotes.map((nn) => nn.midi);
  const lo = Math.min(...midis, 36) - 2;
  const hi = Math.max(...midis, 48) + 2;
  A.bassNotes.forEach((nn, ni) => {
    const px = (nn.t / dur) * w;
    const nw = Math.max(4, (nn.dur / dur) * w);
    const y = drumH + 8 + (1 - (nn.midi - lo) / (hi - lo)) * (h - drumH - 20);
    const id = `b-${ni}`;
    const sel = selNote === id;
    x.fillStyle = sel ? '#fff' : '#ff8a3d';
    x.globalAlpha = sel ? 1 : 0.75;
    x.fillRect(px, y, nw, 6);
    x.globalAlpha = 1;
    hits.push({ x0: px, x1: px + nw, y0: y - 4, y1: y + 10, id, note: nn, color: '#ff8a3d' });
  });
  x.font = '9px "Red Hat Mono",monospace';
  const btw = x.measureText('BASS (pitched)').width;
  x.fillStyle = '#0e0f13d0';
  x.fillRect(2, drumH + 4, btw + 8, 13);
  x.fillStyle = '#8a90a0';
  x.fillText('BASS (pitched)', 6, drumH + 14);
}

/** Last drawn hit under the point (the prototype keeps the last match). */
export function midiHitAt(mx: number, my: number): MidiHit | null {
  let found: MidiHit | null = null;
  for (const h of hits) if (mx >= h.x0 - 3 && mx <= h.x1 + 3 && my >= h.y0 && my <= h.y1) found = h;
  return found;
}

export interface NoteInsp { name: string; meta: string; color: string; payload: { name: string; val: string }[]; curves: [number, number][][] }

/** Inspector data for a selection id ('d<row>-<i>' drum hit or 'b-<i>' bass note). */
export function midiInspect(selNote: string | null): NoteInsp | null {
  const A = E.A;
  if (!A || !selNote) return null;
  const b = /^b-(\d+)$/.exec(selNote);
  if (b) {
    const nn = A.bassNotes[+b[1]];
    if (!nn) return null;
    return {
      name: NN[nn.midi % 12] + (Math.floor(nn.midi / 12) - 1), color: '#ff8a3d',
      meta: `BASS · vel ${nn.vel} · ${fmt(nn.t)} · conf ${nn.conf.toFixed(2)}`,
      payload: [{ name: 'ENERGY', val: '8 pts' }, { name: 'BRIGHTNESS', val: '8 pts' }, { name: 'CONFIDENCE', val: nn.conf.toFixed(2) }],
      curves: [evCurveAround(nn.t, nn.dur, 'energy'), evCurveAround(nn.t, nn.dur, 'brightness'), Array.from({ length: 8 }, (_, i) => [i / 7, nn.conf * (0.9 + 0.1 * Math.sin(i))] as [number, number])],
    };
  }
  const d = /^d(\d)-(\d+)$/.exec(selNote);
  if (d) {
    const r = ROWS[+d[1]];
    const e2 = r && A.events[r.kind][+d[2]];
    if (!e2) return null;
    return {
      name: r.name.split(' ')[0], color: r.color,
      meta: `${fmt(e2.t)} · dur ${e2.dur.toFixed(2)}s · i ${e2.intensity.toFixed(2)}`,
      payload: [{ name: 'TRANSIENT', val: `${e2.curve.length} pts` }, { name: 'BRIGHTNESS', val: '8 pts' }, { name: 'ENVELOPE', val: 'norm' }],
      curves: [e2.curve, evCurveAround(e2.t, e2.dur, 'brightness'), e2.curve.map(([a, bb]) => [a, Math.min(1, bb * 0.9 + 0.1)] as [number, number])],
    };
  }
  return null;
}

export function drawNoteInsp(canvases: (HTMLCanvasElement | null)[], selNote: string | null): void {
  const sel = midiInspect(selNote);
  canvases.forEach((c, i) => {
    const g = cv(c, 20);
    if (!g) return;
    const { x, w, h } = g;
    const arr = sel?.curves[i];
    if (!arr || !arr.length) return;
    x.beginPath();
    arr.forEach(([px, py], j) => { const cx = px * w; const cy = h - 2 - py * (h - 4); if (j === 0) x.moveTo(cx, cy); else x.lineTo(cx, cy); });
    x.strokeStyle = ['#ff4d8f', '#b48cff', '#6ee7b7'][i];
    x.lineWidth = 1.4;
    x.stroke();
  });
}
