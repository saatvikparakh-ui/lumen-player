import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildLiveWindowAnalysis,
  buildTrackAnalysisFromPcm,
  extractSpectralFeatures,
  estimateBpmAndBeatGrid,
  estimateLiveNextBeatSec,
  estimateMusicalKey,
  mergeOutroAnalysis
} from '../src/services/automix/audioDspAnalyzerLogic.ts';
import {
  evaluateHarmonicCompatibility,
  evaluateTempoCompatibility,
  isGaplessAlbumPair,
  planAutoMixTransition
} from '../src/services/automix/autoMixTransitionPlanner.ts';
import { LumenCuePointEngine } from '../src/services/automix/cuePointEngine.ts';
import { LumenTransitionQualityEvaluator } from '../src/services/automix/transitionQualityEvaluator.ts';
import { interpolateColor } from '../src/services/automix/colorBlend.ts';
import { computeRampedTrackAdvanceSec } from '../src/services/automix/djTransitionWorkletEngine.ts';
import { sanitizeAudioSettings } from '../src/services/audioSettingsStorage.ts';
import type { Track } from '../src/types/music.ts';
import type { AutoMixCapabilities } from '../src/services/automix/autoMixTypes.ts';

const DESKTOP_CAPS: AutoMixCapabilities = {
  platform: 'desktop',
  dualDeckAudio: true,
  scheduledGainAutomation: true,
  dynamicEqCrossfade: true,
  pitchPreservingTempo: true,
  pcmAnalysisSupported: true,
  supportsAutomaticMode: true
};

function makeTrack(id: string, title: string, album = 'Single', trackNumber?: number): Track {
  return {
    id,
    path: '',
    filename: '',
    title,
    artist: 'Test Artist',
    album,
    trackNumber,
    duration: 180,
    hasArtwork: true,
    streamUrl: `/api/stream?id=${id}`,
    addedAt: 1
  };
}

/**
 * Generates deterministic synthetic 4/4 kick + bass groove at exact target BPM.
 */
function synthesizeDrumPulsePcm(bpm: number, durationSec: number, sampleRate = 22050, withLeadingSilenceSec = 0): Float32Array {
  const len = Math.floor(durationSec * sampleRate);
  const out = new Float32Array(len);
  const beatPeriod = 60 / bpm;

  for (let i = 0; i < len; i++) {
    const t = i / sampleRate;
    if (t < withLeadingSilenceSec) {
      out[i] = 0;
      continue;
    }
    const localT = t - withLeadingSilenceSec;
    const beatPos = localT % beatPeriod;
    const beatIdx = Math.floor(localT / beatPeriod);

    // Sub-bass kick transient on every beat (stronger every 4th downbeat)
    const kickEnv = Math.exp(-beatPos * 26);
    const kickFreq = 55 + 90 * Math.exp(-beatPos * 45);
    const downbeatBoost = beatIdx % 4 === 0 ? 1.25 : 0.95;
    let sample = Math.sin(2 * Math.PI * kickFreq * beatPos) * kickEnv * 0.72 * downbeatBoost;

    // Offbeat hi-hat shimmer
    const halfPos = Math.abs(beatPos - beatPeriod * 0.5);
    if (halfPos < 0.04) {
      sample += Math.sin(2 * Math.PI * 5200 * halfPos) * Math.exp(-halfPos * 90) * 0.2;
    }

    out[i] = Math.max(-0.98, Math.min(0.98, sample));
  }
  return out;
}

/**
 * Generates pure tonal triad PCM (e.g., A minor: A3=220, C4=261.63, E4=329.63).
 */
function synthesizeChordPcm(freqs: number[], durationSec = 4, sampleRate = 22050): Float32Array {
  const len = Math.floor(durationSec * sampleRate);
  const out = new Float32Array(len);
  const amp = 0.6 / freqs.length;
  for (let i = 0; i < len; i++) {
    const t = i / sampleRate;
    let s = 0;
    for (const f of freqs) {
      s += Math.sin(2 * Math.PI * f * t) * amp;
    }
    out[i] = s;
  }
  return out;
}

