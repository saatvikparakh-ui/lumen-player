# Lumen AutoMix — Architecture Overview

**Version:** Lumen v1.2.0 (Android `versionCode` 17)  
**Mode:** Dual-Deck Beat-Aware Intelligent AutoMix (Manual **Mix Next** + Optional **Automatic AutoMix**)

---

## 1. High-Level Layered System Design

Lumen AutoMix separates musical signal analysis, transition intelligence, platform audio execution, and UI feedback across four cohesive layers while leaving all existing music discovery (`PlaybackResolver.resolvePlayback`), streaming backends, queue/shuffle/repeat, equalizer, Studio Clarity, karaoke vocal removal, and background services intact:

1. **DSP Analysis Layer (Shared Pure TypeScript + Native Extraction)**
   - [`audioDspAnalyzerLogic.ts`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/src/services/automix/audioDspAnalyzerLogic.ts): Zero-DOM Cooley-Tukey radix-2 FFT, spectral flux onset envelope, autocorrelation + octave-resolved tempo estimator, phase-locked beat grid & 4/4 downbeat detector, Krumhansl-Schmuckler key/Camelot estimator, vocal-band likelihood estimator, and loudness/silence boundary extraction.
   - [`audioAnalyzerService.ts`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/src/services/automix/audioAnalyzerService.ts): Bounded HTTP Range (`0–737279` bytes) decode via Web Audio `decodeAudioData` on Desktop/Web, `LumenAudio.analyzeTrackAudio` via Android `MediaExtractor` + `MediaCodec` into a downsampled ~11,025 Hz in-memory float buffer, live `AnalyserNode` fallback, concurrency limiting (`MAX_CONCURRENT_ANALYSES = 2`), and versioned `localStorage` LRU metadata cache (`lumen_automix_analysis_cache_v1`, max 120 tracks).
2. **Transition Planning & Orchestration Layer**
   - [`autoMixTransitionPlanner.ts`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/src/services/automix/autoMixTransitionPlanner.ts): Evaluates rhythm, phrase, Camelot key, energy, audio readiness, vocal collision, and confidence penalties to produce a concrete `AutoMixPlan` across five strategies:
     1. `beat_matched_blend`
     2. `phrase_aware_crossfade`
     3. `equal_power_crossfade`
     4. `short_clean_transition`
     5. `gapless_album_preserve`
   - [`lumenAutoMixService.ts`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/src/services/automix/lumenAutoMixService.ts): Stateful orchestrator (`IDLE → PREPARING → WAITING_FOR_BEAT → MIXING → COMPLETED` plus `CANCELLED`, `UNAVAILABLE`, `ERROR`), manual `mixNext()`, monotonic `operationId` race guards, queue-change/pause/seek cancellation, and Automatic AutoMix outro scheduling.
3. **Platform Dual-Deck Execution Layer**
   - **Desktop / Web Audio** ([`audioEngine.ts`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/src/services/audioEngine.ts)): Schedules 64-step cosine/sine `setValueCurveAtTime` equal-power gain ramps on `gainA` / `gainB`, dynamic 115 Hz low-shelf bass-swap filtering on `mixEqA` / `mixEqB`, pitch-preserving playbackRate matching (`±3%`) gliding smoothly back to `1.0x`, and single atomic queue advancement at 45% progress.
   - **Android Media3 ExoPlayer** ([`LumenAutoMixCoordinator.java`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/android/app/src/main/java/com/lumen/music/LumenAutoMixCoordinator.java), [`LumenPlaybackService.java`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/android/app/src/main/java/com/lumen/music/LumenPlaybackService.java)): Coordinates a secondary non-focus-stealing `ExoPlayer` (`setAudioAttributes(attrs, false)`), 30 ms MainLooper equal-power gain updates, pitch-preserving `PlaybackParameters(tempoRatio, 1.0f)`, atomic `promoteAutoMixDeck` handoff on `MediaSession`, and event synchronization back to JS via `LumenAudioPlugin.notifyAutoMixEvent`.
4. **Liquid Glass UI & Settings Integration**
   - [`MixNextButton.tsx`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/src/components/common/MixNextButton.tsx) placed beside the Rate button in [`MobileMiniPlayer.tsx`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/src/components/layout/MobileMiniPlayer.tsx), [`BottomTransportDock.tsx`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/src/components/layout/BottomTransportDock.tsx), [`PlaylistView.tsx`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/src/components/views/PlaylistView.tsx), and [`PlayerBar.tsx`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/src/components/layout/PlayerBar.tsx).
   - Visual accent/LED cross-fading via [`colorBlend.ts`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/src/services/automix/colorBlend.ts) & [`colorSampler.ts`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/src/services/colorSampler.ts) in [`App.tsx`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/src/App.tsx).
   - Configuration UI in [`SettingsHubModal.tsx`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/src/components/views/SettingsHubModal.tsx) persisted via [`audioSettingsStorage.ts`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/src/services/audioSettingsStorage.ts).

---

## 2. Manual Mix Next vs. Automatic AutoMix Flow

```text
User taps Mix Next                       Playback approaches natural outro (Automatic enabled)
       │                                                       │
       ▼                                                       ▼
resolveIncomingStream (PlaybackResolver)            pre-analyze incoming track (~24s remaining)
       │                                                       │
       └──────────────┬────────────────────────────────────────┘
                      ▼
       AudioAnalyzerService (Cache -> Range Decode / Native PCM -> Live Analyser / Metadata)
                      │
                      ▼
       planAutoMixTransition() -> AutoMixPlan (strategy, triggerAt, entrySec, tempoRatio, gainDb, EQ)
                      │
          ┌───────────┴───────────┐
          ▼                       ▼
   Manual wait (0.4s..3.2s)   Automatic outro trigger
          └───────────┬───────────┘
                      ▼
        executeDesktopAutoMixTransition()  OR  LumenAudio.executeAutoMixTransition()
                      │
                      ▼
      commitAutoMixQueueAdvance() exactly once + Smooth LED Palette Blend -> COMPLETED
```
