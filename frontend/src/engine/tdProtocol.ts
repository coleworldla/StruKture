// The Strukture Timeline link contract (docs/TOUCHDESIGNER_BRIDGE_PROTOCOL.md). Types and constants only; the
// TouchDesigner side validates the same shapes in tl_core.py. Python dict keys are identical to these names.

export const TD_PROTOCOL = 'strukture.timeline.1';
export const TD_DEFAULT_PORT = 47940;
export const TD_PIN_HEADER = 'X-Strukture-Pin';

export type TdFn = 'constant' | 'linear' | 'cubic';
/** [t seconds, value, fn, inSlope?, outSlope?]; a cubic key carries both slopes (value units per second). */
export type TdKeyTuple = [t: number, v: number, fn: TdFn, inSlope?: number, outSlope?: number];
export type TdParKind = 'float' | 'int' | 'toggle' | 'menu';

export interface TdChannelPayload {
  /** `c<n>`, unique in the scene */
  id: string;
  op: string;
  par: string;
  kind: TdParKind;
  lane: string;
  keys: TdKeyTuple[];
  menu?: string[];
}

export interface TdSceneRecord {
  id: string;
  name: string;
  order: number;
  startTc: string;
  startSec: number;
  fps: string;
  /** frames per second the bake was audited at; the component refuses a scene whose rate differs from its own */
  rate: number;
  length: number | null;
  sceneComp: string;
  target: string | null;
  bakeVersion: string;
  bakedAt: string;
  baker: string;
  worstError: number;
  thumbAt: number | null;
}

/**
 * The KEYFRAMES group tree and lane order, names and colours as the KEYFRAMES panel shows them for the song. Only the
 * bound lanes (the scene's channels) are in `lanes`; every group on the path to one of them is in `groups`. `order` is
 * the row's place in KEYFRAMES' list, top to bottom (a group's header before what is in it): siblings sort by it.
 * Colours are written as they look in DARK (#rrggbb), null when there is none.
 */
export interface TdSceneLayout {
  groups: { id: string; name: string; color: string | null; parent: string | null; order: number; collapsed: boolean }[];
  lanes: { channel: string; laneId: string; name: string; color: string | null; group: string | null; order: number }[];
}

/**
 * Each channel's value in TouchDesigner's own units — the lane mapped onto lo..hi and clamped as the parameter clamps,
 * a toggle, integer or menu as the index TouchDesigner gets — at frames start, start + step, … up to the scene's closing
 * frame (floor(rate × its closing key's time)), on the frame grid the bake is audited on (frame k at k / rate s). Past
 * the song's last frame the value holds, as the closing key does. Each channel is base64 of little-endian float32s.
 * `step` (absent = 1) is there only when every frame would pass the client's size cap: every 2nd, 4th … frame instead.
 */
export interface TdSceneReference {
  rate: number;
  start: number;
  step?: number;
  channels: Record<string, string>;
}

export interface TdScenePayload {
  protocol: string;
  scene: TdSceneRecord;
  channels: TdChannelPayload[];
  /** the lanes' KEYFRAMES layout (a scene with channels carries it); a component that does not know it ignores it */
  layout?: TdSceneLayout;
  /** the lanes' values on the frame grid, to compare against (a scene with channels carries it) */
  reference?: TdSceneReference;
}

/** One slice of a too-big scene body; `text` slices the JSON of a TdScenePayload, parts 0-based. */
export interface TdChunkEnvelope {
  protocol: string;
  upload: { id: string; part: number; parts: number };
  text: string;
}

/** POST scene, the whole body or the last part of a chunked upload: the scene is swapped in. `sidecar`: it plays, but
 *  its backup file beside the project could not be written (the sentence says why) — a warning, not a failure. */
export interface TdSceneResponse {
  ok: true;
  id: string;
  channels: number;
  keys: number;
  sidecar?: string;
  /** what the component noticed about the scene it took (it plays all the same): StruKture logs them and the bake
   *  reports them. Absent from an older component. */
  warnings?: string[];
}
/** POST scene, a part of a chunked upload that is not the last: `received` parts held so far of `parts` */
export interface TdScenePending {
  ok: true;
  pending: true;
  received: number;
  parts: number;
}
/** DELETE scene. `sidecar`: removed, but its backup file could not be deleted (it would come back on the next start). */
export interface TdDeleteResponse {
  ok: true;
  id: string;
  sidecar?: string;
}

export type TdClockState = 'LOCKED' | 'FREEWHEEL' | 'LOST' | 'INTERNAL';

export interface TdSceneSummary {
  id: string;
  name: string;
  order: number;
  startTc: string;
  startSec: number;
  length: number | null;
  /** the rate the held scene was baked at */
  rate: number;
  sceneComp: string;
  target: string | null;
  bakeVersion: string;
  bakedAt: string;
  baker: string;
  worstError: number;
  channels: number;
  keys: number;
  thumb: boolean;
  thumbAt: number | null;
  editedInTd: boolean;
  missing: string[];
  /** the operator paths the scene's bindings drive outside its scene COMP, sorted, each once (absent from an older
   *  component; StruKture also takes a count) */
  bindingsOutside?: string[] | number;
}

