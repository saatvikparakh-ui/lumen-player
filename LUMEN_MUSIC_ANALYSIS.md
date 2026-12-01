# Lumen AutoMix — Music Analysis Engine

## Analysis Capabilities & Hierarchy

`audioAnalyzerService.ts` and `audioDspAnalyzerLogic.ts` (`AUTOMIX_ANALYSIS_VERSION = 3`) classify every `TrackAnalysis` honestly by its measured source capability:

1. **`full_pcm`**: Full decoded PCM buffer (local files or complete permitted stream).
2. **`partial_stream`**: Permitted intro/outro decoded windows (`buildTrackAnalysisFromPcm` + `mergeOutroAnalysis`).
3. **`live_realtime`**: Continuous `14 s` (~11,025 Hz) ring buffer tapped from Web Audio playback (`getContiguousLiveAudioCapture`) and anchored to playback position via `buildLiveWindowAnalysis`.
4. **`metadata_only`**: Neutral fallback (`bpm: null`, `tempoConfidence: 0`) used when audio bytes are inaccessible; never fabricates BPM or key.

## DSP Feature Extraction (`audioDspAnalyzerLogic.ts`)

- **Spectral Flux & 3-Band Decomposition**: `extractSpectralFeatures` computes frame-wise `bassFlux`, `totalFlux`, `rmsEnvelope`, `vocalLikelihood`, `chromaBins`, `spectralCentroid`, and 3-band energy ratios (`bassRatioAvg`, `midRatioAvg`, `highRatioAvg`).
- **Tempo & Beat Grid (`estimateBpmAndBeatGrid`)**: Combines bass and total onset flux autocorrelation to detect BPM, `tempoConfidence`, `tempoStability`, beat timestamps (`beats[]`), and 4-bar downbeats (`downbeats[]`). Rejects silence honestly (`bpm: null`, `beats: []`).
- **Key & Camelot Wheel (`estimateMusicalKey`)**: Maps 12-bin chromagram energy against major/minor Krumhansl profiles to assign root, mode, Camelot code (e.g., `8A` / `8B`), and confidence.
- **Structural Segmentation & Profiles**: Computes sliding `loudnessProfile` and `energyProfile`, merges contiguous high-vocal frames into `vocalRegions[]`, detects novelty-based `TrackSection[]` boundaries, and precomputes `candidateExitPoints` and `candidateEntryPoints` (including `openingDropSec` for quiet intros).
- **Dual-Window Outro Refinement (`mergeOutroAnalysis`)**: Refines `tailAnchorBeatSec` and `silenceEndSec` when tail audio is available.
- **Live Window Projection (`buildLiveWindowAnalysis`)**: Anchors captured live beats to `captureEndPosSec - capDur` and projects upcoming phrase downbeats forward up to `captureEndPosSec + 22 s` without extra network downloads.

## Caching & Privacy

- Lightweight JSON analysis summaries are persisted under `lumen_automix_analysis_cache_v2`.
- Raw decoded audio buffers for pre-execution peak/silence verification live only in volatile RAM (`transientPcmCache`, capped at 4 buffers, never written to disk or localStorage).
