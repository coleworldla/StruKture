import { beforeEach, describe, expect, it } from 'vitest';
import { applySetlistOrder, normalizeSongName, parseSetlistCsv, planOrder } from './setlistOrder';
import { useApp } from '@/store/app';
import { logEntries } from '@/log/log';

describe('set list order from a CSV', () => {
  it('reads one name per row: header rows, numbering, quotes, timecode columns and BOM are ignored', () => {
    expect(parseSetlistCsv('#,Title,TC\n1,Intro Love Love,01:00:00:00\n2,"Problem, The",02:15:00:00\n\n3,Secret,05:15:00:00\n')).toEqual(['Intro Love Love', 'Problem, The', 'Secret']);
    expect(parseSetlistCsv('﻿name\nA\nB\n')).toEqual(['A', 'B']);
    expect(parseSetlistCsv('Only One\r\nTonight\r\n')).toEqual(['Only One', 'Tonight']);
    expect(parseSetlistCsv('1.\tStrata\n2.\tFathom\n')).toEqual(['Strata', 'Fathom']);
    expect(parseSetlistCsv('title;artist\nGo;Somebody\n')).toEqual(['Go']);
    expect(parseSetlistCsv('')).toEqual([]);
  });

  it('normalises names: case, punctuation, extensions, leading numbers, client suffixes', () => {
    expect(normalizeSongName('03 - PROBLEM_TC_02150000 (b17f23)')).toBe('problem');
    expect(normalizeSongName('Shooting Star.wav')).toBe('shooting star');
    expect(normalizeSongName("Don't Fall (Club Mix)")).toBe('don t fall club mix');
    expect(normalizeSongName('7A - Giant Love parade v1')).toBe('giant love parade v1');
  });

  it('plans exact, loose and word matches; the rest keep their order at the end', () => {
    const songs = [
      { id: 'a', name: 'PROBLEM_TC_02150000' }, { id: 'b', name: 'SECRET_TC_05150000' }, { id: 'c', name: 'INTRO LOVE LOVE_TC_01000000' },
      { id: 'd', name: 'SHOOTING STAR_TC_04300000' }, { id: 'e', name: 'Encore jam' },
    ];
    const plan = planOrder(['Intro Love Love', 'Shooting Star (edit)', 'The Secret', 'Problem', 'Nonexistent Song'], songs);
    expect(plan.order).toEqual(['c', 'd', 'b', 'a', 'e']);
    expect(plan.unmatched).toEqual(['Nonexistent Song']);
    expect(plan.leftover).toEqual(['Encore jam']);
    expect(plan.matches.map((m) => m.how)).toEqual(['exact', 'loose', 'loose', 'exact']);
    // a name is used once: duplicates in the file do not steal a second song
    expect(planOrder(['Problem', 'Problem'], songs).order[0]).toBe('a');
    expect(planOrder(['Problem', 'Problem'], songs).unmatched).toEqual(['Problem']);
  });
});

describe('applying the order to the store', () => {
  beforeEach(() => {
    useApp.setState({ songs: [], activeSong: 0 });
    for (const n of ['Alpha', 'Bravo', 'Charlie', 'Delta']) useApp.getState().addSong({ name: n, dur: 10, bpm: null, nEv: null, source: '' }, { activate: false });
    useApp.setState({ activeSong: 2 }); // Charlie
  });

  it('reorders the set list and keeps the active song', () => {
    const plan = applySetlistOrder('title\nDelta\nCharlie\nAlpha\n');
    expect(plan).not.toBeNull();
    expect(useApp.getState().songs.map((s) => s.name)).toEqual(['Delta', 'Charlie', 'Alpha', 'Bravo']);
    expect(useApp.getState().songs[useApp.getState().activeSong].name).toBe('Charlie');
    expect(plan!.leftover).toEqual(['Bravo']);
  });

  it('refuses an empty file without touching the order', () => {
    expect(applySetlistOrder('#\n\n')).toBeNull();
    expect(useApp.getState().songs.map((s) => s.name)).toEqual(['Alpha', 'Bravo', 'Charlie', 'Delta']);
  });

  it('refuses a REAPER marker / region list: its marker names are not a running order [0.40.0]', () => {
    const csv = '#,Name,Start,End,Length\nM1,Delta,0:01.000,,\nR1,Charlie,0:02.000,0:04.000,0:02.000\nM2,Alpha,0:05.000,,\n';
    expect(applySetlistOrder(csv, 'show markers.csv')).toBeNull();
    expect(useApp.getState().songs.map((s) => s.name)).toEqual(['Alpha', 'Bravo', 'Charlie', 'Delta']);
    expect(logEntries().at(-1)).toMatchObject({ level: 'warn', src: 'set list', msg: 'show markers.csv · this is a REAPER marker / region list, not a running order — use the song\'s ⋯ › Import from REAPER… (or drop it on the song)' });
  });

  it('a running order headed #, Name, Start that 0.39.0 read is still read [0.40.0 review, 33/41]', () => {
    expect(applySetlistOrder('#,Name,Start\n1,Delta,0:00\n2,Bravo,3:20\n', 'order.csv')).not.toBeNull();
    expect(useApp.getState().songs.map((s) => s.name)).toEqual(['Delta', 'Bravo', 'Alpha', 'Charlie']);
    expect(applySetlistOrder('#,Name,Start,Duration\n1,Charlie,20:00,3:30\n2,Alpha,20:04,4:00\n', 'order.csv')).not.toBeNull();
    expect(useApp.getState().songs.map((s) => s.name).slice(0, 2)).toEqual(['Charlie', 'Alpha']);
  });
});
