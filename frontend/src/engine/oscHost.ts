/**
 * Is an OSC destination host complete enough to send to?
 *
 * Settings commits every keystroke, and routing sends packets every frame, so
 * a host typed halfway ("192.168.1", "lightac") used to reach the native
 * sender as-is. Its lookup failed, and JUCE retries a failing lookup on every
 * packet, on the UI thread — the app froze for as long as the resolver took.
 * The native router now resolves off-thread; this keeps the obviously
 * unfinished hosts from being tried at all, and gives Settings its warning.
 */

const HOSTNAME = /^[A-Za-z0-9]([A-Za-z0-9-]{0,62}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,62}[A-Za-z0-9])?)*$/;

/** '' when the host can be sent to; otherwise one short line saying what is missing. */
export function hostProblem(hostIn: string): string {
  const host = (hostIn ?? '').trim();
  if (!host) return 'no host — packets are held until an IP or a name is entered';
  if (host.includes(':')) {
    return /^[0-9A-Fa-f:.%]+$/.test(host) && host.length >= 2 ? '' : 'not an IPv6 address';
  }
  if (/^[0-9.]+$/.test(host)) {
    const parts = host.split('.');
    if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p) || Number(p) > 255)) return 'IP address incomplete — four numbers 0–255, like 192.168.1.50';
    return '';
  }
  if (!HOSTNAME.test(host)) return 'not a valid host name (letters, digits, dots and dashes; nothing at the end)';
  return '';
}

export function isSendableHost(host: string): boolean {
  return hostProblem(host) === '';
}
