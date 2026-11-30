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

export interface PlannerConfig {
  style: TransitionStyle;
  beatMatching: boolean;
  tempoAdjustment: boolean;
  maxTempoPercent: number; // e.g. 3 -> +-3%
  crossfadeFallbackSec: number;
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
 * Evaluates Camelot wheel harmonic distance (0 = identical/relative, 1 = adjacent fifth/fourth, >1 = distant).
 */
export function evaluateHarmonicCompatibility(
  keyA: KeyEstimate | null | undefined,
  keyB: KeyEstimate | null | undefined
): { score: number; compatible: boolean } {
  if (!keyA || !keyB || keyA.confidence < 0.3 || keyB.confidence < 0.3) {
    return { score: 0.5, compatible: true }; // neutral when confidence is insufficient
  }
  const parse = (cam: string): { num: number; letter: string } | null => {
    const m = cam.match(/^(\d+)([AB])$/i);
    return m ? { num: parseInt(m[1], 10), letter: m[2].toUpperCase() } : null;
  };
  const ca = parse(keyA.camelot);
  const cb = parse(keyB.camelot);
  if (!ca || !cb) return { score: 0.5, compatible: true };

  if (ca.num === cb.num) {
    return { score: 1.0, compatible: true }; // Same key or relative major/minor
  }
  const wheelDist = Math.min((ca.num - cb.num + 12) % 12, (cb.num - ca.num + 12) % 12);
  if (wheelDist === 1 && ca.letter === cb.letter) {
    return { score: 0.9, compatible: true }; // Adjacent Camelot neighbor (+1/-1 fifth/fourth)
  }
  if (wheelDist <= 2) {
    return { score: 0.65, compatible: true };
  }
  return { score: 0.25, compatible: false };
}

/**
 * Resolves BPM compatibility (considering exact, half-time, and double-time matches)
 * and safe pitch-preserving tempo adjustment ratio.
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
  pctDiff: number;
  rhythmScore: number;
  tempoPenalty: number;
  beatMatchEligible: boolean;
} {
  if (!bpmA || !bpmB || confA < 0.32 || confB < 0.32) {
    return {
      ratioBtoA: 1.0,
      pctDiff: 0,
      rhythmScore: 0.3,
      tempoPenalty: 0,
      beatMatchEligible: false
    };
  }

  // Test direct, double-time, and half-time mappings for incoming B -> outgoing A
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
  const maxAllowedPct = Math.max(0, Math.min(5, maxPct));

  // Ideal match <= 1.2%; good within +-maxAllowedPct (3%); usable up to ~7% without tempo warp for short blend
  if (pctDiff <= maxAllowedPct) {
    const desiredRatio = allowTempoAdjust ? bpmA / bestTargetBpm : 1.0;
    const clampedRatio = Math.max(1 - maxAllowedPct / 100, Math.min(1 + maxAllowedPct / 100, desiredRatio));
    const rhythmScore = 1.0 - (pctDiff / Math.max(1, maxAllowedPct)) * 0.18;
    const tempoPenalty = allowTempoAdjust ? (pctDiff / 10) * 0.15 : (pctDiff / 10) * 0.25;
    return {
      ratioBtoA: Number(clampedRatio.toFixed(4)),
      pctDiff: Number(pctDiff.toFixed(2)),
      rhythmScore: Number(rhythmScore.toFixed(3)),
      tempoPenalty: Number(tempoPenalty.toFixed(3)),
      beatMatchEligible: true
    };
  }

  // Larger tempo difference: don't force aggressive tempo stretching!
  const rhythmScore = Math.max(0.1, 0.72 - pctDiff * 0.04);
  const tempoPenalty = Math.min(0.6, (pctDiff - maxAllowedPct) * 0.05);
  return {
    ratioBtoA: 1.0,
    pctDiff: Number(pctDiff.toFixed(2)),
    rhythmScore: Number(rhythmScore.toFixed(3)),
    tempoPenalty: Number(tempoPenalty.toFixed(3)),
    beatMatchEligible: false
  };
}

/**
 * Picks next beat/downbeat boundary inside a target [minSec, maxSec] window.
 */
function findBoundaryInWindow(
  beats: number[],
  downbeats: number[],
  minSec: number,
  maxSec: number
): { timeSec: number; isDownbeat: boolean } | null {
  for (const db of downbeats) {
    if (db >= minSec && db <= maxSec) {
      return { timeSec: db, isDownbeat: true };
    }
  }
  for (const b of beats) {
    if (b >= minSec && b <= maxSec) {
      return { timeSec: b, isDownbeat: false };
    }
  }
  return null;
}

/**
 * Main transition intelligence planner producing concrete scheduling timestamps,
 * strategy, scoring breakdown, tempo adjustment, EQ sweep, and gain compensation.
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
    capabilities
  } = input;

  const totalDur = Math.max(1, outgoingDurationSec || outgoingAnalysis?.durationSec || outgoingTrack.duration || 180);
  const remainingSec = Math.max(0, totalDur - currentTimeSec);

  // Strategy 5: Preserve gapless album flow in continuous Automatic mode when tracks are consecutive album cuts
  if (mode === 'automatic' && isGaplessAlbumPair(outgoingTrack, incomingTrack, isShuffle)) {
    const startSec = Math.max(currentTimeSec, totalDur - 0.15);
    return {
      strategy: 'gapless_album_preserve',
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
        totalScore: 0.95
      },
      triggerAtOutgoingSec: Number(startSec.toFixed(3)),
      outgoingEndSec: Number(totalDur.toFixed(3)),
      incomingEntrySec: 0,
      durationSec: 0.12,
      tempoRatio: 1.0,
      preservePitch: true,
      gainCompensationDb: 0,
      outgoingBassCutDb: 0,
      incomingBassStartDb: 0,
      outgoingHighPassHz: 20,
      beatAligned: false,
      bpmA: outgoingAnalysis?.bpm ?? null,
      bpmB: incomingAnalysis?.bpm ?? null,
      keyA: outgoingAnalysis?.key?.camelot ?? null,
      keyB: incomingAnalysis?.key?.camelot ?? null,
      reason: 'Consecutive tracks from the same album — preserving gapless album flow.'
    };
  }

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

  const vocalOutro = outgoingAnalysis?.vocalRatioOutro ?? 0.35;
  const vocalIntro = incomingAnalysis?.vocalRatioIntro ?? 0.35;
  const vocalCollisionRisk = Math.min(1, vocalOutro * vocalIntro * 2.2);

  const energyOut = outgoingAnalysis?.energyOutro ?? 0.55;
  const energyIn = incomingAnalysis?.energyIntro ?? 0.55;
  const energyCompatibility = Math.max(0.2, 1 - Math.abs(energyOut - energyIn));

  const phraseCompatibility =
    outgoingAnalysis?.phrases?.length && incomingAnalysis?.phrases?.length ? 0.85 : 0.55;
  const audioReadiness = capabilities.dualDeckAudio && capabilities.scheduledGainAutomation ? 1.0 : 0.65;
  const lowConfidencePenalty = outConf < 0.3 || inConf < 0.3 ? 0.32 : 0;

  const totalScore = Number(
    Math.max(
      0,
      Math.min(
        1,
        (tempoEval.rhythmScore * 0.32 +
          phraseCompatibility * 0.2 +
          harmEval.score * 0.16 +
          energyCompatibility * 0.16 +
          audioReadiness * 0.16 -
          vocalCollisionRisk * 0.26 -
          tempoEval.tempoPenalty * 0.2 -
          lowConfidencePenalty * 0.35)
      )
    ).toFixed(3)
  );

  const scores: TransitionScoreBreakdown = {
    rhythmCompatibility: tempoEval.rhythmScore,
    phraseCompatibility,
    harmonicCompatibility: harmEval.score,
    energyCompatibility: Number(energyCompatibility.toFixed(3)),
    audioReadiness,
    vocalCollisionPenalty: Number(vocalCollisionRisk.toFixed(3)),
    excessiveTempoPenalty: tempoEval.tempoPenalty,
    lowConfidencePenalty,
    totalScore
  };

  // Select Strategy 1..4 based on capabilities, analysis confidence, tempo & vocal compatibility
  let strategy: MixStrategy;
  const canBeatMatch =
    config.beatMatching &&
    tempoEval.beatMatchEligible &&
    outConf >= 0.38 &&
    inConf >= 0.38 &&
    (outgoingAnalysis?.beats?.length ?? 0) >= 4 &&
    (incomingAnalysis?.beats?.length ?? 0) >= 4;

  if (canBeatMatch && vocalCollisionRisk < 0.65) {
    strategy = 'beat_matched_blend';
  } else if (phraseCompatibility >= 0.75 && vocalCollisionRisk < 0.6 && totalScore >= 0.45) {
    strategy = 'phrase_aware_crossfade';
  } else if (vocalCollisionRisk >= 0.58 || (!tempoEval.beatMatchEligible && tempoEval.pctDiff > 12)) {
    strategy = 'short_clean_transition';
  } else {
    strategy = 'equal_power_crossfade';
  }

  // Choose transition duration T & curve envelope adapted to strategy, Spotify/Apple Music phrasing, and remaining time
  let baseDuration = Math.max(1.8, Math.min(11, config.crossfadeFallbackSec || 4.8));
  let curveShape: 'dj_s_curve' | 'equal_power' | 'short_clean' = 'equal_power';
  if (strategy === 'beat_matched_blend') {
    curveShape = 'equal_power';
    baseDuration =
      config.style === 'energetic'
        ? mode === 'manual' ? 4.2 : 6.0
        : config.style === 'smooth'
          ? mode === 'manual' ? 6.8 : 9.6
          : mode === 'manual' ? 5.6 : 8.0;
  } else if (strategy === 'phrase_aware_crossfade') {
    curveShape = 'dj_s_curve';
    baseDuration = config.style === 'smooth'
      ? mode === 'manual' ? 5.4 : 7.5
      : mode === 'manual' ? 4.2 : 6.4;
  } else if (strategy === 'equal_power_crossfade') {
    curveShape = 'dj_s_curve';
    baseDuration = mode === 'manual' ? 3.2 : Math.max(3.4, Math.min(6.0, config.crossfadeFallbackSec || 4.5));
  } else if (strategy === 'short_clean_transition') {
    curveShape = 'short_clean';
    baseDuration = 1.8;
  }

  // Respect track remaining length & detected trailing silence bounds cleanly
  const effectiveTrackEnd = outgoingAnalysis?.silenceEndSec && outgoingAnalysis.silenceEndSec > totalDur * 0.65
    ? Math.min(totalDur, outgoingAnalysis.silenceEndSec)
    : totalDur;
  const effectiveRemaining = Math.max(0.8, effectiveTrackEnd - currentTimeSec);
  const maxSafeDur = Math.max(0.8, effectiveRemaining - (mode === 'manual' ? 0.45 : 0.3));
  const durationSec = Number(Math.max(0.8, Math.min(baseDuration, maxSafeDur)).toFixed(2));

  // Determine outgoing start timestamp
  let triggerAtOutgoingSec = currentTimeSec + 0.15;
  let beatAligned = false;

  if (mode === 'manual') {
    // Manual Mix Next: lock onto nearest upcoming downbeat/beat inside a crisp 0.25s..2.8s window
    const leadMin = currentTimeSec + 0.25;
    const leadMax = Math.min(effectiveTrackEnd - durationSec - 0.12, currentTimeSec + 2.8);
    if (strategy === 'beat_matched_blend' && outgoingAnalysis && leadMax > leadMin) {
      const hit = findBoundaryInWindow(outgoingAnalysis.beats, outgoingAnalysis.downbeats, leadMin, leadMax);
      if (hit) {
        triggerAtOutgoingSec = hit.timeSec;
        beatAligned = true;
      } else {
        triggerAtOutgoingSec = Math.min(leadMax, currentTimeSec + 0.3);
      }
    } else {
      triggerAtOutgoingSec = Math.min(effectiveTrackEnd - durationSec, currentTimeSec + 0.22);
    }
  } else {
    // Automatic AutoMix: trigger cleanly at the natural outro phrase boundary (not clipped silence)
    const idealStart = Math.max(
      currentTimeSec + 0.25,
      Math.min(effectiveTrackEnd - durationSec - 0.4, outgoingAnalysis?.outroStartSec || effectiveTrackEnd - durationSec - 1.2)
    );
    if (strategy === 'beat_matched_blend' && outgoingAnalysis) {
      const hit = findBoundaryInWindow(outgoingAnalysis.beats, outgoingAnalysis.downbeats, idealStart - 4, effectiveTrackEnd - durationSec - 0.2);
      if (hit) {
        triggerAtOutgoingSec = hit.timeSec;
        beatAligned = true;
      } else {
        triggerAtOutgoingSec = effectiveTrackEnd - durationSec - 0.25;
      }
    } else {
      triggerAtOutgoingSec = Math.max(currentTimeSec + 0.2, effectiveTrackEnd - durationSec - 0.3);
    }
  }

  triggerAtOutgoingSec = Number(Math.max(currentTimeSec + 0.05, Math.min(effectiveTrackEnd - 0.45, triggerAtOutgoingSec)).toFixed(3));
  const outgoingEndSec = Number(Math.min(effectiveTrackEnd, triggerAtOutgoingSec + durationSec).toFixed(3));

  // Incoming entry point: trim dead air and skip quiet ambient intros onto the opening rhythmic drop when beat-matching
  let incomingEntrySec = incomingAnalysis?.silenceStartSec ?? 0;
  if (strategy === 'beat_matched_blend') {
    if (
      (config.style === 'energetic' || mode === 'manual') &&
      typeof incomingAnalysis?.openingDropSec === 'number' &&
      incomingAnalysis.openingDropSec >= incomingEntrySec &&
      incomingAnalysis.openingDropSec <= 10.5
    ) {
      incomingEntrySec = incomingAnalysis.openingDropSec;
    } else if (incomingAnalysis?.downbeats?.length) {
      const firstDownbeat = incomingAnalysis.downbeats[0];
      if (firstDownbeat >= incomingEntrySec && firstDownbeat <= 12) {
        incomingEntrySec = firstDownbeat;
      }
    }
  } else if (vocalCollisionRisk >= 0.55 && incomingAnalysis?.introEndSec && incomingAnalysis.introEndSec < 12) {
    incomingEntrySec = Math.max(incomingEntrySec, incomingAnalysis.silenceStartSec ?? 0);
  }
  incomingEntrySec = Number(Math.max(0, incomingEntrySec).toFixed(3));

  // Loudness compensation clamped conservatively (-5dB .. +4dB) to prevent volume jumps
  const outLufs = outgoingAnalysis?.loudnessLufs ?? -14;
  const inLufs = incomingAnalysis?.loudnessLufs ?? -14;
  const gainCompensationDb = Number(Math.max(-5, Math.min(4, outLufs - inLufs)).toFixed(2));

  // Dynamic bass-swap & high-pass sweeps for transparent low-end transitions without double-kick mud
  const useEqSwap = capabilities.dynamicEqCrossfade && (strategy === 'beat_matched_blend' || strategy === 'phrase_aware_crossfade');
  const outgoingBassCutDb = useEqSwap ? -9.5 : 0;
  const incomingBassStartDb = useEqSwap ? -10.5 : 0;
  const outgoingHighPassHz = useEqSwap ? (strategy === 'beat_matched_blend' ? 280 : 190) : 20;

  const reasonParts: string[] = [];
  if (strategy === 'beat_matched_blend') {
    reasonParts.push(
      tempoEval.pctDiff <= 0.3
        ? `Beat-matched (${outgoingAnalysis?.bpm} BPM)`
        : `Beat-matched (${outgoingAnalysis?.bpm} → ${incomingAnalysis?.bpm} BPM${tempoEval.ratioBtoA !== 1 ? `, ${((tempoEval.ratioBtoA - 1) * 100).toFixed(1)}% tempo match` : ''})`
    );
    if (beatAligned) reasonParts.push('downbeat locked');
    if (harmEval.score >= 0.9 && outgoingAnalysis?.key && incomingAnalysis?.key) {
      reasonParts.push(`${outgoingAnalysis.key.camelot}→${incomingAnalysis.key.camelot} harmonic`);
    }
    if (useEqSwap) reasonParts.push('bass-swap + HPF sweep');
  } else if (strategy === 'phrase_aware_crossfade') {
    reasonParts.push('Phrase-aligned S-curve blend with dynamic EQ');
  } else if (strategy === 'short_clean_transition') {
    reasonParts.push(
      vocalCollisionRisk >= 0.58
        ? 'Short clean overlap to avoid vocal collision'
        : 'Short clean transition for contrasting tempos'
    );
  } else {
    reasonParts.push('Smooth loudness-compensated S-curve crossfade');
  }

  return {
    strategy,
    curveShape,
    scores,
    triggerAtOutgoingSec,
    outgoingEndSec,
    incomingEntrySec,
    durationSec,
    tempoRatio: strategy === 'beat_matched_blend' ? tempoEval.ratioBtoA : 1.0,
    preservePitch: true,
    gainCompensationDb,
    outgoingBassCutDb,
    incomingBassStartDb,
    outgoingHighPassHz,
    beatAligned,
    bpmA: outgoingAnalysis?.bpm ?? null,
    bpmB: incomingAnalysis?.bpm ?? null,
    keyA: outgoingAnalysis?.key?.camelot ?? null,
    keyB: incomingAnalysis?.key?.camelot ?? null,
    reason: reasonParts.join(' • ')
  };
}
