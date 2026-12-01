# Lumen AutoMix — DJ Mixing DSP & Quality Verification

## Supported Transition Strategies (`MixStrategy`)

| Strategy | When Selected | Audio Behavior |
| --- | --- | --- |
| `bass-swap` | High rhythm confidence, compatible BPM (`<= +-3%` or half/double-time), low vocal clash | Beat-locked overlap with low-shelf bass cut on outgoing deck and synchronized bass restoration on incoming deck across `handoffProgressRatio` |
| `beat-blend` | Rhythmic match with moderate bass density | Beat-aligned equal-power / DJ S-curve blend with pitch-preserving tempo lock |
| `filter-blend` | Moderate tempo/energy bridge without tight beat lock | Swept outgoing high-pass filter (`outgoingHighPassHz`) into incoming groove |
| `energy-blend` | Phrase-aligned contour match with lower beat confidence | Smooth energy-matched contour blend with mild low-end cleanup |
| `short-echo` | Vocal collision or incompatible tempos with decent phrase confidence | Compact `~1.8 s` release with beat-synced wet echo send (`echoOutWetGain`, `echoDelayMs`) and outgoing HPF |
| `phrase-cut` | Vocal collision or hard rhythmic contrast | Tight `<= 2.2 s` phrase boundary cut avoiding muddy vocal clash |
| `smooth-crossfade` | Smooth Mode, or Intelligent fallback when metadata-only / low confidence | Equal-power / S-curve loudness-matched crossfade, `tempoRatio = 1.0`, zero DJ FX |
| `gapless` | Automatic Mode on consecutive same-album tracks (shuffle off) | Defers mixing to preserve intended album gapless transition |

## Tempo & Harmonic Guardrails

- **Tempo Compatibility (`evaluateTempoCompatibility`)**: Supports exact BPM matches, half-time/double-time pairs (e.g., 70 vs 140 BPM), and conservative pitch-preserving stretches strictly capped at `+-3.0%` (evaluator hard-clamps `> 3.2%` back to `1.0`).
- **Harmonic Compatibility (`evaluateHarmonicCompatibility`)**: Evaluates Camelot wheel adjacency (same key, relative major/minor, +-1 wheel step).

## 3-Point Handoff Curves & Web Audio Chain

- Every `AutoMixPlan` defines `triggerAtOutgoingSec`, `handoffOutgoingSec`, `outgoingEndSec`, and `handoffProgressRatio` (`0.25..0.75`).
- `audioEngine.ts` renders 128-step handoff-centered curves for deck gain, low-shelf EQ (`mixEqA`/`B`), high-pass sweep (`mixHpfA`/`B`), and the Echo-Out Delay Bus (`mixEchoSendA`/`B` -> `echoDelayNode` -> `echoFilterNode` -> `echoFeedbackNode` -> `clarityLow`).

## Pre-Execution Verification (`LumenTransitionQualityEvaluator`)

Before playback schedules any transition:
1. Rejects/clamps tempo stretch `> 3.2%`.
2. Shortens sustained vocal collisions (`vocalCollisionPenalty > 0.58` with `durationSec > 3.0s`) into `'short-echo'` or `'phrase-cut'`.
3. Downgrades `'beat-blend'` / `'bass-swap'` if `beatAlignmentConfidence < 0.34`.
4. Computes combined overlap peak headroom (using actual in-memory transient PCM buffers when available) and trims `gainCompensationDb` so combined overlap peak stays `<= 0.98`, while checking for unintended silence gaps.