test('DSP Analyzer accurately detects 120 BPM beat grid and downbeats from synthetic PCM', () => {
  const sr = 22050;
  const pcm = synthesizeDrumPulsePcm(120, 16, sr, 0.25);
  const analysis = buildTrackAnalysisFromPcm({
    trackId: 'kick_120',
    pcmMono: pcm,
    sampleRate: sr,
    knownDurationSec: 16,
    capability: 'full_pcm'
  });

  assert.ok(analysis.bpm !== null, 'BPM should be detected');
  assert.ok(Math.abs(analysis.bpm! - 120) <= 1.5, `Expected ~120 BPM, got ${analysis.bpm}`);
  assert.ok(analysis.tempoConfidence >= 0.35, `Expected confident tempo, got ${analysis.tempoConfidence}`);
  assert.ok(analysis.beats.length >= 16, 'Beat grid should contain regular beats');
  assert.ok(analysis.downbeats.length >= 4, 'Downbeat grid should identify bar boundaries');
  assert.ok(analysis.silenceStartSec >= 0.2 && analysis.silenceStartSec <= 0.3, `Leading silence trimmed cleanly (${analysis.silenceStartSec}s)`);

  // Verify beat intervals are tightly ~0.500s (+-30ms)
  const spacing = analysis.beats[3] - analysis.beats[2];
  assert.ok(Math.abs(spacing - 0.5) < 0.035, `Beat spacing expected ~0.5s, got ${spacing}s`);
});

test('DSP Key Estimator recognizes A minor chord chromagram as A minor (8A)', () => {
  const sr = 22050;
  const pcm = synthesizeChordPcm([220, 261.6256, 329.6276, 440], 3, sr);
  const feat = extractSpectralFeatures(pcm, sr, 1024, 512);
  const key = estimateMusicalKey(feat.chromaBins);

  assert.ok(key !== null, 'Key should be estimated');
  assert.ok(
    key!.camelot === '8A' || key!.camelot === '8B',
    `Expected A minor (8A) or relative C major (8B), got ${key!.name} (${key!.camelot})`
  );
});

test('Tempo Compatibility resolves exact, double/half-time, conservative +-3% match, and rejects excessive warps', () => {
  // 120 vs 123 BPM -> 2.5% diff -> eligible for conservative 1.025x match
  const closeMatch = evaluateTempoCompatibility(123, 0.85, 120, 0.85, true, 3.0);
  assert.equal(closeMatch.beatMatchEligible, true);
  assert.ok(Math.abs(closeMatch.ratioBtoA - 1.025) < 0.01);

  // 140 vs 70 BPM (exact half/double-time groove) -> compatible with near-1.0 ratio!
  const halfDouble = evaluateTempoCompatibility(140, 0.88, 70, 0.86, true, 3.0);
  assert.equal(halfDouble.beatMatchEligible, true);
  assert.ok(Math.abs(halfDouble.ratioBtoA - 1.0) < 0.02);

  // 85 vs 142 BPM -> too wide -> do not stretch tempo
  const incompatible = evaluateTempoCompatibility(85, 0.85, 142, 0.85, true, 3.0);
  assert.equal(incompatible.beatMatchEligible, false);
  assert.equal(incompatible.ratioBtoA, 1.0);
});

test('Harmonic Compatibility follows Camelot wheel geometry cleanly', () => {
  const aMin = { root: 9, name: 'A minor', mode: 'minor' as const, camelot: '8A', confidence: 0.9 };
  const cMaj = { root: 0, name: 'C major', mode: 'major' as const, camelot: '8B', confidence: 0.9 };
  const fSharpMin = { root: 6, name: 'F# minor', mode: 'minor' as const, camelot: '11A', confidence: 0.9 };

  assert.equal(evaluateHarmonicCompatibility(aMin, cMaj).score, 1.0);
  assert.equal(evaluateHarmonicCompatibility(aMin, fSharpMin).compatible, false);
});

