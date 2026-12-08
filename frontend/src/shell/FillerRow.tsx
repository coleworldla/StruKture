/**
 * SET LIST › a FILLER slot's row [0.58.0]: click = start it (punt), right-click = MIDI learn its button (shift-right-click
 * unbinds), drag = move it in the running order, ⋯ = its editor — name, loop, BPM, DEFAULT, MOODS, TRANSPORT cue per app,
 * DUPLICATE, Remove from set, ? GUIDE (the USER GUIDE's FILLER section). Its routes and loops are edited in ROUTING and
 * KEYFRAMES while it runs.
 */
import { useRef, useState, type KeyboardEvent } from 'react';
import { useApp, type Song } from '@/store/app';
import { useSettings } from '@/settings/settings';
import { songAddressToken, SONG_TOKEN } from '@/settings/transportPresets';
import { songDataFor } from '@/engine/state';
import { mappings, useRouting } from '@/engine/routing';
import { useKeyframes } from '@/engine/keyframes';
import { useMoods } from '@/engine/moods';
import { midiBind, midiCtx, useMidi } from '@/engine/midi';
import { fillerSpecOf, FILLER_BARS, useFillers } from '@/engine/fillers';
import { backToSong, clearFillerMoods, duplicateFiller, removeFiller, setDefaultFiller, setFillerCue, setFillerValue, startFiller, takeFillerMoods, updateFiller } from '@/engine/fillerEdits';
import { fillerCueAddress } from '@/engine/transportOut';
import { openFillerGuide } from '@/engine/fillerGuide';
import { standbySongHelp } from '@/engine/standbyPolicy';
import { useLiveHost, useStandby } from './StandbyGuard';

/**
 * an input that commits on Enter or when it loses focus; typing never reaches the app's keyboard shortcuts. `help` is its
 * hover card (a field gets one only with data-help)
 */
function Field({ value, onCommit, className, placeholder, title, help, helpTitle }: { value: string; onCommit: (v: string) => void; className?: string; placeholder?: string; title?: string; help?: string; helpTitle?: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  // Esc's own blur runs before React renders the cleared draft, with this render's `draft` still the typed text: the
  // flag (true only while that blur runs) keeps it from committing what Esc cancels
  const cancelling = useRef(false);
  return (
    <input className={className} value={draft ?? value} placeholder={placeholder} title={title} data-help={help} data-help-title={helpTitle} spellCheck={false}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={(e) => { if (!cancelling.current && draft !== null && draft !== value) onCommit(e.target.value); setDraft(null); }}
      onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') { cancelling.current = true; setDraft(null); (e.target as HTMLInputElement).blur(); cancelling.current = false; }
        e.stopPropagation();
      }}
      onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()} />
  );
}

