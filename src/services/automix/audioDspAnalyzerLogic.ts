import type { KeyEstimate, PhraseBoundary, TrackAnalysis, AnalysisCapability } from './autoMixTypes';

export const AUTOMIX_ANALYSIS_VERSION = 2;

const NOTE_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
// Krumhansl-Schmuckler tonal hierarchy templates (rotated cleanly for each root)
const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

// Camelot wheel codes indexed by root (0=C .. 11=B)
const MAJOR_CAMELOT = ['8B', '3B', '10B', '5B', '12B', '7B', '2B', '9B', '4B', '11B', '6B', '1B'];
const MINOR_CAMELOT = ['5A', '12A', '7A', '2A', '9A', '4A', '11A', '6A', '1A', '8A', '3A', '10A'];

/**
 * In-place radix-2 Cooley-Tukey FFT on real/imag arrays of power-of-two length N.
 */
export function fftRadix2(real: Float32Array, imag: Float32Array): void {
  const n = real.length;
  let j = 0;
  for (let i = 0; i < n; i++) {
    if (i < j) {
      const tr = real[i];
      real[i] = real[j];
      real[j] = tr;
      const ti = imag[i];
      imag[i] = imag[j];
      imag[j] = ti;
    }
    let m = n >> 1;
    while (m >= 1 && j >= m) {
      j -= m;
      m >>= 1;
    }
    j += m;
  }

  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const theta = (-2 * Math.PI) / size;
    const wTempR = Math.cos(theta);
    const wTempI = Math.sin(theta);

    for (let start = 0; start < n; start += size) {
      let wr = 1;
      let wi = 0;
      for (let k = 0; k < half; k++) {
        const evenIdx = start + k;
        const oddIdx = evenIdx + half;
        const tr = wr * real[oddIdx] - wi * imag[oddIdx];
        const ti = wr * imag[oddIdx] + wi * real[oddIdx];

        real[oddIdx] = real[evenIdx] - tr;
        imag[oddIdx] = imag[evenIdx] - ti;
        real[evenIdx] += tr;
        imag[evenIdx] += ti;

        const nextWr = wr * wTempR - wi * wTempI;
        wi = wr * wTempI + wi * wTempR;
        wr = nextWr;
      }
    }
  }
}

export interface SpectralFrameSummary {
  hopSec: number;
  bassFlux: Float32Array;
  totalFlux: Float32Array;
  rmsEnvelope: Float32Array;
  vocalLikelihood: Float32Array;
  chromaBins: Float32Array; // accumulated 12-pitch energy
}

/**
 * Computes Hann-windowed spectral flux (sub-bass & fullband), RMS envelope,
 * vocal-band prominence ratio, and chromagram directly from mono PCM samples.
 */
