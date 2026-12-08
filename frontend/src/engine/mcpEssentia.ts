/**
 * ESSENTIA over MCP: a model does what the panel does — LISTEN, ANALYZE SONG, the settings — through the same module
 * (essentia.ts), so every call shows in the panel and the LOG, and with FOLLOW THE MODEL the ESSENTIA panel opens on
 * it. essentia_song_values hands a song's curves over as numbers, scaled as ROUTING reads them, to write keys from.
 */
import type { McpTool } from './mcp';

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });
const str = (description: string) => ({ type: 'string', description });
const num = (description: string) => ({ type: 'number', description });
const bool = (description: string) => ({ type: 'boolean', description });

function only(a: Record<string, unknown>, keys: string[]): void {
  for (const k of Object.keys(a)) if (!keys.includes(k)) throw new Error(`unknown argument: ${k}`);
}

async function songById(id: unknown): Promise<{ id: string; name: string }> {
  const { useApp } = await import('@/store/app');
  const { E } = await import('./state');
  const songs = useApp.getState().songs;
  const want = id === undefined ? E.songId : String(id);
  const s = songs.find((x) => x.id === want) ?? (id !== undefined ? songs.find((x) => x.name.toLowerCase() === String(id).toLowerCase()) : undefined);
  if (!s) throw new Error(id === undefined ? 'no song is active' : `no song "${String(id)}" in the set list`);
  return { id: s.id, name: s.name };
}

const round = (v: number, d = 4) => (Number.isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d : null);