test('Intelligent Mode chooses bass-swap or beat-blend for aligned electronic grooves', () => {
  const sr = 22050;
  const pcmA = synthesizeDrumPulsePcm(124, 18, sr);
  const pcmB = synthesizeDrumPulsePcm(126, 18, sr);
  const outAnalysis = buildTrackAnalysisFromPcm({
    trackId: 't_out',
    pcmMono: pcmA,
    sampleRate: sr,
    knownDurationSec: 180,
    capability: 'partial_stream'
  });
  const inAnalysis = buildTrackAnalysisFromPcm({
    trackId: 't_in',
    pcmMono: pcmB,
    sampleRate: sr,
    knownDurationSec: 180,
    capability: 'partial_stream'
  });

  const plan = planAutoMixTransition({
    outgoingTrack: makeTrack('t_out', 'Club Track A'),
    incomingTrack: makeTrack('t_in', 'Club Track B'),
    outgoingAnalysis: outAnalysis,
    incomingAnalysis: inAnalysis,
    currentTimeSec: 45,
    outgoingDurationSec: 180,
    mode: 'manual',
    isShuffle: false,
    config: {
      style: 'intelligent',
      beatMatching: true,
      tempoAdjustment: true,
      maxTempoPercent: 3.0,
      crossfadeFallbackSec: 4,
      maxWaitWindowSec: 12
    },
    capabilities: DESKTOP_CAPS,
    outgoingPcmTail: pcmA.subarray(pcmA.length - sr * 10),
    incomingPcmIntro: pcmB.subarray(0, sr * 10),
    sampleRate: sr
  });

  assert.ok(plan.strategy === 'bass-swap' || plan.strategy === 'beat-blend', `Expected DJ blend, got ${plan.strategy}`);
  assert.ok(plan.triggerAtOutgoingSec >= 45 && plan.triggerAtOutgoingSec <= 61);
  assert.ok(plan.handoffOutgoingSec > plan.triggerAtOutgoingSec && plan.handoffOutgoingSec < plan.outgoingEndSec);
  assert.ok(plan.tempoRatio >= 0.968 && plan.tempoRatio <= 1.032);
  assert.equal(plan.preservePitch, true);
  assert.ok(plan.outgoingBassCutDb < 0 && plan.incomingBassStartDb < 0);
});

test('Quiet intro track promotes openingDropSec as entry cue inside CuePointEngine', () => {
  const sr = 22050;
  const pcmB = synthesizeDrumPulsePcm(122, 16, sr, 2.8); // 2.8s silence before groove starts
  const inAnalysis = buildTrackAnalysisFromPcm({
    trackId: 't_quiet_intro',
    pcmMono: pcmB,
    sampleRate: sr,
    knownDurationSec: 180,
    capability: 'partial_stream'
  });

  assert.ok(inAnalysis.silenceStartSec >= 2.2, `Expected silenceStartSec >= 2.2s, got ${inAnalysis.silenceStartSec}`);
  const entryCues = LumenCuePointEngine.extractEntryCandidates(inAnalysis);
  assert.ok(entryCues.length >= 1);
  assert.ok(entryCues[0].timeSec >= 2.0, `Expected non-silent entry cue >= 2.0s, got ${entryCues[0].timeSec}`);
});

test('Intelligent Mode handles vocal collisions via short-echo/phrase-cut and degrades cleanly on metadata-only streams', () => {
  const planRestricted = planAutoMixTransition({
    outgoingTrack: makeTrack('a', 'Song A'),
    incomingTrack: makeTrack('b', 'Song B'),
    outgoingAnalysis: null,
    incomingAnalysis: null,
    currentTimeSec: 30,
    outgoingDurationSec: 180,
    mode: 'manual',
    isShuffle: false,
    config: {
      style: 'intelligent',
      beatMatching: true,
      tempoAdjustment: true,
      maxTempoPercent: 3.0,
      crossfadeFallbackSec: 4
    },
    capabilities: DESKTOP_CAPS
  });
  assert.equal(planRestricted.strategy, 'smooth-crossfade');
  assert.equal(planRestricted.beatAligned, false);
  assert.equal(planRestricted.tempoRatio, 1.0);

  // Heavy vocal overlap triggers short-echo or phrase-cut
  const sr = 22050;
  const vocalClashingOut = buildTrackAnalysisFromPcm({
    trackId: 'va',
    pcmMono: synthesizeDrumPulsePcm(120, 14, sr),
    sampleRate: sr,
    knownDurationSec: 180,
    capability: 'full_pcm'
  });
  vocalClashingOut.vocalRatioOutro = 0.94;
  vocalClashingOut.vocalRegions = [{ startSec: 0, endSec: 180, confidence: 0.92 }];
  vocalClashingOut.candidateExitPoints = vocalClashingOut.candidateExitPoints.map(c => ({ ...c, vocalProb: 0.92 }));
  const vocalClashingIn = buildTrackAnalysisFromPcm({
    trackId: 'vb',
    pcmMono: synthesizeDrumPulsePcm(120, 14, sr),
    sampleRate: sr,
    knownDurationSec: 180,
    capability: 'full_pcm'
  });
  vocalClashingIn.vocalRatioIntro = 0.94;
  vocalClashingIn.vocalRegions = [{ startSec: 0, endSec: 40, confidence: 0.92 }];
  vocalClashingIn.candidateEntryPoints = vocalClashingIn.candidateEntryPoints.map(c => ({ ...c, vocalProb: 0.92 }));

  const planVocal = planAutoMixTransition({
    outgoingTrack: makeTrack('va', 'Vocal A'),
    incomingTrack: makeTrack('vb', 'Vocal B'),
    outgoingAnalysis: vocalClashingOut,
    incomingAnalysis: vocalClashingIn,
    currentTimeSec: 60,
    outgoingDurationSec: 180,
    mode: 'manual',
    isShuffle: false,
    config: {
      style: 'intelligent',
      beatMatching: true,
      tempoAdjustment: true,
      maxTempoPercent: 3.0,
      crossfadeFallbackSec: 4
    },
    capabilities: DESKTOP_CAPS
  });
  assert.ok(
    planVocal.strategy === 'short-echo' || planVocal.strategy === 'phrase-cut',
    `Expected short-echo or phrase-cut for vocal clash, got ${planVocal.strategy}`
  );
  assert.ok(planVocal.durationSec <= 2.4);
});

