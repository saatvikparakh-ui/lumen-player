# Lumen Smart Streaming Architecture

## 1. Overview

`LumenStreamingQualityManager` (`src/services/network/streamingQualityManager.ts`) governs streaming bitrate selection, artwork resolution caps, speculative preloading, and cellular offline download gating across Desktop, Web, and Android.

## 2. Quality Profiles & Honest Provider Mapping

Lumen's JioSaavn CDN resolution pipeline exposes three genuine, permitted AAC variants (`96 kbps`, `160 kbps`, `320 kbps`). Lumen **never** fabricates unavailable bitrates, rewrites unauthorized URLs, or transcodes high-bitrate audio locally to claim bandwidth savings.

| User Profile | Target Tier | Honest Mapped Bitrate | Approx. Audio Data Rate |
|---|---|---|---|
| **Data Saver** | `low` | `96 kbps` (lowest permitted CDN variant) | ~42.2 MB/hr |
| **Normal** | `low` | `96 kbps` | ~42.2 MB/hr |
| **High** | `balanced` | `160 kbps` | ~70.3 MB/hr |
| **Very High** | `high` | `320 kbps` | ~140.6 MB/hr |
| **Automatic** | Dynamic | `96` / `160` / `320 kbps` | Network-dependent |

## 3. Automatic Mode & Hysteresis

`selectStreamingQualityPolicy()` is a pure, deterministic policy function evaluated on every resolution:

- **Android System Data Saver (`RESTRICT_BACKGROUND_STATUS_ENABLED`) or in-app Mobile Data Saver:** Forces `data_saver` (`96 kbps`), caps artwork at `250 px`, disables speculative preloading, and pauses non-essential background social polling.
- **Unmetered Wi-Fi:** Applies `wifiQuality` (default `very_high` → `320 kbps`). In `automatic` mode on healthy Wi-Fi, selects `320 kbps`.
- **Cellular / Metered Networks:** Applies `cellularQuality` (default `automatic` → `96 kbps`) and disables speculative next-track preloading.
- **Poor Connectivity / Rebuffering:** If `effectiveType` is `2g` / `slow-2g`, `downlinkMbps < 1.2`, or `recentRebuffers >= 2`, steps down to `96 kbps`.
- **Hysteresis (15-second hold):** In `automatic` mode, brief network fluctuations within 15 seconds of the last tier change are held steady unless emergency rebuffering (`recentRebuffers >= 2`) occurs.

## 4. Native Android Network Bridge

`LumenAudioPlugin.getNetworkAndTrafficStats()` (`android/app/src/main/java/com/lumen/music/LumenAudioPlugin.java`) queries:

- `ConnectivityManager.getActiveNetwork()` & `NetworkCapabilities` (`TRANSPORT_WIFI`, `TRANSPORT_CELLULAR`, `TRANSPORT_ETHERNET`, `NET_CAPABILITY_NOT_METERED`, `getLinkDownstreamBandwidthKbps()`).
- `ConnectivityManager.isActiveNetworkMetered()` and `getRestrictBackgroundStatus()`.
- `TrafficStats.getUidRxBytes(Process.myUid())` and `TrafficStats.getUidTxBytes(Process.myUid())`.
