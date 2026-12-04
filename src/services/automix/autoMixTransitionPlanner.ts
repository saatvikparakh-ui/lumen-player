import type { Track } from '../../types/music';
import type {
  AutoMixCapabilities,
  AutoMixPlan,
  KeyEstimate,
  MixStrategy,
  TrackAnalysis,
  TransitionScoreBreakdown,
  TransitionStyle
} from './autoMixTypes';
import { LumenCuePointEngine, type CuePairEvaluation } from './cuePointEngine.ts';
import { LumenTransitionQualityEvaluator } from './transitionQualityEvaluator.ts';

export interface PlannerConfig {
  style: TransitionStyle;
  beatMatching: boolean;
  tempoAdjustment: boolean;
  maxTempoPercent: number;      // e.g. 3 -> +-3%
  crossfadeFallbackSec: number; // Smooth mode duration & safe fallback
  maxWaitWindowSec?: number;    // Intelligent mode phrase lookup window (default 12s, range 8..16s)
}

export interface PlannerInput {
  outgoingTrack: Track;
  incomingTrack: Track;
  outgoingAnalysis: TrackAnalysis | null;
  incomingAnalysis: TrackAnalysis | null;
  currentTimeSec: number;
  outgoingDurationSec: number;
  mode: 'manual' | 'automatic';
  isShuffle: boolean;
  config: PlannerConfig;
  capabilities: AutoMixCapabilities;
  outgoingPcmTail?: Float32Array;
  incomingPcmIntro?: Float32Array;
  sampleRate?: number;
}

export function isGaplessAlbumPair(a: Track, b: Track, isShuffle: boolean): boolean {
  if (isShuffle) return false;
  const albA = (a.album || '').trim().toLowerCase();
  const albB = (b.album || '').trim().toLowerCase();
  if (!albA || !albB || albA !== albB) return false;
  if (albA === 'single' || albA === 'studio master' || albA === 'lumen hi-fi') return false;
  if (typeof a.trackNumber === 'number' && typeof b.trackNumber === 'number') {
    return b.trackNumber === a.trackNumber + 1;
  }
  return true;
}

/**
 * Evaluates harmonic compatibility via Camelot wheel geometry and key confidence.
 */
export function evaluateHarmonicCompatibility(
  keyA: KeyEstimate | null | undefined,
  keyB: KeyEstimate | null | undefined
): { score: number; compatible: boolean } {
  if (!keyA || !keyB || keyA.confidence < 0.28 || keyB.confidence < 0.28) {
    return { score: 0.5, compatible: true };
  }
  const parse = (cam: string): { num: number; letter: string } | null => {
    const m = cam.match(/^(\d+)([AB])$/i);
    return m ? { num: parseInt(m[1], 10), letter: m[2].toUpperCase() } : null;
  };
  const ca = parse(keyA.camelot);
  const cb = parse(keyB.camelot);
  if (!ca || !cb) return { score: 0.5, compatible: true };

  if (ca.num === cb.num) {
    return { score: 1.0, compatible: true };
  }
  const wheelDist = Math.min((ca.num - cb.num + 12) % 12, (cb.num - ca.num + 12) % 12);
  if (wheelDist === 1 && ca.letter === cb.letter) {
    return { score: 0.9, compatible: true };
  }
  if (wheelDist <= 2) {
    return { score: 0.65, compatible: true };
  }
  return { score: 0.25, compatible: false };
}

/**
 * Resolves BPM compatibility across direct, double-time, and half-time interpretations
 * and conservative pitch-preserving tempo adjustment ratio.
 */
