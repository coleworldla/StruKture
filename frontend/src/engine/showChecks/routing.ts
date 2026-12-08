/**
 * SHOW CHECK › ROUTING — where the user's routes go and what they read. [0.39.0] Every check reads `userOn`: the routes
 * that are on for a set-list song, a new project's example routes (isFactoryRoute) left out — those are never judged.
 * BEAT GATES and LIVE OVERRIDE [0.42.0]: gates that wait for a beat grid, and overrides standing (any route, an example
 * one too — an OVERRIDE is always a press).
 */
import { isSendableHost } from '../oscHost';
import type { ShowFix, ShowSubject } from '../showCheckStore';
import type { GateClosedWhy } from '../gateState';
import type { CheckDef, RawFinding, ShowCtx, ShowRoute, ShowSong } from './types';
import { inSetList, nameList, plural, routeSubject, skip, songSubject, subject } from './util';

const OPEN_DESTINATIONS: ShowFix = {
  label: 'OPEN DESTINATIONS',
  help: 'Open Settings › OSC & NETWORK, where each destination is switched on and given the host and port of the app that receives its routes.',
  show: { settings: 'osc' }, mcp: 'set_destination',
};

/** SHOW ROUTE: the route's row in ROUTING (`mcp`: say that set_route changes it). */
function showRoute(id: string, mcp = false): ShowFix {
  const fix: ShowFix = { label: 'SHOW ROUTE', help: 'Open ROUTING and flash this route\'s row; a route of another song shows when that song is active.', show: { route: id } };
  return mcp ? { ...fix, mcp: `set_route ${JSON.stringify({ id })}` } : fix;
}

const RAISE_UNIVERSES: ShowFix = {
  label: 'RAISE UNIVERSES',
  help: 'Open Settings › OSC & NETWORK › ART-NET DMX OUT, where Universes sets how many go out (U1 … U64) — raise it to the highest universe these routes use.',
  show: { settings: 'osc' }, mcp: 'set_setting {"key":"artnetUniverses"}',
};

const OPEN_DECK_SYNC: ShowFix = {
  label: 'OPEN DECK SYNC',
  help: 'Open DECK SYNC: DECK SYNC follows the players on the DJ network and LISTEN TO THE MIX hears the mix — either one feeds the DECK· routes.',
  show: { panel: 'decksync' },
};

const OPEN_PLUGINS: ShowFix = {
  label: 'OPEN SETTINGS › PLUGINS',
  help: 'Open Settings › PLUGINS, where each analyzer plugin\'s lanes are switched on; while a plugin is off, the routes reading it send 0.',
  show: { settings: 'plugins' },
};

const OPEN_LYRICS: ShowFix = {
  label: 'OPEN LYRICS',
  help: 'Open LYRICS, where GET LYRICS transcribes the active song\'s vocals into the word-timed lyrics LYRIC·WORD reads.',
  show: { panel: 'lyrics' },
};

const osc = (c: ShowCtx): ShowRoute[] => c.routes.userOn.filter((r) => r.kind === 'OSC');
/** "1 route lands" / "3 routes land": the count and the verb that goes with it. */
const counted = (n: number, noun: string, one: string, many: string): string => `${plural(n, noun)} ${n === 1 ? one : many}`;

/** destFor's name rule (routing.ts destFor): a destination called `target`, or one whose name's first word the target holds. */
const nameMatches = (destName: string, target: string): boolean => {
  const n = destName.toLowerCase();
  const t = target.toLowerCase();
  return n.includes(t) || t.includes(n.split(' ')[0]);
};

const DECK_CURVE = /^deck(ess)?:/;
const EXT = 'ext:';
const LYRIC = 'lyric:word';

