export type MixState =
  | 'IDLE'
  | 'PREPARING'
  | 'WAITING_FOR_BEAT'
  | 'MIXING'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'UNAVAILABLE'
  | 'ERROR';

export type MixStrategy =
  | 'beat-blend'
  | 'bass-swap'
  | 'phrase-cut'
  | 'energy-blend'
  | 'filter-blend'
  | 'short-echo'
  | 'smooth-crossfade'
  | 'gapless';

export type TransitionStyle = 'intelligent' | 'smooth';

export type AnalysisCapability =
  | 'full_pcm'
  | 'partial_stream'
  | 'live_realtime'
  | 'metadata_only';

export interface KeyEstimate {
  root: number;       // 0..11 (C..B)
  name: string;       // e.g. "A minor", "C major"
  mode: 'major' | 'minor';
  camelot: string;    // e.g. "8A", "8B"
  confidence: number; // 0..1
}

export interface PhraseBoundary {
  timeSec: number;
  label: 'intro_end' | 'verse' | 'chorus' | 'breakdown' | 'drop' | 'outro_start' | 'low_energy' | 'phrase_downbeat';
  confidence: number;
}

export interface TrackSection {
  start: number;
  end: number;
  type: 'intro' | 'verse' | 'chorus' | 'breakdown' | 'drop' | 'outro';
  energy: number;
  vocalProbability: number;
  confidence: number;
}

export interface VocalRegion {
  start: number;
  end: number;
  probability: number;
}

export interface CuePointCandidate {
  timeSec: number;
  kind: 'exit' | 'entry';
  label: string;
  score: number;      // 0..1 structural suitability
  energy: number;     // 0..1
  vocalProb: number;  // 0..1
  isDownbeat: boolean;
}

export interface TrackAnalysis {
  trackId: string;
  analysisVersion: number;
  durationSec: number;
  bpm: number | null;
  tempoConfidence: number; // 0..1
  tempoStability: number;  // 0..1
  meter: '4/4' | 'unknown';
  beats: number[];
  downbeats: number[];
  phrases: PhraseBoundary[];
  sections: TrackSection[];
  vocalRegions: VocalRegion[];
  key: KeyEstimate | null;
  vocalRatioIntro: number; // 0..1
  vocalRatioOutro: number; // 0..1
  loudnessLufs: number;    // approx integrated LUFS (e.g. -14)
  peakLinear: number;      // 0..1+
  loudnessProfile: number[];
  energyProfile: number[];
  spectralCentroidAvg: number; // Hz
  bassRatioAvg: number;        // 0..1 sub-bass proportion
  midRatioAvg: number;         // 0..1 midrange proportion
  highRatioAvg: number;        // 0..1 treble proportion
  introEndSec: number;
  outroStartSec: number;
  silenceStartSec: number;
  silenceEndSec: number;
  energyIntro: number;     // 0..1
  energyOutro: number;     // 0..1
  openingDropSec?: number; // First strong rhythmic downbeat/entry inside opening 14s
  tailAnchorBeatSec?: number; // Actual beat timestamp measured from tail window
  candidateExitPoints: CuePointCandidate[];
  candidateEntryPoints: CuePointCandidate[];
  capability: AnalysisCapability;
  analyzedAt: number;
}

export interface TransitionScoreBreakdown {
  rhythmCompatibility: number;
  phraseCompatibility: number;
  harmonicCompatibility: number;
  energyCompatibility: number;
  audioReadiness: number;
  vocalCollisionPenalty: number;
  excessiveTempoPenalty: number;
  lowConfidencePenalty: number;
  contentSkipPenalty: number;
  totalScore: number;
}

