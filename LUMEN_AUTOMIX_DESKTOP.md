# Lumen AutoMix — Desktop Audio Engine & Web Audio DSP

Desktop dual-deck execution lives inside [`audioEngine.ts`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/src/services/audioEngine.ts).

---

## 1. Dual-Deck Web Audio Processing Chain

Both HTML5 `<audio>` elements (`audioA` and `audioB`) route through dedicated per-deck Web Audio gain and bass-swap EQ nodes before converging into the shared mastering stage:

```text
audioA ──▶ sourceA ──▶ gainA ──▶ mixEqA (115 Hz lowshelf) ─┐
                                                             ├──▶ clarityLow/Mid/High ──▶ 10-band EQ ──▶ compressor ──▶ masterGain ──▶ analyser ──▶ Karaoke Engine ──▶ ctx.destination
audioB ──▶ sourceB ──▶ gainB ──▶ mixEqB (115 Hz lowshelf) ─┘
```

- Preserves Studio Clarity (`clarityFilters`), 10-band EQ (`eqFilters`), loudness normalization (`compressorNode`), master gain, sidebar visualizer (`analyserNode`), and live Karaoke vocal removal (`KaraokeAudioEngine`).
- Legacy tail `checkCrossfade()` automatically suppresses itself whenever `this.isAutomix === true` so automatic AutoMix and manual `Mix Next` own deck transitions exclusively without fighting legacy crossfade timers.

---

## 2. Sample-Accurate Transition Execution (`executeDesktopAutoMixTransition`)

1. **Buffer Preparation:** Resolves the incoming URL via existing `resolveTrackStreamForAutoMix` -> `PlaybackResolver.resolvePlayback`, loads `incomingAudio`, applies `preservesPitch = true` and `playbackRate = plan.tempoRatio`, seeks to `plan.incomingEntrySec`, and awaits `canplay` / `loadeddata` (2.2s timeout guard).
2. **64-Step Equal-Power Gain Curves:** Computes `cos(u * π/2)` for `outgoingGain` and `sin(u * π/2) * gainLinearTrim` for `incomingGain`, scheduled with `AudioParam.setValueCurveAtTime(..., ctx.currentTime + 0.03, fadeSec)`.
3. **Dynamic Bass-Swap EQ:** Automates `mixEq` low-shelf filters:
   - Outgoing `mixEq` ramps linearly from `0 dB` down to `plan.outgoingBassCutDb` (`-7.5 dB`) over `0.65 * fadeSec`.
   - Incoming `mixEq` starts at `plan.incomingBassStartDb` (`-9.0 dB`) and restores cleanly to `0 dB` over `0.85 * fadeSec`.
4. **Tempo Relaxation & Atomic Handoff:**
   - If `plan.tempoRatio !== 1.0`, `incomingAudio.playbackRate` glides linearly back to `1.0` between `60%` and `100%` overlap progress.
   - At `45%` progress, `commitAutoMixQueueAdvance(incomingTrack.id)` pops/advances the active queue exactly once (`priorityQueue`, normal/shuffle `queue`, `repeat === 'all'`, or `autoplayQueue`), updates `MediaSession`, and notifies UI subscribers.
   - At `100%` progress, pauses/resets the outgoing deck (`playbackRate = 1.0`), resets `mixEq` gains to `0 dB`, and invokes `onComplete()`.
5. **Safe Cancellation:** User pauses, seeks (`> 3.5s` delta during wait), track changes, manual next/prev, or second click on `Mix Next` invoke `cancelDesktopAutoMixTransition()`, canceling scheduled `AudioParam` curves, resetting gains and `mixEq` to `0 dB`, and keeping the outgoing track uninterrupted.
