/**
 * SHOW CHECK's fix buttons [0.39.0] — the one place SHOW CHECK changes the show, and only when the operator clicks.
 * Each action calls the function the app's own button calls, after checking the state it fixes still holds (else it
 * does nothing); the ones that restart the music, make another song active, re-open the DJ network or start a heavy
 * job refuse while the transport plays. One LOG line each, then SHOW CHECK looks again. MCP never runs these.
 */
import type { ShowAction, ShowFix } from './showCheckStore';

/** Actions that wait for the transport to stop, whatever the button says. */
export const DISABLED_WHILE_PLAYING: ReadonlySet<ShowAction> = new Set<ShowAction>(['relink', 'load-song', 'tempo-unity', 'output-music', 'decksync-retry', 'decksync-adapter-auto', 'ess-analyze-all', 'time-lyrics']);

/** Actions whose effect takes a few seconds to show (a port bind, a connection, a capture): looked at again at +3 s too. */
const SLOW: ReadonlySet<ShowAction> = new Set<ShowAction>(['decksync-retry', 'capture-start', 'arena-connect', 'arena-live-on', 'mtc-reopen', 'midi-start']);

type Args = NonNullable<ShowFix['args']>;

const songIndex = async (songId: string | undefined): Promise<number> => {
  if (!songId) return -1;
  const { useApp } = await import('@/store/app');
  return useApp.getState().songs.findIndex((s) => s.id === songId);
};

/**
 * Each action: true when it did something (the state it fixes still held), false when there was nothing to fix, or a
 * sentence when it cannot fix it from here — that is the LOG line, so a click is never answered by a success it did not have.
 */
