import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { filterOutgoing, flushOutgoingNow, foldOutgoing, formatOutgoingArgs, noteOutgoing, oscTag, outgoingHosts, pruneOutgoing, resetOutgoing, useOscOutgoing } from './oscOutgoing';
import { mirrorTarget, withMirror } from './oscMirror';
import { defaultSettings, useSettings } from '@/settings/settings';

const LA = { host: '192.168.2.100', port: 30263 };

beforeEach(() => { resetOutgoing(); useSettings.getState().replace(defaultSettings()); });
afterEach(() => resetOutgoing());

describe('OSC COMMANDS › OUTGOING — what this machine sends [0.17.42]', () => {
  it('notes every packet that leaves, one line per address and destination, newest first', () => {
    noteOutgoing([{ ...LA, address: '/strukture/lightact/strata/as_audio_onset', args: [0.2] }, { host: '192.168.2.100', port: 3000, address: '/strukture/lightact/strata/as_audio_onset', args: [0.2] }], 'route', 1000);
    noteOutgoing([{ ...LA, address: '/strukture/lightact/strata/as_audio_onset', args: [0.9] }], 'route', 1100);
    noteOutgoing([{ ...LA, address: '/la/playctrl/timeline/strata/play', args: [1] }], 'transport', 1200);
    flushOutgoingNow();
    const st = useOscOutgoing.getState();
    expect(st.total).toBe(4);
    expect(st.lines).toHaveLength(3);
    const rows = filterOutgoing(st.lines);
    expect(rows.map((l) => [l.address, l.host, l.port, l.count, l.args, l.kind])).toEqual([
      ['/la/playctrl/timeline/strata/play', '192.168.2.100', 30263, 1, [1], 'transport'],
      ['/strukture/lightact/strata/as_audio_onset', '192.168.2.100', 30263, 2, [0.9], 'route'],
      ['/strukture/lightact/strata/as_audio_onset', '192.168.2.100', 3000, 1, [0.2], 'route'],
    ]);
    expect(outgoingHosts(st.lines)).toEqual([{ host: '192.168.2.100:30263', count: 3 }, { host: '192.168.2.100:3000', count: 1 }]);
    expect(filterOutgoing(st.lines, '192.168.2.100:3000').map((l) => l.address)).toEqual(['/strukture/lightact/strata/as_audio_onset']);
    expect(filterOutgoing(st.lines, '', 'playctrl').map((l) => l.address)).toEqual(['/la/playctrl/timeline/strata/play']);
    expect(pruneOutgoing(10000, 11050)).toBe(1);                          // only the 1000 ms line is older than 10 s
    expect(useOscOutgoing.getState().lines).toHaveLength(2);
  });

  it('keeps the newest lines when over the cap', () => {
    const many = foldOutgoing([], Array.from({ length: 12 }, (_, i) => ({ p: { ...LA, address: `/n/${i}`, args: [i] }, kind: 'route' as const, at: i })), 5);
    expect(many.map((l) => l.address)).toEqual(['/n/11', '/n/10', '/n/9', '/n/8', '/n/7']);
  });

  it('MIRROR TO A VIEWER adds a copy of each packet to the mirror address, never a copy of a copy', () => {
    expect(mirrorTarget()).toBeNull();                                     // off by default
    const set = useSettings.getState().set;
    useSettings.getState().replace({ ...set, mirrorOn: true, mirrorHost: '192.168.2.100', mirrorPort: '9010' });
    expect(mirrorTarget()).toEqual({ host: '192.168.2.100', port: 9010 });
    const out = withMirror([{ ...LA, address: '/a', args: [1] }, { host: '192.168.2.100', port: 9010, address: '/b', args: [2] }]);
    expect(out.map((p) => [p.address, p.port])).toEqual([['/a', 30263], ['/b', 9010], ['/a', 9010]]);
    useSettings.getState().replace({ ...set, mirrorOn: true, mirrorHost: '192.168.2', mirrorPort: '9010' });   // a host typed halfway: no mirror yet
    expect(mirrorTarget()).toBeNull();
    expect(withMirror([{ ...LA, address: '/a', args: [1] }])).toHaveLength(1);
  });

  it('shows every value with its OSC type tag, and the mirror copy keeps the typed argument', () => {
    expect(formatOutgoingArgs([{ f: 0.5 }])).toBe('f 0.500');
    expect(formatOutgoingArgs([{ f: 1 }])).toBe('f 1.000');                // a route at exactly 1: a float, and it says so
    expect(formatOutgoingArgs([{ f: 0 }])).toBe('f 0.000');
    expect(formatOutgoingArgs([{ i: 1 }])).toBe('i 1');                    // an INT route
    expect(formatOutgoingArgs([1])).toBe('i 1');                           // a bare whole number leaves as int32 (transport commands mean it)
    expect(formatOutgoingArgs([0.25, true, false, 'go'])).toBe('f 0.250 T F s "go"');
    expect(formatOutgoingArgs([])).toBe('no arguments');
    expect([{ f: 1 }, { i: 1 }, 1, 1.5, true, false, 'x'].map(oscTag)).toEqual(['f', 'i', 'i', 'f', 'T', 'F', 's']);

    const set = useSettings.getState().set;
    useSettings.getState().replace({ ...set, mirrorOn: true, mirrorHost: '192.168.2.100', mirrorPort: '9010' });
    const out = withMirror([{ ...LA, address: '/la/card/opacity', args: [{ f: 1 }] }, { ...LA, address: '/la/card/front', args: [{ i: 0 }] }]);
    expect(out.map((p) => [p.address, p.port, p.args])).toEqual([
      ['/la/card/opacity', 30263, [{ f: 1 }]], ['/la/card/front', 30263, [{ i: 0 }]],
      ['/la/card/opacity', 9010, [{ f: 1 }]], ['/la/card/front', 9010, [{ i: 0 }]],
    ]);
    noteOutgoing(out, 'route', 1000);
    flushOutgoingNow();
    expect(filterOutgoing(useOscOutgoing.getState().lines).map((l) => formatOutgoingArgs(l.args)).sort()).toEqual(['f 1.000', 'f 1.000', 'i 0', 'i 0']);
  });
});
