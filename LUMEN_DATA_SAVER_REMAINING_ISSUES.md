# Lumen Data Saver — Remaining Issues & Honest Limitations

## 1. Provider Bitrate Floor (96 kbps)

- Lumen's primary JioSaavn CDN pipeline provides `96 kbps`, `160 kbps`, and `320 kbps` AAC streams.
- A genuine `24–64 kbps` HE-AAC/Opus stream is **not** exposed by the upstream provider. In compliance with Lumen's honesty policy, **Data Saver** maps transparently to `96 kbps` (the lowest permitted variant) rather than fabricating a bitrate label or transcoding locally.

## 2. Browser / WebView Byte Accounting vs. Android OS `TrafficStats`

- In standard desktop/browser environments, cross-origin `<audio>` and `<img>` elements without `Timing-Allow-Origin` headers do not expose exact wire-level byte sizes to JavaScript (`ResourceTiming.transferSize === 0`).
- `LumenDataUsageMonitor` tracks observed API/catalog transfers and active bitrate estimates on Desktop/Web, while Android native builds additionally report true OS-level process bytes via `TrafficStats.getUidRxBytes` / `getUidTxBytes`.

## 3. On-Device Cellular Field Testing Pending

- Automated TypeScript unit tests, Vite production bundling, and Android Gradle Java compilation are verified in this environment.
- Live physical-device cellular soak testing (measuring real carrier handoffs between 5G/4G/Wi-Fi and long-session `TrafficStats` deltas over 1+ hour) requires a physical Android device with an active SIM and should be validated after installing the next APK build.

## 4. ExoPlayer Dynamic LoadControl Re-Instantiation

- `LumenPlaybackService.java` uses a tuned `DefaultLoadControl` for reliable background playback. Dynamically swapping `LoadControl` parameters mid-stream without recreating `ExoPlayer` is a Media3 limitation; future work can evaluate a custom `LoadControl` subclass that adjusts `maxBufferUs` live when `ConnectivityManager` switches between Wi-Fi and cellular.
