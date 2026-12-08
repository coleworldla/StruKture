/**
 * BACKUP STRUKTURE [0.43.0] — the machine-key overlay (§2.7): the STANDBY takes the LIVE computer's settings with its own
 * devices, paths and DECK SYNC adapter laid over them before `replace`, so nothing on it ever sees a foreign device; roles
 * and destinations are copied as they are; its LightAct projects stay its own; a RESET DEFAULTS on the MAIN leaves the
 * STANDBY's devices; and a local change of a machine key is kept, an apply's never.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyOverlay, captureOverlay, currentOverlay, keepMachinePath, MACHINE_KEYS, noteMachinePaths, noteOwnLightactPath, resetBackupOverlayForTest, startOverlayCapture, whileApplying, withoutMachineKeys } from './backupOverlay';
import { applyProjectWide } from './projectApply';
import { suppressDirty } from './projectStore';
import { useSettings, defaultSettings, type Settings } from '@/settings/settings';
import { setBackupMachine, usePrefs } from '@/persist/prefs';
import { fs, setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { settle } from '@/test/backupTestKit';

/** this computer: its own devices and adapter */
function standby(): Settings {
  return {
    ...defaultSettings(), capture: 'hardware', inDev: 'Focusrite In', inCh: '4', outDev: 'dev-standby', outCh: 'stereo', tcOutDev: 'ltc-standby', tcOutNative: '',
    tcOutCh: '3', tcOutSide: 'left', mtcIn: 'loopMIDI B', mtcOut: 'StruKture MTC B', anIn: '6455', ltcCh: '3', midiIn: 'Pad B', midiOut: 'Synth B',
    pulsePath: 'D:/models/b.skmodel', stemEng: 'Native (bundled)', keepDecoded: '4', mirrorOn: true, mirrorHost: '192.168.1.20', mirrorPort: '9011',
    deckSync: { ...defaultSettings().deckSync, iface: '169.254.10.2', linkId: 0 },
  };
}
/** the LIVE computer's settings, its own devices in them */
function live(): Settings {
  return {
    ...defaultSettings(), outDev: 'dev-main', midiOut: 'Synth A', tcOutDev: 'ltc-main', inDev: 'RME In', fps: '25', oscMs: 40,
    dests: [{ on: true, name: 'LightAct', host: '127.0.0.1', port: '8010' }],
    deckSync: { ...defaultSettings().deckSync, on: true, join: true, follow: true, iface: '192.168.1.5', linkId: 3 },
    abletonLink: { ...defaultSettings().abletonLink, on: true, mode: 'lead' } as Settings['abletonLink'],
  };
}

beforeEach(() => {
  setFileStore(new MemoryFileStore());
  resetBackupOverlayForTest();
  usePrefs.setState({ backupMachine: null });
  useSettings.getState().replace(standby());
});
afterEach(() => { usePrefs.setState({ backupMachine: null }); });

describe('the machine keys', () => {
  it('are kept, every one, with the DECK SYNC adapter and player number', () => {
    const o = captureOverlay(useSettings.getState().set);
    for (const k of MACHINE_KEYS) expect(o.settings[k]).toEqual(standby()[k]);
    expect(o.deckSync).toEqual({ iface: '169.254.10.2', linkId: 0 });
    expect(MACHINE_KEYS).toHaveLength(21);
    const rest = withoutMachineKeys(live());
    expect(MACHINE_KEYS.some((k) => k in rest)).toBe(false);
    expect((rest.deckSync as Record<string, unknown>).iface).toBeUndefined();
  });

  it('are laid over the LIVE computer\'s settings before replace: nothing here ever sees a foreign device', async () => {
    const overlay = captureOverlay(useSettings.getState().set);
    const seen: Settings[] = [];
    const off = useSettings.subscribe((s) => { seen.push(s.set); });
    await suppressDirty(() => applyProjectWide({ settings: live() }, { overlay }));
    off();
    expect(seen.length).toBeGreaterThan(0);
    for (const s of seen) {
      expect(s.outDev).toBe('dev-standby');
      expect(s.midiOut).toBe('Synth B');
      expect(s.tcOutDev).toBe('ltc-standby');
      expect(s.deckSync.iface).toBe('169.254.10.2');
      expect(s.deckSync.linkId).toBe(0);
    }
    const now = useSettings.getState().set;
    // the show's own settings and the roles come as they are (the native gate forces the roles)
    expect(now.fps).toBe('25');
    expect(now.oscMs).toBe(40);
    expect(now.dests).toEqual([{ on: true, name: 'LightAct', host: '127.0.0.1', port: '8010' }]);
    expect(now.deckSync).toMatchObject({ on: true, join: true, follow: true });
    expect(now.abletonLink).toMatchObject({ on: true, mode: 'lead' });
  });

  it('a RESET DEFAULTS on the MAIN leaves this computer\'s devices', async () => {
    const overlay = captureOverlay(useSettings.getState().set);
    await suppressDirty(() => applyProjectWide({ settings: defaultSettings() }, { overlay }));
    const now = useSettings.getState().set;
    for (const k of MACHINE_KEYS) expect(now[k]).toEqual(standby()[k]);
    expect(applyOverlay(defaultSettings(), null)).toEqual(defaultSettings());
  });

  it('nothing is replaced when the result is what this computer has', async () => {
    const overlay = captureOverlay(useSettings.getState().set);
    await suppressDirty(() => applyProjectWide({ settings: live() }, { overlay }));
    let replaced = 0;
    const off = useSettings.subscribe(() => { replaced++; });
    await suppressDirty(() => applyProjectWide({ settings: live() }, { overlay }));
    off();
    expect(replaced).toBe(0);
  });
});