export function evaluateTempoCompatibility(
  bpmA: number | null,
  confA: number,
  bpmB: number | null,
  confB: number,
  allowTempoAdjust: boolean,
  maxPct = 3.0
): {
  ratioBtoA: number;
  outgoingTempoTargetRatio: number;
  incomingTempoStartRatio: number;
  pctDiff: number;
  rhythmScore: number;
  tempoPenalty: number;
  beatMatchEligible: boolean;
} {
  if (!bpmA || !bpmB || confA < 0.3 || confB < 0.3) {
    return {
      ratioBtoA: 1.0,
      outgoingTempoTargetRatio: 1.0,
      incomingTempoStartRatio: 1.0,
      pctDiff: 0,
      rhythmScore: 0.3,
      tempoPenalty: 0,
      beatMatchEligible: false
    };
  }

  const variants = [bpmB, bpmB * 2, bpmB * 0.5].filter((v) => v >= 55 && v <= 210);
  let bestTargetBpm = bpmB;
  let smallestAbsRelDiff = Infinity;

  for (const v of variants) {
    const rel = Math.abs(bpmA - v) / Math.max(60, bpmA);
    if (rel < smallestAbsRelDiff) {
      smallestAbsRelDiff = rel;
      bestTargetBpm = v;
    }
  }

  const pctDiff = smallestAbsRelDiff * 100;
  const maxAllowedPct = Math.max(0, Math.min(12, maxPct));

  if (pctDiff <= maxAllowedPct) {
    const desiredRatio = allowTempoAdjust ? bpmA / bestTargetBpm : 1.0;
    const clampedRatio = Math.max(1 - maxAllowedPct / 100, Math.min(1 + maxAllowedPct / 100, desiredRatio));

    // Dual-deck midpoint ramp: Song A nudges up to +-4% toward Song B while Song B meets it cleanly
    let outgoingTarget = 1.0;
    let incomingStart = clampedRatio;
    if (allowTempoAdjust && pctDiff > 2.2) {
      const midBpm = bpmA * 0.62 + bestTargetBpm * 0.38;
      outgoingTarget = Math.max(0.955, Math.min(1.045, midBpm / bpmA));
      incomingStart = Math.max(1 - maxAllowedPct / 100, Math.min(1 + maxAllowedPct / 100, midBpm / bestTargetBpm));
    }

    const rhythmScore = 1.0 - (pctDiff / Math.max(1, maxAllowedPct)) * 0.18;
    const tempoPenalty = allowTempoAdjust ? (pctDiff / 14) * 0.14 : (pctDiff / 10) * 0.25;
    return {
      ratioBtoA: Number(clampedRatio.toFixed(4)),
      outgoingTempoTargetRatio: Number(outgoingTarget.toFixed(4)),
      incomingTempoStartRatio: Number(incomingStart.toFixed(4)),
      pctDiff: Number(pctDiff.toFixed(2)),
      rhythmScore: Number(rhythmScore.toFixed(3)),
      tempoPenalty: Number(tempoPenalty.toFixed(3)),
      beatMatchEligible: true
    };
  }

  const rhythmScore = Math.max(0.1, 0.72 - pctDiff * 0.04);
  const tempoPenalty = Math.min(0.6, (pctDiff - maxAllowedPct) * 0.05);
  return {
    ratioBtoA: 1.0,
    outgoingTempoTargetRatio: 1.0,
    incomingTempoStartRatio: 1.0,
    pctDiff: Number(pctDiff.toFixed(2)),
    rhythmScore: Number(rhythmScore.toFixed(3)),
    tempoPenalty: Number(tempoPenalty.toFixed(3)),
    beatMatchEligible: false
  };
}

function inferGenreBehavior(
  analysisA: TrackAnalysis | null,
  analysisB: TrackAnalysis | null
): 'electronic_groove' | 'vocal_pop' | 'hiphop_rhythm' | 'ambient_ballad' {
  const bpm = analysisA?.bpm ?? analysisB?.bpm ?? 115;
  const conf = Math.min(analysisA?.tempoConfidence ?? 0, analysisB?.tempoConfidence ?? 0);
  const bass = Math.max(analysisA?.bassRatioAvg ?? 0.34, analysisB?.bassRatioAvg ?? 0.34);
  const voc = Math.max(analysisA?.vocalRatioOutro ?? 0.35, analysisB?.vocalRatioIntro ?? 0.35);

  if (conf < 0.26) return 'ambient_ballad';
  if (bpm >= 116 && bpm <= 138 && bass >= 0.32 && voc < 0.56) return 'electronic_groove';
  if (bpm >= 72 && bpm <= 106 && voc >= 0.45) return 'hiphop_rhythm';
  return 'vocal_pop';
}

function makePlanId(outId: string, inId: string, strategy: MixStrategy): string {
  return `${outId.slice(0, 6)}_${inId.slice(0, 6)}_${strategy}_${Date.now().toString(36)}`;
}

/**
 * Orchestrates Mode B (Smooth deterministic crossfade) OR Mode A (Intelligent multi-candidate
 * cue-point planning, 3-point DJ timeline, acoustic verification, and strategy selection).
 */
