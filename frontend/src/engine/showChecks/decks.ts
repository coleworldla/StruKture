/**
 * SHOW CHECK › DECKS & LIVE [0.39.0] — DECK SYNC (its network ports, the network service, the adapter, the players,
 * joining, FOLLOW), the REALTIME capture and what reads it, MIX, Ableton Link and ESSENTIA. Desktop only: the browser
 * build has none of them. The host's own messages (DECK SYNC's, Link's, ESSENTIA's) are never echoed — each finding
 * says in StruKture's words what the state means.
 */
import type { PanelKey } from '@/dock/tree';
import type { ShowFix, ShowSubject } from '../showCheckStore';
import type { CheckDef, ShowCtx, ShowRoute } from './types';
import { inSetList, nameList, plural, skip, songSubject, STOP_FIRST, subject } from './util';
import { CAPTURE_PROBLEM, CAPTURE_WARN, ESS_BEHIND_PCT, ESS_WARN_PCT, heavySentence, LOAD_PROBLEM, LOAD_WARN, LTC_XRUN_PROBLEM, pct } from './machine';
// a STANDBY only listens to the players by design (joining is the LIVE computer's), and its adapter is its own [0.43.0]
import { backupStandsDown } from './backup';

const AREA = 'DECKS & LIVE' as const;

/** a slower read that came back empty (failed, or no answer within its timeout) */
const HOST_LATE = 'the host did not answer in time — CHECK NOW again';

const openDeckSync = (where: string): ShowFix => ({ label: 'OPEN DECK SYNC', help: `Open DECK SYNC, ${where}.`, show: { panel: 'decksync' } });

const retryDeckSync = (thenShow: boolean): ShowFix => ({
  label: 'RETRY DECK SYNC', help: 'Send DECK SYNC\'s settings to the host again, which retries its network ports. Nothing in the show changes.',
  act: 'decksync-retry', disabledWhilePlaying: STOP_FIRST.djnet, ...(thenShow ? { show: { panel: 'decksync' as const } } : {}),
});

/** the players on the network (MIX's decks 21 / 22 are what the capture hears, not players) */
const players = (c: ShowCtx) => (c.decks.snap?.decks ?? []).filter((d) => !d.mix);
/** user routes that read a deck: the DECK· waveform sources and DECK ESS· */
const deckRoutes = (c: ShowCtx) => c.routes.userOn.filter((r) => r.curve.startsWith('deck:') || r.curve.startsWith('deckess:'));
/** MIX's own decks (deckMatch MIX_PLAYER / MIX_NEXT_PLAYER): the MIX· and MIX 2· sources read them, never a player */
const MIX_DECKS = new Set(['21', '22']);
/** the deck a DECK· / DECK ESS· route reads: a player number, 'f' (the followed deck) or MIX's 21 / 22 */
const deckSel = (r: ShowRoute) => r.curve.replace(/^deck(ess)?:/, '').split(':')[0];
/**
 * pickDeck: FOLLOW (and DECK· on the followed deck) under ON AIR or MASTER falls back to what MIX hears while no player
 * has a track, and MIX mode takes only that — set to a player, it follows that player alone, whatever MIX hears.
 */
const mixStandsIn = (c: ShowCtx) => c.ds.mix && c.ds.mode !== 'player';
/**
 * The deck routes that read nothing while no player is on the network: a player's own (DECK 2·, deck:<n>:…) and the
 * followed deck's (deck:f:…) unless MIX stands in for it (deckForSel). MIX's own decks need no player — while LISTEN TO
 * THE MIX is on: with it off they send 0 as well (mixDecks() has none).
 */
function playerRoutes(c: ShowCtx): ShowRoute[] {
  return deckRoutes(c).filter((r) => {
    const sel = deckSel(r);
    return !(MIX_DECKS.has(sel) && c.ds.mix) && !(sel === 'f' && mixStandsIn(c));
  });
}
/** DECK SYNC FOLLOW starts the songs (tc.deckFollow, from the settings alone so a timecode slice that failed cannot hide it) */
const deckFollow = (c: ShowCtx) => c.native && c.ds.follow && (c.ds.on || c.ds.mix);
/** the adapter DECK SYNC joins through on this computer: while BACKUP is on, the one the machine overlay keeps for it [0.43.0] */
const dsIface = (c: ShowCtx) => (c.backup.on && c.backup.machineIface !== null ? c.backup.machineIface : c.ds.iface);

