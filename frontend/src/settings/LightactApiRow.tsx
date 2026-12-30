/**
 * LIGHTACT API — the line under a LightAct row in Settings › TRANSPORT: OSC or API, the way the row is driven; whether
 * StruKture is connected to the LightAct on this computer (and why not), its open project, how many songs have a timeline
 * there, and ▾ SONGS to confirm or pick one. On API a song's cue triggers are there too. All of it is kept with the show.
 */
import { useState } from 'react';
import { isNative } from '@/bridge/juce';
import { apiStatus, type ApiStatus, type SongMatch } from '@/engine/lightactApi';
import { chooseVia, fillerMatches, pickTimeline, retryLightactApi, rowIsHere, songMatches, useLightactApi } from '@/engine/lightactApiStore';
import { readTimecodes } from '@/engine/lightactTimecode';
import { timeDifference, timelineTime, useLightactTime } from '@/engine/lightactApiClock';
import { lockWords, ownTimeHelp, setSyncLock, useSyncLock, type LockPhase } from '@/engine/lightactSync';
import { now } from '@/engine/clock';
import { Readout } from '@/shell/Readout';
import { useApp } from '@/store/app';
import { fmt } from '@/time/smpte';
import { CueTriggers } from './LightactSongDetail';
import { LightactTimecode } from './LightactTimecode';
import { useSettings } from './settings';
import { sendsOverApi, type TransportApp } from './transportPresets';

const TONE: Record<ApiStatus['tone'], string> = { ok: '#3ddc84', wait: '#ffc94d', bad: '#ff6b6b', off: '#575d6d' };

const NOT_HERE = 'LightAct\'s API answers only on its own computer, and this row\'s host is another one. Run StruKture on the LightAct computer and set the host to 127.0.0.1.';

/** OSC or API: how this row drives LightAct. Never both. */
function Via({ app, here }: { app: TransportApp; here: boolean }) {
  const api = sendsOverApi(app), name = app.name.trim() || 'LightAct';
  return (
    <div className="seg la-api-via">
      <div className={api ? '' : 'on'} data-help-title="Drive over OSC"
        data-help={`Drive ${name} over OSC: play, pause, stop and the cue triggers go to the addresses under ▾ ADDRESSES. LightAct has no OSC address for a position, so a timeline plays on from where it stands.`}
        onClick={() => chooseVia(app.id, 'osc')}>OSC</div>
      <div className={api ? 'on' : ''} data-help-title="Drive over the API"
        data-help={`Drive ${name} over its API: play, pause, stop and every seek go to the song's own timeline, at the position StruKture is at. A cue trigger plays the LightAct section with its cue number. No OSC goes to ${name} then. If the connection is lost nothing is sent until it is back; StruKture never changes to OSC by itself.`}
        {...(!here && !api && { 'aria-disabled': true, 'data-help-disabled': NOT_HERE })}
        onClick={() => { chooseVia(app.id, 'api'); }}>API</div>
    </div>
  );
}

function matchWords(m: SongMatch, filler: boolean): string {
  const lost = m.lostPick ? `${m.lostPick}, picked before, is not in this project · ` : '';
  switch (m.how) {
    case 'pick': return 'picked by you';
    case 'binding': return `${lost}the timeline LIGHTACT BRIDGE writes this song to`;
    case 'name': return `${lost}${m.cut ? 'same name, as far as LightAct keeps it' : 'same name'}`;
    case 'several': return `${lost}${m.candidates.length} timelines of this name — pick one`;
    case 'confirm': return `${lost}${m.candidates.length === 1 ? `is it ${m.candidates[0].name}?` : `${m.candidates.length} timelines have part of this name — pick one`}`;
    default: return filler ? `${lost}no timeline of this name — nothing plays in LightAct for it` : `${lost}no timeline of this name — pick one, or name it like the song in LightAct`;
  }
}

