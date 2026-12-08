import { secondsToBeat } from './tempoMap';
/**
 * MIDI — Web MIDI learn / map (the prototype's initMidi / onMidi / applyMidi),
 * the per-stream output channel map, and the MIDI IN device pick shared with
 * Settings. Bindings persist device-locally (`strukture-midi-map-v1`).
 */
import { create } from 'zustand';
import { E } from './state';
import { bakePreset, cfg } from './curves';
import { editorPts } from './drawNotes';
import { bumpNotes, findNote, newNoteId, pushUndo, snLegal, snSnap } from './notes';
import { setRateV, useTransport } from './clock';
import { handTimedPos } from './handTimed';
import { markDirty } from './tick';
import { LS, readJSON, writeJSON } from '@/persist/local';
import { useSettings } from '@/settings/settings';
import { useApp } from '@/store/app';
import { log, logOnce } from '@/log/log';
import { markProjectDirty } from './projectStore';
import { setMoodWeight, useMoods } from './moods';
import { isStandbyNow } from './backupGate';

export type MidiBinding = { type: 'cc'; ch: number; cc: number } | { type: 'note'; ch: number; note: number };

export const MIDI_TARGETS: Record<string, string> = {
  vel: 'Note velocity', blend: 'Blend amount', bez0: 'Bezier P1 X', bez1: 'Bezier P1 Y', bez2: 'Bezier P2 X', bez3: 'Bezier P2 Y',
  tempo: 'Tempo', edY: 'Editor point · value', edX: 'Editor point · time',
};

export interface MidiChan { name: string; color: string; ch: number }

export const DEFAULT_MIDI_CHANS = (): MidiChan[] => [
  { name: 'BASS', color: '#ff8a3d', ch: 2 }, { name: 'KICK', color: '#ff5c33', ch: 10 }, { name: 'SNARE', color: '#ffc94d', ch: 11 }, { name: 'HAT', color: '#7dd8ff', ch: 12 },
];

export const NO_MIDI_INPUT = 'No input — file analysis';

interface MidiState {
  map: Record<string, MidiBinding>;
  status: string;
  /** connected Web MIDI input names */
  inputs: string[];
  outputs: string[];
  /** output channel per extracted stream (project-scoped) */
  chans: MidiChan[];
  /** last input activity (performance.now()) */
  lastIn: number;
  rev: number;
}

export const useMidi = create<MidiState>(() => ({
  map: readJSON<Record<string, MidiBinding>>(LS.midiMap, {}), status: 'requesting MIDI access…', inputs: [], outputs: [], chans: DEFAULT_MIDI_CHANS(), lastIn: 0, rev: 0,
}));

const bump = () => useMidi.setState((s) => ({ rev: s.rev + 1 }));

export function midiName(t: string): string {
  if (t.startsWith('lane:')) { const l = E.lanes[+t.slice(5)]; return `Lane · ${l ? l.name : '?'} (pad = add note, knob = velocity)`; }
  if (t.startsWith('mood:')) { const m = useMoods.getState().moods.find((x) => x.id === t.slice(5)); return `Mood fader · ${m ? m.name : '?'}`; }
  // FILLER [0.58.0]: a button (a pad's note, or a CC as it goes up) that punts a filler, or goes back to the song
  if (t === FILLER_SONG_TARGET) return 'Filler · back to the song';
  if (t.startsWith(FILLER_MIDI_PREFIX)) { const s = useApp.getState().songs.find((x) => x.id === t.slice(FILLER_MIDI_PREFIX.length)); return `Filler · ${s ? s.name : '?'} (button)`; }
  return MIDI_TARGETS[t] || t;
}

/** FILLER [0.58.0]: MIDI learn targets — `filler:<id>` starts that filler, `filler:song` goes back to the song */
export const FILLER_MIDI_PREFIX = 'filler:';
export const FILLER_SONG_TARGET = 'filler:song';
/** a CC button sends 127 then 0: only its way up is a press (per target) */
const fillerCcUp = new Map<string, boolean>();

