/**
 * Types of the StruKture → LightAct export. Pure (no imports with side effects): the bake worker,
 * the engine, the panels and the tests all read them from here.
 *
 * Three documents come from / go to the bundled helper (Helpers/strukture_lightact):
 *  - `lightact.curve-targets.v1`  the catalog of a saved .la — groups › timelines › tracks ›
 *    layers › variables › curves, all by native id (names repeat, ids are what is selected);
 *  - `strukture.lightact-bindings.v1`  the graph evidence of one layer — which variable is wired
 *    straight into which exposed input of which Play Notch node, of which block and composition;
 *  - `lightact.curve-import.v1`  the package the tested native writer accepts. Its schema is
 *    strict: nothing about the source, the Notch block or the job goes into it (that is the
 *    provenance report's job).
 */

// ---------- catalog (lightact.curve-targets.v1) ----------

export interface LaCurveRef { id: number; index: number; native_type: number | null }
export interface LaVariable {
  id: number;
  name: string;
  variable_group_id: number;
  variable_group_name: string;
  native_type: number | null;
  curves: LaCurveRef[];
  /** false = the measured writer cannot take this variable; the UI cannot grant it */
  import_supported: boolean;
  unsupported_reason: string | null;
  /** the value saved in the project (helper addition): what a lane made from this control starts at */
  current_value?: number | null;
  /**
   * its Min and Max in LightAct when they are not 0 to 1 [0.71.0] (helper addition, scripts/lightact/la_controls.py): a
   * lane's 0…1 is a share of this range, there and back. whole: LightAct plays the nearest whole number.
   */
  range?: { min: number; max: number; whole: boolean };
  /** one value of a colour, a position or a size [0.71.0]: `id` is its curve's own, and this says whose value it is */
  component_of?: { variable_id: number; name: string; kind: 'color' | 'vector'; label: string; index: number; count: number };
  /**
   * KEYS FROM LIGHTACT [0.57.0] (helper addition, scripts/lightact/la_curve_keys.py): a float control's curve — how many
   * keys it holds, whether LightAct plays it (InputSource), whether its value changes. null: not a float control of one curve.
   */
  lightact_keys?: { keys: number; plays: boolean; varies: boolean } | null;
  /** a control that points at an object instead of taking a value (native type 89, a layer's Mapping): what it may point at, what it points at now, and whether LightAct already plays a curve on it */
  reference?: {
    /** 'object' (the default): the control points at an object — a Mapping. 'enum': a numbered choice — a Blend mode, a Clip mode — whose entry is the key's height, (entry − min) / (max − min) */
    kind?: 'object' | 'enum';
    options: LaReferenceOption[]; current: number | null; keyed?: boolean; min?: number; max?: number;
    /** the range is the Notch BLOCK's, not the control's: LightAct made the control rangeless, and the export sets Min / Max on it */
    fromBlock?: boolean;
    /** a menu with written names (a TouchDesigner component's): LightAct counts its names, so entry i's height is i / names, not a share of min…max [0.71.0] */
    menu?: boolean;
  };
}
/** an object a reference control may point at (a mapping): LightAct's own id and name */
export interface LaReferenceOption { id: number; name: string; kind?: number }

export interface LaLayer { id: number; name: string; start_seconds: number; duration_seconds: number; /** float32 of the layer size: the exact duration a package must carry */ runtime_duration_seconds: number; variables: LaVariable[] }
export interface LaTrack { id: number; name: string; index: number; layers: LaLayer[] }
export interface LaTimeline { id: number; name: string; tracks: LaTrack[] }
export interface LaGroup { id: number; name: string; timelines: LaTimeline[] }
export interface LaCatalog {
  schema: 'lightact.curve-targets.v1';
  project_sha256: string;
  project_path?: string;
  project_size?: number;
  project_mtime?: string;
  lightact_version: string | null;
  /** the build the native writer writes this project as: lightact_version when the vendored WRITER_BUILDS lists it, else null */
  writer_version: string | null;
  /** what is known of that build [0.31.0]: its own Save was checked to keep the written keys (verified), or not yet (pending) */
  writer_evidence?: 'native_save_verified' | 'native_save_pending' | null;
  /** every build the writer takes */
  supported_writer_versions?: string[];
  groups: LaGroup[];
  notes: string[];
  /** LightAct's own OSC IN list, as the project stores it (0.21.0): the addresses it listens on, each with the control it drives */
  osc_in?: LaOscIn[];
  /**
   * what each timeline's transport listens on [0.26.0]: its Control by OSC › Timeline control rows (`OSC.Bind`, read per
   * timeline, never guessed). LightAct generates them from the timeline's name or its id and keeps them through a rename,
   * so a renamed timeline may still answer its OLD name; a timeline without the key has an empty list
   */
  playctrl?: LaPlayctrl[];
  /** the master rows of Control by OSC (`OSC.Control.Master`): fade and volume, with the address each listens on [0.26.0] */
  master?: { command: 'fade' | 'volume'; address: string; label: string }[];
  /** graph nodes LightAct saved with its "no object" id - getters a reloaded Notch block left behind, naming no variable (0.22.7): read past, and said */
  null_nodes?: { timeline: string; layer: string; layer_id: number; count: number; unreferencing: number }[];
  /** CREATE TIMELINES: every timeline of the project with its length and cues, read through the helper's la_timeline_format */
  timelines?: LaTimelineInfo[];
  /** whether that format is measured for this build: until it is, timelines carry names and ids only and nothing is written */
  timeline_format?: LaTimelineFormat;
}

