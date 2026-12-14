import { describe, expect, it } from 'vitest';
import { maskShotzToken, SHOTZ_BRIDGE_DEFAULT_PORT, shotzBridgePortProblem } from './shotzBridgeProtocol';
import { unrealPortProblem } from './unrealProtocol';
import { webRemotePortProblem } from './webRemoteProtocol';

/** 0.51.0 the SHOTZ BRIDGE's port refusal (protocol 3) — the page's and the native side's are the same list. */
describe('shotzBridgePortProblem [0.51.0]', () => {
  it('everything the UNREAL BRIDGE refuses but its own 47970, the UNREAL BRIDGE, 47979, OSC INCOMING and the ports SHOTZ uses', () => {
    const rows: [number, string][] = [
      [1023, 'a port is a whole number from 1024 to 65535'], [65536, 'a port is a whole number from 1024 to 65535'], [47970.5, 'a port is a whole number from 1024 to 65535'],
      [SHOTZ_BRIDGE_DEFAULT_PORT, ''], [47971, ''], [47969, ''], [48000, ''],
      [47979, 'the SHOTZ BRIDGE keeps 47979 for a beacon'],
      [47930, 'the UNREAL BRIDGE uses 47930 and 47939'], [47939, 'the UNREAL BRIDGE uses 47930 and 47939'],
      [47410, 'the MCP server uses 47410 to 47419'], [47425, 'the NETWORK VIEWER uses 47420 to 47429'], [47440, 'the WEB REMOTE uses 47440 to 47449'],
      [47910, 'the NOTCH BRIDGE uses 47910'], [47940, 'the TouchDesigner link uses 47940'], [47950, 'the BACKUP uses 47950 and 47959'], [47959, 'the BACKUP uses 47950 and 47959'],
      [8000, "Unreal Editor's own MCP server uses 8000"], [30010, "Unreal's Remote Control uses 30010 and 30020"], [41002, 'nDisplay uses 41000 to 41003'],
      [6454, 'Art-Net uses 6454'], [50001, 'DECK SYNC (Pro DJ Link) uses 50000 to 50002 and 12523'], [12523, 'DECK SYNC (Pro DJ Link) uses 50000 to 50002 and 12523'],
      [51337, 'StageLinQ uses 51337'], [8722, "AudioSlice's API uses 8722"],
      [9010, 'OSC INCOMING uses 9010'], [7420, "SHOTZ's operator server uses 7420 to 7430"], [7430, "SHOTZ's operator server uses 7420 to 7430"], [7431, ''],
      [31004, 'SHOTZ uses 31004 for Panasonic camera notifications'], [9110, "SHOTZ listens for StruKture's TIME stream on 9110"],
      [9120, "StruKture's SHOTZ plugin listens on 9120"],
    ];
    for (const [port, text] of rows) expect([port, shotzBridgePortProblem(port)]).toEqual([port, text]);
  });

  it('the ports the rest of StruKture is set to, with who has them', () => {
    const inUse = [{ port: 47931, owner: 'the UNREAL BRIDGE is set to 47931' }, { port: 9011, owner: 'OSC INCOMING is set to 9011' }];
    expect(shotzBridgePortProblem(47931, inUse)).toBe('the UNREAL BRIDGE is set to 47931');
    expect(shotzBridgePortProblem(9011, inUse)).toBe('OSC INCOMING is set to 9011');
    expect(shotzBridgePortProblem(47972, inUse)).toBe('');
  });

  it('the other tabs refuse 47970 and 47979 (the one line in unrealPortProblem), never a SHOTZ port moved off it', () => {
    expect(unrealPortProblem(47970)).toBe('the SHOTZ BRIDGE uses 47970 (47979 is kept for it)');
    expect(unrealPortProblem(47979)).toBe('the SHOTZ BRIDGE uses 47970 (47979 is kept for it)');
    expect(webRemotePortProblem(47970)).toBe('the SHOTZ BRIDGE uses 47970 (47979 is kept for it)');
    expect(unrealPortProblem(47975)).toBe('');
  });

  it('the token is shown as its last four characters', () => {
    expect(maskShotzToken('EFGH')).toBe('••••-••••-••••-••••-EFGH');
    expect(maskShotzToken('')).toBe('');
  });
});
