/**
 * TRANSFER WORK FROM ANOTHER SONG… — the same track, re-cut, keeps the work [0.22.9].
 *
 * Pick the song the lanes were made on. StruKture measures where the two recordings line up — the
 * analysis curves first, then the raw samples, window by window across the whole track — and says
 * what it found, including what it could NOT explain. Then it shows exactly what would travel,
 * lane by lane, before anything is written. Nothing here is a guess the user cannot see.
 */
import { useEffect, useState } from 'react';
import { applyTransfer, chooseSource, closeTransfer, followActiveSong, setManualOffset, setTransferOption, toggleLane, transferSources, useSongTransfer } from '@/engine/songTransferStore';
import { E, songDataFor } from '@/engine/state';
import { useKeyframes } from '@/engine/keyframes';
import { useApp } from '@/store/app';

const ms = (t: number) => `${(t * 1000).toFixed(1)} ms`;
const secs = (t: number) => (Math.abs(t) < 1 ? ms(t) : `${t.toFixed(3)} s`);

/**
 * What became of a lane's keys before the new start [0.23.1]: the rest of the segment they were in plays from 0 —
 * one key, or a few where an ease had to be laid again (the rest of an S is no S) — or the lane's next key lands on 0.
 */
const headText = (n: number) => (!n ? 'the key after them lands on 0'
  : `the rest of the segment they were in plays from 0 — ${n === 1 ? 'one key' : `${n} keys, its ease laid again`}`);