export interface TdStatus {
  ok: true;
  protocol: string;
  component: string;
  td: string;
  project: string;
  projectSaved: boolean;
  name: string;
  /** the Show Rate, frames per second: scenes are baked at it (a scene at another rate is REFUSED) and played at it,
   *  one whole scene frame per timecode frame, whatever TouchDesigner cooks at */
  rate: number;
  /** the Show Rate setting: 'auto' (the incoming timecode's rate once read, else 30) or a rate's name ('30', '2997', ...)
   *  (component 1.1.0 on) */
  showRate?: string;
  /** TouchDesigner's project cook rate; the display offers MATCH when it differs from `rate` (component 1.1.0 on) */
  cookRate?: number;
  clock: {
    /** 'timecode': LTC / MTC through Timecode OP; 'artnet': ArtTimeCode on the Art-Net port; 'chop': a CHOP channel of
     *  show seconds; 'internal': the component's own show clock (through the set list, gaps included); 'project':
     *  TouchDesigner's own timeline, its seconds resolved through Start TC like timecode. timecode, artnet and chop
     *  are read through the clock (hold, freewheel, glitch refusal, latency). */
    source: 'timecode' | 'artnet' | 'internal' | 'project' | 'chop';
    state: TdClockState;
    /** an established hold: LOCKED on a reading that has stood still for at least 3 Ticks and 0.2 s (StruKture
     *  stopped under HOLD); thumbnails and previews are allowed */
    held: boolean;
    tc: string | null;
    fps: string;
    seconds: number | null;
    dropouts: number;
    /** timecode readings refused: impossible fields, or a jump no following readings confirmed (component 1.1.0 on) */
    glitches?: number;
    /** jumps of the timecode that following readings confirmed (a cue, a skip): counted beside glitches. Absent from
     *  an older component. */
    jumps?: number;
    /** Latency (ms), added to the timecode reading while it runs; POST latency sets it (component 1.1.0 on) */
    latencyMs?: number;
    /** the internal show clock plays (component 1.1.0 on) */
    playing?: boolean;
    /** TouchDesigner frames missed against the clock since the component started, and in the last minute
     *  (component 1.1.0 on) */
    droppedFrames?: number;
    droppedLastMinute?: number;
  };
  active: { id: string; time: number } | null;
  /** the preview TouchDesigner plays (a preview is not a clock source: `clock` goes on reporting the show clock);
   *  null when none (component 1.1.0 on) */
  preview?: { id: string; time: number; playing: boolean } | null;
  next: { id: string; in: number } | null;
  scenes: TdSceneSummary[];
  /** the set list as the component holds it (POST setlist), each song's scene COMP and who gave it last: StruKture
   *  (with the set list) or someone in TouchDesigner. Absent from a component that does not take the set list. */
  setlist?: TdSetlistEntry[];
  /** the component's output resolution, as every scene renders at it (`aspect` w / h, or as TouchDesigner says it;
   *  `fit` how a scene of another shape fills it). Absent from a component without one. */
  output?: TdOutput;
  /** the GPU monitor: how the component loads and unloads scene COMPs, each scene COMP's state and memory, and the
   *  graphics card. Absent from an older component. */
  gpu?: TdGpu;
  /** scene COMPs one inside another as the component sees them: a song's COMP containing other songs' (their ids).
   *  Absent from an older component. */
  sceneOverlaps?: TdSceneOverlap[];
  overridden: { channel: string; op: string; par: string }[];
  status: string;
}

/** A scene COMP's state in the GPU monitor (TdGpu.scenes). */
export type TdGpuSceneState = 'live' | 'preroll' | 'tail' | 'unloading' | 'unloaded' | 'loaded';
export interface TdGpuScene {
  /** the scene COMP's path */
  comp: string;
  state: TdGpuSceneState;
  /** its GPU memory, MB (null: not known) */
  mem_mb: number | null;
}
/** The graphics card as the component reads it: NVML or TouchDesigner's own figures. */
export interface TdGpuCard {
  name: string;
  source: 'nvml' | 'td';
  loadPct: number | null;
  vramUsedGb: number | null;
  vramTotalGb: number | null;
  tempC: number | null;
  powerW: number | null;
}
/** status.gpu: the component's scene loading and the card. */
export interface TdGpu {
  /** the component switches scene COMPs' cooking on and off */
  controlCook: boolean;
  /** scene COMPs not playing are unloaded from the GPU */
  unload: boolean;
  method: 'progressive' | 'immediate';
  budgetMs: number;
  prerollSec: number;
  delayFrames: number;
  scenes: TdGpuScene[];
  card: TdGpuCard | null;
}
/** status.sceneOverlaps: a song's scene COMP that contains other songs' scene COMPs. */
export interface TdSceneOverlap {
  /** the song (its id) whose scene COMP holds the others */
  song: string;
  comp: string;
  /** the songs (ids) whose scene COMPs are inside it */
  contains: string[];
}

