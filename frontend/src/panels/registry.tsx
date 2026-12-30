import type { ReactNode } from 'react';
import type { PanelKey } from '@/dock/tree';
import { LogPanel } from '@/log/LogPanel';
import { TimelineCaption, TimelineExtras, TimelinePanel } from './Timeline';
import { WaveformPanel } from './Waveform';
import { SignalNotesCaption, SignalNotesExtras, SignalNotesPanel } from './SignalNotes';
import { CurveLabCaption, CurveLabPanel } from './CurveLab';
import { AnalysisCaption, AnalysisExtras, AnalysisPanel } from './Analysis';
import { KeyframesCaption, KeyframesPanel } from './Keyframes';
import { CueSheetCaption, CueSheetExtras, CueSheetPanel } from './CueSheet';
import { TimecodeCaption, TimecodePanel } from './Timecode';
import { DeckSyncCaption, DeckSyncPanel } from './DeckSync';
import { DeckViewerCaption, DeckViewerPanel } from './DeckViewer';
import { DeckHistoryCaption, DeckHistoryPanel } from './DeckHistory';
import { CueCallerCaption, CueCallerPanel } from './CueCaller';
import { CueLanesCaption, CueLanesExtras, CueLanesPanel } from './CueLanes';
import { RoutingCaption, RoutingExtras, RoutingPanel } from './Routing';
import { StageDesignCaption, StageDesignPanel } from './StageDesign';
import { StemsCaption, StemsExtras, StemsPanel } from './Stems';
import { MidiCaption, MidiPanel } from './Midi';
import { RealtimeCaption, RealtimePanel } from './Realtime';
import { PerformPanel } from './Perform';
import { LiveCaption, LiveExtras, LivePanel } from './Live';
import { GeneratorCaption, GeneratorPanel } from './Generator';
import { MoodsCaption, MoodsExtras, MoodsPanel } from './Moods';
import { LyricsCaption, LyricsExtras, LyricsPanel } from './Lyrics';
import { SetTrackerCaption, SetTrackerPanel } from './SetTracker';
import { OscCommandsCaption, OscCommandsExtras, OscCommandsPanel } from './OscCommands';
import { NdiCaption, NdiViewerPanel } from './NdiViewer';
import { UserGuideCaption, UserGuideExtras, UserGuidePanel } from './UserGuide';
import { LightActExportCaption, LightActExportPanel } from './LightActExport';
import { NotchBridgeCaption, NotchBridgePanel } from './NotchBridge';
import { UnrealBridgeCaption, UnrealBridgePanel } from './UnrealBridge';
import { BlenderBridgeCaption, BlenderBridgePanel } from './BlenderBridge';
import { DisguiseBridgeCaption, DisguiseBridgePanel } from './DisguiseBridge';
import { TouchDesignerBridgeCaption, TouchDesignerBridgePanel } from './TouchDesignerBridge';
import { ShotzCaption, ShotzPanel } from './ShotzPanel';
import { EssentiaCaption, EssentiaPanel } from './Essentia';
import { ShowCheckCaption, ShowCheckExtras, ShowCheckPanel } from './ShowCheck';
import { LibraryPanel } from './Library';
import { ResolumeBrowserPanel } from './ResolumeBrowser';
import { ResolumeTimelinePanel } from './ResolumeTimeline';

export interface PanelDef {
  title: string;
  /** milestone that delivers the real body */
  milestone: number;
  body: () => ReactNode;
  caption?: () => ReactNode;
  extras?: () => ReactNode;
}



