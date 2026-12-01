# Lumen AutoMix — Root-Cause Audit

## Executive Summary

Before Lumen `v2.0.0`, pressing **Mix Next** often sounded like a plain volume crossfade rather than a musically aware DJ transition. Root-cause inspection of the existing audio engine, analyzer, and planner uncovered six architectural bottlenecks that caused Intelligent Mode to fall back silently to generic crossfading.

## Verified Root Causes

1. **Fragmented Live Audio Sampling (`audioEngine.ts`)**
   - `sampleLiveTimeDomainBuffer` previously polled disconnected `5.8 ms` (`fftSize = 256`) snapshots every `22 ms` up to `520 ms` (`< 4.0 s`).
   - Because `estimateBpmAndBeatGrid` requires continuous multi-second rhythmic flux, those short disconnected snippets returned `bpm: null, tempoConfidence: 0`, forcing fallback to plain crossfading on remote/CORS streams.
   - **Resolution**: Added a continuous `14 s` (~11,025 Hz) Web Audio `ScriptProcessorNode(2048, 1, 1)` ring capture (`getContiguousLiveAudioCapture(trackId)`) paired with offset-aware `buildLiveWindowAnalysis` (`capability: 'live_realtime'`).

2. **Missing Structural Cue-Point Discovery**
   - Earlier transition planning jumped to the next immediate beat without evaluating upcoming phrase boundaries, breakdown/outro exits, or non-silent entry drops on Song B.
   - **Resolution**: Implemented `LumenCuePointEngine` (`src/services/automix/cuePointEngine.ts`) to extract and pair structural exit candidates within the configured 8–16 s Intelligent lookup window against conservative Song B entry candidates (preserving intros unless leading silence or a clear opening drop exists).

3. **2-Point Gain Fade Instead of 3-Point Musical Handoff**
   - Transitions lacked an explicit musical handoff anchor (`handoffOutgoingSec`, `handoffProgressRatio`), causing bass frequencies and melodic phrases to overlap symmetrically rather than handing off rhythmically.
   - **Resolution**: Upgraded `AutoMixPlan` (`src/services/automix/autoMixTypes.ts`) to a 3-point timeline (`triggerAtOutgoingSec` / `handoffOutgoingSec` / `outgoingEndSec`) driving 128-step handoff-centered EQ, HPF, and gain curves.

4. **No Pre-Execution Candidate Verification or Clipping Guard**
   - Candidate plans were executed without verifying combined overlap peak headroom, vocal collision duration, or low-confidence beat locks.
   - **Resolution**: Added `LumenTransitionQualityEvaluator` (`src/services/automix/transitionQualityEvaluator.ts`) to inspect candidate plans (and in-memory transient PCM buffers when available), clamping tempo stretch to `+-3.2%`, shortening vocal clashes to `'short-echo'` / `'phrase-cut'`, downgrading low-confidence beat locks, and trimming incoming gain when overlap peaks exceed `0.98`.

5. **Limited Strategy Vocabulary and Missing Echo-Out Bus**
   - Vocal-heavy tracks or incompatible tempos lacked a clean tail-release effect.
   - **Resolution**: Added a dedicated Web Audio Echo-Out Delay Bus (`mixEchoSendA`/`B` -> `echoDelayNode` -> `echoFilterNode` -> `echoFeedbackNode` -> `clarityLow`) and expanded strategies to 8 explicit modes (`bass-swap`, `beat-blend`, `phrase-cut`, `energy-blend`, `filter-blend`, `short-echo`, `smooth-crossfade`, `gapless`).

6. **No Real-Time Diagnostics Telemetry**
   - Without inspecting actual measured BPM, cue timestamps, strategy choice, and start latency, diagnosing why a track fell back was guesswork.
   - **Resolution**: Added `TransitionDiagnosticsRecord` ring history in `LumenAutoMixService` and a collapsible **DEV MIX INSPECTOR** under **Settings → Playback → AutoMix**.
