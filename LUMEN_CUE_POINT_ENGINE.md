# Lumen AutoMix — Cue-Point Discovery Engine

## Overview

`LumenCuePointEngine` (`src/services/automix/cuePointEngine.ts`) replaces arbitrary crossfade timing with structural exit/entry cue selection for Intelligent Mode.

## Exit Cue Extraction (`extractExitCandidates`)

- **Search Window**:
  - **Manual Mix Next**: `[currentTimeSec + 0.3s, min(tailLimit, currentTimeSec + maxWaitWindowSec)]` where `maxWaitWindowSec` defaults to `12 s` (configurable 8–16 s).
  - **Automatic Mode**: Targets the track's detected outro region (`outroStartSec` through `silenceEndSec - 0.5s`).
- **Candidate Sources** (deduplicated into 0.25 s buckets):
  1. Precomputed DSP `candidateExitPoints`.
  2. Structural `phrases` (`breakdown`, `outro_start`, `low_energy`, `phrase_downbeat`).
  3. Measure-level `downbeats` inside the window, prioritizing bar-4/bar-8 phrase multiples with lower local vocal probability.
  4. Safe fallback exit anchor if analysis is unavailable.

## Entry Cue Extraction (`extractEntryCandidates`)

- Prioritizes preserving the incoming song's musical opening while skipping dead air:
  - Always evaluates the first audible non-silent onset (`silenceStartSec`).
  - Promotes `openingDropSec` and early downbeat/section entries inside `[0 .. 14 s]` when the intro starts quietly or with leading silence.
  - Applies a conservative **content skip penalty** (`contentSkipPenalty`) so Intelligent Mode does not arbitrarily skip past meaningful intros unless the musical payoff justifies it.

## Pair Scoring (`CuePairEvaluation`)

Each feasible `(exitCue, entryCue)` pair is evaluated across:
- `beatAlignmentScore`
- `phraseAlignmentScore`
- `energyContinuityScore`
- `vocalOverlapRisk` (penalizes overlapping high-vocal exit + high-vocal entry)
- `contentSkipPenalty`
- Manual responsiveness cost (avoids unnecessary long waits when an earlier high-scoring phrase boundary exists).