/** A learned filler button: a note-on, or a CC crossing the middle upwards, punts (true when `t` is a filler target). */
export function applyFillerMidi(t: string, v: number, isNote: boolean): boolean {
  if (!t.startsWith(FILLER_MIDI_PREFIX)) return false;
  if (!isNote) {
    const was = fillerCcUp.get(t) ?? false;
    const up = v >= 0.5;
    fillerCcUp.set(t, up);
    if (!up || was) return true;
  }
  void import('./fillerEdits').then((m) => (t === FILLER_SONG_TARGET ? m.backToSong('midi') : m.startFiller(t.slice(FILLER_MIDI_PREFIX.length), 'midi')));
  return true;
}

/**
 * FILLER [0.58.0]: a removed filler's button goes with it — its binding (`filler:<id>`), a learn armed for it and its CC
 * state. Returns the binding it had ('N36·10', for the removal's LOG line), '' when none. No LOG line of its own.
 */
export function forgetFillerMidi(fillerId: string): string {
  const t = FILLER_MIDI_PREFIX + fillerId;
  fillerCcUp.delete(t);
  const app = useApp.getState();
  if (app.midiLearn === t) app.setMidiLearn(null);
  const had = midiBind(t);
  const s = useMidi.getState();
  if (!s.map[t]) return '';
  const map = { ...s.map };
  delete map[t];
  useMidi.setState({ map });
  saveMidiMap();
  bump();
  return had;
}

export function saveMidiMap(): void {
  writeJSON(LS.midiMap, useMidi.getState().map);
}

/** "CC74·1" / "N36·10" for a bound target, '' when unbound. */
export function midiBind(t: string): string {
  const m = useMidi.getState().map[t];
  return m ? `${m.type === 'note' ? 'N' + m.note : 'CC' + m.cc}·${m.ch + 1}` : '';
}

export function setMidiChan(name: string, ch: number): void {
  useMidi.setState((s) => ({ chans: s.chans.map((c) => (c.name === name ? { ...c, ch } : c)) }));
  log('info', 'midi', `${name} → CH ${ch}`);
  bump();
  markProjectDirty('project');
}

export function setMidiChans(chans: MidiChan[]): void {
  useMidi.setState({ chans: chans.map((c) => ({ ...c })) });
  bump();
}

export function setMidiMap(map: Record<string, MidiBinding>): void {
  useMidi.setState({ map: { ...map } });
  saveMidiMap();
  bump();
}

/** Toggle learn mode for a target (starts Web MIDI on first use). */
export function midiLearn(t: string): void {
  initMidi();
  const app = useApp.getState();
  if (app.midiLearn === t) { app.setMidiLearn(null); return; }
  log('info', 'midi', `learn → ${midiName(t)}`);
  app.setMidiLearn(t);
}

export function midiUnbind(t: string): boolean {
  const s = useMidi.getState();
  if (!s.map[t]) return false;
  const map = { ...s.map };
  delete map[t];
  useMidi.setState({ map });
  saveMidiMap();
  log('info', 'midi', `unbound ${midiName(t)}`);
  bump();
  return true;
}

/** Context-menu handler: right-click = learn, shift-right-click = unbind. */
export function midiCtx(t: string): (e: { preventDefault(): void; stopPropagation(): void; shiftKey: boolean }) => void {
  return (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.shiftKey && midiUnbind(t)) return;
    midiLearn(t);
  };
}

/** Accent when learning, amber when bound, else the given idle colour (prototype midiFg). */
export function midiFg(t: string, learning: string | null, idle = '#575d6d'): string {
  return learning === t ? '#ff4d8f' : midiBind(t) ? '#ffc94d' : idle;
}

// ---------- Web MIDI ----------

interface MidiPort { name?: string | null; onmidimessage?: ((ev: { data: Uint8Array | null; timeStamp?: number }) => void) | null; send?: (d: number[]) => void }
interface PortMap { forEach: (cb: (port: MidiPort) => void) => void }
interface MidiAccess { inputs: PortMap; outputs: PortMap; onstatechange: (() => void) | null }

let access: MidiAccess | null = null;
let midiInit = false;
let fu: ReturnType<typeof setTimeout> | null = null;