test('Smooth Mode executes immediate predictability without tempo stretch or bass-swap EQ', () => {
  const sr = 22050;
  const outA = buildTrackAnalysisFromPcm({
    trackId: 's_a',
    pcmMono: synthesizeDrumPulsePcm(124, 14, sr),
    sampleRate: sr,
    knownDurationSec: 180,
    capability: 'partial_stream'
  });
  const inB = buildTrackAnalysisFromPcm({
    trackId: 's_b',
    pcmMono: synthesizeDrumPulsePcm(126, 14, sr),
    sampleRate: sr,
    knownDurationSec: 180,
    capability: 'partial_stream'
  });

  const smoothPlan = planAutoMixTransition({
    outgoingTrack: makeTrack('s_a', 'Smooth A'),
    incomingTrack: makeTrack('s_b', 'Smooth B'),
    outgoingAnalysis: outA,
    incomingAnalysis: inB,
    currentTimeSec: 52,
    outgoingDurationSec: 180,
    mode: 'manual',
    isShuffle: false,
    config: {
      style: 'smooth',
      beatMatching: true,
      tempoAdjustment: true,
      maxTempoPercent: 3.0,
      crossfadeFallbackSec: 4
    },
    capabilities: DESKTOP_CAPS
  });

  assert.equal(smoothPlan.strategy, 'smooth-crossfade');
  assert.equal(smoothPlan.tempoRatio, 1.0);
  assert.equal(smoothPlan.outgoingBassCutDb, 0);
  assert.equal(smoothPlan.incomingBassStartDb, 0);
  assert.equal(smoothPlan.echoOutWetGain, 0);
  assert.ok(smoothPlan.triggerAtOutgoingSec - 52 <= 0.3);
});

test('Gapless same-album preservation defers in Automatic mode while Manual Mix Next stays responsive', () => {
  const t1 = makeTrack('a1', 'Part I', 'Dark Side Of The Moon', 1);
  const t2 = makeTrack('a2', 'Part II', 'Dark Side Of The Moon', 2);
  assert.equal(isGaplessAlbumPair(t1, t2, false), true);
  assert.equal(isGaplessAlbumPair(t1, t2, true), false);

  const autoPlan = planAutoMixTransition({
    outgoingTrack: t1,
    incomingTrack: t2,
    outgoingAnalysis: null,
    incomingAnalysis: null,
    currentTimeSec: 170,
    outgoingDurationSec: 180,
    mode: 'automatic',
    isShuffle: false,
    config: {
      style: 'intelligent',
      beatMatching: true,
      tempoAdjustment: true,
      maxTempoPercent: 3.0,
      crossfadeFallbackSec: 4
    },
    capabilities: DESKTOP_CAPS
  });
  assert.equal(autoPlan.strategy, 'gapless');
});

