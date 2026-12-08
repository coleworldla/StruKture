import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ago, filterIncoming, flushIncomingNow, foldIncoming, formatArgs, fromIncoming, hostOf, incomingHosts, pruneIncoming, resetIncoming, setIncomingAutoPrune, setIncomingHostFilter, startIncoming, stopIncoming, useOscIncoming } from './oscIncoming';
import { injectOscIn, openOscReceivers, resetOscIn } from './oscIn';
import { usePrefs } from '@/persist/prefs';

beforeEach(() => { resetOscIn(); resetIncoming(); usePrefs.setState({ oscInPort: 9010 }); });
afterEach(() => { resetIncoming(); resetOscIn(); });

const LA = '192.168.2.100:53000';
const TD = '192.168.2.50:40001';

describe('OSC COMMANDS › INCOMING — what other devices send [0.17.37]', () => {
  it('opens the receiver on the preferred port and lists every address heard, per sender, with its last value', async () => {
    expect(await startIncoming()).toBe(true);
    expect(openOscReceivers()).toEqual([{ port: 9010, label: 'incoming:9010' }]);
    expect(useOscIncoming.getState().on).toBe(true);
    injectOscIn([
      { address: '/la/layer/opacity_intro', args: [0.25], src: 'incoming:9010', from: LA },
      { address: '/la/layer/opacity_strata', args: [1], src: 'incoming:9010', from: LA },
      { address: '/la/layer/opacity_intro', args: [0.5], src: 'incoming:9010', from: LA },
      { address: '/td/fader', args: [0.7], src: 'incoming:9010', from: TD },
      { address: '/audioslice/kick', args: [1], src: 'audioslice:9722', from: '127.0.0.1:9722' },   // another receiver's traffic stays out
    ], 1000);
    flushIncomingNow();
    const st = useOscIncoming.getState();
    expect(st.total).toBe(4);
    expect(st.addresses.map((a) => [a.address, a.args, a.count, a.from])).toEqual([
      ['/la/layer/opacity_intro', [0.5], 2, LA],
      ['/la/layer/opacity_strata', [1], 1, LA],
      ['/td/fader', [0.7], 1, TD],
    ]);
    await stopIncoming();
    expect(openOscReceivers()).toEqual([]);
    expect(useOscIncoming.getState().on).toBe(false);
  });

  it('FROM filters by the sender IP (or a prefix of it); the sender chips count messages [0.17.38]', () => {
    const table = foldIncoming([], [
      { src: 'incoming:9010', address: '/la/a', args: [1], at: 10, from: LA },
      { src: 'incoming:9010', address: '/la/b', args: [2], at: 20, from: LA },
      { src: 'incoming:9010', address: '/la/a', args: [3], at: 30, from: LA },
      { src: 'incoming:9010', address: '/td/x', args: [4], at: 40, from: TD },
      { src: 'incoming:9010', address: '/la/a', args: [9], at: 50, from: TD },                     // the same address from another sender is its own line
    ]);
    expect(table).toHaveLength(4);
    expect(incomingHosts(table)).toEqual([{ host: '192.168.2.100', count: 3 }, { host: '192.168.2.50', count: 2 }]);
    expect(filterIncoming(table, '192.168.2.100').map((a) => a.address)).toEqual(['/la/a', '/la/b']);   // newest first
    expect(filterIncoming(table, '192.168.2.50').map((a) => [a.address, a.args])).toEqual([['/la/a', [9]], ['/td/x', [4]]]);
    expect(filterIncoming(table, '192.168.2.').map((a) => a.address)).toHaveLength(4);                   // a prefix takes both
    expect(filterIncoming(table, '10.')).toEqual([]);
    expect(filterIncoming(table, '', 'td').map((a) => a.address)).toEqual(['/td/x']);
    expect(hostOf(LA)).toBe('192.168.2.100');
    expect(hostOf('')).toBe('');
    setIncomingHostFilter(' 192.168.2.100 ');
    expect(useOscIncoming.getState().hostFilter).toBe('192.168.2.100');
  });

  it('REFRESH drops the lines not heard for 10 s and keeps what is still talking [0.17.39]', async () => {
    expect(await startIncoming()).toBe(true);
    injectOscIn([
      { address: '/old/one', args: [1], src: 'incoming:9010', from: LA },
      { address: '/old/two', args: [2], src: 'incoming:9010', from: LA },
    ], 1000);
    flushIncomingNow();
    injectOscIn([{ address: '/live/now', args: [3], src: 'incoming:9010', from: LA }, { address: '/old/one', args: [4], src: 'incoming:9010', from: LA }], 20000);
    flushIncomingNow();
    expect(useOscIncoming.getState().addresses).toHaveLength(3);
    expect(pruneIncoming(10000, 21000)).toBe(1);                                   // /old/two went quiet at 1 s
    expect(useOscIncoming.getState().addresses.map((a) => a.address).sort()).toEqual(['/live/now', '/old/one']);
    expect(pruneIncoming(10000, 21000)).toBe(0);                                   // nothing else to drop
    expect(useOscIncoming.getState().total).toBe(4);                               // the counter keeps counting
    setIncomingAutoPrune(true);
    expect(useOscIncoming.getState().autoPrune).toBe(true);
    setIncomingAutoPrune(false);
    await stopIncoming();
  });

  it('matches the receiver by label or by a host:port stamp on that port', () => {
    expect(fromIncoming({ src: 'incoming:9010' }, 9010)).toBe(true);
    expect(fromIncoming({ src: '0.0.0.0:9010' }, 9010)).toBe(true);
    expect(fromIncoming({ src: 'incoming:9011' }, 9010)).toBe(false);
    expect(fromIncoming({ src: 'audioslice:9722' }, 9010)).toBe(false);
  });

  it('folds messages per address and sender, keeps the newest when over the cap, and formats what it heard', () => {
    let table = foldIncoming([], [{ src: 'x', address: '/a', args: [1, 'go'], at: 10, from: '' }, { src: 'x', address: '/b', args: [], at: 20, from: '' }]);
    table = foldIncoming(table, [{ src: 'x', address: '/a', args: [0.12345], at: 30, from: '' }]);
    expect(table.find((a) => a.address === '/a')).toMatchObject({ count: 2, args: [0.12345], firstAt: 10, lastAt: 30 });
    const many = foldIncoming([], Array.from({ length: 12 }, (_, i) => ({ src: 'x', address: `/n/${i}`, args: [i], at: i, from: '' })), 5);
    expect(many).toHaveLength(5);
    expect(many.map((a) => a.address)).toEqual(['/n/11', '/n/10', '/n/9', '/n/8', '/n/7']);
    expect(formatArgs([0.12345, 3, true, 'go'])).toBe('0.123 3 true "go"');
    expect(formatArgs([])).toBe('no arguments');
    expect(ago(5000, 4800)).toBe('now');
    expect(ago(65000, 5000)).toBe('1 min ago');
  });
});
