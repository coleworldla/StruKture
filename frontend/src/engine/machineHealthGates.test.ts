/**
 * Machine health [0.42.0]: BEAT GATES' edges that a stalled frame sent late or jumped (R15) — summed over the window
 * the page was visible, the longest such gap kept; nothing counted while minimised or with nothing to count. And the
 * deck playhead the DECK· sources and a DECK· gate's clock share.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { machineWindow, noteGateEdges, noteVisibility, resetMachineHealthForTest } from './machineHealth';
import { emptyMachine } from './showChecks/derive';
import { deckPlayhead } from './deckWave';
import { useDeckSync } from './deckSync';

beforeEach(() => resetMachineHealthForTest());

describe('gate edges late or skipped', () => {
  it('sums them over the window and keeps the longest gap', () => {
    expect(machineWindow(1000).gateEdges).toEqual({ late: 0, skipped: 0, longestMs: 0 });
    noteGateEdges(1, 0, 180, 10_000);
    noteGateEdges(1, 2, 640, 20_000);
    noteGateEdges(0, 0, 900, 21_000);                   // nothing to count
    expect(machineWindow(30_000).gateEdges).toEqual({ late: 2, skipped: 2, longestMs: 640 });
    expect(machineWindow(75_000).gateEdges).toEqual({ late: 1, skipped: 2, longestMs: 640 });   // the first left the minute
  });

  it('counts nothing while the window is minimised, and the test hook clears them', () => {
    noteVisibility(true, 5000);
    noteGateEdges(3, 3, 400, 6000);
    noteVisibility(false, 7000);
    expect(machineWindow(8000).gateEdges).toEqual({ late: 0, skipped: 0, longestMs: 0 });
    noteGateEdges(1, 1, 200, 9000);
    resetMachineHealthForTest();
    expect(machineWindow(9500).gateEdges.late).toBe(0);
  });

  it('SHOW CHECK\'s empty machine slice has the field at zero', () => {
    expect(emptyMachine().gateEdges).toEqual({ late: 0, skipped: 0, longestMs: 0 });
  });
});

describe('deckPlayhead', () => {
  it('is null without the deck', () => {
    useDeckSync.setState({ snap: null, snapAt: 0, following: 0, matches: {} });
    expect(deckPlayhead('f', 0)).toBeNull();
    expect(deckPlayhead(2, 0)).toBeNull();
  });
});
