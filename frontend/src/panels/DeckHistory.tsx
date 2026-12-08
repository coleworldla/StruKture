/**
 * DECK HISTORY [0.37.0]: every track the DJ played this session and before, newest first, grouped by day — search,
 * KEEP, SAVE (the file off the player), ADD TO SET LIST, EXPORT, CLEAR and AUTO CLEAR.
 */
import { useMemo, useState } from 'react';
import { isNative } from '@/bridge/juce';
import { setDeckHistoryAutoClear, usePrefs, type DeckHistoryAutoClear } from '@/persist/prefs';
import {
  DECK_HISTORY_AUTO_CLEAR, addSavedToSetList, cancelSave, cannotSave, clearHistory, dayOf, exportHistory, removeEntry, saveEntry, searchHistory, setKept,
  useDeckHistory, type DeckHistoryEntry,
} from '@/engine/deckHistory';
import { useApp } from '@/store/app';
import './deckHistory.css';

const AUTO_CLEAR_HELP: Record<DeckHistoryAutoClear, string> = {
  never: 'Keep every track until you CLEAR them.',
  daily: 'Tracks last heard more than a day ago go — kept ones (★) stay.',
  weekly: 'Tracks last heard more than a week ago go — kept ones (★) stay.',
  monthly: 'Tracks last heard more than a month ago go — kept ones (★) stay.',
};

const mmss = (s: number) => (s > 0 ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}` : '—');
const clock = (ms: number) => new Date(ms).toTimeString().slice(0, 5);
function dayTitle(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  const today = dayOf(Date.now()), yesterday = dayOf(Date.now() - 86_400_000);
  if (day === today) return 'TODAY';
  if (day === yesterday) return 'YESTERDAY';
  return date.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' }).toUpperCase();
}

function Row({ e }: { e: DeckHistoryEntry }) {
  const saving = useDeckHistory((s) => s.saving[e.id]);
  const inSet = useApp((s) => (e.songId ? s.songs.some((x) => x.id === e.songId) : false));
  const why = cannotSave(e);
  const busy = saving && (saving.state === 'queued' || saving.state === 'running');
  const pct = saving?.total ? Math.round((saving.done / saving.total) * 100) : 0;
  return (
    <div className={`dh-row${e.kept ? ' kept' : ''}`}>
      {e.art ? <img className="dh-art" src={e.art} alt="" /> : <span className="dh-art dh-art-none" />}
      <span className="dh-time">{clock(e.at)}</span>
      <span className="dh-deck">{e.deck}</span>
      <span className="dh-names">
        <b>{e.title}</b>
        <em>{[e.artist, e.album].filter(Boolean).join(' — ') || (e.songId ? 'set-list song' : '')}</em>
      </span>
      <span className="dh-stat">{e.key || '—'}</span>
      <span className="dh-stat">{e.bpm ? e.bpm.toFixed(1) : '—'}</span>
      <span className="dh-stat dh-len">{mmss(e.durationSec)}</span>
      {inSet && <span className="dh-inset" data-help-title="In the set list" data-help="This track is a song of the open project's set list (DECK SYNC matched it).">SET</span>}
      <div className={`tc-follow dh-keep${e.kept ? ' on' : ''}`} onClick={() => setKept(e.id, !e.kept)}
        data-help-title={e.kept ? 'KEPT' : 'KEEP'} data-help={e.kept ? 'Kept: CLEAR and AUTO CLEAR leave this track. Click to let it go with the rest.' : 'Keep this track for later: CLEAR and AUTO CLEAR leave it.'}>★</div>
      {e.savedPath ? (
        <>
          <span className="dh-saved" data-help-title="Saved" data-help={`The track's file is on this computer: ${e.savedPath}`}>✓ SAVED</span>
          <button className="dh-btn" onClick={() => void addSavedToSetList(e.id)} disabled={inSet}
            data-help-title="ADD TO SET LIST" data-help="Add the saved file to the open project's set list — it is analysed like any song you add, ready to program.">+ SET LIST</button>
        </>
      ) : busy ? (
        <>
          <span className="dh-progress" data-help-title="Saving" data-help="The track's file is being copied off the player's USB stick or SD card.">
            <span style={{ width: `${pct}%` }} /><em>{saving.state === 'queued' ? 'QUEUED' : `${pct}%`}</em>
          </span>
          <button className="dh-btn" onClick={() => void cancelSave(e.id)} data-help-title="STOP" data-help="Stop copying: the partial file is removed.">STOP</button>
        </>
      ) : (
        <button className="dh-btn" disabled={!!why} onClick={() => void saveEntry(e.id)}
          data-help-title="SAVE"
          data-help={why ? `SAVE copies a track's file off the player — not this one: ${why}.`
            : `Copy this track's audio file off the DJ's ${e.slot === 2 ? 'SD card' : 'USB stick'} into StruKture's Saved Tracks folder, to add it to a set list and work on it later. Only for tracks the DJ is happy for you to have.${saving?.state === 'failed' ? ` The last try failed: ${saving.error}.` : ''}`}>
          {saving?.state === 'failed' ? '⤓ RETRY' : '⤓ SAVE'}
        </button>
      )}
      <button className="dh-x" onClick={() => removeEntry(e.id)} data-help-title="Remove" data-help="Take this track out of the history (a saved file stays on disk).">✕</button>
    </div>
  );
}

