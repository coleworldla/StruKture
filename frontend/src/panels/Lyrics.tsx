/**
 * LYRICS — the vocal stem transcribed to words with timing. One click (GET
 * LYRICS) separates the stems when needed and transcribes; PASTE LYRICS lets
 * the user's own text supply the words while the engine supplies the timing.
 * Lines of word chips follow the playhead. Click a word to seek and select
 * it, shift-click to extend the selection, double-click to correct the text;
 * [ / ] jump word by word. The action bar maps the selection in one click:
 * PLAY, LOOP, → CUE, → NOTE, → KEYS, → GENERATOR range. CSV export lands in
 * the song folder. TIME TO VOICE times every word to the vocal stem with the
 * aligner — a transcription gets that on its own from 0.37.1.
 */
import { useEffect, useRef, useState } from 'react';
import { E, trackLabel } from '@/engine/state';
import { LINE_PREROLL, LYRICS_LANGUAGES, alignPastedLyrics, allWords, cancelTranscription, editWord, exportLyricsCsv, getLyrics, heardNow, jumpWord, lyricsAvailability, lyricsEngineLine, lyricsHint, lyricsLanguage, lyricsSummary, rangeToCue, rangeToGenerator, rangeToKeys, rangeToNote, selectedRange, selectWord, setLyrics, setLyricsHint, setLyricsLanguage, setQuery, setSelection, songLyrics, timeLyricsToVoice, useLyrics, voiceTimingAvailability, wordIndexAt } from '@/engine/lyrics';
import { now, play, seekTo, setLoopRange, useTransport } from '@/engine/clock';
import { registerDrawer } from '@/engine/tick';
import { pickLyricsModel, useStemEngine } from '@/engine/stemEngine';
import { setLyricsModel, usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { addTrack } from '@/engine/keyframes';
import { useNotes } from '@/engine/notes';
import { useKeyframes } from '@/engine/keyframes';
import { fmtShort } from '@/time/smpte';
import { allDepts } from '@/engine/cueTypes';

export function LyricsCaption() {
  useLyrics((s) => s.rev);
  useApp((s) => s.analysisRev);
  useStemEngine((s) => s.rev);
  const song = useApp((s) => s.songs[s.activeSong]);
  const l = songLyrics();
  return <>{l ? `${lyricsSummary(l)} · [ ] = word · shift [ ] = line` : song ? (lyricsAvailability(song).ok ? 'GET LYRICS transcribes the vocal stem' : lyricsAvailability(song).reason) : 'load a song'}</>;
}

export function LyricsExtras() {
  const busy = useLyrics((s) => s.busy);
  useLyrics((s) => s.rev);
  useStemEngine((s) => s.rev);
  const i = useApp((s) => s.activeSong);
  const song = useApp((s) => s.songs[s.activeSong]);
  const l = songLyrics();
  const avail = song ? lyricsAvailability(song) : { ok: false, reason: '', vocalsPath: undefined as string | undefined };
  const canGet = !!song && !!E.A && (avail.ok || !avail.vocalsPath);
  return (
    <>
      {busy
        ? <div className="cbtn" data-help="Stop the transcription or alignment job that is running. While the stems are still being separated first, there is no job yet and the click does nothing." onClick={() => { void cancelTranscription(); }}>✕ CANCEL</div>
        : <div className={`cbtn pink${canGet ? '' : ' off'}`} title={avail.ok ? `transcribe the vocal stem · ${lyricsEngineLine()}` : (avail.vocalsPath ? avail.reason : 'creates the stems first (Demucs), then transcribes the vocal stem')}
          onClick={() => { if (canGet) void getLyrics(i); }}>{l ? '↻ RE-SCAN' : '● GET LYRICS'}</div>}
      <div className={`cbtn${l ? '' : ' off'}`} title="Songs › &lt;song&gt; › Lyric Visualizer: &lt;song&gt; words.csv — one row per word: song seconds, frames, timecode, the line it belongs to and the line so far (a karaoke reveal) — with the visualizers that read it: Lyric Visualizer.toe for TouchDesigner and Lyric Visualizer.dfx for Notch (open either and press play: the song plays with its lyrics; each is yours once you save it, never written over), plus their scripts" onClick={() => { if (l) void exportLyricsCsv(i, 'words'); }}>CSV WORDS</div>
      <div className={`cbtn${l ? '' : ' off'}`} title="&lt;song&gt; lines.csv into Songs › &lt;song&gt; › Lyric Visualizer — one row per line: song seconds, frames, timecode, the text, the gap after it and the next line's text (for a preview)" onClick={() => { if (l) void exportLyricsCsv(i, 'lines'); }}>CSV LINES</div>
    </>
  );
}

function WordChip({ w, idx, hit, selected, songId, refs }: { w: { w: string; s: number; e: number; p?: number; x?: 1 }; idx: number; hit: boolean; selected: boolean; songId: string; refs: Map<number, HTMLElement> }) {
  const [edit, setEdit] = useState<string | null>(null);
  if (edit != null) {
    return (
      <input className="ly-edit" autoFocus value={edit} spellCheck={false}
        onChange={(e) => setEdit(e.target.value)}
        onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') { void editWord(songId, idx, edit); setEdit(null); } else if (e.key === 'Escape') setEdit(null); }}
        onBlur={() => { if (edit !== w.w) void editWord(songId, idx, edit); setEdit(null); }} />
    );
  }
  return (
    <span ref={(el) => { if (el) refs.set(idx, el); else refs.delete(idx); }}
      className={`ly-w${hit ? ' hit' : ''}${selected ? ' sel' : ''}${w.p != null && w.p < 0.5 && !w.x ? ' low' : ''}${w.x ? ' est' : ''}`}
      title={`${w.s.toFixed(2)} – ${w.e.toFixed(2)} s${w.x ? ' · estimated timing (no transcribed twin)' : w.p != null ? ` · ${Math.round(w.p * 100)}%` : ''} · click = seek + select · shift-click = extend · dbl-click = correct`}
      onClick={(e) => { selectWord(idx, e.shiftKey || e.ctrlKey || e.metaKey); if (!e.shiftKey && !e.ctrlKey && !e.metaKey) seekTo(w.s); }}
      onDoubleClick={(e) => { e.stopPropagation(); setEdit(w.w); }}>{w.w}</span>
  );
}

function PasteBox({ songId, initial, onDone }: { songId: string; initial: string; onDone: () => void }) {
  const [text, setText] = useState(initial);
  const busy = useLyrics((s) => s.busy);
  return (
    <div className="ly-paste">
      <textarea value={text} spellCheck={false} placeholder={'Paste the lyrics here, one line per sung line.\n[Chorus] / (x2) headers are ignored. The engine keeps the timing, your text supplies the words.'}
        onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
      <div className="ly-row">
        <div className={`cbtn pink${busy ? ' off' : ''}`} title="align the pasted words to the sung audio (transcribes first when the song has no transcript yet)" onClick={() => { if (!busy) { void alignPastedLyrics(songId, text).then(onDone); } }}>✓ ALIGN TO AUDIO</div>
        {initial && <div className="cbtn" title="drop the pasted words and show the engine's again" onClick={() => { void alignPastedLyrics(songId, '').then(onDone); }}>REMOVE PASTED</div>}
        <div className="sn-fbtn" data-help="Close the paste box without aligning — the text typed here is dropped and the lyrics stay as they are." onClick={onDone}>CLOSE</div>
        <div className="ly-note">words without a sung twin get an estimated time (dashed) — double-click one to correct it, [ ] still jump through all of them</div>
      </div>
    </div>
  );
}

export function LyricsPanel() {
  useLyrics((s) => s.rev);
  useApp((s) => s.analysisRev);
  useStemEngine((s) => s.rev);
  useNotes((s) => s.rev);
  useKeyframes((s) => s.rev);
  const prefModel = usePrefs((s) => s.lyricsModel);
  const busy = useLyrics((s) => s.busy);
  const progress = useLyrics((s) => s.progress);
  const message = useLyrics((s) => s.message);
  const query = useLyrics((s) => s.query);
  const sel = useLyrics((s) => s.sel);
  const song = useApp((s) => s.songs[s.activeSong]);
  const i = useApp((s) => s.activeSong);
  const kfSel = useApp((s) => s.kfSel);
  const se = useStemEngine();
  const transcriptionModels = se.lyricsModels.filter((m) => !/^wav2vec2/.test(m.name));
  const l = songLyrics();
  const refs = useRef(new Map<number, HTMLElement>());
  const last = useRef(-1);
  const [lane, setLane] = useState(0);
  const [dept, setDept] = useState('general');
  const [paste, setPaste] = useState(false);

  // live word: the tick loop calls this every frame while playing
  useEffect(() => {
    const fn = () => {
      const lyr = songLyrics();
      if (!lyr) return;
      const idx = wordIndexAt(lyr, heardNow());
      if (idx === last.current) return;
      refs.current.get(last.current)?.classList.remove('live');
      const el = refs.current.get(idx);
      if (el) { el.classList.add('live'); el.scrollIntoView({ block: 'nearest' }); }
      last.current = idx;
    };
    registerDrawer('lyrics', fn);
    return () => registerDrawer('lyrics', null);
  }, []);

  if (!song) return <div className="ly-empty">Load a song from SET LIST.</div>;
  const avail = lyricsAvailability(song);
  const canGet = !!E.A && (avail.ok || !avail.vocalsPath);
  const q = query.trim().toLowerCase();
  const words = l ? allWords(l) : [];
  const hitIdx = q ? words.map((w, k) => (w.w.toLowerCase().includes(q) ? k : -1)).filter((k) => k >= 0) : [];
  const range = selectedRange(l);
  const track = E.kfTracks.find((t) => t.id === kfSel) || E.kfTracks[0];
  let flat = 0;
  const jumpHit = (dir: 1 | -1) => {
    if (!hitIdx.length) return;
    const t = now();
    const next = dir > 0 ? hitIdx.find((k) => words[k].s > t + 0.05) ?? hitIdx[0] : [...hitIdx].reverse().find((k) => words[k].s < t - 0.3) ?? hitIdx[hitIdx.length - 1];
    seekTo(words[next].s);
    setSelection([next, next]);
  };
  const estimated = l ? words.filter((w) => w.x).length : 0;
  const timeReady = voiceTimingAvailability(song.id);
  const voiceTimed = l?.aligned?.timed != null;
  const setKfSel = useApp.getState().setKfSel;
  // the keyframe track that → KEYS (and the F key / GENERATOR) target; "+ new track" adds one on the spot
  const trackPick = (
    <select className="sn-select ly-mini" value={track ? track.id : ''} title="keyframe track that → KEYS writes the word envelopes into (same selection as the KEYFRAMES editor)"
      onChange={(e) => { if (e.target.value === '__new') { const t = addTrack(); setKfSel(t.id); } else setKfSel(e.target.value); }}>
      {!E.kfTracks.length && <option value="">no keyframe track yet</option>}
      {E.kfTracks.map((t, k) => <option key={t.id} value={t.id}>{trackLabel(t, k)}</option>)}
      <option value="__new">+ new track</option>
    </select>
  );
  const readyLine = !E.A ? 'load and analyse the song first'
    : avail.vocalsPath ? (avail.ok ? `ready · ${lyricsEngineLine()}` : avail.reason)
      : avail.reason.startsWith('create') ? `GET LYRICS creates the stems and transcribes in one go · ${lyricsEngineLine()}` : avail.reason;

  return (
    <div className="ly-body">
      <div className="ly-tools">
        <input className="ly-hint" placeholder="optional: words you KNOW are sung (names, spellings) — helps re-check uncertain words" value={lyricsHint(song.id)} spellCheck={false}
          onChange={(e) => setLyricsHint(song.id, e.target.value)} onKeyDown={(e) => e.stopPropagation()} title="known sung words guide an extra pass; it can correct uncertain words when the surrounding phrase agrees, or add missed lines. Use PASTE LYRICS for exact text." />
        <select className="sn-select ly-mini" value={lyricsLanguage(song.id)} onChange={(e) => setLyricsLanguage(song.id, e.target.value)} title="the language this song is sung in"
          data-help-title="Language" data-help="The language this song is sung in. Leave it on auto and GET LYRICS finds it from the whole song; pick it when the words come back in the wrong language, then RE-SCAN. The choice stays with this song's lyrics.">
          <option value="">language: auto</option>
          {LYRICS_LANGUAGES.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
        </select>
        {transcriptionModels.length > 0 && (
          <select className="sn-select ly-model" value={transcriptionModels.some((m) => m.name === prefModel) ? prefModel : 'auto'} onChange={(e) => setLyricsModel(e.target.value)} title={`model · ${se.lyricsCuda > 0 ? 'GPU' : 'CPU only'}`}>
            <option value="auto">auto ({pickLyricsModel('auto')?.name.replace(/^faster-whisper-/, '') || '—'})</option>
            {transcriptionModels.map((m) => <option key={m.name} value={m.name}>{m.name.replace(/^faster-whisper-/, '')}</option>)}
          </select>
        )}
        <div className="ly-meta">{lyricsEngineLine()}</div>
      </div>
      {busy && (
        <div className="ly-progress">
          <div className="ly-bar"><div style={{ width: `${Math.round(progress * 100)}%` }} /></div>
          <div className="ly-msg">{message || 'transcribing…'}</div>
        </div>
      )}
      {!l && !busy && (
        <div className="ly-empty">
          <div className="ly-h">No lyrics yet for <b>{song.name}</b>.</div>
          <div className="ly-big">
            <div className={`cbtn pink${canGet ? '' : ' off'}`} title={avail.vocalsPath ? `transcribe the vocal stem · ${lyricsEngineLine()}` : 'separates the stems first (Demucs, once per song), then transcribes the isolated vocals — offline, word by word'}
              onClick={() => { if (canGet) void getLyrics(i); }}>● GET LYRICS</div>
            <div className="cbtn" title="you know the words? paste them — the engine only has to find where each one is sung" onClick={() => setPaste((v) => !v)}>✎ PASTE LYRICS</div>
          </div>
          {paste && <PasteBox songId={song.id} initial="" onDone={() => setPaste(false)} />}
          <div className="ly-why">{readyLine}</div>
          {message && <div className="ly-note">{message}</div>}
        </div>
      )}
      {l && (
        <>
          <div className="ly-tools">
            <input className="ly-search" placeholder="search words… (Enter = next match)" value={query} spellCheck={false} onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') jumpHit(e.shiftKey ? -1 : 1); }} />
            {q && <div className="ly-hits">{hitIdx.length} match{hitIdx.length === 1 ? '' : 'es'}</div>}
            <div className="ly-nav">
              <div className="sn-zbtn" title="previous word  [" data-help-title="Previous word" data-help-shortcut="[" data-help="Jump the playhead back to the start of the previous sung word." onClick={() => jumpWord(-1)}>◂</div>
              <div className="sn-zbtn" title="next word  ]" data-help-title="Next word" data-help-shortcut="]" data-help="Jump the playhead to the start of the next sung word." onClick={() => jumpWord(1)}>▸</div>
              <div className="sn-zbtn" title="previous line  shift+[" data-help-title="Previous line" data-help-shortcut="Shift+[" data-help="Jump the playhead back to 1 s before the previous line's first word, so you see it coming." onClick={() => jumpWord(-1, true)}>⇤</div>
              <div className="sn-zbtn" title="next line  shift+]" data-help-title="Next line" data-help-shortcut="Shift+]" data-help="Jump the playhead to 1 s before the next line's first word, so you see it coming." onClick={() => jumpWord(1, true)}>⇥</div>
            </div>
            <div className={`cbtn${paste ? ' on' : ''}`} title={l.pasted ? 'edit the pasted lyrics and re-align' : 'paste the real lyrics — the words come from your text, the timing from the engine'} onClick={() => setPaste((v) => !v)}>✎ {l.pasted ? 'PASTED' : 'PASTE LYRICS'}</div>
            <div className={`cbtn${timeReady.ok && !busy ? (voiceTimed ? '' : ' pink') : ' off'}`}
              data-help={timeReady.ok
                ? `Time every word to the vocal stem with the aligner (offline, a few seconds): each word lights where it is really sung and stays lit while the voice holds it. ${voiceTimed ? 'These lyrics are timed already — run it again after correcting words.' : 'These lyrics still have the transcription\'s word times, which run early after every breath.'}`
                : `Time every word to the vocal stem with the aligner — ${timeReady.reason}.`}
              onClick={() => { if (timeReady.ok && !busy) void timeLyricsToVoice(song.id); }}>♪ TIME TO VOICE</div>
            <div className="ly-act"><span className="ly-mini-lbl">KEYS →</span>{trackPick}</div>
            <div style={{ flex: 1 }} />
            <div className="ly-meta">{l.lang ? `lang ${l.lang}` : ''}{l.langProb != null ? ` ${Math.round(l.langProb * 100)}%` : ''} · {l.model}{l.aligned ? (l.aligned.timed != null ? ` · ${l.aligned.timed}/${l.aligned.total} timed by the aligner${estimated ? ` · ${estimated} unsure` : ''}` : ` · ${l.aligned.matched}/${l.aligned.total} matched${estimated ? ` · ${estimated} estimated` : ''}`) : ' · dbl-click a word to correct it'}</div>
            <div className="sn-fbtn del" data-help="Remove this song's lyrics — words, timing and pasted text — from the project at once, with no undo. GET LYRICS transcribes them again." onClick={() => { void setLyrics(song.id, undefined); }}>FORGET</div>
          </div>
          {paste && <PasteBox songId={song.id} initial={l.pasted || ''} onDone={() => setPaste(false)} />}
          <div className="ly-lines">
            {l.lines.map((ln, li) => (
              <div key={li} className="ly-line">
                <div className="ly-num" title={`${fmtShort(ln.s)} – ${fmtShort(ln.e)} · click = select the line and cue up ${LINE_PREROLL} s before it · double-click = loop this line`}
                  onClick={() => { const start = flatIndexOfLine(l, li); setSelection([start, start + ln.words.length - 1]); seekTo(Math.max(0, ln.s - LINE_PREROLL)); }}
                  onDoubleClick={() => setLoopRange(ln.s, ln.e)}>{li + 1}</div>
                <div className="ly-words">
                  {ln.words.map((w, wi) => {
                    const idx = flat++;
                    return <WordChip key={wi} w={w} idx={idx} hit={!!q && w.w.toLowerCase().includes(q)} selected={!!sel && idx >= sel[0] && idx <= sel[1]} songId={song.id} refs={refs.current} />;
                  })}
                </div>
                <div className="ly-t">{fmtShort(ln.s)}</div>
              </div>
            ))}
          </div>
          <div className="ly-foot">
            {range ? (
              <>
                <div className="ly-selinfo"><b>{range.words.length}</b> word{range.words.length === 1 ? '' : 's'} · {fmtShort(range.s)} → {fmtShort(range.e)} · <span className="ly-seltext">{range.text.length > 48 ? range.text.slice(0, 48) + '…' : range.text}</span></div>
                <div className="cbtn" title="play from the first selected word" onClick={() => { seekTo(range.s); if (!useTransport.getState().playing) play(); }}>▶ PLAY</div>
                <div className="cbtn" title="loop the selected words" onClick={() => setLoopRange(range.s, range.e)}>↻ LOOP</div>
                <div className="ly-act">
                  <div className="cbtn cyan" title="a cue at the first word, named after the words" onClick={() => rangeToCue(range, dept)}>→ CUE</div>
                  <select className="sn-select ly-mini" value={dept} onChange={(e) => setDept(e.target.value)}>{allDepts().map(([d, name]) => <option key={d} value={d}>{name.toLowerCase()}</option>)}</select>
                </div>
                <div className="ly-act">
                  <div className="cbtn cyan" title="a signal note spanning the words on this lane" onClick={() => rangeToNote(range, lane)}>→ NOTE</div>
                  <select className="sn-select ly-mini" value={lane} onChange={(e) => setLane(Number(e.target.value))}>{E.lanes.map((ln2, k) => <option key={k} value={k}>{ln2.name}</option>)}</select>
                </div>
                <div className="ly-act">
                  <div className={`cbtn cyan${track ? '' : ' off'}`} title="an envelope per word into the keyframe track (GENERATOR's attack / hold / release)" onClick={() => { if (track) rangeToKeys(range, track); }}>→ KEYS</div>
                  {trackPick}
                </div>
                <div className="cbtn" title="make the selected words the GENERATOR's range" onClick={() => rangeToGenerator(range)}>→ RANGE</div>
                <div className="sn-fbtn" data-help="Let go of the selected words. Nothing is deleted — the selection only feeds PLAY, LOOP and the → buttons." onClick={() => setSelection(null)}>CLEAR</div>
              </>
            ) : (
              <div className="ly-selinfo dim">{lyricsSummary(l)} · click a word to select · shift-click extends · then → CUE / → NOTE / → KEYS · CSV writes into the song folder</div>
            )}
          </div>
        </>
      )}
      {l && !avail.ok && !busy && <div className="ly-why dim">{avail.reason} — re-scan needs the vocal stem and the lyrics engine</div>}
    </div>
  );
}

function flatIndexOfLine(l: { lines: { words: unknown[] }[] }, li: number): number {
  let n = 0;
  for (let k = 0; k < li; k++) n += l.lines[k].words.length;
  return n;
}
