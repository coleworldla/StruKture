/**
 * SHOW CHECK › INTEGRATIONS [0.39.0] — Arena (RESOLUME TIMELINE), NOTCH BRIDGE's TEST LIVE, the AudioSlice lanes,
 * OSC COMMANDS › INCOMING and, from 0.41.0, UNREAL BRIDGE (its listener, TEST LIVE, the actors Unreal cannot find and
 * the bakes the lanes moved on from), from 0.72.0 the BLENDER BRIDGE (the same four), from 0.51.0, the SHOTZ BRIDGE (its listener, and the other computer under
 * BACKUP) and the TOUCHDESIGNER BRIDGE (TouchDesigner answering, scenes stale or not baked, a scene COMP or bound
 * parameter it does not have, its clock not locked to StruKture's timecode, Start TCs that differ). Desktop only. Arena's own status error is the one host text a finding shows (its connect error says what to
 * fix there); the others are never echoed — UNREAL BRIDGE's findings carry only StruKture's own settings, codes, numbers
 * and lane names, never Unreal's names (host, project, level, actors) or the native error, and the SHOTZ BRIDGE's only
 * StruKture's own settings and codes, never SHOTZ's names or the native error.
 */
import type { ShowFix } from '../showCheckStore';
import type { CheckDef, ShowCtx } from './types';
import { inSetList, nameList, plural, skip, songSubject, subject } from './util';
import type { UnrealRefusalCode, UnrealRow } from '../unrealProtocol';
// a STANDBY leaves Arena LIVE and TEST LIVE off by design: they are judged on the LIVE computer [0.43.0]
import { backupStandsDown } from './backup';
import { tdTcSent, tdTimecodeGap } from './tdTimecodeGap';

const AREA = 'INTEGRATIONS' as const;

/** a host or compiler line, as a clause: no trailing full stop, at most 80 characters */
const clause = (s: string) => {
  const t = s.trim().replace(/[.\s]+$/, '');
  return t.length > 80 ? `${t.slice(0, 79)}…` : t;
};

/** the set-list songs with Arena clips, effect windows or bindings, in set-list order */
const arranged = (c: ShowCtx) => c.songs.list.filter((s) => c.integrations.arena.arranged.includes(s.id));

const songName = (c: ShowCtx, id: string | null) => c.songs.list.find((s) => s.id === id)?.name ?? 'the playing song';

const openTimeline: ShowFix = {
  label: 'OPEN RESOLUME TIMELINE', help: 'Open RESOLUME TIMELINE, where the playing song\'s Arena clips, its deck and LIVE ON / OFF are.', show: { panel: 'resolumeTimeline' },
};

// ---- TOUCHDESIGNER BRIDGE [Strukture Timeline]

/** used this session, in the desktop app, and not a STANDBY (only the LIVE computer writes to TouchDesigner) */
const tdGate = (c: ShowCtx) => c.native && c.integrations.touchdesigner.used && !backupStandsDown(c);
const openTd = (help: string): ShowFix => ({ label: 'OPEN TOUCHDESIGNER BRIDGE', help, show: { panel: 'touchdesigner' } });
const TD_BAKE_FIX = openTd('Open TOUCHDESIGNER BRIDGE, where BAKE writes a song\'s lanes into its scene in TouchDesigner again and BAKE ALL does every song of the set list.');
/** the set-list songs among `ids`, in set-list order */
const tdSongsOf = (c: ShowCtx, ids: readonly string[]) => c.songs.list.filter((s) => ids.includes(s.id));

// ---- UNREAL BRIDGE [0.41.0]

const openUnrealSettings = (help: string): ShowFix => ({ label: 'OPEN SETTINGS › UNREAL BRIDGE', help, show: { settings: 'unreal' } });
const openUnreal = (row: UnrealRow, help: string): ShowFix => ({ label: 'OPEN UNREAL BRIDGE', help, show: { panel: 'unreal', unrealRow: row } });

// ---- BLENDER BRIDGE [0.72.0]

const openBlenderSettings = (help: string): ShowFix => ({ label: 'OPEN SETTINGS › BLENDER BRIDGE', help, show: { settings: 'blender' } });
const openBlender = (row: UnrealRow, help: string): ShowFix => ({ label: 'OPEN BLENDER BRIDGE', help, show: { panel: 'blender', blenderRow: row } });

const UNREAL_SETTINGS_FIX = 'Open Settings › UNREAL BRIDGE, where the bridge\'s network, port and beacon are set and its Status line says what failed.';
const UNREAL_LIVE_FIX = 'Open UNREAL BRIDGE at TEST LIVE, where the line says what Unreal reports once a second.';
const UNREAL_CONNECTION_FIX = 'Open UNREAL BRIDGE at its connection row: the address Unreal connects to, the token to copy, and the last connection it refused.';

/** What the native server says of a refusal, as a clause — its numbers are the server's (UnrealBridgeServer.h limits). */
const UNREAL_REFUSED: Partial<Record<UnrealRefusalCode, string>> = {
  'auth-timeout': 'it did not finish pairing within 4 s',
  'auth-wait': 'it sent too many wrong tokens and waits 60 s',
  busy: 'eight Unreal computers are watching already',
  // refused only before pairing: a first line over the 4 KiB a hello may take
  'too-big': 'its first line was over 4 KB',
  'bad-json': 'what it sent was not the bridge\'s JSON',
};
/** an Unreal is connected while its last hello is this recent (s): UNREAL_HEARD_SEC — only unrealProtocol.ts's types come in, so the registry stays pure */
const HEARD_SEC = 3;
/** a refusal older than this is history, not why TEST LIVE reaches nothing now (s) */
const UNREAL_REFUSED_RECENT_SEC = 30;
/** Unreal has not applied values for this long while it still says hello: the editor is busy (ms) */
const UNREAL_NOT_DRAWING_MS = 3000;
/** A following Unreal that applies none of the lanes (its hello not live): why, as far as StruKture's side tells, and what to do */
const UNREAL_IDLE: Record<'no-song' | 'lanes' | 'unreal', [string, string]> = {
  'no-song': ['no song is open in StruKture, so there are no lanes to play', 'Open a song in the set list.'],
  lanes: ['the lanes of the song that plays have not reached it (they are over 4 MB as JSON, or still on their way)', 'The LOG under unreal says when a song\'s lanes are too big: fewer keys or fewer lanes.'],
  unreal: ['StruKture Link says it is not applying them (no clock sample yet, or a setting of its own)', 'Look at StruKture Link on the Unreal computer.'],
};

// ---- SHOTZ BRIDGE [0.51.0]

/** the USER GUIDE's SHOTZ BRIDGE chapter: SHOTZ_BRIDGE_GUIDE_ANCHOR (settings/shotzBridgeSettings.ts, which this pure module does not import) */
export const SHOTZ_GUIDE = 'shotz-bridge--shotz-follows-the-playhead-and-cuts-cameras-0510';
// a fix opens the guide's chapter, not Settings › SHOTZ BRIDGE: get_show_check hands every target to MCP's show tool,
// which has no SHOTZ tab (no MCP surface for the bridge yet)
const openShotzGuide = (help: string): ShowFix => ({ label: 'SHOTZ BRIDGE GUIDE', help, show: { guide: SHOTZ_GUIDE } });
const SHOTZ_SETTINGS_FIX = 'Open the USER GUIDE at the SHOTZ BRIDGE: Settings › SHOTZ BRIDGE sets its network and port, and its Status line says what failed.';
const SHOTZ_TOKEN_FIX = 'Open the USER GUIDE at the SHOTZ BRIDGE: its With BACKUP steps give both computers one token — ⧉ COPY TOKEN here, Set token there.';

