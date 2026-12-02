import type { AutoMixPlan, TrackAnalysis } from './autoMixTypes';

export interface PlanValidationResult {
  approved: boolean;
  issues: string[];
  estimatedPeakLinear: number;
  adjustedPlan: AutoMixPlan;
}

/**
 * Verifies every generated candidate TransitionPlan for loudness clipping, vocal collision,
 * excessive tempo warp, unintended gaps, or low-confidence aggressiveness, and repairs or
 * degrades safely before playback schedules anything.
 */
export class LumenTransitionQualityEvaluator {
  static evaluateCandidate(params: {
    candidate: AutoMixPlan;
    outgoingAnalysis: TrackAnalysis | null;
    incomingAnalysis: TrackAnalysis | null;
    outgoingPcmTail?: Float32Array;
    incomingPcmIntro?: Float32Array;
    sampleRate?: number;
  }): PlanValidationResult {
    const { candidate, outgoingAnalysis, incomingAnalysis, outgoingPcmTail, incomingPcmIntro, sampleRate = 22050 } = params;
    const issues: string[] = [];
    const repaired: AutoMixPlan = { ...candidate };

    // 1. Clamp tempo stretch inside pitch-preserving guard (+-11.5% for DJ Worklet/Sonic dual-ramp, +-3.5% for plain HTML5)
    const hasDualRampEngine =
      typeof repaired.outgoingTempoTargetRatio === 'number' ||
      typeof repaired.incomingTempoStartRatio === 'number';
    const maxSafeTempoDelta = hasDualRampEngine ? 0.115 : 0.035;
    if (Math.abs(repaired.tempoRatio - 1.0) > maxSafeTempoDelta) {
      issues.push(`Tempo adjustment exceeded ${(maxSafeTempoDelta * 100).toFixed(1)}% pitch-preserving limit`);
      repaired.tempoRatio = 1.0;
      repaired.outgoingTempoTargetRatio = 1.0;
      repaired.incomingTempoStartRatio = 1.0;
      if (repaired.strategy === 'beat-blend' || repaired.strategy === 'bass-swap' || repaired.strategy === 'loop-echo-out') {
        repaired.strategy = 'phrase-cut';
        repaired.durationSec = Math.min(2.0, repaired.durationSec);
        repaired.fallbackReason = 'Excessive tempo stretch avoided cleanly';
      }
    }

    // 2. Reject overly long vocal-clash overlaps
    if (repaired.scores.vocalCollisionPenalty > 0.58 && repaired.durationSec > 3.0) {
      issues.push('Sustained vocal collision detected over long blend');
      repaired.strategy = repaired.phraseConfidence >= 0.55 ? 'short-echo' : 'phrase-cut';
      repaired.durationSec = 1.8;
      repaired.outgoingHighPassHz = 280;
      repaired.echoOutWetGain = repaired.strategy === 'short-echo' ? 0.22 : 0;
      repaired.curveShape = 'short_clean';
      repaired.fallbackReason = 'Shortened mix to avoid clashing lead vocals';
    }

    // 3. Reject beat-matched strategies when rhythm confidence cannot support tight beat locking
    if (
      (repaired.strategy === 'beat-blend' || repaired.strategy === 'bass-swap') &&
      repaired.beatAlignmentConfidence < 0.34
    ) {
      issues.push('Beat confidence below threshold for rhythm synchronization');
      repaired.strategy = repaired.phraseConfidence >= 0.55 ? 'energy-blend' : 'smooth-crossfade';
      repaired.tempoRatio = 1.0;
      repaired.outgoingBassCutDb = repaired.strategy === 'energy-blend' ? -5.0 : 0;
      repaired.incomingBassStartDb = repaired.strategy === 'energy-blend' ? -6.0 : 0;
      repaired.beatAligned = false;
      repaired.fallbackReason = 'Low tempo confidence — switched to smooth contour blend';
    }

    // 4. Estimate true combined peak across the overlap (in-memory DSP verification when buffers exist)
    const trimLinear = Math.min(1.12, Math.max(0.56, Math.pow(10, repaired.gainCompensationDb / 20)));
    const outPeak = outgoingAnalysis?.peakLinear ?? 0.9;
    const inPeak = incomingAnalysis?.peakLinear ?? 0.9;
    let estimatedPeakLinear = Number(
      Math.max(outPeak, inPeak * trimLinear, 0.72 * outPeak + 0.72 * inPeak * trimLinear).toFixed(3)
    );

    if (outgoingPcmTail && incomingPcmIntro && outgoingPcmTail.length > 2048 && incomingPcmIntro.length > 2048) {
      const len = Math.min(
        outgoingPcmTail.length,
        incomingPcmIntro.length,
        Math.round(repaired.durationSec * sampleRate)
      );
      let measuredPeak = 0;
      let silenceRun = 0;
      let maxSilenceRun = 0;
      for (let i = 0; i < len; i++) {
        const u = i / Math.max(1, len - 1);
        const theta = repaired.curveShape === 'dj_s_curve'
          ? 0.5 * (1 - Math.cos(u * Math.PI)) * Math.PI * 0.5
          : u * Math.PI * 0.5;
        const s = outgoingPcmTail[i] * Math.cos(theta) + incomingPcmIntro[i] * Math.sin(theta) * trimLinear;
        const abs = Math.abs(s);
        if (abs > measuredPeak) measuredPeak = abs;
        if (abs < 0.004) {
          silenceRun++;
          if (silenceRun > maxSilenceRun) maxSilenceRun = silenceRun;
        } else {
          silenceRun = 0;
        }
      }
      estimatedPeakLinear = Number(measuredPeak.toFixed(3));
      if (maxSilenceRun > sampleRate * 0.45) {
        issues.push('Unintended silence gap detected in overlap preview');
        repaired.incomingEntrySec = Math.max(repaired.incomingEntrySec, incomingAnalysis?.silenceStartSec ?? 0);
      }
    }

    // Pull gain trim slightly down if combined peak approaches 0 dBFS clipping (> 0.98 linear)
    if (estimatedPeakLinear > 0.98) {
      issues.push(`Peak headroom protection engaged (${estimatedPeakLinear})`);
      repaired.gainCompensationDb = Number(Math.max(-5, repaired.gainCompensationDb - 1.5).toFixed(2));
      estimatedPeakLinear = Number((estimatedPeakLinear * 0.84).toFixed(3));
    }

    const qualityPenalty = issues.length * 0.12;
    repaired.qualityScore = Number(Math.max(0.15, Math.min(1, candidate.qualityScore - qualityPenalty)).toFixed(3));
    repaired.estimatedRisk = Number(Math.min(1, candidate.estimatedRisk + qualityPenalty).toFixed(3));
    repaired.outgoingEndSec = Number((repaired.triggerAtOutgoingSec + repaired.durationSec).toFixed(3));
    repaired.handoffOutgoingSec = Number(
      (repaired.triggerAtOutgoingSec + repaired.durationSec * repaired.handoffProgressRatio).toFixed(3)
    );

    return {
      approved: issues.length <= 1 && repaired.qualityScore >= 0.42,
      issues,
      estimatedPeakLinear,
      adjustedPlan: repaired
    };
  }

