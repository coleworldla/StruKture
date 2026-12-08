import { useMemo } from 'react';
import { clearLog, exportLogText, log, useLog, type LogLevel } from './log';
import { useApp } from '@/store/app';
import { fmt } from '@/time/smpte';
import { invoke, isNative } from '@/bridge/juce';

const LEVELS: [LogLevel | 'all', string, string][] = [
  ['all', 'ALL', '#e8eaf0'], ['info', 'INFO', '#7dd8ff'], ['warn', 'WARN', '#ffc94d'], ['error', 'ERROR', '#ff5c33'],
];

const LEVEL_FG: Record<LogLevel, string> = { info: '#7dd8ff', warn: '#ffc94d', error: '#ff5c33' };
const MSG_FG: Record<LogLevel, string> = { info: '#c6cbd8', warn: '#ffe2a0', error: '#ffb3a3' };
const ROW_BG: Record<LogLevel, string> = { info: 'transparent', warn: 'transparent', error: '#ff5c330d' };

async function exportLog() {
  const txt = exportLogText();
  const name = `strukture-log-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.txt`;
  if (isNative()) {
    try {
      const r = await invoke<{ ok?: boolean; error?: string }>('saveTextFile', [name, txt, '*.txt']);
      if (r && r.ok === false && r.error) log('warn', 'log', `export failed · ${r.error}`);
      else if (r && r.ok) log('info', 'log', `exported ${useLog.getState().entries.length} entries`);
      return;
    } catch (e) {
      log('warn', 'log', `export failed · ${(e as Error).message}`);
      return;
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([txt], { type: 'text/plain' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  log('info', 'log', `exported ${useLog.getState().entries.length} entries`);
}

export function LogHeaderExtras() {
  return (
    <>
      <div className="cbtn cyan" data-help="Save every entry the log holds — all levels, whatever the filter shows — as a tab-separated .txt (time, level, source, message) through a save dialog. The log keeps the latest 500 entries." onClick={exportLog}>EXPORT</div>
      <div className="cbtn danger" data-help="Empty the log, including the copy kept on this computer that would come back after a restart. It cannot be undone — EXPORT first to keep it." onClick={clearLog}>CLEAR</div>
    </>
  );
}

export function LogCaption() {
  const entries = useLog((s) => s.entries);
  const errCount = useLog((s) => s.errCount);
  return <>{entries.length} entries · {errCount} errors</>;
}

export function LogPanel() {
  const entries = useLog((s) => s.entries);
  const level = useApp((s) => s.logLevel);
  const q = useApp((s) => s.logQ);
  const setLogLevel = useApp((s) => s.setLogLevel);
  const setLogQ = useApp((s) => s.setLogQ);

  const rows = useMemo(() => {
    const needle = q.toLowerCase();
    return entries
      .filter((e) => (level === 'all' || e.level === level) && (!needle || (e.src + ' ' + e.msg + ' ' + e.detail).toLowerCase().includes(needle)))
      .slice(-300)
      .reverse();
  }, [entries, level, q]);

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: entries.length, info: 0, warn: 0, error: 0 };
    for (const e of entries) c[e.level] = (c[e.level] || 0) + 1;
    return c;
  }, [entries]);

  return (
    <>
      <div className="log-filters">
        {LEVELS.map(([v, name, col]) => {
          const on = level === v;
          return (
            <div key={v} className="log-chip" onClick={() => setLogLevel(v)}
              data-help-title={v === 'all' ? 'All levels' : `${name} only`}
              data-help={v === 'all'
                ? `Show entries of every level — ${counts.all ?? 0} in the log. The newest 300 that match the filter box show, newest first.`
                : `Show only ${name} entries — ${counts[v] ?? 0} in the log. The filter box narrows them further; the newest 300 show, newest first.`}
              style={{ color: on ? '#0b0c0f' : col, background: on ? col : 'transparent', borderColor: on ? col : '#262a35' }}>
              {name} {counts[v] ?? 0}
            </div>
          );
        })}
        <input className="log-q" value={q} onChange={(e) => setLogQ(e.target.value)} placeholder="filter source / message" spellCheck={false} />
      </div>
      <div className="log-list">
        {rows.map((e) => (
          <div key={e.id} className="log-row" style={{ background: ROW_BG[e.level] }}>
            <div className="time">{e.t.toTimeString().slice(0, 8)}.{String(e.t.getMilliseconds()).padStart(3, '0')}</div>
            <div className="pos">{fmt(e.pos)}</div>
            <div className="lvl" style={{ color: LEVEL_FG[e.level] }}>{e.level.toUpperCase()}</div>
            <div className="src">{e.src}</div>
            <div className="msg" style={{ color: MSG_FG[e.level] }}>
              {e.msg}
              {e.detail && <div className="detail">{e.detail}</div>}
            </div>
          </div>
        ))}
        {rows.length === 0 && <div className="log-empty">No entries at this level.</div>}
      </div>
    </>
  );
}
