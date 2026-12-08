/**
 * MOODS — keyframe companion. Each mood shapes how every track should move
 * (gain · offset · invert) and its fader pulls the whole composition toward
 * that state. Faders are MIDI-learnable (right-click); moods stack in order;
 * a mood saved as a preset comes back into any project by track name.
 */
import { useState } from 'react';
import { E, trackLabel } from '@/engine/state';
import { addMood, allMoodsOff, clearMoodMod, DEFAULT_MOD, deleteMoodPreset, loadMoodPreset, moodPresets, moveMood, removeMood, renameMood, saveMoodPreset, setMoodColor, setMoodMod, setMoodWeight, trackKey, useMoods, type Mood } from '@/engine/moods';
import { useKeyframes } from '@/engine/keyframes';
import { midiBind, midiCtx, midiFg, useMidi } from '@/engine/midi';
import { SECCOLORS } from '@/engine/analysis';
import { useApp } from '@/store/app';

export function MoodsCaption() {
  const list = useMoods((s) => s.moods);
  useMoods((s) => s.rev);
  const active = list.filter((m) => m.weight > 0).length;
  return <>{list.length ? `${list.length} moods · ${active} active · faders are MIDI-learnable` : 'shape how the tracks should move, then pull a fader'}</>;
}

export function MoodsExtras() {
  return <div className="cbtn pink" data-help-title="Add mood" data-help="Add a new mood at 0 % with a neutral row for every keyframe track in this song. Shape the tracks under ▾ SHAPE, then pull its FADER — the keys never change, only the output." onClick={() => addMood()}>+ MOOD</div>;
}