const ACTIONS: Record<ShowAction, (args: Args) => Promise<boolean | string>> = {
  save: async () => {
    const { useProject } = await import('./projectStore');
    if (!useProject.getState().dirty) return false;
    const { saveProject } = await import('./project');
    await saveProject();
    return true;
  },
  'save-as': async () => {
    const { saveProjectAs } = await import('./project');
    await saveProjectAs();
    return true;
  },
  relink: async (a) => {
    const i = await songIndex(a.songId);
    if (i < 0) return false;
    const { relinkFor } = await import('@/shell/Drawer');
    await relinkFor(i);
    return true;
  },
  'load-song': async (a) => {
    const i = await songIndex(a.songId);
    if (i < 0) return false;
    const [{ allSongData }, { useApp }, songs] = await Promise.all([import('./state'), import('@/store/app'), import('./songs')]);
    if (allSongData().get(a.songId!)?.analysis) return false;
    // the highlighted song that did not load: loadSong ignores a click on the active song, activateSong loads it again
    if (i === useApp.getState().activeSong) await songs.activateSong(i); else songs.loadSong(i);
    return true;
  },
  'loop-off': async () => {
    const { useTransport, toggleLoop, transportGuardWhy, transportRefused } = await import('./clock');
    if (!useTransport.getState().loopOn) return false;
    if (transportRefused('LOOP')) return false;   // STANDBY: its own LOG line says why
    // FILLER [0.58.0]: ↻ LOOP is refused while a filler is the active entry (loop points belong to songs) — switching the
    // loop off sets no point, so the fix switches it off itself
    if (transportGuardWhy('LOOP')) useTransport.setState({ loopOn: false }); else toggleLoop();
    return true;
  },
  'listen-off': async () => {
    const { useStems, toggleStemSolo, clearStemMix } = await import('./stems');
    const solo = useStems.getState().solo;
    if (solo === null) return false;
    // one stem soloed: its own switch; several, or a mute [0.59.0]: back to the full mix
    const { solos, mutes } = useStems.getState();
    if (solos.length > 1 || mutes.length) clearStemMix(); else toggleStemSolo(solo);
    return true;
  },
  'tempo-unity': async () => {
    const { useTransport, setRateV } = await import('./clock');
    if (useTransport.getState().rateV === 100) return false;
    setRateV(100);
    return true;
  },
  'learn-off': async () => {
    const { useApp } = await import('@/store/app');
    if (useApp.getState().midiLearn === null) return false;
    useApp.getState().setMidiLearn(null);
    return true;
  },
  'midi-start': async () => {
    const { initMidi, midiStarted } = await import('./midi');
    if (midiStarted()) return false;
    initMidi();
    return true;
  },
  'output-music': async () => {
    const { useSettings } = await import('@/settings/settings');
    if (useSettings.getState().set.outCh === 'music') return false;
    useSettings.getState().update('outCh', 'music', 'Output channels');
    return true;
  },
  'generator-on': async () => {
    const tc = await import('./timecode');
    if (tc.outputEngineIndex() >= 0) return false;
    // a Generator already in a slot (switched off) first, else the first slot that is off — never an input that is on
    // (ensureShowClock, the TIMECODE panel's own switch [0.59.0])
    if (tc.ensureShowClock() < 0) return false;
    await tc.syncNative();
    return true;
  },
  'mtc-reopen': async () => {
    const [{ useSettings }, { reopenMtcOut, outputEngineIndex }] = await Promise.all([import('@/settings/settings'), import('./timecode')]);
    const out = useSettings.getState().set.mtcOut;
    if (!out || out === 'None') return false;
    // only the sending Generator's configure opens the port (syncNative): without one both configures leave it closed
    if (outputEngineIndex() < 0) return 'no Generator engine is switched on, so the MTC port is not opened — switch one on in TIMECODE, and MTC opens its port with it';
    await reopenMtcOut();
    return true;
  },
  'ltc-to-cable': async (a) => {
    if (!a.device?.name) return false;
    const [{ useSettings, ltcHeardWarning, nativeLtcHeardWarning }, { nativeLtcMode }] = await Promise.all([import('@/settings/settings'), import('./nativeLtc')]);
    const store = useSettings.getState();
    const native = nativeLtcMode();
    if (!store.set.tcOutOn || (native ? nativeLtcHeardWarning(store.set) : ltcHeardWarning(store.set)) === '') return false;
    if (native) store.update('tcOutNative', a.device.name, 'LTC device');
    else if (a.device.id) store.update('tcOutDev', a.device.id, 'LTC device');
    else return false;
    useSettings.getState().update('tcOutCh', 'both', 'LTC channel');
    return true;
  },
  'ltc-source-auto': async () => {
    const { useSettings } = await import('@/settings/settings');
    if (useSettings.getState().set.tcOutSource === 'auto') return false;
    useSettings.getState().update('tcOutSource', 'auto', 'LTC source');
    return true;
  },
  'capture-start': async () => {
    const { useRealtime, startRealtimeCapture } = await import('./realtime');
    const R = useRealtime.getState();
    if (R.capturing && R.snapshot?.active !== false) return false;
    await startRealtimeCapture();
    return true;
  },
  'decksync-retry': async () => {
    const { deckSyncConfig, pushConfig } = await import('./deckSync');
    if (!deckSyncConfig().on) return false;
    // the settings again, as they are: that retries the port bind; nothing in the show changes
    await pushConfig(true);
    return true;
  },
  'decksync-adapter-auto': async () => {
    const { deckSyncConfig, setDeckSync } = await import('./deckSync');
    if (deckSyncConfig().iface === '') return false;
    setDeckSync({ iface: '' }, 'DECK SYNC adapter → AUTO');
    return true;
  },
  'ess-listen-off': async () => {
    const [{ useSettings }, { normalizeEssentia }, { setListen }] = await Promise.all([import('@/settings/settings'), import('@/settings/essentiaConfig'), import('./essentia')]);
    if (!normalizeEssentia(useSettings.getState().set.essentia).listen) return false;
    setListen(false);
    return true;
  },
  'ess-analyze-all': async () => {
    const { useEssentia, analyzeAllEss } = await import('./essentia');
    if (useEssentia.getState().batch?.running) return false;
    void analyzeAllEss();
    return true;
  },
  'arena-connect': async () => {
    const { useResolumeTimeline, connectResolumeTimeline } = await import('./resolumeTimeline');
    const R = useResolumeTimeline.getState();
    if (!R.host || R.status?.connected || R.status?.connecting || R.busy) return false;
    await connectResolumeTimeline();
    return true;
  },
  'arena-live-on': async () => {
    const { useResolumeTimeline, setResolumeLive } = await import('./resolumeTimeline');
    const R = useResolumeTimeline.getState();
    if (!R.status?.connected || R.live || R.busy) return false;
    await setResolumeLive(true);
    return true;
  },
  'osc-incoming-view': async () => {
    const [{ setOscSource, OSC_SOURCE_INCOMING }, { showInApp }] = await Promise.all([import('./oscCommands'), import('./mcpView')]);
    setOscSource(OSC_SOURCE_INCOMING);
    await showInApp({ panel: 'resolume' });
    return true;
  },
  // SHOW FOLDER: the folder in File Explorer, as Settings › REVEAL SONG LIBRARY does; in the browser, where it is
  'reveal-folder': async (a) => {
    if (!a.path) return false;
    const { invoke, isNative } = await import('@/bridge/juce');
    if (!isNative()) return `the folder is ${a.path} — open it in File Explorer (this page cannot)`;
    const r = await invoke<{ ok?: boolean; error?: string } | undefined>('revealPath', [a.path]).catch((e: Error) => ({ ok: false, error: e.message }));
    return r?.ok === false ? `the folder could not be shown (${r.error || 'the host refused'}) — it is ${a.path}` : true;
  },
  // [0.48.2] LYRICS › ♪ TIME TO VOICE for one song: its words timed to the vocal stem
  'time-lyrics': async (a) => {
    if (!a.songId) return false;
    const [{ songDataFor }, { lyricsVoiceTiming }, lyrics] = await Promise.all([import('./state'), import('./lyricsTypes'), import('./lyrics')]);
    const l = songDataFor(a.songId).lyrics;
    if (!l || lyricsVoiceTiming(l) === 'timed') return false;
    const ready = lyrics.voiceTimingAvailability(a.songId);
    if (!ready.ok) return `TIME TO VOICE cannot run here: ${ready.reason}`;
    if (lyrics.useLyrics.getState().busy) return 'a transcription or alignment is already running — press it again when it is done';
    const timed = await lyrics.timeLyricsToVoice(a.songId);
    return timed == null ? `TIME TO VOICE did not finish — ${lyrics.useLyrics.getState().message || 'the LOG says why'}` : true;
  },
  // [0.63.1] TOUCHDESIGNER BRIDGE's TURN ON ART-NET TC OUT: Art-Net timecode out to TouchDesigner, a Generator with it
  'td-artnet-tc-on': async () => {
    const { sendArtnetTimecodeToTd } = await import('./tdTimecodeFeed');
    return sendArtnetTimecodeToTd();
  },
};

