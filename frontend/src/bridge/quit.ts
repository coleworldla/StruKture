/**
 * The window is closing [0.64.0]: the host asks the page first (`app.quit`, one token a request) and waits for its answer,
 * so work the page has not written yet is saved - or named in the host's own question. `working` goes out at once: a
 * host that hears nothing for 2 s takes the page for dead and quits.
 */
import { invoke } from './juce';
import { prepareToQuit } from '@/engine/project';

export async function answerQuit(token: number): Promise<void> {
  const say = (state: 'working' | 'clean' | 'dirty', info: { name?: string; error?: string } = {}) =>
    invoke('appQuitAnswer', [token, state, info]).catch(() => { /* an older host quits without asking */ });
  void say('working');
  const r = await prepareToQuit();
  // a song's record that could not be written is lost work too, with the project itself saved
  if (r.dirty || r.error) await say('dirty', { name: r.name, ...(r.error ? { error: r.error } : {}) });
  else await say('clean');
}
