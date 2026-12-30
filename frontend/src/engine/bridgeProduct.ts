/**
 * The two programs the plugin bridge serves [0.72.0]: UNREAL BRIDGE (Unreal Engine) and BLENDER BRIDGE (Blender) are the
 * same bridge twice — one protocol (docs/UNREAL_BRIDGE_PROTOCOL.md, docs/BLENDER_BRIDGE_PROTOCOL.md), one native server
 * class with two instances, and on the page one feed, one link and one store made once for each (bridgeFeed.ts,
 * bridgeLink.ts, bridgeStore.ts). This is everything that differs: the ports, the native functions, the words.
 *
 * No store and no engine import in here.
 */
import { hasNativeFunction, isNative } from '@/bridge/juce';

/** What the page may call of a bridge: `<native><op>`, each gated with hasNativeFunction. */
export type BridgeOp =
  | 'Start' | 'Stop' | 'Status' | 'SetLive' | 'SetInfo' | 'Transport' | 'SetLanes' | 'SetMoods' | 'OfferAudio' | 'Request' | 'Take'
  | 'NewToken' | 'SetToken' | 'Interfaces' | 'Clock' | 'ClearLockouts' | 'TakeAsks' | 'Answer';

export interface BridgeProduct {
  /** the LOG's word, the key of the device prefs' file entry, of a song's record and of the panel */
  key: 'unreal' | 'blender';
  /** the panel and the Settings tab: UNREAL BRIDGE */
  bridge: string;
  /** the program: Unreal, and in a sentence `an Unreal` */
  app: string;
  an: string;
  /** the native functions' prefix: unrealBridge */
  native: 'unrealBridge' | 'blenderBridge';
  port: number;
  beaconPort: number;
  /** the code a request is refused with when no program drives the panel */
  noneCode: string;
  /** what the program has open (a level, a scene), its things (actors, objects) and where they are renamed */
  place: string;
  thing: string;
  things: string;
  aThing: string;
  list: string;
  /** what the program calls a thing's name, and what a lane is named after it */
  label: string;
  laneForm: string;
  /** how a lane comes to drive something, said when none does */
  bindHint: string;
  /** what TEST LIVE off puts back */
  moved: string;
  /** what a BAKE writes, how one edited afterwards is said, and where to look after one that ended in silence */
  aBake: string;
  editedSince: string;
  lookAt: string;
  /** where the plugin runs, for "is StruKture Link running in …" */
  host: string;
  busyWhy: string;
  followOff: string;
  /** how far a baked value may be from the lane, as a share of its range, for the self-check to pass */
  tolerance: number;
  /** without a network picked: the suggested show adapter (else this computer only), or always this computer only */
  firstNetwork: 'show' | 'computer';
}

export const UNREAL: BridgeProduct = {
  key: 'unreal', bridge: 'UNREAL BRIDGE', app: 'Unreal', an: 'an Unreal', native: 'unrealBridge', port: 47930, beaconPort: 47939, noneCode: 'no-unreal',
  place: 'level', thing: 'actor', things: 'actors', aThing: 'an actor', list: 'Outliner', label: 'label', laneForm: 'Actor › Property [lo..hi]',
  bindHint: 'CREATE LANES, or name a lane "Actor › Property [lo..hi]"', moved: 'the actors it moved',
  aBake: 'a Level Sequence', editedSince: 'edited in Sequencer since', lookAt: 'the asset',
  host: 'the editor', busyWhy: 'the editor is busy (a level load, a shader compile or a dialog)', followOff: "StruKture Link's Follow is off in Unreal",
  tolerance: 1e-6, firstNetwork: 'show',
};

export const BLENDER: BridgeProduct = {
  key: 'blender', bridge: 'BLENDER BRIDGE', app: 'Blender', an: 'a Blender', native: 'blenderBridge', port: 47980, beaconPort: 47989, noneCode: 'no-blender',
  place: 'scene', thing: 'object', things: 'objects', aThing: 'an object', list: 'Outliner', label: 'name', laneForm: 'Object › Property [lo..hi]',
  bindHint: 'right-click a value in Blender › New StruKture lane, or CREATE LANES', moved: 'every value it moved',
  aBake: 'keyframes', editedSince: 'with keys changed by hand since', lookAt: 'the timeline',
  host: 'Blender', busyWhy: 'Blender is busy (a render, a file load or a dialog)', followOff: 'its StruKture Link does not follow',
  // Blender keeps a key's frame as a 32-bit number and reads the curve at whole frames: worst measured 1.4e-4 of the range
  tolerance: 1e-3, firstNetwork: 'computer',
};

/** Whether this page can reach the bridge, and why not. */
export function bridgeAvailable(p: BridgeProduct): { ok: boolean; reason: string } {
  if (!isNative()) return { ok: false, reason: `The ${p.bridge} runs in the StruKture desktop app.` };
  if (!hasNativeFunction(`${p.native}Start`)) return { ok: false, reason: olderHost(p) };
  return { ok: true, reason: '' };
}

export const olderHost = (p: BridgeProduct): string => `This StruKture host has no ${p.bridge} — it is an older build; update StruKture.`;