/**
 * One SECTION of a LightAct timeline as the helper read it — LightAct's cue: sections run back to back from 0 to the
 * timeline's end (`seconds` = its start, `length` to the next). `ours` = made by StruKture (marked in its Notes; the only
 * kind CREATE TIMELINES ever changes). `tc_mode` 1 = a Start TC of `tc_seconds` (a section's, measured on the first).
 */
export interface LaCue { id: number; osc_id: number; name: string; seconds: number; length: number; numbers: number[] | null; ours: boolean; tc_seconds: number; tc_mode: number }
/**
 * A timeline for CREATE TIMELINES. `length_seconds` (its Duration) / `cues` (its sections) are null when the format is not
 * measured or a record is not stored as measured; `adoptable` = LightAct's untouched default `Section 1`, which
 * StruKture may take over as its first section.
 */
export interface LaTimelineInfo {
  group_id: number; group: string; timeline_id: number; name: string; length_seconds: number | null; cues: LaCue[] | null; adoptable?: number | null;
  /** NEW TIMELINES FROM [0.60.0]: its layers (where each starts and how long it lasts, in seconds), its track count, and why it cannot be copied as a template (null: it can) */
  layers?: LaLayerInfo[]; tracks?: number; template_problem?: string | null;
}
export interface LaLayerInfo { name: string; start: number | null; seconds: number | null; track: number | null }
/** `time_tolerance`: how far a stored cue time may lie from a section's start and still be it (absolute + relative · |t|) — the helper's KEEP rule, which the plan uses too */
export interface LaTimelineFormat { measured: boolean; evidence: string | null; builds: string[]; writable: boolean; time_tolerance?: { relative: number; absolute: number } | null; note: string | null }

/**
 * One line of LightAct's OSC IN window: the address (generated by LightAct — `/la/lv/<timeline>/<layer>/<variable>` in
 * its own spelling — or typed by its user) and the control behind it. A global variable or a viewport object has an
 * address and no layer.
 */
export interface LaOscIn {
  address: string;
  label: string;
  variable_id: number | null;
  component: number;
  regenerate: boolean;
  group_id: number | null;
  timeline_id: number | null;
  timeline: string | null;
  track_id: number | null;
  layer_id: number | null;
  layer: string | null;
  variable_group: string | null;
  variable: string | null;
  native_type: number | null;
  current_value: number | null;
}

/**
 * One timeline's Timeline-control rows, as LightAct's Control by OSC window lists them: `command` is the address's last
 * segment (play, playloop, playpause, pause, stop, jumpnext, jumpprev — LIGHTACT_ACTIONS' keys), `address` what
 * LightAct listens on for it — `/la/playctrl/timeline/<id>/play`, or `/la/playctrl/timeline/<name>/play` where the row
 * was made under a name the timeline may no longer carry.
 */
export interface LaPlayctrl { group_id: number; timeline_id: number; timeline: string; commands: { command: string; address: string; label: string; regenerate: boolean }[] }

export interface LaDestination { groupId: number; timelineId: number; trackId: number; layerId: number }

// ---------- graph bindings (strukture.lightact-bindings.v1) ----------

export type BindingStatus = 'direct' | 'indirect' | 'unconnected' | 'ambiguous' | 'not_notch';