export function extractSpectralFeatures(
  pcmMono: Float32Array,
  sampleRate: number,
  fftSize = 1024,
  hopSize = 512
): SpectralFrameSummary {
  const hopSec = hopSize / Math.max(8000, sampleRate);
  if (pcmMono.length < fftSize) {
    return {
      hopSec,
      bassFlux: new Float32Array(0),
      totalFlux: new Float32Array(0),
      rmsEnvelope: new Float32Array(0),
      vocalLikelihood: new Float32Array(0),
      chromaBins: new Float32Array(12)
    };
  }

  const numFrames = Math.floor((pcmMono.length - fftSize) / hopSize) + 1;
  const bassFlux = new Float32Array(numFrames);
  const totalFlux = new Float32Array(numFrames);
  const rmsEnvelope = new Float32Array(numFrames);
  const vocalLikelihood = new Float32Array(numFrames);
  const chromaBins = new Float32Array(12);

  const hann = new Float32Array(fftSize);
  for (let i = 0; i < fftSize; i++) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (fftSize - 1)));
  }

  const real = new Float32Array(fftSize);
  const imag = new Float32Array(fftSize);
  const halfBins = fftSize >> 1;
  const prevMag = new Float32Array(halfBins);
  const binHz = sampleRate / fftSize;

  // Precompute bin->pitch class map for harmonic range 65Hz..2200Hz
  const binPitchClass = new Int8Array(halfBins).fill(-1);
  for (let b = 1; b < halfBins; b++) {
    const hz = b * binHz;
    if (hz >= 65 && hz <= 2200) {
      const midi = Math.round(69 + 12 * Math.log2(hz / 440));
      binPitchClass[b] = ((midi % 12) + 12) % 12;
    }
  }

  for (let f = 0; f < numFrames; f++) {
    const offset = f * hopSize;
    let sqSum = 0;
    for (let i = 0; i < fftSize; i++) {
      const s = pcmMono[offset + i];
      sqSum += s * s;
      real[i] = s * hann[i];
      imag[i] = 0;
    }
    rmsEnvelope[f] = Math.sqrt(sqSum / fftSize);

    fftRadix2(real, imag);

    let frameBassFlux = 0;
    let frameTotalFlux = 0;
    let vocalBandEnergy = 0;
    let outerBandEnergy = 0;
    let spectralGeoSum = 0;
    let spectralArithSum = 0;
    let vocalBinCount = 0;

    for (let b = 1; b < halfBins; b++) {
      const mag = Math.hypot(real[b], imag[b]);
      const compressed = Math.log1p(mag * 4.0);
      const diff = compressed - prevMag[b];
      prevMag[b] = compressed;

      const hz = b * binHz;
      if (diff > 0) {
        frameTotalFlux += diff;
        if (hz <= 190) {
          frameBassFlux += diff * 1.4;
        }
      }

      if (hz >= 300 && hz <= 3400) {
        vocalBandEnergy += mag * mag;
        const epsMag = Math.max(1e-7, mag);
        spectralGeoSum += Math.log(epsMag);
        spectralArithSum += epsMag;
        vocalBinCount++;
      } else {
        outerBandEnergy += mag * mag;
      }

      const pc = binPitchClass[b];
      if (pc >= 0) {
        chromaBins[pc] += mag;
      }
    }

    bassFlux[f] = frameBassFlux;
    totalFlux[f] = frameTotalFlux;

    // Harmonic vocal likelihood: concentrated 300..3400Hz energy with non-noise-like spectral peaks
    const bandRatio = vocalBandEnergy / Math.max(1e-8, vocalBandEnergy + outerBandEnergy);
    const flatness = vocalBinCount > 0 && spectralArithSum > 0
      ? Math.exp(spectralGeoSum / vocalBinCount) / (spectralArithSum / vocalBinCount)
      : 1;
    const tonality = Math.max(0, Math.min(1, 1 - flatness * 1.35));
    vocalLikelihood[f] = rmsEnvelope[f] > 0.015 ? Math.min(1, bandRatio * 1.35 * tonality) : 0;
  }

  return {
    hopSec,
    bassFlux,
    totalFlux,
    rmsEnvelope,
    vocalLikelihood,
    chromaBins
  };
}

/**
 * Comb-weighted autocorrelation tempo estimation + DP beat tracker + 4/4 downbeat detection.
 */
