/**
 * WEB REMOTE phone page [0.44.0]: pair with the PIN, then the show at a glance — the clock, the song, the section now
 * and the countdown to the next, SHOW CHECK and BACKUP — with SECTIONS, CUES, SET LIST and DECKS below. With CONTROL:
 * big PLAY / PAUSE / STOP, the songs before and after, BLACKOUT and PANIC (held to confirm), a tap on a section or cue
 * to jump there and a second tap on a song to switch to it. Every press is a LOG line on the show computer.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { pair, press, readState, storedName, storedToken, type StateAnswer } from './api';
import { clock, cueAt, errorText, neighbourSong, phoneNameFrom, positionNow, sectionAt, verdictTone, type RemoteSnapshot } from './model';
import { SourceFooter } from './SourceFooter';
import { setSkin, type Skin } from '@/theme/skin';

type Tab = 'sections' | 'cues' | 'songs' | 'decks';
const POLL_MS = 500;

function Pairing({ onPaired }: { onPaired: () => void }) {
  const [pin, setPin] = useState('');
  const [name, setName] = useState(() => storedName() || phoneNameFrom(navigator.userAgent));
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!/^\d{6}$/.test(pin)) { setMsg('The PIN is 6 digits — Settings › WEB REMOTE › SHOW PIN on the show computer.'); return; }
    setBusy(true);
    const r = await pair(pin, name.trim() || phoneNameFrom(navigator.userAgent));
    setBusy(false);
    if (r.ok) { setMsg(''); onPaired(); return; }
    setPin('');
    setMsg(r.status === 0 ? 'No answer — is this phone on the show network, and the WEB REMOTE on?' : errorText(r.code, r.retryAfterSec));
  };
  return (
    <div className="rm-pair">
      <div className="rm-logo">STRUKTURE <span>REMOTE</span></div>
      <p>Type the PIN from <b>Settings › WEB REMOTE › SHOW PIN</b> on the show computer.</p>
      <input className="rm-pin" inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="••••••" value={pin}
        onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))} onKeyDown={(e) => { if (e.key === 'Enter') void submit(); }} aria-label="PIN" />
      <label className="rm-field">This phone's name<input value={name} maxLength={32} onChange={(e) => setName(e.target.value)} /></label>
      <button className="rm-btn rm-go" disabled={busy || pin.length !== 6} onClick={() => void submit()}>{busy ? 'PAIRING…' : 'PAIR'}</button>
      {msg && <div className="rm-msg bad">{msg}</div>}
      <SourceFooter />
    </div>
  );
}

/** A button that runs only when held for `ms` (BLACKOUT, PANIC, STOP): a stage is no place for a pocket press. */
function HoldButton({ label, ms, className, disabled, onFire }: { label: string; ms: number; className: string; disabled: boolean; onFire: () => void }) {
  const [holding, setHolding] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancel = () => { if (timer.current) clearTimeout(timer.current); timer.current = null; setHolding(false); };
  useEffect(() => cancel, []);
  return (
    <button className={`rm-btn ${className}${holding ? ' holding' : ''}`} disabled={disabled} style={{ ['--hold' as string]: `${ms}ms` }}
      onPointerDown={(e) => { if (disabled) return; e.currentTarget.setPointerCapture?.(e.pointerId); setHolding(true); timer.current = setTimeout(() => { timer.current = null; setHolding(false); onFire(); }, ms); }}
      onPointerUp={cancel} onPointerCancel={cancel} onPointerLeave={cancel} onContextMenu={(e) => e.preventDefault()}>
      <span className="fill" />
      <span className="lb">{label}</span>
      <span className="sub">HOLD</span>
    </button>
  );
}

