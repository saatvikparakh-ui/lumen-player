# Lumen AutoMix — DSP Signal Processing & Transition Planner

All pure DSP math lives in [`audioDspAnalyzerLogic.ts`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/src/services/automix/audioDspAnalyzerLogic.ts) and transition scoring lives in [`autoMixTransitionPlanner.ts`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/src/services/automix/autoMixTransitionPlanner.ts).

---

## 1. Acoustic Feature Extraction (`extractSpectralFeatures`)

- **Windowing & FFT:** Hann-windowed STFT using an in-place radix-2 Cooley-Tukey FFT (`fftRadix2`, default `fftSize = 1024`, `hopSize = 512`).
- **Log-Compressed Spectral Flux:** Positive half-wave difference of `Math.log1p(mag * 4.0)` separated into:
  - `bassFlux`: sub-bass emphasis (`hz <= 190 Hz`, weighted `1.4x`).
  - `totalFlux`: fullband onset energy across all active FFT bins.
- **Vocal-Band Prominence & Flatness:** Measures spectral energy concentration inside `300 Hz – 3400 Hz` modulated by spectral flatness (`geometricMean / arithmeticMean`), attenuating broad percussion noise while detecting melodic/vocal presence (`vocalLikelihood` in `[0, 1]`).
- **12-Bin Chromagram:** Accumulates magnitude energy for frequencies `65 Hz – 2200 Hz` mapped via equal-temperament MIDI pitch classes into a 12-element chroma histogram (`C..B`).

---

## 2. Tempo, Beat Grid & Downbeat Estimation (`estimateBpmAndBeatGrid`)

1. Combines `0.6 * bassFlux + 0.4 * totalFlux` into a smoothed onset envelope.
2. Evaluates normalized lag-1 and lag-2 autocorrelation across `65..185 BPM` in `0.5 BPM` increments (`0.72 * lag1 + 0.28 * lag2`), weighted by a Gaussian perceptual tempo prior centered near `118 BPM`.
3. Resolves half-time / double-time ambiguity: if `< 80 BPM` and double-time correlation reaches `> 0.78 * best.score`, shifts to double-time; if `> 158 BPM` and half-time reaches `> 0.78 * best.score`, shifts to half-time.
4. Confidence threshold (`confidence < 0.16`) rejects silent or arrhythmic material cleanly (`bpm = null`).
5. **Phase Locking & Snapping:** Scans integer frame phase offsets across `[0, periodFrames)` to maximize onset alignment, then snaps each generated beat (`±2` hop frames) onto local onset peaks.
6. **Downbeat Selection:** Evaluates beat indices modulo 4 (`0..3`) and picks the phase maximizing sub-bass onset energy (`bassFlux`), then extrapolates through `durationSec` when `confidence >= 0.38`.

---

## 3. Musical Key & Camelot Wheel Mapping (`estimateMusicalKey`)

- Correlates the normalized 12-bin chromagram across all 12 pitch shifts against Krumhansl-Schmuckler `MAJOR_PROFILE` and `MINOR_PROFILE` templates.
- Assigns Camelot notation (`1A–12A` minor, `1B–12B` major) and computes confidence from best correlation and top-two separation (`bestScore < 0.25 -> null`).
- `evaluateHarmonicCompatibility` scores identical/relative wheel numbers as `1.0`, adjacent `±1` fifths/fourths (`ca.letter === cb.letter`) as `0.9`, `dist <= 2` as `0.65`, distant keys as `0.25`, and unanalyzed tracks neutrally (`0.5`).

---

## 4. Loudness, Silence Trimming & Strategy Selection (`buildTrackAnalysisFromPcm`, `planAutoMixTransition`)

- **Integrated RMS / Approx. LUFS:** Active frames (`|sample| > 0.008`) yield `loudnessLufs = clamp(20 * log10(activeRms) - 0.7, -36, -4)`. Transition gain compensation (`gainCompensationDb`) is clamped to `[-5, +4]` dB (`[-5 dB .. +4 dB]`).
- **Silence Trimming:** Intro threshold `-46 dBFS` (`rmsEnvelope >= 0.005`) trims leading dead air (`silenceStartSec`).
- **Tempo Matching (`evaluateTempoCompatibility`):** Evaluates `1x`, `2x`, and `0.5x` tempo variants; if relative error `<= maxTempoPercent` (default `3.0%`), applies pitch-preserving `tempoRatio = clamp(bpmA / bestTargetBpm, 0.97, 1.03)` gliding smoothly back to `1.0` after 60% blend progress. Larger gaps decline forced warping and degrade gracefully to phrase/equal-power or short transitions.
- **Scoring & Strategy Selection:** Weighted `TransitionScoreBreakdown` (`rhythmCompatibility`, `phraseCompatibility`, `harmonicCompatibility`, `energyCompatibility`, `audioReadiness` minus penalties for `vocalCollisionRisk`, excessive tempo delta, and low analysis confidence) selects between `beat_matched_blend`, `phrase_aware_crossfade`, `equal_power_crossfade`, `short_clean_transition` (`1.6s`), and `gapless_album_preserve` (`isGaplessAlbumPair`, active only in Automatic mode without shuffle).
