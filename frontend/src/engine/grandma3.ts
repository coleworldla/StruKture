/**
 * TO GRANDMA3 [0.59.0] — the show's cues as a grandMA3 plugin that builds the cue lists on the desk: one sequence a cue
 * type that has cues (LIGHTING, PYRO, a type of the show's own …), each cue of the show in it, in show order, named with
 * its song and its timecode. The lighting programmer runs the plugin once and has every cue as a labelled, empty cue to
 * program into — in the order and under the names the cue sheet has.
 *
 * What it is made from. Only what grandMA3 onPC 2.5.1 ships itself was used, so nothing here is guessed:
 * - the plugin file: lib_plugins/examples/execute_example — `<GMA3><UserPlugin Name Version><ComponentLua Name FileName/>`
 *   beside a .lua that ends `return Main`;
 * - building a sequence: lib_plugins/hw_test/hardware_test/hardware_showfile_count_down.lua — `Cmd("Store Sequence N /nc")`,
 *   `DataPool().Sequences:Ptr(N)`, `seq:Resize(0)`, `coroutine.yield()`, `seq.Name = …`, `seq:ToAddr()`,
 *   `Cmd('store <addr> cue i "Name" /NC')`; `Confirm(title, text)`, `Echo`, `ErrEcho` from the same folder.
 *
 * What it does not do: place timecode events (the timecode show's object model is in no file grandMA3 ships, so it was
 * not written blind) — each cue carries its timecode in its name instead. And it has not been run on a console: try it
 * in a copy of the show first. It never writes over a sequence: it looks for a block of free numbers from 901, says
 * which it will use, and builds nothing without a yes.
 */
import { allSongData } from './state';
import type { Cue } from './state';
import { allDepts, deptNameOf } from './cueTypes';
import { useApp } from '@/store/app';
import { useSettings } from '@/settings/settings';
import { useProject } from './projectStore';
import { usePrefs } from '@/persist/prefs';
import { fs } from '@/persist/fs';
import { basename, dirname, join, safeFileName } from '@/persist/paths';
import { invoke, isNative } from '@/bridge/juce';
import { log } from '@/log/log';
import { smpte } from '@/time/smpte';

export interface Ma3Song { name: string; tcOffset: string; filler?: boolean; cues: readonly Cue[] }
export interface Ma3Sequence { name: string; cues: string[] }

/** the first sequence number the plugin tries; it moves on by 100 until a whole block is free */
export const MA3_FIRST_SEQUENCE = 901;
/** a cue's name on the desk: no quote (it ends the command's name), no control character, not endless */
const NAME_MAX = 96;
export function ma3Name(s: string): string {
  return s.replace(/["\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);
}

/** the first `n` characters of a name, the last of them … when that is not all of it */
const cut = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, Math.max(0, n - 1)).replace(/[\ud800-\udbff]$/, '').trimEnd()}…`);

/**
 * A cue's name on the desk: its own, the song's and its timecode. What does not fit comes off the cue's name first, then
 * off a song name longer than half the room — never off the timecode, which the operator reads the cue by [0.64.0].
 */
function ma3CueName(cue: string, song: string, tc: string): string {
  const name = ma3Name(cue) || 'Cue', of = ma3Name(song);
  const room = NAME_MAX - ` ·  · ${tc}`.length;
  const songPart = cut(of, Math.max(Math.floor(room / 2), room - name.length));
  return ma3Name(`${cut(name, room - songPart.length)} · ${songPart} · ${tc}`);
}

/** One sequence a cue type that has cues, in the show's type order: every cue of that type, song by song, in time order. */
export function ma3Sequences(songs: readonly Ma3Song[], fps: string): Ma3Sequence[] {
  const real = songs.filter((s) => !s.filler);
  const types = [...allDepts().map((d) => d[0]), ...real.flatMap((s) => s.cues.map((c) => c.dept))].filter((d, i, a) => a.indexOf(d) === i);
  const out: Ma3Sequence[] = [];
  for (const type of types) {
    const cues: string[] = [];
    for (const s of real) {
      for (const c of [...s.cues].sort((a, b) => a.t - b.t)) {
        if (c.dept === type) cues.push(ma3CueName(c.name, s.name, smpte(c.t, fps, s.tcOffset)));
      }
    }
    if (cues.length) out.push({ name: ma3Name(`SK ${deptNameOf(type)}`), cues });
  }
  return out;
}

/** a Lua string literal: double-quoted, with the two characters that need a backslash (ma3Name leaves no other) */
const lua = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/** The plugin's Lua. Pure: the same sequences give the same text. */
export function ma3Lua(show: string, sequences: readonly Ma3Sequence[], made: string): string {
  const total = sequences.reduce((a, s) => a + s.cues.length, 0);
  const table = sequences.map((s) => `  { name = ${lua(s.name)}, cues = {\n${s.cues.map((c) => `    ${lua(c)},`).join('\n')}\n  } },`).join('\n');
  return `-- StruKture cue lists for grandMA3 — ${ma3Name(show)} — ${ma3Name(made)}