export function estimateBpmAndBeatGrid(
  bassFlux: Float32Array,
  totalFlux: Float32Array,
  hopSec: number,
  durationSec: number,
  offsetSec = 0
): { bpm: number | null; confidence: number; beats: number[]; downbeats: number[] } {
  const n = totalFlux.length;
  if (n < Math.round(4.0 / hopSec)) {
    return { bpm: null, confidence: 0, beats: [], downbeats: [] };
  }

  // Combine low-end kick flux (60%) and fullband onset flux (40%), subtract local median floor
  const onset = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    onset[i] = bassFlux[i] * 0.6 + totalFlux[i] * 0.4;
  }
  const smoothedOnset = new Float32Array(n);
  let meanOnset = 0;
  for (let i = 0; i < n; i++) {
    const a = i > 0 ? onset[i - 1] : onset[i];
    const c = i + 1 < n ? onset[i + 1] : onset[i];
    smoothedOnset[i] = Math.max(0, (a + onset[i] * 2 + c) * 0.25);
    meanOnset += smoothedOnset[i];
  }
  meanOnset /= n;
  if (meanOnset < 1e-4) {
    return { bpm: null, confidence: 0, beats: [], downbeats: [] };
  }

  // Normalized autocorrelation over candidate BPM range [65 .. 185]
  const minBpm = 65;
  const maxBpm = 185;
  const scores: Array<{ bpm: number; score: number }> = [];

  // Precompute variance for correlation normalization
  let energy = 0;
  for (let i = 0; i < n; i++) {
    const d = smoothedOnset[i] - meanOnset;
    energy += d * d;
  }
  if (energy < 1e-6) {
    return { bpm: null, confidence: 0, beats: [], downbeats: [] };
  }

  for (let bpm = minBpm; bpm <= maxBpm; bpm += 0.5) {
    const periodFrames = 60 / (bpm * hopSec);
    const lag1 = Math.round(periodFrames);
    const lag2 = Math.round(periodFrames * 2);
    if (lag1 <= 1 || lag1 >= n - 2) continue;

    let sum1 = 0;
    let sum2 = 0;
    for (let i = 0; i < n - lag1; i++) {
      sum1 += (smoothedOnset[i] - meanOnset) * (smoothedOnset[i + lag1] - meanOnset);
    }
    if (lag2 < n - 2) {
      for (let i = 0; i < n - lag2; i++) {
        sum2 += (smoothedOnset[i] - meanOnset) * (smoothedOnset[i + lag2] - meanOnset);
      }
    }

    // Perceptual tempo prior centered gently around ~116 BPM to resolve half/double octave ambiguity
    const octavePrior = Math.exp(-0.5 * Math.pow((Math.log2(bpm / 118)) / 0.52, 2));
    const corr = (sum1 / energy) * 0.72 + (sum2 / energy) * 0.28;
    scores.push({ bpm, score: corr * (0.78 + 0.22 * octavePrior) });
  }

  if (scores.length === 0) {
    return { bpm: null, confidence: 0, beats: [], downbeats: [] };
  }

  scores.sort((a, b) => b.score - a.score);
  let best = scores[0];

  // Octave ambiguity check: if double-time (~2x) or half-time (~0.5x) has near-equal raw correlation
  // and pulls closer to canonical dance/pop/rock pocket (82..152 BPM), prefer it cleanly.
  const doubleCand = scores.find((s) => Math.abs(s.bpm - best.bpm * 2) <= 2.0);
  const halfCand = scores.find((s) => Math.abs(s.bpm - best.bpm * 0.5) <= 1.5);
  if (best.bpm < 80 && doubleCand && doubleCand.score > best.score * 0.78) {
    best = doubleCand;
  } else if (best.bpm > 158 && halfCand && halfCand.score > best.score * 0.78) {
    best = halfCand;
  }

  const confidence = Math.max(0, Math.min(1, best.score * 1.45));
  if (confidence < 0.16) {
    return { bpm: null, confidence, beats: [], downbeats: [] };
  }

  const periodSec = 60 / best.bpm;
  const periodFrames = periodSec / hopSec;

  // Phase locking: find optimal first-beat phase phi in [0, periodFrames)
  let bestPhase = 0;
  let bestPhaseEnergy = -1;
  const maxPhaseSteps = Math.max(4, Math.ceil(periodFrames));
  for (let ph = 0; ph < maxPhaseSteps; ph++) {
    let acc = 0;
    let hits = 0;
    for (let pos = ph; pos < n; pos += periodFrames) {
      const idx = Math.round(pos);
      if (idx >= 0 && idx < n) {
        acc += smoothedOnset[idx];
        hits++;
      }
    }
    const avgHit = hits > 0 ? acc / hits : 0;
    if (avgHit > bestPhaseEnergy) {
      bestPhaseEnergy = avgHit;
      bestPhase = ph;
    }
  }

  // Generate beat timestamps cleanly across analyzed window starting at offsetSec
  const beats: number[] = [];
  const windowSpanSec = durationSec > 0 ? Math.min(durationSec, Math.max(n * hopSec, 12)) : Math.max(n * hopSec, 12);
  const analyzedSpanEnd = offsetSec + windowSpanSec;
  const firstBeatSec = offsetSec + bestPhase * hopSec;

  // Snap each beat up to +-20ms toward local onset peak in the analyzed region
  for (let bTime = firstBeatSec; bTime <= analyzedSpanEnd; bTime += periodSec) {
    const localIdx = Math.round((bTime - offsetSec) / hopSec);
    let snappedTime = bTime;
    if (localIdx >= 1 && localIdx < n - 1) {
      let bestI = localIdx;
      for (let d = -2; d <= 2; d++) {
        const cand = localIdx + d;
        if (cand >= 0 && cand < n && smoothedOnset[cand] > smoothedOnset[bestI]) {
          bestI = cand;
        }
      }
      snappedTime = offsetSec + bestI * hopSec;
    }
    beats.push(Number(snappedTime.toFixed(3)));
  }

  // Estimate downbeats (every 4 beats): pick offset 0..3 maximizing bass onset energy
  const downbeats: number[] = [];
  if (beats.length >= 4) {
    let bestOffset = 0;
    let bestDownScore = -1;
    for (let off = 0; off < 4; off++) {
      let sum = 0;
      let cnt = 0;
      for (let idx = off; idx < beats.length; idx += 4) {
        const frameIdx = Math.round((beats[idx] - offsetSec) / hopSec);
        if (frameIdx >= 0 && frameIdx < bassFlux.length) {
          sum += bassFlux[frameIdx];
          cnt++;
        }
      }
      const avg = cnt > 0 ? sum / cnt : 0;
      if (avg > bestDownScore) {
        bestDownScore = avg;
        bestOffset = off;
      }
    }
    for (let idx = bestOffset; idx < beats.length; idx += 4) {
      downbeats.push(beats[idx]);
    }
  }

  return {
    bpm: Number(best.bpm.toFixed(1)),
    confidence: Number(confidence.toFixed(3)),
    beats,
    downbeats
  };
}