test('Color interpolation smoothly blends album palettes during transitions', () => {
  const mid = interpolateColor('#000000', '#FFFFFF', 0.5);
  assert.equal(mid, 'rgb(128, 128, 128)');
});

test('Direct beat-grid estimator rejects pure silence honestly and evaluator prevents overlap clipping', () => {
  const sr = 22050;
  const silent = new Float32Array(sr * 6);
  const f = extractSpectralFeatures(silent, sr, 1024, 512);
  const res = estimateBpmAndBeatGrid(f.bassFlux, f.totalFlux, f.hopSec, 6);
  assert.equal(res.bpm, null);
  assert.equal(res.beats.length, 0);

  // Hot-mastered tracks (~0.97 peak each) -> Evaluator must trim gainCompensationDb so overlap peak <= 0.98
  const hotA = synthesizeDrumPulsePcm(124, 14, sr);
  const hotB = synthesizeDrumPulsePcm(124, 14, sr);
  const aHot = buildTrackAnalysisFromPcm({ trackId: 'h1', pcmMono: hotA, sampleRate: sr, knownDurationSec: 180, capability: 'full_pcm' });
  const bHot = buildTrackAnalysisFromPcm({ trackId: 'h2', pcmMono: hotB, sampleRate: sr, knownDurationSec: 180, capability: 'full_pcm' });

  const plan = planAutoMixTransition({
    outgoingTrack: makeTrack('h1', 'Hot A'),
    incomingTrack: makeTrack('h2', 'Hot B'),
    outgoingAnalysis: aHot,
    incomingAnalysis: bHot,
    currentTimeSec: 40,
    outgoingDurationSec: 180,
    mode: 'manual',
    isShuffle: false,
    config: { style: 'intelligent', beatMatching: true, tempoAdjustment: true, maxTempoPercent: 3.0, crossfadeFallbackSec: 4 },
    capabilities: DESKTOP_CAPS,
    outgoingPcmTail: hotA.subarray(0, sr * 8),
    incomingPcmIntro: hotB.subarray(0, sr * 8),
    sampleRate: sr
  });

  const validated = LumenTransitionQualityEvaluator.evaluateCandidate({
    candidate: plan,
    outgoingAnalysis: aHot,
    incomingAnalysis: bHot,
    outgoingPcmTail: hotA.subarray(0, sr * 8),
    incomingPcmIntro: hotB.subarray(0, sr * 8),
    sampleRate: sr
  });
  assert.ok(validated.estimatedPeakLinear <= 0.985, `Expected safe headroom <= 0.985, got ${validated.estimatedPeakLinear}`);
});

test('Equal-power crossfade sum maintains constant power and clamped loudness headroom', () => {
  const steps = 64;
  let maxPowerDeviation = 0;
  for (let i = 0; i < steps; i++) {
    const p = i / (steps - 1);
    const outGain = Math.cos(p * Math.PI * 0.5);
    const inGain = Math.sin(p * Math.PI * 0.5);
    const powerSum = outGain * outGain + inGain * inGain;
    maxPowerDeviation = Math.max(maxPowerDeviation, Math.abs(powerSum - 1.0));
  }
  assert.ok(maxPowerDeviation < 1e-12, `Equal-power deviation ${maxPowerDeviation}`);

  const sr = 22050;
  const quietPcm = synthesizeDrumPulsePcm(124, 14, sr);
  for (let i = 0; i < quietPcm.length; i++) quietPcm[i] *= 0.12;
  const loudPcm = synthesizeDrumPulsePcm(126, 14, sr);
  const quietAnalysis = buildTrackAnalysisFromPcm({
    trackId: 'quiet',
    pcmMono: quietPcm,
    sampleRate: sr,
    knownDurationSec: 180,
    capability: 'full_pcm'
  });
  const loudAnalysis = buildTrackAnalysisFromPcm({
    trackId: 'loud',
    pcmMono: loudPcm,
    sampleRate: sr,
    knownDurationSec: 180,
    capability: 'full_pcm'
  });
  const plan = planAutoMixTransition({
    outgoingTrack: makeTrack('loud', 'Loud'),
    incomingTrack: makeTrack('quiet', 'Quiet'),
    outgoingAnalysis: loudAnalysis,
    incomingAnalysis: quietAnalysis,
    currentTimeSec: 40,
    outgoingDurationSec: 180,
    mode: 'manual',
    isShuffle: false,
    config: {
      style: 'intelligent',
      beatMatching: true,
      tempoAdjustment: true,
      maxTempoPercent: 3.0,
      crossfadeFallbackSec: 4
    },
    capabilities: DESKTOP_CAPS
  });
  assert.ok(plan.gainCompensationDb >= -5 && plan.gainCompensationDb <= 4);
  assert.ok(plan.gainCompensationDb > 0, `Expected positive gain compensation for quieter incoming track, got ${plan.gainCompensationDb}`);
  assert.equal(plan.curveShape, 'equal_power');
});

