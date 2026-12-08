/**
 * IMPORT FROM ABLETON LIVE [0.53.0] — a Live Set into the song bounced from it. The song is one stretch of the set: its
 * 0:00 is the locator it starts at (the one its name matches, or the one picked here) and it runs on for its own
 * length. Every part shows what it would bring before anything is written; IMPORT writes them in one undo step (the TC
 * offset aside, as the TC OFFSET field always is).
 *
 * [0.56.0] Or its 0:00 is a bar of the set (typed), or where FIND IN SET heard it — a show MD's timecode file, cut at the
 * MD's own cue. FIND IN SET runs by itself for a timecode file and says how sure it is.
 */
import { useEffect, useMemo } from 'react';
import { backToSet, closeAbletonImport, fillAbletonTracks, runAbletonImport, runFindInSet, setAbletonChoice, setAbletonStartText, songAudible, stopFind, useAbletonImport } from '@/engine/abletonStore';
import { AbletonSetView } from './AbletonSetView';
import { abletonRefusal, ltcStartOf, planFor, planSummary } from '@/engine/abletonImport';
import { describeFind } from '@/engine/abletonFindRun';
import { alsClock } from '@/engine/ableton';
import { liveBarBeat, locatorsInOrder, parseSetStart, tracksInStretch, type AlsPart } from '@/engine/abletonPlan';
import { isNative } from '@/bridge/juce';
import { E } from '@/engine/state';
import { useTransport } from '@/engine/clock';
import { useApp } from '@/store/app';
import { useSettings } from '@/settings/settings';
import { fmt } from '@/time/smpte';

const PARTS: { part: AlsPart; label: string; help: string }[] = [
  { part: 'tempo', label: 'TEMPO', help: 'The set\'s tempo over the song as its tempo map — a ramp as one step a beat, so every beat lands where Live plays it, and Beat 1 on Live\'s bar lines. Notes and keys already in the song stay on the music.' },
  { part: 'sections', label: 'SECTIONS', help: 'The named clips of one track (the set\'s arrangement or sections track) as the song\'s sections; clips of one name back to back are one section, the stretches between them GAP. Or [0.56.0] the sections of the set-list songs already brought in from this set, laid on the set\'s timeline and cut to this song — names and colours as they are.' },
  { part: 'cues', label: 'CUES', help: 'The other locators inside the song as cues. Importing again updates them; a name, department or notes you gave one stay yours.' },
  { part: 'tc', label: 'TC OFFSET', help: 'The timecode the set\'s LTC track reads at the song\'s 0:00 — the LTC\'s start at the set\'s 0:00 plus the start\'s time — so the song follows Live\'s LTC. Unticked for a song started at a bar or where FIND IN SET heard it: a timecode file keeps the TC its own LTC gave it. Ctrl+Z puts the TC offset back with the rest.' },
  { part: 'notes', label: 'SIGNAL NOTES', help: 'The MIDI tracks\' notes as SIGNAL NOTES lanes named LIVE·<track>·<note> (a track with more than 12 notes in the song: one lane), each a linear ramp at its velocity. Importing again replaces the notes it made; notes you placed stay.' },
  { part: 'automation', label: 'KEYFRAMES LANES', help: 'Automation that changes in the song as KEYFRAMES lanes named LIVE·<track>·<device> <parameter>, scaled from the parameter\'s range to 0–1, in a LIVE SET group. Importing again replaces the keys of the lanes it made.' },
];

