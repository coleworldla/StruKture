/**
 * The one identity rule of the set list and the song library (libraryStore.ts). Pure.
 *
 *  1. A song is the pair (id, sha256): `sha256` is the fingerprint of its audio bytes, `id` its name in the set list,
 *     the .struk, the routes, the per-song values — and in the song library's song.json.
 *  2. The id names the bytes. A song of bytes S has the id `song_<S[0:12]>`, the file id — or, when another song of the
 *     same set already has that id (the same file twice: a relink onto a file another song plays), an alternate
 *     `song_<S[0:12]>_<tag>`, made once and kept from then on (the .struk and song.json carry it). A song not hashed
 *     yet (schema ≤ 2, a browser add) keeps the id it has until it is.
 *  3. A library record is a song's only when both match: the record's id and its fingerprint (a song not hashed: the one
 *     record under its id). Everything in that record's folder — analysis.json, the cached channels, spectro.bin,
 *     essentia.json, AudioSlice\capture.json, stems, MIDI, lyrics — is reached through that record, never by an id alone.
 *  4. A record is written into its own folder only, and a folder is made for a song only when the library holds no record
 *     of the song's pair and no song.json it could not read may be that record (libraryStore.heldBack: a folder named for
 *     the song, or one whose other files name its id or bytes) — every other song gets its folder, and the file that
 *     holds a song back is named in the LOG and in SHOW CHECK.
 *  5. Ids are settled from the .struk, not from the set order. On open a stored id that fits its bytes stays; one that
 *     does not takes a new one (settledIdFor) — a legacy `song_<n>_<t>` the file id, or an alternate when a song of the
 *     set keeps that one (or, for a song whose own record is in the library, when another folder holds the file id's
 *     record); an older build's kept id of other bytes (a leftover) always the alternate — only when no song.json the
 *     library cannot read may be the song's (libraryStore.heldBack), its record re-keyed in its own folder with it, and
 *     the stored id kept when that re-key does not go through. That alternate is derived from the stored id (alternateId's
 *     seed), so every open of the show — saved or not, a Save As copy, an older .struk of it — lands on the same id and the
 *     same folder, in any set: a show holding the file id's song, or one without it.
 *
 * A record whose id names other bytes than its own (an older build kept a song's id over a relink) is a leftover: only
 * the song of exactly that pair uses it, and it is re-keyed in place the next time that song's project opens, or when
 * it is added with + FROM LIBRARY (settledIdFor: the same rule).
 */
import { songIdFromSha256 } from '@/persist/hash';

/** The file id of these bytes: `song_<sha256[0:12]>`. */
export const fileId = (sha: string): string => songIdFromSha256(sha);

/** True when `id` names these bytes: their file id, or an alternate of it (rule 2). */
export function idFits(id: string, sha: string): boolean {
  const f = fileId(sha);
  return id === f || (id.startsWith(`${f}_`) && id.length > f.length + 1);
}

/**
 * True when `id` has the shape of a file id or an alternate — `song_<12 hex>` or `song_<12 hex>_<tag>` — whatever bytes
 * it names; a legacy `song_<n>_<t>` (schema ≤ 2) has not. A stored id of that shape that does not fit its song's bytes is
 * a leftover: an older build kept the song's id over a relink, so it names other bytes.
 */
export function isFileShapedId(id: string): boolean {
  return /^song_[0-9a-f]{12}(_[0-9a-z]+)?$/.test(id);
}

/** 32-bit FNV-1a of a string's UTF-16 code units: a stable tag, the same in every build and on every machine. */
function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h >>> 0;
}

let altSeq = 0;
/**
 * An alternate id for these bytes (rule 2), none of `avoid`.
 *  - With a `seed` — the id the song had before (project open, + FROM LIBRARY) — it is derived from it:
 *    `<file id>_<FNV-1a of the seed, base36, 7 places>`, then `…<tag>2`, `…<tag>3` past what `avoid` has. An open that
 *    re-keys a record in its folder and is never saved (the show stays clean: nothing else changed) finds the same id
 *    the next time, as does a Save As copy or an older .struk still naming the seed — and with it the record it re-keyed.
 *  - Without one (Relink audio…, a new add) it is new: a time-based tag, so no library can hold it already.
 */
export function alternateId(sha: string, avoid: ReadonlySet<string>, seed?: string): string {
  if (seed) {
    const base = `${fileId(sha)}_${fnv1a(seed).toString(36).padStart(7, '0')}`;
    if (!avoid.has(base)) return base;
    for (let n = 2; ; n++) if (!avoid.has(`${base}${n}`)) return `${base}${n}`;
  }
  for (;;) {
    const id = `${fileId(sha)}_${Date.now().toString(36)}${(altSeq++ % 1296).toString(36).padStart(2, '0')}`;
    if (!avoid.has(id)) return id;
  }
}