export const PANELS: Record<PanelKey, PanelDef> = {
  timeline: { title: 'TIMELINE', milestone: 2, body: () => <TimelinePanel />, caption: () => <span className="pcap small"><TimelineCaption /></span>, extras: () => <TimelineExtras /> },
  waveform: {
    title: 'WAVEFORM', milestone: 2, body: () => <WaveformPanel />,
    caption: () => <span className="pcap small">scroll = zoom · drag = pan · click = seek</span>,
  },
  notes: { title: 'SIGNAL NOTES', milestone: 3, body: () => <SignalNotesPanel />, caption: () => <SignalNotesCaption />, extras: () => <SignalNotesExtras /> },
  curves: { title: 'CURVE LAB', milestone: 3, body: () => <CurveLabPanel />, caption: () => <CurveLabCaption /> },
  keyframes: { title: 'KEYFRAMES', milestone: 5, body: () => <KeyframesPanel />, caption: () => <span className="pcap small"><KeyframesCaption /></span> },
  stems: { title: 'STEMS', milestone: 6, body: () => <StemsPanel />, caption: () => <span className="pcap small"><StemsCaption /></span>, extras: () => <StemsExtras /> },
  analysis: { title: 'ANALYSIS', milestone: 4, body: () => <AnalysisPanel />, caption: () => <AnalysisCaption />, extras: () => <AnalysisExtras /> },
  midi: { title: 'MIDI', milestone: 6, body: () => <MidiPanel />, caption: () => <span className="pcap small"><MidiCaption /></span> },
  routing: { title: 'ROUTING', milestone: 5, body: () => <RoutingPanel />, caption: () => <RoutingCaption />, extras: () => <RoutingExtras /> },
  realtime: { title: 'REALTIME', milestone: 6, body: () => <RealtimePanel />, caption: () => <RealtimeCaption /> },
  live: { title: 'LIVE ANALYSIS', milestone: 8, body: () => <LivePanel />, caption: () => <LiveCaption />, extras: () => <LiveExtras /> },
  timecode: { title: 'TIMECODE', milestone: 5, body: () => <TimecodePanel />, caption: () => <TimecodeCaption /> },
  decksync: { title: 'DECK SYNC', milestone: 5, body: () => <DeckSyncPanel />, caption: () => <DeckSyncCaption /> },
  deckviewer: { title: 'DECK VIEWER', milestone: 5, body: () => <DeckViewerPanel />, caption: () => <DeckViewerCaption /> },
  deckhistory: { title: 'DECK HISTORY', milestone: 5, body: () => <DeckHistoryPanel />, caption: () => <DeckHistoryCaption /> },
  cuecaller: { title: 'CUE CALLER', milestone: 5, body: () => <CueCallerPanel />, caption: () => <CueCallerCaption /> },
  cuelanes: { title: 'CUE LANES', milestone: 5, body: () => <CueLanesPanel />, caption: () => <span className="pcap small"><CueLanesCaption /></span>, extras: () => <CueLanesExtras /> },
  perform: { title: 'PERFORM', milestone: 6, body: () => <PerformPanel /> },
  cuesheet: { title: 'CUE SHEET', milestone: 5, body: () => <CueSheetPanel />, caption: () => <span className="pcap small"><CueSheetCaption /></span>, extras: () => <CueSheetExtras /> },
  log: { title: 'LOG', milestone: 1, body: () => <LogPanel /> },
  generator: { title: 'GENERATOR', milestone: 12, body: () => <GeneratorPanel />, caption: () => <span className="pcap small"><GeneratorCaption /></span> },
  moods: { title: 'MOODS', milestone: 12, body: () => <MoodsPanel />, caption: () => <span className="pcap small"><MoodsCaption /></span>, extras: () => <MoodsExtras /> },
  lyrics: { title: 'LYRICS', milestone: 13, body: () => <LyricsPanel />, caption: () => <span className="pcap small"><LyricsCaption /></span>, extras: () => <LyricsExtras /> },
  settracker: { title: 'SET TRACKER', milestone: 17, body: () => <SetTrackerPanel />, caption: () => <span className="pcap small"><SetTrackerCaption /></span> },
  resolume: { title: 'OSC COMMANDS', milestone: 17, body: () => <OscCommandsPanel />, caption: () => <span className="pcap small"><OscCommandsCaption /></span>, extras: () => <OscCommandsExtras /> },
  resolumeBrowser: { title: 'RESOLUME BROWSER', milestone: 33, body: () => <ResolumeBrowserPanel />, caption: () => <span className="pcap small">clips · effects · parameters</span> },
  resolumeTimeline: { title: 'RESOLUME TIMELINE', milestone: 33, body: () => <ResolumeTimelinePanel />, caption: () => <span className="pcap small">clip placements · composition effects</span> },
  ndi: { title: 'NDI VIEWER', milestone: 18, body: () => <NdiViewerPanel />, caption: () => <span className="pcap small"><NdiCaption /></span> },
  guide: { title: 'USER GUIDE', milestone: 33, body: () => <UserGuidePanel />, caption: () => <UserGuideCaption />, extras: () => <UserGuideExtras /> },
  lightact: { title: 'LIGHTACT BRIDGE', milestone: 20, body: () => <LightActExportPanel />, caption: () => <span className="pcap small"><LightActExportCaption /></span> },
  notch: { title: 'NOTCH BRIDGE', milestone: 34, body: () => <NotchBridgePanel />, caption: () => <NotchBridgeCaption /> },
  unreal: { title: 'UNREAL BRIDGE', milestone: 41, body: () => <UnrealBridgePanel />, caption: () => <UnrealBridgeCaption /> },
  blender: { title: 'BLENDER BRIDGE', milestone: 72, body: () => <BlenderBridgePanel />, caption: () => <BlenderBridgeCaption /> },
  disguise: { title: 'DISGUISE BRIDGE', milestone: 50, body: () => <DisguiseBridgePanel />, caption: () => <DisguiseBridgeCaption /> },
  touchdesigner: { title: 'TOUCHDESIGNER BRIDGE', milestone: 62, body: () => <TouchDesignerBridgePanel />, caption: () => <TouchDesignerBridgeCaption /> },
  shotz: { title: 'SHOTZ', milestone: 61, body: () => <ShotzPanel />, caption: () => <ShotzCaption /> },
  stagedesign: { title: 'STAGE DESIGN', milestone: 67, body: () => <StageDesignPanel />, caption: () => <StageDesignCaption /> },
  essentia: { title: 'ESSENTIA', milestone: 35, body: () => <EssentiaPanel />, caption: () => <EssentiaCaption /> },
  showcheck: { title: 'SHOW CHECK', milestone: 39, body: () => <ShowCheckPanel />, caption: () => <span className="pcap small"><ShowCheckCaption /></span>, extras: () => <ShowCheckExtras /> },
  library: { title: 'MOVE LIBRARY', milestone: 27, body: () => <LibraryPanel />, caption: () => <span className="pcap small">presets · saved moves · snapshots · templates</span> },
};
