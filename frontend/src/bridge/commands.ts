/**
 * Native menu commands (`strukture_native_command`) → app actions.
 * The JUCE shell only emits; the UI must act (docs/JUCE_APP.md).
 */
import { onNativeEvent } from './juce';
import { answerQuit } from './quit';
import { openUserGuide } from '@/panels/UserGuide';
import { newProject, openProject, openProjectPath, saveProject, saveProjectAs } from '@/engine/project';
import { openPackageExport, openPackageImport } from '@/engine/projectPackageStore';
import { pause, resetPosition, togglePlay, transportGuardWhy } from '@/engine/clock';
import { useApp } from '@/store/app';
import { runEditMenu } from '@/shell/editCommands';
import { openShortcuts } from '@/shell/KeyboardShortcutsDialog';
import { applyAppInfo, openAbout } from '@/engine/appInfo';
import { log, logRepeat } from '@/log/log';
import { isStandbyNow } from '@/engine/backupGate';
import { STANDBY_MENU_LINE } from '@/engine/standbyPolicy';

/** BACKUP [0.43.0]: what a STANDBY refuses from the menus — another show, and the transport (the LIVE computer's) */
const STANDBY_FILE = new Set(['file.new', 'file.open', 'file.open_recent', 'file.import_package']);
const STANDBY_TRANSPORT: Record<string, string> = { 'transport.play_pause': 'PLAY', 'transport.stop': 'STOP', 'transport.start': 'PLAY' };

/** A menu command a STANDBY does not take: refused with its line (true), else false. */
export function standbyRefusesCommand(cmd: string): boolean {
  if (!isStandbyNow()) return false;
  if (STANDBY_FILE.has(cmd)) { logRepeat('info', 'backup', 'standby-menu', STANDBY_MENU_LINE); return true; }
  const what = STANDBY_TRANSPORT[cmd] ?? (cmd.startsWith('transport.') ? 'TRANSPORT' : '');
  if (what) { logRepeat('info', 'transport', `standby-refused:${what}`, `STANDBY — the LIVE computer drives the transport (${what} not taken)`); return true; }
  return false;
}

export function installNativeCommands(): () => void {
  return onNativeEvent('strukture_native_command', (payload) => {
    const p = (payload ?? {}) as { command?: string; path?: string; name?: string; version?: string; build?: string; platform?: string; token?: number };
    const cmd = String(p.command || '');
    const app = useApp.getState();
    if (standbyRefusesCommand(cmd)) return;
    switch (cmd) {
      case 'view.workspace': if (p.name) app.choosePreset(String(p.name)); break;   // View › <tab> (presets and saved layouts)
      case 'view.setlist': app.toggleDrawer(); break;
      case 'app.quit': void answerQuit(Number(p.token) || 0); break;   // the window is closing: save, then answer [0.64.0]
      case 'app.about': applyAppInfo(p); openAbout(); break;
      case 'help.guide': openUserGuide(); break;   // Help › User Guide: this version's guide, in the app [0.33.2]
      case 'file.new': void newProject(); break;
      case 'file.open': void openProject(); break;
      case 'file.open_recent': if (p.path) void openProjectPath(String(p.path)); break;
      case 'file.save': void saveProject(); break;
      case 'file.save_as': void saveProjectAs(); break;
      case 'file.export_package': void openPackageExport(); break;
      case 'file.import_package': void openPackageImport(); break;
      case 'file.preferences': case 'view.settings': app.openSettings(true); break;
      // Edit: the keyboard's own actions for what has the focus (shell/editCommands.ts) — the JUCE items carry no
      // accelerators, so Ctrl-C reaches only the page's keydown and a menu click only this: each runs once
      case 'undo': case 'redo': case 'cut': case 'copy': case 'paste': case 'select_all': runEditMenu(cmd); break;
      case 'keyboard_shortcuts': openShortcuts(); break;   // Edit › and Help › Keyboard Shortcuts…
      case 'transport.play_pause': togglePlay(); break;
      // FILLER [0.58.0]: back to 0 is a seek — none while a filler is the active entry (the apps would get a seek): Stop
      // says why in the transport's own LOG line, and Start's play says why it is refused
      case 'transport.stop': {
        pause();
        const why = transportGuardWhy('SEEK');
        if (why) logRepeat('info', 'transport', `transport-guard:${why}`, why); else resetPosition();
        break;
      }
      case 'transport.start': if (!transportGuardWhy('SEEK')) resetPosition(); togglePlay(); break;
      case 'view.studio': app.choosePreset('STUDIO'); break;
      case 'view.library': app.toggleDrawer(); break;
      case 'view.mapper': app.choosePreset('REALTIME'); break;
      case 'view.perform': app.choosePreset('PERFORM'); break;
      case 'view.realtime': app.choosePreset('REALTIME'); break;
      case 'file.troubleshooting_log': { const { w, h } = { w: 1200, h: 700 }; app.addPanel('log', w, h); break; }
      default: log('info', 'app', `native command "${cmd}" is not handled yet`);
    }
  });
}