/**
 * Estimates musical key via 12-bin chromagram correlation against Krumhansl-Schmuckler templates.
 */
export function estimateMusicalKey(chromaBins: Float32Array): KeyEstimate | null {
  if (!chromaBins || chromaBins.length !== 12) return null;
  let total = 0;
  for (let i = 0; i < 12; i++) total += chromaBins[i];
  if (total < 1e-4) return null;

  const normalized = new Float32Array(12);
  let mean = 0;
  for (let i = 0; i < 12; i++) {
    normalized[i] = chromaBins[i] / total;
    mean += normalized[i];
  }
  mean /= 12;

  const correlate = (template: number[], shift: number): number => {
    let tMean = 0;
    for (let i = 0; i < 12; i++) tMean += template[i];
    tMean /= 12;

    let num = 0;
    let denA = 0;
    let denB = 0;
    for (let i = 0; i < 12; i++) {
      const x = normalized[(i + shift) % 12] - mean;
      const y = template[i] - tMean;
      num += x * y;
      denA += x * x;
      denB += y * y;
    }
    const denom = Math.sqrt(denA * denB);
    return denom > 0 ? num / denom : 0;
  };

  let bestScore = -2;
  let secondBest = -2;
  let bestRoot = 0;
  let bestMode: 'major' | 'minor' = 'major';

  for (let root = 0; root < 12; root++) {
    const maj = correlate(MAJOR_PROFILE, root);
    const min = correlate(MINOR_PROFILE, root);
    for (const [mScore, mode] of [[maj, 'major'], [min, 'minor']] as const) {
      if (mScore > bestScore) {
        secondBest = bestScore;
        bestScore = mScore;
        bestRoot = root;
        bestMode = mode;
      } else if (mScore > secondBest) {
        secondBest = mScore;
      }
    }
  }

  const separation = Math.max(0, bestScore - secondBest);
  const confidence = Math.max(0, Math.min(1, bestScore * 0.6 + separation * 2.0));
  if (bestScore < 0.25) return null;

  return {
    root: bestRoot,
    name: `${NOTE_NAMES[bestRoot]} ${bestMode}`,
    mode: bestMode,
    camelot: bestMode === 'major' ? MAJOR_CAMELOT[bestRoot] : MINOR_CAMELOT[bestRoot],
    confidence: Number(confidence.toFixed(3))
  };
}

