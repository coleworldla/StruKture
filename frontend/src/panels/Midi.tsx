import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react';
import { E } from '@/engine/state';
import { drawMidi, drawNoteInsp, midiHitAt, midiInspect, setMidiCanvas } from '@/engine/drawMidi';
import { initMidi, midiDevOpts, midiInDot, setMidiChan, setMidiDev, useMidi } from '@/engine/midi';
import { midiStats } from '@/engine/midiFile';
import { songMidiToNotes } from '@/engine/midiNotes';
import { duration, scrubStart, useTransport } from '@/engine/clock';
import { markDirty, registerDrawer, registerRef } from '@/engine/tick';
import { useApp } from '@/store/app';
import { useSettings } from '@/settings/settings';

const CH_OPTS = Array.from({ length: 16 }, (_, i) => String(i + 1));

export function MidiCaption() {
  const ready = useApp((s) => s.ready);
  useApp((s) => s.analysisRev);
  return <>{ready ? midiStats(E.A) : ''}</>;
}

export function MidiPanel() {
  const ready = useApp((s) => s.ready);
  const selNote = useApp((s) => s.selNote);
  const setSelNote = useApp((s) => s.setSelNote);
  useMidi((s) => s.rev);
  const chans = useMidi((s) => s.chans);
  const midiIn = useSettings((s) => s.set.midiIn);
  useTransport((s) => s.playing);
  const canvas = useRef<HTMLCanvasElement>(null);
  const ni = useRef<(HTMLCanvasElement | null)[]>([null, null, null]);
  const selRef = useRef(selNote);
  selRef.current = selNote;

  useEffect(() => {
    initMidi();
    const cvEl = canvas.current;
    setMidiCanvas(cvEl);
    const draw = () => { drawMidi(cvEl, selRef.current); drawNoteInsp(ni.current, selRef.current); };
    registerDrawer('midi', draw);
    const ro = new ResizeObserver(draw);
    if (cvEl) ro.observe(cvEl);
    return () => { registerDrawer('midi', null); ro.disconnect(); setMidiCanvas(null); };
  }, []);

  useEffect(() => { markDirty(); }, [selNote, ready]);

  const midiClick = (e: ReactPointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const hit = midiHitAt(e.clientX - r.left, e.clientY - r.top);
    markDirty();
    if (hit) setSelNote(hit.id);
    else scrubStart(e, (x, rr) => (x / rr.width) * duration());
  };

  const insp = ready ? midiInspect(selNote) : null;
  const payload = insp ? insp.payload : [];

  return (
    <>
      <div className="md-body md-roll" data-help-title="MIDI roll"
        data-help="Click a drum hit (HAT, SNARE, KICK rows) or a pitched bass note to inspect it below. Click or drag anywhere else to scrub the playhead — playback pauses while you drag and resumes when you let go."
        onPointerDown={midiClick}>
        <canvas ref={canvas} />
        <div className="playhead" ref={(el) => registerRef('ph_midi', el)} />
      </div>
      <div className="md-io">
        <div className="md-dot" style={{ background: midiInDot() }} />
        <div className="md-lbl">MIDI IN</div>
        <select className="md-dev" value={midiIn} onChange={(e) => setMidiDev(e.target.value)}>
          {midiDevOpts().map((v) => <option key={v} value={v}>{v}</option>)}
        </select>
        <div style={{ flex: 1 }} />
        <div className="cbtn cyan" data-help-title="MIDI → SIGNAL NOTES"
          data-help="These bass notes and drum hits become notes on MIDI·KICK, MIDI·SNARE, MIDI·HAT and MIDI·BASS lanes in SIGNAL NOTES, every one the same plain linear ramp, from 0 up to its MIDI velocity. Re-run replaces the notes it made before; your own notes stay. One undo step."
          style={E.A ? undefined : { opacity: 0.45 }} onClick={() => { songMidiToNotes(); }}>→ SIGNAL NOTES</div>
        <div className="md-lbl">MAP</div>
        <div className="md-chips">
          {chans.map((mc) => (
            <div key={mc.name} className="md-chip">
              <div className="md-chipdot" style={{ background: mc.color }} />
              <div className="md-chipname">{mc.name}</div>
              <select value={String(mc.ch)} onChange={(e) => setMidiChan(mc.name, Number(e.target.value))}>
                {CH_OPTS.map((c) => <option key={c} value={c}>CH {c}</option>)}
              </select>
            </div>
          ))}
        </div>
      </div>
      <div className="md-insp">
        <div style={{ flex: 'none' }}>
          <div className="md-nname" style={{ color: insp ? insp.color : '#575d6d' }}>{insp ? insp.name : '—'}</div>
          <div className="md-nmeta">{insp ? insp.meta : 'click a note in the roll'}</div>
        </div>
        <div className="md-payload">
          {payload.map((np, i) => (
            <div key={np.name} className="md-pl">
              <div className="md-plhead"><span>{np.name}</span><span>{np.val}</span></div>
              <div className="md-plbox"><canvas ref={(el) => { ni.current[i] = el; }} /></div>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