function hook() {
  if (!access) return;
  const want = useSettings.getState().set.midiIn;
  let n = 0;
  const inputs: string[] = [];
  access.inputs.forEach((inp) => {
    inputs.push(inp.name || 'MIDI input');
    const use = want === NO_MIDI_INPUT || !want || inp.name === want;
    inp.onmidimessage = use ? onMidi : null;
    if (use) n += 1;
  });
  const outputs: string[] = [];
  access.outputs.forEach((o) => outputs.push(o.name || 'MIDI output'));
  useMidi.setState({ inputs, outputs, status: n ? `${n} MIDI input${n === 1 ? '' : 's'} live` : 'no MIDI inputs connected' });
  bump();
}

export function initMidi(): void {
  if (midiInit) return;
  midiInit = true;
  const nav = navigator as Navigator & { requestMIDIAccess?: (o?: { sysex: boolean }) => Promise<MidiAccess> };
  if (!nav.requestMIDIAccess) {
    useMidi.setState({ status: 'Web MIDI unavailable in this browser' });
    log('warn', 'midi', 'Web MIDI unavailable in this browser');
    return;
  }
  nav.requestMIDIAccess({ sysex: false }).then((acc) => {
    access = acc as unknown as MidiAccess;
    hook();
    acc.onstatechange = hook;
    log('info', 'midi', 'Web MIDI ready');
  }, () => {
    useMidi.setState({ status: 'MIDI access denied' });
    log('warn', 'midi', 'MIDI access denied');
  });
}

/** Web MIDI was asked for this session (Settings, the MIDI panel, a MIDI learn): until then learned controls do nothing [0.39.0]. */
export function midiStarted(): boolean {
  return midiInit;
}

/** Re-hook inputs after the MIDI IN device changes in Settings / the MIDI panel. */
export function rehookMidi(): void {
  if (access) hook(); else initMidi();
}

export function midiOutputNames(): string[] {
  return useMidi.getState().outputs;
}

export function midiOutput(name: string): MidiPort | null {
  if (!access) return null;
  let found: MidiPort | null = null;
  access.outputs.forEach((o) => { if (!found && (o.name === name || !name || name === 'None')) found = o; });
  return found;
}

/** an output by exact name — no None / '' / first-port fallback, unlike midiOutput (MIDI NOTE routes, 0.42.0) */
export function midiOutputExact(name: string): MidiPort | null {
  if (!access || !name || name === 'None') return null;
  let found: MidiPort | null = null;
  access.outputs.forEach((o) => { if (!found && o.name === name) found = o; });
  return found;
}

/** Web MIDI answered (its ports are listed): false while it is still opening, or when it was refused */
export function midiAccessReady(): boolean {
  return !!access;
}

/** A Web MIDI message: its bytes, and when it arrived (a performance.now() time in Chromium). */
export const onMidi = (ev: { data: Uint8Array | null; timeStamp?: number }): void => {
  if (!ev.data || ev.data.length < 3) return;
  const [st, d1, d2] = ev.data;
  const type = st & 0xf0;
  const ch = st & 0x0f;
  if (type !== 0xb0 && type !== 0x90) return;
  if (type === 0x90 && d2 === 0) return;
  useMidi.setState({ lastIn: performance.now() });
  const L = useApp.getState().midiLearn;
  if (L) {
    const map = { ...useMidi.getState().map, [L]: type === 0xb0 ? { type: 'cc', ch, cc: d1 } as MidiBinding : { type: 'note', ch, note: d1 } as MidiBinding };
    useMidi.setState({ map });
    saveMidiMap();
    log('info', 'midi', `learned ${midiBind(L)} → ${midiName(L)}`);
    useApp.getState().setMidiLearn(null);
    bump();
    return;
  }
  for (const [t, m] of Object.entries(useMidi.getState().map)) {
    if (m.ch !== ch) continue;
    if (m.type === 'cc' && type === 0xb0 && m.cc === d1) applyMidi(t, d2 / 127, false, ev.timeStamp);
    else if (m.type === 'note' && type === 0x90 && m.note === d1) applyMidi(t, d2 / 127, true, ev.timeStamp);
  }
};

