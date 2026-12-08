import { describe, expect, it } from 'vitest';
import { locationToPath, parseRekordboxXml, rbCueLabel, rekordboxTempoMap } from './rekordboxXml';

const XML = `<?xml version="1.0" encoding="UTF-8"?>
<DJ_PLAYLISTS Version="1.0.0">
  <PRODUCT Name="rekordbox" Version="7.1.3" Company="AlphaTheta"/>
  <COLLECTION Entries="2">
    <TRACK TrackID="101" Name="Night Drive" Artist="Test Artist" Album="Demo" TotalTime="245" AverageBpm="124.00"
           Location="file://localhost/C:/Users/dj/Music/Night%20Drive.wav" Tonality="8A">
      <TEMPO Inizio="0.312" Bpm="124.00" Metro="4/4" Battito="2"/>
      <POSITION_MARK Name="Drop" Type="0" Start="61.002" Num="0"/>
      <POSITION_MARK Name="" Type="4" Start="30.000" End="37.742" Num="-1"/>
    </TRACK>
    <TRACK TrackID="102" Name="Tempo Shift" Artist="Other" TotalTime="300" AverageBpm="125.00"
           Location="file://localhost/Users/dj/Music/Tempo%20Shift.mp3">
      <TEMPO Inizio="0.050" Bpm="120.00" Metro="4/4" Battito="1"/>
      <TEMPO Inizio="60.050" Bpm="120.00" Metro="4/4" Battito="1"/>
      <TEMPO Inizio="120.050" Bpm="128.00" Metro="4/4" Battito="1"/>
    </TRACK>
  </COLLECTION>
  <PLAYLISTS><NODE Type="0" Name="ROOT" Count="0"/></PLAYLISTS>
</DJ_PLAYLISTS>`;

describe('rekordbox collection XML', () => {
  it('reads every track with its location, grid and cues', () => {
    const c = parseRekordboxXml(XML);
    expect(c.product).toBe('rekordbox');
    expect(c.version).toBe('7.1.3');
    expect(c.tracks).toHaveLength(2);
    const t = c.tracks[0];
    expect(t).toMatchObject({ id: '101', name: 'Night Drive', artist: 'Test Artist', totalTime: 245, bpm: 124, tonality: '8A' });
    expect(t.path).toBe('C:\\Users\\dj\\Music\\Night Drive.wav');
    expect(t.tempos).toEqual([{ inizio: 0.312, bpm: 124, metro: '4/4', battito: 2 }]);
    expect(t.marks.map(rbCueLabel)).toEqual(['MEMORY LOOP', 'HOT CUE A']);
    expect(t.marks[0]).toMatchObject({ start: 30, end: 37.742, num: -1, type: 4 });
  });

  it('reads a cue\'s colour from Red / Green / Blue, null when one is missing or out of range; a hot loop is a HOT LOOP [0.40.0]', () => {
    const xml = `<DJ_PLAYLISTS Version="1.0.0"><COLLECTION Entries="1">
      <TRACK TrackID="1" Name="Colours" TotalTime="200">
        <POSITION_MARK Name="Drop" Type="0" Start="61.002" Num="0" Red="255" Green="0" Blue="127"/>
        <POSITION_MARK Name="" Type="4" Start="70" End="78" Num="1" Red="40" Green="226" Blue="20"/>
        <POSITION_MARK Name="half" Type="0" Start="80" Num="2" Red="255" Green="10"/>
        <POSITION_MARK Name="big" Type="0" Start="90" Num="3" Red="256" Green="0" Blue="0"/>
        <POSITION_MARK Name="frac" Type="0" Start="95" Num="4" Red="1.5" Green="0" Blue="0"/>
        <POSITION_MARK Name="mem" Type="0" Start="100" Num="-1"/>
      </TRACK></COLLECTION></DJ_PLAYLISTS>`;
    const marks = parseRekordboxXml(xml).tracks[0].marks;
    expect(marks.map((m) => m.color)).toEqual(['#ff007f', '#28e214', null, null, null, null]);
    expect(marks.map(rbCueLabel)).toEqual(['HOT CUE A', 'HOT LOOP B', 'HOT CUE C', 'HOT CUE D', 'HOT CUE E', 'MEMORY CUE']);
    expect(parseRekordboxXml(XML).tracks[0].marks.map((m) => m.color)).toEqual([null, null]);
  });

  it('turns file locations into local paths on Windows and macOS', () => {
    expect(locationToPath('file://localhost/D:/Sets/a%20%26%20b.aiff')).toBe('D:\\Sets\\a & b.aiff');
    expect(locationToPath('file://localhost/Users/dj/Music/x.mp3')).toBe('/Users/dj/Music/x.mp3');
    expect(locationToPath('file:///Volumes/USB/x.mp3')).toBe('/Volumes/USB/x.mp3');
    expect(locationToPath('file://localhost/C:/100%.wav')).toBe('C:\\100%.wav');
  });

  it('refuses a file that is not a rekordbox collection', () => {
    expect(() => parseRekordboxXml('<plist version="1.0"><dict/></plist>')).toThrow(/not a rekordbox collection/);
    expect(() => parseRekordboxXml('<DJ_PLAYLISTS><oops')).toThrow(/not valid XML/);
    expect(() => parseRekordboxXml('<DJ_PLAYLISTS Version="1"></DJ_PLAYLISTS>')).toThrow(/no COLLECTION/);
  });

  it('anchors a constant grid on the bar’s beat 1', () => {
    const map = rekordboxTempoMap(parseRekordboxXml(XML).tracks[0].tempos, 245)!;
    // Inizio 0.312 is beat 2 of its bar: beat 1 falls one beat (60/124 s) earlier
    expect(map).toHaveLength(1);
    expect(map[0].start).toBe(0);
    expect(map[0].bpm).toBe(124);
    expect(map[0].anchor).toBeCloseTo(0.312 - 60 / 124, 9);
  });

  it('keeps one range per real tempo change', () => {
    const map = rekordboxTempoMap(parseRekordboxXml(XML).tracks[1].tempos, 300)!;
    expect(map.map((r) => [r.start, r.bpm])).toEqual([[0, 120], [120.05, 128]]);
    expect(map[1].anchor).toBeCloseTo(120.05, 9);
    expect(rekordboxTempoMap([], 300)).toBeNull();
  });
});
