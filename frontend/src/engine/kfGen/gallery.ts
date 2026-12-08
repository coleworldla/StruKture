/**
 * The GENERATOR gallery's RECENT and ★ FAVOURITES — per device (localStorage), never in a project:
 * a show file opens the same on every rig, a habit belongs to the machine.
 */
import { create } from 'zustand';
import { readJSON, writeJSON } from '@/persist/local';

const KEY = 'strukture-generator-gallery-v1';
/** how many generators RECENT keeps */
export const RECENT_MAX = 6;

interface GalleryPrefs { recent: string[]; favs: string[] }

function read(): GalleryPrefs {
  const v = readJSON<Partial<GalleryPrefs>>(KEY, {});
  const ids = (x: unknown) => (Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string') : []);
  return { recent: ids(v.recent).slice(0, RECENT_MAX), favs: ids(v.favs) };
}

export const useGenGallery = create<GalleryPrefs>(() => read());

function save(): void {
  const { recent, favs } = useGenGallery.getState();
  writeJSON(KEY, { recent, favs });
}

/** A generator was used: to the front of RECENT. */
export function noteRecentGenerator(id: string): void {
  const { recent } = useGenGallery.getState();
  if (recent[0] === id) return;
  useGenGallery.setState({ recent: [id, ...recent.filter((x) => x !== id)].slice(0, RECENT_MAX) });
  save();
}

/** ★ on / off (right-click a tile). Returns whether it is a favourite now. */
export function toggleFavouriteGenerator(id: string): boolean {
  const { favs } = useGenGallery.getState();
  const on = !favs.includes(id);
  useGenGallery.setState({ favs: on ? [...favs, id] : favs.filter((x) => x !== id) });
  save();
  return on;
}
