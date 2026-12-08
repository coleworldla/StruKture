/**
 * Settings › OSC & NETWORK › MIRROR TO A VIEWER: a copy of every outgoing OSC packet — routes,
 * transport commands, realtime lanes — to one more address, whatever its real destination. Point
 * it at another StruKture's INCOMING (OSC COMMANDS › INCOMING, port 9010 by default) and that
 * machine reads and copies everything this one sends, while LightAct, Resolume … still receive
 * their own streams on their own ports.
 */
import { useSettings } from '@/settings/settings';
import { isSendableHost } from './oscHost';

export interface OscPacketLike { host: string; port: number; address: string }

export function mirrorTarget(): { host: string; port: number } | null {
  const s = useSettings.getState().set;
  if (!s.mirrorOn) return null;
  const host = (s.mirrorHost || '').trim();
  const port = Number(s.mirrorPort) || 0;
  if (!isSendableHost(host) || port < 1 || port > 65535) return null;
  return { host, port };
}

/** The packets plus their copies to the mirror (none for a packet already going there). */
export function withMirror<T extends OscPacketLike>(packets: T[], target: { host: string; port: number } | null = mirrorTarget()): T[] {
  if (!target || !packets.length) return packets;
  const copies = packets.filter((p) => !(p.host === target.host && p.port === target.port)).map((p) => ({ ...p, host: target.host, port: target.port }));
  return copies.length ? [...packets, ...copies] : packets;
}