/** What reads the REALTIME capture. `S.natOsc` is not one: published lanes fall back to the song while it is off. */
interface Consumer { key: string; label: string; panel: PanelKey; panelName: string; where: string }
function captureConsumers(c: ShowCtx): Consumer[] {
  const out: Consumer[] = [];
  if (c.ds.mix) out.push({ key: 'mix', label: 'DECK SYNC › MIX', panel: 'decksync', panelName: 'DECK SYNC', where: 'where LISTEN TO THE MIX, its capture input and INPUTS are set' });
  // a build without Essentia never reads the capture: ess-listen-down says so
  if (c.es.listen && c.decks.ess.available !== false) out.push({ key: 'essentia', label: 'ESSENTIA LISTEN', panel: 'essentia', panelName: 'ESSENTIA', where: 'where LISTEN analyses the capture live' });
  if (c.decks.liveRunning) out.push({ key: 'live', label: 'LIVE ANALYSIS', panel: 'live', panelName: 'LIVE ANALYSIS', where: 'which reads the capture\'s spectrum while it runs' });
  if (c.tc.engines.some((en) => en.on && /^LTC/.test(en.src))) out.push({ key: 'ltc', label: 'LTC timecode in', panel: 'timecode', panelName: 'TIMECODE', where: 'where the LTC (audio in) engine that reads the capture is set' });
  if (c.routes.userOn.some((r) => r.curve.startsWith('rt:'))) out.push({ key: 'rt', label: 'RT· routes', panel: 'routing', panelName: 'ROUTING', where: 'where the RT· routes read the capture\'s live lanes' });
  return out;
}

/**
 * What the capture starts the songs through: an LTC (audio in) engine that chases, or MIX as the deck FOLLOW starts the
 * songs from — in MIX mode, or ON AIR / MASTER with no player read (DECK SYNC off); FOLLOW on a player never takes what
 * MIX hears (ds-follow-misset says FOLLOW is dead then).
 */
function captureDrives(c: ShowCtx): { ltc: boolean; mix: boolean } {
  return {
    ltc: c.tc.engines.some((en) => en.on && /^LTC/.test(en.src) && en.chases),
    mix: c.ds.mix && c.ds.follow && (c.ds.mode === 'mix' || (!c.ds.on && c.ds.mode !== 'player')),
  };
}

/** "once" · "twice" · "5 times" */
const times = (n: number) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);

/** "input 3" / "inputs 3+4" from DECK SYNC › MIX's channel mask (bit n = input n + 1) */
function maskInputs(mask: number): string {
  const ins: number[] = [];
  for (let i = 0; i < 16; i++) if (mask & (1 << i)) ins.push(i + 1);
  return ins.length === 1 ? `input ${ins[0]}` : `inputs ${ins.join('+')}`;
}

const ESS = /^ess:/;
const DECK_ESS = /^deckess:/;

/**
 * ESS· routes follow LISTEN live (essSourceVal: live frames while it hears the capture, else the playing song's
 * analysis): LISTEN on in a build with Essentia. Not `hearing` — it is false in every silence (before doors, between
 * songs), and whether LISTEN runs at all is ess-listen-down's.
 */
const essListens = (c: ShowCtx) => c.es.listen && c.decks.ess.available !== false;

/** ESS· and DECK ESS· routes: both read ESSENTIA's song analyses (ESS· only while LISTEN hears nothing) */
function essSongRoutes(c: ShowCtx): ShowRoute[] {
  return c.routes.userOn.filter((r) => ESS.test(r.curve) || DECK_ESS.test(r.curve));
}

