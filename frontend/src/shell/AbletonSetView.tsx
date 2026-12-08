/**
 * IMPORT FROM ABLETON LIVE, the whole set [0.54.0]: the set's songs (the locators ticked, each to the next one ticked),
 * the set-list song each one already is, and IMPORT N SONGS — the others rendered from the set's own audio into the
 * StruKture home's Live Sets folder and added to SET LIST, and every one given the set's tempo, sections, cues, TC
 * offset, notes and lanes (engine/abletonSetImport.ts). Nothing has to be bounced in Live.
 *
 * [0.56.0] SET-LIST SONGS CUT ELSEWHERE: songs already in SET LIST that are not the set's own — a show MD's timecode
 * files, cut at the MD's cues — ticked (the timecode files by default) and FIND & IMPORT: each loaded in turn, found in
 * the set by ear and imported from where it was heard (TC OFFSET only when asked: each keeps the TC of its own LTC).
 */
import { useMemo } from 'react';
import { chooseSetSong, closeAbletonImport, DROPPED_SET_WHY, runFindAndImport, runLiveSetImport, setFindTc, setLiveSetChoice, stopLiveSetImport, toggleFindSong, toggleSetPart, toggleSetSong, useAbletonImport } from '@/engine/abletonStore';
import { findCandidates, leftOutText, setListSongFor, setSongs, staleRender, staleRenderText } from '@/engine/abletonSetImport';
import { liveBarBeat } from '@/engine/abletonPlan';
import { songChannel } from '@/engine/channel';
import { isNative } from '@/bridge/juce';
import { ltcStartOf } from '@/engine/abletonImport';
import { alsClock } from '@/engine/ableton';
import { locatorsInOrder, type AlsPart } from '@/engine/abletonPlan';
import { useTransport } from '@/engine/clock';
import { useApp } from '@/store/app';
import { useSettings } from '@/settings/settings';
import { fmt } from '@/time/smpte';

const PHASE: Record<string, string> = { render: 'RENDERING', add: 'ADDING TO SET LIST', import: 'IMPORTING', done: 'DONE' };