/**
 * Estimates structural intro/outro boundaries, silence bounds, peak, and integrated loudness (LUFS approx).
 */
export function buildTrackAnalysisFromPcm(params: {
  trackId: string;
  pcmMono: Float32Array;
  sampleRate: number;
  knownDurationSec: number;
  capability: AnalysisCapability;
}): TrackAnalysis {
  const { trackId, pcmMono, sampleRate, knownDurationSec, capability } = params;
  const decodedDur = pcmMono.length / Math.max(8000, sampleRate);
  const durationSec = knownDurationSec > 0 ? knownDurationSec : decodedDur;

  const features = extractSpectralFeatures(pcmMono, sampleRate, 1024, 512);
  const tempo = estimateBpmAndBeatGrid(features.bassFlux, features.totalFlux, features.hopSec, decodedDur, 0);
  const key = estimateMusicalKey(features.chromaBins);

  // Measure overall RMS & peak across non-silent frames
  let peakLinear = 0;
  let activeSqSum = 0;
  let activeCount = 0;
  for (let i = 0; i < pcmMono.length; i++) {
    const a = Math.abs(pcmMono[i]);
    if (a > peakLinear) peakLinear = a;
    if (a > 0.008) {
      activeSqSum += a * a;
      activeCount++;
    }
  }
  const activeRms = activeCount > 0 ? Math.sqrt(activeSqSum / activeCount) : 0.1;
  // Approximate LUFS from RMS (-0.691 offset approximation vs full scale)
  const loudnessLufs = Number(Math.max(-36, Math.min(-4, 20 * Math.log10(Math.max(1e-4, activeRms)) - 0.7)).toFixed(1));

  // Leading silence trimming threshold (-46 dBFS)
  let silenceStartSec = 0;
  for (let f = 0; f < features.rmsEnvelope.length; f++) {
    if (features.rmsEnvelope[f] >= 0.005) {
      silenceStartSec = Number((f * features.hopSec).toFixed(3));
      break;
    }
  }

  // Trailing silence estimate within decoded window (if full PCM)
  let silenceEndSec = durationSec;
  if (capability === 'full_pcm' && features.rmsEnvelope.length > 0) {
    for (let f = features.rmsEnvelope.length - 1; f >= 0; f--) {
      if (features.rmsEnvelope[f] >= 0.005) {
        silenceEndSec = Number(((f + 1) * features.hopSec).toFixed(3));
        break;
      }
    }
  }

  // Compute intro energy & vocal activity over first ~10s of decoded audio
  const introFramesEnd = Math.min(features.rmsEnvelope.length, Math.round(10 / features.hopSec));
  let introRmsAcc = 0;
  let introVocalAcc = 0;
  for (let f = 0; f < introFramesEnd; f++) {
    introRmsAcc += features.rmsEnvelope[f];
    introVocalAcc += features.vocalLikelihood[f];
  }
  const energyIntro = introFramesEnd > 0 ? Math.min(1, (introRmsAcc / introFramesEnd) * 3.5) : 0.5;
  const vocalRatioIntro = introFramesEnd > 0 ? Math.min(1, introVocalAcc / introFramesEnd) : 0.4;

  // Estimate introEndSec & openingDropSec (first genuine kick/percussive groove entry inside opening 14s)
  let introEndSec = Math.min(16, durationSec * 0.12);
  let openingDropSec = silenceStartSec;
  const baselineIntroRms = introRmsAcc / Math.max(1, introFramesEnd);
  if (tempo.downbeats.length >= 2) {
    // Pick first downbeat inside [silenceStartSec .. 12s] where sub-bass onset & RMS indicate full groove entry
    for (let i = 0; i < Math.min(tempo.downbeats.length, 6); i++) {
      const dbTime = tempo.downbeats[i];
      if (dbTime < silenceStartSec - 0.15 || dbTime > 12.5) continue;
      const fIdx = Math.round(dbTime / features.hopSec);
      if (fIdx < features.rmsEnvelope.length) {
        const localRms = features.rmsEnvelope[fIdx];
        const localBass = features.bassFlux[fIdx] || 0;
        if (localRms >= Math.max(0.025, baselineIntroRms * 0.72) && localBass > 0.25) {
          openingDropSec = Number(dbTime.toFixed(3));
          break;
        }
      }
    }
    for (let i = 1; i < Math.min(tempo.downbeats.length, 6); i++) {
      const dbTime = tempo.downbeats[i];
      const fIdx = Math.round(dbTime / features.hopSec);
      if (fIdx < features.rmsEnvelope.length && features.rmsEnvelope[fIdx] > baselineIntroRms * 1.25) {
        introEndSec = dbTime;
        break;
      }
    }
  }

  // Outro energy & start estimate
  const outroStartSec = Math.max(durationSec * 0.72, durationSec - 22);
  let vocalRatioOutro = 0.35;
  let energyOutro = 0.5;
  if (capability === 'full_pcm' && features.rmsEnvelope.length > 10) {
    const startF = Math.max(0, features.rmsEnvelope.length - Math.round(12 / features.hopSec));
    let outRms = 0;
    let outVoc = 0;
    const cnt = features.rmsEnvelope.length - startF;
    for (let f = startF; f < features.rmsEnvelope.length; f++) {
      outRms += features.rmsEnvelope[f];
      outVoc += features.vocalLikelihood[f];
    }
    energyOutro = cnt > 0 ? Math.min(1, (outRms / cnt) * 3.5) : 0.45;
    vocalRatioOutro = cnt > 0 ? Math.min(1, outVoc / cnt) : 0.35;
  }

  // Build structural phrases from downbeats + boundaries
  const phrases: PhraseBoundary[] = [];
  if (introEndSec > 1) {
    phrases.push({ timeSec: Number(introEndSec.toFixed(2)), label: 'intro_end', confidence: tempo.confidence || 0.5 });
  }
  phrases.push({ timeSec: Number(outroStartSec.toFixed(2)), label: 'outro_start', confidence: 0.65 });

  // Extend extrapolated beat grid cleanly through full track duration if tempo confidence is solid
  let fullBeats = [...tempo.beats];
  let fullDownbeats = [...tempo.downbeats];
  if (tempo.bpm && tempo.confidence >= 0.38 && fullBeats.length >= 4 && durationSec > decodedDur) {
    const period = 60 / tempo.bpm;
    let lastBeat = fullBeats[fullBeats.length - 1];
    let beatIdx = fullBeats.length;
    while (lastBeat + period < durationSec && fullBeats.length < 600) {
      lastBeat += period;
      fullBeats.push(Number(lastBeat.toFixed(3)));
      if (beatIdx % 4 === 0) {
        fullDownbeats.push(Number(lastBeat.toFixed(3)));
      }
      beatIdx++;
    }
  }

  return {
    trackId,
    analysisVersion: AUTOMIX_ANALYSIS_VERSION,
    durationSec: Number(durationSec.toFixed(2)),
    bpm: tempo.bpm,
    tempoConfidence: tempo.confidence,
    beats: fullBeats,
    downbeats: fullDownbeats,
    phrases,
    key,
    vocalRatioIntro: Number(vocalRatioIntro.toFixed(3)),
    vocalRatioOutro: Number(vocalRatioOutro.toFixed(3)),
    loudnessLufs,
    peakLinear: Number(Math.min(1, peakLinear).toFixed(3)),
    introEndSec: Number(introEndSec.toFixed(2)),
    outroStartSec: Number(outroStartSec.toFixed(2)),
    silenceStartSec,
    silenceEndSec: Number(silenceEndSec.toFixed(2)),
    energyIntro: Number(energyIntro.toFixed(3)),
    energyOutro: Number(energyOutro.toFixed(3)),
    openingDropSec,
    capability,
    analyzedAt: Date.now()
  };
}

