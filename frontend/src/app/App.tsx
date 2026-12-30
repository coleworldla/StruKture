import { useEffect } from 'react';
import { TopBar } from '@/shell/TopBar';
import { Transport } from '@/shell/Transport';
import { Drawer } from '@/shell/Drawer';
import { Workspace } from '@/dock/Workspace';
import { SettingsOverlay } from '@/settings/SettingsOverlay';
import { ProjectStart } from '@/shell/ProjectStart';
import { useProject } from '@/engine/projectStore';
import { useKeyboard } from '@/shell/useKeyboard';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { startTick } from '@/engine/tick';
import { startGateEngine } from '@/engine/gateRuntime';
import { scrubEnd, scrubMove } from '@/engine/clock';
import { installNativeCommands } from '@/bridge/commands';
import { AboutDialog } from '@/shell/AboutDialog';
import { ProjectPackageDialog } from '@/shell/ProjectPackageDialog';
import { NotchBrowserDialog } from '@/shell/NotchBrowserDialog';
import { TransferWorkDialog } from '@/shell/TransferWorkDialog';
import { AbletonImportDialog } from '@/shell/AbletonImportDialog';
import { KeyboardShortcutsDialog } from '@/shell/KeyboardShortcutsDialog';
import { RiskNotice } from '@/shell/RiskNotice';
import { Guard } from '@/shell/Guard';
import { HoverHelp } from '@/shell/HoverHelp';
import { bootAppShell, fetchAppInfo } from '@/engine/appInfo';
import { bootStep, watchAutoOpen } from '@/engine/bootSteps';
import { startGeneratorMirror, startTimecodePolling, syncNative } from '@/engine/timecode';
import { startTcHealth } from '@/engine/tcHealth';
import { startAudioOutput } from '@/engine/audioOutput';
import { startTransportOut } from '@/engine/transportOut';
import { startResolumeRuntime } from '@/engine/resolumeRuntime';
import { startShowCheck } from '@/engine/showCheck';
import { addAndAnalyze, decodeSong, fingerprintBytes } from '@/engine/songs';
import { bootReady, isNative } from '@/bridge/juce';
import { startBackup } from '@/engine/backupNative';
import { log } from '@/log/log';
import { AN_STEPS } from '@/engine/analysis';

function Analyzing() {
  const anStep = useApp((s) => s.anStep);
  const song = useApp((s) => s.songs[s.activeSong]);
  return (
    <div className="analyzing">
      <div className="box">
        <div className="head"><div className="biglogo">S</div><div className="bigword">STRUKTURE</div></div>
        <div className="cap">ANALYZING — {song?.name ?? '—'}</div>
        <div className="bar"><div /></div>
        {AN_STEPS.map((name, i) => (
          <div key={name} className="step" style={{ color: i < anStep ? '#6ee7b7' : i === anStep ? '#e8eaf0' : '#575d6d' }}>
            <div className="mark">{i < anStep ? '✓' : i === anStep ? '▸' : '·'}</div>{name}
          </div>
        ))}
      </div>
    </div>
  );
}

let announced = false;

/** Dev server only: auto-load the song the Vite plugin serves (the prototype auto-loads its bundled song the same way). */
async function loadDevSong() {
  try {
    const res = await fetch('/__dev/song.wav');
    if (!res.ok) return;
    const name = decodeURIComponent(res.headers.get('X-Song-Name') || 'dev song');
    log('info', 'set list', `dev server song "${name}" · decoding`);
    const bytes = await res.arrayBuffer();
    const [buffer, fp] = await Promise.all([decodeSong(bytes.slice(0)), fingerprintBytes(bytes)]);
    await addAndAnalyze(name, buffer, '/__dev/song.wav', { ...fp, durationSec: buffer.duration });
  } catch (err) {
    log('warn', 'set list', `dev song unavailable · ${(err as Error).message}`);
  }
}

