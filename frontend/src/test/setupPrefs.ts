/**
 * Every test starts with the KEYFRAMES music strip off. In the app VIEW ▾ › Waveform, Hits and Cues are ON by default
 * since 0.24.0 ("the music visible"), and the strip moves the lanes 28 px down — dozens of tests press at fixed pixels
 * laid out before the strip existed. A test of the strip turns it on itself (setKfPrefs({ kfLayers: … })), and the
 * default itself is pinned by persist/kfPrefs.test.ts through readKfLayers.
 */
import { beforeEach } from 'vitest';
import { usePrefs } from '@/persist/prefs';

beforeEach(() => {
  // FOLLOW THE MODEL (on in the app since 0.29.0) moves the view after an MCP write, a beat later: off, so a test that drives
  // MCP writes asserts the selection it made, not one FOLLOW set after it. Tests of FOLLOW turn it on themselves.
  usePrefs.setState({ kfLayers: { waveform: false, hits: false, cues: false }, mcpFollow: false });
});