function MoodRow({ m, i, n }: { m: Mood; i: number; n: number }) {
  const [open, setOpen] = useState(false);
  const midiLearn = useApp((s) => s.midiLearn);
  const t = 'mood:' + m.id;
  const touched = Object.values(m.mods).filter((x) => x.gain !== 1 || x.offset !== 0 || x.invert).length;
  return (
    <div className={`md-row${m.weight > 0 ? ' live' : ''}`} style={{ borderLeftColor: m.color }}>
      <div className="md-head">
        <div className="md-sw" style={{ background: m.color }} title="click: next colour" data-help-title="Mood colour" data-help="Switch this mood to the next colour — its edge, percentage and fader take it." onClick={() => setMoodColor(m.id, SECCOLORS[(SECCOLORS.indexOf(m.color as typeof SECCOLORS[number]) + 1) % SECCOLORS.length])} />
        <input className="md-name" value={m.name} spellCheck={false} onChange={(e) => renameMood(m.id, e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
        <div className="md-pct" style={{ color: m.weight > 0 ? m.color : '#575d6d' }}>{Math.round(m.weight * 100)}%</div>
        <div className="md-order">
          <div className={`md-ob${i === 0 ? ' off' : ''}`} title="apply earlier" data-help-title="Apply earlier" data-help={i === 0 ? 'Already first in the stack.' : 'Move this mood up the stack. Moods apply top to bottom, so the ones below it reshape what it leaves.'} onClick={() => moveMood(m.id, -1)}>▴</div>
          <div className={`md-ob${i === n - 1 ? ' off' : ''}`} title="apply later" data-help-title="Apply later" data-help={i === n - 1 ? 'Already last in the stack.' : 'Move this mood down the stack. Moods apply top to bottom, so a later one reshapes on top of the ones above it.'} onClick={() => moveMood(m.id, 1)}>▾</div>
        </div>
        <div className="md-btn" data-help={open ? "Hide this mood's per-track rows." : `Show how this mood reshapes each keyframe track — gain, offset, invert, or SKIP to leave a track alone.${touched ? ` ${touched} track${touched === 1 ? ' is' : 's are'} changed from neutral now.` : ''}`} onClick={() => setOpen(!open)}>{open ? '▴ SHAPE' : `▾ SHAPE${touched ? ` · ${touched}` : ''}`}</div>
        <div className="md-btn del" data-help-title="Remove mood" data-help={`Remove ${m.name} and its shaping from the project at once — no confirmation and no undo. A device preset saved from it stays.`} onClick={() => removeMood(m.id)}>✕</div>
      </div>
      <div className="md-fader" onContextMenu={midiCtx(t)} data-help-title="Mood fader" data-help="Drag to pull every track this mood shapes toward its shape, from 0 % (no effect) to 100 %. Right-click to MIDI-learn a controller for it; Shift-right-click unbinds it." title="drag = blend toward this mood · right-click = MIDI learn (shift-right-click unbinds)">
        <span className="md-flbl" style={{ color: midiFg(t, midiLearn) }}>FADER{midiBind(t) ? ` · ${midiBind(t)}` : ''}</span>
        <input type="range" min={0} max={100} step={1} value={Math.round(m.weight * 100)} onChange={(e) => setMoodWeight(m.id, Number(e.target.value) / 100)} style={{ accentColor: m.color }} />
      </div>
      {open && (
        <div className="md-mods">
          {!E.kfTracks.length && <div className="md-empty">no keyframe tracks in this song yet</div>}
          {E.kfTracks.map((tr, ti) => {
            const key = trackKey(tr);
            const mod = m.mods[key] || DEFAULT_MOD();
            const has = !!m.mods[key];
            return (
              <div key={tr.id} className={`md-mod${has ? '' : ' off'}`}>
                <div className="md-tr"><div className="kf-dot" style={{ background: tr.color }} />{trackLabel(tr, ti)}{tr.name.trim() ? '' : <span className="md-dim" title="name the track so presets can match it in other songs"> · unnamed</span>}</div>
                <div className="md-ctl"><span>GAIN</span><input type="range" min={0} max={2} step={0.05} value={mod.gain} onChange={(e) => setMoodMod(m.id, key, { gain: Number(e.target.value) })} /><b>{mod.gain.toFixed(2)}</b></div>
                <div className="md-ctl"><span>OFFSET</span><input type="range" min={-1} max={1} step={0.05} value={mod.offset} onChange={(e) => setMoodMod(m.id, key, { offset: Number(e.target.value) })} /><b>{mod.offset >= 0 ? '+' : ''}{mod.offset.toFixed(2)}</b></div>
                <div className={`kf-snap${mod.invert ? ' on' : ''}`} data-help={mod.invert ? `On — this mood flips ${trackLabel(tr, ti)} (1 − value) before its gain and offset. Click to stop flipping it.` : `Flip ${trackLabel(tr, ti)} (1 − value) before this mood's gain and offset, as far as the fader is up.`} onClick={() => setMoodMod(m.id, key, { invert: !mod.invert })}>INVERT</div>
                <div className="md-btn" title={has ? 'this mood leaves the track alone' : 'shape this track'} data-help={has ? `Stop this mood reshaping ${trackLabel(tr, ti)} — its gain, offset and invert for it are dropped and the track plays its own keys under this mood.` : `Let this mood reshape ${trackLabel(tr, ti)} — its gain, offset and invert start neutral.`} onClick={() => (has ? clearMoodMod(m.id, key) : setMoodMod(m.id, key, {}))}>{has ? 'SKIP' : 'SHAPE'}</div>
              </div>
            );
          })}
          <div className="md-modfoot">
            <div className="cbtn cyan" data-help-title="Save as preset" data-help={`Save this mood's shaping on this device as ${m.name}, replacing a preset of the same name. Only named tracks are kept — a preset matches tracks by name in any project.`} onClick={() => saveMoodPreset(m.id)}>💾 SAVE AS PRESET</div>
            <div className="md-dim">presets live on this device and match tracks by name in any project</div>
          </div>
        </div>
      )}
    </div>
  );
}

export function MoodsPanel() {
  const list = useMoods((s) => s.moods);
  useMoods((s) => s.rev);
  useKeyframes((s) => s.rev);
  useMidi((s) => s.rev);
  const presets = moodPresets();
  const [pick, setPick] = useState('');
  return (
    <div className="md-body">
      <div className="md-list">
        {!list.length && (
          <div className="md-intro">
            <b>"Can we see it calmer?"</b> — one fader. A mood is a state (calm · chaotic · tense · glitchy) built by shaping how each keyframe track should move: gain, offset, invert. Pull its fader and every track blends toward that motion — the keys stay as they are, the output changes. Moods stack in order, so CHAOS can hold at 30 % while CALM swells over the top.
          </div>
        )}
        {list.map((m, i) => <MoodRow key={m.id} m={m} i={i} n={list.length} />)}
      </div>
      <div className="md-foot">
        <div className="cbtn pink" data-help-title="Add mood" data-help="Add a new mood at 0 % with a neutral row for every keyframe track in this song. Shape the tracks under ▾ SHAPE, then pull its FADER — the keys never change, only the output." onClick={() => addMood()}>+ MOOD</div>
        <select className="sn-select" value={pick} onChange={(e) => setPick(e.target.value)}>
          <option value="">{presets.length ? 'device presets…' : 'no presets yet'}</option>
          {presets.map((p) => <option key={p.name} value={p.name}>{p.name} · {Object.keys(p.mods).length} tracks</option>)}
        </select>
        <div className={`cbtn cyan${pick ? '' : ' off'}`} data-help={pick ? `Add the preset ${pick} as a new mood at 0 %. Tracks in this song with the same names take its shaping; the others start neutral.` : 'Pick a device preset in the list beside it first — LOAD adds it as a new mood.'} data-help-disabled="Pick a device preset in the list beside it first." onClick={() => { if (pick) { loadMoodPreset(pick); setPick(''); } }}>LOAD</div>
        <div className={`sn-fbtn del${pick ? '' : ' off'}`} data-help={pick ? `Delete the preset ${pick} from this device — no undo. Moods already loaded from it keep their shaping.` : 'Pick a device preset in the list beside it first — FORGET deletes it from this device.'} onClick={() => { if (pick) { deleteMoodPreset(pick); setPick(''); } }}>FORGET</div>
        <div style={{ flex: 1 }} />
        <div className="sn-fbtn" data-help="Pull every mood fader to 0 % so the tracks play their keys as authored. The moods and their shaping stay." onClick={() => allMoodsOff()}>ALL OFF</div>
      </div>
    </div>
  );
}
