// WEB REMOTE phone page [0.44.0] — the second Vite bundle (vite.remote.config.ts → dist/remote, served by the host's
// WebRemoteServer). Nothing of the desktop engine is imported here: the phone reads the snapshot over HTTP.
import '@fontsource/manrope/500.css';
import '@fontsource/manrope/700.css';
import '@fontsource/manrope/800.css';
import '@fontsource/red-hat-mono/600.css';
import './remote.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { installSkin } from '@/theme/skin';
import { RemoteApp } from './RemoteApp';

installSkin();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RemoteApp />
  </StrictMode>,
);
