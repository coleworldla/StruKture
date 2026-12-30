import { PANEL_NAMES, type PanelKey } from './tree';

export type PanelGroupId = 'song' | 'programming' | 'live' | 'connections' | 'monitoring' | 'help';

export interface PanelGroup {
  id: PanelGroupId;
  label: string;
  panels: readonly PanelKey[];
}

/** Shared order and classification for adding or swapping a panel. Panel keys stay stable for saved layouts. */
export const PANEL_GROUPS: readonly PanelGroup[] = [
  { id: 'song', label: 'SONG & ANALYSIS', panels: ['timeline', 'waveform', 'analysis', 'essentia', 'stems', 'lyrics'] },
  { id: 'programming', label: 'SHOW PROGRAMMING', panels: ['notes', 'keyframes', 'resolumeBrowser', 'resolumeTimeline', 'curves', 'generator', 'moods', 'library', 'cuesheet', 'cuelanes'] },
  { id: 'live', label: 'LIVE & PERFORMANCE', panels: ['perform', 'cuecaller', 'settracker', 'deckviewer', 'deckhistory', 'realtime', 'live'] },
  { id: 'connections', label: 'CONNECTIONS & OUTPUT', panels: ['routing', 'midi', 'timecode', 'decksync', 'resolume', 'lightact', 'notch', 'unreal', 'blender', 'disguise', 'touchdesigner', 'shotz', 'stagedesign'] },
  { id: 'monitoring', label: 'MONITORING', panels: ['showcheck', 'ndi', 'log'] },
  { id: 'help', label: 'HELP', panels: ['guide'] },
];