export function DeckHistoryCaption() {
  const n = useDeckHistory((s) => s.entries.length);
  return <span className="pcap small">{n} TRACK{n === 1 ? '' : 'S'}</span>;
}

export function DeckHistoryPanel() {
  const entries = useDeckHistory((s) => s.entries);
  const loaded = useDeckHistory((s) => s.loaded);
  const every = usePrefs((s) => s.deckHistoryAutoClear);
  const [query, setQuery] = useState('');
  const [keptOnly, setKeptOnly] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const shown = useMemo(() => searchHistory(entries, query).filter((e) => !keptOnly || e.kept).sort((a, b) => b.at - a.at), [entries, query, keptOnly]);
  const days = useMemo(() => {
    const out: { day: string; list: DeckHistoryEntry[] }[] = [];
    for (const e of shown) {
      const day = dayOf(e.at);
      if (out[out.length - 1]?.day !== day) out.push({ day, list: [] });
      out[out.length - 1].list.push(e);
    }
    return out;
  }, [shown]);
  const kept = entries.filter((e) => e.kept).length;
  const unkept = entries.length - kept;

  return (
    <div className="dh-body">
      <div className="dh-bar">
        <input className="dh-search" value={query} onChange={(ev) => setQuery(ev.target.value)} placeholder="search title, artist, album, key…" spellCheck={false}
          data-help-title="Search" data-help="Show only the tracks with every word you type in their title, artist, album, genre, key or deck." />
        <div className={`tc-follow${keptOnly ? ' on' : ''}`} onClick={() => setKeptOnly(!keptOnly)}
          data-help-title="KEPT ONLY" data-help="Show only the tracks you kept (★).">★ KEPT ONLY</div>
        <span className="dh-count">{shown.length === entries.length ? `${entries.length} tracks` : `${shown.length} of ${entries.length}`}{kept ? ` · ${kept} kept` : ''}</span>
        <div style={{ flex: 1 }} />
        <label className="dh-auto" data-help-title="AUTO CLEAR" data-help={`How long this computer keeps a track it heard: ${AUTO_CLEAR_HELP[every]}`}>
          <span>AUTO CLEAR</span>
          <select className="nb-select" value={every} onChange={(ev) => setDeckHistoryAutoClear(ev.target.value as DeckHistoryAutoClear)}>
            {DECK_HISTORY_AUTO_CLEAR.map((v) => <option key={v} value={v}>{v.toUpperCase()}</option>)}
          </select>
        </label>
        <button className="dh-btn" disabled={!shown.length} onClick={() => void exportHistory(shown)}
          data-help-title="EXPORT" data-help="Save the tracks shown (search and KEPT ONLY apply) as a CSV file — date, time, deck, artist, title, album, key, BPM, length, how long it played.">EXPORT</button>
        {confirm ? (
          <span className="dh-confirm">
            <button className="dh-btn danger" onClick={() => { clearHistory(false); setConfirm(false); }}
              data-help-title="CLEAR" data-help="Clear every track but the kept ones.">CLEAR {unkept}</button>
            {kept > 0 && <button className="dh-btn danger" onClick={() => { clearHistory(true); setConfirm(false); }}
              data-help-title="CLEAR ALL" data-help="Clear every track, the kept ones too (saved files stay on disk).">ALL {entries.length}</button>}
            <button className="dh-btn" onClick={() => setConfirm(false)} data-help-title="Keep them" data-help="Do not clear anything.">NO</button>
          </span>
        ) : (
          <button className="dh-btn" disabled={!entries.length} onClick={() => setConfirm(true)}
            data-help-title="CLEAR" data-help="Clear the history — you choose: every track but the kept ones (★), or all of them. Saved files stay on disk.">CLEAR</button>
        )}
      </div>
      <div className="dh-note">SAVE copies a track's file off the DJ's USB stick or SD card — only save what the DJ is happy for you to have.{isNative() ? '' : ' (Saving needs the desktop app.)'}</div>
      {!entries.length && (
        <div className="dh-empty">
          {loaded ? 'No tracks yet — with DECK SYNC on, every track that plays on air for 12 seconds is added here, with its deck, time, key and tempo.' : 'Reading the history…'}
        </div>
      )}
      {entries.length > 0 && !shown.length && <div className="dh-empty">No track matches “{query}”{keptOnly ? ' among the kept ones' : ''}.</div>}
      {days.map((g) => (
        <div key={g.day} className="dh-day">
          <div className="dh-dayhead">{dayTitle(g.day)} <em>{g.list.length} track{g.list.length === 1 ? '' : 's'}</em></div>
          {g.list.map((e) => <Row key={e.id} e={e} />)}
        </div>
      ))}
    </div>
  );
}
