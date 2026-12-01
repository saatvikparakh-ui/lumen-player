# Lumen AutoMix — Android Integration

## Native Media3 Dual-ExoPlayer Engine

Android playback uses Capacitor (`LumenAudio` plugin) backed by **Media3 ExoPlayer `1.5.1`** (`android/app/src/main/java/com/lumen/music/LumenAutoMixCoordinator.java` and `LumenPlaybackService.java`).

- **Dual-Deck Handoff (`LumenAutoMixCoordinator.java`)**:
  - Prepares a secondary `ExoPlayer` deck (`deckIn`) with `entryPositionMs`, clamped `PlaybackParameters(safeTempo, preservePitch ? 1.0f : safeTempo)`, and initial volume `0f`.
  - Shares Lumen's 160 MB `SimpleCache` (`LumenMediaCacheHolder.java`) so prewarmed/cached tracks avoid redundant cellular data usage.
  - Executes equal-power or DJ S-curve (`"dj_s_curve"`) volume envelopes across `durationMs` (`800 ms .. 12000 ms`) with `gainCompensationLinear` clamped to `[0.55, 1.15]`.
  - Attaches Android `Equalizer` instances (`outgoingMixEq`, `incomingMixEq`) when `enableBassSwapEq` is enabled, sweeping outgoing low band down (`0 -> -900 mB`) and incoming low band up (`-1050 mB -> 0`).
  - Smoothly relaxes `PlaybackParameters` from `safeTempo` back to `1.0f` during the final 40% of the blend, then promotes `deckIn` as the active player and releases the outgoing deck.
- **Event & Diagnostics Bridge (`LumenAutoMixService.ts`)**:
  - `LumenAudio.addListener('onAutoMixEvent', ...)` tracks native `mixing`, `completed`, `cancelled`, and `error` stages, advancing queue state exactly once via `AudioEngine.handleNativeAutoMixCompleted(target)` and updating `TransitionDiagnosticsRecord`.
  - `LumenAudio.addListener('onAutoMixRequested', ...)` handles **Mix Next** triggers from Android home-screen widgets (`NowPlayingWidgetProvider` and `CompactWidgetProvider`).

## Mobile UI Surfaces

- **Mix Next Button**: Preserved beside Rate in the mobile mini-player, `MobilePlayerCard.tsx`, and Android home-screen widgets.
- **Mode Selection**: Shares the exact same persisted `automixStyle` setting (`'intelligent' | 'smooth'`) via `audioSettingsStorage.ts`.