/**
 * Drive a learned target with a 0–1 value (prototype applyMidi). `at` is when the message arrived (the event's timeStamp).
 * On a STANDBY computer (BACKUP [0.43.0]) a learned control does nothing — TEMPO, a MOODS fader, a pad's note, a knob's
 * edit all belong to the LIVE computer, whose show this one copies; one LOG line says so. Learning itself still works.
 */
export function applyMidi(t: string, v: number, isNote: boolean, at?: number): void {
  if (isStandbyNow()) { logOnce('info', 'midi', 'standby-learn', 'STANDBY — MIDI learn controls work on the LIVE computer'); return; }
  const app = useApp.getState();
  const sel = () => findNote(app.snSel);
  if (t === 'vel') { const sn = sel(); if (sn) sn.velocity = v; }
  else if (t === 'blend') app.setBlendAmt(v);
  else if (t.startsWith('bez')) { const cf = cfg(app.selLane); cf.bez = cf.bez || [0.25, 0.1, 0.75, 0.9]; cf.bez[+t[3]] = v; }
  else if (t === 'tempo') setRateV(Math.round((0.5 + v) * 100));
  else if (t.startsWith('mood:')) { setMoodWeight(t.slice(5), v); return; }
  else if (applyFillerMidi(t, v, isNote)) return;
  else if (t === 'edY' || t === 'edX') {
    const sn = app.selLane === 'NOTE' ? sel() : undefined;
    if (app.selLane === 'NOTE' && sn && (!sn.kf || sn.kf.length < 2)) bakePreset(sn);
    const pts = editorPts(app.selLane, sn);
    const i = E.edLast ?? -1;
    if (pts && pts[i]) {
      if (t === 'edY') pts[i][1] = v;
      else {
        let mx = v;
        if (i === 0) mx = 0;
        if (i === pts.length - 1) mx = 1;
        if (i > 0) mx = Math.max(mx, pts[i - 1][0] + 0.01);
        if (i < pts.length - 1) mx = Math.min(mx, pts[i + 1][0] - 0.01);
        pts[i][0] = mx;
      }
    }
  } else if (t.startsWith('lane:')) {
    const lane = +t.slice(5);
    if (!E.lanes[lane] || !E.A) return;
    if (isNote) {
      // while playing, where the pad was HEARD when it was hit — now() is the render position, ahead of the speakers by the
      // output latency, and put a hit exactly on an audible downbeat that much late; paused, the playhead
      const beat = snSnap(secondsToBeat(E.A, handTimedPos(at)));
      const start = snLegal(lane, '', beat, 2);
      const cur = sel();
      pushUndo();
      const nn = { id: newNoteId(), lane, start, dur: 2, label: `${E.lanes[lane].name} ${E.notes.filter((n) => n.lane === lane).length + 1}`, velocity: Math.max(0.1, v), curve: cur ? cur.curve : 'pluck' };
      E.notes.push(nn);
      app.setSnSel(nn.id);
    } else { const sn = sel(); if (sn && sn.lane === lane) sn.velocity = v; }
  }
  markDirty();
  if (!fu) fu = setTimeout(() => { fu = null; bumpNotes(); useApp.getState().bumpCurves(); bump(); }, 50);
}

/** MIDI IN dot colour: dark when no input is chosen, green while playing, grey otherwise (prototype midiInDot). */
export function midiInDot(): string {
  const dev = useSettings.getState().set.midiIn;
  if (dev === NO_MIDI_INPUT) return '#262a35';
  return useTransport.getState().playing ? '#6ee7b7' : '#8a90a0';
}

/** Selectable MIDI IN devices: the file-analysis mode plus every connected input (prototype midiDevOpts). */
export function midiDevOpts(): string[] {
  const cur = useSettings.getState().set.midiIn;
  const set = new Set<string>([NO_MIDI_INPUT, ...useMidi.getState().inputs]);
  if (cur) set.add(cur);
  return [...set];
}

export function setMidiDev(v: string): void {
  log('info', 'midi', `input → ${v}`);
  useSettings.getState().update('midiIn', v);
  rehookMidi();
}