/** Why a route that is on sends nothing at all (collectOutputs skips it) — or, `zero`, only 0 — or null when it sends. */
function sendsNothing(c: ShowCtx, r: ShowRoute): { why: string; universe?: boolean; zero?: boolean } | null {
  // untrimmed, as collectOutputs tests it: ' /x' sends nothing
  if (r.kind === 'OSC' && r.dest && !r.addr.startsWith('/')) return { why: 'no OSC address (it must start with /)' };
  if (r.sourceMissing && r.active && c.songs.activeOk) {
    const what = r.curve.startsWith('sn:') ? 'notes lane' : r.curve.startsWith('an:') ? 'band' : 'lane';
    return { why: `its ${what} is gone` };
  }
  // [0.49.0] a lane of a MUTEd KEYFRAMES group: its M button (or its dialog) unmutes it
  if (r.sourceMuted && r.active && c.songs.activeOk) return { why: `its lane is in ${r.sourceMuted}, MUTED in KEYFRAMES` };
  // a lane route of another set-list song: that song's own lanes, as they are in memory
  if (r.songId && !r.active && r.curve.startsWith('kf:')) {
    const d = c.songs.data[r.songId];
    if (d && !d.kfTrackIds.includes(r.curve.slice(3))) return { why: `its lane is gone from ${c.songs.list.find((s) => s.id === r.songId)?.name ?? 'its song'}` };
  }
  if (r.kind === 'DMX') {
    const p = r.dmx;
    if (!p || p.ch < 1 || p.ch > 512) return { why: 'no DMX channel 1–512' };
    // artnetFrames sends U1 … U<count>: U0 (Art-Net's own 0-based count typed here) and anything past the most Settings
    // can raise Universes to never go out, so RAISE UNIVERSES is no fix for them — the address is
    const max = c.routes.maxUniverses;
    if (p.universe < 1) return { why: 'U0 is never sent (StruKture\'s universes start at U1, which is Art-Net 0:0:0)' };
    if (p.universe > max) return { why: `U${p.universe} is never sent (StruKture sends U1–U${max} at most)` };
    const k = c.routes.universes;
    if (p.universe > k) return { why: `U${p.universe} is not sent (Settings sends ${k === 1 ? 'U1 only' : `U1–U${k}`})`, universe: true };
  }
  if (r.kind === 'MIDI' && !r.midi && !r.midiNote) return { why: 'no CC or NOTE 0–127 · ch 1–16 in its address' };
  // BEAT GATES [0.42.0]: a GATE nothing opens — a MIDI NOTE route then plays no note, EDGES send nothing, STREAM (a MIDI CC
  // route's CC too) and a DMX level stream 0
  if (r.midiNote && r.gate && !r.gate.canTrigger) return { why: 'a MIDI NOTE route plays one note per GATE opening, and nothing opens its GATE' };
  if (r.gate && !r.gate.canTrigger) return { why: `its GATE never opens — ${r.gate.problem ?? 'nothing opens it'}`, zero: r.gate.carries === 'stream' || r.gate.carries === 'level' };
  return null;
}

// ---------- BEAT GATES and LIVE OVERRIDE [0.42.0] ----------

/** "ON·BEAT → /x" for one route, "3 gated routes (ON·BEAT, AN·KICK and ON·BAR)" for several — and the verbs that go with it. */
function gatedWords(rs: readonly ShowRoute[]): { who: string; one: boolean } {
  if (rs.length === 1) return { who: `${rs[0].src} → ${rs[0].addr || '(no address)'}`, one: true };
  return { who: `${rs.length} gated routes (${nameList([...new Set(rs.map((r) => r.src))], 3)})`, one: false };
}

/**
 * The gate engine's own word on a gated route (gateViewOf(id).why, which showCheckContext.ts readRoutes copies onto
 * ShowRoute.gate), which rt-gate-no-grid's deck branch reads (X13). The registry stays pure: it reads the context only.
 */
const gateWhy = (r: ShowRoute): GateClosedWhy | null => r.gate?.why ?? null;

/** a DECK· / DECK ESS· key's deck as ROUTING names it — routeGate.ts gateDeckName, read as text (the registry imports no engine module) */
function deckOf(curve: string): string {
  const m = /^deck(?:ess)?:([^:]+):/.exec(curve);
  const sel = m?.[1] ?? '';
  return sel === 'f' ? 'the followed deck' : sel === '21' ? 'MIX' : sel === '22' ? 'MIX 2' : /^\d+$/.test(sel) ? `DECK ${sel}` : 'its deck';
}

const OPEN_DECK_VIEWER: ShowFix = {
  label: 'OPEN DECK VIEWER',
  help: 'Open DECK VIEWER, where each deck shows its waveform with the beat lines StruKture reads — a deck with none has no grid to open its gates on.',
  show: { panel: 'deckviewer' },
};

