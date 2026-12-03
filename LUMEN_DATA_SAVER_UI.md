# Lumen Data Saver UI & Network Inspector

## 1. Settings Location

All Smart Data Saver controls and telemetry live inside **Settings → Playback → Smart Data Saver & Streaming Quality** (`src/components/views/SettingsHubModal.tsx`), styled to match Lumen's Liquid Glass aesthetic.

## 2. User-Facing Controls

1. **Live Network & Bitrate Badges:** Displays current connection type (`Wi-Fi`, `Mobile Data`, `Offline`, `Metered`) and the active resolved bitrate (`96 kbps`, `160 kbps`, or `320 kbps`) along with the human-readable policy reason.
2. **Mobile Data Saver Toggle:** Single master switch that enforces the lowest permitted bitrate (`96 kbps`), caps artwork at `250 px`, and pauses speculative preloading. Displays an `OS DATA SAVER ON` badge when Android System Data Saver is active.
3. **Wi-Fi Streaming Quality Selector:** `Auto`, `Saver (96k)`, `Normal (96k)`, `High (160k)`, `Very High (320k)`.
4. **Mobile Data Quality Selector:** Independent `Auto`, `Saver (96k)`, `Normal (96k)`, `High (160k)`, `Very High (320k)` selector for cellular/metered connections.
5. **Download Over Mobile Data Toggle:** Default **OFF** (Wi-Fi only) to prevent accidental cellular vault downloads.
6. **Artwork Data Saving Toggle:** Caps artwork at `150–250 px` even when streaming audio at higher quality.

## 3. Real Data Usage Overview & DEV NETWORK INSPECTOR

- **Session Data Usage Card:** Shows real observed bytes for **Audio**, **Artwork**, **Catalog / API**, and **Est. Rate (MB/hr)**, plus a **Reset** button. On Android, also displays real OS-level **Android OS UID Rx / Tx** bytes from `TrafficStats`.
- **Collapsible DEV NETWORK INSPECTOR:** Hidden by default behind a compact toggle (`DEV NETWORK INSPECTOR (N REQ • M CACHE HITS)`). Expands to show network type, metered/OS Data Saver flags, resolved tier, artwork cap, preload policy, cache hits/misses, duplicates avoided, rebuffer count, and the 8 most recent observed requests.
