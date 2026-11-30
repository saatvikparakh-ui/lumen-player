# Lumen AutoMix — Android Native Media3 Architecture

Native Android dual-deck execution runs against **AndroidX Media3 `1.5.1`** inside `com.lumen.music`.

---

## 1. Key Native Components

1. **[`LumenAutoMixCoordinator.java`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/android/app/src/main/java/com/lumen/music/LumenAutoMixCoordinator.java)**
   - **Secondary Deck (`incomingPlayer`):** Instantiated with `ExoPlayer.Builder(context)` and `.setAudioAttributes(attrs, false)` so fading in the second track never triggers `AUDIOFOCUS_LOSS` against the outgoing primary player. Configured with `DefaultLoadControl(4000, 18000, 180, 150)` and `SeekParameters.CLOSEST_SYNC`.
   - **Pitch-Preserving Tempo Matching:** Applies `new PlaybackParameters(clampedRatio, preservePitch ? 1.0f : clampedRatio)` (`clampedRatio` bounded in `[0.95, 1.05]`), gliding linearly back to `(1.0f, 1.0f)` across `60%..100%` of the transition window.
   - **Native Dual-Deck `Equalizer` Bass Swap (`attachBassSwapEq`):** When `enableBassSwapEq` is enabled, attaches temporary `android.media.audiofx.Equalizer` instances to `outgoingPlayer.getAudioSessionId()` and `deckIn.getAudioSessionId()`, attenuating outgoing bands `0`/`1` down to `-900 mB` while releasing incoming bands from `-1050 mB -> 0 mB`, then releasing both cleanly upon completion/cancellation while restoring `studioEq`.
   - **16 ms S-Curve / Constant-Power Envelope Loop:** Runs a `16 ms` `MainLooper` envelope supporting both `dj_s_curve` and constant-power `cos`/`sin` ramps with `3000 ms` `STATE_READY` guard and generation-token (`AtomicInteger opGen`) cancellation.
   - **Window-Seekable In-Memory PCM Decoder (`decodeWindowedMonoPcm`):** Uses `MediaExtractor.seekTo(startOffsetSec * 1_000_000L, SEEK_TO_CLOSEST_SYNC)` + `MediaCodec` to decode both intro (`startOffsetSec = 0`) and outro tail (`startOffsetSec = duration - 24`) windows strictly into in-memory downsampled mono `float[]` buffers (~11,025 Hz, capped at `240,000` samples) without writing audio files to disk.

2. **[`LumenPlaybackService.java`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/android/app/src/main/java/com/lumen/music/LumenPlaybackService.java)**
   - Maintains `masterUserVolume` and active `primaryPlayerListener` + `ForwardingPlayer` wrapper so MediaSession notifications, lock screen metadata, and home widgets track the promoted deck without rebuilding the foreground service.
   - **Atomic Deck Promotion (`promoteAutoMixDeck`):** Upon transition completion, swaps `player` to the promoted incoming `ExoPlayer`, detaches `primaryPlayerListener` from the old player (stopped/released cleanly), attaches listeners and re-binds `mediaSession.setPlayer(forwardingPlayer)`, requests `AUDIOFOCUS_GAIN` on the promoted player (`setAudioAttributes(..., true)`), sets normalized `masterUserVolume`, and refreshes notifications and Android widgets.
   - **Conflict Protection:** Any manual `playTrack`, `pause`, `seekTo`, `prev`, or `next` immediately cancels any active AutoMix coordinator transition and restores full `masterUserVolume`.

3. **[`LumenAudioPlugin.java`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/android/app/src/main/java/com/lumen/music/LumenAudioPlugin.java) & [`nativeAudioBridge.ts`](file:///c:/Users/kenis/OneDrive/Desktop/saatvik/project%201/lumen/src/services/nativeAudioBridge.ts)**
   - Exposed Capacitor `@PluginMethod`s: `prepareAutoMixDeck`, `executeAutoMixTransition`, `cancelAutoMixTransition`, `analyzeTrackAudio`.
   - Emits `onAutoMixEvent` (`preparing`, `mixing`, `completed`, `cancelled`, `error`) consumed by `LumenAutoMixService` and forwarded to `AudioEngine.handleNativeAutoMixCompleted()`.