export interface LaNotchInput {
  /** the exposed parameter's id exactly as the project stores it */
  attribute_id: string;
  name: string;
  /** what feeds it: a layer variable read directly, something else, or nothing */
  source: 'variable' | 'other' | 'unconnected';
  variable_id: number | null;
  evidence: string;
  pin_id?: string;
  pin_type?: number | null;
  /** null = the block could not be read; false = the project names an id the block on disk does not export */
  active_export_in_block?: boolean | null;
  /** the range the BLOCK gives this parameter, and the value stored in it (0.22.2) — LightAct ignores the range of a whole number */
  block_range?: { min: number; max: number; stored: number | null } | null;
}
export interface LaNotchNode {
  node_id: number;
  name: string;
  asset_id: number | null;
  /** the block path as stored, and resolved against the .la's folder */
  block_path: string;
  block_resolved_path: string;
  block_exists: boolean;
  block_sha256: string | null;
  block_size: number | null;
  composition_index: number | null;
  composition_guid: string | null;
  composition_name: string | null;
  evidence?: string;
  inputs: LaNotchInput[];
}
/** A node input one of a variable's getters is wired to: what the variable drives, as the graph states it. */
export interface LaConsumer { node_id: number; node_type: number | null; node_name: string; input_name: string; pin_id?: string; notch_attribute_id?: string | null }

export interface LaVariableBinding {
  variable_id: number;
  variable_name: string;
  variable_group_name?: string;
  status: BindingStatus;
  /** every node input this variable feeds directly — "Opacity" of "Render Texture" — for ANY layer, Notch or not */
  consumers?: LaConsumer[];
  /** a setter node or an enabled layer connection writes this variable: a curve on it may never be what plays */
  overwritten?: boolean;
  /** every Notch input this variable reaches directly (one variable may feed several) */
  targets: { node_id: number; attribute_id: string; input_name: string }[];
  evidence: string;
}
export interface LaBindingReport {
  schema: 'strukture.lightact-bindings.v1';
  project_sha256: string;
  layer_id: number;
  notch_nodes: LaNotchNode[];
  variables: LaVariableBinding[];
  warnings: string[];
}

// ---------- package (lightact.curve-import.v1) ----------

export type PackageInterpolation = 'linear' | 'hold';
/** [seconds since the layer start, normalised value, outgoing interpolation] */
export type PackageKey = [number, number, PackageInterpolation];
export interface PackageComponent { name: string; variable_id: number; curve_id: number; keys: PackageKey[] }
export interface PackageParameter { name: string; kind: 'float' | 'vec2' | 'vec3' | 'vec4' | 'color'; components: PackageComponent[] }
export interface CurvePackage {
  schema: 'lightact.curve-import.v1';
  target: { project_sha256: string; lightact_version: string; group_id: number; timeline_id: number; track_id: number; layer_id: number };
  duration_seconds: number;
  value_space: 'normalized_0_1';
  parameters: PackageParameter[];
}

// ---------- the export preset kept with the song ----------

/**
 * What a binding claims. `notch-exposed`: the lane stands for an exact Notch property, and the control must be
 * proven to feed that very property. `layer-variable`: an ordinary LightAct control (video opacity, volume, a
 * custom variable) — validated for storage, ownership and timing, with what it drives reported as evidence, not
 * certified. Neither tag goes into the strict package; they live in the preset and the report.
 */
export type BindingKind = 'layer-variable' | 'notch-exposed';

/** One source lane → one destination control. A lane may appear in several rows (fan-out); a destination in one. */
export interface LaBindingRow {
  id: string;
  sourceTrackId: string;
  variableId: number;
  curveId: number;
  /** the control's name when it was bound: shown, and how a row follows its control when LightAct re-creates it under a new id */
  variableName: string;
  /** its LightAct group then ("Notch", "Render" …) — tells two controls of one name apart */
  variableGroup?: string;
  /**
   * the layer the control belongs to. A preset keeps the bindings of every layer of its project; the dialog
   * works on one layer at a time and leaves the others alone (rows saved before 0.19.2 belong to the preset's
   * destination layer).
   */
  layerId?: number;
  /**
   * a CHOICE binding — the control points at an object (a layer's Mapping) instead of taking a value: the objects
   * the lane switches between, in band order. The lane's 0…1 is cut into `choices.length` equal bands; the band the
   * value is in says which one is on.
   */
  choices?: LaReferenceOption[];
  /** deliberately left out of the export; shown in the result so an exclusion is never silent */
  excluded?: boolean;
  /**
   * The lane carries a Notch identity but this row is exported as a plain layer variable: the claim is
   * withdrawn on purpose and visibly (the report says `layer-variable`), never bypassed silently.
   */
  asVariable?: boolean;
}

