/**
 * CUE SHEET › FROM REAPER / TO REAPER [0.40.0] — the REAPER round trip of the active song's cues and sections
 * (engine/reaperImport.ts). Its own component, so CUE SHEET's bar never re-renders for it; it reads the active song and
 * the transport's play state, nothing that polls.
 */
import { useRef, type ChangeEvent } from 'react';
import { useApp } from '@/store/app';
import { useTransport } from '@/engine/clock';
import { isPlayingSong } from '@/engine/cues';
import { exportReaperFor, importReaperFile, pickReaperImport, REAPER_ACCEPT } from '@/engine/reaperImport';
import { isNative } from '@/bridge/juce';

const FROM_HELP = 'Bring a REAPER project\'s markers and regions into this song — pick a .rpp, a marker / region CSV from REAPER\'s Region/Marker Manager (Minutes:Seconds or Hours:Minutes:Seconds:Frames) or a .mid. Markers become cues, regions become the song\'s sections. Importing the same file again updates those cues instead of adding copies; cues you placed, named or gave a department or notes stay. One undo step.';
const FROM_PLAYING = 'FROM REAPER brings a REAPER project\'s markers in — not now: this is the song that is playing, and its cues and sections do not change mid-song. Stop first, or import into another song from SET LIST.';
const TO_HELP = 'Write this song\'s cues as REAPER markers and its sections as regions — a .rpp project with the song\'s audio and tempo, a marker / region CSV and a .mid — into the song\'s Reaper folder, and show the folder.';

export function ReaperCueButtons() {
  const song = useApp((s) => s.songs[s.activeSong]);
  // the play state is read for the render: FROM REAPER greys out while this song plays
  useTransport((s) => s.playing);
  const input = useRef<HTMLInputElement>(null);
  const playing = !!song && isPlayingSong(song.id);
  const from = () => {
    if (!song) return;
    if (isNative()) void pickReaperImport(song.id);
    else input.current?.click();
  };
  const picked = (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (f && song) void importReaperFile(song.id, f, { by: 'ui' }).catch(() => undefined);
  };
  return (
    <>
      <button className="cbtn" disabled={!song || playing} data-help-title="FROM REAPER" data-help={playing ? FROM_PLAYING : FROM_HELP}
        {...(playing && { 'data-help-disabled': FROM_PLAYING })} onClick={from}>FROM REAPER</button>
      {!isNative() && <input ref={input} type="file" accept={REAPER_ACCEPT} style={{ display: 'none' }} onChange={picked} />}
      <button className="cbtn" disabled={!song || song.dur == null} data-help-title="TO REAPER" data-help={TO_HELP}
        onClick={() => { if (song) void exportReaperFor(song.id); }}>TO REAPER</button>
    </>
  );
}
