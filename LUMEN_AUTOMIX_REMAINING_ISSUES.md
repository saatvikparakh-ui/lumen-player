# Lumen AutoMix — Known Limitations & Remaining Scope

This document accurately records platform, streaming, DSP, and verification boundaries as shipped in **v1.2.0 (`versionCode 17`)**.

---

## 1. Streaming & Source Restrictions

- **CORS-Blocked Remote Audio on Desktop/Web:** When a third-party streaming CDN omits `Access-Control-Allow-Origin` headers, browser `fetch(..., { Range: 'bytes=0-737279' })` and `WebAudio` `createMediaElementSource` cross-origin PCM inspection are constrained by Chromium CORS policy. When Range decoding fails, `AudioAnalyzerService` falls back cleanly to an active `AnalyserNode` live time-domain snapshot or honest `metadata_only` planning (`equal_power_crossfade` without fabricating BPM or key scores).
- **Partial Window vs. Full-Track Outros:** For remote HTTP streams, both Desktop Range fetches (`720 KB`) and Android `MediaExtractor` (`maxSeconds: 20`) intentionally analyze the opening window so memory and bandwidth remain bounded and tracks never download in duplicate. Beat grids extrapolate through track duration when tempo confidence is `>= 0.38`; however, songs with major mid-song tempo changes or gradual ritardando outros can drift relative to the opening beat period, and outro vocal ratios are only sampled directly for `full_pcm` local/blob sources (`SILENCE_END` / trailing 12s RMS).
- **Protected / Single-Stream Constraints:** Encrypted or restricted third-party media is never bypassed; if dual-deck buffering cannot initialize within timeout guards (Desktop 2.2s, Android 3.0s), AutoMix falls back safely to standard track advance or cancels without silencing active playback.

---

## 2. Platform DSP & Native ExoPlayer Scope

- **No Dynamic Low-Shelf Bass Swap on Android ExoPlayer:** Desktop Web Audio drives dedicated per-deck `BiquadFilterNode` low-shelf filters (`mixEqA`/`mixEqB` at `115 Hz`, sweeping `-7.5 dB` / `-9.0 dB`). On Android, `LumenAutoMixCoordinator` executes dual-ExoPlayer equal-power cosine/sine volume envelopes and pitch-preserving `PlaybackParameters` tempo matching (`±3%` glide back to `1.0x`), without attaching per-deck Android `Equalizer` sub-bass filter sweeps (Android `Equalizer` / custom `AudioProcessor` graph per transient secondary player is deferred for a later native DSP pass).
- **Variable Frame-Rate Mobile Timer Envelope:** Android gain automation steps on `30 ms` `MainLooper` handler ticks (vs sample-accurate C++ `AudioParam.setValueCurveAtTime` on Desktop Chromium). Extreme UI-thread stalls can introduce millisecond-scale step jitter during the transition ramp.
- **Native Hardware / Physical Device Listening Pass Pending:** Compilation of `LumenAutoMixCoordinator.java`, `LumenPlaybackService.java`, and `LumenAudioPlugin.java` against `androidx.media3:media3-exoplayer:1.5.1` succeeded cleanly in Gradle (`app-debug.apk`), while real-world handset playback behavior (AudioFocus handoff under incoming notifications/calls, Bluetooth headphones latency, background Doze screen-off mixes) awaits field validation on the user's phone.
- **No Uncompressed Waveform Seeking Previews / Beat-Marker Timeline Editor:** Mix Next exposes real-time state pills and tooltip descriptions rather than a visual DJ waveform scrubber UI.