export const ESSENTIA_TOOLS: McpTool[] = [
  {
    name: 'essentia_status',
    description: 'ESSENTIA as it stands: whether this build carries Essentia and its version; LISTEN (live analysis of the REALTIME capture) on or off, whether it hears the capture, its frame rate and CPU; every feature\'s live value (raw, in its unit, and 0–1 as the ESS· ROUTING source reads it); the active song\'s ESSENTIA analysis (tempo and its confidence, key, EBU R128 loudness, beats, onsets, the curves it carries) or that it has none; an ANALYZE SONG job running; the settings. ESS· sources: ess:<feature> in ROUTING (route_signal).',
    inputSchema: obj({}),
    run: async (a) => {
      only(a, []);
      const m = await import('./essentia');
      const { normalizeEssentia } = await import('@/settings/essentiaConfig');
      const { useSettings } = await import('@/settings/settings');
      const { E } = await import('./state');
      const { useApp } = await import('@/store/app');
      await m.probeEssentia();
      const st = m.useEssentia.getState();
      const c = normalizeEssentia(useSettings.getState().set.essentia);
      const { frame } = m.essLiveNow();
      const live = m.essLive() && frame
        ? Object.fromEntries(m.ESS_FEATURES.map((f) => [f.id, { raw: round(f.id === 'onset' || f.id === 'beat' || f.id === 'beatPhase' ? m.liveValue(f.id) : m.frameValue(frame, f.id)), value: round(m.liveValue(f.id)) }]))
        : null;
      const song = useApp.getState().songs.find((s) => s.id === E.songId) ?? null;
      const s = song ? await m.ensureEssSong(song.id) : null;
      return {
        available: st.available, version: st.version, listen: c.listen, hearing: st.hearing, status: st.status || null,
        sampleRate: st.sampleRate, frameRate: st.frameRate, cpuPercent: st.cpu, warning: st.warning || null,
        settings: c, live,
        song: song ? {
          id: song.id, name: song.name, analysed: !!s,
          ...(s && {
            bpm: round(s.file.bpm, 2), bpmConfidence: round(s.file.bpmConfidence, 2), key: s.file.key, scale: s.file.scale, keyStrength: round(s.file.keyStrength, 2),
            integratedLufs: round(s.file.loudness.integrated, 1), loudnessRangeLu: round(s.file.loudness.range, 1), beats: s.file.beats.length, onsets: s.file.onsets.length,
            curves: [...s.curves.keys()], curveFps: round(s.fps, 3), analysedWith: s.file.settings, channel: s.file.source?.channel ?? 'stereo',
          }),
        } : null,
        job: st.job,
        batch: st.batch,
        // the DJ decks: the set-list song each plays, whether ESSENTIA has analysed it, and where the deck's DECK·KEY …
        // sources come from — essentia (its analysis), player (PLAYER FALLBACK: rekordbox's info) or none [0.35.1, 0.35.5]
        decks: await (async () => {
          const { useDeckSync } = await import('./deckSync');
          const { deckLabel } = await import('./deckMatch');
          const de = await import('./deckEssentia');
          const songs = useApp.getState().songs;
          return (useDeckSync.getState().snap?.decks ?? []).map((d) => {
            const s2 = de.deckEssState(d);
            const r = de.deckEssReadout(d);
            return {
              deck: deckLabel(d.player), player: d.player, playing: d.playing, song: s2 ? songs.find((x) => x.id === s2.songId)?.name ?? null : null, analysed: !!s2?.analysed,
              track: d.track?.title ?? null, source: r.source, key: r.key, bpm: r.bpm,
              values: Object.fromEntries(['onset', 'beat', 'beatPhase', 'bpm', 'key', 'momentary', 'shortTerm', 'rms', 'centroid'].map((id) => [id, round(de.deckEssMeter(d, id).value)])),
            };
          });
        })(),
        sources: m.ESS_FEATURES.map((f) => ({ source: m.essSourceKey(f.id), name: m.essSourceName(f.id), group: f.group })),
        deckSources: 'deckess:<f | player>:<feature> — DECK·KEY, DECK 2·ONSET, MIX·MOMENTARY, DECK·BEAT PULSE …: every ESSENTIA feature at each deck\'s playhead (f = the deck DECK SYNC follows). An analysed set-list song gives them all from ESSENTIA\'s analysis; any other track, with PLAYER FALLBACK on (deckFallback), what the player tells: ONSET from rekordbox\'s waveform hits, BEAT PULSE / BEAT PHASE from its grid, BPM the deck\'s tempo, KEY / MINOR from rekordbox\'s key, RMS / MOMENTARY / SHORT-TERM / INTEGRATED / RANGE from its waveform\'s level, CENTROID from its band balance; the rest read 0',
      };
    },
  },
  {
    name: 'essentia_listen',
    description: 'LISTEN on or off: Essentia analyses the REALTIME capture live (~90 frames a second, on its own thread), and starts the capture if it is off. While it hears audio, ESS· routes follow it; off, they follow the active song\'s ESSENTIA analysis. Saved with the project.',
    inputSchema: obj({ on: bool('true to listen, false to stop') }, ['on']),
    run: async (a) => {
      only(a, ['on']);
      if (typeof a.on !== 'boolean') throw new Error('on must be true or false');
      const m = await import('./essentia');
      await m.probeEssentia();
      if (a.on && m.useEssentia.getState().available === false) throw new Error(m.useEssentia.getState().status || 'Essentia is not in this build');
      m.setListen(a.on);
      return { listen: a.on, note: a.on ? 'essentia_status shows the live values once the capture is heard' : 'ESS· routes now follow the active song\'s analysis' };
    },
  },
  {
    name: 'essentia_analyze_song',
    description: 'ANALYZE SONG: Essentia over a whole song file — its frames (the features LIVE measures), its tempo and beats (RhythmExtractor2013), its onsets, its key and its EBU R128 loudness — stored as essentia.json in the song\'s library folder, replacing an earlier analysis. Waits until it is done (a few seconds a song). song: id or name (default the active song). A song with timecode on one side is analysed from its music side.',
    inputSchema: obj({ song: str('song id or name; default the active song') }),
    run: async (a) => {
      only(a, ['song']);
      const m = await import('./essentia');
      const s = await songById(a.song);
      const ok = await m.analyzeEssSong(s.id);
      const job = m.useEssentia.getState().job;
      if (!ok) throw new Error(job?.error || `ANALYZE SONG ${job?.state ?? 'failed'}`);
      const r = m.essSong(s.id);
      if (!r) throw new Error('the analysis finished but could not be read back');
      return {
        song: s.name, bpm: round(r.file.bpm, 2), bpmConfidence: round(r.file.bpmConfidence, 2), key: r.file.key, scale: r.file.scale, keyStrength: round(r.file.keyStrength, 2),
        integratedLufs: round(r.file.loudness.integrated, 1), loudnessRangeLu: round(r.file.loudness.range, 1), beats: r.file.beats.length, onsets: r.file.onsets.length,
        curves: [...r.curves.keys()], durationSeconds: round(r.file.source?.duration ?? 0, 2),
      };
    },
  },
  {
    name: 'essentia_analyze_all',
    description: 'ANALYZE ALL: every set-list song that has no current ESSENTIA analysis (again: true — every song, after changing the settings), one after another, so the decks\' Essentia sources (DECK·KEY, DECK 2·ONSET …), ESS· and the panel have the whole set. Returns once it has started, with how many songs it will analyse; essentia_status shows its progress (batch) and what it could not analyse. A few seconds a song.',
    inputSchema: obj({ again: bool('true analyses every song again') }),
    run: async (a) => {
      only(a, ['again']);
      const m = await import('./essentia');
      if (m.useEssentia.getState().batch?.running) throw new Error('ANALYZE ALL is already running — essentia_status shows it');
      const done = m.analyzeAllEss(a.again === true);
      // wait until it has looked through the set list (or finished), so the answer says what it will do
      for (let i = 0; i < 100; i++) {
        const b = m.useEssentia.getState().batch;
        if (b && (!b.running || b.current !== 'looking through the set list')) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      const b = m.useEssentia.getState().batch;
      if (b && !b.running && b.total === 0 && b.failed.some((f) => f.name === 'ANALYZE ALL')) throw new Error(b.failed[0].error);
      void done;
      return { running: !!b?.running, songs: b?.total ?? 0, alreadyAnalysed: b?.skipped ?? 0, noAudio: b?.failed.map((f) => f.name) ?? [], hint: 'essentia_status › batch shows the progress' };
    },
  },
  {
    name: 'essentia_song_values',
    description: 'A song\'s ESSENTIA features as numbers, each 0–1 exactly as its ESS· ROUTING source reads it (raw too, in its unit): sampled from `from` to `to` seconds every `step` seconds (default the curve rate, ~21.5 a second), at most 4000 values in all. Also the beat and onset times in that span. Use it to write KEYFRAMES from what Essentia heard (set_keyframes). features: ids as essentia_status lists them (centroid, flux, momentary, onsetStrength, chroma0 …). The song must have been analysed (essentia_analyze_song).',
    inputSchema: obj({
      song: str('song id or name; default the active song'),
      features: { type: 'array', items: { type: 'string' }, description: 'feature ids, e.g. ["momentary", "centroid", "flux"]' },
      from: num('start, seconds (default 0)'), to: num('end, seconds (default the song\'s end)'), step: num('seconds between samples (default 1 / curve rate)'),
    }, ['features']),
    run: async (a) => {
      only(a, ['song', 'features', 'from', 'to', 'step']);
      const m = await import('./essentia');
      const s = await songById(a.song);
      const r = m.essSong(s.id) ?? (await m.ensureEssSong(s.id));
      if (!r) throw new Error(`"${s.name}" has no ESSENTIA analysis — essentia_analyze_song first`);
      const ids = Array.isArray(a.features) ? a.features.map(String) : [];
      if (!ids.length) throw new Error('features: at least one feature id');
      const bad = ids.filter((id) => !m.essFeature(id));
      if (bad.length) throw new Error(`unknown feature${bad.length > 1 ? 's' : ''}: ${bad.join(', ')} — essentia_status lists them`);
      const dur = r.file.source?.duration ?? 0;
      const from = Math.max(0, Number(a.from ?? 0) || 0);
      const to = Math.min(dur, a.to === undefined ? dur : Number(a.to));
      if (!(to > from)) throw new Error('to must be after from');
      let step = a.step === undefined ? 1 / r.fps : Number(a.step);
      if (!(step > 0)) throw new Error('step must be positive');
      const perFeature = Math.floor(4000 / ids.length);
      if ((to - from) / step + 1 > perFeature) step = (to - from) / Math.max(1, perFeature - 1);
      const times: number[] = [];
      for (let t = from; t <= to + 1e-9 && times.length < perFeature; t += step) times.push(round(t, 4) as number);
      const features = Object.fromEntries(ids.map((id) => [id, {
        unit: m.essFeature(id)?.unit ?? '',
        value: times.map((t) => round(m.songValue(r, id, t))),
        raw: times.map((t) => round(m.songRaw(r, id, t))),
      }]));
      return {
        song: s.name, from: round(from, 3), to: round(to, 3), step: round(step, 4), times, features,
        beats: r.file.beats.filter((b) => b >= from && b <= to), onsets: r.file.onsets.filter((o) => o >= from && o <= to),
      };
    },
  },
  {
    name: 'essentia_settings',
    description: 'Change ESSENTIA\'s settings (saved with the project; LIVE takes them at once, a song on its next essentia_analyze_song): onsetMethod hfc | complex | flux | melflux | rms; onsetSensitivity 0–1; bpmMin / bpmMax (the tempo range, at least 20 BPM wide); keyProfile bgate | edma | edmm | braw | temperley | krumhansl | shaath | diatonic | noland | gomez; keySeconds (LIVE key window, 2–60); smoothMs (ESS· routes ease continuous values, 0–2000); deckFallback (PLAYER FALLBACK: a deck whose track ESSENTIA has not analysed gives what the player tells on its DECK·KEY … sources; on by default). Returns the settings as they now are.',
    inputSchema: obj({
      onsetMethod: str('hfc | complex | flux | melflux | rms'), onsetSensitivity: num('0 – 1'), bpmMin: num('40 – 180'), bpmMax: num('60 – 250'),
      keyProfile: str('bgate | edma | edmm | braw | temperley | krumhansl | shaath | diatonic | noland | gomez'), keySeconds: num('2 – 60'), smoothMs: num('0 – 2000'),
      deckFallback: bool('PLAYER FALLBACK on or off'),
    }),
    run: async (a) => {
      const keys = ['onsetMethod', 'onsetSensitivity', 'bpmMin', 'bpmMax', 'keyProfile', 'keySeconds', 'smoothMs', 'deckFallback'];
      only(a, keys);
      const { ESS_KEY_PROFILES, ESS_ONSET_METHODS, normalizeEssentia } = await import('@/settings/essentiaConfig');
      if (a.onsetMethod !== undefined && !ESS_ONSET_METHODS.some((x) => x.id === a.onsetMethod)) throw new Error(`onsetMethod: one of ${ESS_ONSET_METHODS.map((x) => x.id).join(', ')}`);
      if (a.keyProfile !== undefined && !ESS_KEY_PROFILES.some((x) => x.id === a.keyProfile)) throw new Error(`keyProfile: one of ${ESS_KEY_PROFILES.map((x) => x.id).join(', ')}`);
      const m = await import('./essentia');
      m.setEssentiaConfig(a as never, 'ESSENTIA settings (MCP)');
      const { useSettings } = await import('@/settings/settings');
      return normalizeEssentia(useSettings.getState().set.essentia);
    },
  },
];