export function RemoteApp() {
  const [paired, setPaired] = useState(() => !!storedToken());
  const [answer, setAnswer] = useState<StateAnswer | null>(null);
  const [receivedAt, setReceivedAt] = useState(0);
  const [offline, setOffline] = useState(0);
  const [toast, setToast] = useState<{ text: string; bad: boolean } | null>(null);
  const [tab, setTab] = useState<Tab>('sections');
  const [armedSong, setArmedSong] = useState<string | null>(null);
  const [, setFrame] = useState(0);

  // the state, twice a second; three misses in a row show "not answering"
  useEffect(() => {
    if (!paired) return;
    let stop = false;
    let misses = 0;
    const poll = async () => {
      const r = await readState();
      if (stop) return;
      if (r.ok) { misses = 0; setOffline(0); setAnswer(r.value); setReceivedAt(performance.now()); }
      else if (r.status === 401) { setPaired(false); setAnswer(null); }
      else { misses++; setOffline(misses); }
    };
    void poll();
    const t = setInterval(() => void poll(), POLL_MS);
    return () => { stop = true; clearInterval(t); };
  }, [paired]);

  // the clock runs on between polls, ten times a second
  useEffect(() => {
    const t = setInterval(() => setFrame((n) => (n + 1) % 1e6), 100);
    return () => clearInterval(t);
  }, []);

  // the desktop's skin
  const skin = answer?.state?.skin;
  useEffect(() => { if (skin === 'dark' || skin === 'midday' || skin === 'light') setSkin(skin as Skin); }, [skin]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(t);
  }, [toast]);
  useEffect(() => {
    if (!armedSong) return;
    const t = setTimeout(() => setArmedSong(null), 3000);
    return () => clearTimeout(t);
  }, [armedSong]);

  const run = useCallback(async (tool: string, args: Record<string, unknown>, what: string) => {
    if (navigator.vibrate) navigator.vibrate(15);
    const r = await press(tool, args);
    if (!r.ok) {
      if (r.status === 401) { setPaired(false); return; }
      setToast({ text: r.status === 0 ? 'No answer from StruKture.' : errorText(r.code), bad: true });
      return;
    }
    if (!r.value.ok) { setToast({ text: r.value.error || 'refused', bad: true }); return; }
    setToast({ text: what, bad: false });
  }, []);

  if (!paired) return <Pairing onPaired={() => { setPaired(true); setOffline(0); }} />;

  const s: RemoteSnapshot | null = answer?.state ?? null;
  const control = answer?.access === 'control';
  const standby = !!s?.standby;
  const canPress = control && !standby && offline < 3 && !!s;
  const pos = s ? positionNow(s, receivedAt, performance.now()) : 0;
  const sec = s ? sectionAt(s.sections, pos) : null;
  const prev = s ? neighbourSong(s, -1) : null;
  const next = s ? neighbourSong(s, 1) : null;
  const cueIdx = s ? cueAt(s.cues, pos) : -1;
  const tone = verdictTone(s?.showCheck?.verdict);

  return (
    <div className={`rm${s?.blackout ? ' blackout' : ''}`}>
      <header className="rm-top">
        <div className="rm-logo">STRUKTURE <span>REMOTE</span></div>
        <div className={`rm-dot ${offline >= 3 ? 'bad' : offline ? 'warn' : 'ok'}`} />
        <div className={`rm-chip ${control ? 'ctl' : ''}`}>{control ? 'CONTROL' : 'VIEW ONLY'}</div>
      </header>
      {offline >= 3 && <div className="rm-banner bad">StruKture is not answering — the WEB REMOTE is off, or this phone left the show network.</div>}
      {standby && <div className="rm-banner warn">This computer is STANDBY (BACKUP) — the LIVE computer runs the show; open its WEB REMOTE to press buttons.</div>}
      {s?.blackout && <div className="rm-banner bad">BLACKOUT — every output is held at zero.</div>}
      <section className="rm-chips">
        {s?.showCheck && <div className={`rm-chip ${tone}`}>SHOW · {s.showCheck.verdict ?? 'CHECKING…'}{s.showCheck.problems ? ` · ${s.showCheck.problems}` : ''}</div>}
        {s?.backup && <div className={`rm-chip ${s.backup.tone}`}>{s.backup.text}</div>}
        {s && s.tcIn.state !== 'none' && <div className={`rm-chip ${s.tcIn.state === 'locked' ? 'ok' : 'warn'}`}>TC {s.tcIn.tc}{s.tcIn.state === 'stopped' ? ' · STOPPED' : ''}</div>}
      </section>

      <section className="rm-now">
        <div className="rm-song">{s?.transport.songName || (s ? 'no song' : 'connecting…')}{s?.transport.loading ? ' · LOADING' : ''}</div>
        <div className="rm-clock">
          <span className={s?.transport.playing ? 'play' : ''}>{clock(pos)}</span>
          <small>/ {clock(s?.transport.durationSec ?? NaN, false)}</small>
        </div>
        {sec && (
          <div className="rm-sec">
            <div className="now">{sec.name}</div>
            <div className="bar"><i style={{ width: `${Math.round(sec.progress * 100)}%` }} /></div>
            <div className="next">{sec.next ? <>NEXT <b>{sec.next}</b> in <b>{clock(sec.nextIn ?? 0, false)}</b></> : 'last section'}</div>
          </div>
        )}
      </section>

      <section className="rm-transport">
        <button className={`rm-btn rm-play${s?.transport.playing ? ' on' : ''}`} disabled={!canPress} onClick={() => void run('transport', { action: 'play' }, 'PLAY')}>▶ PLAY</button>
        <button className="rm-btn rm-pause" disabled={!canPress} onClick={() => void run('transport', { action: 'pause' }, 'PAUSE')}>❚❚ PAUSE</button>
        <HoldButton label="■ STOP" ms={500} className="rm-stop" disabled={!canPress} onFire={() => void run('transport', { action: 'stop' }, 'STOP — back to 0:00')} />
      </section>
      <section className="rm-songs">
        <button className="rm-btn" disabled={!canPress || !prev} onClick={() => { if (prev) { if (armedSong === prev.id) { setArmedSong(null); void run('activate_song', { song: prev.id }, `SONG — ${prev.name}`); } else setArmedSong(prev.id); } }}>
          {prev && armedSong === prev.id ? 'TAP AGAIN' : '◀ PREV SONG'}<small>{prev?.name ?? '—'}</small>
        </button>
        <button className="rm-btn" disabled={!canPress || !next} onClick={() => { if (next) { if (armedSong === next.id) { setArmedSong(null); void run('activate_song', { song: next.id }, `SONG — ${next.name}`); } else setArmedSong(next.id); } }}>
          {next && armedSong === next.id ? 'TAP AGAIN' : 'NEXT SONG ▶'}<small>{next?.name ?? '—'}</small>
        </button>
      </section>
      <section className="rm-show">
        <HoldButton label={s?.blackout ? 'RELEASE BLACKOUT' : 'BLACKOUT'} ms={800} className={`rm-black${s?.blackout ? ' on' : ''}`} disabled={!canPress}
          onFire={() => void run('perform', { action: 'blackout', on: !s?.blackout }, s?.blackout ? 'BLACKOUT released' : 'BLACKOUT')} />
        <HoldButton label="PANIC" ms={1000} className="rm-panic" disabled={!canPress} onFire={() => void run('perform', { action: 'panic' }, 'PANIC — transport stopped, outputs zeroed')} />
      </section>

      <nav className="rm-tabs">
        {(['sections', 'cues', 'songs', 'decks'] as Tab[]).map((t) => (
          <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{t === 'songs' ? 'SET LIST' : t.toUpperCase()}</button>
        ))}
      </nav>
      <section className="rm-list">
        {tab === 'sections' && (s?.sections.length ? s.sections.map((x, i) => (
          <button key={i} className={`rm-row${sec?.index === i ? ' on' : ''}`} disabled={!canPress} onClick={() => void run('transport', { action: 'seek', t: x.start }, `→ ${x.name}`)}>
            <span className="t">{clock(x.start, false)}</span><span className="n">{x.name}</span><span className="d">{clock(x.end - x.start, false)}</span>
          </button>
        )) : <div className="rm-empty">No sections — the song is not analysed yet.</div>)}
        {tab === 'cues' && (s?.cues.length ? s.cues.map((c, i) => (
          <button key={c.id} className={`rm-row${cueIdx === i ? ' on' : ''}`} disabled={!canPress} onClick={() => void run('transport', { action: 'seek', t: c.t }, `→ ${c.name || 'cue'}`)}>
            <span className="t">{clock(c.t, false)}</span><span className="n">{c.name || '(cue)'}</span><span className="d">{c.dept}</span>
          </button>
        )) : <div className="rm-empty">No cues in this song.</div>)}
        {tab === 'songs' && (s?.songs.length ? s.songs.map((x, i) => (
          <button key={x.id} className={`rm-row${s.active === i ? ' on' : ''}${armedSong === x.id ? ' armed' : ''}`} disabled={!canPress || s.active === i}
            onClick={() => { if (armedSong === x.id) { setArmedSong(null); void run('activate_song', { song: x.id }, `SONG — ${x.name}`); } else setArmedSong(x.id); }}>
            <span className="t">{i + 1}</span><span className="n">{armedSong === x.id ? `TAP AGAIN — ${x.name}` : x.name}</span><span className="d">{x.filler ? 'FILLER' : <>{x.bpm ? `${Math.round(x.bpm)} BPM` : ''} {clock(x.durationSec, false)}</>}</span>
          </button>
        )) : <div className="rm-empty">The set list is empty.</div>)}
        {tab === 'decks' && (s?.decks.length ? s.decks.map((d) => (
          <div key={d.player} className={`rm-deck${d.onAir ? ' air' : ''}${d.following ? ' follow' : ''}`}>
            <div className="hd"><b>{d.label}</b>{d.playing ? ' ▶' : ' ❚❚'}{d.onAir ? ' · ON AIR' : ''}{d.master ? ' · MASTER' : ''}{d.following ? ' · FOLLOWED' : ''}<span>{d.bpm ? `${d.bpm} BPM` : ''}{d.pitch ? ` ${d.pitch > 0 ? '+' : ''}${d.pitch}%` : ''}</span></div>
            <div className="ti">{d.title || '(no track)'}{d.artist ? <small> — {d.artist}</small> : null}</div>
            <div className="ph">{d.phrase ? <><b>{d.phrase.toUpperCase()}</b> {d.phraseBar}/{d.phraseBars}</> : null}{d.bar ? ` · bar ${d.bar}.${d.beatInBar}` : ''}<span>{clock(d.positionSec, false)} / {clock(d.durationSec, false)}</span></div>
            {d.song && <div className="sg">set list: {d.song}</div>}
          </div>
        )) : <div className="rm-empty">No decks — DECK SYNC sees no player.</div>)}
      </section>
      <SourceFooter />
      {toast && <div className={`rm-toast${toast.bad ? ' bad' : ''}`}>{toast.text}</div>}
    </div>
  );
}
