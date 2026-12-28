/**
 * LIGHTACT API — the line under a LightAct row in Settings › TRANSPORT: whether StruKture reads the LightAct on this
 * computer (and why not), its open project, how many songs have a timeline there, and ▾ SONGS to confirm or pick one.
 * What is picked here is kept with the show; nothing is sent to LightAct.
 */
import { useState } from 'react';
import { isNative } from '@/bridge/juce';
import { apiStatus, type ApiStatus, type SongMatch } from '@/engine/lightactApi';
import { pickTimeline, retryLightactApi, rowIsHere, songMatches, useLightactApi } from '@/engine/lightactApiStore';
import { useApp } from '@/store/app';
import type { TransportApp } from './transportPresets';

const TONE: Record<ApiStatus['tone'], string> = { ok: '#3ddc84', wait: '#ffc94d', bad: '#ff6b6b', off: '#575d6d' };

function matchWords(m: SongMatch): string {
  const lost = m.lostPick ? `${m.lostPick}, picked before, is not in this project · ` : '';
  switch (m.how) {
    case 'pick': return 'picked by you';
    case 'binding': return `${lost}the timeline LIGHTACT BRIDGE writes this song to`;
    case 'name': return `${lost}same name`;
    case 'several': return `${lost}${m.candidates.length} timelines of this name — pick one`;
    case 'confirm': return `${lost}${m.candidates.length === 1 ? `is it ${m.candidates[0].name}?` : `${m.candidates.length} timelines have part of this name — pick one`}`;
    default: return `${lost}no timeline of this name — pick one, or name it like the song in LightAct`;
  }
}

function SongRow({ appId, name, m }: { appId: string; name: string; m: SongMatch }) {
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
      <div className="desc" style={m.timeline ? undefined : { color: '#ffc94d' }}>{m.timeline && m.how !== 'pick' ? `#${m.timeline.id} ${m.timeline.name} · ` : ''}{matchWords(m)}</div>
    </div>
  );
}

export function LightactApiRow({ app }: { app: TransportApp }) {
  const link = useLightactApi();
  const songs = useApp((s) => s.songs);
  const [open, setOpen] = useState(false);
  if (link.state === 'off' && !isNative()) return null;       // a browser has no link
  const here = rowIsHere(app);
  const matches = here ? songMatches(app) : [];
  const status = apiStatus(link, here, matches);
  const listed = here && link.state === 'connected' && !!link.project?.path && matches.length > 0;      // picks are kept per project file
  return (
    <div className="la-api">
      <div className="la-api-line">
        <div className="la-api-dot" style={{ background: TONE[status.tone] }} />
        <div className="la-api-text" data-help-title="LightAct API"
          data-help="StruKture reads the LightAct on this computer through its API: the open project, its timelines and their sections. It only reads — play, stop and cues go to LightAct over OSC as always.">LIGHTACT API · {status.text}</div>
        {here && link.state === 'down' && <div className="st-act" data-help-title="Try now" data-help="Connect to LightAct now instead of waiting for the next attempt." onClick={retryLightactApi}>TRY NOW</div>}
        {listed && <div className="st-act" data-help-title={open ? 'Hide songs' : 'Songs and timelines'}
          data-help={open ? 'Fold the list of songs away.' : 'List every song with its timeline in the open LightAct project, to confirm or pick one.'} onClick={() => setOpen(!open)}>{open ? '▴ SONGS' : '▾ SONGS'}</div>}
      </div>
      {open && listed && matches.map((m) => <SongRow key={m.songId} appId={app.id} m={m} name={songs.find((s) => s.id === m.songId)?.name ?? m.songId} />)}
    </div>
  );
}
