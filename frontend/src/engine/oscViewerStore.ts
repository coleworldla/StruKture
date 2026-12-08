/**
 * Network OSC viewer — the status store and the on / off controls, kept free of
 * the routing and transport modules so Settings can import it without a cycle
 * (the snapshot builder and the publish loop live in `oscViewer.ts`).
 */
import { create } from 'zustand';
import { invoke, isNative } from '@/bridge/juce';
import { setOscViewerPrefs, usePrefs } from '@/persist/prefs';
import { log } from '@/log/log';

/** One adapter + IPv4 address of this machine (DETECT NETWORKS). */
export interface NetInterface {
  name: string;
  description: string;
  address: string;
  prefix: number;
  gateway: string;
  up: boolean;
  kind: 'ethernet' | 'wifi' | 'virtual' | 'other';
  linkLocal: boolean;
}

export interface OscViewerStatus { running: boolean; port: number; urls: string[]; machine: string; hits: number; error: string; networks: NetInterface[]; rev: number }
export const useOscViewer = create<OscViewerStatus>(() => ({ running: false, port: 0, urls: [], machine: '', hits: 0, error: '', networks: [], rev: 0 }));
export const OSC_VIEWER_DEFAULT_PORT = 47420;

type NativeStatus = Partial<Omit<OscViewerStatus, 'rev' | 'networks'>> | null | undefined;
function apply(s: NativeStatus): void {
  useOscViewer.setState((st) => ({ ...st, running: !!s?.running, port: Number(s?.port) || 0, urls: Array.isArray(s?.urls) ? s!.urls!.map(String) : [], machine: String(s?.machine || ''), hits: Number(s?.hits) || 0, error: String(s?.error || ''), rev: st.rev + 1 }));
}

export function normalizeInterface(raw: unknown): NetInterface | null {
  const r = raw as Partial<Record<keyof NetInterface, unknown>> | null;
  if (!r || typeof r.address !== 'string' || !r.address) return null;
  const kind = r.kind === 'ethernet' || r.kind === 'wifi' || r.kind === 'virtual' ? r.kind : 'other';
  return { name: String(r.name || ''), description: String(r.description || ''), address: r.address, prefix: Number(r.prefix) || 0, gateway: String(r.gateway || ''), up: r.up !== false, kind, linkLocal: !!r.linkLocal || r.address.startsWith('169.254.') };
}

/** DETECT NETWORKS: every adapter and address of this machine, the shareable ones first. */
export async function detectNetworks(): Promise<NetInterface[]> {
  if (!isNative()) return [];
  try {
    const r = await invoke<unknown>('netInterfaces', []);
    const list = Array.isArray(r) ? r.map(normalizeInterface).filter((x): x is NetInterface => !!x) : [];
    useOscViewer.setState((st) => ({ networks: list, rev: st.rev + 1 }));
    return list;
  } catch { return useOscViewer.getState().networks; }
}

/** The adapter name for an address ('' when unknown), for the SEND TO chips and the URL list. */
export function interfaceName(address: string, networks = useOscViewer.getState().networks): string {
  return networks.find((n) => n.address === address)?.name || '';
}

/** One line per adapter and address, ready for the Settings list: what it is, where it routes, the URL to share. */
export function networkLines(networks: NetInterface[], port: number): string[] {
  return networks.map((n) => {
    const what = n.name ? `${n.name}${n.kind === 'virtual' ? ' (virtual)' : n.kind === 'wifi' ? ' (Wi-Fi)' : n.kind === 'ethernet' ? ' (wired)' : ''}` : n.kind;
    const where = n.linkLocal ? 'no network (link-local)' : n.gateway ? `gateway ${n.gateway}` : 'no gateway (a closed show network, typical for a direct switch)';
    const state = n.up ? '' : ' · DOWN';
    const share = n.up && !n.linkLocal && n.kind !== 'virtual' ? ` → http://${n.address}:${port}/` : n.up && !n.linkLocal ? ` → http://${n.address}:${port}/ (reachable only inside that virtual network)` : '';
    return `${what} · ${n.address}${n.prefix ? `/${n.prefix}` : ''} · ${where}${state}${share}`;
  });
}

export async function refreshOscViewerStatus(): Promise<void> {
  if (!isNative()) return;
  try { apply(await invoke<NativeStatus>('oscViewerStatus', [])); } catch { /* older host */ }
  void detectNetworks();
}

export async function startOscViewer(port = usePrefs.getState().oscViewerPort): Promise<boolean> {
  if (!isNative()) { log('warn', 'osc', 'the network OSC viewer runs in the desktop app'); return false; }
  try {
    apply(await invoke<NativeStatus>('oscViewerStart', [port]));
    const s = useOscViewer.getState();
    if (s.running) log('info', 'osc', `network OSC viewer on port ${s.port} — open ${s.urls[0] || `http://<this machine>:${s.port}/`} from any device on the network${s.port !== port ? ` (port ${port} was taken)` : ''}`);
    else log('error', 'osc', `network OSC viewer did not start · ${s.error || 'unknown error'}`);
    return s.running;
  } catch (e) { log('error', 'osc', `network OSC viewer · ${(e as Error).message} (host without the viewer?)`); return false; }
}

export async function stopOscViewer(): Promise<void> {
  if (!isNative()) return;
  try { apply(await invoke<NativeStatus>('oscViewerStop', [])); log('info', 'osc', 'network OSC viewer stopped'); } catch { /* ignore */ }
}

/** Settings toggle: remembered per device, applied now. */
export async function setOscViewerOn(on: boolean): Promise<void> {
  setOscViewerPrefs({ oscViewerOn: on });
  if (on) await startOscViewer(); else await stopOscViewer();
}

export async function setOscViewerPort(port: number): Promise<void> {
  setOscViewerPrefs({ oscViewerPort: port });
  if (useOscViewer.getState().running) await startOscViewer(usePrefs.getState().oscViewerPort);
}
