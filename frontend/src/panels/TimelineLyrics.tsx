import { useEffect, useMemo, useRef, useState } from 'react';
import { seekTo } from '@/engine/clock';
import { heardNow, songLyrics, selectWord, setSelection, timeLyricsToVoice, useLyrics, voiceTimingAvailability, wordIndexAt, type Lyrics, type LyricLine } from '@/engine/lyrics';
import { E } from '@/engine/state';
import { useStemEngine } from '@/engine/stemEngine';
import { markTimeDirty, registerDrawer } from '@/engine/tick';
import { useApp } from '@/store/app';
import { wsSize } from '@/shell/wsRef';
import { fmtShort } from '@/time/smpte';
import './TimelineLyrics.css';

interface ReaderSource {
  songId: string | null;
  lyrics: Lyrics | undefined;
  rows: { line: LyricLine; offset: number; number: number }[];
}
interface ReaderPosition {
  source: ReaderSource;
  line: number;
  word: number;
  upcoming: boolean;
}

function positionAt(source: ReaderSource): ReaderPosition {
  const t = heardNow();
  const { rows, lyrics } = source;
  // The first line that has not finished includes the next line during a vocal gap.
  let lo = 0, hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid].line.e <= t) lo = mid + 1; else hi = mid;
  }
  const line = Math.min(lo, rows.length - 1);
  return { source, line, word: lyrics ? wordIndexAt(lyrics, t) : -1, upcoming: line >= 0 && t < rows[line].line.s };
}

const OPEN_LYRICS_HELP = 'Open the LYRICS panel to transcribe, edit and time this song\'s lyrics. It opens floating; if LYRICS is already in the workspace, nothing new opens.';
const TIME_HELP = 'These lyrics still have the transcription\'s word times, which run early after every breath. TIME TO VOICE times each word to the vocal stem with the aligner (offline, a few seconds), so the reader lights a word as it is sung. Shown until the song\'s lyrics are timed.';
function openLyrics() {
  const { w, h } = wsSize();
  useApp.getState().addPanel('lyrics', w, h);
}