export interface AutoMixPlan {
  id: string;
  strategy: MixStrategy;
  curveShape: 'dj_s_curve' | 'equal_power' | 'short_clean';
  scores: TransitionScoreBreakdown;
  triggerAtOutgoingSec: number; // blendStartSeconds in Song A
  handoffOutgoingSec: number;   // Musical handoff point where Song B becomes dominant
  outgoingEndSec: number;       // blendEndSeconds where Song A fades completely out
  incomingEntrySec: number;     // Chosen entry cue timestamp inside Song B
  durationSec: number;          // Overlap duration T (outgoingEndSec - triggerAtOutgoingSec)
  handoffProgressRatio: number; // Normalized 0.25..0.75 progress where bass/dominance swaps
  tempoRatio: number;           // Playback rate multiplier applied to Song B (e.g. 0.97..1.03)
  preservePitch: boolean;
  gainCompensationDb: number;   // Loudness trim/boost applied to incoming deck
  outgoingBassCutDb: number;    // Low-shelf attenuation on outgoing during blend
  incomingBassStartDb: number;  // Initial low-shelf cut on incoming swept back to 0 dB
  outgoingHighPassHz: number;   // Swept HPF frequency on outgoing tail (20Hz..360Hz)
  echoOutWetGain: number;       // 0..0.32 subtle delay wet send for 'short-echo' transitions
  echoDelayMs: number;          // Beat-synced dotted-eighth / quarter delay ms
  beatAligned: boolean;
  beatAlignmentConfidence: number;
  phraseConfidence: number;
  harmonicConfidence: number;
  qualityScore: number;         // 0..1 composite quality evaluation score
  estimatedRisk: number;        // 0..1 risk of clash / clipping / awkward cut
  bpmA?: number | null;
  bpmB?: number | null;
  keyA?: string | null;
  keyB?: string | null;
  genreHint?: string;
  fallbackReason?: string;
  reason: string;
}

export interface TransitionDiagnosticsRecord {
  id: string;
  timestamp: number;
  mode: 'manual' | 'automatic';
  requestedStyle: TransitionStyle;
  outgoingTrackTitle: string;
  outgoingTrackId: string;
  incomingTrackTitle: string;
  incomingTrackId: string;
  outgoingBpm: number | null;
  incomingBpm: number | null;
  outgoingKey: string | null;
  incomingKey: string | null;
  outgoingCapability: AnalysisCapability | 'unavailable';
  incomingCapability: AnalysisCapability | 'unavailable';
  beatConfidence: number | null;
  phraseConfidence: number | null;
  chosenExitSec: number | null;
  chosenEntrySec: number | null;
  blendStartSec: number | null;
  handoffSec: number | null;
  blendEndSec: number | null;
  strategy: MixStrategy | 'unavailable';
  tempoAdjustmentPct: number | null;
  plannedWaitSec: number | null;
  scheduledStartMs: number | null;
  actualStartMs: number | null;
  timingErrorMs: number | null;
  transitionDurationSec: number | null;
  peakEstimateLinear: number | null;
  bufferStatus: string;
  qualityScore: number | null;
  fallbackReason: string | null;
  queueHandoffStatus: string;
  completionStatus: string;
}

export interface AutoMixCapabilities {
  platform: 'desktop' | 'android' | 'web';
  dualDeckAudio: boolean;
  scheduledGainAutomation: boolean;
  dynamicEqCrossfade: boolean;
  pitchPreservingTempo: boolean;
  pcmAnalysisSupported: boolean;
  supportsAutomaticMode: boolean;
}

export interface AutoMixSnapshot {
  state: MixState;
  mode: 'manual' | 'automatic' | null;
  outgoingTrackId: string | null;
  incomingTrackId: string | null;
  incomingTrackTitle: string | null;
  incomingTrackArtist: string | null;
  incomingArtworkUrl: string | null;
  strategy: MixStrategy | null;
  progress: number; // 0..1
  statusMessage: string | null;
  reason: string | null;
  error: string | null;
  lastPlan: AutoMixPlan | null;
  outgoingBpm?: number | null;
  incomingBpm?: number | null;
  outgoingCamelot?: string | null;
  incomingCamelot?: string | null;
  tempoMatchPct?: number;
}

export interface MixResult {
  ok: boolean;
  state: MixState;
  plan?: AutoMixPlan;
  reason?: string;
  error?: string;
}
