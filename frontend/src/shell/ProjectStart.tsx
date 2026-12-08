/**
 * Start screen — shown until the project has a location. Create a new project
 * (name + folder, default `<home>\Projects`), open a `.struk`, or pick a recent
 * / discovered project. Nothing else is usable behind it, so autosave always
 * has somewhere to write.
 */
import { openPackageImport } from '@/engine/projectPackageStore';
import { useEffect, useState } from 'react';
import { createProject, listProjects, openProject, openProjectPath, useProject } from '@/engine/project';
import { ensureHomeLayout, forgetRecent, projectsDir, setHome, usePrefs } from '@/persist/prefs';
import { pickPath } from '@/settings/devices';
import { isNative } from '@/bridge/juce';
import { basename, dirname } from '@/persist/fs';
import { useApp } from '@/store/app';
import { useBackup } from '@/engine/backupStore';
import { useLiveHost, useStandby } from './StandbyGuard';
import { bootStep, markBootDone } from '@/engine/bootSteps';

interface Found { name: string; path: string; mtimeMs: number }

function when(ms: number): string {
  if (!ms) return '';
  const d = new Date(ms);
  const days = Math.floor((Date.now() - ms) / 86400000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 30) return `${days} days ago`;
  return d.toLocaleDateString();
}

export function ProjectStart() {
  const started = useProject((s) => s.started);
  const booted = useProject((s) => s.booted);
  const loading = useProject((s) => s.loading);
  const progress = useProject((s) => s.progress);
  const stage = useProject((s) => s.stage);
  const home = usePrefs((s) => s.home);
  const recent = usePrefs((s) => s.recent);
  const lastProject = usePrefs((s) => s.lastProject);
  const [name, setName] = useState('Untitled show');
  const [dir, setDir] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<Found[]>([]);

  // BACKUP [0.43.0]: a STANDBY holds the show the LIVE computer runs — the copy opens it here by itself
  const standby = useStandby();
  const role = useBackup((s) => s.role);
  const liveHost = useLiveHost();
  const peerLive = useBackup((s) => !!s.status?.peer?.heard && s.status.peer.role === 'live');

  useEffect(() => {
    if (started || !booted) return;   // native fs calls wait for the host handshake (bootProject)
    let alive = true;
    void ensureHomeLayout().then(async (h) => {
      if (!alive) return;
      setDir((d) => d || projectsDir(h));
      bootStep('projects');
      setFound(await listProjects());
    }).catch(() => undefined).finally(markBootDone);   // the splash closes even when the look fails [0.62.0]
    return () => { alive = false; };
  }, [started, booted, home]);

  if (started) return null;

  if (standby) {
    // the top bar stays reachable above it: the BACKUP chip, and Settings for switching BACKUP off
    const line = peerLive ? `Taking the show from ${liveHost}…`
      : role === 'boot' ? 'HELD · FINDING — BACKUP finds the other computer first (a few seconds)'
      : `STANDBY — this computer waits for the show ${liveHost} runs; it opens here by itself`;
    return (
      <div className="pstart standby">
        <div className="pbox">
          <div className="phead"><div className="biglogo">S</div><div className="bigword">STRUKTURE</div><div className="pver">BACKUP · {role === 'boot' ? 'finding the other computer' : 'STANDBY'}</div></div>
          <div className="pstandby">
            <div className="pstandby-line">{line}</div>
            <div className="pnote">New, Open and Import are the LIVE computer's while this one stands by — the show it runs is copied here, songs and all. To open another show on this computer, switch BACKUP off first.</div>
            <div className="pbtn ghost" data-help-title="Settings › BACKUP" data-help="Open Settings at BACKUP: whether the other computer is heard, the pairing, and the switch that lets this computer open a show of its own."
              onClick={() => { const app = useApp.getState(); app.setSettingsTab('backup'); app.openSettings(true); }}>⚙ SETTINGS › BACKUP</div>
          </div>
        </div>
      </div>
    );
  }

  const create = async () => {
    setErr('');
    setBusy(true);
    const r = await createProject(name, dir);
    setBusy(false);
    if (!r.ok) setErr(r.error || 'could not create the project');
  };

  const open = async (path: string) => {
    setErr('');
    setBusy(true);
    const ok = await openProjectPath(path);
    setBusy(false);
    if (!ok) { setErr(`could not open ${path}`); setFound(await listProjects()); }
  };

  const chooseDir = async () => {
    const p = await pickPath('folder', 'Project location', dir);
    if (p) setDir(p);
  };

  const changeHome = async () => {
    const p = await pickPath('folder', 'StruKture home folder', home);
    if (p) { await setHome(p); setDir(projectsDir(p)); }
  };

  const seen = new Set<string>();
  const list: (Found & { recent: boolean })[] = [];
  for (const p of recent) { if (!seen.has(p)) { seen.add(p); list.push({ name: basename(p, true), path: p, mtimeMs: 0, recent: true }); } }
  for (const f of found) { if (!seen.has(f.path)) { seen.add(f.path); list.push({ ...f, recent: false }); } }

  return (
    <div className="pstart">
      <div className="pbox">
        <div className="phead"><div className="biglogo">S</div><div className="bigword">STRUKTURE</div><div className="pver">projects · song library</div></div>
        <div className="pcols">
          <div className="pcol">
            <div className="pcap">NEW PROJECT</div>
            <label className="plbl">Name</label>
            <input className="pin" value={name} spellCheck={false} autoFocus onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && name.trim() && !busy) void create(); e.stopPropagation(); }} />
            <label className="plbl">Location <span className="pdim">— a folder named after the project is created here</span></label>
            <div className="prow">
              <input className="pin path" value={dir} spellCheck={false} onChange={(e) => setDir(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
              {isNative() && <div className="pbtn ghost" onClick={() => { void chooseDir(); }}>CHOOSE…</div>}
            </div>
            <div className="pbtn primary" onClick={() => { if (name.trim() && !busy) void create(); }}>{busy ? 'WORKING…' : '✦ CREATE PROJECT'}</div>
            {err && <div className="perr">{err}</div>}
            <div className="pnote">Saves go straight to <b>{dir ? `${dir}${dir.includes('\\') ? '\\' : '/'}${name.trim() || 'Untitled show'}` : '…'}</b>. Autosave writes 2 s after every edit; a rolling .bak keeps the previous save.</div>
          </div>
          <div className="pcol">
            <div className="pcap">OPEN</div>
            {isNative() && <div className="pbtn ghost wide" onClick={() => { if (!busy) void openProject(); }}>📂 BROWSE FOR A .STRUK…</div>}
            {!isNative() && <div className="pbtn ghost wide" onClick={() => { if (!busy) void openProject(); }}>📂 IMPORT A .STRUK FILE…</div>}
            {isNative() && <div className="pbtn ghost wide" title="a whole show from another computer — the project with its songs' audio and work, in one .strukpkg file (File › Export Package… makes one)" onClick={() => { if (!busy) void openPackageImport(); }}>📦 IMPORT A PACKAGE…</div>}
            <div className="plist">
              {!list.length && <div className="pempty">No projects yet — create one on the left.</div>}
              {list.map((p) => (
                <div key={p.path} className={`pitem${p.path === lastProject ? ' last' : ''}`} onClick={() => { if (!busy) void open(p.path); }} title={p.path}>
                  <div className="pnm">{p.name}{p.path === lastProject ? <span className="ptag">LAST</span> : p.recent ? <span className="ptag dim">RECENT</span> : null}</div>
                  <div className="ppath">{dirname(p.path)}{p.mtimeMs ? ` · ${when(p.mtimeMs)}` : ''}</div>
                  {p.recent && <div className="px" title="Forget" onClick={(e) => { e.stopPropagation(); forgetRecent(p.path); }}>✕</div>}
                </div>
              ))}
            </div>
          </div>
        </div>
        <div className="pfoot">
          <span className="pdim">StruKture home</span> <span className="phome" title={home}>{home || '…'}</span>
          {isNative() && <span className="plink" onClick={() => { void changeHome(); }}>change</span>}
          <span style={{ flex: 1 }} />
          {loading && <span className="pprog" title={stage}><span className="pprog-bar"><span style={{ width: `${Math.round(Math.max(0.02, Math.min(1, progress)) * 100)}%` }} /></span><span className="pprog-txt">{stage || 'opening'} · {Math.round(Math.min(1, progress) * 100)}%</span></span>}
        </div>
      </div>
    </div>
  );
}