export const INTEGRATIONS_CHECKS: CheckDef[] = [
  {
    id: 'arena-not-connected', area: AREA, title: 'Songs have Arena clips, but Arena is not connected', severity: 'problem', reads: ['songs', 'integrations'],
    // every song's RESOLUME TIMELINE loads at open: `arranged` covers the whole set list
    gate: (c) => c.native && c.integrations.arena.arranged.length > 0,
    run: (c) => {
      const a = c.integrations.arena;
      if (a.connected || a.connecting) return null;
      const songs = arranged(c);
      const one = songs.length === 1;
      // the connection's own error, never the store's sticky last error (a connected Arena with one says nothing)
      const said = a.statusError ? ` Arena's last answer: ${clause(a.statusError)}.` : '';
      return {
        detail: `${nameList(songs.map((s) => s.name))} ${one ? 'launches clips or drives' : 'launch clips or drive'} parameters in Arena, but StruKture is not connected, so nothing reaches Arena. Nothing connects at start — CONNECT after every launch.${said}`,
        subjects: songs.map((s) => songSubject(s, inSetList(s))),
        fix: a.host
          ? { label: 'CONNECT', help: `Connect to Arena at ${a.host} — the same as CONNECT in RESOLUME BROWSER.`, act: 'arena-connect' }
          : { label: 'OPEN RESOLUME BROWSER', help: 'Open RESOLUME BROWSER, where you type Arena\'s address and CONNECT (Arena › Preferences › Webserver must be on).', show: { panel: 'resolumeBrowser' } },
      };
    },
    graceMs: 10000,
  },
  {
    id: 'arena-live-off', area: AREA, title: 'RESOLUME TIMELINE LIVE is off', severity: 'warning', reads: ['songs', 'integrations', 'transport'],
    gate: (c) => c.native && c.integrations.arena.connected && c.songs.activeOk && !!c.songs.playingId && c.integrations.arena.arranged.includes(c.songs.playingId) && !backupStandsDown(c),
    needs: ['arenaCompile'],
    run: (c) => {
      const a = c.integrations.arena;
      if (a.live || a.busy || a.arming) return null;
      const name = songName(c, c.songs.playingId);
      const title = `RESOLUME TIMELINE LIVE is off for ${name}`;
      if (a.deckConflict) {
        const deck = a.conflictDeck && a.conflictDeck !== 'another deck' ? `Arena deck ${a.conflictDeck}` : 'another Arena deck';
        return { severity: 'problem', reason: 'deck', title, detail: `LIVE cannot go on: ${name}'s clips are on ${deck}, which is not selected in Arena. Select that deck in Arena, then switch LIVE on.`, fix: openTimeline };
      }
      // a deep run compiles the playing song's program while stopped; every run, deep or not, gets that compile back while
      // E holds the song, so a refusal stays a problem between deep runs (never "switch LIVE on", which Arena would
      // refuse). After a KEYFRAMES change since — an edit, or only a redraw — it may be gone: it says so, still a problem.
      // Arena's catalog read again since (a fix made in Arena) is compiled again by the next run while stopped: while
      // playing it stays a problem (LIVE is off for a song that plays), stopped and not compiled yet it is NOT CHECKED
      const issues = c.needs.arenaIssues ?? [];
      if (issues.length > 0) {
        const moved = c.needs.arenaCatalogMoved;
        if (moved && !c.transport.playing) return skip(`Arena's composition changed since LIVE was last checked for ${name}, which may have fixed what it would refuse — the next check while stopped compiles it again`);
        const first = `${clause(issues[0])}${issues.length > 1 ? ` (and ${plural(issues.length - 1, 'more issue')})` : ''}`;
        const was = `At the last check LIVE would have been refused for ${name}: ${first}.`;
        return {
          severity: 'problem', reason: 'refused', title, fix: openTimeline,
          detail: moved
            ? `${was} Arena's composition changed since, which may have fixed it — it is checked again once the transport stops; if it still holds, fix it in RESOLUME TIMELINE, then switch LIVE on.`
            : c.needs.arenaIssuesStale
              ? `${was} KEYFRAMES changed since, which may have fixed it — CHECK NOW while stopped compiles it again; if it still holds, fix it in RESOLUME TIMELINE, then switch LIVE on.`
              : `LIVE would be refused for ${name}: ${first}. Fix it in RESOLUME TIMELINE, then switch LIVE on.`,
        };
      }
      // LIVE turns itself off at every song change
      return {
        severity: c.transport.playing ? 'problem' : 'warning', reason: 'off', title,
        detail: `LIVE is off for ${name}, so its Arena clips will not launch — switch LIVE on for this song.`,
        fix: { label: 'LIVE ON', help: `Arm Arena for ${name} — the same as LIVE in RESOLUME TIMELINE, which then opens.`, act: 'arena-live-on', show: { panel: 'resolumeTimeline' } },
      };
    },
    graceMs: 10000, resetOnSongChange: true,
  },
  {
    id: 'notch-live-not-reading', area: AREA, title: 'NOTCH BRIDGE TEST LIVE: Notch is not reading StruKture', severity: 'warning', reads: ['integrations'],
    gate: (c) => c.native && c.integrations.notch.live && !backupStandsDown(c),
    run: (c) => {
      const l = c.integrations.notch.link;
      // a link that did not open, or no read from the StruKture Link node within 3 s (NotchLinkServer)
      const why = l?.running === false ? 'its port 47910 is held by another program' : l?.running && !l.notchConnected ? 'no Notch has read it in the last 3 s' : null;
      if (!why) return null;
      return {
        reason: l?.running === false ? 'port' : 'unread',
        detail: `TEST LIVE is on, but ${why}, so the lanes do not reach Notch. Open the _WORK copy with its StruKture Link node (NOTCH BRIDGE › PREPARE makes it).`,
        fix: { label: 'OPEN NOTCH BRIDGE', help: 'Open NOTCH BRIDGE, where TEST LIVE runs and PREPARE writes the _WORK copy with its StruKture Link node.', show: { panel: 'notch' } },
      };
    },
    graceMs: 10000, live: true,
  },
  {
    id: 'unreal-bridge-not-listening', area: AREA, title: 'UNREAL BRIDGE is not listening', severity: 'warning', reads: ['integrations'],
    gate: (c) => c.native && c.integrations.unreal.on,
    // the native code says why it did not listen; its error text never enters (only the code, the port and the adapter)
    run: (c) => {
      const u = c.integrations.unreal;
      const fix = openUnrealSettings(UNREAL_SETTINGS_FIX);
      const where = u.address ? `the adapter at ${u.address}` : 'any adapter';
      if (!u.running) {
        switch (u.errorCode) {
          // these three can clear by themselves: StruKture tries to start again every 5 s while the switch is on
          // (UNREAL_START_RETRY_MS, which this pure module does not import)
          case 'interface-missing':
            return { reason: 'adapter', fix, detail: `The UNREAL BRIDGE is switched on for ${u.address ? `the network adapter at ${u.address}` : u.interfaceName ? `the network adapter ${u.interfaceName}` : 'a network adapter'}, but this computer has no such address now (the cable is out, or the network gave it another one), so no Unreal can connect. StruKture tries again every 5 s — plug the cable in, or pick the show network's adapter in Settings › UNREAL BRIDGE.` };
          case 'port-in-use':
            return { reason: 'port', fix, detail: `The UNREAL BRIDGE is switched on, but another program already answers on port ${u.port}, so no Unreal can reach StruKture there. StruKture tries again every 5 s — close that program, or pick another port in Settings › UNREAL BRIDGE and type the same one in StruKture Link.` };
          case 'port-reserved':
            return { reason: 'port', fix, detail: `The UNREAL BRIDGE is set to port ${u.port}, which its own beacon uses, so it does not listen. Pick another port in Settings › UNREAL BRIDGE.` };
          case 'no-interface':
            return { reason: 'network', fix, detail: 'The UNREAL BRIDGE is switched on but no network is picked, so it does not listen. Pick the show network in Settings › UNREAL BRIDGE.' };
          default: {
            // listen-failed is tried again; no code yet (the first answer not in) is not
            const pick = u.errorCode === 'listen-failed' ? 'StruKture tries again every 5 s — or pick' : 'Pick';
            return { reason: 'port', fix, detail: `The UNREAL BRIDGE is switched on, but port ${u.port} did not open on ${where} — another program may hold it — so no Unreal can connect. ${pick} another port in Settings › UNREAL BRIDGE, and type the same one in StruKture Link.` };
          }
        }
      }
      // Windows' category of the chosen adapter: a Public network blocks the Unreal computer unless StruKture is allowed there too
      if (u.category === 'public') {
        return {
          severity: 'info', title: 'UNREAL BRIDGE listens on a Public network', reason: 'public', fix,
          detail: `The bridge listens on ${u.interfaceName || where}, which Windows files as a Public network: unless StruKture is allowed on Public networks, the Unreal computer's connection times out. Allow it under Windows Security › Firewall & network protection › Allow an app through firewall › StruKture.`,
        };
      }
      if (u.beaconOn && !u.beaconRunning && !u.beaconWaiting) {
        return {
          severity: 'info', title: 'UNREAL BRIDGE beacon is not sending', reason: 'beacon', fix,
          detail: `The bridge listens, but its beacon on UDP ${u.beaconPort} is not going out, so StruKture Link's list does not show this computer. Unreal can still connect to the address typed in: ${u.address ? `${u.address}:${u.port}` : `this computer's address, port ${u.port}`}.`,
        };
      }
      return null;
    },
    graceMs: 10000,
  },
  {
    id: 'unreal-live-not-reading', area: AREA, title: 'UNREAL BRIDGE TEST LIVE: Unreal is not reading StruKture', severity: 'warning', reads: ['integrations'],
    gate: (c) => c.native && c.integrations.unreal.live && !backupStandsDown(c),
    run: (c) => {
      const u = c.integrations.unreal;
      // a bridge that does not listen is unreal-bridge-not-listening's
      if (!u.running) return null;
      const connection = openUnreal('connection', UNREAL_CONNECTION_FIX);
      if (u.paired && u.heardAgoSec <= HEARD_SEC) {
        const live = openUnreal('live', UNREAL_LIVE_FIX);
        // Follow off first: a plugin that does not follow applies nothing, so its last apply only grows older — that is
        // the switch to flip, not a busy editor. "Not drawing" only of one whose hello says it applies the lanes (live),
        // as the host's own LOG event is
        if (!u.following) {
          return { reason: 'not-following', fix: live, detail: 'TEST LIVE is on and Unreal is connected, but StruKture Link is not following StruKture (its Follow is off in Unreal), so the actors do not move with the music. Switch Follow on in StruKture Link.' };
        }
        if (u.applying && u.appliedAgoMs > UNREAL_NOT_DRAWING_MS) {
          // Infinity: its hellos report no apply at all since it connected
          const since = Number.isFinite(u.appliedAgoMs) ? `for ${Math.round(u.appliedAgoMs / 1000)} s` : 'since it connected';
          return { reason: 'not-drawing', fix: live, detail: `TEST LIVE is on and Unreal is connected, but it has not drawn the lanes ${since} — the editor is busy (a level load, a shader compile or a dialog) — so the actors do not move with the music. Look at the Unreal computer.` };
        }
        // following, but its hello says it applies nothing (live false): it holds its pose — not a busy editor
        if (u.idleMs > UNREAL_NOT_DRAWING_MS) {
          const why = UNREAL_IDLE[u.idleWhy || 'unreal'];
          const since = Number.isFinite(u.idleMs) ? ` for ${Math.round(u.idleMs / 1000)} s` : '';
          return { reason: 'not-applying', fix: live, detail: `TEST LIVE is on and Unreal follows, but it has applied none of the lanes${since} — ${why[0]} — so the actors hold their pose. ${why[1]}` };
        }
        if (u.fake) {
          return {
            severity: 'info', reason: 'test-client', fix: openUnreal('connection', 'Open UNREAL BRIDGE at its connection row, where the Unreal driving the panel is marked TEST CLIENT until StruKture Link connects.'),
            detail: 'TEST LIVE is on, but the Unreal driving the panel is the test client (unreal_bridge_fake.py), which moves nothing. Close it on the Unreal computer and connect StruKture Link.',
          };
        }
        return null;
      }
      // nobody reads: a recent refusal says why, else no hello at all
      if (u.refusedCode && u.refusedAgoSec <= UNREAL_REFUSED_RECENT_SEC) {
        const settings = openUnrealSettings('Open Settings › UNREAL BRIDGE, where the bridge token is shown with COPY — StruKture Link on the Unreal computer needs it once.');
        switch (u.refusedCode) {
          case 'auth':
            return { reason: 'refused', fix: settings, detail: 'TEST LIVE is on, but the Unreal that tried to connect was refused — its bridge token is not this computer\'s — so the lanes do not reach Unreal. Paste the token from Settings › UNREAL BRIDGE into StruKture Link.' };
          case 'auth-network':
            return { reason: 'refused', fix: openUnrealSettings('Open Settings › UNREAL BRIDGE, where the bridge\'s network is picked and Allow routed computers lets in an Unreal behind a router or VPN.'), detail: 'TEST LIVE is on, but the Unreal that tried to connect was refused — it is not on the show network — so the lanes do not reach Unreal. Connect it to the show network, or tick Allow routed computers in Settings › UNREAL BRIDGE if it reaches StruKture through a router or VPN.' };
          case 'version':
            return { reason: 'refused', fix: connection, detail: 'TEST LIVE is on, but the Unreal that tried to connect was refused — its StruKture Link speaks another version of the bridge — so the lanes do not reach Unreal. Update StruKture Link or StruKture so both are of the same release.' };
          default: {
            const phrase = UNREAL_REFUSED[u.refusedCode];
            return { reason: 'refused', fix: connection, detail: `TEST LIVE is on, but the Unreal that tried to connect was refused${phrase ? ` (${phrase})` : ''}, so the lanes do not reach Unreal. The LOG under unreal says what happened.` };
          }
        }
      }
      return {
        reason: 'silent', fix: connection,
        detail: `TEST LIVE is on, but no Unreal has said hello in the last ${HEARD_SEC} s, so the lanes do not reach Unreal. In Unreal: Tools › StruKture Link › UNREAL BRIDGE — Paste the bridge token and Connect to ${u.address ? `${u.address}:${u.port}` : `this computer, port ${u.port}`}.`,
      };
    },
    // the test client is a fact the moment it pairs, not a state to wait out
    graceMs: (f) => (f.reason === 'test-client' ? 0 : 10000), live: true,
  },
  {
    id: 'unreal-missing-actors', area: AREA, title: 'Unreal cannot find the actors of some lanes', severity: 'warning', reads: ['integrations'],
    // a test client's level is not the show's: what it cannot find says nothing
    gate: (c) => c.native && c.integrations.unreal.on && c.integrations.unreal.paired && !c.integrations.unreal.fake,
    // `missing` holds only lanes UNREAL BRIDGE made or Unreal bound before (the song's record), so a Notch lane such as
    // "Orbit Camera › FOV" is never named
    run: (c) => {
      const u = c.integrations.unreal;
      if (u.heardAgoSec > HEARD_SEC || !u.missing.length) return null;
      const n = u.missing.length;
      const names = u.missing.map((l) => l.name);
      return {
        detail: n === 1
          ? `Unreal finds no actor for the lane ${names[0]} in its level, so that lane moves nothing — in TEST LIVE or in a bake. Rename the lane to an actor the level has (CREATE LANES lists them), or open the level that has it.`
          : `Unreal finds no actor for ${plural(n, 'lane')} — ${nameList(names)} — in its level, so they move nothing, in TEST LIVE or in a bake. Rename them to actors the level has (CREATE LANES lists them), or open the level that has them.`,
        subjects: u.missing.map((l) => subject('lane', l.id, l.name, { label: 'SHOW LANE', help: `Select the lane ${l.name} in KEYFRAMES — rename it there to an actor of Unreal's level.`, show: { lane: l.id } })),
        fix: openUnreal('bindings', 'Open UNREAL BRIDGE at its BINDINGS: every lane Unreal binds, what it drives and the ones whose actor it cannot find.'),
      };
    },
    graceMs: 10000, live: true, resetOnSongChange: true,
  },
  {
    id: 'unreal-bake-stale', area: AREA, title: 'Lanes changed after their bake into Unreal', severity: 'warning', reads: ['songs', 'integrations'],
    gate: (c) => c.native && c.integrations.unreal.baked.length > 0,
    // the stamp hashes the baked lanes of the exact body flushed for the bake, and records TIMECODE's rate; moods never make it stale
    run: (c) => {
      const stale = c.songs.list.flatMap((s) => {
        const b = c.integrations.unreal.baked.find((x) => x.songId === s.id && x.stale);
        return b && b.stale ? [{ s, stale: b.stale, at: b.at, bakedAt: b.bakedAt ?? b.at }] : [];
      });
      if (!stale.length) return null;
      const subjects = stale.map(({ s }) => songSubject(s, inSetList(s, 'make it the active song, then BAKE in UNREAL BRIDGE')));
      const fix = openUnreal('bake', 'Open UNREAL BRIDGE at its BAKE row, which writes the active song\'s lanes into a Level Sequence in Unreal again.');
      // each song's bake starts its own stretch: a new bake that went stale again is a new finding, not the old one
      const episodes = stale.map(({ s, bakedAt }) => `${s.id}@${bakedAt}`);
      if (stale.length === 1) {
        const { s, stale: why, at } = stale[0];
        // BAKE bakes the song the transport holds: that one needs no "make it the active song"
        const again = s.id === c.songs.playingId ? 'BAKE again in UNREAL BRIDGE.' : `Make ${s.name} the active song and BAKE again in UNREAL BRIDGE.`;
        return {
          reason: why, subjects, fix, episodes,
          detail: why === 'fps'
            ? `${s.name} was baked into Unreal at ${at} at the frame rate TIMECODE had then; TIMECODE runs at another rate now, so its keys sit between the show's frames. ${again}`
            : `The lanes of ${s.name} changed after its bake into Unreal at ${at}, so its Level Sequence plays the old animation. ${again}`,
        };
      }
      const anyFps = stale.some((x) => x.stale === 'fps');
      return {
        reason: 'songs', subjects, fix, episodes,
        detail: `The lanes of ${nameList(stale.map(({ s }) => s.name))} changed after their bakes into Unreal${anyFps ? ', or were baked at another frame rate' : ''}, so their Level Sequences play the old animation. Make each the active song and BAKE again in UNREAL BRIDGE.`,
      };
    },
    // counted at once, as the panel's BAKE row says BAKE again at once: a stamp never flaps (only a new bake, or an undo
    // back to the baked keys, clears it) [0.41.0]
    graceMs: 0,
  },
  {
    id: 'blender-bridge-not-listening', area: AREA, title: 'BLENDER BRIDGE is not listening', severity: 'warning', reads: ['integrations'],
    gate: (c) => c.native && c.integrations.blender.on,
    // the native code says why; its error text never enters
    run: (c) => {
      const b = c.integrations.blender;
      const fix = openBlenderSettings('Open Settings › BLENDER BRIDGE, where the bridge\'s network and port are set and its Status line says what failed.');
      if (!b.running) {
        switch (b.errorCode) {
          case 'interface-missing':
            return { reason: 'adapter', fix, detail: 'The BLENDER BRIDGE is switched on for a network adapter this computer does not have now (the cable is out, or the network gave it another address), so no Blender can connect. StruKture tries again every 5 s. For a Blender on this computer, pick THIS COMPUTER ONLY in Settings › BLENDER BRIDGE.' };
          case 'port-in-use':
            return { reason: 'port', fix, detail: `The BLENDER BRIDGE is switched on, but another program already answers on port ${b.port}, so no Blender can connect. StruKture tries again every 5 s: close that program, or pick another port in Settings › BLENDER BRIDGE.` };
          case 'no-interface':
            return { reason: 'network', fix, detail: 'The BLENDER BRIDGE is switched on but no network is picked, so it does not listen. Pick THIS COMPUTER ONLY, or the other computer\'s network, in Settings › BLENDER BRIDGE.' };
          default:
            return { reason: 'port', fix, detail: `The BLENDER BRIDGE is switched on, but port ${b.port} did not open, so no Blender can connect. Pick another port in Settings › BLENDER BRIDGE.` };
        }
      }
      if (b.category === 'public') {
        return {
          severity: 'info', title: 'BLENDER BRIDGE listens on a Public network', reason: 'public', fix,
          detail: `The bridge listens on ${b.interfaceName || 'an adapter'}, which Windows files as a Public network: unless StruKture is allowed on Public networks, a Blender on another computer cannot connect. Allow it under Windows Security › Firewall & network protection › Allow an app through firewall › StruKture.`,
        };
      }
      return null;
    },
    graceMs: 10000,
  },
  {
    id: 'blender-live-not-following', area: AREA, title: 'BLENDER BRIDGE TEST LIVE: Blender is not following StruKture', severity: 'warning', reads: ['integrations'],
    gate: (c) => c.native && c.integrations.blender.live && !backupStandsDown(c),
    run: (c) => {
      const b = c.integrations.blender;
      if (!b.running) return null;                             // blender-bridge-not-listening's
      const live = openBlender('live', 'Open BLENDER BRIDGE at TEST LIVE, where the line says what Blender reports once a second.');
      const connection = openBlender('connection', 'Open BLENDER BRIDGE at its connection row, which says what to do in Blender and the last connection it refused.');
      if (b.paired && b.heardAgoSec <= HEARD_SEC) {
        if (b.applying && b.appliedAgoMs > UNREAL_NOT_DRAWING_MS) {
          return { reason: 'not-drawing', fix: live, detail: `TEST LIVE is on and Blender is connected, but it has not moved ${Number.isFinite(b.appliedAgoMs) ? `for ${Math.round(b.appliedAgoMs / 1000)} s` : 'since it connected'}: it is busy (a render, a file load or a dialog). Look at Blender.` };
        }
        if (b.idleMs > UNREAL_NOT_DRAWING_MS) {
          const why = b.idleWhy === 'no-song' ? 'no song is open in StruKture' : b.idleWhy === 'lanes' ? 'the song\'s lanes have not reached it (over 4 MB, or still on their way)' : 'none of this song\'s lanes drives anything in the open file, or it has no clock yet';
          return { reason: 'not-applying', fix: live, detail: `TEST LIVE is on and Blender is connected, but nothing in the scene follows: ${why}. LINKED LANES in BLENDER BRIDGE shows what each lane drives.` };
        }
        return b.fake ? { severity: 'info', reason: 'test-client', fix: connection, detail: 'TEST LIVE is on, but a test program is connected in Blender\'s place, and it moves nothing. Close it, and Blender takes over.' } : null;
      }
      if (b.refusedCode && b.refusedAgoSec <= UNREAL_REFUSED_RECENT_SEC) {
        if (b.refusedCode === 'auth') return { reason: 'refused', fix: openBlenderSettings('Open Settings › BLENDER BRIDGE, where the bridge token is shown with COPY.'), detail: 'TEST LIVE is on, but the Blender that tried to connect was refused: its token is not this computer\'s. Paste the token from Settings › BLENDER BRIDGE in Blender: the 3D view\'s sidebar › StruKture › Connection.' };
        if (b.refusedCode === 'version') return { reason: 'refused', fix: connection, detail: 'TEST LIVE is on, but the Blender that tried to connect was refused: its StruKture Link add-on is of another release. Install the add-on that came with this StruKture (Settings › BLENDER BRIDGE › REVEAL ADD-ON).' };
        return { reason: 'refused', fix: connection, detail: 'TEST LIVE is on, but the Blender that tried to connect was refused, so nothing in the scene moves. BLENDER BRIDGE\'s connection row and the LOG under blender say why.' };
      }
      return { reason: 'silent', fix: connection, detail: `TEST LIVE is on, but no Blender has answered in the last ${HEARD_SEC} s, so nothing moves. Start Blender with the StruKture Link add-on: it connects by itself, and its StruKture tab (press N in the 3D view) says what it is waiting for.` };
    },
    graceMs: (f) => (f.reason === 'test-client' ? 0 : 10000), live: true,
  },
  {
    id: 'blender-missing-values', area: AREA, title: 'Blender cannot find what some lanes drive', severity: 'warning', reads: ['integrations'],
    // a test client's scene is not the show's
    gate: (c) => c.native && c.integrations.blender.on && c.integrations.blender.paired && !c.integrations.blender.fake,
    run: (c) => {
      const b = c.integrations.blender;
      const n = b.missing.length;
      if (!n) return null;
      const names = b.missing.map((l) => l.name);
      return {
        reason: 'missing',
        detail: `The file open in Blender has nothing for ${n === 1 ? `the lane ${names[0]}, so it moves` : `${plural(n, 'lane')} — ${nameList(names)} — so they move`} nothing, in TEST LIVE or in a bake. Open the file that has the objects, give a renamed object its name back, or right-click the value in Blender › Link to a StruKture lane.`,
        subjects: b.missing.map((l) => subject('lane', l.id, l.name, { label: 'SHOW LANE', help: `Select the lane ${l.name} in KEYFRAMES.`, show: { lane: l.id } })),
        fix: openBlender('bindings', 'Open BLENDER BRIDGE at LINKED LANES: every lane that drives something in the open file, and the ones whose value Blender cannot find.'),
      };
    },
    graceMs: 10000, live: true, resetOnSongChange: true,
  },
  {
    id: 'blender-bake-stale', area: AREA, title: 'Lanes changed after their bake into Blender', severity: 'warning', reads: ['songs', 'integrations'],
    gate: (c) => c.native && c.integrations.blender.baked.length > 0,
    run: (c) => {
      const stale = c.songs.list.flatMap((s) => {
        const b = c.integrations.blender.baked.find((x) => x.songId === s.id && x.stale);
        return b ? [{ s, fps: b.stale === 'fps', at: b.at, bakedAt: b.bakedAt ?? b.at }] : [];
      });
      if (!stale.length) return null;
      const one = stale.length === 1 ? stale[0] : null;
      return {
        reason: one ? (one.fps ? 'fps' : 'lanes') : 'songs',
        subjects: stale.map(({ s }) => songSubject(s, inSetList(s, 'make it the active song, open its file in Blender, then BAKE in BLENDER BRIDGE'))),
        fix: openBlender('bake', 'Open BLENDER BRIDGE at its BAKE row, which writes the active song\'s lanes into Blender as keyframes again.'),
        // each song's bake starts its own stretch: a new bake that went stale again is a new finding, not the old one
        episodes: stale.map(({ s, bakedAt }) => `${s.id}@${bakedAt}`),
        detail: one
          ? one.fps
            ? `${one.s.name} was baked into Blender at ${one.at} at the frame rate TIMECODE had then; TIMECODE runs at another rate now. BAKE it again in BLENDER BRIDGE.`
            : `The lanes of ${one.s.name} changed after its bake into Blender at ${one.at}, so its keyframes there play the old animation. BAKE it again in BLENDER BRIDGE.`
          : `The lanes of ${nameList(stale.map(({ s }) => s.name))} changed after their bakes into Blender${stale.some((x) => x.fps) ? ', or were baked at another frame rate' : ''}, so their keyframes there play the old animation. BAKE each again in BLENDER BRIDGE.`,
      };
    },
    graceMs: 0,
  },
  {
    id: 'shotz-bridge-not-listening', area: AREA, title: 'SHOTZ BRIDGE is not listening', severity: 'warning', reads: ['integrations'],
    gate: (c) => c.native && c.integrations.shotz.on,
    // the native code says why it did not listen; its error text never enters (only the code, the port and the adapter)
    run: (c) => {
      const z = c.integrations.shotz;
      const fix = openShotzGuide(SHOTZ_SETTINGS_FIX);
      const adapter = z.address ? `the network adapter at ${z.address}` : z.interfaceName ? `the network adapter ${z.interfaceName}` : 'a network adapter';
      if (!z.running) {
        switch (z.errorCode) {
          // these three clear by themselves: StruKture tries to start again every 5 s while the switch is on (SHOTZ_RETRY_START_CODES)
          case 'interface-missing':
            return { reason: 'adapter', fix, detail: `The SHOTZ BRIDGE is switched on for ${adapter}, but this computer has no such address now (the cable is out, or the network gave it another one), so no SHOTZ can connect. StruKture tries again every 5 s — plug the cable in, or pick the show network's adapter in Settings › SHOTZ BRIDGE.` };
          case 'port-in-use':
            return { reason: 'port', fix, detail: `The SHOTZ BRIDGE is switched on, but another program already answers on port ${z.port}, so no SHOTZ can reach StruKture there. StruKture tries again every 5 s — close that program, or pick another port in Settings › SHOTZ BRIDGE and type the same one in SHOTZ.` };
          case 'port-refused':
            return { reason: 'port', fix, detail: `The SHOTZ BRIDGE is set to port ${z.port}, which another part of StruKture or a program beside it uses, so it does not listen. Pick another port in Settings › SHOTZ BRIDGE — its Status says whose port it is — and type the same one in SHOTZ.` };
          case 'no-interface':
            return { reason: 'network', fix, detail: 'The SHOTZ BRIDGE is switched on but no network is picked, so it does not listen. Pick the network in Settings › SHOTZ BRIDGE.' };
          default: {
            // listen-failed is tried again; no code yet (the first answer not in) is not
            const pick = z.errorCode === 'listen-failed' ? 'StruKture tries again every 5 s — or pick' : 'Pick';
            return { reason: 'port', fix, detail: `The SHOTZ BRIDGE is switched on, but port ${z.port} did not open — another program may hold it — so no SHOTZ can connect. ${pick} another port in Settings › SHOTZ BRIDGE, and type the same one in SHOTZ.` };
          }
        }
      }
      if (z.adapterDown) {
        return { reason: 'adapter', fix, detail: `The SHOTZ BRIDGE listens, but ${adapter} went down (the cable is out, or the network gave it another address), so only a SHOTZ on this computer can connect until it is back. StruKture listens there again by itself — plug the cable in, or pick the show network's adapter in Settings › SHOTZ BRIDGE.` };
      }
      // Windows' category of the chosen adapter: a Public network blocks the SHOTZ computer unless StruKture is allowed there too
      if (z.category === 'public') {
        return {
          severity: 'info', title: 'SHOTZ BRIDGE listens on a Public network', reason: 'public', fix,
          detail: `The bridge listens on ${z.interfaceName || adapter}, which Windows files as a Public network: unless StruKture is allowed on Public networks, the SHOTZ computer's connection times out. Allow it under Windows Security › Firewall & network protection › Allow an app through firewall › StruKture.`,
        };
      }
      return null;
    },
    graceMs: 10000,
  },
  {
    id: 'shotz-bridge-backup', area: AREA, title: 'SHOTZ BRIDGE with BACKUP: switch it on on the other computer too', severity: 'info', reads: ['integrations'],
    // BACKUP copies none of the bridge's settings and does not take it over: each computer runs its own (protocol section 8)
    gate: (c) => c.native && c.integrations.shotz.on && c.backup.on,
    run: () => ({
      reason: 'backup', fix: openShotzGuide(SHOTZ_TOKEN_FIX),
      detail: 'BACKUP is on, and each computer runs its own SHOTZ BRIDGE: BACKUP copies none of its settings and does not take it over. Switch it on on the other computer too, with the same token (⧉ COPY TOKEN here, Set token there), and add both computers in SHOTZ, so SHOTZ follows whichever is LIVE.',
    }),
  },
  {
    id: 'audioslice-lanes-down', area: AREA, title: 'AudioSlice lanes are not arriving', severity: 'warning', reads: ['integrations', 'routes'],
    gate: (c) => c.native && c.integrations.audioSlice.on,
    // the status is polled every 2.5 s; SHOW CHECK never configures AudioSlice
    run: (c) => {
      const a = c.integrations.audioSlice;
      const p = a.port;
      const routes = c.routes.userOn.filter((r) => r.curve.startsWith('ext:audioslice.')).length;
      const quiet = a.lastOscAgeMs >= 2000;
      const zero = routes ? ` Meanwhile ${plural(routes, 'route')} on AudioSlice lanes ${routes === 1 ? 'sends' : 'send'} 0.` : '';
      let reason: string;
      let detail: string;
      if (!a.portOpen) {
        const shared = c.integrations.oscIn.prefOn && c.integrations.oscIn.port === p;
        reason = 'port';
        detail = `StruKture's listen port ${p} is not open, so no AudioSlice lane can arrive${shared ? ' — OSC COMMANDS › INCOMING uses the same port' : ''}.${zero}`;
      } else if (a.reachable === false && quiet) {
        reason = 'down';
        detail = `AudioSlice is not running — no answer and no lanes.${zero}`;
      } else if (a.reachable && quiet && (a.ourOutput === null || a.ourOutput.port !== p || a.ourOutput.lanes < a.ourOutput.expected)) {
        reason = 'setup';
        detail = `AudioSlice runs, but is not set up to send StruKture's lanes — CONFIGURE AUDIOSLICE in Settings › PLUGINS.${zero}`;
      } else if (a.reachable && a.keepingUp === false) {
        reason = 'behind';
        detail = 'AudioSlice runs, but it is falling behind the audio, so its lanes arrive late.';
      } else return null;
      return {
        severity: routes ? 'problem' : 'warning', reason, detail,
        fix: { label: 'OPEN SETTINGS › PLUGINS', help: 'Open Settings › PLUGINS, where the AudioSlice listen port, its status line and CONFIGURE AUDIOSLICE are.', show: { settings: 'plugins' } },
      };
    },
    graceMs: 10000, live: true,
  },
  // DISGUISE BRIDGE [0.50.0]
  {
    id: 'disguise-not-connected', area: AREA, title: 'DISGUISE BRIDGE: Designer does not answer', severity: 'warning', reads: ['integrations'],
    gate: (c) => c.native && (c.integrations.disguise.live || c.integrations.disguise.follow === 'api') && !backupStandsDown(c),
    run: (c) => {
      const d = c.integrations.disguise;
      if (d.connected) return null;
      const what = d.live && d.follow === 'api' ? 'LIVE and FOLLOW are' : d.live ? 'LIVE is' : 'FOLLOW (API) is';
      return {
        reason: d.live ? 'live' : 'follow',
        detail: `${what} on, but Designer does not answer StruKture, so ${d.live ? 'the linked fields do not follow the lanes' : 'Designer’s transport does not follow StruKture'}. Open Designer, or check the host and port in DISGUISE BRIDGE.`,
        fix: { label: 'OPEN DISGUISE BRIDGE', help: 'Open DISGUISE BRIDGE, where CONNECT reaches Designer and LIVE and FOLLOW are switched.', show: { panel: 'disguise' } },
      };
    },
    graceMs: 10000, live: true,
  },
  {
    id: 'disguise-live-not-receiving', area: AREA, title: 'DISGUISE BRIDGE LIVE: Designer receives no OSC', severity: 'warning', reads: ['integrations'],
    gate: (c) => c.native && c.integrations.disguise.live && !backupStandsDown(c),
    // the OSC device's own receiving flag, from the poll; LIVE has had five seconds to send
    run: (c) => {
      const d = c.integrations.disguise;
      if (!d.connected || d.oscReceiving !== false || d.liveForMs < 5000) return null;
      return {
        detail: 'LIVE is on, but Designer’s OSC device on the LIVE port has received nothing, so the linked fields hold their last value. Check that the ROUTING destination “Disguise Bridge” is on and points at Designer’s computer, and that the port matches its OSC device.',
        fix: { label: 'OPEN DISGUISE BRIDGE', help: 'Open DISGUISE BRIDGE, where LIVE’s OSC port is set (LIVE sets the device up again when switched off and on).', show: { panel: 'disguise' } },
      };
    },
    graceMs: 10000, live: true,
  },
  {
    id: 'disguise-bake-stale', area: AREA, title: 'Lanes changed after their bake into Designer', severity: 'warning', reads: ['songs', 'integrations'],
    gate: (c) => c.native && c.integrations.disguise.bakeStale === true && !!c.integrations.disguise.bakedSongId,
    run: (c) => {
      const s = c.songs.list.find((x) => x.id === c.integrations.disguise.bakedSongId);
      if (!s) return null;
      return {
        subjects: [songSubject(s, inSetList(s, 'BAKE again in DISGUISE BRIDGE'))],
        detail: `The lanes of ${s.name} (or its bindings, moods or START AT) changed after its bake into Designer, so its “- StruKture” copy plays the old animation. BAKE again in DISGUISE BRIDGE.`,
        fix: { label: 'OPEN DISGUISE BRIDGE', help: 'Open DISGUISE BRIDGE, whose BAKE writes the song’s lanes onto its Designer track’s copy again.', show: { panel: 'disguise' } },
      };
    },
    graceMs: 0,
  },
  // TOUCHDESIGNER BRIDGE [Strukture Timeline]: the component plays the scenes it holds from timecode without StruKture;
  // these say when what it holds, or the clock it plays them by, is not the show
  {
    id: 'td-not-connected', area: AREA, title: 'TOUCHDESIGNER BRIDGE: TouchDesigner does not answer', severity: 'warning', reads: ['integrations'],
    gate: tdGate,
    run: (c) => {
      if (c.integrations.touchdesigner.connected) return null;
      return {
        detail: 'The TOUCHDESIGNER BRIDGE was used this session, but the Strukture Timeline component in TouchDesigner does not answer StruKture, so nothing tells whether its scenes match the set list, and BAKE and SEND TIMES cannot reach it. TouchDesigner still plays the scenes it holds from timecode. Open the project with the component and switch its Server on, or check the host, port and PIN in TOUCHDESIGNER BRIDGE.',
        fix: openTd('Open TOUCHDESIGNER BRIDGE, where ⚙ CONNECTION sets the host, port and PIN and CONNECT reaches the Strukture Timeline component.'),
      };
    },
    graceMs: 10000, live: true,
  },
  {
    id: 'td-bake-stale', area: AREA, title: 'Scenes in TouchDesigner are older than their lanes', severity: 'warning', reads: ['integrations', 'songs'],
    gate: tdGate,
    run: (c) => {
      const songs = tdSongsOf(c, c.integrations.touchdesigner.stale);
      if (!songs.length) return null;
      const why = 'lanes, bindings or scene COMP changed after the bake, its read-back did not match, or TouchDesigner now runs at another frame rate than it was baked at';
      return {
        subjects: songs.map((s) => songSubject(s)), fix: TD_BAKE_FIX,
        detail: songs.length === 1
          ? `The scene of ${songs[0].name} in TouchDesigner is not what its lanes make now — its ${why} — so TouchDesigner plays the old animation. BAKE it again in TOUCHDESIGNER BRIDGE.`
          : `The scenes of ${nameList(songs.map((s) => s.name))} in TouchDesigner are not what their lanes make now — their ${why} — so TouchDesigner plays the old animation. BAKE them again, or BAKE ALL, in TOUCHDESIGNER BRIDGE.`,
      };
    },
    // counted at once, as the panel's state chip says STALE at once
    graceMs: 0,
  },
  {
    id: 'td-bake-incomplete', area: AREA, title: 'Scenes in TouchDesigner play without some of their lanes', severity: 'problem', reads: ['integrations', 'songs'],
    gate: tdGate,
    run: (c) => {
      const inc = c.integrations.touchdesigner.incomplete;
      const songs = tdSongsOf(c, inc.map((x) => x.songId));
      if (!songs.length) return null;
      const lanes = (id: string) => inc.find((x) => x.songId === id)?.lanes ?? [];
      const shown = songs.slice(0, 3).map((s) => (songs.length === 1 ? nameList(lanes(s.id)) : `${s.name} (${nameList(lanes(s.id))})`)).join('; ');
      const more = songs.length > 3 ? ` (+${songs.length - 3} more)` : '';
      return {
        subjects: songs.map((s) => songSubject(s)),
        fix: openTd('Open TOUCHDESIGNER BRIDGE, whose inspector names each lane the last bake left out and why — an operator or parameter TouchDesigner does not have, one in export or expression mode, another kind now.'),
        detail: songs.length === 1
          ? `The last bake of ${songs[0].name} left bound lanes out — ${shown} — because TouchDesigner could not take them, so its scene plays without them. Fix them in TouchDesigner or LINK them again, then BAKE in TOUCHDESIGNER BRIDGE.`
          : `The last bakes of ${plural(songs.length, 'song')} left bound lanes out — ${shown}${more} — because TouchDesigner could not take them, so those scenes play without them. Fix them in TouchDesigner or LINK them again, then BAKE in TOUCHDESIGNER BRIDGE.`,
      };
    },
    graceMs: 0,
  },
  {
    id: 'td-song-not-baked', area: AREA, title: 'Songs with a scene that TouchDesigner does not hold', severity: 'warning', reads: ['integrations', 'songs'],
    gate: tdGate,
    run: (c) => {
      const songs = tdSongsOf(c, c.integrations.touchdesigner.notBaked);
      if (!songs.length) return null;
      return {
        subjects: songs.map((s) => songSubject(s)), fix: TD_BAKE_FIX,
        detail: songs.length === 1
          ? `${songs[0].name} has a scene in TOUCHDESIGNER BRIDGE, but TouchDesigner does not hold it, so nothing of it plays there when its timecode comes (a song with no linked lane still bakes: its scene COMP switches on). BAKE it in TOUCHDESIGNER BRIDGE.`
          : `${nameList(songs.map((s) => s.name))} have scenes in TOUCHDESIGNER BRIDGE, but TouchDesigner does not hold them, so nothing of them plays there when their timecode comes (a song with no linked lane still bakes: its scene COMP switches on). BAKE ALL in TOUCHDESIGNER BRIDGE.`,
      };
    },
    graceMs: 0,
  },
  {
    id: 'td-stray-scenes', area: AREA, title: 'TouchDesigner holds scenes of songs no longer in the set list', severity: 'warning', reads: ['integrations', 'songs'],
    gate: tdGate,
    run: (c) => {
      const strays = c.integrations.touchdesigner.strays;
      if (!strays.length) return null;
      const hit = tdSongsOf(c, strays.map((x) => x.overlaps).filter((x): x is string => !!x));
      const n = strays.length === 1 ? 'a scene of a song' : `${strays.length} scenes of songs`;
      const fix = openTd('Open TOUCHDESIGNER BRIDGE, which lists the scenes of songs no longer in the set list (NOT IN SET LIST): REMOVE takes one out, and BAKE ALL names them, then removes them once you confirm.');
      if (hit.length) {
        return {
          severity: 'problem', reason: 'overlaps', subjects: hit.map((s) => songSubject(s)), fix,
          detail: `TouchDesigner holds ${n} no longer in the set list, and ${strays.filter((x) => x.overlaps).length === 1 ? 'one starts' : 'they start'} inside the time of ${nameList(hit.map((s) => s.name))}, so TouchDesigner can play the old scene there instead. REMOVE ${strays.length === 1 ? 'it' : 'them'} in TOUCHDESIGNER BRIDGE, or BAKE ALL (it names them and removes them once you confirm).`,
        };
      }
      return {
        reason: 'held', fix,
        detail: `TouchDesigner holds ${n} no longer in the set list. ${strays.length === 1 ? 'It plays' : 'They play'} whenever timecode reaches ${strays.length === 1 ? 'its' : 'their'} Start TC. REMOVE ${strays.length === 1 ? 'it' : 'them'} in TOUCHDESIGNER BRIDGE, or BAKE ALL (it names them and removes them once you confirm).`,
      };
    },
    graceMs: 0,
  },
  {
    id: 'td-scene-missing', area: AREA, title: 'TouchDesigner is missing a scene COMP or a bound parameter', severity: 'problem', reads: ['integrations', 'songs'],
    gate: tdGate,
    run: (c) => {
      const miss = c.integrations.touchdesigner.missing;
      const songs = tdSongsOf(c, miss.map((m) => m.songId));
      if (!songs.length) return null;
      const items = songs.flatMap((s) => miss.filter((m) => m.songId === s.id).map((m) => ({ s, what: m.what })));
      const shown = items.slice(0, 3).map((x) => (songs.length === 1 ? x.what : `${x.s.name}: ${x.what}`)).join('; ');
      const more = items.length > 3 ? ` (+${items.length - 3} more)` : '';
      return {
        subjects: songs.map((s) => songSubject(s)),
        fix: openTd('Open TOUCHDESIGNER BRIDGE, where each scene shows its scene COMP, its TARGET and its lanes → parameters, with the ones TouchDesigner does not have marked.'),
        detail: songs.length === 1
          ? `TouchDesigner does not have what the scene of ${songs[0].name} uses — ${shown}${more} — so that part of the scene does not play. Add it in TouchDesigner, or pick or LINK it again in TOUCHDESIGNER BRIDGE, then BAKE.`
          : `TouchDesigner does not have what the scenes of ${plural(songs.length, 'song')} use — ${shown}${more} — so those parts do not play. Add them in TouchDesigner, or pick or LINK them again in TOUCHDESIGNER BRIDGE, then BAKE.`,
      };
    },
    graceMs: 10000,
  },
  {
    id: 'td-scene-overlap', area: AREA, title: 'A scene COMP in TouchDesigner holds another song\'s scene COMP', severity: 'problem', reads: ['integrations', 'songs'],
    gate: tdGate,
    // the songs' own assignments in StruKture: true with TouchDesigner away, and with a component that does not report it
    run: (c) => {
      const ov = c.integrations.touchdesigner.overlaps.filter((o) => tdSongsOf(c, [o.outer]).length && tdSongsOf(c, o.inner).length);
      if (!ov.length) return null;
      const name = (id: string) => c.songs.list.find((s) => s.id === id)?.name ?? id;
      const ids = [...new Set(ov.flatMap((o) => [o.outer, ...o.inner]))];
      const said = ov.slice(0, 3).map((o) => `the scene COMP of ${name(o.outer)} holds the scene COMP of ${nameList(o.inner.map(name))}`).join('; ');
      const more = ov.length > 3 ? ` (+${ov.length - 3} more)` : '';
      return {
        subjects: tdSongsOf(c, ids).map((s) => songSubject(s)),
        fix: openTd('Open TOUCHDESIGNER BRIDGE, where each song\'s SCENE COMP is set (PICK, or a path) and the set list marks the scene COMPs inside each other.'),
        detail: `In TOUCHDESIGNER BRIDGE ${said}${more}. TouchDesigner switches a scene COMP off while its song does not play, which switches off the scene inside it too — that scene can go black while it plays. Give each song a scene COMP of its own, side by side (songs may share one), then BAKE them.`,
      };
    },
    graceMs: 0,
  },
  {
    id: 'td-bindings-outside-scene', area: AREA, title: 'Lanes drive TouchDesigner operators outside their song\'s scene COMP', severity: 'problem', reads: ['integrations', 'songs'],
    gate: tdGate,
    // StruKture's own bindings (true with TouchDesigner away) and, while it answers, the channels TouchDesigner counts
    run: (c) => {
      const hits = c.integrations.touchdesigner.bindingsOutside.filter((x) => (x.lanes.length || x.td > 0) && tdSongsOf(c, [x.songId]).length);
      if (!hits.length) return null;
      const name = (id: string) => c.songs.list.find((s) => s.id === id)?.name ?? id;
      const one = (x: { songId: string; lanes: string[]; td: number }) => x.lanes.length
        ? `${name(x.songId)} (${x.lanes.length > 3 ? `${x.lanes.slice(0, 3).join(', ')} and ${x.lanes.length - 3} more` : nameList(x.lanes)})`
        : `${name(x.songId)} (${x.td} channel${x.td === 1 ? '' : 's'}, as TouchDesigner counts them)`;
      const said = hits.slice(0, 3).map(one).join('; ');
      const more = hits.length > 3 ? ` (+${hits.length - 3} more songs)` : '';
      return {
        subjects: tdSongsOf(c, hits.map((x) => x.songId)).map((s) => songSubject(s)),
        fix: openTd('Open TOUCHDESIGNER BRIDGE: the set list marks the songs whose lanes drive operators outside their scene COMP, and each lane says what it drives.'),
        detail: `In TOUCHDESIGNER BRIDGE lanes of ${said}${more} drive operators outside their song's scene COMP. TouchDesigner cooks and shows a song's scene COMP while it plays and can switch other COMPs off, so what those lanes drive may not cook or be on screen — the scene plays without them. Put those operators inside the scene COMP and LINK the lanes to them (giving a song another scene COMP moves its lanes along), then BAKE.`,
      };
    },
    graceMs: 0,
  },
  {
    id: 'td-gpu-hot', area: AREA, title: 'TouchDesigner\'s graphics card runs hot', severity: 'warning', reads: ['integrations'],
    gate: tdGate,
    // the component's own reading of the card (status.gpu.card), past load 90 %, VRAM 90 % or 85 °C
    run: (c) => {
      const hot = c.integrations.touchdesigner.gpuHot;
      if (!hot || !hot.why.length) return null;
      return {
        detail: `The graphics card TouchDesigner renders the scenes on runs at its limit — ${hot.why.join(', ')} — so the show output can drop frames or stall. Let TouchDesigner unload scenes that do not play (its GPU settings), lighten the heaviest scenes, or cool the computer.`,
        fix: openTd('Open TOUCHDESIGNER BRIDGE, whose title bar shows the card\'s load, VRAM and temperature, and each song\'s scene with its GPU state and memory.'),
      };
    },
    graceMs: 10000, live: true,
  },
  {
    // [0.63.1] TIMECODE OUT is saved with each project and starts off: a new project left the component waiting (LOST)
    // while td-not-locked, which speaks only while StruKture sends timecode, said nothing
    id: 'td-no-timecode', area: AREA, title: 'TouchDesigner waits for timecode StruKture does not send', severity: 'problem', reads: ['integrations', 'timecode', 'settings'],
    gate: tdGate,
    run: (c) => {
      const t = c.integrations.touchdesigner;
      if (!t.connected || !t.clock || !t.clockSource) return null;
      // Settings › TIMECODE's own switches, as the panel reads them (LTC OUT counts whatever its source); quiet while
      // StruKture chases another clock or another device was seen feeding the component: a stopped show clock is theirs
      const sent = tdTcSent(c.S, c.native && c.tc.gen >= 0);
      const gap = tdTimecodeGap({ source: t.clockSource, state: t.clock }, sent, { chasing: c.tc.chasing, elsewhere: t.clockElsewhere });
      if (!gap) return null;
      const elsewhere = 'If another device is the show\'s clock, nothing of it has reached TouchDesigner either.';
      if (gap === 'artnet') {
        return {
          reason: gap,
          detail: `The Strukture Timeline in TouchDesigner reads Art-Net timecode, but StruKture sends none — ART-NET OUT is off (each project keeps its own TIMECODE OUT, and a new project starts with it off) or no Generator runs — so its scenes do not follow the show. Switch Art-Net timecode out on, to the computer TouchDesigner runs on. ${elsewhere}`,
          fix: {
            label: 'TURN ON ART-NET TC OUT', act: 'td-artnet-tc-on', show: { panel: 'touchdesigner' },
            help: 'Switch Art-Net timecode out on (Settings › TIMECODE, kept with the project) to TouchDesigner\'s IP address — a broadcast address already set for the show network stays — and the show clock\'s Generator with it when none runs (with ART-NET OUT already on, only the show clock starts); then open TOUCHDESIGNER BRIDGE, whose title bar shows the timecode it reads.',
          },
        };
      }
      return {
        reason: gap,
        detail: `The Strukture Timeline in TouchDesigner reads LTC or MTC through its Timecode OP, but StruKture sends no timecode — every TIMECODE OUT is off (each project keeps its own, and a new project starts with them off) — so its scenes do not follow the show. Switch LTC OUT or MTC OUT on in Settings › TIMECODE, to the audio cable or MIDI port its Timecode OP reads. ${elsewhere}`,
        fix: { label: 'OPEN SETTINGS › TIMECODE', show: { settings: 'tc' }, help: 'Open Settings › TIMECODE, where LTC OUT and MTC OUT are switched on and their device or port picked.' },
      };
    },
    // a project opening, or TouchDesigner starting, leaves it a moment to lock
    graceMs: 5000, live: true,
  },
  {
    id: 'td-not-locked', area: AREA, title: 'TouchDesigner is not locked to StruKture\'s timecode', severity: 'problem', reads: ['integrations', 'timecode', 'transport', 'settings'],
    gate: tdGate, suppressedBy: ['td-no-timecode'],
    // SILENT sends nothing while stopped: TouchDesigner losing the timecode then is what it should do
    run: (c) => {
      const t = c.integrations.touchdesigner;
      if (!t.connected || !t.clock || t.clock === 'LOCKED' || !c.tc.tcOutAny) return null;
      if (!c.transport.playing && c.S.tcHold === false) return null;
      const sends = 'StruKture sends timecode with the songs\' TC offsets';
      // an ART-NET clock reads no Timecode OP: where StruKture's Art-Net goes is what to check [0.63.1]
      const reach = t.clockSource === 'artnet'
        ? `Check that ART-NET OUT sends to the computer TouchDesigner runs on — it sends to ${c.S.anHost}:${c.S.anPort || '6454'} — and that nothing else holds TouchDesigner's Art-Net port there.`
        : 'Check that its Timecode OP — an LTC In, MIDI In (MTC) or Timecode CHOP — gets StruKture\'s TIMECODE OUT.';
      const detail = t.clock === 'INTERNAL'
        ? `${sends}, but the Strukture Timeline in TouchDesigner runs on its own clock (Clock Source Internal or TouchDesigner Timeline), so its scenes do not follow the show. Set its Clock Source to Timecode in TouchDesigner.`
        : t.clock === 'LOST'
          ? `${sends}, but the Strukture Timeline in TouchDesigner reads none (LOST), so its scenes do not follow the show. ${reach}`
          : `${sends}, but the Strukture Timeline in TouchDesigner lost it and runs on by itself (FREEWHEEL) — its scenes stop following the show in a moment. ${reach}`;
      return {
        reason: t.clock.toLowerCase(), detail,
        fix: openTd('Open TOUCHDESIGNER BRIDGE, whose title bar shows the timecode TouchDesigner reads and whether it is LOCKED, FREEWHEEL or LOST.'),
      };
    },
    // a locate or the first frames of play leave TouchDesigner a moment to lock
    graceMs: 5000, live: true,
  },
  {
    id: 'td-times-differ', area: AREA, title: 'TouchDesigner plays scenes at other times than the set list', severity: 'problem', reads: ['integrations', 'songs'],
    gate: tdGate,
    run: (c) => {
      const songs = tdSongsOf(c, c.integrations.touchdesigner.timesDiffer);
      if (!songs.length) return null;
      return {
        subjects: songs.map((s) => songSubject(s)),
        fix: openTd('Open TOUCHDESIGNER BRIDGE, where SEND TIMES sends the set list\'s order, every song\'s Start TC and its length to TouchDesigner, without a new bake.'),
        detail: songs.length === 1
          ? `TouchDesigner starts or ends the scene of ${songs[0].name} at another time than the set list (its TC offset, and its end or the next song's Start TC), so the scene plays at the wrong time or on into the next song. SEND TIMES in TOUCHDESIGNER BRIDGE sends the set list's times — no new bake is needed.`
          : `TouchDesigner starts or ends the scenes of ${nameList(songs.map((s) => s.name))} at other times than the set list (their TC offsets, and their ends or the next songs' Start TCs), so they play at the wrong time or on into the next song. SEND TIMES in TOUCHDESIGNER BRIDGE sends the set list's times — no new bake is needed.`,
      };
    },
    graceMs: 0,
  },
  {
    id: 'td-show-rate', area: AREA, title: 'TouchDesigner plays at another frame rate than the show\'s timecode', severity: 'warning', reads: ['integrations', 'settings'],
    gate: tdGate,
    run: (c) => {
      const t = c.integrations.touchdesigner;
      if (!t.connected || !t.showRate) return null;
      const f = (r: number) => String(Math.round(r * 1000) / 1000);
      const td = f(t.showRate.td), show = f(t.showRate.show);
      return {
        reason: `${td}/${show}`,
        detail: `The Strukture Timeline in TouchDesigner bakes and plays its scenes at ${td} fps (its Show Rate), but the set list's timecode runs at ${show}, so its scenes step on another frame grid than the timecode StruKture sends. Set SHOW RATE ${show} in TouchDesigner (SETTINGS › CLOCK), press MATCH there so it cooks one frame a show frame, then BAKE ALL in TOUCHDESIGNER BRIDGE.`,
        fix: openTd('Open TOUCHDESIGNER BRIDGE, which says TouchDesigner\'s Show Rate against the set list\'s timecode rate, and where BAKE ALL bakes every scene again once the Show Rate is set.'),
      };
    },
    graceMs: 0,
  },
  {
    id: 'osc-incoming-down', area: AREA, title: 'OSC COMMANDS › INCOMING is not listening', severity: 'warning', reads: ['integrations'],
    gate: (c) => c.native && c.integrations.oscIn.prefOn,
    // startIncoming leaves the preference on after a port that did not open
    run: (c) => {
      const o = c.integrations.oscIn;
      if (o.on && o.portOpen) return null;
      const shared = c.integrations.audioSlice.on && c.integrations.audioSlice.port === o.port;
      return {
        detail: `Commands other devices send to StruKture on UDP ${o.port} are not heard — the port did not open, and another program may hold it${shared ? ', or the AudioSlice lanes use the same port' : ''}. Pick another port in OSC COMMANDS › INCOMING.`,
        fix: { label: 'OPEN OSC COMMANDS', help: 'Open OSC COMMANDS on INCOMING, where the port StruKture listens on for commands is picked and switched on.', act: 'osc-incoming-view' },
      };
    },
    graceMs: 10000,
  },
];
