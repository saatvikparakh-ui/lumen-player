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

- **Loudness & Silence Trimming (`buildTrackAnalysisFromPcm`, `mergeOutroAnalysis`):** Active frames (`|sample| > 0.008`) yield `loudnessLufs = clamp(20 * log10(activeRms) - 0.7, -36, -4)`, while outro tail extraction refines `silenceEndSec` (`-46 dBFS`), `energyOutro`, `vocalRatioOutro`, and actual tail beat/downbeat grids (`tailAnchorBeatSec`). Transition gain compensation (`gainCompensationDb`) is clamped to `[-5, +4]` dB.
- **Opening Drop Entry (`openingDropSec`) & Tempo Matching (`evaluateTempoCompatibility`):** Evaluates `1x`, `2x`, and `0.5x` tempo variants; when beat-matching with `tempoRatio = clamp(bpmA / bestTargetBpm, 0.97, 1.03)`, `openingDropSec` allows clean entry directly on Song B's first percussive downbeat (avoiding quiet ambient dead-air intros).
- **Live Real-Time Phase Alignment (`estimateLiveNextBeatSec`):** Anchors manual beat-matched triggers against live `AnalyserNode` time-domain pulses near current playback time (`currentTimeSec`) to eliminate long-track drift.
- **Scoring & Filter Shaping (`planAutoMixTransition`):** Weighted `TransitionScoreBreakdown` selects between `beat_matched_blend`, `phrase_aware_crossfade`, `equal_power_crossfade`, `short_clean_transition` (`1.8s`), and `gapless_album_preserve` (`isGaplessAlbumPair`), specifying overlap duration, curve shape (`equal_power`, `dj_s_curve`, `short_clean`), low-shelf bass-swap (`-9.5 dB` out / `-10.5 dB -> 0 dB` in), and outgoing high-pass filter target (`outgoingHighPassHz`: `190–280 Hz`).