test('Live window capture anchors beats to real playback offset and projects upcoming exit cues', () => {
  const sr = 11025;
  const liveChunk = synthesizeDrumPulsePcm(122, 12, sr);
  const captureEndPosSec = 76.0;
  const windowStartSec = captureEndPosSec - 12.0; // 64.0s
  const liveAnalysis = buildLiveWindowAnalysis({
    trackId: 'live_track',
    livePcm: liveChunk,
    sampleRate: sr,
    captureEndPosSec,
    knownDurationSec: 200
  });

  assert.equal(liveAnalysis.capability, 'live_realtime');
  assert.ok(liveAnalysis.bpm !== null && Math.abs(liveAnalysis.bpm - 122) <= 2.5, `Expected ~122 BPM, got ${liveAnalysis.bpm}`);
  assert.ok(liveAnalysis.beats.length >= 20, `Expected captured + projected beats, got ${liveAnalysis.beats.length}`);
  assert.ok(liveAnalysis.beats[0] >= windowStartSec - 0.1 && liveAnalysis.beats[0] <= windowStartSec + 1.5);
  assert.ok(liveAnalysis.candidateExitPoints.some((c) => c.timeSec >= captureEndPosSec + 0.5 && c.timeSec <= captureEndPosSec + 22));

  // Verify mergeOutroAnalysis & live next-beat predictor
  const srFull = 22050;
  const introPcm = synthesizeDrumPulsePcm(120, 14, srFull);
  const base = buildTrackAnalysisFromPcm({
    trackId: 'dual1',
    pcmMono: introPcm,
    sampleRate: srFull,
    knownDurationSec: 180,
    capability: 'partial_stream'
  });
  const tailPcm = synthesizeDrumPulsePcm(120, 20, srFull);
  const silenceTail = new Float32Array(srFull * 22);
  silenceTail.set(tailPcm, 0);
  const merged = mergeOutroAnalysis({
    baseAnalysis: base,
    tailPcm: silenceTail,
    sampleRate: srFull,
    outroStartOffsetSec: 156,
    knownDurationSec: 180
  });
  assert.ok(typeof merged.tailAnchorBeatSec === 'number' && merged.tailAnchorBeatSec >= 156);
  assert.ok(merged.silenceEndSec < 177.5);

  const predictedBeat = estimateLiveNextBeatSec({
    livePcm: synthesizeDrumPulsePcm(120, 2.0, srFull),
    sampleRate: srFull,
    captureEndPosSec: 45.2,
    knownBpm: 120,
    minTargetSec: 45.4,
    maxTargetSec: 46.8
  });
  assert.ok(predictedBeat !== null && predictedBeat >= 45.4 && predictedBeat <= 46.8);

  // Audio settings migration test (legacy 'energetic' -> 'intelligent')
  assert.equal(sanitizeAudioSettings({ automixStyle: 'energetic' as any }).automixStyle, 'intelligent');
  assert.equal(sanitizeAudioSettings({ automixStyle: 'smooth' }).automixStyle, 'smooth');
});

test('DJ AudioWorklet dual-deck +-10% tempo ramp & handoff advance math are accurate', () => {
  const tempo = evaluateTempoCompatibility(118, 0.85, 128, 0.85, true, 10.0);
  assert.equal(tempo.beatMatchEligible, true);
  assert.ok(tempo.outgoingTempoTargetRatio > 1.0 && tempo.outgoingTempoTargetRatio <= 1.045);
  assert.ok(tempo.incomingTempoStartRatio < 1.0 && tempo.incomingTempoStartRatio >= 0.90);

  // Over an 8.0s mix starting at 0.95x and relaxing to 1.0x from 62%..100%:
  // hold = 4.96s * 0.95 = 4.712s; ramp = 3.04s * 0.975 = 2.964s; total = 7.676s
  const adv = computeRampedTrackAdvanceSec(8.0, 0.95, 1.0, 0.62);
  assert.ok(Math.abs(adv - 7.676) < 0.002, `Expected ~7.676s advance, got ${adv}`);
});