export const DECKS_CHECKS: CheckDef[] = [
  {
    id: 'ds-ports-busy', area: AREA, title: 'DECK SYNC cannot open its network ports', severity: 'problem', reads: ['settings', 'decks'],
    gate: (c) => c.native && c.ds.on,
    // the UDP 50000–50002 bind failed; the host retries it only on a configure
    run: (c) => (c.decks.snap?.state !== 'error' ? null : {
      detail: 'Another program on this computer holds DECK SYNC\'s network ports, so no player is read and FOLLOW has nothing to follow. Close it, then RETRY DECK SYNC.',
      fix: retryDeckSync(true),
    }),
    graceMs: 3000, live: true,
  },
  {
    id: 'ds-not-listening', area: AREA, title: 'DECK SYNC is on but not listening', severity: 'problem', reads: ['settings', 'decks'],
    gate: (c) => c.native && c.ds.on,
    run: (c) => {
      const s = c.decks.snap;
      const age = c.decks.snapAgeMs;
      if (s && s.running && s.enabled && age <= 5000) return null;
      // the poll swallows its errors and the settings are never pushed again: a stale snapshot stays stale
      if (s && age <= 5000) return { reason: 'stopped', detail: 'DECK SYNC\'s network service is not running, so decks and FOLLOW are frozen. RETRY DECK SYNC sends its settings to the host again.', fix: retryDeckSync(false) };
      const since = s && Number.isFinite(age) ? `for ${Math.round(age / 1000)} s` : 'yet';
      return { reason: 'stale', detail: `DECK SYNC has had no update from its network service ${since}, so decks and FOLLOW are frozen. RETRY DECK SYNC sends its settings to the host again.`, fix: retryDeckSync(false) };
    },
    suppressedBy: ['ds-ports-busy'], graceMs: 10000, live: true,
  },
  {
    id: 'ds-adapter-down', area: AREA, title: 'The network adapter chosen for DECK SYNC is not connected', severity: 'problem', reads: ['settings', 'decks'],
    // DECK SYNC's ports listen on every adapter; the chosen one is only where JOIN announces from (ProDjLinkService
    // pickInterfaceLocked) — listening only, it is never used
    gate: (c) => c.native && c.ds.on && c.ds.join && dsIface(c) !== '',
    needs: ['nets'],
    // by address only, so it reads the same on a Mac
    run: (c) => {
      const nets = c.needs.nets;
      if (!nets) return skip(HOST_LATE);
      const iface = dsIface(c);
      if (nets.length === 0 || nets.some((n) => n.up && n.address === iface)) return null;
      return {
        detail: `DECK SYNC joins the players through ${iface}, which no connected adapter has now, so it cannot join them: no track names or beat grids, and songs are matched by length alone. The players' network is unplugged or on another adapter — plug it in, or let DECK SYNC pick the adapter.`,
        fix: {
          label: 'ADAPTER AUTO', help: 'Set DECK SYNC › NETWORK › ADAPTER to AUTO: DECK SYNC then joins through the adapter on the players\' subnet. It re-opens the DJ network.',
          act: 'decksync-adapter-auto', show: { panel: 'decksync' }, disabledWhilePlaying: STOP_FIRST.djnet,
        },
      };
    },
    graceMs: 15000,
  },
  {
    id: 'ds-no-players', area: AREA, title: 'DECK SYNC sees no players', severity: 'problem', reads: ['settings', 'decks', 'routes'],
    gate: (c) => c.native && c.ds.on && !!c.decks.snap && c.decks.snap.state !== 'error',
    run: (c) => {
      if ((c.decks.snap?.devices ?? 0) > 0 || players(c).length > 0) return null;
      // MIX mode needs no player; ON AIR and MASTER fall back to what MIX hears; a player is never stood in for
      const follow = c.ds.follow && c.ds.mode !== 'mix' && !mixStandsIn(c);
      const counted = playerRoutes(c);
      const routes = counted.length > 0;
      const so = [follow && 'FOLLOW cannot start the show from the decks', routes && 'the DECK· routes send 0'].filter((x): x is string => !!x);
      const onPlayer = follow && c.ds.mix ? ` FOLLOW is set to player ${c.ds.player}: what LISTEN TO THE MIX hears stands in only for ON AIR and MASTER.` : '';
      // MIX's own decks count only with MIX off (playerRoutes)
      const mixOff = counted.some((r) => MIX_DECKS.has(deckSel(r))) ? ' The MIX· routes read what LISTEN TO THE MIX hears, and it is off.' : '';
      return {
        severity: follow ? 'problem' : routes ? 'warning' : 'info', reason: follow ? 'follow' : routes ? 'routes' : 'idle',
        detail: `No player or mixer is heard on the network${so.length ? `, so ${so.join(' and ')}` : ''}.${onPlayer}${mixOff} Power the players and cable this computer to their switch (or the mixer's LINK port).`,
        fix: openDeckSync('where the players on the network and the adapter DECK SYNC listens on show'),
      };
    },
    // joining takes ~3.6 s; a player drops 10 s after its last packet
    suppressedBy: ['ds-ports-busy', 'ds-not-listening', 'ds-adapter-down'], graceMs: 15000, holdMs: 12000, live: true,
  },
  {
    id: 'ds-not-joined', area: AREA, title: 'DECK SYNC hears the players but could not join them', severity: 'warning', reads: ['settings', 'decks'],
    gate: (c) => c.native && c.ds.on && c.ds.join && (c.decks.snap?.devices ?? 0) > 0 && !backupStandsDown(c),
    run: (c) => (c.decks.snap?.joined ? null : {
      detail: 'Without joining, StruKture cannot read track names and beat grids, so songs are matched by length alone and some players send no status. In DECK SYNC › NETWORK, set PLAYER № to AUTO or a free number and pick the adapter on the players\' network.',
      fix: openDeckSync('where NETWORK holds JOIN, PLAYER № and the adapter'),
    }),
    suppressedBy: ['ds-ports-busy', 'ds-not-listening', 'ds-adapter-down'], graceMs: 15000, live: true,
  },
  {
    id: 'ds-follow-misset', area: AREA, title: 'DECK SYNC FOLLOW has no deck to follow', severity: 'problem', reads: ['settings', 'decks'],
    gate: deckFollow,
    run: (c) => {
      const ds = c.ds;
      const fix = openDeckSync('where FOLLOW, the deck it follows and LISTEN TO THE MIX are set');
      // pickDeck in MIX mode takes only what MIX hears
      if (ds.mode === 'mix' && !ds.mix) {
        return { severity: 'problem', reason: 'mix', detail: 'FOLLOW is set to MIX, but LISTEN TO THE MIX is off, so there is never a deck to follow. Switch LISTEN TO THE MIX on, or set FOLLOW to ON AIR or MASTER.', fix };
      }
      // MIX alone (DECK SYNC off) reads no player, and pickDeck never gives a player's place to what MIX hears
      // (a TEST DECK [0.59.6] is read with DECK SYNC off: a rehearsal with one is not this problem)
      if (!ds.on && (ds.mode === 'player' || ds.mode === 'a' || ds.mode === 'b') && !players(c).some((d) => d.test)) {
        const what = ds.mode === 'player' ? `player ${ds.player}` : `designator ${ds.mode.toUpperCase()}`;
        return {
          severity: 'problem', reason: 'player-mix', fix,
          detail: `FOLLOW is set to ${what}, but DECK SYNC is off, so no player is read — and what LISTEN TO THE MIX hears stands in only for ON AIR and MASTER, never for a player. Set FOLLOW to MIX, ON AIR or MASTER, or switch DECK SYNC on.`,
        };
      }
      const on = [...new Set(players(c).map((d) => d.player))].sort((a, b) => a - b);
      if (!ds.on || ds.mode !== 'player' || on.length === 0 || on.includes(ds.player)) return null;
      return {
        severity: 'warning', reason: 'player',
        detail: `FOLLOW is set to player ${ds.player}, which is not on the network — DECK SYNC sees ${on.length === 1 ? 'player' : 'players'} ${nameList(on.map(String), 6)} — so nothing the decks play starts the show. Pick a player that is on, or set FOLLOW to ON AIR or MASTER.`,
        fix,
      };
    },
    graceMs: (f) => (f.reason === 'player' ? 20000 : 0), live: true,
  },
  {
    // [0.59.10] a song DECK SYNC knows only by its own name and length is a guess on the night: a rekordbox title unlike
    // the name is not recognised, one alike can be taken for another song (deckMatch.matchDeckTrack 'name' / 'length')
    id: 'ds-songs-unlinked', area: AREA, title: 'Set-list songs are not linked to the DJ\'s tracks', severity: 'warning', reads: ['settings', 'songs'],
    gate: (c) => deckFollow(c) && c.ds.on,
    run: (c) => {
      const loose = c.songs.present.filter((s) => !s.djLinked);
      if (!loose.length) return null;
      const one = loose.length === 1;
      return {
        title: `${plural(loose.length, 'set-list song')} ${one ? 'is' : 'are'} not linked to the DJ's tracks`,
        detail: `DECK SYNC knows ${nameList(loose.map((s) => s.name), 3)} only by ${one ? 'its' : 'their'} own name and length. A track whose rekordbox title reads differently is not recognised — FOLLOW pauses (or starts the filler) when the DJ plays it — and one that looks alike can be taken for the wrong song. IMPORT REKORDBOX XML in DECK SYNC links every song the DJ's collection holds; LINK on a deck row links one. A track that still cannot be told: ARM its deck in DECK VIEWER.`,
        subjects: loose.map((s) => songSubject(s)),
        fix: openDeckSync('where IMPORT REKORDBOX XML and each deck\'s LINK are'),
        also: { label: 'OPEN DECK VIEWER', help: 'Open DECK VIEWER, where each deck shows how its song was found (LINKED, BY TITLE, BY NAME, BY LENGTH) and has ARM… and ARM FROM SET LIST.', show: { panel: 'deckviewer' } },
      };
    },
  },
  {
    id: 'live-capture-needed', area: AREA, title: 'The audio capture is off', severity: 'problem', reads: ['settings', 'decks', 'timecode', 'routes'],
    gate: (c) => c.native && captureConsumers(c).length > 0,
    run: (c) => {
      const cap = c.decks.capture;
      if (cap.capturing && cap.active !== false) return null;
      const users = captureConsumers(c);
      const labels = users.map((u) => u.label);
      // "RT· routes" is a plural on its own
      const one = users.length === 1 && users[0].key !== 'rt';
      // the device list only as already listed: SHOW CHECK never asks the host for it again
      const reason = cap.status === 'model_error' ? 'model' : cap.source.startsWith('dev:') && cap.devices.length > 0 && !cap.devices.includes(cap.source) ? 'input' : 'off';
      const drives = captureDrives(c);
      const severity = drives.mix || c.decks.liveRunning || drives.ltc ? 'problem' : 'warning';
      const why = reason === 'model' ? 'will not start: its analysis model failed to load' : reason === 'input' ? 'is set to an input that is not connected' : 'is not running';
      const askers = [users.some((u) => u.key === 'mix') && 'MIX', users.some((u) => u.key === 'essentia') && 'ESSENTIA'].filter((x): x is string => !!x);
      const fallback = [users.some((u) => u.key === 'rt') && 'RT·', users.some((u) => u.key === 'essentia') && 'ESS·'].filter((x): x is string => !!x);
      const detail = `${nameList(labels, 3)} read${one ? 's' : ''} the live input, but the capture ${why}.`
        + (askers.length ? ` ${nameList(askers)} ${askers.length === 1 ? 'asks' : 'ask'} for the capture once and never again.` : '')
        + (severity === 'warning' && fallback.length ? ` Until it runs, ${nameList(fallback)} routes read each song's analysis.` : '');
      const fix: ShowFix = reason === 'model'
        ? { label: 'OPEN SETTINGS › MODELS & PROJECT', help: 'Open Settings › MODELS & PROJECT, where the PulseNet model is chosen — the capture starts once its model loads (or with the model OFF).', show: { settings: 'models' } }
        : reason === 'input'
          ? { label: 'OPEN SETTINGS › AUDIO', help: 'Open Settings › AUDIO, where the capture\'s input device is picked — plug the input back in, or pick one that is connected.', show: { settings: 'audio' } }
          : { label: 'START CAPTURE', help: 'Start the audio capture on the Settings › AUDIO input — the same as ● CAPTURE in REALTIME.', act: 'capture-start' };
      const subjects: ShowSubject[] = users.map((u) => subject('uses', u.key, u.label, { label: `OPEN ${u.panelName}`, help: `Open ${u.panelName}, ${u.where}.`, show: { panel: u.panel } }));
      return { severity, reason, title: `The audio capture is off — ${nameList(labels, 3)} ${one ? 'needs' : 'need'} it`, detail, subjects, fix };
    },
    // LTC (audio in) arms the capture asynchronously
    graceMs: 15000, live: true,
  },
  {
    id: 'mix-not-hearing', area: AREA, title: 'MIX is not hearing the mix', severity: 'problem', reads: ['settings', 'decks'],
    gate: (c) => c.native && c.ds.mix && c.decks.capture.capturing,
    run: (c) => {
      const fix = openDeckSync('where MIX shows what it hears and which capture inputs make the mix');
      const m = c.decks.mix;
      if (!m.listening && (m.status === 'the recogniser could not start' || m.status.startsWith('the host does not answer'))) {
        return { reason: 'recogniser', detail: 'MIX\'s recogniser is not running, so it cannot tell which set-list song is playing.', fix };
      }
      // MixFeatureTap averages the picked inputs: none the capture has → silence
      const n = Math.min(c.decks.capture.inputChannels, 16);
      const mask = c.ds.mixChannels;
      if (mask !== 0 && n > 0 && (mask & ((1 << n) - 1)) === 0) {
        return { reason: 'inputs', detail: `MIX listens to ${maskInputs(mask)}, which the capture does not have (it opened ${plural(c.decks.capture.inputChannels, 'input')}), so it hears silence — pick inputs the capture has in DECK SYNC › MIX › INPUTS.`, fix };
      }
      return null;
    },
    graceMs: 15000, live: true,
  },
  {
    id: 'link-not-working', area: AREA, title: 'Ableton Link is not working', severity: 'problem', reads: ['settings', 'decks'],
    gate: (c) => c.native && c.lk.on,
    run: (c) => {
      const l = c.decks.link;
      const lead = c.lk.mode === 'lead';
      const mode = lead ? 'LEAD' : 'FOLLOW';
      const fix = openDeckSync('where ABLETON LINK shows the session, its tempo and FOLLOW or LEAD');
      const clock = lead ? ' — other apps lose StruKture\'s clock' : '';
      if (l.built === false) {
        return { severity: lead ? 'problem' : 'warning', reason: 'build', title: `Ableton Link ${mode}: not in this build`, detail: `This build of StruKture has no Ableton Link${clock}.`, fix };
      }
      // the host's own message is not shown
      if (l.error !== '') {
        return { severity: lead ? 'problem' : 'warning', reason: 'host', title: `Ableton Link ${mode}: the host does not answer`, detail: `The host does not answer Ableton Link, so StruKture is not in the session${clock}.`, fix };
      }
      if (!l.built || l.peers > 0) return null;
      return {
        severity: lead || c.ds.mix ? 'warning' : 'info', reason: 'alone', title: `Ableton Link ${mode}: no other app in the session`,
        detail: lead
          ? 'No other app follows StruKture\'s clock yet — switch Link on in the apps that should.'
          : `No other app is in the Ableton Link session${c.ds.mix ? ', so MIX has no tempo to take' : ''} — switch Link on in the app that sets the tempo.`,
        fix,
      };
    },
    graceMs: (f) => (f.reason === 'alone' ? 20000 : 5000), live: true,
  },
  {
    id: 'ess-listen-down', area: AREA, title: 'ESSENTIA LISTEN is on but not running', severity: 'problem', reads: ['settings', 'decks', 'routes'],
    gate: (c) => c.native && c.es.listen,
    run: (c) => {
      const e = c.decks.ess;
      const severity = c.routes.userOn.some((r) => ESS.test(r.curve)) ? 'problem' : 'warning';
      if (e.available === false) {
        return {
          severity, reason: 'build', detail: 'This build has no Essentia. Switch LISTEN off and ESS· routes read each song\'s analysis.',
          fix: { label: 'LISTEN OFF', help: 'Switch ESSENTIA LISTEN off — the same as LISTEN in ESSENTIA. ESS· routes then read the active song\'s analysis at the playhead.', act: 'ess-listen-off' },
        };
      }
      // the capture being off, or silent before the music, is normal here (live-capture-needed has the first)
      if (!e.enabled && e.status !== '' && !e.status.startsWith('the capture is off') && !e.status.startsWith('no audio from the capture yet')) {
        return {
          severity, reason: 'start', detail: 'ESSENTIA LISTEN did not start, so ESS· routes do not follow the live input.',
          fix: { label: 'OPEN ESSENTIA', help: 'Open ESSENTIA, where LISTEN shows whether Essentia hears the capture and what it reads live.', show: { panel: 'essentia' } },
        };
      }
      return null;
    },
    graceMs: 10000, live: true,
  },
  {
    id: 'ess-songs-unanalysed', area: AREA, title: 'ESS· routes play songs ESSENTIA has not analysed', severity: 'warning', reads: ['settings', 'decks', 'routes', 'songs'],
    gate: (c) => c.native && essSongRoutes(c).length > 0,
    needs: ['essSongs'],
    run: (c) => {
      const routes = essSongRoutes(c);
      const songsOf = (r: ShowRoute) => (r.songId ? c.songs.present.filter((s) => s.id === r.songId) : c.songs.present);
      const fromEss = new Set(routes.filter((r) => ESS.test(r.curve)).flatMap(songsOf).map((s) => s.id));
      const fromDeck = new Set(routes.filter((r) => DECK_ESS.test(r.curve)).flatMap(songsOf).map((s) => s.id));
      const scope = c.songs.present.filter((s) => fromEss.has(s.id) || fromDeck.has(s.id));
      const state = (id: string) => c.decks.essSongs[id] ?? 'unknown';
      const none = scope.filter((s) => state(s.id) === 'none');
      const unknown = scope.filter((s) => state(s.id) === 'unknown');
      if (none.length === 0) return unknown.length ? skip(`ESSENTIA analyses of ${plural(unknown.length, 'song')} are not read yet — press CHECK NOW`) : null;
      const essNone = none.filter((s) => fromEss.has(s.id));
      const deckNone = none.filter((s) => fromDeck.has(s.id));
      // what counts leads: ESS· without LISTEN, DECK ESS· without PLAYER FALLBACK; then the notes — ESS· that read a
      // song only while LISTEN hears nothing, DECK ESS· that keep what the player tells
      const reason = essNone.length && !essListens(c) ? 'ess' : deckNone.length && !c.es.deckFallback ? 'deck' : essNone.length ? 'ess-listen' : 'deck-fallback';
      const lead = reason === 'ess' || reason === 'ess-listen' ? essNone : deckNone;
      const list = nameList(lead.map((s) => s.name));
      const them = lead.length === 1 ? 'it' : 'them';
      const why = `ESSENTIA has no analysis of ${them} (or it was made from different audio). Run ANALYZE ALL before doors.`;
      return {
        severity: reason === 'ess' || reason === 'deck' ? 'warning' : 'info', reason,
        title: reason === 'ess-listen' ? `ESS· routes have no song analysis to fall back on for ${plural(lead.length, 'song')}`
          : `${reason === 'ess' ? 'ESS·' : 'DECK ESS·'} routes play ${plural(lead.length, 'song')} ESSENTIA has not analysed`,
        detail: reason === 'ess' ? `During ${list} those routes send 0: ${why}`
          : reason === 'ess-listen' ? `ESS· routes follow ESSENTIA LISTEN live. Whenever it hears nothing (the capture off or silent) they read the playing song's analysis instead, and ESSENTIA has none of ${list} (or one made from different audio), so they send 0 then. ANALYZE ALL gives ${them} one.`
            : reason === 'deck-fallback' ? `When a deck plays ${list}, its DECK ESS· routes get only what the player tells (PLAYER FALLBACK) and the rest send 0: ${why}`
              : `When a deck plays ${list}, its DECK ESS· routes send 0: ${why}`,
        subjects: none.map((s) => songSubject(s, inSetList(s))),
        fix: {
          label: 'ANALYZE ALL', help: 'Analyse every set-list song ESSENTIA has no analysis of yet, one after another — the same as ANALYZE ALL in ESSENTIA, which then opens.',
          act: 'ess-analyze-all', show: { panel: 'essentia' }, disabledWhilePlaying: STOP_FIRST.heavy,
        },
      };
    },
  },
  {
    // the capture's own counters (machine health): the system-audio tap's gaps, frames the live analysis dropped, buffers
    // the input device lost — after the stream's first 5 s, a gap only after a snapshot that heard something [0.40.0]
    id: 'sys-capture-glitch', area: AREA, title: 'The audio capture is losing audio', severity: 'warning', reads: ['machine', 'decks', 'settings', 'timecode', 'routes'],
    gate: (c) => c.native && c.decks.capture.capturing && captureConsumers(c).length > 0,
    run: (c) => {
      const cap = c.machine.capture;
      const total = cap.gaps + cap.overflows + cap.xruns;
      if (!cap.running || total < CAPTURE_WARN) return null;
      const drives = captureDrives(c);
      const users = captureConsumers(c);
      const labels = users.map((u) => u.label);
      const one = users.length === 1 && users[0].key !== 'rt';
      const problem = c.routes.streaming && (drives.ltc || drives.mix) && total >= CAPTURE_PROBLEM;
      const parts = [
        cap.gaps > 0 && (!c.mac && !cap.juce ? `Windows' system-audio tap reported ${plural(cap.gaps, 'gap')}` : `the capture input reported ${plural(cap.gaps, 'gap')}`),
        cap.overflows > 0 && `StruKture's live analysis fell behind and dropped ${plural(cap.overflows, 'frame')}`,
        cap.xruns > 0 && `the input device${cap.device ? ` (${cap.device})` : ''} lost ${plural(cap.xruns, 'buffer')}`,
      ].filter((x): x is string => !!x);
      const effect = users.some((u) => u.key === 'ltc') ? ' — LTC timecode in can lose lock, and FOLLOW jumps'
        : users.some((u) => u.key === 'mix') ? ' — MIX can lose the song it recognised' : ` — ${one ? 'its' : 'their'} live values jump`;
      return {
        severity: problem ? 'problem' : 'warning', reason: problem ? 'starts' : 'lost',
        ...(problem ? { title: 'The audio capture is losing audio while it starts the songs' } : {}),
        detail: `In the last minute the capture lost audio ${times(total)}: ${nameList(parts, 3)}. ${nameList(labels, 3)} read${one ? 's' : ''} the live input${effect}. Another program taking the sound card, a device change or a computer that is too busy causes it.`,
        fix: { label: 'OPEN REALTIME', show: { panel: 'realtime' }, help: 'Open REALTIME, where the capture\'s input, its level and its status show.' },
        also: { label: 'OPEN SETTINGS › AUDIO', show: { settings: 'audio' }, help: 'Open Settings › AUDIO, where the capture\'s input device and its channels are picked.' },
      };
    },
    graceMs: 0, live: true,
  },
  {
    // the share of its time slot each audio callback of StruKture's own engine takes (the capture's JUCE device, LTC OUT
    // through the native engine), and LTC OUT's broken buffers while it sends [0.40.0]
    id: 'sys-audio-load', area: AREA, title: 'StruKture\'s audio engine is falling behind', severity: 'warning', reads: ['machine', 'decks', 'timecode', 'settings', 'routes'],
    gate: (c) => c.native && (c.decks.capture.capturing || (c.tc.nltc && !!c.S.tcOutOn)),
    run: (c) => {
      const m = c.machine;
      // the Windows system-audio tap has no callback of StruKture's: −1, nothing to judge
      const capLoad = c.decks.capture.capturing && m.capture.juce ? m.capture.load : -1;
      const ltcOn = c.tc.nltc && !!c.S.tcOutOn;
      const ltcLoad = ltcOn ? m.ltcOut.load : -1;
      const status = c.tc.nativeLtc.status;
      const ltcSending = ltcOn && status?.state === 'running' && (c.transport.playing || c.S.tcHold !== false);
      const xr = m.ltcOut.xruns;
      if (capLoad < 0 && ltcLoad < 0 && !ltcSending) return null;
      const maxLoad = Math.max(capLoad, ltcLoad);
      const xrProblem = ltcSending && xr >= LTC_XRUN_PROBLEM;
      const problem = c.routes.streaming && (maxLoad >= LOAD_PROBLEM || xrProblem);
      const xrHit = ltcSending && xr >= 1;
      if (!problem && maxLoad < LOAD_WARN && !xrHit) return null;
      const heavy: { who: string; load: number; ltc: boolean }[] = [];
      if (capLoad >= LOAD_WARN) heavy.push({ who: `The capture input${m.capture.device ? ` (${m.capture.device})` : ''}`, load: capLoad, ltc: false });
      if (ltcLoad >= LOAD_WARN) heavy.push({ who: `LTC OUT${status?.device ? ` (${status.device})` : ''}`, load: ltcLoad, ltc: true });
      const sentences: string[] = [];
      if (heavy.length) {
        sentences.push(`${heavy.map((h) => `${h.who} takes ${pct(h.load)} %`).join(' and ')} of ${heavy.length === 1 ? 'its' : 'their'} time slot in StruKture's audio engine — at 100 % it misses one and the sound breaks.`);
      }
      if (xrHit) sentences.push(`LTC OUT to ${status?.device || 'its device'} broke ${times(xr)} in the last minute: a follower reading it can lose lock for a moment (the TIMECODE panel's IN SYNC dot shows each jump it makes).`);
      const reason = problem ? (xrProblem ? 'xruns' : 'load') : xrHit ? 'xruns' : 'load';
      const ltcInvolved = xrHit || heavy.some((h) => h.ltc);
      return {
        severity: problem ? 'problem' : 'warning', reason,
        ...(problem ? { title: 'StruKture\'s audio engine is falling behind while the show runs' } : {}),
        detail: `${sentences.join(' ')} Close programs the show does not need.`,
        fix: ltcInvolved
          ? { label: 'OPEN SETTINGS › TIMECODE', show: { settings: 'tc' }, help: 'Open Settings › TIMECODE, where LTC OUT\'s device and its status line show.' }
          : { label: 'OPEN REALTIME', show: { panel: 'realtime' }, help: 'Open REALTIME, where the capture\'s input, its level and its status show.' },
      };
    },
    graceMs: (f) => (f.reason === 'xruns' ? 0 : 10000), holdMs: 30000, live: true,
  },
  {
    // ESSENTIA LISTEN's share of real time (useEssentia.cpu) and the audio it dropped (machine health) [0.40.0]
    id: 'ess-cpu-high', area: AREA, title: 'ESSENTIA LISTEN cannot keep up with the live input', severity: 'warning', reads: ['settings', 'decks', 'routes', 'machine'],
    gate: (c) => c.native && c.es.listen,
    run: (c) => {
      // not running: ess-listen-down speaks then
      if (!c.decks.ess.enabled) return null;
      const cpu = c.decks.ess.cpu;
      const sec = c.machine.essDroppedSec;
      const behind = cpu >= ESS_BEHIND_PCT || sec > 0;
      if (!behind && cpu < ESS_WARN_PCT) return null;
      const problem = behind && c.routes.streaming && c.routes.userOn.some((r) => ESS.test(r.curve));
      const detail = behind
        ? `ESSENTIA needs ${Math.round(cpu)} % of real time to analyse the capture${sec > 0 ? `, and it dropped ${sec.toFixed(1)} s of audio in the last minute` : ''}, so it falls behind: ESS· routes lag the music and skip.${heavySentence(c)} Close programs the show does not need, or switch LISTEN off — ESS· routes then read each song's analysis.`
        : `ESSENTIA needs ${Math.round(cpu)} % of real time to analyse the capture. Above 100 % it falls behind and ESS· routes lag the music. Close programs the show does not need.`;
      return {
        severity: problem ? 'problem' : 'warning', reason: behind ? 'behind' : 'near',
        ...(problem ? { title: 'ESS· routes lag the music — ESSENTIA LISTEN cannot keep up' } : {}),
        detail,
        fix: { label: 'OPEN ESSENTIA', show: { panel: 'essentia' }, help: 'Open ESSENTIA, where LISTEN shows the share of real time its analysis takes (the % CPU in its status line).' },
        also: { label: 'LISTEN OFF', act: 'ess-listen-off', help: 'Switch ESSENTIA LISTEN off — ESS· routes then read the playing song\'s analysis at the playhead, and the capture is no longer analysed live.' },
      };
    },
    graceMs: (f) => (f.reason === 'behind' ? 0 : 15000), holdMs: 30000, live: true,
  },
];
