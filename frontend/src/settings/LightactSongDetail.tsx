/**
 * Per-song LightAct detail (Settings › TRANSPORT › LightAct › PER-SONG › ▾ TIMELINE): the same two
 * tables as LightAct's Control by OSC window for that song's timeline — Timeline control with the
 * address per action and what StruKture sends it on, and Cue triggers (`/la/playctrl/cue/<CueX.CueY.CueZ>`,
 * int 1) fired when the playhead reaches a song time, typed or taken from the song's cue sheet.
 */
import { now } from '@/engine/clock';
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
  const trigs = app.songCues?.[songId] || [];
  const setTrigs = (list: CueTrigger[]) => update({ songCues: { ...(app.songCues || {}), [songId]: list } });
  const patch = (id: string, p: Partial<CueTrigger>) => setTrigs(trigs.map((x) => (x.id === id ? { ...x, ...p } : x)));
  const sheet = songDataFor(songId).cues || [];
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
      <div className="st-sub-head">CUE TRIGGERS · /la/playctrl/cue/&lt;CueX.CueY.CueZ&gt; · int 1 when the playhead reaches the time</div>
      {trigs.map((tr) => (
        <div key={tr.id} className="st-tapp-addr">
          <input className="st-text" style={{ width: 120, flex: 'none' }} value={tr.cue} placeholder="83.69.67" spellCheck={false}
            title="CueX.CueY.CueZ — the cue's properties in LightAct (or a full address starting with / if you renamed it there); it must match its Control by OSC window exactly"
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
          <div className="addr">{lightactCueAddr(tr.cue) || 'type the cue id'}{tr.name ? ` · ${tr.name}` : ''}</div>
          <div className="del" title="remove" onClick={() => setTrigs(trigs.filter((x) => x.id !== tr.id))}>✕</div>
        </div>
      ))}
      <div className="st-tapp-addr">
        <div className="st-act" onClick={() => setTrigs([...trigs, { id: `lc_${Date.now().toString(36)}_${seq++}`, cue: '', at: Math.round(now() * 100) / 100 }])}>+ CUE TRIGGER</div>
        <div className="desc">{trigs.length ? 'fires once as the playhead crosses the time while playing; a seek past it does not fire it; muted while TC CHASE is on' : 'none yet — add one per LightAct cue this song should trigger'}</div>
      </div>
    </div>
  );
}