export function TransferWorkDialog() {
  const s = useSongTransfer();
  useKeyframes((k) => k.rev);
  useApp((a) => a.songs);
  useApp((a) => a.activeSong);
  const [typed, setTyped] = useState('');
  useEffect(() => { setTyped(s.alignment ? s.alignment.offset.toFixed(6) : ''); }, [s.alignment?.offset, s.sourceId]);
  useEffect(() => {
    if (!s.open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeTransfer(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [s.open]);
  // the dialog names the open song: when that changes, what it shows is measured for the new one
  const openSong = E.songId;
  useEffect(() => { followActiveSong(); }, [openSong]);
  if (!s.open) return null;

  const here = useApp.getState().songs[useApp.getState().activeSong];
  const sources = transferSources();
  const source = s.sourceId ? useApp.getState().songs.find((x) => x.id === s.sourceId) : null;
  const sourceTracks = s.sourceId ? songDataFor(s.sourceId).kfTracks : [];
  const a = s.alignment;
  const plan = s.plan;
  const busy = !!s.busy;
  const running = s.busy === 'applying';

  return (
    <div className="st-scrim la-scrim" onClick={() => { if (!running) closeTransfer(); }}>
      <div className="la-modal wide" onClick={(e) => e.stopPropagation()}>
        <div className="la-head">
          <div className="la-title">TRANSFER WORK FROM ANOTHER SONG</div>
          <div className="la-sub">the same track, re-cut: the lanes land on the same music, measured from the audio · into <b>{here?.name ?? 'no song'}</b></div>
          <div className="about-close" title="close (Esc)" onClick={closeTransfer}>✕</div>
        </div>

        <div className="la-sec">
          <div className="la-h">FROM</div>
          {sources.length ? (
            <div className="la-dest">
              <select value={s.sourceId ?? ''} disabled={busy} onChange={(e) => { if (e.target.value) void chooseSource(e.target.value); }}>
                <option value="">choose the song the work was made on…</option>
                {sources.map((x) => <option key={x.id} value={x.id}>{x.name} · {x.lanes} lane{x.lanes === 1 ? '' : 's'} · {x.keys} keys</option>)}
              </select>
              <span className="la-hint">only songs of this set list that have keys</span>
            </div>
          ) : <div className="la-empty">No other song in the set list has keys to take.</div>}
        </div>

        {s.error && <div className="la-note err">{s.error}</div>}
        {s.busy === 'audio' && <div className="la-note">decoding {source?.name ?? 'the other song'}…</div>}
        {s.busy === 'measuring' && <div className="la-note">lining the two recordings up…</div>}

        {a && (
          <div className="la-sec">
            <div className="la-h">HOW THEY LINE UP</div>
            <div className={`la-note ${a.disagrees ? 'warn' : 'ok'}`}>{a.note}</div>
            <div className="la-bar">
              <label className="la-ex" title="seconds of the OLD song that the new one starts at — type one to overrule the measurement; the windows are measured again against it">
                the new song starts
                <input className="la-num wide" type="number" step={0.001} value={typed} disabled={busy}
                  onChange={(e) => setTyped(e.target.value)}
                  onBlur={() => { const v = Number(typed); if (Number.isFinite(v) && Math.abs(v - (a?.offset ?? 0)) > 1e-9) void setManualOffset(v); }}
                  onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
                s into {source?.name ?? 'it'}
              </label>
              <div className={`cbtn${busy ? ' off' : ''}`} title="measure again from the audio" onClick={() => { if (!busy) { void setManualOffset(null); } }}>↻ MEASURE AGAIN</div>
              {a.from === 'curves' && <span className="la-hint">measured on the analysis curves only — no audio was decoded to check it</span>}
            </div>
            {a.windows.length > 0 && (
              <div className="la-windows" title="each window of the new song, matched against the old recording: where it landed and how much of it is explained there">
                {a.windows.map((w, i) => (
                  <span key={i} className={`la-win${w.peak >= 0.98 ? ' same' : w.peak >= 0.35 ? ' close' : ' none'}`}
                    title={`${w.at.toFixed(1)} s of ${here?.name ?? 'this song'} → ${(w.at + w.offset).toFixed(3)} s of ${source?.name ?? 'the other'} · correlation ${w.peak.toFixed(3)}`}>
                    {w.at.toFixed(0)}s
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {plan && (
          <div className="la-sec grow">
            <div className="la-h">WHAT TRAVELS <em>{plan.lanes.length} of {sourceTracks.length} lanes · {plan.keys} keys</em></div>
            <div className="la-bar">
              <label className="la-ex" title="the lanes were keyed against the other song's tempo map: taking it keeps every key on the bar it was drawn on (beat 1 moves with the cut, by whole bars)">
                <input type="checkbox" checked={s.takeTempoMap} disabled={busy} onChange={(e) => setTransferOption({ takeTempoMap: e.target.checked })} /> take its tempo map{plan.tempoMap ? ` (${plan.tempoMap[0].bpm} BPM)` : ''}
              </label>
              <label className="la-ex" title="the other song's cues, moved by the same offset; cues that fall outside the new song are left behind">
                <input type="checkbox" checked={s.takeCues} disabled={busy} onChange={(e) => setTransferOption({ takeCues: e.target.checked })} /> take its cues{plan.droppedCues ? ` (${plan.droppedCues} fall outside)` : ''}
              </label>
              {plan.removedEmpty > 0 && <span className="la-hint">{plan.removedEmpty} empty, unnamed lane{plan.removedEmpty === 1 ? ' of this song makes' : 's of this song make'} way</span>}
            </div>
            <div className="la-list">
              {sourceTracks.map((t) => {
                const on = s.lanes.includes(t.id);
                const l = plan.lanes.find((x) => x.sourceTrackId === t.id);
                return (
                  <div key={t.id} className={`la-lane${on ? '' : ' off'}`}>
                    <div className="la-prow">
                      <input type="checkbox" checked={on} disabled={busy} onChange={(e) => toggleLane(t.id, e.target.checked)} />
                      <div className="cl-dot" style={{ background: t.color }} />
                      <div className="la-pname">{t.name.trim() || '(unnamed lane)'}</div>
                      <div className="la-pmeta">{t.keys.length} keys</div>
                      {l && (
                        <div className="la-rtext">
                          {l.replaced ? '→ onto the lane of the same name here (it keeps its routes) · ' : ''}
                          {l.keysOut} key{l.keysOut === 1 ? '' : 's'}
                          {l.droppedBefore ? ` · ${l.droppedBefore} lived before the new start: ${headText(l.headKeys)}` : ''}
                          {l.pastEnd ? ` · ${l.pastEnd} land past the end of this song (kept)` : ''}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="la-hint">
              Lanes come with their keys, their eases and their names; parameters come with their Notch identities, so an export binds them as it did before.
              {plan.cutSeconds > 0 ? ` The first ${secs(plan.cutSeconds)} of ${source?.name ?? 'the other song'} is not in this one.` : ''}
            </div>
          </div>
        )}

        {s.done && <div className="la-note ok">{s.done.lanes} lane{s.done.lanes === 1 ? '' : 's'} · {s.done.keys} keys transferred from {s.done.from}. ⌘Z puts this song back the way it was.</div>}

        <div className="la-foot">
          <div className="la-status">
            {a?.disagrees ? 'These recordings do not line up with one offset — check the windows above, or set the offset by hand, before you transfer.'
              : plan && plan.lanes.length ? `${plan.lanes.length} lane${plan.lanes.length === 1 ? '' : 's'} into ${here?.name ?? 'this song'}, ${plan.cutSeconds > 0 ? `moved by ${secs(plan.cutSeconds)}` : 'at the same times'}.`
              : 'Pick the song the work was made on.'}
          </div>
          <div className="cbtn" onClick={closeTransfer}>{s.done ? 'CLOSE' : 'CANCEL'}</div>
          <div className={`cbtn pink${plan && plan.lanes.length && !busy && !!E.songId ? '' : ' off'}`}
            title={a?.disagrees ? 'the two recordings do not line up the same way all through — transfer anyway only if you know the offset is right' : 'write these lanes into the song that is open, in one undo step'}
            onClick={() => { if (plan && plan.lanes.length && !busy) applyTransfer(); }}>
            {running ? 'TRANSFERRING…' : 'TRANSFER'}
          </div>
        </div>
      </div>
    </div>
  );
}