-- Run this plugin once. It builds ${sequences.length} sequence${sequences.length === 1 ? '' : 's'} (${total} cues), one a cue type, every cue an empty cue named
-- with its song and its timecode. It never writes over a sequence: it takes the first block of free numbers from
-- ${MA3_FIRST_SEQUENCE} on, says which, and builds nothing without a yes. It places no timecode events.

local SEQUENCES = {
${table}
}
local FIRST = ${MA3_FIRST_SEQUENCE}
local TITLE = "StruKture cues"

-- the first number from FIRST on (in steps of 100) where every sequence this plugin needs is free
local function freeBlock()
  local base = FIRST
  while base < 9000 do
    local free = true
    for i = 1, #SEQUENCES do
      if DataPool().Sequences:Ptr(base + i - 1) ~= nil then free = false end
    end
    if free then return base end
    base = base + 100
  end
  return nil
end

local function Main(display_handle, argument)
  local base = freeBlock()
  if base == nil then
    Confirm(TITLE, "No free block of " .. #SEQUENCES .. " sequence numbers was found from " .. FIRST .. " on. Nothing was changed.")
    return
  end
  local last = base + #SEQUENCES - 1
  if not Confirm(TITLE, "Build " .. #SEQUENCES .. " sequences, " .. base .. " to " .. last .. ", with ${total} cues in all? Nothing that exists is changed.") then
    return
  end
  for i = 1, #SEQUENCES do
    local s = SEQUENCES[i]
    local number = base + i - 1
    Cmd("Store Sequence " .. number .. " /nc")
    local seq = DataPool().Sequences:Ptr(number)
    if seq == nil then
      ErrEcho("StruKture: sequence " .. number .. " could not be stored - stopped there")
      return
    end
    seq:Resize(0)
    coroutine.yield()
    seq.Name = s.name
    for c = 1, #s.cues do
      Cmd("store " .. seq:ToAddr() .. " cue " .. c .. ' "' .. s.cues[c] .. '" /NC')
    end
    Echo("StruKture: sequence " .. number .. " " .. s.name .. " - " .. #s.cues .. " cues")
  end
  Echo("StruKture: done - sequences " .. base .. " to " .. last)
end

return Main
`;
}

/** The plugin's XML, as grandMA3's own example plugin has it: the .lua beside it, by file name. */
export function ma3Xml(pluginName: string, luaFile: string): string {
  const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<GMA3 DataVersion="0.8.84.0">\n    <UserPlugin Name="${esc(pluginName)}" Version="0.0.0.0">\n        <ComponentLua Name="${esc(basename(luaFile, true))}" FileName="${esc(luaFile)}" />\n    </UserPlugin>\n</GMA3>\n`;
}

/** The show's songs as the export reads them. */
export function ma3Songs(): Ma3Song[] {
  const data = allSongData();
  return useApp.getState().songs.map((s) => ({ name: s.name, tcOffset: s.tcOffset, filler: !!s.filler, cues: data.get(s.id)?.cues ?? [] }));
}

/** CUE SHEET › TO GRANDMA3: pick where the plugin goes; its .xml and .lua are written side by side. */
export async function exportGrandMa3(): Promise<void> {
  const show = useProject.getState().name || 'Untitled show';
  const sequences = ma3Sequences(ma3Songs(), useSettings.getState().set.fps);
  if (!sequences.length) { log('warn', 'cues', 'TO GRANDMA3 · the show has no cues to send (a song that was never loaded in this session lists none)'); return; }
  const stem = `StruKture cues ${safeFileName(show, 'show')}`.replace(/[^\w -]+/g, '_');
  const text = ma3Lua(show, sequences, new Date().toLocaleString());
  const total = sequences.reduce((a, s) => a + s.cues.length, 0);
  if (!isNative()) {
    for (const [name, body] of [[`${stem}.xml`, ma3Xml(stem, `${stem}.lua`)], [`${stem}.lua`, text]] as const) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([body], { type: 'text/plain' }));
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    }
  } else {
    let picked = '';
    try { picked = String(await invoke<string>('pickSaveFile', ['Save the grandMA3 plugin', '*.xml', usePrefs.getState().home, `${stem}.xml`]) || '').trim(); } catch (e) { log('warn', 'cues', `TO GRANDMA3 · ${(e as Error).message}`); return; }
    if (!picked) { log('info', 'cues', 'TO GRANDMA3 cancelled'); return; }
    const base = basename(picked, true) || stem;
    const dir = dirname(picked);
    try {
      await fs().writeText(join(dir, `${base}.lua`), text);
      await fs().writeText(join(dir, `${base}.xml`), ma3Xml(base, `${base}.lua`));
    } catch (e) { log('warn', 'cues', `TO GRANDMA3 · not written · ${(e as Error).message}`); return; }
  }
  log('info', 'cues', `TO GRANDMA3 · ${sequences.length} sequence${sequences.length === 1 ? '' : 's'} (${sequences.map((s) => `${s.name} ${s.cues.length}`).join(', ')}), ${total} cues · put the .xml and the .lua in the desk's plugins folder, import the plugin and run it once — it asks before it builds, and never writes over a sequence. Not yet run on a console: try it in a copy of the show first`);
}
