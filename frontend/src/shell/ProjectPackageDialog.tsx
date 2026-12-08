/**
 * EXPORT PACKAGE… / IMPORT PACKAGE… — a whole show in one file for another computer (engine/projectPackage.ts).
 * Export: what travels and how big it is, two choices (analysis, stems), then a save dialog and a progress bar.
 * Import: what the package holds and where it lands on THIS machine — which songs are new, which the library
 * already has — before anything is copied. File › Export Package… / Import Package…, and the project-start screen.
 * An import shows EVERY step it takes, from the chosen file to the opened project, each with its time and what it found; the
 * bar runs over the whole of it, and COPY REPORT puts the lot on the clipboard — an import never just sits there [0.22.6].
 */
import { useEffect, useState } from 'react';
import { useAppInfo, versionLine } from '@/engine/appInfo';
import { cancelPackage, closePackage, optionBytes, packageReport, revealPackage, runPackageExport, runPackageImport, setPackageOption, usePackage } from '@/engine/projectPackageStore';
import { fmtBytes } from '@/engine/projectPackage';

const MAX_BYTES = 3900 * 1024 * 1024;

export function ProjectPackageDialog() {
  const st = usePackage();
  const info = useAppInfo();
  const busy = st.phase === 'writing' || st.phase === 'importing' || st.phase === 'gathering' || st.phase === 'reading';
  // only a job that is WRITING keeps the dialog (it has CANCEL): while a package is being read, CLOSE stays — nothing can strand it
  const locked = st.phase === 'writing' || st.phase === 'importing';
  const [, tick] = useState(0);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!st.open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !locked) closePackage(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [st.open, locked]);
  // the running step counts its seconds: a step that takes long is seen taking long
  useEffect(() => {
    if (!busy) return;
    const id = window.setInterval(() => tick((n) => n + 1), 500);
    return () => window.clearInterval(id);
  }, [busy]);
  const copyReport = () => {
    const text = packageReport();
    const done = () => { setCopied(true); window.setTimeout(() => setCopied(false), 1600); };
    const byHand = () => { const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); done(); } finally { ta.remove(); } };
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(done, byHand); else byHand();
  };
  if (!st.open) return null;
  const plan = st.plan, imp = st.importPlan, manifest = st.manifest;
  const extra = st.open === 'export' && plan ? optionBytes() : { analysis: 0, stems: 0, stemSongs: 0, stemsMissing: [] as string[] };
  // the stems line says what is there: how many songs have stems to send, and which have them in the project only (the files are gone)
  const stemsNote = extra.stemSongs ? ` · ${extra.stemSongs} song${extra.stemSongs === 1 ? '' : 's'}` : extra.stemsMissing.length ? '' : ' · no song has stems';
  const tooBig = !!plan && plan.totalBytes > MAX_BYTES;
  const fresh = imp?.songs.filter((s) => !s.reused) ?? [], reused = imp?.songs.filter((s) => s.reused) ?? [];
  return (
    <div className="st-scrim about-scrim pkg-scrim" onClick={() => { if (!busy) closePackage(); }}>{/* a click outside closes only when nothing is going on */}
      <div className="about-modal pkg-modal" onClick={(e) => e.stopPropagation()}>
        {!locked && <div className="about-close" title="close (Esc)" onClick={closePackage}>✕</div>}
        <div className="about-name">{st.open === 'export' ? 'EXPORT PACKAGE' : 'IMPORT PACKAGE'}</div>
        <div className="about-tag">
          {st.open === 'export'
            ? 'One file with the project and every song of its set list — the audio, the work on it, the lyrics — for another computer with StruKture. A project file alone only POINTS at its songs.'
            : 'The project is created in this computer\'s StruKture folder and its songs go into the song library. A song this computer already has (the same audio) is used as it is — nothing of it is copied or replaced. Nothing is ever overwritten.'}
        </div>

        {st.open === 'export' && plan && (
          <div className="pkg-body">
            <div className="pkg-line"><b>{plan.manifest.name}</b> · {plan.manifest.songs.length} song{plan.manifest.songs.length === 1 ? '' : 's'} · {plan.entries.length} files · <b>{fmtBytes(plan.totalBytes)}</b></div>
            <label className="pkg-opt" title="each song's analysis.json and spectrogram — small, and the other computer skips the long ANALYZING pass">
              <input type="checkbox" checked={st.options.analysis} disabled={busy} onChange={(e) => setPackageOption({ analysis: e.target.checked })} /> the analysis <span>+{fmtBytes(extra.analysis)} · the other computer does not analyse again</span>
            </label>
            <label className="pkg-opt" title="the separated stems of each song — large; without them the other computer separates again if it needs them">
              <input type="checkbox" checked={st.options.stems} disabled={busy} onChange={(e) => setPackageOption({ stems: e.target.checked })} /> the stems <span>+{fmtBytes(extra.stems)}{stemsNote}</span>
            </label>
            {extra.stemsMissing.length > 0 && <div className="pkg-note" title={extra.stemsMissing.join('\n')}>The stem files of {extra.stemsMissing.length === 1 ? extra.stemsMissing[0] : `${extra.stemsMissing.length} songs`} are not on this disk any more — {extra.stemsMissing.length === 1 ? 'it travels' : 'they travel'} without stems (separate again to send them).</div>}
            <div className="pkg-list">
              {plan.manifest.songs.map((s) => <div key={s.id} className="pkg-row"><span>{s.title}</span><span>{fmtBytes(s.audioSize)} audio · {s.files.length} file{s.files.length === 1 ? '' : 's'} of work</span></div>)}
            </div>
            <div className="pkg-note">Left at home: caches that rebuild in seconds, MIDI exports, this computer's preferences. Travelling with the project as it is: its OSC destinations and device names — check Settings on the other computer.</div>
            {plan.problems.map((p) => <div key={p} className="pkg-err">{p}</div>)}
            {tooBig && <div className="pkg-err">{fmtBytes(plan.totalBytes)} is more than one package file holds ({fmtBytes(MAX_BYTES)}). Leave the stems out, or split the show into two projects.</div>}
          </div>
        )}

        {st.open === 'import' && manifest && imp && (
          <div className="pkg-body">
            <div className="pkg-line"><b>{manifest.name}</b> · made by StruKture {manifest.appVersion} on {new Date(manifest.createdAt).toLocaleString()} · {manifest.songs.length} song{manifest.songs.length === 1 ? '' : 's'} · {fmtBytes(manifest.totalBytes)}</div>
            <div className="pkg-line">becomes <b>{imp.name}</b> · {imp.projectPath}</div>
            <div className="pkg-list">
              {fresh.map((s) => <div key={s.id} className="pkg-row"><span>{s.title}</span><span>new · {s.dir}</span></div>)}
              {reused.map((s) => <div key={s.id} className="pkg-row dim"><span>{s.title}</span><span>already in this library — used as it is</span></div>)}
            </div>
            <div className="pkg-note">{manifest.options.analysis ? 'The analysis travels with it.' : 'The songs are analysed again here.'} {manifest.options.stems ? 'The stems travel with it.' : 'The stems stayed on the other computer.'}</div>
          </div>
        )}

        {st.open === 'import' && st.steps.length > 0 && (
          <div className="pkg-steps">
            {st.steps.map((s) => (
              <div key={s.key} className={`pkg-step ${s.state}`}>
                <span className="pkg-step-mark">{s.state === 'done' ? '✓' : s.state === 'failed' ? '✕' : s.state === 'running' ? '▸' : '·'}</span>
                <span className="pkg-step-label">{s.label}</span>
                <span className="pkg-step-detail" title={s.detail}>{s.detail}</span>
                <span className="pkg-step-time">{s.state === 'running' ? `${Math.max(0, Math.round((Date.now() - s.startedAt) / 1000))} s` : s.state === 'waiting' ? '' : s.ms >= 1000 ? `${(s.ms / 1000).toFixed(1)} s` : `${s.ms} ms`}</span>
              </div>
            ))}
          </div>
        )}
        {(busy || st.phase === 'done') && (
          <div className="pkg-progress" title={`${Math.round((st.phase === 'done' ? 1 : st.progress) * 100)}%`}><div style={{ width: `${Math.round((st.phase === 'done' ? 1 : st.progress) * 100)}%` }} /></div>
        )}
        {st.message && <div className="pkg-note">{st.message}</div>}
        {st.error && <div className="pkg-err">{st.error}</div>}
        {st.phase === 'done' && st.result && (
          <div className="pkg-line">{st.open === 'export' ? <>Written: <b>{st.result.path}</b> · {fmtBytes(st.result.bytes)}</> : <>Imported and opened: <b>{st.result.path}</b> · {st.result.files} files copied{st.result.skipped ? ` · ${st.result.skipped} already there, left alone` : ''}</>}</div>
        )}

        {st.open === 'import' && <div className="pkg-version">{versionLine(info)}</div>}
        <div className="about-links">
          {st.open === 'export' && st.phase === 'ready' && <div className={`cbtn cyan${plan?.problems.length || tooBig ? ' off' : ''}`} onClick={() => { if (plan && !plan.problems.length && !tooBig) void runPackageExport(); }}>EXPORT…</div>}
          {st.open === 'import' && st.phase === 'review' && <div className="cbtn cyan" onClick={() => { void runPackageImport(); }}>IMPORT AND OPEN</div>}
          {(st.phase === 'writing' || st.phase === 'importing') && <div className="cbtn" onClick={cancelPackage}>CANCEL</div>}
          {st.phase === 'done' && st.open === 'export' && <div className="cbtn" onClick={() => { void revealPackage(); }}>SHOW IN FOLDER</div>}
          {st.open === 'import' && st.steps.length > 0 && <div className="cbtn" title="every step of this import with its time, the package, this app's version and the error, as text — paste it where you ask for help" onClick={copyReport}>{copied ? 'COPIED' : 'COPY REPORT'}</div>}
          {!locked && <div className="cbtn" onClick={closePackage}>{st.phase === 'done' ? 'DONE' : 'CLOSE'}</div>}
        </div>
      </div>
    </div>
  );
}