describe('LightAct projects (G7)', () => {
  it('the MAIN\'s .la when it is here, else this computer\'s own for that song and preset, else the MAIN\'s', async () => {
    setBackupMachine(captureOverlay(useSettings.getState().set));
    await fs().writeText('C:/Shows/Shared/show.la', 'la');
    await noteMachinePaths(['C:/Shows/Shared/show.la', 'C:/Main/only/show.la']);
    expect(keepMachinePath('s1', 'p1', 'C:/Shows/Shared/show.la')).toBe('C:/Shows/Shared/show.la');
    expect(keepMachinePath('s1', 'p1', 'C:/Main/only/show.la')).toBe('C:/Main/only/show.la');
    noteOwnLightactPath('s1', 'p1', 'D:/Backup/show.la');
    expect(keepMachinePath('s1', 'p1', 'C:/Main/only/show.la')).toBe('D:/Backup/show.la');
    expect(keepMachinePath('s1', 'p2', 'C:/Main/only/show.la')).toBe('C:/Main/only/show.la');
    expect(usePrefs.getState().backupMachine!.lightactPaths['s1|p1']).toBe('D:/Backup/show.la');
  });
});

describe('the capture', () => {
  it('keeps nothing at its start, follows a local change of a machine key, and never an apply\'s', async () => {
    const stop = startOverlayCapture();
    await settle();
    expect(usePrefs.getState().backupMachine).toBeNull();
    useSettings.getState().update('outDev', 'dev-standby-2');
    expect(usePrefs.getState().backupMachine?.settings.outDev).toBe('dev-standby-2');
    expect(usePrefs.getState().backupMachine?.settings.midiOut).toBe('Synth B');
    useSettings.getState().update('oscMs', 50);                 // not a machine key: the overlay stays
    expect(usePrefs.getState().backupMachine?.settings.outDev).toBe('dev-standby-2');
    await whileApplying(() => { useSettings.getState().replace({ ...useSettings.getState().set, outDev: 'dev-main' }); });
    expect(usePrefs.getState().backupMachine?.settings.outDev).toBe('dev-standby-2');
    stop();
    useSettings.getState().update('outDev', 'dev-after-stop');
    expect(usePrefs.getState().backupMachine?.settings.outDev).toBe('dev-standby-2');
  });

  it('a restart with BACKUP on and no show open (the defaults) keeps this computer\'s own devices for the full sync', async () => {
    // an earlier run: this STANDBY's operator picked its own devices (THIS COMPUTER rows), kept in the prefs
    setBackupMachine({ ...captureOverlay(standby()), lightactPaths: { 's1|p1': 'D:/Backup/show.la' } });
    // the app starts again: the start screen, no show open — the settings are the defaults — and the capture starts
    useSettings.getState().replace(defaultSettings());
    const stop = startOverlayCapture();
    await settle();
    expect(usePrefs.getState().backupMachine!.settings.outDev).toBe('dev-standby');
    // the first full sync (loadProject under whileApplying, with currentOverlay): this computer's devices over the LIVE one's
    await whileApplying(() => suppressDirty(() => applyProjectWide({ settings: live() }, { overlay: currentOverlay(useSettings.getState().set) })));
    const now = useSettings.getState().set;
    expect([now.outDev, now.midiOut, now.tcOutDev, now.mtcOut, now.deckSync.iface]).toEqual(['dev-standby', 'Synth B', 'ltc-standby', 'StruKture MTC B', '169.254.10.2']);
    expect(usePrefs.getState().backupMachine!.lightactPaths).toEqual({ 's1|p1': 'D:/Backup/show.la' });
    stop();
  });

  it('follows devices picked while BACKUP is off (the capture runs whenever the app does), and a show this computer opened itself', async () => {
    // BACKUP ran once: the overlay was kept with the devices of that time, and a LightAct project of this computer's own
    setBackupMachine({ ...captureOverlay({ ...standby(), outDev: 'Speakers (Realtek)', midiOut: 'None', tcOutDev: 'default' }), lightactPaths: { 's1|p1': 'D:/Backup/show.la' } });
    const stop = startOverlayCapture();
    await settle();
    // a later run with BACKUP off: the show's interface is picked in Settings › AUDIO, MIDI and TIMECODE
    useSettings.getState().replace({ ...standby(), outDev: 'RME Fireface', midiOut: 'loopMIDI LX', tcOutDev: 'RME Fireface 3-4' });
    await suppressDirty(() => applyProjectWide({ settings: live() }, { overlay: currentOverlay(useSettings.getState().set) }));
    const now = useSettings.getState().set;
    expect([now.outDev, now.midiOut, now.tcOutDev]).toEqual(['RME Fireface', 'loopMIDI LX', 'RME Fireface 3-4']);
    expect(usePrefs.getState().backupMachine!.lightactPaths).toEqual({ 's1|p1': 'D:/Backup/show.la' });
    // a show this computer opens itself (loadProject, not under the copy's apply): its devices are this computer's
    await suppressDirty(() => applyProjectWide({ settings: { ...standby(), outDev: 'Show interface' } }));
    expect(usePrefs.getState().backupMachine!.settings.outDev).toBe('Show interface');
    stop();
  });
});