  /**
   * Generates, evaluates, repairs, and picks the highest-scoring feasible TransitionPlan.
   */
  static selectBestVerifiedPlan(params: {
    candidates: AutoMixPlan[];
    outgoingAnalysis: TrackAnalysis | null;
    incomingAnalysis: TrackAnalysis | null;
    outgoingPcmTail?: Float32Array;
    incomingPcmIntro?: Float32Array;
    sampleRate?: number;
  }): { plan: AutoMixPlan; estimatedPeakLinear: number } {
    const validations = params.candidates.map((c) =>
      LumenTransitionQualityEvaluator.evaluateCandidate({
        candidate: c,
        outgoingAnalysis: params.outgoingAnalysis,
        incomingAnalysis: params.incomingAnalysis,
        outgoingPcmTail: params.outgoingPcmTail,
        incomingPcmIntro: params.incomingPcmIntro,
        sampleRate: params.sampleRate
      })
    );

    validations.sort((a, b) => {
      if (a.approved !== b.approved) return a.approved ? -1 : 1;
      return b.adjustedPlan.qualityScore - a.adjustedPlan.qualityScore;
    });

    const winner = validations[0];
    return {
      plan: winner.adjustedPlan,
      estimatedPeakLinear: winner.estimatedPeakLinear
    };
  }
}