/** Readable words independent of their pixel widths on the timeline. Playback only updates this small reader. */
export function TimelineLyrics({ onFocusRange }: { onFocusRange?: (start: number, end: number) => void }) {
  const rev = useLyrics((s) => s.rev);
  const busy = useLyrics((s) => s.busy);
  useStemEngine((s) => s.rev); // the aligner installed: TIME TO VOICE appears
  const selection = useLyrics((s) => s.sel);
  const analysisRev = useApp((s) => s.analysisRev);
  const songId = useApp((s) => s.songs[s.activeSong]?.id ?? null);
  const lyrics = songLyrics(songId);
  const source = useMemo<ReaderSource>(() => {
    let offset = 0;
    const rows: ReaderSource['rows'] = [];
    lyrics?.lines.forEach((line, i) => {
      if (line.words.length) rows.push({ line, offset, number: i + 1 });
      offset += line.words.length;
    });
    return { songId, lyrics, rows };
  }, [songId, lyrics, rev, analysisRev]);
  const [position, setPosition] = useState(() => positionAt(source));
  // A song switch or new transcript must never display a line from the previous source, even for one render.
  const shown = position.source === source ? position : positionAt(source);
  const last = useRef(shown);
  const refresh = useRef(() => {});
  refresh.current = () => {
    const next = positionAt(source);
    const prev = last.current;
    if (next.source !== prev.source || next.line !== prev.line || next.word !== prev.word || next.upcoming !== prev.upcoming) {
      last.current = next;
      setPosition(next);
    }
  };
  useEffect(() => { refresh.current(); }, [source]);
  useEffect(() => {
    registerDrawer('tlLyrics', () => refresh.current());
    return () => registerDrawer('tlLyrics', null);
  }, []);

  const wordsEl = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const scroller = wordsEl.current;
    if (!scroller) return;
    const live = scroller.querySelector<HTMLElement>('.tl-lyric-word.live');
    if (!live) { scroller.scrollTop = 0; return; }
    const top = live.offsetTop, bottom = top + live.offsetHeight;
    if (top < scroller.scrollTop) scroller.scrollTop = top;
    else if (bottom > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = bottom - scroller.clientHeight;
  }, [shown.line, shown.word, source]);

  const row = source.rows[shown.line];
  // A queued click on the previous song/transcript must not select or seek the replacement's word at the same index.
  const stillCurrent = () => E.songId === songId && useApp.getState().songs[useApp.getState().activeSong]?.id === songId && songLyrics(songId) === lyrics;
  const jumpLine = (index: number) => {
    const target = source.rows[index];
    if (!target || !stillCurrent()) return;
    setSelection([target.offset, target.offset + target.line.words.length - 1]);
    seekTo(target.line.s);
    markTimeDirty();
    refresh.current();
  };

  if (!row) return <div className="tl-lyrics tl-lyrics-empty">
    <span>{songId ? 'Read lyrics here as the song plays.' : 'Load a song to see its lyrics.'}</span>
    <button type="button" className="cbtn" data-help={OPEN_LYRICS_HELP} onClick={openLyrics}>OPEN LYRICS</button>
  </div>;

  const next = source.rows[shown.line + 1];
  return <section className="tl-lyrics" aria-label="Timeline lyric reader">
    <div className="tl-lyrics-toolbar">
      <span className="tl-lyrics-label">{shown.upcoming ? 'UPCOMING' : 'LYRICS'}</span>
      <span className="tl-lyrics-timing">LINE {row.number}/{lyrics!.lines.length} <span>· {fmtShort(row.line.s)}–{fmtShort(row.line.e)}</span></span>
      <div className="tl-lyrics-actions">
        <button type="button" className="cbtn tl-lyrics-nav" aria-label="Previous lyric line" title="Seek to previous lyric line" disabled={shown.line === 0} onClick={() => jumpLine(shown.line - 1)}>‹</button>
        <button type="button" className="cbtn tl-lyrics-nav" aria-label="Next lyric line" title="Seek to next lyric line" disabled={!next} onClick={() => jumpLine(shown.line + 1)}>›</button>
        {onFocusRange && <button type="button" className="cbtn" title="Zoom the timeline to this lyric line" onClick={() => { if (stillCurrent()) onFocusRange(Math.max(0, row.line.s - 0.5), row.line.e + 0.5); }}>FIT LINE</button>}
        {lyrics?.aligned?.timed == null && !busy && voiceTimingAvailability(songId).ok && <button type="button" className="cbtn pink" data-help={TIME_HELP} onClick={() => { if (stillCurrent()) void timeLyricsToVoice(songId); }}>♪ TIME TO VOICE</button>}
        <button type="button" className="cbtn" title="Transcribe, edit and map lyrics" data-help={OPEN_LYRICS_HELP} onClick={openLyrics}>OPEN LYRICS</button>
      </div>
    </div>
    <div className="tl-lyrics-words" ref={wordsEl}>
      {row.line.words.map((word, i) => {
        const index = row.offset + i;
        const selected = !!selection && index >= selection[0] && index <= selection[1];
        return <button key={index} type="button" className={`tl-lyric-word${shown.word === index ? ' live' : ''}${selected ? ' selected' : ''}${word.x ? ' estimated' : ''}`}
          aria-pressed={selected} aria-current={shown.word === index ? 'true' : undefined}
          title={`${word.s.toFixed(2)}–${word.e.toFixed(2)} s${word.x ? ' · estimated timing' : ''} · click to seek and select · Shift-click to extend selection`}
          onClick={(e) => {
            if (!stillCurrent() || lyrics!.lines[row.number - 1]?.words[i] !== word) return;
            const extend = e.shiftKey || e.ctrlKey || e.metaKey;
            selectWord(index, extend);
            if (!extend) { seekTo(word.s); markTimeDirty(); refresh.current(); }
          }}>{word.w}</button>;
      })}
    </div>
    {next && <div className="tl-lyrics-next" title={next.line.text}><span>NEXT</span> {next.line.words.map((word) => word.w).join(' ')}</div>}
  </section>;
}
