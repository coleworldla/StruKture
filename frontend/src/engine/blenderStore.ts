/**
 * BLENDER BRIDGE [0.72.0] — the panel's state and the actions behind its buttons, Settings › BLENDER BRIDGE's and the
 * blender_ tools': bridgeStore.ts made for Blender, and what Blender asks StruKture to do.
 *
 * The add-on's sidebar has the panel's own buttons, so Blender asks (docs/BLENDER_BRIDGE_PROTOCOL.md, `ask`): a lane for a
 * value somebody right-clicked, TEST LIVE on or off, a BAKE. The host holds each ask, the status says one is there, and
 * the page answers it here: what the panel's button would do, refused in the same words.
 */
import { hasNativeFunction, invoke } from '@/bridge/juce';
import { log } from '@/log/log';
import { isStandbyNow } from './backupGate';
import { BLENDER, bridgeAvailable } from './bridgeProduct';
import { makeBridgeStore } from './bridgeStore';
import { blenderLink } from './blenderLink';
import { E, type KfTrack } from './state';

const store = makeBridgeStore(BLENDER, () => blenderLink, () => import('./blenderFeed').then((m) => ({ flushFeed: m.flushBlenderFeed })), { onAsk: () => { void takeAsks(); } });
export const {
  use: useBlender, boot: bootBlenderBridge, setOn: setBlenderBridgeOn, setNet: setBlenderBridgeNet, refreshNetworks: refreshBlenderNetworks, prefillNetwork: prefillBlenderNetwork,
  askNewToken: askNewBlenderToken, setTokenText: setBlenderTokenText, copyToken: copyBlenderToken, showToken: showBlenderToken, startLive: startBlenderLive, stopLive: stopBlenderLive,
  inspect: inspectBlender, lanesByProperty: blenderLanesByProperty, createLanes: createBlenderLanes, createPicked: createPickedBlenderLanes, togglePicked: togglePickedBlender,
  setPickedRange: setPickedBlenderRange, setFilter: setBlenderFilter, boundLanes: blenderBound, moodsUp: blenderMoodsUp, missingLanes: blenderMissingLanes, bakedSongs: blenderBakedSongs,
  setBakeSettings: setBlenderBakeSettings, assetFor: blenderSceneName, bakeBlocked: blenderBakeBlocked, bakePct: blenderBakePct, bake: bakeBlender, answerConfirm: answerBlenderConfirm,
  bakeReplacing: bakeBlenderReplacing, cancelBake: cancelBlenderBake, valueNow: blenderValueNow, statusForMcp: blenderStatusForMcp, liveForMs: blenderLiveForMs,
  resetForTest: resetBlenderStoreForTest,
} = store;

// ---------- what Blender asks ----------

/** One ask as the host hands it out: `key` answers it, `body` is the line Blender sent. */
interface BlenderAsk { key: string; what: string; body: Record<string, unknown> }
type Answer = { ok: true; [k: string]: unknown } | { ok: false; error: string };

/** more lanes than this in one ask is a mistake, not a right-click */
const MAX_LANES_ASKED = 64;

/** A lane for each value Blender names — or the lane that has that name already, so asking twice links twice. */
function lanesAsked(raw: unknown): Answer {
  const rows = (Array.isArray(raw) ? raw : []).map((r) => (r && typeof r === 'object' ? r as { name?: unknown; value?: unknown } : {}))
    .map((r) => ({ name: typeof r.name === 'string' ? r.name.replace(/\s+/g, ' ').trim().slice(0, 200) : '', value: typeof r.value === 'number' && Number.isFinite(r.value) ? Math.max(0, Math.min(1, r.value)) : 0 }))
    .filter((r) => r.name);
  if (!rows.length) return { ok: false, error: 'Blender named no lane' };
  if (rows.length > MAX_LANES_ASKED) return { ok: false, error: `${rows.length} lanes at once is more than StruKture makes (${MAX_LANES_ASKED})` };
  if (!E.songId) return { ok: false, error: 'open a song in StruKture first: the lanes are the song’s' };
  const make: KfTrack[] = [];
  const lanes = rows.map(({ name, value }) => {
    const same = (t: KfTrack) => t.name.trim().toLowerCase() === name.toLowerCase();
    let t = E.kfTracks.find(same) ?? make.find(same);
    if (!t) { t = store.freshLane(name, value, make); make.push(t); }
    return { id: t.id, name: t.name };
  });
  if (make.length) store.pushLanes(make, 'NEW LANE FROM BLENDER');
  return { ok: true, lanes };
}

/** INCLUDE AUDIO as the panel's BAKE takes it: off for a song whose audio cannot go (timecode on one side, its file gone, no fingerprint yet). */
const withAudio = () => useBlender.getState().includeAudio && (!store.bakeBlocked(true) || !!store.bakeBlocked(false));

const ASKED: Record<string, string> = { createLanes: 'a new lane', live: 'TEST LIVE', bake: 'a BAKE' };

async function answerTo(a: BlenderAsk): Promise<Answer> {
  if (isStandbyNow()) return { ok: false, error: 'this StruKture is STANDBY: do it on the LIVE computer' };
  try {
    switch (a.what) {
      case 'createLanes': return lanesAsked(a.body?.lanes);
      case 'live':
        if (typeof a.body?.on !== 'boolean') return { ok: false, error: 'TEST LIVE on or off? Blender did not say' };
        if (a.body.on) await store.startLive(); else await store.stopLive();
        return { ok: true };
      case 'bake':
        // the bake itself is the host's bakeRequest to Blender: this says only that it is on its way, or why not
        await (a.body?.replace === true ? store.bakeReplacing : store.bake)({ waitMs: 0, includeAudio: withAudio() });
        return { ok: true };
      default: return { ok: false, error: 'this StruKture does not know that button: update StruKture' };
    }
  } catch (e) { return { ok: false, error: (e as Error).message }; }
}

let taking = false;

/** Answer everything Blender asked, one after the other (the host hands each ask out once). */
async function takeAsks(): Promise<void> {
  if (taking || !bridgeAvailable(BLENDER).ok || !hasNativeFunction('blenderBridgeTakeAsks')) return;
  taking = true;
  try {
    for (;;) {
      const list = await invoke<BlenderAsk[]>('blenderBridgeTakeAsks', []);
      if (!Array.isArray(list) || !list.length) return;
      for (const a of list) {
        const r = await answerTo(a);
        if (!r.ok) log('warn', 'blender', `BLENDER BRIDGE — Blender asked for ${ASKED[a.what] ?? `"${String(a.what).slice(0, 40)}"`}: ${r.error}`);
        await invoke<boolean>('blenderBridgeAnswer', [a.key, r]).catch(() => false);
      }
    }
  } catch (e) { log('warn', 'blender', `BLENDER BRIDGE — what Blender asked could not be read (${(e as Error).message})`); }
  finally { taking = false; }
}