function FillerEditor({ sg }: { sg: Song }) {
  const spec = fillerSpecOf(sg);
  const moods = useMoods((s) => s.moods);
  const apps = useSettings((s) => s.set.transportApps || []).filter((a) => a.on);
  const running = useFillers((s) => s.running === sg.id);
  const token = songAddressToken(sg.name);
  const stored = spec.moods ? moods.filter((m) => spec.moods![m.id] !== undefined) : [];
  const stop = (e: { stopPropagation(): void }) => e.stopPropagation();
  return (
    <div className="smenu fedit" onClick={stop}>
      <div className="frow">
        <div className="lbl">NAME</div>
        <Field className="name" value={sg.name} helpTitle="Filler name"
          help={`Rename ${sg.name}: Enter or a click away keeps the new name (an empty one is not taken), Esc goes back. A PER-SONG app in Settings › TRANSPORT with no address or value typed for it gets its ${SONG_TOKEN} address with the name — FILLER CHILL → /la/playctrl/timeline/fillerchill/play.`}
          onCommit={(v) => updateFiller(sg.id, { name: v })} />
      </div>
      <div className="frow">
        <div className="lbl">LOOP</div>
        {FILLER_BARS.map((b) => (
          <div key={b} className={`chip${spec.bars === b ? ' on' : ''}`} data-help-title={`${b} bar${b === 1 ? '' : 's'}`}
            data-help={`Loop ${sg.name}'s lanes over ${b} bar${b === 1 ? '' : 's'} of 4 beats. On a deck with a beat grid the loop restarts with the track's phrases. Keys past the end stay, unplayed, until the loop is long enough again.`}
            onClick={() => { try { updateFiller(sg.id, { bars: b }); } catch { /* the chips offer valid lengths only */ } }}>{b}</div>
        ))}
        <div className="lbl" style={{ width: 'auto', marginLeft: 8 }}>BPM</div>
        <Field className="bpm" value={String(spec.bpm)} helpTitle="Filler BPM"
          help={`The tempo ${sg.name}'s lanes are drawn at, and the one it runs at when there is no live beat (no followed deck, Ableton Link, ESSENTIA or capture tempo): 30 to 300 — anything else is not taken. Enter or a click away keeps it.`}
          onCommit={(v) => { const n = Number(v); if (Number.isFinite(n) && n >= 30 && n <= 300) updateFiller(sg.id, { bpm: n }); }} />
      </div>
      <div className="frow">
        <div className="lbl">DEFAULT</div>
        <div className={`chip${spec.isDefault ? ' on' : ''}`} data-help-title="Default filler"
          data-help={spec.isDefault ? `${sg.name} is the DEFAULT filler: with DECK SYNC FOLLOW and FILLER FALLBACK on, a track that is not in the set list starts it. Make another filler the default to move it.` : `Make ${sg.name} the DEFAULT filler — the one DECK SYNC FOLLOW starts on a track that is not in the set list (FILLER FALLBACK).`}
          onClick={() => setDefaultFiller(sg.id)}>{spec.isDefault ? '★ DEFAULT' : 'MAKE DEFAULT'}</div>
        <div className="note">DECK SYNC falls back to it on a track that is not in the set list</div>
      </div>
      <div className="frow">
        <div className="lbl">MOODS</div>
        <div className="chip" data-help-title="Take moods" data-help={`Store the MOODS faders as they are now as ${sg.name}'s setting: when it starts the faders go there, and when it ends they go back to where they were.`} onClick={() => takeFillerMoods(sg.id)}>TAKE</div>
        {spec.moods && <div className="chip" data-help-title="Clear moods" data-help={`${sg.name} moves no MOODS fader.`} onClick={() => clearFillerMoods(sg.id)}>CLEAR</div>}
        <div className="note">{stored.length ? stored.map((m) => `${m.name} ${Math.round((spec.moods![m.id] ?? 0) * 100)} %`).join(' · ') : 'moves no fader — TAKE stores the faders as they are'}</div>
      </div>
      <div className="frow">
        <div className="lbl">CUE</div>
        <div className="note">what each app switched on in Settings › TRANSPORT gets when it starts; when it ends, a typed …/play sends its …/stop; with nothing typed, a PER-SONG app its own {SONG_TOKEN} stop</div>
      </div>
      {apps.map((a) => {
        const typed = a.songAddr?.[sg.id]?.play;
        const def = fillerCueAddress({ ...a, songAddr: undefined }, sg.id, 'play', token);
        const now = fillerCueAddress(a, sg.id, 'play', token);
        const notch = a.preset === 'notch';
        return (
          <div key={a.id} className="frow">
            <div className="app" title={a.name}>{a.name || 'app'}</div>
            {notch && <Field className="bpm" value={a.songValues?.[sg.id] ?? ''} placeholder="layer" helpTitle="Notch layer"
              help={`${sg.name}'s Notch layer index on ${a.name || 'this app'}, from 0: with PER-SONG on, /notch/transport/layer goes out with it right before the play when ${sg.name} starts.${a.perSong ? '' : ` PER-SONG is off for ${a.name || 'this app'}, so nothing goes out for it — switch PER-SONG on under Settings › TRANSPORT › ▾ ADDRESSES.`}`}
              onCommit={(v) => setFillerValue(sg.id, a.id, v)} />}
            <Field className="addr" value={typed ?? ''} placeholder={typed === '' ? '— not sent —' : def || '— not sent —'} helpTitle={`Cue for ${a.name || 'this app'}`}
              help={typed !== undefined
                ? `${typed.trim() ? `Typed for ${sg.name}: ${a.name || 'this app'} gets this address when it starts — with TC CHASE on too. Clear it and press Enter to send nothing` : `Emptied for ${sg.name}: ${a.name || 'this app'} gets nothing when it starts. Type an address to send one`}; ↺ forgets what is typed, and ${a.name || 'this app'} then gets ${def ? `the PER-SONG default, ${def}` : 'nothing'}.`
                : def ? `Empty: ${a.name || 'this app'} gets its PER-SONG default, ${def}${a.chase ? ' — muted while TC CHASE is on' : ''}. Type an address to send that one instead.`
                  : `Nothing goes to ${a.name || 'this app'} when ${sg.name} starts: type the address it should get (a Resolume column: /composition/columns/3/connect).`}
              onCommit={(v) => setFillerCue(sg.id, a.id, v)} />
            {typed !== undefined && <div className="chip" data-help-title="Default cue" data-help={`Forget the address typed for ${sg.name} on ${a.name}: ${def ? `it gets ${def} (PER-SONG)` : 'it gets nothing'}.`} onClick={() => setFillerCue(sg.id, a.id, null)}>↺</div>}
            <div className="note">{now ? `→ ${now}${a.chase && typed === undefined ? ' (muted: TC CHASE)' : ''}` : 'nothing'}</div>
          </div>
        );
      })}
      {!apps.length && <div className="frow"><div className="note">no app is switched on in Settings › TRANSPORT</div></div>}
      <div className="frow">
        <div className="chip" data-help-title={running ? 'Back to the song' : 'Start'} data-help={running ? 'Go back to the song that was playing before this filler (or the set list\'s first song).' : `Start ${sg.name} now (punt) — the same as a click on its row.`}
          onClick={() => { if (running) void backToSong('ui'); else void startFiller(sg.id, 'ui'); }}>{running ? '↩ SONG' : '▶ START'}</div>
        <div className="chip" data-help-title="Duplicate filler" data-help={`A copy of ${sg.name} right under it: its loops, notes, routes and MOODS (not DEFAULT, its TRANSPORT cue or its MIDI button).`} onClick={() => { duplicateFiller(sg.id); }}>⧉ DUPLICATE</div>
        <div className="chip" data-help-title="Remove filler" data-help={`Take ${sg.name} out of the set list with its own routes, TRANSPORT values and learned MIDI button, with no confirmation and no undo (a filler is not kept in the song library).${running ? ' The song before it comes back first.' : ''}`} onClick={() => { void removeFiller(sg.id); }}>✕ REMOVE</div>
        <div className="chip" data-help-title="Filler guide" data-help="Open the USER GUIDE at FILLER slots — making a filler, the beat it follows, the punt, DECK SYNC's FILLER FALLBACK, the TRANSPORT cue and what the keys do while one runs. SET LIST closes so the guide is in view." onClick={openFillerGuide}>? GUIDE</div>
      </div>
    </div>
  );
}

