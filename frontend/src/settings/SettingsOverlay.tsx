import { log } from '@/log/log';
import { useEffect, useReducer, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { SETTINGS_TABS, SETTINGS_TITLES, settingsRows, useSettings, type SettingsRow } from './settings';
import { lightactAddr, lightactTimeline, resolveSongAddress, sendsOverApi, songAddressToken, SONG_TOKEN, TRANSPORT_CMDS, TRANSPORT_PRESETS, type TransportApp, type TransportPreset } from './transportPresets';
import { useApp } from '@/store/app';
import { LightactApiRow } from './LightactApiRow';
import { LightactSongDetail } from './LightactSongDetail';
import { refreshDevices, useDevices } from './devices';
import { useMidi } from '@/engine/midi';
import { useRealtime } from '@/engine/realtime';
import { refreshStemEngine, useStemEngine } from '@/engine/stemEngine';
import { useAudioSlice } from '@/engine/plugins/audioslice';
import { useShotz } from '@/engine/plugins/shotz';
import { useAnalyzers } from '@/engine/analyzers';
import { refreshOwnPrograms, useOwnPrograms } from '@/engine/ownPrograms';
import { useMcp } from '@/engine/mcpStore';
import { refreshWebRemote, useWebRemote } from '@/engine/webRemote';
import { detectNetworks, useOscViewer } from '@/engine/oscViewerStore';
import { useTimecode } from '@/engine/timecode';
import { useTransport } from '@/engine/clock';
import { useLtcStatus } from '@/engine/ltcStatus';
import { useAudioOutput } from '@/engine/audioOutput';
import { useNativeLtc } from '@/engine/nativeLtc';
import { setSettingsFull, usePrefs } from '@/persist/prefs';
import { useUiScale } from '@/shell/uiScale';
import { useSkin } from '@/theme/skin';
import { hostProblem } from '@/engine/oscHost';
import { normalizeAllLevel, setDestAllLevel, setDestTiming, targetSlug, TIME_ADDRESS } from '@/engine/routing';
import { fillerCueAddress } from '@/engine/transportOut';
import { DEST_RATE_MAX, destRateHz, type OscDest } from './settings';
import { prefillUnrealNetwork, useUnreal } from '@/engine/unrealStore';
import { refreshUnrealInterfaces, useUnrealLink } from '@/engine/unrealLink';
import { prefillBlenderNetwork, useBlender } from '@/engine/blenderStore';
import { refreshBlenderInterfaces, useBlenderLink } from '@/engine/blenderLink';
import { refreshShotzInterfaces, useShotzLink } from '@/engine/shotzBridgeLink';
import { useShotzBridge } from '@/engine/shotzBridgeStore';
import { useBackup } from '@/engine/backupStore';
import { setBackupSettingsOpen } from '@/engine/backupNative';
import { standbySettingsHelp, STANDBY_LOCKED_TABS } from '@/engine/standbyPolicy';
import { useLiveHost, useStandby } from '@/shell/StandbyGuard';
import { refreshBackupInterfaces, useBackupSettingsUi, watchBackupOutcomes } from './backupSettings';

/** Under a destination / transport-app row while its host cannot be sent to yet. */
function HostWarning({ host }: { host: string }) {
  const problem = hostProblem(host);
  if (!problem) return null;
  return <div className="st-sub" style={{ color: '#ffc94d', margin: '-2px 0 6px 34px' }}>⚠ {problem}</div>;
}

/**
 * A Settings text field. Every keystroke goes to the row's setter, which may refuse it (a port or a universe count
 * out of range); while focused the field shows what is typed, so it can be cleared and retyped, and on blur it
 * shows the saved value again.
 */
export function TextField({ val, w, set, commit, help, label }: { val: string; w: string; set: (v: string) => void; commit?: 'blur'; help?: string; label?: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  const cancelled = useRef(false);
  // [0.43.0] a field with a hover of its own (Settings › BACKUP)
  const hover = help ? { 'data-help': help, 'data-help-title': label } : {};
  // commit 'blur' [0.41.0]: the setter runs once, on Enter or leaving the field (UNREAL BRIDGE's port and token); Escape drops it
  if (commit === 'blur') {
    return <input className="st-text" style={{ width: w }} value={draft ?? val} spellCheck={false} {...hover}
      onFocus={() => { cancelled.current = false; setDraft(val); }} onChange={(e) => setDraft(e.target.value)}
      onBlur={(e) => { const v = e.target.value; setDraft(null); if (!cancelled.current && v !== val) set(v); cancelled.current = false; }}
      onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') { cancelled.current = true; (e.target as HTMLInputElement).blur(); } }} />;
  }
  return <input className="st-text" style={{ width: w }} value={draft ?? val} spellCheck={false} {...hover}
    onFocus={() => setDraft(val)} onBlur={() => setDraft(null)} onChange={(e) => { setDraft(e.target.value); set(e.target.value); }} />;
}

function Toggle({ on, onClick, help, label }: { on: boolean; onClick: () => void; help?: string; label?: string }) {
  return <div className={`toggle${on ? ' on' : ''}`} data-help={help} data-help-title={label} onClick={onClick}><div /></div>;
}

/** a key, a typed character or a change inside a locked row: kept from it */
const keepOut = (e: { preventDefault(): void; stopPropagation(): void; key?: string }) => {
  if (e.key === 'Tab' || e.key === 'Escape') return;
  e.preventDefault();
  e.stopPropagation();
};

/**
 * A row's control shown but locked [0.43.0] (a STANDBY: the LIVE computer owns it; a row's own `disabled`): it still says
 * what it is, its hover says why it does nothing, and nothing inside it takes a click, a key or a change.
 */
function Locked({ why, title, help, children }: { why: string; title?: string; help?: string; children: ReactNode }) {
  return (
    <div className="st-locked" aria-disabled="true" data-help-title={title} data-help={help || why} data-help-disabled={why}
      onClickCapture={keepOut} onKeyDownCapture={keepOut} onBeforeInputCapture={keepOut} onChangeCapture={keepOut} onPointerDownCapture={keepOut}>
      <div className="st-locked-in" inert>{children}</div>
    </div>
  );
}

function TransportAppRow({ app }: { app: TransportApp }) {
  const store = useSettings();
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<string | null>(null); // the song whose LightAct timeline detail is open
  const songs = useApp((st) => st.songs);
  const preset = TRANSPORT_PRESETS[app.preset] || TRANSPORT_PRESETS.custom;
  const appName = app.name.trim() || 'this app';
  const isLa = app.preset === 'lightact';
  // LIGHTACT API: the row sends no OSC then, so its addresses are out of the way — kept for the day it is set back to OSC
  const api = sendsOverApi(app);
  // FILLER slots [0.58.0]: the per-song list leaves the fillers out — each has its row under FILLER CUES
  const hasFillers = songs.some((sg) => sg.filler);
  const fillersApart = hasFillers ? ' The fillers are not in that list: FILLER CUES below sets what each one gets.' : '';
  const perSongHelp = (isLa
    ? (app.perSong ? 'Point play / pause / stop back at LightAct timeline 1 for every song, replacing the per-song timeline addresses.' : `Rewrite play / pause / stop to /la/playctrl/timeline/${SONG_TOKEN}/…, so each set-list song drives the timeline named after it, or the value typed for it below.`)
    : app.preset === 'notch'
      ? (app.perSong ? 'Hide the per-song list. Layer indexes already typed are kept and still go out.' : 'List every set-list song to type its Notch layer index — /notch/transport/layer goes out when the song becomes active and before play.')
      : (app.perSong ? `Hide the per-song list. ${SONG_TOKEN} in an address still takes the values already typed, or the song’s name.` : `List every set-list song with a value: ${SONG_TOKEN} in an address becomes the active song’s value, or its name as an address token.`)) + (app.perSong ? '' : fillersApart);
  return (
    <div className={`st-tapp${app.on ? ' on' : ''}`}>
      <div className="st-dest">
        <Toggle on={app.on} onClick={() => store.updateTransportApp(app.id, { on: !app.on })} label={`${appName} transport on / off`}
          help={app.on
            ? api ? `Stop driving ${appName} over its API — play, pause, stop, seek and cue triggers.` : `Stop sending ${appName} transport messages — play, pause, stop, seek, song name, tempo and cue triggers.`
            : api ? `Drive ${appName} over its API: play, pause, stop and seek of each song's timeline, and its cue triggers.${app.chase ? ' TC CHASE is on, so nothing goes out until it is off.' : ''}`
            : `Send ${appName} play, pause, stop and seek as OSC on the addresses under ▾ ADDRESSES, plus song name, tempo and cue triggers where set.${app.chase ? ' TC CHASE is on, so nothing goes out until it is off.' : ''}`} />
        <input className="name" value={app.name} spellCheck={false} onChange={(e) => store.updateTransportApp(app.id, { name: e.target.value })} />
        <select className="st-select" value={app.preset} onChange={(e) => store.setTransportPreset(app.id, e.target.value as TransportPreset)} title="address preset">
          {(Object.keys(TRANSPORT_PRESETS) as TransportPreset[]).map((p) => <option key={p} value={p}>{TRANSPORT_PRESETS[p].name}</option>)}
        </select>
        <input className="host" value={app.host} spellCheck={false} onChange={(e) => store.updateTransportApp(app.id, { host: e.target.value })} />
        <input className="port" value={app.port} spellCheck={false} onChange={(e) => store.updateTransportApp(app.id, { port: e.target.value })} />
        <div className="st-act" data-help-title={api ? (open ? 'Hide options' : 'Show options') : open ? 'Hide addresses' : 'Show addresses'}
          data-help={api ? (open ? `Fold ${appName}’s options away.` : `Show ${appName}’s options: TC CHASE. Its OSC addresses are not used while it is driven over its API.`) : open ? `Fold ${appName}’s address settings away.` : `Show ${appName}’s settings — PER-SONG, TC CHASE, ${hasFillers ? 'FILLER CUES (what it gets when each filler starts), ' : ''}the OSC address for each transport command and STREAM POSITION${isLa ? ', and with PER-SONG on each song’s LightAct ▾ TIMELINE' : ''}.`}
          onClick={() => setOpen(!open)}>{open ? '▴' : '▾'} {api ? 'OPTIONS' : 'ADDRESSES'}{app.chase ? ' · TC CHASE' : ''}</div>
        <div className="del" data-help-title="Remove transport app" data-help={`Remove ${appName} from TRANSPORT, with its addresses and per-song values. It gets no more transport messages.`} onClick={() => store.removeTransportApp(app.id)}>✕</div>
      </div>
      <HostWarning host={app.host} />
      {isLa && app.on && <LightactApiRow app={app} />}
      {open && (
        <div className="st-tapp-addrs">
          <div className="st-note">{api ? `${appName} is driven over its API: every song plays its own timeline (▾ SONGS), and so does a filler that has one. A song's cue triggers are there too. The OSC addresses, per-song values and filler cues typed for this row are kept, and used again when it is set to OSC.` : preset.note}</div>
          {!api && <div className="st-tapp-addr">
            <div className="lbl">PER-SONG</div>
            <Toggle on={!!app.perSong} onClick={() => store.setTransportPerSong(app.id, !app.perSong)} label="PER-SONG" help={perSongHelp} />
            <div className="desc">{app.preset === 'lightact' ? 'every set-list song drives its own LightAct timeline: the address takes the song\'s name (Bend and Break → /la/playctrl/timeline/bendandbreak/play) unless you type a value below; play / pause / stop go to the active song\'s' : app.preset === 'notch' ? 'every set-list song selects its Notch layer: type the layer index (from 0) below — /notch/transport/layer goes out when the song becomes active and before play' : `put ${SONG_TOKEN} in an address and each song\'s name (as an address token) or the value typed below replaces it`}</div>
          </div>}
          <div className="st-tapp-addr">
            <div className="lbl">TC CHASE</div>
            <Toggle on={!!app.chase} onClick={() => store.updateTransportApp(app.id, { chase: !app.chase })} label="TC CHASE"
              help={app.chase ? `Let transport messages and cue triggers go to ${appName} again.` : `Mute every transport message and cue trigger to ${appName} while it chases timecode — the clock drives it. A play or cue reaching a chasing LightAct timeline makes it ignore TC.`} />
            <div className="desc">{app.chase
              ? 'this app follows timecode (ENG 1 Art-Net / MTC out, or the house LTC): every transport message to it is muted — a play, pause or cue during chase puts LightAct into Ignoring TC'
              : 'switch on while the app chases timecode: no play / pause / stop / seek go out to it, the clock owns it'}</div>
          </div>
          {!api && <>
          {app.perSong && songs.filter((sg) => !sg.filler).map((sg) => {
            const v = app.songValues?.[sg.id] ?? '';
            const token = songAddressToken(sg.name);
            const play = resolveSongAddress(app.addr?.play || '', app, sg.id, token);
            const la = app.preset === 'lightact';
            const notch = app.preset === 'notch';
            const showDetail = la && detail === sg.id;
            const nCues = app.songCues?.[sg.id]?.length || 0;
            return (
              <div key={sg.id}>
                <div className="st-tapp-addr">
                  <div className="lbl" title={sg.name} style={{ width: 120, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{sg.name}</div>
                  <input className="st-text" style={{ width: 120, flex: 'none' }} value={v} placeholder={notch ? 'layer 0…' : token || (la ? 'timeline' : 'value')} spellCheck={false}
                    title={la ? `the timeline segment: this song's name as an address token (${token || '—'}) unless you type one` : notch ? 'this song\'s Notch layer index, from 0 (Layer switching over OSC is ignored while Keyboard Transport is on in the Standalone)' : `replaces ${SONG_TOKEN}: the song's name token (${token || '—'}) unless you type one`}
                    onChange={(e) => store.updateTransportApp(app.id, { songValues: { ...(app.songValues || {}), [sg.id]: e.target.value } })} />
                  <div className="desc">{notch ? (/^\d+$/.test(v.trim()) ? `/notch/transport/layer ${v.trim()}` : 'no layer index — no layer message, Notch stays on its current layer') : play || (v ? `no ${SONG_TOKEN} in the addresses` : 'not sent until a value is set')}</div>
                  {la && <div className="st-act" title="this song's timeline: the action table and cue triggers, as in LightAct's Control by OSC window" onClick={() => setDetail(showDetail ? null : sg.id)}>{showDetail ? '▴ TIMELINE' : `▾ TIMELINE${nCues ? ` · ${nCues} CUE${nCues === 1 ? '' : 'S'}` : ''}`}</div>}
                </div>
                {showDetail && <LightactSongDetail app={app} songId={sg.id} timeline={v.trim() || token} update={(patch) => store.updateTransportApp(app.id, patch)} />}
              </div>
            );
          })}
          {app.perSong && !songs.some((sg) => !sg.filler) && <div className="st-note">add songs to the set list to give each one a target</div>}
          {/* FILLER slots [0.58.0]: what this app gets when each filler starts */}
          {hasFillers && (
            <div className="st-tapp-addr">
              <div className="lbl">FILLER CUES</div>
              <div className="desc">what {appName} gets when a filler starts — the address typed for it, else {!app.perSong ? 'nothing' : app.preset === 'notch' ? 'the layer typed for the filler, then its play' : `its PER-SONG ${SONG_TOKEN} address with the filler's value or name`}; when the filler ends, a typed …/play address sends its …/stop{app.perSong && app.preset !== 'notch' ? `; with nothing typed, its PER-SONG ${SONG_TOKEN} stop address with the filler's value or name` : ''}{app.chase ? '. TC CHASE mutes the PER-SONG ones, not an address typed for a filler' : ''}</div>
            </div>
          )}
          {songs.filter((sg) => sg.filler).map((f) => {
            const typed = app.songAddr?.[f.id]?.play;
            const def = fillerCueAddress({ ...app, songAddr: undefined }, f.id, 'play', songAddressToken(f.name));
            const now = fillerCueAddress(app, f.id, 'play', songAddressToken(f.name));
            const setTyped = (v: string | null) => {
              const own = { ...(app.songAddr?.[f.id] ?? {}) };
              if (v === null) delete own.play; else own.play = v;
              const songAddr = { ...(app.songAddr ?? {}) };
              if (Object.keys(own).length) songAddr[f.id] = own; else delete songAddr[f.id];
              store.updateTransportApp(app.id, { songAddr });
            };
            return (
              <div key={f.id} className="st-tapp-addr">
                <div className="lbl" title={f.name} style={{ width: 120, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.name}</div>
                {app.preset === 'notch' && (
                  <input className="st-text" style={{ width: 70, flex: 'none' }} value={app.songValues?.[f.id] ?? ''} placeholder="layer 0…" spellCheck={false} data-help-title="Notch layer"
                    data-help={`${f.name}'s Notch layer index, from 0: with PER-SONG on, /notch/transport/layer goes out with it right before the play when ${f.name} starts.${app.perSong ? '' : ` PER-SONG is off for ${appName}, so nothing goes out for it — switch PER-SONG on above.`}`}
                    onChange={(e) => store.updateTransportApp(app.id, { songValues: { ...(app.songValues || {}), [f.id]: e.target.value } })} />
                )}
                <input className="st-text" value={typed ?? ''} placeholder={typed === '' ? '— not sent —' : def || '— not sent —'} spellCheck={false} data-help-title={`Cue for ${f.name}`}
                  data-help={typed !== undefined
                    ? `${typed.trim() ? `Typed for ${f.name}: ${appName} gets this address when it starts — with TC CHASE on too` : `Emptied for ${f.name}: ${appName} gets nothing when it starts — an emptied field sends nothing, it does not bring the default back`}. ↺ forgets what is typed, and ${appName} then gets ${def ? `the PER-SONG default, ${def}` : 'nothing'}.`
                    : def ? `Empty: ${appName} gets its PER-SONG default, ${def}${app.chase ? ' — muted while TC CHASE is on' : ''}. Type an address to send that one instead.`
                      : `Nothing goes to ${appName} when ${f.name} starts: type the address it should get (a Resolume column: /composition/columns/3/connect).`}
                  onChange={(e) => setTyped(e.target.value)} />
                {typed !== undefined && <div className="st-act" data-help-title="Default cue" data-help={`Forget the address typed for ${f.name}: ${def ? `${appName} gets ${def} (PER-SONG)` : `${appName} gets nothing`}.`} onClick={() => setTyped(null)}>↺</div>}
                <div className="desc">{now ? `→ ${now}${app.chase && typed === undefined ? ' (muted: TC CHASE)' : ''}` : 'not sent'}</div>
              </div>
            );
          })}
          {app.preset === 'lightact' && !app.perSong && (
            <div className="st-tapp-addr">
              <div className="lbl">TIMELINE</div>
              <input className="st-text" style={{ width: 64, flex: 'none' }} value={lightactTimeline(app.addr) ?? ''} placeholder="custom" spellCheck={false}
                title="the timeline number LightAct shows in its Address column"
                onChange={(e) => store.updateTransportApp(app.id, { addr: lightactAddr(e.target.value) })} />
              <div className="desc">{lightactTimeline(app.addr) == null ? 'addresses edited by hand — type a number to rebuild play / pause / stop' : 'rewrites play / pause / stop below for this timeline'}</div>
            </div>
          )}
          {TRANSPORT_CMDS.map(([cmd, label]) => (
            <div key={cmd} className="st-tapp-addr">
              <div className="lbl">{label}</div>
              <input className="st-text" value={app.addr?.[cmd] ?? ''} placeholder="— not sent —" spellCheck={false}
                onChange={(e) => store.updateTransportApp(app.id, { addr: { ...app.addr, [cmd]: e.target.value } })} />
            </div>
          ))}
          {app.preset === 'notch' && (
            <div className="st-tapp-addr">
              <div className="lbl">OSC BOOLEANS</div>
              <Toggle on={app.bools === 'osc'} onClick={() => store.updateTransportApp(app.id, { bools: app.bools === 'osc' ? 'int' : 'osc' })} label="OSC BOOLEANS"
                help={app.bools === 'osc' ? 'Send play / pause / reset with the integer 1 again — the way TouchDesigner drives Notch.' : 'Send play / pause / reset with the OSC true type tag instead of the integer 1, for a Notch that does not react to 1.'} />
              <div className="desc">{app.bools === 'osc' ? 'play / pause / reset carry the OSC true type tag — switch off if Notch does not react' : 'play / pause / reset carry 1 (how TouchDesigner drives Notch) — switch on to send the OSC true type tag instead'}</div>
            </div>
          )}
          <div className="st-tapp-addr">
            <div className="lbl">STREAM POSITION</div>
            <Toggle on={!!app.streamTime} onClick={() => store.updateTransportApp(app.id, { streamTime: !app.streamTime })} label="STREAM POSITION"
              help={app.streamTime ? `Stop streaming the song position to ${appName}.` : `While playing, send the song position in seconds to the TIME address every ${store.set.oscMs} ms. Nothing goes out while TIME is empty.`} />
            <div className="desc">send TIME every {store.set.oscMs} ms while playing</div>
          </div>
          </>}
        </div>
      )}
    </div>
  );
}

/**
 * A destination's second line [0.31.0]: ALL LEVEL — the level every-song routes to it get, so their addresses are as deep
 * as a song's; RATE — its own sends a second; TIME — each send a bundle that starts with the playhead stamp.
 */
function DestOptions({ index, dest }: { index: number; dest: OscDest }) {
  const oscMs = useSettings((s) => s.set.oscMs) || 66;
  const savedRate = destRateHz(dest) ? String(destRateHz(dest)) : '';
  const [rate, setRate] = useState(savedRate);
  useEffect(() => { setRate(savedRate); }, [savedRate]);
  const rateOk = (v: string) => v.trim() === '' || (Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= DEST_RATE_MAX);
  const commitRate = () => {
    if (!rateOk(rate)) { setRate(savedRate); return; }
    const hz = rate.trim() === '' ? 0 : Number(rate);
    if ((hz > 0 ? Math.min(DEST_RATE_MAX, Math.max(1, hz)) : 0) === destRateHz(dest)) return;
    try { setDestTiming(index, { rateHz: hz }); } catch (e) { log('warn', 'settings', (e as Error).message); setRate(savedRate); }
  };
  const name = dest.name.trim() || 'this destination';
  const saved = dest.allLevel ?? '';
  const [text, setText] = useState(saved);
  const [bad, setBad] = useState(false);
  useEffect(() => { setText(saved); setBad(false); }, [saved]);
  const slug = targetSlug(dest.name);
  const commit = () => {
    if (normalizeAllLevel(text) === null) { setBad(true); return; }
    setBad(false);
    try { setDestAllLevel(index, text); } catch (e) { setBad(true); log('warn', 'settings', (e as Error).message); }
  };
  const level = normalizeAllLevel(text) ?? '';
  return (
    <div className="st-dest-opts">
      <span className="lbl">ALL LEVEL</span>
      <input className={`lvl${bad ? ' bad' : ''}`} value={text} spellCheck={false} placeholder="none" maxLength={34}
        data-help-title="ALL LEVEL"
        data-help={`The address level an every-song (ALL) route to ${dest.name.trim() || 'this destination'} gets where a song route has its song — so both are three levels deep and a receiver that strips three reads both. Empty keeps /strukture/${slug}/<source>. Setting it moves the automatic addresses of the ALL routes to this destination (typed addresses stay); Enter or leaving the field applies it.`}
        onChange={(e) => { setText(e.target.value); setBad(normalizeAllLevel(e.target.value) === null); }}
        onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') { setText(saved); setBad(false); } }} />
      <span className="hint">{bad ? 'one level: letters, digits, _ or -' : `ALL routes → /strukture/${slug}${level ? `/${level}` : ''}/<source>`}</span>
      <span className="lbl">RATE</span>
      <input className={`hz${rateOk(rate) ? '' : ' bad'}`} value={rate} spellCheck={false} inputMode="decimal" placeholder={`${Math.round(1000 / oscMs)}`} maxLength={5}
        data-help-title="Rate"
        data-help={`How many times a second ROUTING sends to ${name}, 1–${DEST_RATE_MAX} Hz, on a timer of its own (not the screen's frame) — for a receiver that wants every frame. Empty follows the Send interval below (${oscMs} ms ≈ ${Math.round(1000 / oscMs)} Hz). Enter or leaving the field applies it.`}
        onChange={(e) => setRate(e.target.value)} onBlur={commitRate}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setRate(savedRate); }} />
      <span className="unit">Hz</span>
      <span className={`st-chip${dest.timestamp ? ' on' : ''}`} role="switch" aria-checked={!!dest.timestamp}
        data-help-title="TIME"
        data-help={`${dest.timestamp ? 'On' : 'Off'}: ${dest.timestamp ? 'each' : 'switch on to make each'} send to ${name} one OSC bundle that starts with ${TIME_ADDRESS} — t (the song second the values in it belong to), beat (the keyframe-lane beat), bar, playing, a tick counter and heard (the song second the speakers play right now) — so the receiver knows what song time every value is for, and how far the sound trails it.`}
        onClick={() => setDestTiming(index, { timestamp: !dest.timestamp })}>TIME</span>
    </div>
  );
}

/** One Settings row. The TIMECODE panel's tiles show Settings › TIMECODE's own rows with it [0.59.0]: one control, two doors. */
export function Row({ r }: { r: SettingsRow }) {
  const store = useSettings();
  if (r.kind === 'head') return <div className="st-head">{r.label}</div>;
  if (r.kind === 'note') return <div className="st-note">{r.label}</div>;
  // [0.43.0] a destination or a transport app the LIVE computer owns: shown whole, locked
  if ((r.kind === 'tapp' || r.kind === 'dest') && r.disabled) {
    const name = r.kind === 'tapp' ? r.app.name.trim() || 'this app' : r.dest.name.trim() || 'this destination';
    return <Locked why={r.disabled} title={name}><Row r={{ ...r, disabled: undefined }} /></Locked>;
  }
  if (r.kind === 'tapp') return <TransportAppRow app={r.app} />;
  if (r.kind === 'dest') {
    const d = r.dest;
    const destName = d.name.trim() || 'this destination';
    return (
      <>
        <div className="st-dest">
          <Toggle on={d.on} onClick={() => store.updateDest(r.index, { on: !d.on })} label={`${destName} on / off`}
            help={d.on
              ? `Stop sending OSC to ${destName}. ROUTING rows aimed at it then go to the first enabled destination, shown amber on the row.`
              : `Let ROUTING send OSC to ${destName} on port ${d.port || '?'}. Rows whose target names it go here.`} />
          <input className="name" value={d.name} spellCheck={false} onChange={(e) => store.updateDest(r.index, { name: e.target.value })} />
          <input className="host" value={d.host} spellCheck={false} onChange={(e) => store.updateDest(r.index, { host: e.target.value })} />
          <input className="port" value={d.port} spellCheck={false} onChange={(e) => store.updateDest(r.index, { port: e.target.value })} />
          <div className="del" data-help-title="Remove destination" data-help={`Remove ${destName} from the OSC destinations. ROUTING rows aimed at it then go to the first enabled destination.`} onClick={() => store.removeDest(r.index)}>✕</div>
        </div>
        <DestOptions index={r.index} dest={d} />
        <HostWarning host={d.host} />
      </>
    );
  }
  if (r.kind === 'action') {
    // [0.43.0] `disabled`: shown, its hover says why; `keys`: Enter / Space press it (TAKE OVER); `line`: a grey line under it
    const press = r.disabled ? undefined : r.act;
    const button = (
      <div className="st-action">
        <div className={r.disabled ? 'off' : undefined} data-help={r.help} data-help-title={r.helpTitle} aria-disabled={r.disabled ? true : undefined} data-help-disabled={r.disabled || undefined}
          {...(r.keys ? { role: 'button', tabIndex: 0, onKeyDown: (e: ReactKeyboardEvent) => { if (press && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); press(); } } } : {})}
          onClick={press}>{r.label}</div>
      </div>
    );
    return r.line ? <>{button}<div className="st-action-line">{r.line}</div></> : button;
  }
  if (r.kind === 'progress') {
    const pct = Math.round(Math.max(0, Math.min(1, r.pct)) * 100);
    return (
      <div className="st-progress">
        <div className="st-prog-hd"><span className="st-prog-lbl">{r.label}</span><span className="st-prog-txt">{r.text}</span></div>
        <div className="st-prog-bar"><div style={{ width: `${pct}%` }} /></div>
        {r.desc ? <div className="st-prog-desc" title={r.desc}>{r.desc}</div> : null}
      </div>
    );
  }
  if (r.kind === 'code') {
    return (
      <div className="st-code">
        <div className="st-code-head"><span className="st-code-label">{r.label}</span>{r.desc && <span className="st-code-desc">{r.desc}</span>}
          <div className="cbtn" data-help={`Copy ${r.label} to the clipboard.`} onClick={() => {
            // copyText: what is shown may be masked (the UNREAL BRIDGE token [0.41.0]); the LOG line never carries the text
            const p = navigator.clipboard?.writeText(r.copyText ?? r.text);
            if (!p) { log('warn', 'settings', 'clipboard unavailable — select the text and copy it'); return; }
            void p.then(() => { log('info', 'settings', `${r.label} copied to the clipboard`); r.onCopy?.(); }).catch(() => log('warn', 'settings', 'clipboard unavailable — select the text and copy it'));
          }}>COPY</div></div>
        <pre className="st-code-pre">{r.text}</pre>
      </div>
    );
  }
  const desc = 'desc' in r ? r.desc : undefined;
  const badge = 'badge' in r ? r.badge : undefined;
  // [0.43.0] the hover, when the row has one apart from its line (Settings › BACKUP)
  const help = r.kind !== 'status' && 'help' in r ? r.help : undefined;
  const control = (
    <>
      {r.kind === 'seg' && (
        <div className="seg">{r.opts.map((o) => <div key={o.v} className={r.val === o.v ? 'on' : ''} data-help-title={`${r.label}: ${o.name}`} data-help={help || desc || `Set ${r.label} to ${o.name}.`} onClick={() => r.set(o.v)}>{o.name}</div>)}</div>
      )}
      {r.kind === 'select' && (
        <select className="st-select" value={r.val} onChange={(e) => r.set(e.target.value)} data-help={help} data-help-title={help ? r.label : undefined}>
          {r.opts.map((o) => <option key={o.v} value={o.v} disabled={o.disabled}>{o.name}</option>)}
        </select>
      )}
      {r.kind === 'toggle' && <Toggle on={r.val} onClick={r.set} label={r.label} help={help || desc || `Turn ${r.label} on or off.`} />}
      {r.kind === 'slider' && (
        <>
          <input className="st-slider" type="range" min={r.min} max={r.max} step={r.step} value={r.val} onChange={(e) => r.set(Number(e.target.value))} />
          <div className="st-sliderval">{r.valText}</div>
        </>
      )}
      {r.kind === 'text' && <TextField val={r.val} w={r.w} set={r.set} commit={r.commit} help={help} label={r.label} />}
      {r.kind === 'path' && (
        <>
          <div className="st-path">{r.val}</div>
          <div className="st-act" data-help-title={r.actName} data-help={r.help || desc || `Choose ${r.label}.`} onClick={r.act}>{r.actName}</div>
        </>
      )}
    </>
  );
  const locked = r.kind !== 'status' && 'disabled' in r ? r.disabled : undefined;
  return (
    <div className="st-row">
      <div className="lblcol">
        <div className="lblrow">
          <div className="lbl">{r.label}</div>
          {badge && <div className="badge">{badge}</div>}
        </div>
        {desc && <div className="desc">{desc}</div>}
      </div>
      {locked ? <Locked why={locked} title={r.label} help={help || desc}>{control}</Locked> : control}
      {r.kind === 'status' && <div className="st-status" style={{ color: r.fg }} data-help={r.help} data-help-title={r.help ? r.label : undefined}>{r.val}</div>}
    </div>
  );
}

export function SettingsOverlay() {
  const open = useApp((s) => s.settingsOpen);
  useMcp((s) => s.rev);
  useOscViewer((s) => s.rev);
  usePrefs((s) => s.rev);
  // Settings › UNREAL BRIDGE [0.41.0]: the token row, NEW TOKEN's confirm and the status lines follow the store and the host
  useUnreal((s) => s.rev);
  useUnrealLink((s) => s.rev);
  // Settings › BLENDER BRIDGE [0.72.0]: the same
  useBlender((s) => s.rev);
  useBlenderLink((s) => s.rev);
  const shownUntil = Math.max(useUnreal((s) => Math.max(s.tokenShownUntil, s.tokenConfirmUntil)), useBlender((s) => Math.max(s.tokenShownUntil, s.tokenConfirmUntil)));
  const [, tick] = useReducer((n: number) => n + 1, 0);
  const tab = useApp((s) => s.stTab);
  const setTab = useApp((s) => s.setSettingsTab);
  const openSettings = useApp((s) => s.openSettings);
  const store = useSettings();
  useDevices((s) => s.rev);
  useMidi((s) => s.rev);
  useRealtime((s) => s.rev);
  useStemEngine((s) => s.rev);
  // rows that read the timecode engines (Auto-play toggle) and the LTC status line re-render with them
  useTimecode((s) => s.rev);
  useLtcStatus((s) => s.rev);
  useAudioOutput((s) => s.rev);
  useNativeLtc((s) => s.rev);
  // TIMECODE OUT: the LTC line reads the transport (generating while playing, holding while stopped)
  useTransport((s) => s.playing);
  // Settings › PLUGINS rows read the AudioSlice status and the plugin lane list
  useAudioSlice((s) => s.rev);
  useAnalyzers((s) => s.rev);
  // [0.52.0] the SHOTZ plugin's status row: LISTENING, live, the red refusal
  useShotz((s) => (open && tab === 'plugins' ? s.rev : 0));
  // YOUR PROGRAMS: the Plugins folder is read when the tab opens, and again when the window comes back from Explorer
  useOwnPrograms((s) => (open && tab === 'plugins' ? s.items : null));
  useEffect(() => {
    if (!open || tab !== 'plugins') return;
    const look = () => { void refreshOwnPrograms(); };
    look();
    window.addEventListener('focus', look);
    return () => window.removeEventListener('focus', look);
  }, [open, tab]);
  useUiScale((s) => s.pct);
  useSkin((s) => s.skin);
  const full = usePrefs((s) => s.settingsFull);
  // BACKUP [0.43.0]: a STANDBY locks the rows the LIVE computer owns; Settings › BACKUP follows the host (its status every
  // 250 ms while the tab shows), the adapters, the token shown and the confirm windows
  const standby = useStandby();
  const liveHost = useLiveHost();
  useBackup((s) => (open && tab === 'backup' ? s.rev : 0));
  useBackupSettingsUi((s) => s.rev);
  // WEB REMOTE [0.44.0]: the status (PIN, phones) and the adapters; a tick a second for SHOW PIN and FORGET PHONES' confirm
  useWebRemote((s) => s.rev);
  // SHOTZ BRIDGE [0.51.0]: the host's status and the adapters; a tick a second for the token shown and NEW TOKEN's confirm
  useShotzLink((s) => (open && tab === 'shotz' ? s.rev : 0));
  useShotzBridge((s) => s.rev);
  useEffect(() => {
    if (!open || tab !== 'shotz') return;
    void refreshShotzInterfaces().catch(() => undefined);
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [open, tab]);
  useEffect(() => {
    if (!open || tab !== 'remote') return;
    void refreshWebRemote();
    void detectNetworks();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [open, tab]);
  useEffect(() => watchBackupOutcomes(), []);
  useEffect(() => {
    if (!open || tab !== 'backup') return;
    setBackupSettingsOpen(true);
    void refreshBackupInterfaces();
    const t = setInterval(tick, 1000);
    return () => { clearInterval(t); setBackupSettingsOpen(false); };
  }, [open, tab]);
  useEffect(() => {
    if (open) { void refreshDevices(); void refreshStemEngine(); }
    // UNREAL BRIDGE: the adapters listed again, and the show network suggested when none is picked
    if (open && tab === 'unreal') { void refreshUnrealInterfaces().then((l) => prefillUnrealNetwork(l)).catch(() => undefined); }
    if (open && tab === 'blender') { void refreshBlenderInterfaces().then((l) => prefillBlenderNetwork(l)).catch(() => undefined); }
  }, [open, tab]);
  // the shown token hides again and NEW TOKEN's confirm runs out: a re-render a second while either is on
  useEffect(() => {
    if (!open || shownUntil <= Date.now()) return;
    const t = setInterval(() => { tick(); if (Date.now() >= shownUntil) clearInterval(t); }, 1000);
    return () => clearInterval(t);
  }, [open, shownUntil]);
  if (!open) return null;
  const [title, sub] = SETTINGS_TITLES[tab];
  // a STANDBY: every control of the project's tabs is the LIVE computer's — shown, locked, but for THIS COMPUTER's rows
  const lockedTab = standby && STANDBY_LOCKED_TABS.includes(tab);
  const lockHelp = standbySettingsHelp(liveHost);
  const rows = settingsRows(tab, store).map((r) => (lockedTab && r.kind !== 'head' && r.kind !== 'note' && r.kind !== 'status' && r.kind !== 'code' && r.kind !== 'progress' && !r.machine && !r.disabled ? { ...r, disabled: lockHelp } : r) as SettingsRow);
  return (
    <div className="st-scrim" onClick={() => openSettings(false)}>
      <div className={`st-modal${full ? ' full' : ''}`} onClick={(e) => e.stopPropagation()}>
        <div className="st-hd" onDoubleClick={() => setSettingsFull(!full)} title="double-click: full screen on / off">
          <div className="t">SETTINGS</div>
          <div className="c">{tab === 'backup' || tab === 'remote' || tab === 'shotz' ? 'These settings belong to this computer, not the project' : 'stored per-project (.struk) · applied live'}</div>
          <div style={{ flex: 1 }} />
          <div className="x" data-help-title={full ? 'Restore settings size' : 'Maximise settings'} data-help={full ? 'Return Settings to a smaller dialog.' : 'Fill the window with Settings. This size is remembered on this computer.'} title={full ? 'back to the dialog size' : 'fill the window (remembered on this device)'} onClick={() => setSettingsFull(!full)}>{full ? '⧉' : '⛶'}</div>
          <div className="x" onClick={() => openSettings(false)}>✕</div>
        </div>
        <div className="st-body">
          <div className="st-rail">
            {SETTINGS_TABS.map(([v, name]) => (
              <div key={v} className={`st-tab${tab === v ? ' active' : ''}`} onClick={() => setTab(v)}>{name}</div>
            ))}
            <div style={{ flex: 1 }} />
            <div className={`st-reset${standby ? ' off' : ''}`} data-help="Put every setting stored in this project — audio, OSC destinations, Art-Net, transport apps, timecode, MIDI, models — back to its default at once, with no confirmation. It is saved with the project; settings kept on this computer stay."
              aria-disabled={standby ? true : undefined} data-help-disabled={standby ? lockHelp : undefined} onClick={standby ? undefined : () => store.reset()}>RESET DEFAULTS</div>
          </div>
          <div className="st-content">
            <div className="st-title">{title}</div>
            <div className="st-sub">{sub}</div>
            {rows.map((r, i) => <Row key={i} r={r} />)}
          </div>
        </div>
      </div>
    </div>
  );
}
