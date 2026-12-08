/**
 * BEAT GATES [0.42.0]: a plugin lane that turns from a level into a hit with the route list unchanged (bumpAnalyzers — a
 * plugin's settings changed) reaches the edge engine on the next frame, so a MIDI NOTE route on it plays its hits instead
 * of staying a gate that never opens until the route is edited.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bumpAnalyzers, registerAnalyzer, resetAnalyzers, type AnalyzerPlugin } from './analyzers';
import { injectOscIn, resetOscIn } from './oscIn';
import { gateViewOf } from './gateState';
import { play } from './clock';
import { edgeRoute, liveRig, type LiveRig } from '@/test/gateEdgesKit';
import { midiBytes, noteInvariant } from '@/test/gateTestKit';

vi.mock('@/bridge/juce', async (orig) => ({ ...(await orig<typeof import('@/bridge/juce')>()), isNative: () => true, invoke: (await import('@/test/gateTestKit')).fakeInvoke }));

let L: LiveRig | null = null;
afterEach(() => { L?.stop(); L = null; resetOscIn(); resetAnalyzers(); });

describe('a plugin lane\'s kind, read each frame', () => {
  it('a level turned hit: the MIDI NOTE route\'s gate stops "never opens" and plays the next hit', () => {
    let kind: 'level' | 'hit' = 'level';
    const plugin: AnalyzerPlugin = {
      id: 'fake', slug: 'fk', name: 'Fake', enabled: () => true, status: () => ({ text: 'ok', fg: '#fff' }),
      lanes: () => [{ key: 'kick.onset', name: 'kick hit', color: '#f00', kind, addr: '/fake/kick/onset' }],
    };
    resetOscIn(); resetAnalyzers(); registerAnalyzer(plugin);
    L = liveRig([edgeRoute('n', { src: 'FK·kick hit', curve: 'ext:fake.kick.onset', kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 10' })]);
    play();
    L.runTo(0.3);
    // a level on a MIDI NOTE route: its own gate has nothing to open it
    expect(gateViewOf('n')?.why).toBe('no-trigger');

    kind = 'hit'; bumpAnalyzers();
    L.frame();
    expect(gateViewOf('n')?.why).toBe('between');
    injectOscIn([{ address: '/fake/kick/onset', args: [0.9] }], performance.now());
    const f = L.frame();
    expect(gateViewOf('n')?.open).toBe(true);
    expect(f.events.flatMap((e) => (e.kind === 'midi' ? [e.bytes] : []))).toEqual([[0x99, 36, expect.any(Number)]]);
    expect(midiBytes('Notes').filter(([st]) => (st & 0xf0) === 0x90)).toHaveLength(1);
    expect(noteInvariant()).toBe('');
  });
});
