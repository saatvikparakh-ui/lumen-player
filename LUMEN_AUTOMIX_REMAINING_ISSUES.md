# Lumen AutoMix — Known Limitations & Remaining Scope

This document accurately records platform, streaming, DSP, and verification boundaries as shipped in **v1.2.1 (`versionCode 18`)**.

---

## 1. Streaming & Source Restrictions

- **CORS-Blocked Remote Audio on Desktop/Web:** When a third-party streaming CDN omits `Access-Control-Allow-Origin` headers, browser `fetch(..., { Range: 'bytes=0-737279' })` and `WebAudio` `createMediaElementSource` cross-origin PCM inspection are constrained by Chromium CORS policy. When Range decoding fails, `AudioAnalyzerService` falls back cleanly to active `AnalyserNode` live time-domain snapshotting (`sampleLiveTimeDomainBuffer` + `estimateLiveNextBeatSec`) or honest `metadata_only` planning (`equal_power_crossfade` without fabricating BPM or key scores).
- **MP4/AAC Container Seeking Constraints on Remote Tail Ranges:** Remote HTTP byte-range tail slices (`bytes=end-tail`) without an initial `moov` header atom cannot be independently decoded in browser `decodeAudioData`. Consequently, full dual-window outro extraction (`mergeOutroAnalysis`) executes reliably on decoded full-track Desktop buffers and Android `MediaExtractor.seekTo(...)` native streams, while remote streaming Desktop playback relies on real-time `AnalyserNode` phase locking (`estimateLiveNextBeatSec`) right before firing transitions.
- **Protected / Single-Stream Constraints:** Encrypted or restricted third-party media is never bypassed; if dual-deck buffering cannot initialize within timeout guards (Desktop 2.2s, Android 3.0s), AutoMix falls back safely to standard track advance or cancels without silencing active playback.

---

## 2. Platform DSP & Native ExoPlayer Scope

- **Android Equalizer HAL Support Varies by OEM:** On Android, `LumenAutoMixCoordinator` attaches temporary per-deck `android.media.audiofx.Equalizer` low-band sweeps (`-900 mB` / `-1050 mB`) wrapped in defensive exception handling and releases `studioEq` briefly to avoid session conflicts. Some OEM audio HALs restrict simultaneous multi-session `Equalizer` effects over specific Bluetooth offloaded stacks; on those devices, Android gracefully degrades to pure `16 ms` dual-deck equal-power / S-curve volume fades + `PlaybackParameters` tempo matching without failing playback.
- **Desktop Sample-Accurate vs. Android MainLooper Scheduling:** Desktop Chromium executes sample-accurate Web Audio `AudioParam.setValueCurveAtTime` and continuous `BiquadFilterNode` sweeps (`mixEqA`/`mixEqB` + `mixHpfA`/`mixHpfB`), whereas Android volumes and EQ steps advance on a `16 ms` `MainLooper` handler loop.
- **Native Hardware / Interactive UI Inspection Pending:** Gradle `app-debug.apk` and Windows `Lumen-Setup.exe` built cleanly; live phone testing of `MixNextStatusHud`, the redesigned `TopDynamicIsland`, and multi-genre transitions awaits interactive runs on desktop & Android devices.
