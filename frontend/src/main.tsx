import '@fontsource/manrope/400.css';
import '@fontsource/manrope/500.css';
import '@fontsource/manrope/600.css';
import '@fontsource/manrope/700.css';
import '@fontsource/manrope/800.css';
import '@fontsource/red-hat-mono/400.css';
import '@fontsource/red-hat-mono/500.css';
import '@fontsource/red-hat-mono/600.css';
import '@/shell/shell.css';
import '@/panels/panels.css';
import '@/panels/panels-m5.css';
import '@/panels/panels-m6.css';
import '@/panels/panels-m7.css';
import '@/panels/panels-m8.css';
import '@/shell/project.css';
import '@/panels/panels-m9.css';
import '@/panels/panels-m10.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from '@/app/App';
import { useApp } from '@/store/app';
import { applyTokens } from '@/theme/tokens';
import { installSkin, onSkinChange } from '@/theme/skin';
import { installCanvasSkin } from '@/theme/canvasSkin';
import { installSkinProps } from '@/theme/skinProps';
import { markDirty } from '@/engine/tick';
import { loadDeckHistory } from '@/engine/deckHistory';
import { applyUiScale } from '@/shell/uiScale';
import { installLogHooks, restoreLog, setLogPositionProvider } from '@/log/log';
import { now, restorePosition } from '@/engine/clock';
import { registerMock } from '@/bridge/juce';

installSkin();
installCanvasSkin();
installSkinProps();
onSkinChange(() => markDirty());
applyTokens();
applyUiScale();
installLogHooks();
setLogPositionProvider(now);
restoreLog();
restorePosition();
void loadDeckHistory();

if (import.meta.env.DEV) {
  // Dev-server debugging hook (not present in the production bundle).
  void Promise.all([import('@/engine/clock'), import('@/engine/state'), import('@/engine/realtime'), import('@/engine/routing'), import('@/log/log'), import('@/engine/live'), import('@/engine/sections'), import('@/engine/project'), import('@/engine/libraryStore'), import('@/persist/fs'), import('@/persist/prefs'), import('@/engine/moods'), import('@/engine/generator'), import('@/engine/transportOut'), import('@/engine/lyrics'), import('@/engine/cues'), import('@/engine/state'), import('@/engine/songs'), import('@/engine/keyframes'), import('@/engine/drawKf'), import('@/engine/mcp'), import('@/engine/notes'), import('@/engine/stemEngine'), import('@/engine/oscIn'), import('@/engine/analyzers'), import('@/engine/plugins/audioslice'), import('@/engine/laneCapture'), import('@/engine/lanesToNotes'), import('@/engine/deckSync'), import('@/engine/deckVisual'), import('@/engine/mixListen'), import('@/engine/abletonLink'), import('@/theme/skin'), import('@/engine/plugins/shotz')]).then(([clock, state, rt, routing, lg, live, sections, project, library, fsm, prefs, moods, generator, transportOut, lyrics, cues, st2, songs, keyframes, drawKf, mcp, notes, stemEngine, oscIn, analyzers, audioslice, laneCapture, lanesToNotes, deckSync, deckVisual, mixListen, abletonLink, skin, shotz]) => {
    // shotz [0.52.0]: the SHOTZ plugin (docs/PLUGINS.md "SHOTZ" › Verifying)
    (window as unknown as { __strukture: unknown }).__strukture = { now, restorePosition, clock, E: state.E, rt, routing, log: lg, live, sections, project, library, fs: fsm, prefs, app: useApp, moods, generator, transportOut, lyrics, cues, songDataFor: st2.songDataFor, songs, keyframes, drawKf, mcp, notes, stemEngine, oscIn, analyzers, audioslice, shotz, laneCapture, lanesToNotes, deckSync, deckVisual, mixListen, abletonLink, skin };
  });
}

// Browser-only stand-ins so the shell runs under `vite dev` without JUCE.
registerMock('saveTextFile', ([name, text]) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([String(text)], { type: 'text/plain' }));
  a.download = String(name);
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  return { ok: true, path: String(name), filename: String(name) };
});
// OSC receivers exist only in the desktop host; the dev page records the port so a plugin's state reads the same
// (feed it with __strukture.oscIn.injectOscIn([{ address: '/audioslice/kick/onset', args: [0.8] }]))
registerMock('oscOpenReceiver', ([port]) => ({ ok: true, port: Number(port) }));
registerMock('oscCloseReceiver', () => ({ ok: true }));

// (an error a Guard caught is in the LOG already: shell/Guard.tsx)
createRoot(document.getElementById('root')!, { onCaughtError: () => {} }).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