/** `m` undefined: LightAct has no project open that a timeline could be picked in */
function SongRow({ app, songId, name, m, filler = false }: { app: TransportApp; songId: string; name: string; m?: SongMatch; filler?: boolean }) {
  const [cues, setCues] = useState(false);
  const n = app.songCues?.[songId]?.length ?? 0, shown = cues && sendsOverApi(app);
  return (
    <div>
      <div className="st-tapp-addr la-api-song">
        <div className="lbl" title={name} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</div>
        {m && <SongTimeline appId={app.id} name={name} m={m} filler={filler} />}
        {sendsOverApi(app) && !filler && <div className="st-act" data-help-title={shown ? 'Hide cue triggers' : 'Cue triggers'}
          data-help={shown ? `Fold ${name}'s cue triggers away.` : `${name}'s cue triggers: at each time the LightAct section with that cue number plays.`} onClick={() => setCues(!cues)}>{shown ? '▴ CUES' : `▾ CUES${n ? ` · ${n}` : ''}`}</div>}
      </div>
      {shown && <div className="st-tapp-sub la-cues"><CueTriggers app={app} songId={songId} api update={(patch) => useSettings.getState().updateTransportApp(app.id, patch)} /></div>}
    </div>
  );
}

function SongTimeline({ appId, name, m, filler }: { appId: string; name: string; m: SongMatch; filler: boolean }) {
  const timelines = useLightactApi((s) => s.timelines);
  const only = m.how === 'confirm' && m.candidates.length === 1 ? m.candidates[0] : null;
  return (
    <>
      <select className="st-select" value={m.how === 'pick' ? String(m.timeline!.id) : ''} data-help-title={`Timeline for ${name}`}
        data-help={`The LightAct timeline that is ${name}'s in this project. "by name" takes the timeline LIGHTACT BRIDGE writes the song to, else the only one named like the song. The pick is kept with the show, for this LightAct project only.`}
        onChange={(e) => pickTimeline(appId, m.songId, timelines.find((t) => String(t.id) === e.target.value) ?? null)}>
        <option value="">by name</option>
        {timelines.map((t) => <option key={t.id} value={t.id}>{`#${t.id} ${t.name}`}</option>)}
      </select>
      {only && <div className="st-act" data-help-title="Confirm timeline" data-help={`Take ${only.name} as ${name}'s timeline in this LightAct project.`} onClick={() => pickTimeline(appId, m.songId, only)}>CONFIRM</div>}
      {m.lostPick && <div className="st-act" data-help-title="Forget pick" data-help={`Forget ${m.lostPick}, the timeline picked for ${name} that is no longer in this LightAct project.`} onClick={() => pickTimeline(appId, m.songId, null)}>FORGET</div>}
      <div className="desc" style={m.timeline || (filler && m.how === 'none') ? undefined : { color: '#ffc94d' }}>{m.timeline && m.how !== 'pick' ? `#${m.timeline.id} ${m.timeline.name} · ` : ''}{matchWords(m, filler)}</div>
    </>
  );
}

const LOCK_TONE: Record<LockPhase, string> = { in: TONE.ok, starting: TONE.wait, out: TONE.wait, ended: TONE.off, still: TONE.wait, lost: TONE.bad, silent: TONE.bad };

/** STRUKTURE SYNC LOCK: the switch, and how it stands. */
function SyncLock({ app }: { app: TransportApp }) {
  const on = app.syncLock === true, state = useSyncLock((s) => s.rows[app.id]), name = app.name.trim() || 'LightAct';
  const words = app.chase ? 'not needed: TC CHASE is on, and the timecode holds LightAct' : on ? lockWords(app.id) : 'off';
  return (
    <div className="la-api-line la-api-lock">
      <div className={`mini-toggle${on ? ' on' : ''}`} role="switch" aria-checked={on} aria-label="STRUKTURE SYNC LOCK" data-help-title="STRUKTURE SYNC LOCK"
        data-help={`Keep ${name} in step with the song. It starts when the song is heard, not at the press, and four times a second its own time is held against the song's. When the two are more than 0.1 s apart, ${name} is moved to where the song is, once: that shows as a small jump in the picture, so smaller differences are left alone. With TEMPO away from 100 % ${name} cannot run as fast as the song, and is moved only when half a second apart.`}
        {...(app.chase && { 'aria-disabled': true, 'data-help-disabled': 'TC CHASE is on: the timecode holds LightAct to the frame, and StruKture sends it nothing.' })}
        onClick={() => { if (!app.chase) setSyncLock(app.id, !on); }}><div /></div>
      <div className="la-api-text" style={{ color: on && !app.chase && state ? LOCK_TONE[state.phase] : undefined }}>STRUKTURE SYNC LOCK · {words}</div>
    </div>
  );
}

