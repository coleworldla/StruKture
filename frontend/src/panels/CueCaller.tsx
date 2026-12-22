/**
 * CUE CALLER [0.45.0]: the active song's cues called as a stage manager calls them — GO in big letters the moment the
 * playhead reaches a cue, STANDBY with a bar-and-beat countdown from the lead before it, then what comes next. The
 * department chips choose what this computer calls; SKIP keeps a cue from being called. The panel only shows: GO sends
 * nothing to the departments, and the cues are edited in CUE SHEET.
 */
import { useEffect, useReducer } from 'react';
import { E } from '@/engine/state';
import { now } from '@/engine/clock';
import { allDepts, useCues } from '@/engine/cues';
import { CUE_LEAD_BARS, callRows, countdownText, toggleSkip, useCueCaller, type CallRow } from '@/engine/cueCaller';
import { useSettings } from '@/settings/settings';
import { setCueCallerColumns, setCueCallerDepts, usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { fmt } from '@/time/smpte';
import { activeFillerEntry, useFillers } from '@/engine/fillers';
import './cueCaller.css';

/** ten frames a second while the playhead moves: the countdown and the GO move with it. Standing still, once a second. */
function useFrame(): void {
  const [, tick] = useReducer((n: number) => (n + 1) % 1e6, 0);
  useEffect(() => {
    let at = NaN, still = 0;
    const t = setInterval(() => { const p = now(); if (p === at && ++still < 10) return; at = p; still = 0; tick(); }, 100);
    return () => clearInterval(t);
  }, []);
}

function rowsNow(): CallRow[] {
  const lead = useSettings.getState().set.cueStandbyBars;
  const st = useCueCaller.getState();
  const fresh = st.songId === E.songId;
  return callRows({ cues: E.cues, A: E.A, pos: now(), leadBars: lead, depts: usePrefs.getState().cueCallerDepts, skipped: fresh ? st.skipped : undefined, called: fresh ? st.called : undefined });
}

export function CueCallerCaption() {
  useFrame();
  const rows = rowsNow();
  const standby = rows.filter((r) => r.state === 'standby').length;
  return <span className="pcap small">{rows.length} CUE{rows.length === 1 ? '' : 'S'}{standby ? ` · ${standby} STANDBY` : ''}</span>;
}

function Big({ row }: { row: CallRow | null }) {
  if (!row) return <div className="cc-big idle"><div className="cc-word">—</div><div className="cc-what">no cue to call</div></div>;
  const word = row.state === 'go' ? 'GO' : row.state === 'standby' ? 'STANDBY' : 'NEXT';
  return (
    <div className={`cc-big ${row.state}`} style={{ borderColor: row.color, ...(row.state === 'go' ? { background: row.color } : {}) }}>
      <div className="cc-word">{word}</div>
      <div className="cc-call">{row.call}</div>
      <div className="cc-what">{row.name || '(no name)'}</div>
      {row.state !== 'go' && <div className="cc-count">{countdownText(row)}</div>}
    </div>
  );
}

function Row({ r }: { r: CallRow }) {
  return (
    <div className={`cc-row ${r.state}`}>
      <span className="cc-dot" style={{ background: r.color }} />
      <span className="cc-rcall">{r.call}</span>
      <span className="cc-rname">{r.name}</span>
      <span className="cc-rtime">{fmt(r.t).slice(0, -3)}</span>
      <span className="cc-rcount">{r.state === 'skipped' ? 'SKIPPED' : countdownText(r)}</span>
      <button className="cc-skip" onClick={() => toggleSkip(r.id)}
        data-help-title={r.state === 'skipped' ? 'UNSKIP' : 'SKIP'}
        data-help={r.state === 'skipped' ? `Call ${r.call} again: GO when the playhead reaches it.` : `Do not call ${r.call}: no STANDBY, no GO for it in this song until you UNSKIP it (a LOG line says so).`}>
        {r.state === 'skipped' ? 'UNSKIP' : 'SKIP'}
      </button>
    </div>
  );
}

/**
 * COLUMNS [0.59.0]: a column a department that has cues in this song — the one it is on now (GO, STANDBY or NEXT) with
 * its own countdown, then what follows — so every operator reads their own next cue at the same glance.
 */
function Columns({ rows }: { rows: CallRow[] }) {
  const depts = [...allDepts().map((d) => d[0]), ...rows.map((r) => r.dept)].filter((d, i, a) => a.indexOf(d) === i).filter((d) => rows.some((r) => r.dept === d));
  const t = now();
  return (
    <div className="cc-cols">
      {depts.map((d) => {
        const mine = rows.filter((r) => r.dept === d);
        const head = mine.find((r) => r.state === 'go') ?? mine.find((r) => r.state === 'standby') ?? mine.find((r) => (r.state === 'next' || r.state === 'later') && r.t > t) ?? null;
        const after = mine.filter((r) => r !== head && head && r.t > head.t && (r.state === 'standby' || r.state === 'next' || r.state === 'later')).slice(0, 3);
        const col = mine[0].color;
        const name = mine[0].call.replace(/ \d+$/, '');
        const go = head?.state === 'go';
        return (
          <div key={d} className={`cc-col ${head?.state === 'later' ? 'next' : head?.state ?? 'done'}`} style={{ borderTopColor: col, ...(go ? { background: col } : {}) }}>
            <div className="cc-colname" style={go ? undefined : { color: col }}>{name}</div>
            <div className="cc-colword">{!head ? 'DONE' : go ? 'GO' : head.state === 'standby' ? 'STANDBY' : 'NEXT'}</div>
            <div className="cc-colcount">{head && !go ? countdownText(head) : ''}</div>
            <div className="cc-colwhat">{head ? `${head.num} · ${head.name || '(no name)'}` : 'every cue called'}</div>
            {after.map((r) => <div key={r.id} className="cc-colnext"><span>{r.num} · {r.name}</span><span>{countdownText(r)}</span></div>)}
          </div>
        );
      })}
    </div>
  );
}

export function CueCallerPanel() {
  useFrame();
  useCues((s) => s.rev);
  useCueCaller((s) => s.rev);
  useApp((s) => s.analysisRev);
  const lead = useSettings((s) => s.set.cueStandbyBars);
  const update = useSettings((s) => s.update);
  const depts = usePrefs((s) => s.cueCallerDepts);
  const columns = usePrefs((s) => s.cueCallerColumns);
  // FILLER [0.58.0]: a filler as the active entry (running, or stopped by PANIC) is no song and takes no cue (M, + MARK
  // and add_cue are refused): CUE CALLER calls the songs' cues. (Re-rendered by a filler's start and end and the set
  // list's active row; read at render.)
  useFillers((s) => s.running);
  useApp((s) => s.activeSong);
  const filler = activeFillerEntry();
  const rows = rowsNow();
  const big = rows.find((r) => r.state === 'go') ?? rows.find((r) => r.state === 'standby') ?? rows.find((r) => r.state === 'next') ?? null;
  // two cues on one moment (LIGHTING and PYRO on the drop): every GO shows, the first big
  const goToo = rows.filter((r) => r.state === 'go' && r !== big);
  const standby = rows.filter((r) => r.state === 'standby' && r !== big);
  const coming = rows.filter((r) => (r.state === 'next' || r.state === 'later' || r.state === 'skipped') && r !== big && r.t > now()).slice(0, 8);
  const all = depts.length === 0;
  const flip = (d: string) => setCueCallerDepts(all ? [d] : depts.includes(d) ? depts.filter((x) => x !== d) : [...depts, d]);
  return (
    <div className="cc-body">
      <div className="cc-bar">
        <span className="cc-lbl">STANDBY</span>
        {CUE_LEAD_BARS.map((b) => (
          <button key={b} className={`cc-chip${lead === b ? ' on' : ''}`} onClick={() => update('cueStandbyBars', b, 'CUE CALLER standby lead')}
            data-help-title={`${b} BAR${b === 1 ? '' : 'S'}`} data-help={`Call each cue's STANDBY ${b} bar${b === 1 ? '' : 's'} (${b * 4} beats) before it, on the song's beat grid. Saved with the show.`}>{b}</button>
        ))}
        <span className="cc-lbl">BARS</span>
        <button className={`cc-chip${columns ? ' on' : ''}`} aria-pressed={columns} onClick={() => setCueCallerColumns(!columns)}
          data-help-title="COLUMNS" data-help={columns ? 'Back to the one big call: the next cue of all, then the list.' : 'A column a department: each shows the cue it is on now — GO, STANDBY or NEXT — with its own countdown, then what follows. Every operator reads their own next cue at the same glance. Kept on this computer.'}>COLUMNS</button>
        <span className="cc-gap" />
        <button className={`cc-chip${all ? ' on' : ''}`} onClick={() => setCueCallerDepts([])}
          data-help-title="ALL DEPARTMENTS" data-help="Call every department's cues on this computer.">ALL</button>
        {allDepts().map(([d, name, col]) => (
          <button key={d} className={`cc-chip${!all && depts.includes(d) ? ' on' : ''}`} style={{ borderColor: col }} onClick={() => flip(d)}
            data-help-title={name} data-help={`Call ${name} cues on this computer — ${all ? 'only them' : depts.includes(d) ? 'click again to leave them out' : 'beside the departments already lit'}. Kept on this computer, not in the show.`}>{name}</button>
        ))}
      </div>
      {filler ? (
        <div className="cc-empty">{filler.running
          ? `FILLER ${filler.song.name} is running — a filler loops on the live beat and takes no cues; CUE CALLER calls the songs' cues and goes on with the next song.`
          : `FILLER ${filler.song.name} is not running — a filler takes no cues; CUE CALLER calls the songs' cues: ${useApp.getState().songs.some((s) => !s.filler) ? 'pick a song in SET LIST, or ' : ''}click the filler to start it.`}</div>
      ) : !E.cues.length ? (
        <div className="cc-empty">This song has no cues. Add them in CUE SHEET (+ MARK, or the M key) — the caller calls each one: STANDBY {lead} bar{lead === 1 ? '' : 's'} before, GO on the cue.</div>
      ) : columns ? (
        <Columns rows={rows} />
      ) : (
        <>
          <Big row={big} />
          {big && (big.state === 'standby' || big.state === 'next') ? (
            <button className="cc-skipbig" onClick={() => toggleSkip(big.id)}
              data-help-title={`SKIP ${big.call}`} data-help={`Do not call ${big.call}${big.name ? ` (${big.name})` : ''} in this song: it is not called GO when the playhead reaches it. UNSKIP in the list below brings it back.`}>SKIP {big.call}</button>
          ) : null}
          {goToo.map((r) => (
            <div key={r.id} className="cc-gotoo" style={{ background: r.color }}><b>GO</b> {r.call}<span>{r.name}</span></div>
          ))}
          {standby.length > 0 && <div className="cc-head">ALSO STANDING BY</div>}
          {standby.map((r) => <Row key={r.id} r={r} />)}
          {coming.length > 0 && <div className="cc-head">COMING UP</div>}
          {coming.map((r) => <Row key={r.id} r={r} />)}
          {!big && <div className="cc-empty">Every cue{all ? '' : ' of the departments shown'} in this song has been called.</div>}
        </>
      )}
    </div>
  );
}