/** SHOW ROUTE on an overridden row: never a release (SHOW CHECK never releases an OVERRIDE for the operator). */
function overrideFix(id: string): ShowFix {
  return {
    label: 'SHOW ROUTE', show: { route: id }, mcp: `set_route_override ${JSON.stringify({ id, value: null })}`,
    help: 'Open ROUTING and flash the overridden row — ✕ RELEASE under it lets the route follow its source again. SHOW CHECK never releases an OVERRIDE for you.',
  };
}

export const ROUTING_CHECKS: CheckDef[] = [
  {
    id: 'rt-osc-no-destination', area: 'ROUTING', title: 'OSC routes have nowhere to go', severity: 'problem', reads: ['routes', 'settings'],
    gate: (c) => osc(c).length > 0 || !!c.S.natOsc,
    run: (c) => {
      // = destFor('') === null: no destination is on with a host that can be sent to
      if (c.S.dests.some((d) => d.on && isSendableHost(d.host))) return null;
      const routes = osc(c);
      const n = routes.length;
      const what = n && c.S.natOsc ? `${plural(n, 'OSC route')} and the realtime lanes are` : n ? counted(n, 'OSC route', 'is', 'are') : 'The realtime lanes are';
      return {
        detail: `${what} on, but no destination in Settings › OSC & NETWORK is switched on with a complete host — nothing reaches the lighting or video apps.`,
        subjects: routes.map((r) => routeSubject(r, showRoute(r.id))),
        fix: OPEN_DESTINATIONS,
      };
    },
  },
  {
    id: 'rt-osc-wrong-destination', area: 'ROUTING', title: 'Routes go to another destination than they are aimed at', severity: 'warning', reads: ['routes', 'settings'],
    suppressedBy: ['rt-osc-no-destination'],
    gate: (c) => osc(c).length > 0 && c.S.dests.some((d) => d.on && isSendableHost(d.host)),
    run: (c) => {
      const byTarget = new Map<string, ShowRoute[]>();
      for (const r of osc(c)) byTarget.set(r.target, [...(byTarget.get(r.target) ?? []), r]);
      const hits: { target: string; to: string; sentence: string; reason: string; first: string }[] = [];
      for (const [t, routes] of byTarget) {
        const d = routes[0].dest;
        if (!d) continue;
        if (!d.byName) {
          // why the name found nothing: a destination of that name that is off, one whose host is not complete, or none
          const named = c.S.dests.filter((x) => nameMatches(x.name, t));
          const reason = named.some((x) => !x.on) ? 'off' : named.length ? 'incomplete' : 'none';
          const why = reason === 'off' ? `${t} is switched off` : reason === 'incomplete' ? `${t}'s host is incomplete` : `${t} is not a destination`;
          hits.push({
            target: t, to: d.name, reason: `${t}:${reason}`, first: routes[0].id,
            sentence: `${plural(routes.length, 'route')} aimed at ${t} ${routes.length === 1 ? 'lands' : 'land'} on ${d.name} (${d.host}:${d.port}), because ${why} — the wrong app gets those values.`,
          });
          continue;
        }
        // the first-word rule took another destination than the one called exactly that
        const exact = c.S.dests.find((e) => e.on && isSendableHost(e.host) && e.name.toLowerCase() === t.toLowerCase() && e.name !== d.name);
        if (exact) {
          hits.push({
            target: t, to: d.name, reason: `${t}:word`, first: routes[0].id,
            sentence: `Routes aimed at ${t} go to ${d.name}, whose name starts with the same word, not to the destination called ${exact.name}.`,
          });
        }
      }
      if (!hits.length) return null;
      const shown = hits.slice(0, 3).map((h) => h.sentence);
      if (hits.length > 3) shown.push(`Routes for ${plural(hits.length - 3, 'more destination')} land elsewhere too.`);
      return {
        title: hits.length === 1 ? `Routes for ${hits[0].target} go to ${hits[0].to}` : `Routes for ${nameList(hits.map((h) => h.target))} go to other destinations`,
        detail: shown.join(' '),
        reason: hits.map((h) => h.reason).sort().join(','),
        subjects: hits.map((h) => subject('target', h.target, `${h.target} → ${h.to}`, showRoute(h.first))),
        fix: OPEN_DESTINATIONS,
      };
    },
  },
  {
    id: 'rt-routes-send-nothing', area: 'ROUTING', title: 'Routes send nothing', severity: 'warning', reads: ['routes', 'songs', 'settings'],
    gate: (c) => c.routes.userOn.length > 0,
    run: (c) => {
      const hits: { r: ShowRoute; why: string; universe: boolean; zero: boolean }[] = [];
      for (const r of c.routes.userOn) {
        const w = sendsNothing(c, r);
        if (w) hits.push({ r, why: w.why, universe: !!w.universe, zero: !!w.zero });
      }
      if (!hits.length) return null;
      const n = hits.length;
      const list = (hs: typeof hits) => hs.slice(0, 3).map((h) => `${h.r.src} — ${h.why}`).join('; ') + (hs.length > 3 ? ` (+${hs.length - 3} more)` : '');
      // nothing leaves, so the receiver stays where it is — or a STREAM or DMX route whose GATE never opens streams 0
      const none = hits.filter((h) => !h.zero), zero = hits.filter((h) => h.zero);
      const detail = [
        none.length ? `${none.length === 1 ? 'This route looks live in ROUTING but nothing leaves for it' : 'These routes look live in ROUTING but nothing leaves for them'}: ${list(none)}. What ${none.length === 1 ? 'it drives' : 'they drive'} stays where it is.` : '',
        zero.length ? `${zero.length === 1 ? 'This route looks live in ROUTING but streams only 0' : 'These routes look live in ROUTING but stream only 0'}: ${list(zero)}. What ${zero.length === 1 ? 'it drives' : 'they drive'} sits at 0.` : '',
      ].filter(Boolean).join(' ');
      const first = showRoute(hits[0].r.id, true);
      const universes = hits.filter((h) => h.universe).length;
      return {
        title: `${counted(n, 'route', 'sends', 'send')} ${!zero.length ? 'nothing' : none.length ? 'nothing or only 0' : 'only 0'}`,
        detail,
        subjects: hits.map((h) => routeSubject(h.r, showRoute(h.r.id))),
        fix: universes === n ? RAISE_UNIVERSES : first,
        ...(universes > 0 && universes < n ? { also: RAISE_UNIVERSES } : {}),
      };
    },
  },
  {
    id: 'rt-source-off', area: 'ROUTING', title: 'Routes read a source that is off — they send 0', severity: 'problem', reads: ['routes', 'songs', 'settings'],
    gate: (c) => c.routes.userOn.some((r) => DECK_CURVE.test(r.curve) || r.curve.startsWith(EXT) || r.curve === LYRIC),
    run: (c) => {
      const parts: { name: string; sentence: string; subjects: ShowSubject[]; fix: ShowFix; reason: string }[] = [];
      // (a) DECK· and DECK ESS· read the decks DECK SYNC follows, or those MIX hears (deckWave): both off → 0
      const decks = c.native && !c.ds.on && !c.ds.mix ? c.routes.userOn.filter((r) => DECK_CURVE.test(r.curve)) : [];
      if (decks.length) {
        parts.push({
          name: 'the DJ decks', reason: 'decks', fix: OPEN_DECK_SYNC, subjects: decks.map((r) => routeSubject(r, showRoute(r.id))),
          sentence: `DECK· routes read the DJ's decks, but DECK SYNC and LISTEN TO THE MIX are both off.`,
        });
      }
      // (b) an analyzer plugin's lanes read 0 while it is off, or when no plugin of that id is loaded (analyzerVal)
      const plugins = new Map<string, { name: string; known: boolean; routes: ShowRoute[] }>();
      for (const r of c.routes.userOn) {
        if (!r.curve.startsWith(EXT) || (r.plugin && r.plugin.enabled)) continue;
        const id = r.plugin?.id ?? r.curve.slice(EXT.length).split('.')[0];
        const p = plugins.get(id) ?? { name: r.plugin?.name ?? id, known: !!r.plugin, routes: [] };
        p.routes.push(r);
        plugins.set(id, p);
      }
      if (plugins.size) {
        const ps = [...plugins.values()];
        const sentences = ps.map((p) => {
          const head = `${counted(p.routes.length, 'route', 'reads', 'read')} ${p.name} lanes`;
          return p.known ? `${head}, but those lanes are off in Settings › PLUGINS.` : `${head}, but StruKture has no plugin called ${p.name}.`;
        });
        const routes = ps.flatMap((p) => p.routes);
        parts.push({
          name: `${nameList(ps.map((p) => p.name))} lanes`, reason: 'plugin', fix: OPEN_PLUGINS, sentence: sentences.join(' '),
          subjects: routes.map((r) => routeSubject(r, showRoute(r.id))),
        });
      }
      // (c) LYRIC·WORD sends nothing during a song with no lyrics (every song's lyrics load with the project)
      const lyricSongs = new Map<string, ShowSong>();
      for (const r of c.routes.userOn) {
        if (r.curve !== LYRIC) continue;
        const scope = r.songId ? c.songs.list.filter((s) => s.id === r.songId && !s.filler) : c.songs.present;
        for (const s of scope) if (!(c.songs.data[s.id]?.lyricLines)) lyricSongs.set(s.id, s);
      }
      const severe = parts.length > 0;
      if (lyricSongs.size) {
        const songs = [...lyricSongs.values()];
        parts.push({
          name: 'lyrics', reason: 'lyrics', fix: OPEN_LYRICS,
          subjects: songs.map((s) => songSubject(s, inSetList(s, 'make it the active song to give it lyrics in LYRICS'))),
          sentence: `LYRIC·WORD sends nothing during ${nameList(songs.map((s) => s.name), 3)}, which ${songs.length === 1 ? 'has' : 'have'} no lyrics.`,
        });
      }
      if (!parts.length) return null;
      const off = parts.filter((p) => p.reason !== 'lyrics');
      const title = severe
        ? `Routes read ${nameList(off.map((p) => p.name))}, which are off — they send 0`
        : `Routes read lyrics, which ${counted(lyricSongs.size, 'song', 'does', 'do')} not have — they send 0`;
      const f: RawFinding = {
        severity: severe ? 'problem' : 'warning', title,
        detail: parts.map((p) => p.sentence).join(' '),
        reason: parts.map((p) => p.reason).join(','),
        subjects: parts.flatMap((p) => p.subjects),
        fix: parts[0].fix,
      };
      return parts[1] ? { ...f, also: parts[1].fix } : f;
    },
  },
  {
    // BEAT GATES [0.42.0]: a song-clock GATE opens on the active song's beat grid, and a song not analysed has none — its
    // gated routes stay closed through it (N1: an analysed song always has one, the beats StruKture detected at least). A
    // problem when some route has no analysed song to open on, or an every-song route meets an empty set list. X13: a
    // deck-clock GATE whose deck plays a track with no beat grid, on the gate engine's own word (gateWhy).
    id: 'rt-gate-no-grid', area: 'ROUTING', title: 'Beat gates wait for a song to be analysed', severity: 'warning', reads: ['routes', 'songs', 'library'], needs: ['library'],
    gate: (c) => c.routes.userOn.some((r) => !!r.gate?.canTrigger),
    run: (c) => {
      // analysed in memory, or stored in the song library (song-not-analysed's rule): only the active song's analysis is
      // read at open and warmSetList reads a few more — a stored one reads back the moment its song starts
      const analysed = (s: ShowSong) => !!c.songs.data[s.id]?.analysed || !!c.library.cached[s.id];
      const songHits: ShowRoute[] = [];
      const emptyHits: ShowRoute[] = [];
      const waiting = new Set<string>();
      // some route has no analysed song in its scope: it never opens before one is analysed
      let never = false;
      for (const r of c.routes.userOn) {
        if (r.gate?.clock !== 'song' || !r.gate.canTrigger) continue;
        if (!r.songId && !c.songs.list.length) { emptyHits.push(r); continue; }
        // a SONG route its song, an every-song route the set list; a song with no audio plays nothing (song-no-audio's); a
        // FILLER [0.58.0] has no song grid to wait for (filler-song-gates says what its own gated routes do)
        const scope = c.songs.list.filter((s) => !s.missing && !s.filler && (!r.songId || s.id === r.songId));
        // a song still decoding, or analysed by an import right now, is judged once that is done
        const todo = scope.filter((s) => !s.loading && !s.analyzing && !analysed(s));
        if (!todo.length) continue;
        songHits.push(r);
        for (const s of todo) waiting.add(s.id);
        if (!scope.some(analysed)) never = true;
      }
      const deckHits = c.routes.userOn.filter((r) => r.gate?.clock === 'deck' && r.gate.canTrigger && gateWhy(r) === 'deck-no-grid');
      if (!songHits.length && !emptyHits.length && !deckHits.length) return null;
      const songs = c.songs.list.filter((s) => waiting.has(s.id));
      // the library holds the stored analyses: not read yet, a song with a fingerprint cannot be told apart
      if (!c.library.scanned && songs.some((s) => s.fingerprint)) return skip('the song library has not been read yet — press CHECK NOW');
      const sentences: string[] = [];
      if (songHits.length) {
        const w = gatedWords(songHits);
        const one = songs.length === 1;
        sentences.push(`${w.who} open${w.one ? 's' : ''} on the song's beat grid, and ${nameList(songs.map((s) => s.name), 3)} ${one ? 'has' : 'have'} not been analysed yet — there ${w.one ? 'it stays' : 'they stay'} closed and send${w.one ? 's' : ''} 0 or nothing. Activate ${one ? 'it' : 'them'} once to analyse ${one ? 'it' : 'them'}; a song without a BPM / BEAT GRID gates on the beats StruKture detected.`);
      }
      if (emptyHits.length) {
        const w = gatedWords(emptyHits);
        sentences.push(`${w.who} open${w.one ? 's' : ''} on the song's beat grid, but the set list has no song, so ${w.one ? 'it stays' : 'they stay'} closed.`);
      }
      if (deckHits.length) {
        const w = gatedWords(deckHits);
        const decks = [...new Set(deckHits.map((r) => deckOf(r.curve)))];
        sentences.push(`${w.who} open${w.one ? 's' : ''} on a deck's beat grid, but ${nameList(decks, 3)} ${decks.length === 1 ? 'plays' : 'play'} a track with no beat grid — there ${w.one ? 'it stays' : 'they stay'} closed and send${w.one ? 's' : ''} 0 or nothing. DECK VIEWER shows the beat lines StruKture reads: a track rekordbox has not analysed has none, and DECK SYNC reads them only once it has joined the DJ network.`);
      }
      const routes = [...songHits, ...emptyHits, ...deckHits];
      const song = songHits.length > 0 || emptyHits.length > 0;
      const title = !song ? 'Beat gates wait for a deck\'s beat grid' : deckHits.length ? 'Beat gates wait for a song to be analysed and a deck\'s beat grid' : '';
      const also = songs.length
        ? inSetList(songs[0], 'a click on the song makes it the active one: StruKture analyses it once, and the gated routes open on the beats it finds')
        : deckHits.length ? OPEN_DECK_VIEWER : undefined;
      return {
        severity: never || emptyHits.length ? 'problem' : 'warning',
        ...(title ? { title } : {}),
        detail: sentences.join(' '),
        reason: [songHits.length && 'songs', emptyHits.length && 'empty', deckHits.length && 'deck'].filter(Boolean).join(','),
        subjects: routes.map((r) => routeSubject(r, showRoute(r.id, true))),
        fix: showRoute(routes[0].id, true),
        ...(also ? { also } : {}),
      };
    },
  },
  {
    // LIVE OVERRIDE [0.42.0]: a route sends a value set by hand, not its source. No grace: it stands while any OVERRIDE
    // does (X12) — on an example route too, an OVERRIDE is always someone's press. Never released from here.
    id: 'rt-override-standing', area: 'ROUTING', title: 'A route is overridden — it sends a value set by hand', severity: 'warning', reads: ['routes', 'transport'],
    gate: (c) => c.routes.all.some((r) => r.override !== null),
    run: (c) => {
      const rs = c.routes.all.filter((r) => r.override !== null);
      if (!rs.length) return null;
      const one = rs.length === 1;
      const labels = rs.map((r) => `${r.src} → ${r.addr || '(no address)'}`);
      const sends = one ? `${labels[0]} sends a value set by hand (OVERRIDE) instead of its source` : `${nameList(labels, 3)} send values set by hand (OVERRIDE) instead of their sources`;
      // routeLive: BLACKOUT wins over an OVERRIDE while it is on, and gives it back after (D4)
      const blackout = c.transport.blackout ? ` — BLACKOUT sends 0 over ${one ? 'it' : 'them'} for now, and ${one ? 'it comes' : 'they come'} back when BLACKOUT is switched off` : '';
      return {
        ...(one ? {} : { title: `${rs.length} routes are overridden — they send values set by hand` }),
        detail: `${sends}${blackout}. An OVERRIDE is never saved — it was set in this session — and lasts until it is released: double-click the value in ROUTING, ✕ RELEASE under its row, or PANIC.`,
        subjects: rs.map((r) => routeSubject(r, overrideFix(r.id))),
        fix: overrideFix(rs[0].id),
      };
    },
  },
];