/** LightAct's own time beside StruKture's, for the active song. */
function OwnTime({ app }: { app: TransportApp }) {
  const { song, timeline } = useLightactTime(app);
  const held = useSyncLock((s) => !!s.rows[app.id]);           // the lock says how far, by what is heard
  if (!song || !timeline) return null;
  return (
    <div className="la-api-time" data-help-title="LightAct's own time"
      data-help={`Where ${timeline.name} stands in LightAct by its own clock, where StruKture stands, and how far LightAct is from it. ${ownTimeHelp(app)}`}>
      {`${timeline.name} · LIGHTACT `}<Readout read={() => { const t = timelineTime(timeline.id); return t ? fmt(t.time) : '…'; }} />
      {!song.filler && <>{' · STRUKTURE '}<Readout read={() => fmt(now())} />{!held && <>{' · '}<Readout read={() => timeDifference(timeline.id, song.id)} /></>}</>}
    </div>
  );
}

export function LightactApiRow({ app }: { app: TransportApp }) {
  const link = useLightactApi();
  const songs = useApp((s) => s.songs);
  const [open, setOpen] = useState(false), [tc, setTc] = useState(false);
  if (link.state === 'off' && !isNative()) return null;       // a browser has no link
  const here = rowIsHere(app), api = sendsOverApi(app);
  const matches = here ? songMatches(app) : [], fillers = here && api ? fillerMatches(app) : [];
  const status = apiStatus(link, here, matches, api);
  const listed = here && link.state === 'connected' && !!link.project?.path && matches.length + fillers.length > 0;      // picks are kept per project file
  // with nothing to pick in, an API row's cue triggers can be typed all the same
  const list: { songId: string; m?: SongMatch; filler?: boolean }[] = listed ? [...matches.map((m) => ({ songId: m.songId, m })), ...fillers.map((m) => ({ songId: m.songId, m, filler: true }))]
    : api ? songs.filter((s) => !s.filler).map((s) => ({ songId: s.id })) : [];
  const nameOf = (id: string) => songs.find((s) => s.id === id)?.name ?? id;
  return (
    <div className="la-api">
      <div className="la-api-line">
        <Via app={app} here={here} />
        <div className="la-api-dot" style={{ background: TONE[status.tone] }} />
        <div className="la-api-text" data-help-title="LightAct API"
          data-help={api ? 'StruKture drives the LightAct on this computer through its API, by timeline: play, pause, stop and seek, and the cue triggers. It also reads the open project, its timelines and their sections. No OSC goes to this row.'
            : 'StruKture reads the LightAct on this computer through its API: the open project, its timelines and their sections. It only reads — play, stop and cues go to LightAct over OSC until this row is set to API.'}>LIGHTACT API · {api && app.chase ? 'TC CHASE is on: nothing is sent, the timecode drives LightAct · ' : ''}{status.text}</div>
        {here && link.state === 'down' && <div className="st-act" data-help-title="Try now" data-help="Connect to LightAct now instead of waiting for the next attempt." onClick={retryLightactApi}>TRY NOW</div>}
        {list.length > 0 && <div className="st-act" data-help-title={open ? 'Hide songs' : 'Songs and timelines'}
          data-help={open ? 'Fold the list of songs away.' : `List every song with its timeline in the open LightAct project, to confirm or pick one${api ? ', and its cue triggers' : ''}.`} onClick={() => setOpen(!open)}>{open ? '▴ SONGS' : '▾ SONGS'}</div>}
        {((listed && matches.length > 0) || tc) && <div className="st-act" data-help-title={tc ? 'Hide timecode' : 'Match timecode'}
          data-help={tc ? 'Fold the timecode of the songs away.' : 'Reads the Start TC of every song\'s timeline in the project LightAct has open and lists it beside the set list\'s TC offset, with one button to give LightAct the set list\'s timecode and one for the other way.'} onClick={() => { if (!tc) void readTimecodes(app); setTc(!tc); }}>{tc ? '▴ TIMECODE' : '▾ TIMECODE'}</div>}
      </div>
      {api && here && <SyncLock app={app} />}
      {here && link.state === 'connected' && <OwnTime app={app} />}
      {tc && here && <LightactTimecode app={app} />}
      {open && list.map((x) => <SongRow key={x.songId} app={app} name={nameOf(x.songId)} {...x} />)}
    </div>
  );
}
