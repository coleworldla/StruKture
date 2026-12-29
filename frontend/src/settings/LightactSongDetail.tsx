/**
 * Per-song LightAct detail (Settings › TRANSPORT › LightAct › PER-SONG › ▾ TIMELINE): the same two
 * tables as LightAct's Control by OSC window for that song's timeline — Timeline control with the
 * address per action and what StruKture sends it on, and Cue triggers (`/la/playctrl/cue/<CueX.CueY.CueZ>`,
 * int 1) fired when the playhead reaches a song time, typed or taken from the song's cue sheet. On a row set to API the
 * same cue triggers are under ▾ SONGS (LightactApiRow), each with the section it fires.
 */
import { now } from '@/engine/clock';
import { cueNumber } from '@/engine/lightactApi';
import { cueMatch, matchOf, useLightactApi } from '@/engine/lightactApiStore';
import { songDataFor } from '@/engine/state';
import { fmt } from '@/time/smpte';
import { LIGHTACT_ACTIONS, lightactActionAddr, lightactCueAddr, type CueTrigger, type TransportApp } from './transportPresets';

/** "1:02.5" · "62.5" → seconds; null when unreadable */
export function parseSongTime(s: string): number | null {
  const m = /^\s*(?:(\d+):)?(\d+(?:\.\d+)?)\s*$/.exec(s);
  if (!m) return null;
  return (m[1] ? Number(m[1]) * 60 : 0) + Number(m[2]);
}

let seq = 1;

export function LightactSongDetail({ app, songId, timeline, update }: { app: TransportApp; songId: string; timeline: string; update: (patch: Partial<TransportApp>) => void }) {
  const tl = timeline.trim();
  const setAddr = (key: string, v: string | undefined) => {
    const cur = { ...(app.songAddr?.[songId] || {}) };
    if (v === undefined) delete cur[key]; else cur[key] = v;
    update({ songAddr: { ...(app.songAddr || {}), [songId]: cur } });
  };
  return (
    <div className="st-tapp-sub">
      <div className="st-sub-head">TIMELINE CONTROL{tl ? ` · TIMELINE ${tl}` : ' · NO NAME OR NUMBER FOR THIS SONG YET'}</div>
      {LIGHTACT_ACTIONS.map((a) => {
        const derived = tl ? lightactActionAddr(tl, a.key) : '';
        const ov = app.songAddr?.[songId]?.[a.key];
        return (
          <div key={a.key} className="st-tapp-addr">
            <div className="lbl">{a.label}</div>
            <input className="st-text addr-in" value={ov ?? derived} placeholder={derived || 'type the timeline number above, or an address'} spellCheck={false}
              title="the address LightAct's Control by OSC window shows for this action — edit it here if you changed it in LightAct; empty = not sent"
              onChange={(e) => setAddr(a.key, e.target.value)} />
            {ov !== undefined && <div className="st-act" title="back to the address built from the timeline number" onClick={() => setAddr(a.key, undefined)}>↺</div>}
            <div className="desc">{ov !== undefined ? `edited · ${a.sent}` : a.sent}</div>
          </div>
        );
      })}
      <CueTriggers app={app} songId={songId} update={update} />
    </div>
  );
}

/** API: which section a trigger fires, or why none; and the project's sections to take a cue number from. */
function CueSection({ app, songId, tr, patch }: { app: TransportApp; songId: string; tr: CueTrigger; patch: (p: Partial<CueTrigger>) => void }) {
  const { state, project, timelines, sections } = useLightactApi();
  const own = matchOf(app, songId)?.timeline?.id, nameOf = (id: number) => timelines.find((t) => t.id === id)?.name ?? `timeline ${id}`;
  if (state !== 'connected' || !project) return <div className="desc">{state === 'connected' ? 'no project is open in LightAct' : 'LightAct is not connected'}: its section is looked up once it is</div>;
  const { section, why } = project.path ? cueMatch(app, songId, tr.cue) : { section: null, why: 'save the project in LightAct first' };
  const numbered = sections.filter(cueNumber).sort((a, b) => Number(b.timelineId === own) - Number(a.timelineId === own));
  return (
    <>
      {numbered.length > 0 && (
        <select className="st-select" value="" data-help-title="Section" data-help="Take the cue number of a section of the open LightAct project, those of this song's own timeline first. A section without a cue number (Cue X, Y, Z in its properties in LightAct) is not listed; nor is a marker, which only OSC can fire."
          onChange={(e) => { const s = numbered.find((x) => String(x.id) === e.target.value); if (s) patch({ cue: cueNumber(s) }); }}>
          <option value="">section…</option>
          {numbered.map((s) => <option key={s.id} value={s.id}>{`${cueNumber(s)} · ${s.name}${s.timelineId === own ? '' : ` (${nameOf(s.timelineId)})`}`}</option>)}
        </select>
      )}
      <div className="desc" style={section || !tr.cue.trim() ? undefined : { color: '#ffc94d' }}>
        {section ? `→ ${section.name}${section.timelineId === own ? '' : ` · ${nameOf(section.timelineId)}`}` : why ? `not fired: ${why}` : 'type the section\'s cue number, or pick a section'}
      </div>
    </>
  );
}

