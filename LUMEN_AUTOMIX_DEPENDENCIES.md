# Lumen AutoMix — Dependencies & Platform Requirements

## Zero New Third-Party Runtime Packages Required

AutoMix `v2.0.0` was implemented entirely with Lumen's existing web, Electron, and Android dependencies — no new npm packages or native Maven libraries were added.

## Desktop / Web Runtime Stack

- **Web Audio API** (native Chromium / Electron):
  - `AudioContext`, `MediaElementAudioSourceNode`, `GainNode`, `BiquadFilterNode` (lowshelf + highpass), `DelayNode` (Echo-Out bus), `DynamicsCompressorNode`, `AnalyserNode`, `ScriptProcessorNode` (continuous 14 s live capture tap).
- **TypeScript / Vite**:
  - `tsconfig.json` updated with `"allowImportingTsExtensions": true` (`noEmit: true`, `moduleResolution: "bundler"`) so pure DSP/planner modules run directly under Node.js v24 `--experimental-strip-types` without a separate transpilation step.

## Android Native Runtime Stack

- **AndroidX Media3 ExoPlayer `1.5.1`**:
  - Dual `ExoPlayer` instances coordinated by `LumenAutoMixCoordinator.java`.
  - `PlaybackParameters` for conservative pitch-preserving tempo adjustments (`+-3%`).
  - `SimpleCache` (160 MB via `LumenMediaCacheHolder.java`) for data-efficient stream reuse.
- **Android AudioFX (`android.media.audiofx.Equalizer`)**:
  - Per-deck low-band millibel attenuation for native bass-swap transitions.
- **Capacitor Bridge (`LumenAudio`)**:
  - `executeAutoMixTransition`, `onAutoMixEvent`, and `onAutoMixRequested` (for home-screen widgets).
