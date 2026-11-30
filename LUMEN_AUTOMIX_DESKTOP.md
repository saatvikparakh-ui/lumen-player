# Lumen AutoMix — Desktop Audio Engine & Web Audio DSP

Desktop dual-deck execution lives inside [`audioEngine.ts`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/src/services/audioEngine.ts).

---

## 1. Dual-Deck Web Audio Processing Chain

Both HTML5 `<audio>` elements (`audioA` and `audioB`) route through dedicated per-deck Web Audio gain, bass-swap EQ, and high-pass clearing filters before converging into the shared mastering stage:

```text
audioA ──▶ sourceA ──▶ gainA ──▶ mixEqA (130 Hz lowshelf) ──▶ mixHpfA (20..280 Hz HPF) ─┐
                                                                                          ├──▶ clarityLow/Mid/High ──▶ 10-band EQ ──▶ compressor ──▶ masterGain ──▶ analyser ──▶ Karaoke Engine ──▶ ctx.destination
audioB ──▶ sourceB ──▶ gainB ──▶ mixEqB (130 Hz lowshelf) ──▶ mixHpfB (20..280 Hz HPF) ─┘
```

- Preserves Studio Clarity (`clarityFilters`), 10-band EQ (`eqFilters`), loudness normalization (`compressorNode`), master gain, sidebar visualizer (`analyserNode`), and live Karaoke vocal removal (`KaraokeAudioEngine`).
- Legacy tail `checkCrossfade()` automatically suppresses itself whenever `this.isAutomix === true` so automatic AutoMix and manual `Mix Next` own deck transitions exclusively without fighting legacy crossfade timers.

---

## 2. Sample-Accurate Transition Execution (`executeDesktopAutoMixTransition`)

1. **Pre-Warming & Buffer Preparation (`prewarmDesktopNextDeck`):** Resolves incoming URL via existing `resolveTrackStreamForAutoMix` -> `PlaybackResolver.resolvePlayback`, loads `incomingAudio` during `WAITING_FOR_BEAT` / pre-outro (`~18s` remaining), applies `preservesPitch = true` and `playbackRate = plan.tempoRatio`, and seeks early to `plan.incomingEntrySec`.
2. **96-Step Gain Curves (`dj_s_curve` / `equal_power`):** Computes `cos`/`sin` constant-power or raised-cosine S-curve gain contours across `96` points, scheduled with `AudioParam.setValueCurveAtTime(..., ctx.currentTime + scheduleDelaySec, fadeSec)` (`scheduleDelaySec` `0.025–0.32s`).
3. **Dual-Band Dynamic EQ + High-Pass Sweep:** Automates `mixEq` (`130 Hz` low-shelf: `-9.5 dB` out / `-10.5 dB -> 0 dB` in) alongside `mixHpf` (`28 Hz -> plan.outgoingHighPassHz` exponential ramp on outgoing tail) to eliminate double-kick mud.
4. **Tempo Relaxation & Atomic Handoff:**
   - If `plan.tempoRatio !== 1.0`, `incomingAudio.playbackRate` glides linearly back to `1.0` between `60%` and `100%` overlap progress.
   - At `45%` progress, `commitAutoMixQueueAdvance(incomingTrack.id)` pops/advances the active queue exactly once (`priorityQueue`, normal/shuffle `queue`, `repeat === 'all'`, or `autoplayQueue`), updates `MediaSession`, and notifies UI subscribers.
   - At `100%` progress, pauses/resets the outgoing deck (`playbackRate = 1.0`), resets `mixEq` gains to `0 dB`, and invokes `onComplete()`.
5. **Safe Cancellation:** User pauses, seeks (`> 3.5s` delta during wait), track changes, manual next/prev, or second click on `Mix Next` invoke `cancelDesktopAutoMixTransition()`, canceling scheduled `AudioParam` curves, resetting gains and `mixEq` to `0 dB`, and keeping the outgoing track uninterrupted.