test('DJ AudioWorklet selects loop-echo-out or bass-swap with dual-deck ramp when supported', () => {
  const sr = 22050;
  const outA = buildTrackAnalysisFromPcm({
    trackId: 'dj_a',
    pcmMono: synthesizeDrumPulsePcm(120, 14, sr),
    sampleRate: sr,
    knownDurationSec: 180,
    capability: 'full_pcm'
  });
  outA.outroLoopStartSec = 172.0;
  outA.outroLoopDurationSec = 4.0;

  const inB = buildTrackAnalysisFromPcm({
    trackId: 'dj_b',
    pcmMono: synthesizeDrumPulsePcm(128, 14, sr),
    sampleRate: sr,
    knownDurationSec: 180,
    capability: 'full_pcm'
  });

  const plan = planAutoMixTransition({
    outgoingTrack: makeTrack('dj_a', 'DJ Track A'),
    incomingTrack: makeTrack('dj_b', 'DJ Track B'),
    outgoingAnalysis: outA,
    incomingAnalysis: inB,
    currentTimeSec: 174.0,
    outgoingDurationSec: 180,
    mode: 'automatic',
    isShuffle: false,
    config: {
      style: 'intelligent',
      beatMatching: true,
      tempoAdjustment: true,
      maxTempoPercent: 10.0,
      crossfadeFallbackSec: 4.5
    },
    capabilities: { ...DESKTOP_CAPS, djWorkletSupported: true }
  });

  assert.ok(
    plan.strategy === 'loop-echo-out' || plan.strategy === 'bass-swap' || plan.strategy === 'beat-blend',
    `Expected DJ beat-synced strategy, got ${plan.strategy}`
  );
  assert.ok(
    typeof plan.outgoingTempoTargetRatio === 'number' && plan.outgoingTempoTargetRatio > 1.0,
    `Expected dual-deck outgoing ramp > 1.0, got ${plan.outgoingTempoTargetRatio}`
  );
  assert.ok(
    typeof plan.incomingTempoStartRatio === 'number' && plan.incomingTempoStartRatio < 1.0,
    `Expected dual-deck incoming start < 1.0, got ${plan.incomingTempoStartRatio}`
  );
});

test('AutoMix honors user-configured 8s mix duration across DJ, Intelligent, and Smooth modes', () => {
  const sr = 22050;
  const outA = buildTrackAnalysisFromPcm({
    trackId: 'dur_a',
    pcmMono: synthesizeDrumPulsePcm(122, 14, sr),
    sampleRate: sr,
    knownDurationSec: 180,
    capability: 'full_pcm'
  });
  const inB = buildTrackAnalysisFromPcm({
    trackId: 'dur_b',
    pcmMono: synthesizeDrumPulsePcm(122, 14, sr),
    sampleRate: sr,
    knownDurationSec: 180,
    capability: 'full_pcm'
  });

  for (const style of ['smooth', 'dj', 'intelligent'] as const) {
    const plan = planAutoMixTransition({
      outgoingTrack: makeTrack('dur_a', 'Track A'),
      incomingTrack: makeTrack('dur_b', 'Track B'),
      outgoingAnalysis: outA,
      incomingAnalysis: inB,
      currentTimeSec: 170.0,
      outgoingDurationSec: 180,
      mode: 'automatic',
      isShuffle: false,
      config: {
        style,
        beatMatching: true,
        tempoAdjustment: true,
        maxTempoPercent: 10.0,
        crossfadeFallbackSec: 8
      },
      capabilities: { ...DESKTOP_CAPS, djWorkletSupported: true }
    });
    assert.ok(
      plan.durationSec >= 7.5 && plan.durationSec <= 8.5,
      `Expected ~8.0s mix duration in ${style} mode, got ${plan.durationSec}s (strategy=${plan.strategy})`
    );
  }
});
