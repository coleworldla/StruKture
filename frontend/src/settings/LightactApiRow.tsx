/**
 * LIGHTACT API — the line under a LightAct row in Settings › TRANSPORT: OSC or API, the way the row is driven; whether
 * StruKture is connected to the LightAct on this computer (and why not), its open project, how many songs have a timeline
 * there, and ▾ SONGS to confirm or pick one. Both are kept with the show.
 */
import { useState } from 'react';
import { isNative } from '@/bridge/juce';
import { apiStatus, type ApiStatus, type SongMatch } from '@/engine/lightactApi';
import { chooseVia, fillerMatches, pickTimeline, retryLightactApi, rowIsHere, songMatches, useLightactApi } from '@/engine/lightactApiStore';
import { useApp } from '@/store/app';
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
        data-help={`Drive ${name} over its API: play, pause, stop and every seek go to the song's own timeline, at the position StruKture is at. No OSC goes to ${name} then, so its cue triggers do not go out. If the connection is lost nothing is sent until it is back; StruKture never changes to OSC by itself.`}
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
    case 'name': return `${lost}same name`;
    case 'several': return `${lost}${m.candidates.length} timelines of this name — pick one`;
    case 'confirm': return `${lost}${m.candidates.length === 1 ? `is it ${m.candidates[0].name}?` : `${m.candidates.length} timelines have part of this name — pick one`}`;
    default: return filler ? `${lost}no timeline of this name — nothing plays in LightAct for it` : `${lost}no timeline of this name — pick one, or name it like the song in LightAct`;
  }
}

function SongRow({ appId, name, m, filler = false }: { appId: string; name: string; m: SongMatch; filler?: boolean }) {
  const timelines = useLightactApi((s) => s.timelines);
  const only = m.how === 'confirm' && m.candidates.length === 1 ? m.candidates[0] : null;
  return (
    <div className="st-tapp-addr la-api-song">
      <div className="lbl" title={name} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</div>
      <select className="st-select" value={m.how === 'pick' ? String(m.timeline!.id) : ''} data-help-title={`Timeline for ${name}`}
        data-help={`The LightAct timeline that is ${name}'s in this project. "by name" takes the timeline LIGHTACT BRIDGE writes the song to, else the only one named like the song. The pick is kept with the show, for this LightAct project only.`}
        onChange={(e) => pickTimeline(appId, m.songId, timelines.find((t) => String(t.id) === e.target.value) ?? null)}>
        <option value="">by name</option>
        {timelines.map((t) => <option key={t.id} value={t.id}>{`#${t.id} ${t.name}`}</option>)}
      </select>
      {only && <div className="st-act" data-help-title="Confirm timeline" data-help={`Take ${only.name} as ${name}'s timeline in this LightAct project.`} onClick={() => pickTimeline(appId, m.songId, only)}>CONFIRM</div>}
      {m.lostPick && <div className="st-act" data-help-title="Forget pick" data-help={`Forget ${m.lostPick}, the timeline picked for ${name} that is no longer in this LightAct project.`} onClick={() => pickTimeline(appId, m.songId, null)}>FORGET</div>}
      <div className="desc" style={m.timeline || (filler && m.how === 'none') ? undefined : { color: '#ffc94d' }}>{m.timeline && m.how !== 'pick' ? `#${m.timeline.id} ${m.timeline.name} · ` : ''}{matchWords(m, filler)}</div>
    </div>
  );
}

export function LightactApiRow({ app }: { app: TransportApp }) {
  const link = useLightactApi();
  const songs = useApp((s) => s.songs);
  const [open, setOpen] = useState(false);
  if (link.state === 'off' && !isNative()) return null;       // a browser has no link
  const here = rowIsHere(app), api = sendsOverApi(app);
  const matches = here ? songMatches(app) : [], fillers = here && api ? fillerMatches(app) : [];
  const status = apiStatus(link, here, matches, api);
  const listed = here && link.state === 'connected' && !!link.project?.path && matches.length + fillers.length > 0;      // picks are kept per project file
  const nameOf = (id: string) => songs.find((s) => s.id === id)?.name ?? id;
  return (
    <div className="la-api">
      <div className="la-api-line">
        <Via app={app} here={here} />
        <div className="la-api-dot" style={{ background: TONE[status.tone] }} />
        <div className="la-api-text" data-help-title="LightAct API"
          data-help={api ? 'StruKture drives the LightAct on this computer through its API, by timeline: play, pause, stop and seek. It also reads the open project, its timelines and their sections. No OSC goes to this row.'
            : 'StruKture reads the LightAct on this computer through its API: the open project, its timelines and their sections. It only reads — play, stop and cues go to LightAct over OSC until this row is set to API.'}>LIGHTACT API · {api && app.chase ? 'TC CHASE is on: nothing is sent, the timecode drives LightAct · ' : ''}{status.text}</div>
        {here && link.state === 'down' && <div className="st-act" data-help-title="Try now" data-help="Connect to LightAct now instead of waiting for the next attempt." onClick={retryLightactApi}>TRY NOW</div>}
        {listed && <div className="st-act" data-help-title={open ? 'Hide songs' : 'Songs and timelines'}
          data-help={open ? 'Fold the list of songs away.' : 'List every song with its timeline in the open LightAct project, to confirm or pick one.'} onClick={() => setOpen(!open)}>{open ? '▴ SONGS' : '▾ SONGS'}</div>}
      </div>
      {open && listed && matches.map((m) => <SongRow key={m.songId} appId={app.id} m={m} name={nameOf(m.songId)} />)}
      {open && listed && fillers.map((m) => <SongRow key={m.songId} appId={app.id} m={m} name={nameOf(m.songId)} filler />)}
    </div>
  );
}