export function AbletonSetView({ parts }: { parts: { part: AlsPart; label: string; help: string }[] }) {
  const s = useAbletonImport();
  const songs = useApp((a) => a.songs);
  const fps = useSettings((x) => x.set.fps);
  const playing = useTransport((t) => t.playing);
  const set = s.set;
  const c = s.setChoice;
  const clock = useMemo(() => (set ? alsClock(set.tempo) : null), [set]);
  const list = useMemo(() => (set && c ? setSongs(set, c.songs, c.audio) : []), [set, c]);
  const busy = !!s.busy;
  const tcOk = c ? ltcStartOf(c.tcStart, fps) : { ok: true as const, tc: '' };
  const audioTracks = set ? set.tracks.filter((t) => t.kind === 'audio' && t.audioClips.some((x) => !x.disabled)) : [];
  const matched = new Map(list.map((x) => [x.locator.id, set ? setListSongFor(set, x, songs) : null]));
  const toRender = list.filter((x) => !matched.get(x.locator.id)).length;
  const can = !!set && !!c && list.length > 0 && !busy && !playing && !!s.setPath && (!c.parts.includes('tc') || tcOk.ok) && c.parts.length > 0;
  const p = s.setProgress;
  const d = s.setDone;
  const candidates = useMemo(() => (set ? findCandidates(set, s.fileName, songs) : []), [set, s.fileName, songs, s.findDone]);
  const nFind = s.findSongs.filter((id) => candidates.some((x) => x.song.id === id)).length;
  const canFind = !!set && !!c && nFind > 0 && !busy && !playing && !!s.setPath && isNative() && c.parts.length > 0;
  const fp = s.findProgress;
  const fd = s.findDone;
  return (
    <div className="st-scrim la-scrim" onClick={() => { if (!busy) closeAbletonImport(); }}>
      <div className="la-modal wide" role="dialog" aria-label="Import a Live Set" onClick={(e) => e.stopPropagation()}>
        <div className="la-head">
          <div className="la-title">IMPORT FROM ABLETON LIVE</div>
          <div className="la-sub">{s.fileName}{set ? ` · ${set.creator || 'Ableton Live'}` : ''} · the whole set into SET LIST</div>
          <div className="about-close" title="close (Esc)" onClick={closeAbletonImport}>✕</div>
        </div>
        {s.busy === 'reading' && <div className="la-note">reading the set…</div>}
        {s.error && <div className="la-note err">{s.error}</div>}
        {set && !s.setPath && <div className="la-note warn">{DROPPED_SET_WHY}. The songs already in SET LIST can each take the set from their IMPORT… here.</div>}
        {set && !songs.length && <div className="la-note">SET LIST is empty — that is fine: every song ticked here is rendered from the set's own audio (its Samples folder, next to the .als) and added, then each one takes the set's tempo, sections, cues, TC offset, notes and lanes. Nothing has to be bounced in Live.</div>}

        {set && c && clock && (
          <div className="la-sec grow">
            <div className="la-h">THE SET'S SONGS <em>tick the locators that start a song; each runs to the next one ticked, and the locators between are its cues — the last one ends with its music</em></div>
            <div className="la-list">
              {locatorsInOrder(set).map((l) => {
                const on = c.songs.includes(l.id);
                const sg = list.find((x) => x.locator.id === l.id);
                const have = matched.get(l.id) ?? null;
                return (
                  <div key={l.id} className={`la-lane${on ? '' : ' off'}`}>
                    <div className="la-prow" data-help-title={l.name || 'Locator'} data-help={on ? 'A song of the set: from this locator to the next one ticked. The last one ticked ends with its music — at the bar after the last clip Live plays there, never past the locator after it — so a stop, a line check or the set\'s end does not leave it minutes of silence. Untick it and it is a cue inside the song before it.' : 'Not a song: a cue inside the song before it (or nothing, before the first song). Tick it to make it a song of its own.'}>
                      <input type="checkbox" checked={on} disabled={busy} onChange={(e) => toggleSetSong(l.id, e.target.checked)} />
                      <div className="la-pname">{l.name || '(unnamed)'}</div>
                      <div className="la-pmeta">{fmt(clock.sec(l.beat))} · {Number(clock.bpm(l.beat + 1e-9).toFixed(2))} BPM{sg ? ` · ${fmt(sg.endSec - sg.startSec)} long` : ''}</div>
                      <div className="la-rtext">{!on ? 'a cue' : have ? <>→ <b>{have.name}</b> in SET LIST{s.findSongs.includes(have.id) && candidates.some((x) => x.song.id === have.id) ? ' — left to FIND & IMPORT below' : songChannel(have) !== 'stereo' ? ' — a timecode file: tick it below to FIND it' : ''}</> : 'rendered from the set'}</div>
                      {on && have && <div className="cbtn" data-help={`Bring the set into ${have.name} on its own, with every part to look at first.`} onClick={() => { if (!busy) chooseSetSong(have.id, l.id); }}>IMPORT…</div>}
                    </div>
                    {sg?.endsWithMusic && !have && <div className="la-row"><span className="la-rtext">ends with its music, at the bar after its last clip — {leftOutText(sg.endsWithMusic)}</span></div>}
                    {sg && have && s.setPath && (() => { const was = staleRender(sg, have, s.setPath); return was != null ? <div className="la-why">{staleRenderText(sg, was)}.</div> : null; })()}
                  </div>
                );
              })}
            </div>
            <div className="la-bar">
              <span className="la-hint">AUDIO</span>
              <select value={c.audio} disabled={busy} onChange={(e) => setLiveSetChoice({ audio: e.target.value })} data-help="What the songs are rendered from: the set's main mix (every audio track that plays into the main output, at its volume, with its mute automation — no effects or instruments), or one audio track alone (a reference-mix track).">
                <option value="main">MAIN MIX — every audio track heard on the main output</option>
                {audioTracks.map((t) => <option key={t.id} value={t.id}>{t.name} alone</option>)}
              </select>
              <label className="la-ex" data-help="The timecode the set's LTC track plays at the set's 0:00 — bar 1. Each song's TC offset is that plus its locator's time.">
                the LTC reads
                <input className="la-num wide" value={c.tcStart} disabled={busy} onChange={(e) => setLiveSetChoice({ tcStart: e.target.value })} onBlur={(e) => { const ok = ltcStartOf(e.target.value, fps); if (ok.ok) setLiveSetChoice({ tcStart: ok.tc }); }} />
                at the set's 0:00
              </label>
              {!tcOk.ok && <span className="la-line err">{tcOk.why}</span>}
            </div>
            <div className="la-bar">
              <span className="la-hint">EACH SONG TAKES</span>
              {parts.map(({ part, label, help }) => (
                <label key={part} className="la-ex" data-help-title={label} data-help={help}><input type="checkbox" checked={c.parts.includes(part)} disabled={busy} onChange={(e) => toggleSetPart(part, e.target.checked)} /> {label}</label>
              ))}
            </div>
          </div>
        )}

        {set && c && candidates.length > 0 && (
          <div className="la-sec">
            <div className="la-h">SET-LIST SONGS CUT ELSEWHERE <em>songs already in SET LIST that do not start at a locator — a show MD's timecode files: each is found in the set by ear and takes the set from where it is heard</em></div>
            <div className="la-list">
              {candidates.map(({ song, before }) => {
                const on = s.findSongs.includes(song.id);
                const ch = songChannel(song);
                return (
                  <div key={song.id} className={`la-lane${on ? '' : ' off'}`}>
                    <div className="la-prow" data-help-title={song.name} data-help={on ? 'FIND & IMPORT loads it, finds it in the set by ear (FIND IN SET) and brings the set in from where it is heard.' : 'Left as it is. Tick it to find it in the set and import it.'}>
                      <input type="checkbox" checked={on} disabled={busy} onChange={(e) => toggleFindSong(song.id, e.target.checked)} />
                      <div className="la-pname">{song.name}</div>
                      <div className="la-pmeta">{song.dur ? fmt(song.dur) : 'not decoded yet'}{ch !== 'stereo' ? ` · music ${ch === 'right' ? 'R' : 'L'}, timecode ${ch === 'right' ? 'L' : 'R'}` : ''}{song.tcOffset ? ` · TC ${song.tcOffset}` : ''}</div>
                      <div className="la-rtext">{before != null ? `found before at bar ${liveBarBeat(set, before)}` : ch !== 'stereo' ? 'a timecode file' : ''}</div>
                      <div className="cbtn" data-help={`Bring the set into ${song.name} on its own: FIND IN SET, or type the bar it starts at, with every part to look at first.`} onClick={() => { if (!busy) chooseSetSong(song.id, null, { startBeat: before }); }}>IMPORT…</div>
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="la-bar">
              <label className="la-ex" data-help="Off: each song keeps the TC OFFSET it has — a timecode file's, read from its own LTC. On: each takes Live's (the LTC's start at the set's 0:00 plus where it was heard)."><input type="checkbox" checked={s.findTc} disabled={busy} onChange={(e) => setFindTc(e.target.checked)} /> also take Live's TC OFFSET</label>
              <span className="la-hint">{c.parts.filter((x) => x !== 'tc' || s.findTc).length} of the parts above{c.parts.includes('sections') ? " · sections from the set's clips, else from the set-list songs from this set" : ''}</span>
            </div>
          </div>
        )}

        {fp && <div className="la-note">{fp.phase === 'done' ? 'DONE' : `FINDING & IMPORTING ${Math.min(fp.n, fp.i + 1)} / ${fp.n}`} {fp.current && `· ${fp.current}`}{fp.found ? ` · ${fp.found.text}` : ''}</div>}
        {fd && <div className={`la-note ${fd.failed || fd.weak ? 'warn' : 'ok'}`}>{fd.imported} of {fd.songs.length} found and imported{fd.songs.filter((x) => x.imported).length ? ` · ${fd.songs.filter((x) => x.imported && x.found).map((x) => `${x.name} at ${x.found!.label} (${x.found!.verdict.toUpperCase()})`).join(' · ')}` : ''}{fd.weak || fd.failed ? ` · not: ${fd.songs.filter((x) => x.why).map((x) => `${x.name} (${x.why})`).join('; ')}` : ''}</div>}
        {p && <div className="la-note">{PHASE[p.phase]} {p.phase === 'done' ? '' : `${Math.min(p.n, p.i + 1)} / ${p.n}`} {p.current && `· ${p.current}`}</div>}
        {d && <div className={`la-note ${d.failed ? 'warn' : 'ok'}`}>{d.imported} of {d.songs.length} songs imported{d.rendered ? ` · ${d.rendered} rendered from the set into ${d.folder}` : ''}{d.matched ? ` · ${d.matched} already in SET LIST` : ''}{d.left ? ` · ${d.left} left to FIND & IMPORT` : ''}{d.failed ? ` · not: ${d.songs.filter((x) => x.why).map((x) => `${x.name} (${x.why})`).join('; ')}` : ''}</div>}
        {playing && <div className="la-note warn">The show is playing — the import loads each song in turn, so it waits for the show to stop.</div>}

        <div className="la-foot">
          <div className="la-status">{list.length ? `${list.length} song${list.length === 1 ? '' : 's'}${toRender ? ` · ${toRender} rendered from the set` : ''}${list.length - toRender ? ` · ${list.length - toRender} already in SET LIST` : ''}` : 'Tick the locators that start the set\'s songs.'}</div>
          {s.busy === 'importing' && <div className="cbtn" data-help="Stop after the song under way; the songs done stay." onClick={stopLiveSetImport}>STOP</div>}
          <div className="cbtn" onClick={closeAbletonImport}>{d || fd ? 'CLOSE' : 'CANCEL'}</div>
          {candidates.length > 0 && (
            <div className={`cbtn${canFind ? '' : ' off'}`} data-help-title="FIND & IMPORT" data-help="Load each ticked set-list song in turn, find it in the set by ear (FIND IN SET) and bring the set in from where it is heard — each one its own undo step and LOG line." onClick={() => { if (canFind) void runFindAndImport(); }}>
              {s.busy === 'importing' && fp ? 'FINDING…' : `FIND & IMPORT ${nFind} SONG${nFind === 1 ? '' : 'S'}`}
            </div>
          )}
          <div className={`cbtn pink${can ? '' : ' off'}`} data-help="Render the songs not in SET LIST from the set's audio, add them, and bring the set into every song — each one its own undo step." onClick={() => { if (can) void runLiveSetImport(); }}>
            {s.busy === 'importing' ? 'IMPORTING…' : `IMPORT ${list.length} SONG${list.length === 1 ? '' : 'S'}`}
          </div>
        </div>
      </div>
    </div>
  );
}