/**
 * Run a fix button: its action (when it has one; refused while the transport plays for the ones that would restart
 * it), then its view. `title` = the finding's, for the LOG line. Returns whether the action did something.
 */
export async function runShowFix(fix: ShowFix, title = ''): Promise<boolean> {
  let done = false;
  if (fix.act) {
    const act = fix.act;
    const { useTransport } = await import('./clock');
    if ((fix.disabledWhilePlaying || DISABLED_WHILE_PLAYING.has(act)) && useTransport.getState().playing) return false;
    const run = ACTIONS[act];
    if (!run) return false;
    let refused = '';
    try {
      const r = await run(fix.args ?? {});
      done = r === true;
      if (typeof r === 'string') refused = r;
    } catch (e) {
      const { log } = await import('@/log/log');
      log('warn', 'show check', `${fix.label} — ${(e as Error)?.message || String(e)}`);
    }
    if (done || refused) {
      const { log } = await import('@/log/log');
      log('info', 'show check', refused ? `${fix.label} — ${refused}` : title ? `${fix.label} — ${title}` : fix.label);
    }
  }
  if (fix.show) {
    const { showInApp } = await import('./mcpView');
    await showInApp(fix.show);
  }
  const { showCheckSoon } = await import('./showCheck');
  showCheckSoon(800);
  if (fix.act && SLOW.has(fix.act)) showCheckSoon(3000);
  return done;
}