export interface LightActExportPreset {
  id: string;
  /** the saved .la this preset was made against */
  projectPath: string;
  destination: LaDestination;
  /** Group › Timeline › Track › Layer as it read when it was chosen (display only) */
  breadcrumb: string;
  rows: LaBindingRow[];
  /** lanes the user chose not to send (paper, tint … in the Fathom show) */
  excludedTrackIds: string[];
  /** a song that ends before the layer holds its last value to the layer end — only with this on */
  holdToLayerEnd: boolean;
  /** final normalised error the export must stay under, after one native Save */
  errorTarget: number;
  /**
   * how long the straight ramp is that a STEPPED jump is exported as, in milliseconds (unset = 1). A jump cannot
   * come under the continuous error bound, so it goes out under its own, stated criterion: the old value is held,
   * then a ramp this long arrives at the new value at the step's time.
   */
  stepRampMs?: number;
  /** retired: a Notch claim is no longer bypassed globally — a row is withdrawn to a plain variable instead (`asVariable`) */
  allowUnverified?: boolean;
  updatedAt: string;
  /**
   * The layers of the destination timeline, by id, as the catalog the preset was last saved against had them
   * [0.25.0] — what tells the rows EXPORT writes from the ones parked on the project's other timelines when the
   * project has not been read (the export preview's ESTIMATE). Written by savePreset only; unset in a preset saved
   * before 0.25.0 or without a read of its timeline, and never added to a preset on load.
   */
  destLayerIds?: number[];
  /**
   * The id of the timeline `destLayerIds` were read from [0.25.0], written with them. They describe the preset's
   * destination only while this is its `destination.timelineId`: a build before 0.25.0 keeps both fields through a save
   * that moves the destination, and ids of another timeline (or ids without this) are read as none.
   */
  destLayerIdsFor?: number;
  /**
   * The project file `destLayerIds` were read from [0.25.0], written with them (as the preset spells its
   * `projectPath`). They describe the preset's destination only while this is its `projectPath` (samePath) as well: a
   * build before 0.25.0 that carries the preset to another .la keeps all three fields beside the new file, whose
   * timeline may have the same group and timeline ids and other layers — ids of another file (or ids without this)
   * are read as none.
   */
  destLayerIdsProject?: string;
}

// ---------- job ----------

export type ExportJobState =
  | 'idle' | 'inspecting' | 'binding' | 'ready' | 'evaluating' | 'validating' | 'backing_up' | 'writing_copy' | 'complete'
  | 'cancelled' | 'failed' | 'stale' | 'recovery_required';

export type ExportErrorCode =
  | 'UNSUPPORTED_LIGHTACT_BUILD' | 'STALE_PROJECT' | 'STALE_BLOCK' | 'UNRESOLVED_NOTCH_BINDING' | 'AMBIGUOUS_DESTINATION'
  | 'UNSUPPORTED_NATIVE_TYPE' | 'DURATION_MISMATCH' | 'NONZERO_LAYER_START' | 'DUPLICATE_DESTINATION' | 'INVALID_KEYS'
  | 'TIME_QUANTIZATION_COLLISION' | 'FIDELITY_LIMIT' | 'RESOURCE_LIMIT' | 'UNSUPPORTED_EVALUATOR' | 'BACKUP_FAILED' | 'OUTPUT_PUBLISH_FAILED'
  | 'CANCELLED' | 'RECOVERY_REQUIRED' | 'HELPER_UNAVAILABLE' | 'UNSUPPORTED_BLOCK_FORMAT' | 'INVALID_REQUEST' | 'INTERNAL'
  // CREATE TIMELINES: LightAct's timeline and section records are not measured for the project's build - the helper writes none (la_timeline_format)
  | 'UNMEASURED_FORMAT'
  // a warning only, never from the helper: a mood fader that is up is baked into the export [0.23.1]
  | 'MOODS_BAKED'
  // a warning only, never from the helper: LightAct listens for the song's play / pause / stop on another address than StruKture sends [0.26.0]
  | 'OSC_ADDRESS_MISMATCH';

export interface ExportIssue {
  code: ExportErrorCode;
  /** what is wrong, naming the control, and what to do about it */
  message: string;
  /** the binding row / lane it is about, when it is about one */
  rowId?: string;
  trackId?: string;
  /** the layer it is about, in an export that writes several layers of a timeline */
  layerId?: number;
  /** where in the layer a bake refusal happened, in seconds from the layer start [0.25.0] — shown, never written to LightAct */
  atSeconds?: number;
  severity: 'error' | 'warning';
}

/** The separate claims an export can make. Writing a file proves the first two and nothing else. */
export interface ExportMilestones {
  packageStaged: boolean;
  projectCopyCreated: boolean;
  opened: boolean;
  playbackChecked: boolean;
  visualResultAccepted: boolean;
}

export interface ExportArtifacts {
  jobId: string;
  sourcePath: string;
  sourceSha256: string;
  backupPath: string;
  backupSha256: string;
  outputPath: string;
  outputSha256: string;
  packagePath: string;
  packageSha256: string;
  reportPath: string;
  provenancePath: string;
  nativeKeysPath: string;
  journalPath: string;
}

export const DEFAULT_ERROR_TARGET = 1e-4;
