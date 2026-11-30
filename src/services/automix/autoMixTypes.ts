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
  | 'beat_matched_blend'
  | 'phrase_aware_crossfade'
  | 'equal_power_crossfade'
  | 'short_clean_transition'
  | 'gapless_album_preserve';

export type TransitionStyle = 'intelligent' | 'smooth' | 'energetic';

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
  label: 'intro_end' | 'verse' | 'chorus' | 'breakdown' | 'outro_start' | 'low_energy';
  confidence: number;
}

export interface TrackAnalysis {
  trackId: string;
  analysisVersion: number;
  durationSec: number;
  bpm: number | null;
  tempoConfidence: number; // 0..1
  beats: number[];
  downbeats: number[];
  phrases: PhraseBoundary[];
  key: KeyEstimate | null;
  vocalRatioIntro: number; // 0..1
  vocalRatioOutro: number; // 0..1
  loudnessLufs: number;    // approx integrated LUFS (e.g. -14)
  peakLinear: number;      // 0..1+
  introEndSec: number;
  outroStartSec: number;
  silenceStartSec: number;
  silenceEndSec: number;
  energyIntro: number;     // 0..1
  energyOutro: number;     // 0..1
  openingDropSec?: number; // First strong rhythmic downbeat/entry inside opening 14s
  tailAnchorBeatSec?: number; // Actual beat timestamp measured from tail window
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
  totalScore: number;
}

export interface AutoMixPlan {
  strategy: MixStrategy;
  curveShape: 'dj_s_curve' | 'equal_power' | 'short_clean';
  scores: TransitionScoreBreakdown;
  triggerAtOutgoingSec: number; // Scheduled position in Song A when transition begins
  outgoingEndSec: number;       // Where Song A finishes fading
  incomingEntrySec: number;     // Entry timestamp inside Song B
  durationSec: number;          // Overlap duration T
  tempoRatio: number;           // Playback rate multiplier applied to Song B (e.g. 0.97..1.03)
  preservePitch: boolean;
  gainCompensationDb: number;   // Loudness trim/boost applied to incoming deck
  outgoingBassCutDb: number;    // Low-shelf attenuation on outgoing during blend (e.g. -9.5 dB)
  incomingBassStartDb: number;  // Initial low-shelf cut on incoming swept back to 0 dB (-10.5 dB)
  outgoingHighPassHz: number;   // Swept HPF frequency on outgoing tail (30Hz..280Hz) to clear kick mud
  beatAligned: boolean;
  bpmA?: number | null;
  bpmB?: number | null;
  keyA?: string | null;
  keyB?: string | null;
  reason: string;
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