export const PANEL_DETAILS: Record<PanelKey, { description: string; keywords: string }> = {
  cuelanes: {
    description: 'Lay the song\'s cues out in lanes, one a department or cue type: tap a key to drop a cue as the song plays, drag to move it, stretch it to give it a length.',
    keywords: 'cue lanes types departments hotkeys tap drop cues while playing length duration block bump co2 camera pyro cue out osc',
  },
  cuecaller: {
    description: 'Call the song\'s cues like a stage manager: STANDBY with a bar and beat countdown, then GO on the cue.',
    keywords: 'cue caller calling standby go countdown stage manager departments lighting pyro video camera call sheet',
  },
  timeline: {
    description: 'See song sections, analysis lanes, cues and lyrics together.',
    keywords: 'overview arrangement structure beats tempo markers seek',
  },
  waveform: {
    description: 'Inspect the audio waveform and place section boundaries.',
    keywords: 'audio peaks zoom scrub seek structure',
  },
  analysis: {
    description: 'Inspect song frequencies and create analysis bands.',
    keywords: 'spectrum spectrogram frequency threshold energy fft',
  },
  essentia: {
    description: 'Essentia\'s audio features — spectral, tonal, rhythm, loudness — live from the capture and per song.',
    keywords: 'essentia essentiatd mtg audio features descriptors mfcc centroid flux rolloff hfc pitch chroma hpcp key scale onset bpm beat loudness lufs ebu r128 spectrum',
  },
  stems: {
    description: 'Inspect and listen to vocals, drums, bass and other stems.',
    keywords: 'separation demucs instruments audio create isolate',
  },
  lyrics: {
    description: 'Transcribe, edit and time the words in a song.',
    keywords: 'vocals voice words transcription whisper align timing text',
  },
  notes: {
    description: 'Edit timed notes and their output curves.',
    keywords: 'signal automation envelopes note grid lanes velocity',
  },
  keyframes: {
    description: 'Draw and edit automation tracks over the song.',
    keywords: 'keys points values lanes curves interpolation animation',
  },
  curves: {
    description: 'Shape lane behaviours and note curves.',
    keywords: 'curve lab easing envelope pulse shapes presets behavior automation',
  },
  generator: {
    description: 'Generate keyframes over a song, section or range.',
    keywords: 'patterns waves automation keys beats loop behavior',
  },
  moods: {
    description: 'Blend saved looks across keyframe tracks.',
    keywords: 'states fader gain offset invert presets performance',
  },
  library: {
    description: 'Reuse presets, moves, snapshots and templates.',
    keywords: 'move library saved work reusable copy curves patterns',
  },
  cuesheet: {
    description: 'Mark, edit and export the show\'s cues.',
    keywords: 'cue sheet markers flags department lighting video camera stage csv',
  },
  perform: {
    description: 'Watch the section, the beat and the cue queue from the stage view, with PANIC, BLACKOUT and a FILLERS button for each filler to punt with.',
    keywords: 'performance show arm armed panic lookahead queue filler fillers punt back to song',
  },
  settracker: {
    description: 'Follow the running order against show timecode — its songs and its fillers.',
    keywords: 'set list tracker countdown next song clock progress filler fillers punt',
  },
  realtime: {
    description: 'Capture audio and stream live analysis lanes.',
    keywords: 'real time input microphone gain AudioSlice meter capture device',
  },
  live: {
    description: 'Inspect live input frequencies and bands.',
    keywords: 'microphone spectrum spectrogram frequency threshold audio',
  },
  routing: {
    description: 'Connect analysis and automation to output destinations.',
    keywords: 'route source osc network address target map send midi',
  },
  midi: {
    description: 'Inspect MIDI notes and map devices and channels.',
    keywords: 'piano roll drums bass controller input output clock extraction',
  },
  timecode: {
    description: 'Generate or follow the show clock and sync engines.',
    keywords: 'time code smpte ltc mtc art net pro dj link stagelinq follow sync',
  },
  deckviewer: {
    description: 'Watch every DJ deck live: waveforms, beats and rekordbox phrases, playheads, tempo, pitch and album art.',
    keywords: 'cdj deck decks dj players waveform live playhead bpm pitch rekordbox pro dj link screen monitor beat bar phrase intro chorus album art cover grid',
  },
  deckhistory: {
    description: 'Every track the DJ played: search, keep, save the file off the player, add it to a set list.',
    keywords: 'deck history tracklist played set dj tracks log save download usb sd nfs export csv keep search clear',
  },
  decksync: {
    description: 'Follow the DJ\'s CDJs and rekordbox tracks: the deck plays, the song follows — a track not in the set list starts the DEFAULT filler.',
    keywords: 'pro dj link cdj cdj-3000 xdj djm rekordbox pioneer alphatheta deck dj sync player track follow beat grid filler fallback punt',
  },
  resolume: {
    description: 'Inspect OSC addresses and network messages.',
    keywords: 'commands Resolume Arena LightAct traffic incoming outgoing udp transport',
  },
  resolumeBrowser: {
    description: 'Browse Arena clips and effects and transfer their parameters to KEYFRAMES.',
    keywords: 'Resolume Arena clips composition effects native parameters transfer layer column browser',
  },
  resolumeTimeline: {
    description: 'Arrange Arena clips and composition effects against the song clock.',
    keywords: 'Resolume Arena arrangement timecode clips layers rows columns composition effects automation',
  },
  lightact: {
    description: 'Bind the show to a LightAct project and export its curves into it.',
    // LIGHTACT EXPORT until 0.34.1: its old name still finds it
    keywords: 'light act lightact export binding keyframes tracks timeline bridge',
  },
  notch: {
    description: 'Animate a Notch project from lanes: test live, bake keyframes, render.',
    keywords: 'notch dfx builder render node cli bake keyframes live link composition properties video export',
  },
  // [0.41.0] no word of another section's name in here: a section's name finds exactly its own panels
  unreal: {
    description: 'Drive an Unreal Engine level from lanes over the network: test live, create lanes, bake a Level Sequence.',
    keywords: 'unreal engine ue ue5 editor level sequence sequencer bake actors properties plugin ndisplay network lan bridge',
  },
  // [0.72.0] like UNREAL's: no word of another section's name in here
  blender: {
    description: 'Drive a Blender scene from lanes: right-click a value there to make a lane, test live, bake them as Blender keyframes.',
    keywords: 'blender blend 3d scene objects properties add-on addon eevee cycles animation fcurve keyframes bake live link bridge',
  },
  // [0.50.0] like UNREAL's: no word of another section's name in here
  disguise: {
    description: 'Drive disguise Designer from lanes: live over OSC, bake them as Designer keyframes on a copy of the track, the StruKture Link plugin.',
    keywords: 'disguise designer d3 r32 media server timeline track layers fields keyframes bake osc expressions sockpuppet plugin transport',
  },
  // like DISGUISE's: no word of another section's name in here
  touchdesigner: {
    description: 'Play baked keyframe scenes in TouchDesigner from timecode: a scene a set-list track with its thumbnail and Start TC, lanes bound to parameters, BAKE and BAKE ALL.',
    keywords: 'touchdesigner td strukture timeline scenes timecode keyframes bake thumbnail ltc mtc component tox derivative parameters animation comp',
  },
  shotz: {
    description: "Cut cameras for SHOTZ with a model that hears the music: SHOTZ's cuts for the song, the cuts a model proposes with its reasons, and SEND TO SHOTZ.",
    keywords: 'shotz cameras camera cuts cut list shot planner switcher program preview directing claude ai model earshot listen propose',
  },
  stagedesign: {
    description: 'Program the fixture groups of EZY Stage Design from lanes: colour, level, looks and phasers, live or from the DMX baked for each song.',
    keywords: 'ezy stage design lights lighting fixtures groups dmx art-net artnet colour color dimmer looks phasers movement bake previz rig',
  },
  showcheck: {
    description: 'Is the show ready? Every problem in what the show uses, what it means on stage and a button to its fix.',
    keywords: 'show check ready readiness pre-show preflight verdict problems warnings attention doors not ready cpu disk space drive full lag pause freeze xrun dropout machine',
  },
  ndi: {
    description: 'Preview a network video source.',
    keywords: 'ndi viewer monitor camera media server stream picture',
  },
  log: {
    description: 'Read activity, warnings and errors.',
    keywords: 'troubleshooting diagnostics jobs history messages status',
  },
  guide: {
    description: 'Read the user guide of this version, offline.',
    keywords: 'manual documentation how to instructions walkthrough reference chapters search learn',
  },
};

const normalizeSearch = (value: string): string => value
  .normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const searchText = new Map<PanelKey, string>(PANEL_GROUPS.flatMap((group) => group.panels.map((key) => {
  const detail = PANEL_DETAILS[key];
  return [key, normalizeSearch(`${key} ${PANEL_NAMES[key]} ${detail.description} ${detail.keywords} ${group.label}`)] as const;
})));

/** Every search word must match; names, purposes, common aliases and section names are all searchable. */
export function panelMatches(key: PanelKey, query: string): boolean {
  const words = normalizeSearch(query).split(' ').filter(Boolean);
  const text = searchText.get(key) ?? '';
  return words.every((word) => text.includes(word));
}
