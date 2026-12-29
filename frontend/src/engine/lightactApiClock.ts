/**
 * LIGHTACT API — LightAct's own time beside StruKture's, for a LightAct row on this computer, however it is driven (OSC, API or
 * timecode). To look at only: nothing here moves LightAct. The two clocks run free after a play, and a seek to correct a
 * small difference would show in the picture; to lock them is TC CHASE's job.
 */
import { useEffect } from 'react';
import { useSettings } from '@/settings/settings';
import { sendsOverApi, type TransportApp } from '@/settings/transportPresets';
import { useApp, type Song } from '@/store/app';
import { now, useTransport } from './clock';
import type { ApiTimeline } from './lightactApi';
import { matchOf, rowIsHere, useLightactApi, useLightactReading, watchLightactTime } from './lightactApiStore';
import { movedAt } from './lightactApiTransport';
import { clockSong } from './transportReading';

/** a reading older than this is shown as it was: LightAct is not answering, and nothing is made up */
const FRESH_MS = 1000;
/** LightAct has done a play or a seek by then (measured: 28 to 61 ms); what it said before that is from before the jump */
const SETTLE_MS = 120;
/** what the two differ by less than this is LightAct's next frame */
const IN_STEP_SEC = 0.005;

/** Where a timeline stands now: LightAct's last word, running on from there while it plays. null = nothing heard of it. */
export function timelineTime(id: number): { time: number; state: string; fresh: boolean } | null {
  const { reading } = useLightactReading.getState(), at = reading?.by.get(id);
  if (!reading || !at) return null;
  const age = performance.now() - reading.at, fresh = age < FRESH_MS;
  return { time: at.time + (fresh && at.state === 'playing' ? Math.max(0, age) / 1000 : 0), state: at.state, fresh };
}

/** How far the timeline of the song (`songId`) is from StruKture's position, in words; '…' while it is not known, or that song's audio is not the clock's yet. */
export function timeDifference(id: number, songId?: string): string {
  const t = timelineTime(id), { reading } = useLightactReading.getState();
  if (!t?.fresh || reading!.at < movedAt() + SETTLE_MS || (songId && clockSong()?.id !== songId)) return '…';
  const { playing } = useTransport.getState(), runs = t.state === 'playing';
  if (runs !== playing) return runs ? 'LightAct plays on' : 'LightAct stands still';
  const d = t.time - now(), by = Math.abs(d);
  return by < IN_STEP_SEC ? 'in step' : `${by.toFixed(by < 10 ? 2 : 1)} s ${d < 0 ? 'behind' : 'ahead'}`;
}

/** The LightAct row whose time is shown: one that is on and on this computer, first the one driven over the API. */
export function lightactRowHere(apps: readonly TransportApp[]): TransportApp | undefined {
  const here = apps.filter((a) => a.on && a.preset === 'lightact' && rowIsHere(a));
  return here.find(sendsOverApi) ?? here[0];
}

/** The active song's timeline and its play state, read while the component is on screen. */
export function useLightactTime(app: TransportApp | undefined): { song: Song | undefined; timeline: ApiTimeline | undefined; state: string } {
  useLightactApi((s) => s.revision);
  useLightactApi((s) => s.state);
  useSettings((s) => s.set.transportApps);
  const song = useApp((s) => s.songs[s.activeSong]);
  const timeline = app && song ? matchOf(app, song.id)?.timeline ?? undefined : undefined;
  const state = useLightactReading((s) => (timeline && s.reading?.by.get(timeline.id)?.state) || '');
  const on = !!app;
  useEffect(() => (on ? watchLightactTime() : undefined), [on]);
  return { song, timeline, state };
}
