import type { Track } from '../../types/music.ts';

export const MIX_PROJECT_FORMAT_VERSION = 1;
export const MY_MIXES_PLAYLIST_ID = 'lumen_my_mixes_playlist';

export type MixStudioMode = 'simple' | 'dj';

export type BuildupLengthPreset = 'auto' | 'short' | 'medium' | 'long' | 'custom';

export type CueSnapMode = 'downbeat' | 'beat' | 'exact';

export type MixStudioStrategy =
  | 'bass-swap'
  | 'beat-blend'
  | 'energy-buildup'
  | 'loop-extension'
  | 'filter-sweep'
  | 'echo-out'
  | 'phrase-cut'
  | 'clean-fallback';

export type MixStudioStyleChoice = 'intelligent' | MixStudioStrategy;

export interface TrackSourceCapabilities {
  sourceKind: 'local' | 'personal_server' | 'stream_catalog' | 'unknown';
  canStream: boolean;
  canDecode: boolean;
  canTransform: boolean;
  canTempBuffer: boolean;
  canExportAudio: boolean;
  exportBlockedReason: string | null;
}

export interface DeckEqState {
  lowDb: number;  // -18..+6
  midDb: number;  // -18..+6
  highDb: number; // -18..+6
  filterValue: number; // -1 (LPF) .. 0 (neutral) .. +1 (HPF)
}

export interface HotCuePoint {
  id: string;
  label: string;
  timeSec: number;
  color: string;
}

export interface DeckLoopRegion {
  active: boolean;
  startSec: number;
  endSec: number;
  bars: number;
}

export interface DjControlState {
  crossfader: number; // 0 (Full A) .. 0.5 (Center) .. 1 (Full B)
  syncEnabled: boolean;
  quantizeEnabled: boolean;
  assistedDj: boolean;
  tempoOffsetPct: number; // -12..+12
  eqA: DeckEqState;
  eqB: DeckEqState;
  loopEnabled: boolean;
  loopBars: 1 | 2 | 4 | 8;
  loopDeckA: DeckLoopRegion | null;
  fxEchoWet: number; // 0..0.5
  fxFilterSweep: boolean;
  hotCuesA: HotCuePoint[];
  hotCuesB: HotCuePoint[];
}

export interface BuildToCuePlan {
  id: string;
  deckATrackId: string;
  deckBTrackId: string;
  capabilitiesA: TrackSourceCapabilities;
  capabilitiesB: TrackSourceCapabilities;
  requestedLandingCueSec: number;
  resolvedLandingCueSec: number;
  snapMode: CueSnapMode;
  snapDeltaSec: number;
  exitCueSec: number;
  buildupStartSec: number;
  buildupDurationSec: number;
  buildupBars: number;
  handoffSec: number;
  strategy: MixStudioStrategy;
  tempoRatio: number;
  preservePitch: boolean;
  beatAligned: boolean;
  useLoopExtension: boolean;
  loopRegion: { startSec: number; lengthSec: number; bars: number } | null;
  outgoingBassCutDb: number;
  incomingBassStartDb: number;
  outgoingHighPassHz: number;
  echoOutWetGain: number;
  gainCompensationDb: number;
  bpmA: number | null;
  bpmB: number | null;
  keyA: string | null;
  keyB: string | null;
  analysisConfidence: number;
  reason: string;
}

export interface SavedMixProject {
  id: string;
  formatVersion: number;
  name: string;
  createdAt: number;
  updatedAt: number;
  deckA: Track;
  deckB: Track;
  landingCueSec: number;
  exitCueSec: number | null;
  buildupPreset: BuildupLengthPreset;
  customBuildupBars: number;
  cueSnapMode: CueSnapMode;
  style: MixStudioStyleChoice;
  djControls: DjControlState;
  lastPlan: BuildToCuePlan | null;
  sharedByUsername?: string | null;
}

export const DEFAULT_DECK_EQ: DeckEqState = {
  lowDb: 0,
  midDb: 0,
  highDb: 0,
  filterValue: 0
};

export const DEFAULT_DJ_CONTROLS: DjControlState = {
  crossfader: 0,
  syncEnabled: true,
  quantizeEnabled: true,
  assistedDj: true,
  tempoOffsetPct: 0,
  eqA: { ...DEFAULT_DECK_EQ },
  eqB: { ...DEFAULT_DECK_EQ },
  loopEnabled: false,
  loopBars: 4,
  loopDeckA: null,
  fxEchoWet: 0,
  fxFilterSweep: true,
  hotCuesA: [],
  hotCuesB: []
};
