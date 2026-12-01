# Lumen AutoMix — System Architecture (`v2.0.0`)

## Design Principles

- **Preserve Lumen's Core Playback & Streaming**: AutoMix operates on top of `PlaybackResolver`, `ClientStreamResolver`, `StreamingService`, and Lumen's dual-deck players without altering catalog resolution, authentication, or DRM boundaries.
- **Two User-Selectable Modes**: Controlled under **Settings → Playback → AutoMix → Transition Style**:
  - **Intelligent Mode (`'intelligent'`)**: Full musical analysis, cue-point discovery, beat/phrase alignment, harmonic/energy scoring, dynamic DJ EQ/filter/echo strategies, and pre-execution quality verification.
  - **Smooth Mode (`'smooth'`)**: Clean, predictable loudness-matched S-curve / equal-power crossfade with `tempoRatio = 1.0` and zero DJ effects.
- **Single Unified Trigger Surface**: The existing **Mix Next** button beside Rate in Desktop mini-player, Mobile mini-player, Main Players, and Android widgets dispatches through `LumenAutoMixService.mixNext()` using the active Transition Style.

## Pipeline Overview

```
[Mix Next Button / Automatic Outro Trigger]
                    │
                    ▼
        LumenAutoMixService (orchestrator)
          ├─ Resolves next queued track via PlaybackResolver
          ├─ Acquires TrackAnalysis:
          │    1. Indexed/localStorage cache (lumen_automix_analysis_cache_v2)
          │    2. Permitted PCM decode (full_pcm / partial_stream)
          │    3. Contiguous 14s live Web Audio tap (live_realtime)
          │    4. Honest neutral metadata fallback (metadata_only)
          ▼
     LumenIntelligentMixPlanner (autoMixTransitionPlanner.ts)
          ├─ Smooth Mode -> immediate 'smooth-crossfade'
          ├─ Automatic same-album consecutive pair -> 'gapless'
          └─ Intelligent Mode:
               ├─ LumenCuePointEngine (cuePointEngine.ts)
               │    └─ Scores (exitCue, entryCue) pairs
               ├─ Candidate Plan Generation
               │    └─ 'bass-swap' | 'beat-blend' | 'short-echo' |
               │       'filter-blend' | 'phrase-cut' | 'energy-blend' |
               │       'smooth-crossfade'
               └─ LumenTransitionQualityEvaluator (transitionQualityEvaluator.ts)
                    └─ Verifies peak headroom, tempo guard, vocal risk, silence
          ▼
     Platform Execution Engine
          ├─ Desktop / Electron: AudioEngine.executeDesktopAutoMixTransition()
          │    └─ Dual HTMLAudio + Web Audio 128-step curves, EQ, HPF, Echo bus
          └─ Android Native: LumenAutoMixCoordinator.java (Media3 ExoPlayer 1.5.1)
               └─ Dual ExoPlayer decks + Android Equalizer bass-swap + volume curves
          ▼
     TransitionDiagnosticsRecord -> Dev Mix Inspector (SettingsHubModal.tsx)
```

## Core Modules

| Module | Path | Responsibility |
| --- | --- | --- |
| Types & Schemas | `src/services/automix/autoMixTypes.ts` | `TransitionStyle`, `MixStrategy`, `TrackAnalysis`, 3-point `AutoMixPlan`, `TransitionDiagnosticsRecord` |
| DSP Analysis | `src/services/automix/audioDspAnalyzerLogic.ts` | Beat grid, key/Camelot, 3-band energy, vocal regions, novelty sections, live-window anchoring |
| Analysis Service & Cache | `src/services/automix/audioAnalyzerService.ts` | Persistent metadata cache (`v2`) + volatile RAM-only `transientPcmCache` (max 4 buffers) |
| Cue-Point Engine | `src/services/automix/cuePointEngine.ts` | Exit & entry candidate extraction and multi-factor pair scoring |
| Transition Planner | `src/services/automix/autoMixTransitionPlanner.ts` | Mode A/B routing, tempo & harmonic compatibility, candidate strategy synthesis |
| Quality Evaluator | `src/services/automix/transitionQualityEvaluator.ts` | Headroom clipping prevention, tempo/vocal/confidence verification and repair |
| Orchestrator | `src/services/automix/lumenAutoMixService.ts` | State machine (`IDLE`, `PREPARING`, `WAITING_FOR_BEAT`, `MIXING`, `COMPLETED`), diagnostics history |
| Settings Storage | `src/services/audioSettingsStorage.ts` | Persists `'intelligent' | 'smooth'` and migrates legacy `'energetic'` to `'intelligent'` |
