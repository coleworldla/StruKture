/**
 * UNREAL BRIDGE [0.41.0] — the panel's state and the actions behind its buttons, Settings › UNREAL BRIDGE's and the
 * unreal_ tools': bridgeStore.ts made for Unreal, with OPEN IN UNREAL, which only Unreal has.
 */
import { log } from '@/log/log';
import { UNREAL } from './bridgeProduct';
import { BRIDGE_ACK_WAIT_MS, makeBridgeStore } from './bridgeStore';
import { unrealBridgeAvailable } from './unrealProtocol';
import { unrealLink, unrealRequest, waitUnrealRequest } from './unrealLink';

export type {
  BridgeBakedSong as UnrealBakedSong, BridgeBakeOutcome as UnrealBakeOutcome, BridgeBakeResult as UnrealBakeResult, BridgeBakeRun as UnrealBakeRun, BridgeBakeSettings as UnrealBakeSettings,
  BridgePanelReport as UnrealPanelReport, BridgeState as UnrealState, CreatedBridgeLanes as CreatedUnrealLanes,
} from './bridgeStore';

const store = makeBridgeStore(UNREAL, () => unrealLink, () => import('./unrealFeed').then((m) => ({ flushFeed: m.flushUnrealFeed })));
export const {
  use: useUnreal, boot: bootUnrealBridge, setOn: setUnrealBridgeOn, setNet: setUnrealBridgeNet, refreshNetworks: refreshUnrealNetworks, prefillNetwork: prefillUnrealNetwork,
  askNewToken: askNewUnrealToken, setTokenText: setUnrealTokenText, copyToken: copyUnrealToken, showToken: showUnrealToken, startLive: startUnrealLive, stopLive: stopUnrealLive,
  inspect: inspectUnreal, lanesByProperty: unrealLanesByProperty, createLanes: createUnrealLanes, createPicked: createPickedUnrealLanes, togglePicked: togglePickedUnreal,
  setPickedRange: setPickedUnrealRange, setFilter: setUnrealFilter, boundLanes: unrealBound, moodsUp: unrealMoodsUp, missingLanes: unrealMissingLanes, bakedSongs: unrealBakedSongs,
  setBakeSettings: setUnrealBakeSettings, setAssetName: setUnrealAssetName, assetFor: unrealAssetFor, bakeBlocked: unrealBakeBlocked, bakePct, bake: bakeUnreal, answerConfirm: answerUnrealConfirm,
  bakeReplacing: bakeUnrealReplacing, cancelBake: cancelUnrealBake, lastBakeAsset: unrealLastBakeAsset, valueNow: unrealValueNow, statusForMcp: unrealStatusForMcp, liveForMs: unrealLiveForMs,
  resetForTest: resetUnrealStoreForTest,
} = store;

// ---------- OPEN IN UNREAL ----------

/** OPEN IN UNREAL: Unreal opens the Level Sequence in Sequencer. Resolves with whether it did (`error`: why not, as the panel shows it). */
export async function openInUnreal(assetPath: string): Promise<{ open: boolean; error: string }> {
  const a = unrealBridgeAvailable();
  if (!a.ok) throw new Error(a.reason);
  if (store.livePlaying()) throw new Error('stop the transport first — opening Sequencer takes over Unreal’s editor');
  const { id } = await unrealRequest('openAsset', { assetPath });
  log('info', 'unreal', `OPEN IN UNREAL — asked for ${assetPath}`);
  const r = await waitUnrealRequest(id, BRIDGE_ACK_WAIT_MS);
  if (r.state === 'done') { log('info', 'unreal', `OPEN IN UNREAL — ${assetPath} is open in Sequencer`); return { open: true, error: '' }; }
  const error = r.code === 'refused' ? `Unreal: ${r.error || 'it could not open it'}` : r.code === 'timeout' ? 'Unreal did not answer OPEN IN UNREAL in 5 s' : r.error || 'OPEN IN UNREAL did not finish';
  if (r.code === 'refused') log('warn', 'unreal', `OPEN IN UNREAL — ${error}`);
  useUnreal.setState((s) => ({ error, rev: s.rev + 1 }));
  return { open: false, error };
}
