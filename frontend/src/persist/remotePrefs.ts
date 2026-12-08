/**
 * WEB REMOTE and PHONE ALERTS [0.44.0] — this computer's settings and how a saved value is read back. Import-free: prefs.ts
 * reads them at load, before any of the engine (persist/kfPrefs.test.ts). engine/webRemoteProtocol.ts re-exports them.
 */

export const WEB_REMOTE_DEFAULT_PORT = 47440;

/** VIEW ONLY: phones read the show. CONTROL: they also press the big buttons. */
export type RemoteAccess = 'view' | 'control';

export interface WebRemotePrefs {
  on: boolean;
  port: number;
  /** '' = not picked (the server cannot start), 'all', '127.0.0.1' or one adapter's address */
  iface: string;
  ifaceName: string;
  /** phones on another subnet (a VPN, a routed show network) */
  allowRouted: boolean;
  access: RemoteAccess;
  /** signs the phones' tokens; FORGET PHONES makes a new one ('' until the remote is first switched on) */
  secret: string;
}

const DOTTED_IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

export function readWebRemotePrefs(v: unknown): WebRemotePrefs {
  const s = v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
  const iface = typeof s.iface === 'string' ? s.iface.trim() : 'all';
  const ifaceOk = iface === '' || iface === 'all' || iface === '127.0.0.1' || DOTTED_IPV4.test(iface);
  // the range only: Settings refuses the ports other parts of StruKture use (webRemotePortProblem) before one is saved
  const port = typeof s.port === 'number' && Number.isInteger(s.port) && s.port >= 1024 && s.port <= 65535 ? s.port : WEB_REMOTE_DEFAULT_PORT;
  return {
    on: s.on === true,
    port,
    iface: ifaceOk ? iface : 'all',
    ifaceName: ifaceOk && typeof s.ifaceName === 'string' ? s.ifaceName.slice(0, 128) : '',
    allowRouted: s.allowRouted === true,
    access: s.access === 'control' ? 'control' : 'view',
    secret: typeof s.secret === 'string' && /^[0-9a-f]{32,128}$/.test(s.secret) ? s.secret : '',
  };
}

export interface PhoneAlertPrefs {
  on: boolean;
  /** an ntfy server: https://ntfy.sh or the user's own */
  server: string;
  /** the topic the user's phone subscribes to — anyone who knows it reads the alerts, so it is long and random */
  topic: string;
  /** a private server's access token ('' for none) */
  token: string;
  showCheck: boolean;
  backup: boolean;
  tcIn: boolean;
  tcOut: boolean;
}

export const NTFY_DEFAULT_SERVER = 'https://ntfy.sh';
export const TOPIC_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function readPhoneAlertPrefs(v: unknown): PhoneAlertPrefs {
  const s = v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
  const server = typeof s.server === 'string' && /^https?:\/\/[^\s/]+/i.test(s.server.trim()) ? s.server.trim().replace(/\/+$/, '').slice(0, 200) : NTFY_DEFAULT_SERVER;
  return {
    on: s.on === true,
    server,
    topic: typeof s.topic === 'string' && TOPIC_RE.test(s.topic) ? s.topic : '',
    token: typeof s.token === 'string' && /^[A-Za-z0-9_.-]{1,200}$/.test(s.token) ? s.token : '',
    showCheck: s.showCheck !== false,
    backup: s.backup !== false,
    tcIn: s.tcIn === true,
    tcOut: s.tcOut === true,
  };
}
