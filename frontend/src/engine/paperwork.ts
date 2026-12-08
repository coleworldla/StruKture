/**
 * PAPERWORK [0.59.0] — the show on paper: the set list, every song's cue sheet, and one cue sheet a cue type across the
 * whole show (LIGHTING's cues, PYRO's cues …), as one self-contained page. Open it in a browser and print it — to
 * paper, or to a PDF — a page break before each sheet.
 *
 * Read only: the cues come from the show's songs as they are in memory (a song never loaded has no cues to list).
 */
import { allSongData } from './state';
import type { Cue } from './state';
import { allDepts, deptColorOf, deptNameOf } from './cueTypes';
import { useApp } from '@/store/app';
import { useSettings } from '@/settings/settings';
import { useProject } from './projectStore';
import { invoke, isNative } from '@/bridge/juce';
import { log } from '@/log/log';
import { fmt, smpte } from '@/time/smpte';

export interface PaperSong { name: string; dur: number | null; bpm: number | null; tcOffset: string; filler?: boolean; cues: readonly Cue[] }
export interface PaperInput { show: string; fps: string; songs: readonly PaperSong[]; /** when it was made, as text */ made: string }

const esc = (v: unknown) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const span = (sec: number | null) => (sec == null || !Number.isFinite(sec) ? '—' : `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`);
const ordered = (cues: readonly Cue[]) => [...cues].sort((a, b) => a.t - b.t);

function cueRows(song: PaperSong, fps: string, only?: string): string {
  return ordered(song.cues).map((c, i) => ({ c, n: i + 1 })).filter(({ c }) => !only || c.dept === only).map(({ c, n }) => (
    `<tr><td class="n">${n}</td><td class="m">${esc(smpte(c.t, fps, song.tcOffset))}</td><td class="m">${esc(fmt(c.t))}</td>`
    + `<td><i style="background:${esc(c.color ?? deptColorOf(c.dept))}"></i>${esc(deptNameOf(c.dept))}</td><td class="nm">${esc(c.name)}</td>`
    + `<td class="m">${c.dur ? `${c.dur.toFixed(1)} s` : ''}</td><td>${esc(c.notes)}</td></tr>`
  )).join('');
}

const CUE_HEAD = '<tr><th>#</th><th>Timecode</th><th>Time</th><th>Type</th><th>Cue</th><th>Length</th><th>Notes</th></tr>';

/** The whole page. Pure: the same input gives the same HTML. */
export function paperworkHtml(inp: PaperInput): string {
  const songs = inp.songs.filter((s) => !s.filler);
  const total = songs.reduce((a, s) => a + (s.dur ?? 0), 0);
  const cueCount = songs.reduce((a, s) => a + s.cues.length, 0);
  const types = [...allDepts().map((d) => d[0]), ...new Set(songs.flatMap((s) => s.cues.map((c) => c.dept)))].filter((d, i, a) => a.indexOf(d) === i)
    .filter((d) => songs.some((s) => s.cues.some((c) => c.dept === d)));
  const head = `<p class="sub">${esc(inp.show)} · ${esc(inp.fps)} fps · ${esc(inp.made)}</p>`;
  const setList = `<section><h1>Set list</h1>${head}<table><tr><th>#</th><th>Song</th><th>Length</th><th>BPM</th><th>Starts at</th><th>Cues</th></tr>${
    songs.map((s, i) => `<tr><td class="n">${i + 1}</td><td class="nm">${esc(s.name)}</td><td class="m">${span(s.dur)}</td><td class="m">${s.bpm ? esc(Math.round(s.bpm * 10) / 10) : '—'}</td><td class="m">${esc(s.tcOffset || '00:00:00:00')}</td><td class="m">${s.cues.length}</td></tr>`).join('')
  }<tr class="tot"><td></td><td>${songs.length} song${songs.length === 1 ? '' : 's'}</td><td class="m">${span(total)}</td><td></td><td></td><td class="m">${cueCount}</td></tr></table></section>`;
  const bySong = songs.filter((s) => s.cues.length).map((s, i) => (
    `<section><h1>${esc(s.name)}</h1><p class="sub">Cue sheet · song ${songs.indexOf(s) + 1} of ${songs.length} · starts at ${esc(s.tcOffset || '00:00:00:00')} · ${span(s.dur)}${i === 0 ? ` · ${esc(inp.show)}` : ''}</p><table>${CUE_HEAD}${cueRows(s, inp.fps)}</table></section>`
  )).join('');
  const byType = types.map((d) => (
    `<section><h1>${esc(deptNameOf(d))}</h1><p class="sub">Every ${esc(deptNameOf(d))} cue of the show, song by song · a cue's number is its number in its song</p>${
      songs.filter((s) => s.cues.some((c) => c.dept === d)).map((s) => `<h2>${esc(s.name)} <span>${esc(s.tcOffset || '00:00:00:00')}</span></h2><table>${CUE_HEAD}${cueRows(s, inp.fps, d)}</table>`).join('')
    }</section>`
  )).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(inp.show)} — paperwork</title><style>
body{font:11px/1.45 system-ui,Segoe UI,Helvetica,Arial,sans-serif;color:#111;margin:24px;}
h1{font-size:20px;margin:0 0 2px;} h2{font-size:13px;margin:16px 0 4px;} h2 span{font:11px ui-monospace,Consolas,monospace;color:#666;margin-left:8px;}
.sub{color:#666;margin:0 0 10px;} table{border-collapse:collapse;width:100%;margin-bottom:6px;}
th{text-align:left;font-size:9px;letter-spacing:.08em;text-transform:uppercase;color:#666;border-bottom:1.5px solid #111;padding:3px 6px;}
td{border-bottom:1px solid #ddd;padding:3px 6px;vertical-align:top;} .n{width:28px;color:#666;} .m{font-family:ui-monospace,Consolas,monospace;white-space:nowrap;} .nm{font-weight:600;}
td i{display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:6px;} .tot td{border-top:1.5px solid #111;border-bottom:0;font-weight:600;}
section{page-break-after:always;} section:last-child{page-break-after:auto;} tr{page-break-inside:avoid;}
@media print{body{margin:0;}}
</style></head><body>${setList}${bySong}${byType}</body></html>`;
}

/** The show as it is now, for the page. */
export function paperworkInput(made = new Date().toLocaleString()): PaperInput {
  const app = useApp.getState();
  const data = allSongData();
  return {
    show: useProject.getState().name || 'Untitled show', fps: useSettings.getState().set.fps, made,
    songs: app.songs.map((s) => ({ name: s.name, dur: s.dur ?? null, bpm: s.bpm ?? null, tcOffset: s.tcOffset, filler: !!s.filler, cues: data.get(s.id)?.cues ?? [] })),
  };
}

/** CUE SHEET › PAPERWORK: save the page (the desktop app asks where; the browser downloads it). */
export async function exportPaperwork(): Promise<void> {
  const inp = paperworkInput();
  const html = paperworkHtml(inp);
  const name = `${inp.show.replace(/[^\w-]+/g, '_') || 'show'}-paperwork.html`;
  if (isNative()) {
    try { await invoke('saveTextFile', [name, html, '*.html']); } catch (e) { log('warn', 'cues', `paperwork not saved · ${(e as Error).message}`); return; }
  } else {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  const songs = inp.songs.filter((s) => !s.filler);
  log('info', 'cues', `paperwork · ${songs.length} songs, ${songs.reduce((a, s) => a + s.cues.length, 0)} cues · open the .html in a browser and print it (to paper, or Save as PDF)`);
}