export function App() {
  const ready = useApp((s) => s.ready);
  const closeMenus = useApp((s) => s.closeMenus);
  const addMenu = useApp((s) => s.addMenu);
  useKeyboard();

  useEffect(() => {
    // the splash [0.62.0]: the engine is starting; a project that opens by itself (BACKUP STANDBY) ends the boot
    bootStep('engine');
    watchAutoOpen();
    // KEYFRAMES SNAP starts as this device left it (the live switch stays useApp.kfSnap; store/app.ts reads no prefs)
    useApp.setState({ kfSnap: usePrefs.getState().kfSnap });
    // BEAT GATES + LIVE OVERRIDE [0.42.0]: the edge engine's listeners first — the loop's first frame runs inside startTick
    const stopGates = startGateEngine();
    const stop = startTick();
    window.addEventListener('pointermove', scrubMove);
    window.addEventListener('pointerup', scrubEnd);
    window.addEventListener('pointercancel', scrubEnd);
    const stopCommands = installNativeCommands();
    bootAppShell();   // app identity for About, and the View menu's workspace tabs
    const stopPoll = startTimecodePolling();
    const stopTransportOut = startTransportOut();
    const stopAudioOut = startAudioOutput(); // Settings › AUDIO › PLAYBACK: output device + channels
    // mirror the transport into the native timecode generators: MTC / Art-Net out = song position + the song's TC offset
    const unsub = startGeneratorMirror();
    // TIMECODE OUT dots [0.40.0]: IN SYNC and 100 % SPEED of each output, sampled every 250 ms while the window shows
    const stopTcHealth = startTcHealth();
    let stopDeckSync: (() => void) | null = null;
    let stopAbletonLink: (() => void) | null = null;
    let stopEssentia: (() => void) | null = null;
    let unmounted = false;
    if (!announced) {
      announced = true; // StrictMode mounts twice in dev; boot once
      log('info', 'app', `StruKture started · workspace ${useApp.getState().preset} · ${isNative() ? 'JUCE host' : 'browser'} · ${navigator.platform}`);
      // handshake first: the host only delivers bridge completions once the page is marked ready
      bootReady('strukture frontend mounted');
      // again now that the page is ready [0.62.0]: bootAppShell's fetch went out while the host still dropped completions
      void fetchAppInfo();
      // BACKUP [0.43.0]: the host's word on LIVE / STANDBY before the project boots (a browser, or BACKUP never on: nothing)
      startBackup();
      void import('@/engine/project').then((m) => m.bootProject());
      void syncNative();
      if (isNative()) void import('@/engine/stemEngine').then((m) => m.checkStemEngine());
      if (isNative()) void import('@/engine/mcp').then((m) => m.bootMcp());
      // WEB REMOTE + PHONE ALERTS [0.44.0]: the phone page's server when it was on, and the alert watchers (they send only when switched on)
      if (isNative()) void import('@/engine/webRemote').then((m) => m.bootWebRemote());
      if (isNative()) void import('@/engine/phoneAlerts').then((m) => m.startPhoneAlerts());
      // CUE CALLER [0.45.0]: the GOs are called (and logged) whether the panel is open or not
      void import('@/engine/cueCaller').then((m) => m.startCueCaller());
      // CUE OUT [0.59.0]: a cue called GO sends its OSC message (Settings › OSC & NETWORK › Cue out)
      void import('@/engine/cueOut').then((m) => m.startCueOut());
      // the show's own cue types [0.59.0]: handed to the leaf every drawer and panel reads, now and whenever the settings change
      void Promise.all([import('@/engine/cueTypes'), import('@/settings/settings'), import('@/engine/cues')]).then(([m, st, c]) => {
        m.setCustomCueTypes(st.useSettings.getState().set.cueTypes);
        st.useSettings.subscribe((s, prev) => { if (s.set.cueTypes !== prev.set.cueTypes) { m.setCustomCueTypes(s.set.cueTypes); c.useCues.setState((x) => ({ rev: x.rev + 1 })); } });
      });
      // NOTCH BRIDGE: the link's port, TEST LIVE off, for anyone who has used the bridge
      if (isNative()) void import('@/engine/notchStore').then((m) => m.bootNotchLink());
      // UNREAL BRIDGE: the bridge listens when Settings › UNREAL BRIDGE says so (a network picked, the switch on)
      if (isNative()) void import('@/engine/unrealStore').then((m) => m.bootUnrealBridge());
      // BLENDER BRIDGE [0.72.0]: the same for Blender, once its panel's SWITCH ON was pressed (THIS COMPUTER ONLY by default)
      if (isNative()) void import('@/engine/blenderStore').then((m) => m.bootBlenderBridge());
      // DISGUISE BRIDGE [0.50.0]: connect again to the Designer the last CONNECT reached (quiet when it is not open)
      if (isNative()) void import('@/engine/disguiseStore').then((m) => m.bootDisguise());
      // TOUCHDESIGNER BRIDGE: AUTO CONNECT — look for the Strukture Timeline component the last CONNECT reached (quiet until it answers)
      if (isNative()) void import('@/engine/tdStore').then((m) => m.installTdWatch());
      // SHOTZ BRIDGE [0.51.0]: the bridge listens when Settings › SHOTZ BRIDGE's switch is on (THIS COMPUTER ONLY by default)
      if (isNative()) void import('@/engine/shotzBridgeStore').then((m) => m.bootShotzBridge());
      // LIGHTACT API: reads the LightAct on this computer while a LightAct row in Settings › TRANSPORT is on and points at it
      if (isNative()) void import('@/engine/lightactApiStore').then((m) => m.startLightactApi());
      // STAGE DESIGN: with PLAY BAKE on, the baked DMX of the active song and the next is kept ready
      if (isNative()) void import('@/engine/stageDesignStore').then((m) => m.installStageDesign());
      // DECK SYNC: Pro DJ Link decks drive the transport when switched on (after the handshake: bridge calls hang before it)
      if (isNative()) void import('@/engine/deckSync').then((m) => { if (!unmounted) stopDeckSync = m.startDeckSync(); });
      // Ableton Link: a peer in the Link session when enabled (FOLLOW listens, LEAD shares the playing song)
      if (isNative()) void import('@/engine/abletonLink').then((m) => { if (!unmounted) stopAbletonLink = m.startAbletonLink(); });
      // ESSENTIA: Essentia on the capture while LISTEN is on; the active song's analysis loads with it
      if (isNative()) void import('@/engine/essentia').then((m) => { if (!unmounted) stopEssentia = m.startEssentia(); });
      // network OSC viewer (Settings › OSC & NETWORK): serves the page other machines read the addresses from
      if (isNative()) void import('@/engine/oscViewer').then((m) => m.bootOscViewer());
      // OSC COMMANDS › INCOMING: reopen the receiver other devices send to when the device pref says so
      if (isNative()) void import('@/engine/oscIncoming').then((m) => m.bootOscIncoming());
      // plugins (Settings › PLUGINS): external analyzers over OSC — nothing listens until one is switched on
      void import('@/engine/plugins/audioslice').then((m) => m.bootAudioSlice());
      // SHOTZ plugin [0.52.0]: SHOTZ's status over UDP or the SHOTZ BRIDGE — nothing listens until it is switched on
      void import('@/engine/plugins/shotz').then((m) => m.bootShotz());
      if (import.meta.env.DEV && !isNative()) {
        // the dev song joins the set once a project location exists (start screen)
        const tryDev = () => { if (useProject.getState().started && useApp.getState().songs.length === 0) void loadDevSong(); };
        useProject.subscribe((s, prev) => { if (s.started && !prev.started) tryDev(); });
        tryDev();
      }
    }
    bootReady('strukture frontend mounted');
    const stopResolume = startResolumeRuntime();
    // SHOW CHECK: the top bar's verdict — its first run waits for the project (after the host handshake)
    const stopShowCheck = startShowCheck();
    return () => {
      unmounted = true;
      stopShowCheck();
      stopDeckSync?.();
      stopAbletonLink?.();
      stopEssentia?.();
      stop();
      stopGates();
      stopCommands();
      stopPoll();
      stopTransportOut();
      stopResolume();
      stopAudioOut();
      unsub();
      stopTcHealth();
      window.removeEventListener('pointermove', scrubMove);
      window.removeEventListener('pointerup', scrubEnd);
      window.removeEventListener('pointercancel', scrubEnd);
    };
  }, []);

  return (
    <div className="root">
      <Guard name="The top bar"><TopBar /></Guard>
      <div className="main" onPointerDown={addMenu ? (e) => { if (!(e.target as HTMLElement).closest('.addmenu')) closeMenus(); } : undefined}>
        {!ready && <Analyzing />}
        <Guard name="The workspace"><Workspace /></Guard>
        <Guard name="SET LIST"><Drawer /></Guard>
      </div>
      <Guard name="The transport"><Transport /></Guard>
      <Guard name="Settings"><SettingsOverlay /></Guard>
      <Guard name="About"><AboutDialog /></Guard>
      <Guard name="The live-show notice"><RiskNotice /></Guard>
      <Guard name="The project package dialog"><ProjectPackageDialog /></Guard>
      <Guard name="The Notch project browser"><NotchBrowserDialog /></Guard>
      <Guard name="TRANSFER WORK"><TransferWorkDialog /></Guard>
      <Guard name="IMPORT FROM ABLETON LIVE"><AbletonImportDialog /></Guard>
      <Guard name="Keyboard shortcuts"><KeyboardShortcutsDialog /></Guard>
      <Guard name="The start screen"><ProjectStart /></Guard>
      <Guard name="Hover help" quiet><HoverHelp /></Guard>
    </div>
  );
}