/**
 * Refines an existing TrackAnalysis using a decoded outro tail window so outro energy,
 * vocal density, trailing silence, and ending beat phase reflect the actual ending of the song.
 */
export function mergeOutroAnalysis(params: {
  baseAnalysis: TrackAnalysis;
  tailPcm: Float32Array;
  sampleRate: number;
  outroStartOffsetSec: number;
  knownDurationSec: number;
}): TrackAnalysis {
  const { baseAnalysis, tailPcm, sampleRate, outroStartOffsetSec, knownDurationSec } = params;
  if (tailPcm.length < 4096) return baseAnalysis;

  const features = extractSpectralFeatures(tailPcm, sampleRate, 1024, 512);
  const tailDur = tailPcm.length / Math.max(8000, sampleRate);
  const tailTempo = estimateBpmAndBeatGrid(
    features.bassFlux,
    features.totalFlux,
    features.hopSec,
    tailDur,
    outroStartOffsetSec
  );

  // Measure real trailing non-silent point (-46 dBFS)
  let silenceEndSec = knownDurationSec;
  for (let f = features.rmsEnvelope.length - 1; f >= 0; f--) {
    if (features.rmsEnvelope[f] >= 0.005) {
      silenceEndSec = Math.min(knownDurationSec, Number((outroStartOffsetSec + (f + 1) * features.hopSec).toFixed(3)));
      break;
    }
  }

  // Average RMS & vocal activity across last 12s before trailing silence
  const activeTailEndFrame = Math.max(
    1,
    Math.min(features.rmsEnvelope.length, Math.round((silenceEndSec - outroStartOffsetSec) / features.hopSec))
  );
  const lookbackStart = Math.max(0, activeTailEndFrame - Math.round(12 / features.hopSec));
  let rmsAcc = 0;
  let vocAcc = 0;
  let cnt = 0;
  for (let f = lookbackStart; f < activeTailEndFrame; f++) {
    rmsAcc += features.rmsEnvelope[f];
    vocAcc += features.vocalLikelihood[f];
    cnt++;
  }
  const energyOutro = cnt > 0 ? Math.min(1, (rmsAcc / cnt) * 3.5) : baseAnalysis.energyOutro;
  const vocalRatioOutro = cnt > 0 ? Math.min(1, vocAcc / cnt) : baseAnalysis.vocalRatioOutro;

  // Locate natural outro drop / low-vocal transition entry in the decoded tail window
  let bestOutroStartSec = Math.max(outroStartOffsetSec, silenceEndSec - 18);
  if (tailTempo.downbeats.length >= 2) {
    for (const db of tailTempo.downbeats) {
      const f = Math.round((db - outroStartOffsetSec) / features.hopSec);
      if (f >= 0 && f < features.vocalLikelihood.length) {
        const tailMargin = silenceEndSec - db;
        if (tailMargin >= 7.0 && tailMargin <= 24.0 && features.vocalLikelihood[f] < 0.48) {
          bestOutroStartSec = Number(db.toFixed(2));
          break;
        }
      }
    }
  }

  // Merge exact measured tail beats without extrapolation drift
  const keptHeadBeats = baseAnalysis.beats.filter((b) => b < outroStartOffsetSec - 0.15);
  const keptHeadDownbeats = baseAnalysis.downbeats.filter((b) => b < outroStartOffsetSec - 0.15);
  const mergedBeats = tailTempo.beats.length >= 3 ? [...keptHeadBeats, ...tailTempo.beats] : baseAnalysis.beats;
  const mergedDownbeats = tailTempo.downbeats.length >= 1 ? [...keptHeadDownbeats, ...tailTempo.downbeats] : baseAnalysis.downbeats;

  const updatedPhrases = baseAnalysis.phrases.filter((p) => p.label !== 'outro_start');
  updatedPhrases.push({
    timeSec: bestOutroStartSec,
    label: 'outro_start',
    confidence: tailTempo.confidence > 0.35 ? 0.85 : 0.68
  });

  return {
    ...baseAnalysis,
    bpm: baseAnalysis.bpm || tailTempo.bpm,
    tempoConfidence: Math.max(baseAnalysis.tempoConfidence, tailTempo.confidence),
    beats: mergedBeats,
    downbeats: mergedDownbeats,
    phrases: updatedPhrases,
    vocalRatioOutro: Number(vocalRatioOutro.toFixed(3)),
    energyOutro: Number(energyOutro.toFixed(3)),
    outroStartSec: bestOutroStartSec,
    silenceEndSec,
    tailAnchorBeatSec: tailTempo.downbeats[0] ?? tailTempo.beats[0],
    analyzedAt: Date.now()
  };
}