export function planAutoMixTransition(input: PlannerInput): AutoMixPlan {
  const {
    outgoingTrack,
    incomingTrack,
    outgoingAnalysis,
    incomingAnalysis,
    currentTimeSec,
    outgoingDurationSec,
    mode,
    isShuffle,
    config,
    capabilities,
    outgoingPcmTail,
    incomingPcmIntro,
    sampleRate
  } = input;

  const totalDur = Math.max(
    1,
    outgoingDurationSec || outgoingAnalysis?.durationSec || outgoingTrack.duration || 180
  );
  const effectiveTrackEnd =
    outgoingAnalysis?.silenceEndSec && outgoingAnalysis.silenceEndSec > totalDur * 0.65
      ? Math.min(totalDur, outgoingAnalysis.silenceEndSec)
      : totalDur;
  const remainingSec = Math.max(0.5, effectiveTrackEnd - currentTimeSec);

  const outLufs = outgoingAnalysis?.loudnessLufs ?? -14;
  const inLufs = incomingAnalysis?.loudnessLufs ?? -14;
  const gainCompensationDb = Number(Math.max(-5, Math.min(4, outLufs - inLufs)).toFixed(2));

  // Strategy: Preserve consecutive album track flow in Automatic mode without shuffle
  if (mode === 'automatic' && isGaplessAlbumPair(outgoingTrack, incomingTrack, isShuffle)) {
    const startSec = Number(Math.max(currentTimeSec, totalDur - 0.15).toFixed(3));
    return {
      id: makePlanId(outgoingTrack.id, incomingTrack.id, 'gapless'),
      strategy: 'gapless',
      curveShape: 'short_clean',
      scores: {
        rhythmCompatibility: 1,
        phraseCompatibility: 1,
        harmonicCompatibility: 1,
        energyCompatibility: 1,
        audioReadiness: 1,
        vocalCollisionPenalty: 0,
        excessiveTempoPenalty: 0,
        lowConfidencePenalty: 0,
        contentSkipPenalty: 0,
        totalScore: 0.96
      },
      triggerAtOutgoingSec: startSec,
      handoffOutgoingSec: Number((startSec + 0.06).toFixed(3)),
      outgoingEndSec: Number(totalDur.toFixed(3)),
      incomingEntrySec: 0,
      durationSec: 0.12,
      handoffProgressRatio: 0.5,
      tempoRatio: 1.0,
      preservePitch: true,
      gainCompensationDb: 0,
      outgoingBassCutDb: 0,
      incomingBassStartDb: 0,
      outgoingHighPassHz: 20,
      echoOutWetGain: 0,
      echoDelayMs: 360,
      beatAligned: false,
      beatAlignmentConfidence: 1,
      phraseConfidence: 1,
      harmonicConfidence: 1,
      qualityScore: 0.96,
      estimatedRisk: 0.04,
      bpmA: outgoingAnalysis?.bpm ?? null,
      bpmB: incomingAnalysis?.bpm ?? null,
      keyA: outgoingAnalysis?.key?.camelot ?? null,
      keyB: incomingAnalysis?.key?.camelot ?? null,
      reason: 'Consecutive album cuts — preserving gapless flow.'
    };
  }

  // MODE B: SMOOTH MODE (Simple, immediate, reliable loudness-matched S-curve crossfade)
  if (config.style === 'smooth') {
    const targetFade = Math.max(1.5, Math.min(10, config.crossfadeFallbackSec || 4.5));
    const safeDur = Number(Math.max(0.8, Math.min(targetFade, remainingSec - 0.25)).toFixed(2));
    const triggerSec =
      mode === 'manual'
        ? Number(Math.min(effectiveTrackEnd - safeDur - 0.1, currentTimeSec + 0.12).toFixed(3))
        : Number(Math.max(currentTimeSec + 0.15, effectiveTrackEnd - safeDur - 0.25).toFixed(3));
    const clampedTrigger = Number(Math.max(currentTimeSec + 0.05, triggerSec).toFixed(3));

    return {
      id: makePlanId(outgoingTrack.id, incomingTrack.id, 'smooth-crossfade'),
      strategy: 'smooth-crossfade',
      curveShape: 'dj_s_curve',
      scores: {
        rhythmCompatibility: 0.6,
        phraseCompatibility: 0.6,
        harmonicCompatibility: 0.6,
        energyCompatibility: 0.65,
        audioReadiness: 1.0,
        vocalCollisionPenalty: 0,
        excessiveTempoPenalty: 0,
        lowConfidencePenalty: 0,
        contentSkipPenalty: 0,
        totalScore: 0.72
      },
      triggerAtOutgoingSec: clampedTrigger,
      handoffOutgoingSec: Number((clampedTrigger + safeDur * 0.5).toFixed(3)),
      outgoingEndSec: Number(Math.min(effectiveTrackEnd, clampedTrigger + safeDur).toFixed(3)),
      incomingEntrySec: Number((incomingAnalysis?.silenceStartSec ?? 0).toFixed(3)),
      durationSec: safeDur,
      handoffProgressRatio: 0.5,
      tempoRatio: 1.0,
      preservePitch: true,
      gainCompensationDb,
      outgoingBassCutDb: 0,
      incomingBassStartDb: 0,
      outgoingHighPassHz: 20,
      echoOutWetGain: 0,
      echoDelayMs: 360,
      beatAligned: false,
      beatAlignmentConfidence: 0,
      phraseConfidence: 0.5,
      harmonicConfidence: 0.5,
      qualityScore: 0.76,
      estimatedRisk: 0.15,
      bpmA: outgoingAnalysis?.bpm ?? null,
      bpmB: incomingAnalysis?.bpm ?? null,
      keyA: outgoingAnalysis?.key?.camelot ?? null,
      keyB: incomingAnalysis?.key?.camelot ?? null,
      reason: 'Smooth Mode — constant-loudness S-curve crossfade'
    };
  }

  // MODE A / DJ MODE: INTELLIGENT OR FORCED DJ TRANSITION ENGINE
  const isForcedDjMode = config.style === 'dj';
  const outConf = outgoingAnalysis?.tempoConfidence ?? 0;
  const inConf = incomingAnalysis?.tempoConfidence ?? 0;

  const tempoEval = evaluateTempoCompatibility(
    outgoingAnalysis?.bpm ?? null,
    outConf,
    incomingAnalysis?.bpm ?? null,
    inConf,
    config.tempoAdjustment && capabilities.pitchPreservingTempo,
    config.maxTempoPercent
  );
  const harmEval = evaluateHarmonicCompatibility(outgoingAnalysis?.key, incomingAnalysis?.key);
  const genreHint = inferGenreBehavior(outgoingAnalysis, incomingAnalysis);

  const waitWindowSec = mode === 'manual' ? Math.max(6, Math.min(16, config.maxWaitWindowSec ?? 12)) : 16;

  // 1. Score all candidate (Exit Cue, Entry Cue) pairs using LumenCuePointEngine
  const rankedPairs: CuePairEvaluation[] = LumenCuePointEngine.rankCuePairs({
    outgoingAnalysis,
    incomingAnalysis,
    currentTimeSec,
    outgoingDurationSec: effectiveTrackEnd,
    mode,
    maxWaitWindowSec: waitWindowSec,
    tempoScore: tempoEval.rhythmScore,
    harmonicScore: harmEval.score,
    capabilities
  });

  const bestPairs = rankedPairs.slice(0, 3);
  const candidatePlans: AutoMixPlan[] = [];

  const canBeatSync =
    config.beatMatching &&
    tempoEval.beatMatchEligible &&
    outConf >= 0.34 &&
    inConf >= 0.34 &&
    (outgoingAnalysis?.beats?.length ?? 0) >= 4 &&
    (incomingAnalysis?.beats?.length ?? 0) >= 3;

  const hasReliableStructure =
    ((outgoingAnalysis?.phrases?.length ?? 0) >= 1 && outgoingAnalysis?.capability !== 'metadata_only') ||
    ((incomingAnalysis?.phrases?.length ?? 0) >= 1 && incomingAnalysis?.capability !== 'metadata_only');

  const bassHeavyOut = (outgoingAnalysis?.bassRatioAvg ?? 0.34) >= 0.28;
  const bassHeavyIn = (incomingAnalysis?.bassRatioAvg ?? 0.34) >= 0.28;
  const beatPeriodMs = outgoingAnalysis?.bpm ? Math.round((60 / outgoingAnalysis.bpm) * 750) : 375;
  // Strictly honor the user's configured Mix Duration slider (e.g. 6s, 8s, 10s) across ALL modes
  const userTargetDur = Math.max(1.5, Math.min(12, config.crossfadeFallbackSec || 6.0));

  for (const pair of bestPairs) {
    const rawTrigger = Math.max(currentTimeSec + 0.08, Math.min(effectiveTrackEnd - 0.85, pair.exitCue.timeSec));
    // Ensure automatic mode leaves enough runway for the user's full chosen mix duration!
    const desiredTrigger =
      mode === 'automatic'
        ? Math.min(rawTrigger, Math.max(currentTimeSec + 0.08, effectiveTrackEnd - userTargetDur - 0.3))
        : rawTrigger;
    const triggerSec = Number(desiredTrigger.toFixed(3));
    const maxSafeDur = Math.max(0.9, effectiveTrackEnd - triggerSec - 0.2);
    const entrySec = Number(Math.max(0, pair.entryCue.timeSec).toFixed(3));
    const vocalRisk = pair.vocalOverlapRisk;

    const buildScores = (strategyBias: number): TransitionScoreBreakdown => ({
      rhythmCompatibility: tempoEval.rhythmScore,
      phraseCompatibility: pair.phraseAlignmentScore,
      harmonicCompatibility: harmEval.score,
      energyCompatibility: pair.energyContinuityScore,
      audioReadiness: capabilities.dualDeckAudio ? 1.0 : 0.65,
      vocalCollisionPenalty: vocalRisk,
      excessiveTempoPenalty: tempoEval.tempoPenalty,
      lowConfidencePenalty: outConf < 0.3 || inConf < 0.3 ? 0.25 : 0,
      contentSkipPenalty: pair.contentSkipPenalty,
      totalScore: Number(Math.max(0, Math.min(1, pair.pairScore + strategyBias)).toFixed(3))
    });

    // Candidate Strategy 1: Bass-Swap Transition (for rhythmic grooves with sub-bass weight & low vocal clash, or forced DJ mode)
    const supportsDualRamp = Boolean(capabilities.djWorkletSupported || capabilities.platform === 'android');
    const midScoopDb = vocalRisk >= 0.42 ? -6.0 : vocalRisk >= 0.28 ? -3.5 : -1.5;

    if ((canBeatSync || isForcedDjMode) && (isForcedDjMode || (bassHeavyOut && bassHeavyIn && vocalRisk < 0.56)) && capabilities.dynamicEqCrossfade) {
      const dur = Number(Math.max(1.5, Math.min(userTargetDur, maxSafeDur)).toFixed(2));
      const sc = buildScores(isForcedDjMode ? 0.22 : genreHint === 'electronic_groove' ? 0.1 : 0.05);
      if (isForcedDjMode) sc.totalScore = Math.max(0.84, sc.totalScore);
      const effectiveTempoRatio = canBeatSync ? tempoEval.ratioBtoA : 1.0;
      candidatePlans.push({
        id: makePlanId(outgoingTrack.id, incomingTrack.id, 'bass-swap'),
        strategy: 'bass-swap',
        curveShape: 'equal_power',
        scores: sc,
        triggerAtOutgoingSec: triggerSec,
        handoffOutgoingSec: Number((triggerSec + dur * 0.48).toFixed(3)),
        outgoingEndSec: Number(Math.min(effectiveTrackEnd, triggerSec + dur).toFixed(3)),
        incomingEntrySec: entrySec,
        durationSec: dur,
        handoffProgressRatio: 0.48,
        tempoRatio: effectiveTempoRatio,
        outgoingTempoTargetRatio: canBeatSync && supportsDualRamp ? tempoEval.outgoingTempoTargetRatio : 1.0,
        incomingTempoStartRatio: canBeatSync && supportsDualRamp ? tempoEval.incomingTempoStartRatio : effectiveTempoRatio,
        midScoopDb,
        preservePitch: true,
        gainCompensationDb,
        outgoingBassCutDb: -13.5,
        incomingBassStartDb: -13.5,
        outgoingHighPassHz: 260,
        echoOutWetGain: 0,
        echoDelayMs: beatPeriodMs,
        beatAligned: pair.exitCue.isDownbeat,
        beatAlignmentConfidence: Math.min(outConf, inConf),
        phraseConfidence: pair.phraseAlignmentScore,
        harmonicConfidence: harmEval.score,
        qualityScore: sc.totalScore,
        estimatedRisk: Number((vocalRisk * 0.5 + tempoEval.tempoPenalty).toFixed(3)),
        bpmA: outgoingAnalysis?.bpm ?? null,
        bpmB: incomingAnalysis?.bpm ?? null,
        keyA: outgoingAnalysis?.key?.camelot ?? null,
        keyB: incomingAnalysis?.key?.camelot ?? null,
        genreHint,
        reason: `Bass-swap transition (${outgoingAnalysis?.bpm}→${incomingAnalysis?.bpm} BPM${pair.exitCue.isDownbeat ? ', phrase downbeat locked' : ''})`
      });
    }

    // Candidate Strategy 1B: Loop & Echo-Out Extension (when Song A has a short outro tail + clean beat loop)
    if (
      capabilities.djWorkletSupported &&
      canBeatSync &&
      typeof outgoingAnalysis?.outroLoopStartSec === 'number' &&
      typeof outgoingAnalysis?.outroLoopDurationSec === 'number' &&
      outgoingAnalysis.outroLoopDurationSec >= 1.4 &&
      maxSafeDur < 5.6
    ) {
      const loopDur = outgoingAnalysis.outroLoopDurationSec;
      const targetDur = Number(Math.min(8.4, Math.max(4.4, loopDur * 2)).toFixed(2));
      const sc = buildScores(0.09);
      candidatePlans.push({
        id: makePlanId(outgoingTrack.id, incomingTrack.id, 'loop-echo-out'),
        strategy: 'loop-echo-out',
        curveShape: 'equal_power',
        scores: sc,
        triggerAtOutgoingSec: triggerSec,
        handoffOutgoingSec: Number((triggerSec + targetDur * 0.46).toFixed(3)),
        outgoingEndSec: Number(Math.min(effectiveTrackEnd, triggerSec + targetDur).toFixed(3)),
        incomingEntrySec: entrySec,
        durationSec: targetDur,
        handoffProgressRatio: 0.46,
        tempoRatio: tempoEval.ratioBtoA,
        outgoingTempoTargetRatio: tempoEval.outgoingTempoTargetRatio,
        incomingTempoStartRatio: tempoEval.incomingTempoStartRatio,
        outroLoopStartSec: outgoingAnalysis.outroLoopStartSec,
        outroLoopDurationSec: loopDur,
        midScoopDb: -5.5,
        preservePitch: true,
        gainCompensationDb,
        outgoingBassCutDb: -12.0,
        incomingBassStartDb: -11.5,
        outgoingHighPassHz: 320,
        echoOutWetGain: 0.22,
        echoDelayMs: Math.max(220, Math.min(580, beatPeriodMs)),
        beatAligned: true,
        beatAlignmentConfidence: Math.min(outConf, inConf),
        phraseConfidence: pair.phraseAlignmentScore,
        harmonicConfidence: harmEval.score,
        qualityScore: sc.totalScore,
        estimatedRisk: Number((vocalRisk * 0.42 + tempoEval.tempoPenalty).toFixed(3)),
        bpmA: outgoingAnalysis?.bpm ?? null,
        bpmB: incomingAnalysis?.bpm ?? null,
        keyA: outgoingAnalysis?.key?.camelot ?? null,
        keyB: incomingAnalysis?.key?.camelot ?? null,
        genreHint,
        reason: `Beat-loop outro extension (${outgoingAnalysis?.bpm}→${incomingAnalysis?.bpm} BPM with dub echo)`
      });
    }

    // Candidate Strategy 2: Beat-Matched Blend (harmonic / melodic phrase overlap)
    if (canBeatSync && vocalRisk < 0.62) {
      const dur = Number(Math.max(1.5, Math.min(userTargetDur, maxSafeDur)).toFixed(2));
      const sc = buildScores(harmEval.score >= 0.85 ? 0.08 : 0.03);
      candidatePlans.push({
        id: makePlanId(outgoingTrack.id, incomingTrack.id, 'beat-blend'),
        strategy: 'beat-blend',
        curveShape: 'equal_power',
        scores: sc,
        triggerAtOutgoingSec: triggerSec,
        handoffOutgoingSec: Number((triggerSec + dur * 0.5).toFixed(3)),
        outgoingEndSec: Number(Math.min(effectiveTrackEnd, triggerSec + dur).toFixed(3)),
        incomingEntrySec: entrySec,
        durationSec: dur,
        handoffProgressRatio: 0.5,
        tempoRatio: tempoEval.ratioBtoA,
        outgoingTempoTargetRatio: supportsDualRamp ? tempoEval.outgoingTempoTargetRatio : 1.0,
        incomingTempoStartRatio: supportsDualRamp ? tempoEval.incomingTempoStartRatio : tempoEval.ratioBtoA,
        midScoopDb,
        preservePitch: true,
        gainCompensationDb,
        outgoingBassCutDb: capabilities.dynamicEqCrossfade ? -9.5 : 0,
        incomingBassStartDb: capabilities.dynamicEqCrossfade ? -10.5 : 0,
        outgoingHighPassHz: capabilities.dynamicEqCrossfade ? 240 : 20,
        echoOutWetGain: 0,
        echoDelayMs: beatPeriodMs,
        beatAligned: pair.exitCue.isDownbeat,
        beatAlignmentConfidence: Math.min(outConf, inConf),
        phraseConfidence: pair.phraseAlignmentScore,
        harmonicConfidence: harmEval.score,
        qualityScore: sc.totalScore,
        estimatedRisk: Number((vocalRisk * 0.55 + tempoEval.tempoPenalty).toFixed(3)),
        bpmA: outgoingAnalysis?.bpm ?? null,
        bpmB: incomingAnalysis?.bpm ?? null,
        keyA: outgoingAnalysis?.key?.camelot ?? null,
        keyB: incomingAnalysis?.key?.camelot ?? null,
        genreHint,
        reason: `Beat-matched blend (${outgoingAnalysis?.bpm} BPM${harmEval.score >= 0.85 && incomingAnalysis?.key ? `, ${outgoingAnalysis?.key?.camelot}→${incomingAnalysis.key.camelot}` : ''})`
      });
    }

    // Candidate Strategy 3: Controlled Filter / Echo-Out (only when severe vocal collision or contrasting tempos)
    if (vocalRisk >= 0.56 || (!tempoEval.beatMatchEligible && tempoEval.pctDiff > 10 && hasReliableStructure)) {
      const useEcho = capabilities.scheduledGainAutomation && (vocalRisk >= 0.68 || genreHint === 'hiphop_rhythm');
      const targetEchoDur = isForcedDjMode ? userTargetDur : vocalRisk >= 0.65 ? Math.min(userTargetDur, 3.2) : userTargetDur;
      const dur = Number(Math.max(1.5, Math.min(maxSafeDur, targetEchoDur)).toFixed(2));
      const strategy: MixStrategy = useEcho ? 'short-echo' : 'filter-blend';
      const sc = buildScores(isForcedDjMode ? 0.02 : 0.02);
      if (isForcedDjMode) sc.totalScore = Math.max(0.62, sc.totalScore);
      candidatePlans.push({
        id: makePlanId(outgoingTrack.id, incomingTrack.id, strategy),
        strategy,
        curveShape: 'short_clean',
        scores: sc,
        triggerAtOutgoingSec: triggerSec,
        handoffOutgoingSec: Number((triggerSec + dur * 0.42).toFixed(3)),
        outgoingEndSec: Number(Math.min(effectiveTrackEnd, triggerSec + dur).toFixed(3)),
        incomingEntrySec: entrySec,
        durationSec: dur,
        handoffProgressRatio: 0.42,
        tempoRatio: 1.0,
        preservePitch: true,
        gainCompensationDb,
        outgoingBassCutDb: capabilities.dynamicEqCrossfade ? -7.5 : 0,
        incomingBassStartDb: 0,
        outgoingHighPassHz: capabilities.dynamicEqCrossfade ? 340 : 20,
        echoOutWetGain: useEcho ? 0.24 : 0,
        echoDelayMs: Math.max(220, Math.min(580, beatPeriodMs)),
        beatAligned: pair.exitCue.isDownbeat,
        beatAlignmentConfidence: Math.min(outConf, inConf),
        phraseConfidence: pair.phraseAlignmentScore,
        harmonicConfidence: harmEval.score,
        qualityScore: sc.totalScore,
        estimatedRisk: 0.22,
        bpmA: outgoingAnalysis?.bpm ?? null,
        bpmB: incomingAnalysis?.bpm ?? null,
        keyA: outgoingAnalysis?.key?.camelot ?? null,
        keyB: incomingAnalysis?.key?.camelot ?? null,
        genreHint,
        reason: useEcho
          ? 'Phrase handoff with subtle echo-out tail (avoids vocal overlap)'
          : 'High-pass filter tail sweep for contrasting tempos'
      });
    }

    // Candidate Strategy 4: Phrase-Aligned Cut (for crisp rap/pop phrase handoffs)
    if (pair.exitCue.isDownbeat && (genreHint === 'hiphop_rhythm' || vocalRisk >= 0.46)) {
      const dur = Number(Math.min(maxSafeDur, 1.35).toFixed(2));
      const sc = buildScores(genreHint === 'hiphop_rhythm' ? 0.04 : -0.02);
      candidatePlans.push({
        id: makePlanId(outgoingTrack.id, incomingTrack.id, 'phrase-cut'),
        strategy: 'phrase-cut',
        curveShape: 'short_clean',
        scores: sc,
        triggerAtOutgoingSec: triggerSec,
        handoffOutgoingSec: Number((triggerSec + dur * 0.45).toFixed(3)),
        outgoingEndSec: Number(Math.min(effectiveTrackEnd, triggerSec + dur).toFixed(3)),
        incomingEntrySec: entrySec,
        durationSec: dur,
        handoffProgressRatio: 0.45,
        tempoRatio: 1.0,
        preservePitch: true,
        gainCompensationDb,
        outgoingBassCutDb: capabilities.dynamicEqCrossfade ? -6.0 : 0,
        incomingBassStartDb: 0,
        outgoingHighPassHz: capabilities.dynamicEqCrossfade ? 200 : 20,
        echoOutWetGain: 0,
        echoDelayMs: beatPeriodMs,
        beatAligned: true,
        beatAlignmentConfidence: Math.min(outConf, inConf),
        phraseConfidence: pair.phraseAlignmentScore,
        harmonicConfidence: harmEval.score,
        qualityScore: sc.totalScore,
        estimatedRisk: 0.18,
        bpmA: outgoingAnalysis?.bpm ?? null,
        bpmB: incomingAnalysis?.bpm ?? null,
        keyA: outgoingAnalysis?.key?.camelot ?? null,
        keyB: incomingAnalysis?.key?.camelot ?? null,
        genreHint,
        reason: 'Phrase-aligned fast cut on downbeat'
      });
    }

    // Candidate Strategy 5: Energy-Matched S-Curve Blend (when structure/energy is known even without identical tempo)
    if (hasReliableStructure) {
      const dur = Number(Math.max(1.5, Math.min(maxSafeDur, userTargetDur)).toFixed(2));
      const sc = buildScores(0.08);
      sc.totalScore = Math.max(0.64, sc.totalScore);
      candidatePlans.push({
        id: makePlanId(outgoingTrack.id, incomingTrack.id, 'energy-blend'),
        strategy: 'energy-blend',
        curveShape: 'dj_s_curve',
        scores: sc,
        triggerAtOutgoingSec: triggerSec,
        handoffOutgoingSec: Number((triggerSec + dur * 0.5).toFixed(3)),
        outgoingEndSec: Number(Math.min(effectiveTrackEnd, triggerSec + dur).toFixed(3)),
        incomingEntrySec: entrySec,
        durationSec: dur,
        handoffProgressRatio: 0.5,
        tempoRatio: 1.0,
        preservePitch: true,
        gainCompensationDb,
        outgoingBassCutDb: capabilities.dynamicEqCrossfade ? -6.0 : 0,
        incomingBassStartDb: capabilities.dynamicEqCrossfade ? -6.5 : 0,
        outgoingHighPassHz: capabilities.dynamicEqCrossfade ? 180 : 20,
        echoOutWetGain: 0,
        echoDelayMs: beatPeriodMs,
        beatAligned: pair.exitCue.isDownbeat,
        beatAlignmentConfidence: Math.min(outConf, inConf),
        phraseConfidence: pair.phraseAlignmentScore,
        harmonicConfidence: harmEval.score,
        qualityScore: sc.totalScore,
        estimatedRisk: 0.24,
        bpmA: outgoingAnalysis?.bpm ?? null,
        bpmB: incomingAnalysis?.bpm ?? null,
        keyA: outgoingAnalysis?.key?.camelot ?? null,
        keyB: incomingAnalysis?.key?.camelot ?? null,
        genreHint,
        reason: 'Energy-matched S-curve blend with low-end contour'
      });
    }
  }

  // Always include safe Smooth Crossfade Fallback candidate in pool
  const fbTrigger = Number(Math.max(currentTimeSec + 0.15, Math.min(effectiveTrackEnd - 1.2, bestPairs[0]?.exitCue.timeSec ?? currentTimeSec + 0.25)).toFixed(3));
  const fbDur = Number(Math.max(1.2, Math.min(config.crossfadeFallbackSec || 4.0, effectiveTrackEnd - fbTrigger - 0.2)).toFixed(2));
  candidatePlans.push({
    id: makePlanId(outgoingTrack.id, incomingTrack.id, 'smooth-crossfade'),
    strategy: 'smooth-crossfade',
    curveShape: 'dj_s_curve',
    scores: {
      rhythmCompatibility: tempoEval.rhythmScore,
      phraseCompatibility: 0.45,
      harmonicCompatibility: harmEval.score,
      energyCompatibility: 0.55,
      audioReadiness: 0.85,
      vocalCollisionPenalty: 0,
      excessiveTempoPenalty: 0,
      lowConfidencePenalty: outConf < 0.3 || inConf < 0.3 ? 0.3 : 0,
      contentSkipPenalty: 0,
      totalScore: 0.52
    },
    triggerAtOutgoingSec: fbTrigger,
    handoffOutgoingSec: Number((fbTrigger + fbDur * 0.5).toFixed(3)),
    outgoingEndSec: Number(Math.min(effectiveTrackEnd, fbTrigger + fbDur).toFixed(3)),
    incomingEntrySec: Number((incomingAnalysis?.silenceStartSec ?? 0).toFixed(3)),
    durationSec: fbDur,
    handoffProgressRatio: 0.5,
    tempoRatio: 1.0,
    preservePitch: true,
    gainCompensationDb,
    outgoingBassCutDb: 0,
    incomingBassStartDb: 0,
    outgoingHighPassHz: 20,
    echoOutWetGain: 0,
    echoDelayMs: beatPeriodMs,
    beatAligned: false,
    beatAlignmentConfidence: Math.min(outConf, inConf),
    phraseConfidence: 0.45,
    harmonicConfidence: harmEval.score,
    qualityScore: 0.52,
    estimatedRisk: 0.2,
    bpmA: outgoingAnalysis?.bpm ?? null,
    bpmB: incomingAnalysis?.bpm ?? null,
    keyA: outgoingAnalysis?.key?.camelot ?? null,
    keyB: incomingAnalysis?.key?.camelot ?? null,
    genreHint,
    fallbackReason:
      outgoingAnalysis?.capability === 'metadata_only' || incomingAnalysis?.capability === 'metadata_only'
        ? 'Audio analysis restricted on stream — safe loudness-compensated crossfade'
        : 'Safe fallback crossfade selected',
    reason: 'Smooth loudness-compensated S-curve crossfade'
  });

  // 2. Plan, Verify, Repair & Select highest-scoring verified candidate!
  const verified = LumenTransitionQualityEvaluator.selectBestVerifiedPlan({
    candidates: candidatePlans,
    outgoingAnalysis,
    incomingAnalysis,
    outgoingPcmTail,
    incomingPcmIntro,
    sampleRate
  });

  return verified.plan;
}

export const LumenIntelligentMixPlanner = {
  planAutoMixTransition,
  evaluateTempoCompatibility,
  evaluateHarmonicCompatibility,
  isGaplessAlbumPair
};