/** The universal output resolution of the component (status.output). */
export interface TdOutput {
  w: number;
  h: number;
  aspect?: number | string;
  fit?: string;
}

/** A song of the set list as the component holds it (TdStatus.setlist). */
export interface TdSetlistEntry {
  id: string;
  name: string;
  order: number;
  startTc: string;
  /** the song's scene COMP, null when it has none */
  sceneComp: string | null;
  /** who gave the song its scene COMP last: StruKture, or someone in TouchDesigner */
  assignedBy: 'strukture' | 'td';
  /** when (ISO), null when never */
  assignedAt: string | null;
}

/** A set-list song as StruKture sends it (POST setlist): FILLER slots are not sent. */
export interface TdSetlistSong {
  id: string;
  name: string;
  /** its place among the songs sent, 0-based */
  order: number;
  startTc: string;
  /** Start TC in show seconds, as TIMECODE OUT counts it (as a scene's startSec) */
  startSec: number;
  /** as a bake's: to the song's end or the next song's Start TC, whichever comes first; null when not known */
  length: number | null;
  sceneComp: string | null;
}

/** POST setlist: the whole set list, sent on every connect and whenever it changes. A component that does not know
 *  the endpoint answers NOT_FOUND. */
export interface TdSetlistRequest {
  protocol: string;
  songs: TdSetlistSong[];
}
export interface TdSetlistResponse {
  ok: true;
}

export interface TdPar {
  name: string;
  label: string;
  style: string;
  page: string;
  min: number;
  max: number;
  normMin: number;
  normMax: number;
  clampMin: boolean;
  clampMax: boolean;
  menuNames?: string[];
  menuLabels?: string[];
  mode: 'constant' | 'expression' | 'export' | 'bind';
  /** null for text, pulse and the like; then `drivable` is false and `reason` says why */
  kind: TdParKind | null;
  drivable: boolean;
  reason?: string;
}

export interface TdInspect {
  ok: true;
  path: string;
  name: string;
  type: string;
  pars: TdPar[];
  children: { path: string; name: string; type: string }[];
}

export interface TdVerifyRequest {
  protocol: string;
  id: string;
  /** at most 20000 */
  times: number[];
}
export interface TdVerifyResponse {
  ok: true;
  id: string;
  values: Record<string, number[]>;
}

export interface TdTimesRequest {
  protocol: string;
  scenes: { id: string; order: number; startTc: string; startSec: number; fps: string; length: number | null }[];
}
export interface TdTimesResponse {
  ok: true;
  updated: string[];
  unknown: string[];
  /** scene id → why its backup file was not updated (the new Start TC plays, but would not survive a restart) */
  sidecar?: Record<string, string>;
}

export interface TdThumbRequest {
  protocol: string;
  id: string;
  at: number;
}
export interface TdThumbPending {
  ok: true;
  pending: true;
}
export interface TdThumbResponse {
  ok: true;
  id: string;
  at: number;
  mime: 'image/jpeg';
  /** base64 */
  data: string;
}

export interface TdPreviewRequest {
  protocol: string;
  /** null stops the preview */
  id: string | null;
  at?: number;
  play?: boolean;
}

export interface TdPreviewResponse {
  ok: true;
}

/** POST latency: sets Latency (ms), 0 to 500; answers with TdStatus */
export interface TdLatencyRequest {
  protocol: string;
  latencyMs: number;
}

/**
 * What a new scene COMP is made from: '2d' / '3d' — the component's 2D or 3D scene template; 'custom' — the user's own
 * Scene Template (Template COMP); true — TouchDesigner's Default Template; false — an empty COMP. Component 1.2.0 takes
 * only true and false and refuses a string (BAD_REQUEST): StruKture then asks for true — the template it has — and says
 * so (tdMakeSceneComp). Component 1.1.0 ignores `template` and copies its Template COMP for every choice, false too.
 */
export type TdSceneTemplate = '2d' | '3d' | 'custom' | boolean;
export const TD_SCENE_TEMPLATES: readonly TdSceneTemplate[] = ['2d', '3d', 'custom', true, false];
export const isTdSceneTemplate = (v: unknown): v is TdSceneTemplate => TD_SCENE_TEMPLATES.includes(v as TdSceneTemplate);

export interface TdSceneCompRequest {
  protocol: string;
  name: string;
  /** what it is made from (TdSceneTemplate); absent: the component's default, as before */
  template?: TdSceneTemplate;
}
export interface TdSceneCompResponse {
  ok: true;
  path: string;
  /** what it was made from, as the component took it (absent from an older component) */
  template?: TdSceneTemplate;
  /** what the component noticed (the scene COMP is made all the same); absent from an older component */
  warnings?: string[];
}

export type TdErrorCode = 'BAD_REQUEST' | 'PROTOCOL' | 'NOT_FOUND' | 'PIN' | 'FORBIDDEN' | 'REFUSED' | 'BUSY' | 'INTERNAL';
export interface TdError {
  ok: false;
  code: TdErrorCode;
  message: string;
}
