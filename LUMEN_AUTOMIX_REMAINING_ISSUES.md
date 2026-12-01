# Lumen AutoMix — Known Limitations & Remaining Issues

## Honest Technical Boundaries

1. **Headless Automated Verification vs. Real-Device Listening**:
   - The `v2.0.0` DSP, cue-point, and planner test suite (`30/30` passing) validates synthetic rhythmic/tonal PCM, silence, vocal-ratio, clipping, and live-offset benchmarks. Perceptual fine-tuning on diverse real-world mastered tracks (acoustic rubato, live concert recordings, spoken-word intros) should still be verified by ear on physical Desktop and Android speakers/headphones.

2. **Web Audio `ScriptProcessorNode` Deprecation**:
   - Desktop continuous live capture (`getContiguousLiveAudioCapture`) currently uses `ScriptProcessorNode(2048, 1, 1)` for maximum compatibility across Electron and Capacitor WebViews without requiring separate `AudioWorklet` asset bundling. Migrating this tap to an `AudioWorkletProcessor` is a clean future optimization to move ring-buffer writes off the main renderer thread.

3. **Android Echo-Out & High-Pass Filter Parity**:
   - Desktop Web Audio executes full low-shelf bass swap, swept outgoing HPF (`mixHpfA`/`B`), and the beat-synced Echo-Out Delay Bus (`mixEchoSendA`/`B`).
   - Android native `LumenAutoMixCoordinator.java` executes dual-ExoPlayer volume S-curves, pitch-preserving `PlaybackParameters`, and `android.media.audiofx.Equalizer` bass-swap, but does not yet implement a custom Media3 `AudioProcessor` for swept HPF or beat-synced echo-out tails.

4. **Android Live-Audio Tap on Unanalyzed Remote Streams**:
   - When remote CDN streams cannot be fetched/decoded into PCM on Android due to CORS or provider restrictions, Android falls back honestly to `metadata_only` (`smooth-crossfade`) rather than guessing beat grids.

5. **HTML5 Audio Startup Jitter**:
   - Even with `prewarmDesktopNextDeck` and a `0.16 s` lookahead window, OS audio driver wake latency can introduce slight millisecond variance on cold desktop decks. Actual measured `timingErrorMs` is surfaced transparently in the **DEV MIX INSPECTOR**.