/**
 * The id a song of these bytes takes in a set whose other songs have `others` (rule 2): `current` when it already
 * names them, else the file id, else — another song of the set has it — a new alternate.
 */
export function songIdFor(sha: string, others: Iterable<string>, current?: string): string {
  if (current && idFits(current, sha)) return current;
  const taken = new Set(others);
  const f = fileId(sha);
  return taken.has(f) ? alternateId(sha, taken) : f;
}

/** Whether the song library holds a record of exactly the pair (id, sha) — libraryStore.recordFor, as a predicate. */
export type LibraryHas = (id: string, sha: string) => boolean;

/**
 * The id a song of bytes `sha` takes when its id `id` does not name them (rule 5): a stored song at project open, a
 * leftover record added with + FROM LIBRARY — none of `taken`, the ids the set's other songs have. `own`: the library
 * holds this song's own record (recordFor(id, sha)), so it is that record that is re-keyed in its folder.
 *  - the alternate seeded by `id` (alternateId), when the library has a record of it: an earlier open re-keyed this
 *    song's record to it and the show was not saved since (a quit with nothing changed, a Save As copy, an older .struk);
 *  - a leftover — `id` has a file id's shape (isFileShapedId): an older build kept it over a relink, so the file id of
 *    these bytes is another song's (the one the relink was onto) in some show, if not in this set — always that
 *    alternate. Taking the file id in a set without that song re-keyed the leftover's record to it, and the show that
 *    has that song then gave it the leftover's folder and work, and the leftover a second folder;
 *  - a legacy id with a record of its own: the file id when no song of the set has it and no other folder holds a
 *    record of the file id and these bytes, else that alternate — its own folder is re-keyed in place, never folded
 *    into another folder's record (nor that folder retired);
 *  - a legacy id with none: the file id when no song of the set has it — the library's record of it, if there is one,
 *    is these bytes' work — else that alternate.
 * Pure: the same stored id, set and library give the same id on every open.
 */
export function settledIdFor(s: { id: string; sha: string; own: boolean }, taken: ReadonlySet<string>, libraryHas: LibraryHas): string {
  const alt = alternateId(s.sha, taken, s.id);
  if (libraryHas(alt, s.sha)) return alt;
  if (isFileShapedId(s.id)) return alt;
  const f = fileId(s.sha);
  if (taken.has(f)) return alt;
  return s.own && libraryHas(f, s.sha) ? alt : f;
}

/**
 * Project open (rule 5): the id each stored song takes, independent of the set order.
 *  1. Ids that fit their bytes are kept first — a song's own file id is never lost to a stored id of other bytes the
 *     open could not move — then the ids of songs not hashed yet.
 *  2. A song that is not `movable` (a song.json the library cannot read may be its record: libraryStore.heldBack) and
 *     whose id does not fit takes the alternate seeded by its id when the library already has that record (an earlier
 *     open re-keyed it: nothing is written for it), else keeps its stored id.
 *  3. The rest take settledIdFor's id — never a stored id another song may fall back to (its record's re-key may not go
 *     through: project.ts then gives it its stored id back). A stored id two songs share (a damaged file) stays with the
 *     first; the second never takes the record of that pair as its own (it is the first one's), and one that cannot
 *     move is renamed `<id>_<i>`.
 */
export function settleSongIds(stored: readonly { id: string; sha: string | null; movable: boolean; own: boolean }[], libraryHas: LibraryHas): string[] {
  const out: (string | null)[] = stored.map(() => null);
  const taken = new Set<string>();
  const keep = (i: number, id: string) => { out[i] = id; taken.add(id); };
  stored.forEach((s, i) => { if (s.sha && idFits(s.id, s.sha) && !taken.has(s.id)) keep(i, s.id); });
  stored.forEach((s, i) => { if (!out[i] && !s.sha && !taken.has(s.id)) keep(i, s.id); });
  stored.forEach((s, i) => {
    if (out[i] || !s.sha || s.movable) return;
    const alt = alternateId(s.sha, taken, s.id);
    if (libraryHas(alt, s.sha)) keep(i, alt);
    else if (!taken.has(s.id)) keep(i, s.id);
  });
  // the stored ids a song may go back to: its own record is under it and is to be re-keyed
  const reserved = new Set(stored.filter((s, i) => !out[i] && s.sha && s.movable && s.own).map((s) => s.id));
  stored.forEach((s, i) => {
    if (out[i]) return;
    let id: string;
    if (s.sha && s.movable) {
      const own = s.own && !stored.some((o, j) => out[j] === s.id && o.sha === s.sha);
      const avoid = new Set([...taken, ...[...reserved].filter((r) => r !== s.id)]);
      id = settledIdFor({ id: s.id, sha: s.sha, own }, avoid, libraryHas);
    } else { id = `${s.id}_${i}`; for (let n = 2; taken.has(id); n++) id = `${s.id}_${i}_${n}`; }
    keep(i, id);
  });
  return out as string[];
}