export function FillerRow({ sg, i }: { sg: Song; i: number }) {
  const running = useFillers((s) => s.running === sg.id);
  const menuOpen = useApp((s) => s.songMenu === i);
  const over = useApp((s) => s.songDragOver === i);
  const learning = useApp((s) => s.midiLearn);
  const setSongMenu = useApp((s) => s.setSongMenu);
  const setSongDragOver = useApp((s) => s.setSongDragOver);
  const reorderSong = useApp((s) => s.reorderSong);
  useMidi((s) => s.rev);
  useRouting((s) => s.rev);
  useKeyframes((s) => s.rev);
  const standby = useStandby();
  const liveHost = useLiveHost();
  const spec = fillerSpecOf(sg);
  const routes = mappings().filter((m) => m.songId === sg.id).length;
  const lanes = songDataFor(sg.id).kfTracks.filter((t) => t.keys.length > 0).length;
  const target = `filler:${sg.id}`;
  const bind = midiBind(target);
  const sub = `${spec.bars} BAR${spec.bars === 1 ? '' : 'S'} · ${spec.bpm} BPM · ${routes} route${routes === 1 ? '' : 's'} · ${lanes} lane${lanes === 1 ? '' : 's'}${spec.moods ? ' · MOODS' : ''}${bind ? ` · MIDI ${bind}` : ''}`;
  const help = standby ? `${sg.name}: ${standbySongHelp(liveHost)}`
    : `${running ? `${sg.name} is running — its routes and loops send on the live beat; a click does nothing (↩ SONG, in its ⋯ or PERFORM, goes back to the song).` : `Click to start ${sg.name} now (punt): the song stops, its routes and ${spec.bars}-bar loops send on the live beat.`} Right-click to learn a MIDI button for it (shift-right-click unbinds); drag the row to move it in the running order; ⋯ for its loop, DEFAULT, MOODS and TRANSPORT cue.${spec.isDefault ? ' ★ = the DEFAULT filler: DECK SYNC falls back to it.' : ''}`;
  return (
    <div className={`song filler${running ? ' running' : ''}${over ? ' over' : ''}`} draggable data-song-id={sg.id}
      onDragStart={(e) => { e.dataTransfer.setData('song/idx', String(i)); e.dataTransfer.effectAllowed = 'move'; }}
      onDragOver={(e) => { if (e.dataTransfer.types.includes('song/idx')) { e.preventDefault(); setSongDragOver(i); } }}
      onDragLeave={() => { if (useApp.getState().songDragOver === i) setSongDragOver(null); }}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes('song/idx')) return;
        const from = Number(e.dataTransfer.getData('song/idx')); if (Number.isNaN(from)) return; e.preventDefault(); reorderSong(from, i);
      }}>
      <div className="row" data-help-title={`FILLER · ${sg.name}`} data-help={help}
        aria-disabled={standby ? true : undefined} data-help-disabled={standby ? standbySongHelp(liveHost) : undefined}
        onClick={() => { if (!running) void startFiller(sg.id, 'ui'); }} onContextMenu={midiCtx(target)}>
        <div className="sgrip">⋮⋮</div>
        <div className="num">{String(i + 1).padStart(2, '0')}</div>
        <div className="info">
          <div className="nm" title={sg.name}><span className="fbadge">FILLER</span>{sg.name}{spec.isDefault && <span className="fstar" title="the DEFAULT filler: DECK SYNC falls back to it">★</span>}</div>
          <div className="sub2"><div className="sub">{sub}</div></div>
        </div>
        {learning === target ? <div className="st learn">MIDI…</div> : running && <div className="st">RUNNING</div>}
        <div className={`more${menuOpen ? ' on' : ''}`} data-help-title="Filler settings"
          data-help={menuOpen ? `Close ${sg.name}'s settings.` : `Open ${sg.name}'s settings: NAME, LOOP, BPM, DEFAULT, MOODS, the CUE each TRANSPORT app gets, ${running ? '↩ SONG' : '▶ START'}, ⧉ DUPLICATE, ✕ REMOVE and ? GUIDE.`}
          onClick={(e) => { e.stopPropagation(); setSongMenu(menuOpen ? -1 : i); }}>⋯</div>
      </div>
      {menuOpen && <FillerEditor sg={sg} />}
    </div>
  );
}