export function AbletonImportDialog() {
  const s = useAbletonImport();
  const songs = useApp((a) => a.songs);
  const activeSong = useApp((a) => a.activeSong);
  const ready = useApp((a) => a.ready);
  const fps = useSettings((x) => x.set.fps);
  const playing = useTransport((t) => t.playing);
  useEffect(() => {
    if (!s.open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeAbletonImport(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [s.open]);
  const song = songs.find((x) => x.id === s.songId) ?? null;
  const active = !!song && songs[activeSong]?.id === song.id && ready && E.songId === song.id && !!E.A;
  // a song opened before its length was known gets its tracks ticked once it is loaded
  useEffect(() => { if (s.open && active && !s.tracksSet) fillAbletonTracks(); }, [s.open, active, s.tracksSet, s.set]);
  // [0.56.0] a timecode file is found in the set by itself, once it is loaded (FIND IN SET listens to its music)
  useEffect(() => { if (s.open && s.mode === 'song' && s.autoFind && active && s.set && !s.busy && !s.find.busy && songAudible(s.songId)) void runFindInSet(); }, [s.open, s.mode, s.autoFind, active, s.set, s.busy, s.find.busy, s.songId]);
  const hasStart = !!s.choice && (s.choice.startBeat != null || !!s.choice.locatorId);
  const view = useMemo(() => {
    if (!s.set || !s.choice || !s.songId || !hasStart) return null;
    try {
      const plan = planFor(s.set, s.songId, s.choice, s.sources);
      return { plan, sum: planSummary(plan, s.choice, s.songId, s.set), tracks: tracksInStretch(s.set, plan.stretch), error: null as string | null };
    } catch (e) { return { plan: null, sum: null, tracks: [], error: (e as Error).message }; }
    // (the song's analysis arriving re-plans: its sections and timing)
  }, [s.set, s.choice, s.songId, s.sources, hasStart, active, s.done]);
  if (!s.open) return null;
  if (s.mode === 'set') return <AbletonSetView parts={PARTS} />;

  const clock = s.set ? alsClock(s.set.tempo) : null;
  const locs = s.set ? locatorsInOrder(s.set) : [];
  const c = s.choice;
  const sum = view?.sum ?? null;
  const on = (p: AlsPart) => !!c?.parts.includes(p);
  const toggle = (p: AlsPart, v: boolean) => c && setAbletonChoice({ parts: v ? [...c.parts, p] : c.parts.filter((x) => x !== p) });
  const toggleTrack = (key: 'noteTrackIds' | 'autoTrackIds', id: string, v: boolean) => c && setAbletonChoice({ [key]: v ? [...c[key], id] : c[key].filter((x) => x !== id) });
  const refusal = song ? (() => { try { return abletonRefusal(song.id); } catch { return null; } })() : null;
  const busy = !!s.busy || s.find.busy;
  const tcOk = c ? ltcStartOf(c.tcStart, fps) : { ok: true as const, tc: '' };
  const can = hasStart && !!c?.parts.length && !busy && !refusal && !!view?.plan && (!on('tc') || tcOk.ok);
  const atBeat = c?.startBeat != null;
  const f = s.find;
  const found = f.result && atBeat && Math.abs(f.result.startBeat - c!.startBeat!) < 1e-6 ? f.result : null;
  const typed = (text: string) => {
    if (!s.set || !clock) return;
    const r = parseSetStart(s.set, clock, text);
    if (r.ok) setAbletonChoice({ startBeat: r.beat });
  };
  const typedWhy = s.set && clock && s.startText.trim() ? (() => { const r = parseSetStart(s.set, clock, s.startText); return r.ok ? null : r.why; })() : null;
  const canFind = !!s.set && !!s.setPath && isNative() && active && !busy;
  const partLine = (p: AlsPart): string => {
    if (!sum) return '';
    if (p === 'tempo') return sum.tempo ? (sum.tempo.why ? `left as it is — ${sum.tempo.why}` : `${sum.tempo.ranges} range${sum.tempo.ranges === 1 ? '' : 's'} from ${Number(sum.tempo.bpm.toFixed(2))} BPM${sum.tempo.ramps ? ` · ${sum.tempo.ramps} ramp${sum.tempo.ramps === 1 ? '' : 's'} as a step a beat` : ''}`) : '';
    if (p === 'sections') return sum.sections ? (sum.sections.why ? `left as they are — ${sum.sections.why}` : `${sum.sections.count} section${sum.sections.count === 1 ? '' : 's'} from ${sum.sections.songs?.length ? sum.sections.songs.map((x) => `${x.name} (${x.count})`).join(', ') : `${sum.sections.fromClips} clip${sum.sections.fromClips === 1 ? '' : 's'}`}${sum.sections.joined ? ` (${sum.sections.joined} back to back joined)` : ''}${sum.sections.gaps ? ` · ${sum.sections.gaps} GAP` : ''}`) : '';
    if (p === 'cues') return sum.cues ? (sum.cues.locators.length ? sum.cues.locators.map((m) => `${m.name} at ${fmt(m.songSec)} (${m.action})`).join(' · ') : 'no other locator inside the song') : '';
    if (p === 'tc') return sum.tcOffset ? `${sum.tcOffset.would} (now ${sum.tcOffset.now})` : '';
    if (p === 'notes') return sum.notes ? `${sum.notes.reduce((n, l) => n + l.notes, 0)} notes on ${sum.notes.length} lane${sum.notes.length === 1 ? '' : 's'}` : '';
    return sum.automation ? `${sum.automation.lanes.length} lane${sum.automation.lanes.length === 1 ? '' : 's'}${sum.automation.flat ? ` · ${sum.automation.flat} that hold one value left out` : ''}` : '';
  };

  return (
    <div className="st-scrim la-scrim" onClick={() => { if (!busy) closeAbletonImport(); }}>
      <div className="la-modal wide" role="dialog" aria-label="Import from Ableton Live" onClick={(e) => e.stopPropagation()}>
        <div className="la-head">
          <div className="la-title">IMPORT FROM ABLETON LIVE</div>
          <div className="la-sub">{s.fileName}{s.set ? ` · ${s.set.creator || 'Ableton Live'}` : ''} · into <b>{song?.name ?? 'no song'}</b></div>
          {s.fromSet && <div className="cbtn" data-help="Back to the whole set: its songs, and IMPORT for all of them." onClick={backToSet}>← THE SET</div>}
          <div className="about-close" title="close (Esc)" onClick={closeAbletonImport}>✕</div>
        </div>

        {s.busy === 'reading' && <div className="la-note">reading the set…</div>}
        {s.error && <div className="la-note err">{s.error}</div>}
        {song && !active && !s.error && <div className="la-note warn">{playing ? `${song.name} is not the active song, and a song is loaded only while the show is stopped — stop it, then click ${song.name} in SET LIST` : `loading ${song.name}… — the import waits for its analysis (it places the sections, the notes and the lanes)`}</div>}

        {s.set && c && (
          <div className="la-sec">
            <div className="la-h">THE SONG STARTS AT <em>the song's 0:00 in the set — a locator, a bar, or where FIND IN SET hears it; it runs on for the song's length</em></div>
            <div className="la-bar">
              <select value={atBeat ? '' : c.locatorId} disabled={busy} onChange={(e) => { if (e.target.value) setAbletonChoice({ locatorId: e.target.value, startBeat: null }); }} data-help="The locator the song was bounced from — the import found the one whose name matches the song's; pick another when the bounce starts elsewhere.">
                <option value="">{atBeat ? 'not a locator — the bar on the right' : 'pick the locator the song was bounced from…'}</option>
                {locs.map((l) => (
                  <option key={l.id} value={l.id}>{l.name || '(unnamed)'} · {fmt(clock!.sec(l.beat))} · {Number(clock!.bpm(l.beat + 1e-9).toFixed(2))} BPM{s.tied.includes(l.id) ? ' · fits the name too' : ''}</option>
                ))}
              </select>
              <label className="la-ex" data-help-title="A BAR OF THE SET" data-help="Where the song's 0:00 is when it is not a locator — a show MD's timecode file is cut at the MD's own cue, a bar or two before the song's locator. Live's bar . beat . sixteenth (133.3.1), or the set's time (8:46.680). Enter takes it.">
                or bar
                <input className="la-num wide" value={s.startText} placeholder={c.startBeat != null ? liveBarBeat(s.set, c.startBeat) : '133.3.1'} disabled={busy} onChange={(e) => setAbletonStartText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') typed((e.target as HTMLInputElement).value); }} onBlur={(e) => { if (e.target.value.trim()) typed(e.target.value); }} />
              </label>
              {f.busy
                ? <div className="cbtn" data-help="Stop listening; the start stays as it was." onClick={stopFind}>STOP</div>
                : <div className={`cbtn${canFind ? '' : ' off'}`} data-help-title="FIND IN SET" data-help={`Listens for the song in the set: renders the set's own audio around the locator its name matches (the whole set when none does, or the match there is weak), matches the song's music against it and puts its 0:00 where it is heard — to the millisecond, on the set's beat when it is within 15 ms of one. Says how sure it is.${!s.setPath ? ' A dropped set carries no folder: pick the .als with Import from Ableton Live… instead.' : !active ? ' Waits for the song to load.' : ''}`} onClick={() => { if (canFind) void runFindInSet(); }}>FIND IN SET</div>}
            </div>
            {typedWhy && <div className="la-line err">{typedWhy}</div>}
            {view?.plan && <div className="la-hint">{atBeat ? `${view.plan.stretch.label} · ${fmt(view.plan.stretch.startSec)} in the set` : view.plan.stretch.next ? `the set runs ${fmt(view.plan.stretch.next.sec)} from here to ${view.plan.stretch.next.name}` : 'the last locator of the set'}{song?.dur ? ` · the song is ${fmt(song.dur)} long` : ''}</div>}
            {f.busy && <div className="la-note">{f.progress?.text ?? 'listening…'}</div>}
            {f.error && <div className="la-note err">FIND IN SET — {f.error}</div>}
            {found && <div className={`la-note ${found.verdict === 'weak' ? 'warn' : 'ok'}`}>FOUND at {found.label}, {fmt(found.startSec)} in the set — {describeFind(found)}{found.snapped ? ` · on the beat (${found.snapMs} ms)` : ''}{found.where === 'whole' ? ' · heard against the whole set' : ''}.{found.verdict === 'weak' ? ' Check it by ear, or type the bar.' : ''}{found.notes.length ? ` ${found.notes.join(' · ')}` : ''}</div>}
            {s.tied.length > 1 && !c.locatorId && !atBeat && <div className="la-note warn">{s.tied.length} locators fit "{song?.name}" as well — pick the one it starts at, or FIND IN SET.</div>}
            {!s.tied.length && !c.locatorId && !atBeat && !f.busy && <div className="la-note warn">No locator's name matches "{song?.name}" — pick the one it was bounced from, type the bar it starts at, or FIND IN SET.</div>}
            {view?.error && <div className="la-note err">{view.error}</div>}
          </div>
        )}

        {s.set && c && view?.plan && (
          <div className="la-sec grow">
            <div className="la-h">TAKE</div>
            <div className="la-list">
              {PARTS.map(({ part, label, help }) => (
                <div key={part} className={`la-lane${on(part) ? '' : ' off'}`}>
                  <div className="la-prow" data-help-title={label} data-help={help}>
                    <input type="checkbox" checked={on(part)} disabled={busy} onChange={(e) => toggle(part, e.target.checked)} />
                    <div className="la-pname">{label}</div>
                    <div className="la-rtext">{partLine(part)}</div>
                  </div>
                  {part === 'sections' && on('sections') && (
                    <div className="la-bar">
                      <span className="la-hint">from</span>
                      <select value={c.sectionsFrom === 'songs' ? 'songs' : `clips:${c.sectionsTrackId ?? ''}`} disabled={busy} onChange={(e) => (e.target.value === 'songs' ? setAbletonChoice({ sectionsFrom: 'songs' }) : setAbletonChoice({ sectionsFrom: 'clips', sectionsTrackId: e.target.value.slice(6) || null }))} data-help="The named clips of one track of the set — or the sections of the set-list songs already brought in from this set, laid on the set's timeline (where two cover one moment, the song that starts at a locator wins).">
                        <option value="clips:">no track</option>
                        {s.set!.tracks.filter((t) => t.kind === 'midi' && t.midiClips.some((x) => x.name.trim())).map((t) => <option key={t.id} value={`clips:${t.id}`}>the clips of {t.name}</option>)}
                        <option value="songs">the set-list songs from this set ({s.sources.filter((x) => x.songId !== s.songId).length})</option>
                      </select>
                    </div>
                  )}
                  {part === 'tc' && on('tc') && (
                    <div className="la-bar">
                      <label className="la-ex" data-help="The timecode the set's LTC track (TC 12, say) plays at the set's 0:00 — bar 1. Kept for the next import on this computer.">
                        the LTC reads
                        <input className="la-num wide" value={c.tcStart} disabled={busy} onChange={(e) => setAbletonChoice({ tcStart: e.target.value })} onBlur={(e) => { const ok = ltcStartOf(e.target.value, fps); if (ok.ok) setAbletonChoice({ tcStart: ok.tc }); }} />
                        at the set's 0:00
                      </label>
                      {!tcOk.ok && <span className="la-line err">{tcOk.why}</span>}
                    </div>
                  )}
                  {part === 'notes' && on('notes') && (
                    <div className="la-bar">
                      {view.tracks.filter((t) => t.notes > 0).map((t) => (
                        <label key={t.id} className="la-ex"><input type="checkbox" checked={c.noteTrackIds.includes(t.id)} disabled={busy} onChange={(e) => toggleTrack('noteTrackIds', t.id, e.target.checked)} /> {t.name} <span className="la-hint">{t.notes}</span></label>
                      ))}
                      {!view.tracks.some((t) => t.notes > 0) && <span className="la-hint">no MIDI notes play in the song</span>}
                    </div>
                  )}
                  {part === 'automation' && on('automation') && (
                    <div className="la-bar">
                      {view.tracks.filter((t) => t.envelopes > 0).map((t) => (
                        <label key={t.id} className="la-ex"><input type="checkbox" checked={c.autoTrackIds.includes(t.id)} disabled={busy} onChange={(e) => toggleTrack('autoTrackIds', t.id, e.target.checked)} /> {t.name} <span className="la-hint">{t.envelopes}</span></label>
                      ))}
                      {!view.tracks.some((t) => t.envelopes > 0) && <span className="la-hint">no automation changes in the song</span>}
                    </div>
                  )}
                </div>
              ))}
            </div>
            {view.plan.notesOut.map((n, i) => <div key={i} className="la-note warn">{n}</div>)}
          </div>
        )}

        {s.done && <div className="la-note ok">{s.done.changed ? `Imported into ${s.done.song}. Ctrl+Z puts the song back, TC offset and all.` : `${s.done.song} already has all of it — nothing changed.`}</div>}
        {refusal && active && <div className="la-note warn">{refusal}</div>}

        <div className="la-foot">
          <div className="la-status">{hasStart && view?.plan ? `${view.plan.stretch.label} at ${fmt(view.plan.stretch.startSec)} in the set → ${song?.name ?? 'the song'}'s 0:00` : 'Pick the locator the song starts at, type a bar, or FIND IN SET.'}</div>
          <div className={`cbtn${f.busy ? ' off' : ''}`} onClick={closeAbletonImport}>{s.done ? 'CLOSE' : 'CANCEL'}</div>
          <div className={`cbtn pink${can ? '' : ' off'}`} title="write the ticked parts into the song, in one undo step" onClick={() => { if (can) runAbletonImport(); }}>
            {s.busy === 'importing' ? 'IMPORTING…' : 'IMPORT'}
          </div>
        </div>
      </div>
    </div>
  );
}