/**
 * Finds the next exact kick/onset beat timestamp inside [minTargetSec, maxTargetSec]
 * anchored to a live AnalyserNode capture around captureEndPosSec.
 */
export function estimateLiveNextBeatSec(params: {
  livePcm: Float32Array;
  sampleRate: number;
  captureEndPosSec: number;
  knownBpm: number | null;
  minTargetSec: number;
  maxTargetSec: number;
}): number | null {
  const { livePcm, sampleRate, captureEndPosSec, knownBpm, minTargetSec, maxTargetSec } = params;
  if (livePcm.length < 2048) return null;

  const capDur = livePcm.length / Math.max(8000, sampleRate);
  const capStartSec = Math.max(0, captureEndPosSec - capDur);
  const feat = extractSpectralFeatures(livePcm, sampleRate, 1024, 256);
  const tempoRes = capDur >= 4.0
    ? estimateBpmAndBeatGrid(feat.bassFlux, feat.totalFlux, feat.hopSec, capDur, capStartSec)
    : { bpm: null, confidence: 0, beats: [] as number[], downbeats: [] as number[] };

  const bpm = tempoRes.bpm || knownBpm;
  if (!bpm) return null;

  const period = 60 / bpm;
  let anchor = tempoRes.downbeats[tempoRes.downbeats.length - 1] ?? tempoRes.beats[tempoRes.beats.length - 1];
  if (typeof anchor !== 'number') {
    // Phase-fold peak onset energy against the known BPM period over the short live capture
    let maxIdx = 0;
    let maxVal = -1;
    for (let i = 0; i < feat.bassFlux.length; i++) {
      const val = feat.bassFlux[i] * 0.65 + feat.totalFlux[i] * 0.35;
      if (val > maxVal) {
        maxVal = val;
        maxIdx = i;
      }
    }
    if (maxVal <= 0.03) return null;
    anchor = capStartSec + maxIdx * feat.hopSec;
  }

  let t = anchor;
  while (t < minTargetSec) {
    t += period;
  }
  if (t <= maxTargetSec) {
    return Number(t.toFixed(3));
  }
  return null;
}