/** One song's cue triggers. `api`: the row is driven over LightAct's API, so each fires a section by its cue number. */
export function CueTriggers({ app, songId, update, api = false }: { app: TransportApp; songId: string; update: (patch: Partial<TransportApp>) => void; api?: boolean }) {
  const trigs = app.songCues?.[songId] || [];
  const setTrigs = (list: CueTrigger[]) => update({ songCues: { ...(app.songCues || {}), [songId]: list } });
  const patch = (id: string, p: Partial<CueTrigger>) => setTrigs(trigs.map((x) => (x.id === id ? { ...x, ...p } : x)));
  const sheet = songDataFor(songId).cues || [];
  return (
    <>
      <div className="st-sub-head">CUE TRIGGERS · {api ? 'the section with this cue number plays when the playhead reaches the time' : '/la/playctrl/cue/<CueX.CueY.CueZ> · int 1 when the playhead reaches the time'}</div>
      {trigs.map((tr) => (
        <div key={tr.id} className="st-tapp-addr">
          <input className="st-text" style={{ width: 120, flex: 'none' }} value={tr.cue} placeholder="83.69.67" spellCheck={false}
            title={api ? 'CueX.CueY.CueZ — the section\'s Cue X, Y and Z in its properties in LightAct' : 'CueX.CueY.CueZ — the cue\'s properties in LightAct (or a full address starting with / if you renamed it there); it must match its Control by OSC window exactly'}
            onChange={(e) => patch(tr.id, { cue: e.target.value })} />
          <input key={`${tr.id}:${tr.at}`} className="st-text" style={{ width: 72, flex: 'none' }} defaultValue={fmt(tr.at)} spellCheck={false}
            title="song time (m:ss.ff or seconds) — Enter or leave the field to apply"
            onBlur={(e) => { const v = parseSongTime(e.target.value); if (v != null && v !== tr.at) patch(tr.id, { at: v }); }}
            onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
          <div className="st-act" title="take the playhead position" onClick={() => patch(tr.id, { at: Math.round(now() * 100) / 100 })}>◉ NOW</div>
          {sheet.length > 0 && (
            <select className="st-select" value="" title="take the time and name of a cue from this song's cue sheet"
              onChange={(e) => { const c = sheet.find((x) => x.id === e.target.value); if (c) patch(tr.id, { at: c.t, name: c.name }); }}>
              <option value="">cue sheet…</option>
              {sheet.map((c) => <option key={c.id} value={c.id}>{fmt(c.t)} · {c.name}</option>)}
            </select>
          )}
          {api ? <CueSection app={app} songId={songId} tr={tr} patch={(p) => patch(tr.id, p)} />
            : <div className="addr">{lightactCueAddr(tr.cue) || 'type the cue id'}{tr.name ? ` · ${tr.name}` : ''}</div>}
          <div className="del" title="remove" onClick={() => setTrigs(trigs.filter((x) => x.id !== tr.id))}>✕</div>
        </div>
      ))}
      <div className="st-tapp-addr">
        <div className="st-act" onClick={() => setTrigs([...trigs, { id: `lc_${Date.now().toString(36)}_${seq++}`, cue: '', at: Math.round(now() * 100) / 100 }])}>+ CUE TRIGGER</div>
        <div className="desc">{trigs.length ? 'fires once as the playhead crosses the time while playing; a seek past it does not fire it; muted while TC CHASE is on' : 'none yet — add one per LightAct cue this song should trigger'}</div>
      </div>
    </>
  );
}
