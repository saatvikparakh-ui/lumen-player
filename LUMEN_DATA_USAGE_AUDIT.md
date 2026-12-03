# Lumen Data Usage Audit

## 1. Scope & Inspected Components

This audit covers Lumen's client, server, and Android native networking paths:

- **Stream Resolution & Playback:** `src/services/clientStreamResolver.ts`, `src/services/streamingService.ts`, `src/services/audioEngine.ts`, `src/services/nativeAudioBridge.ts`, `android/app/src/main/java/com/lumen/music/LumenPlaybackService.java`, `android/app/src/main/java/com/lumen/music/LumenAudioPlugin.java`
- **Catalog & Search:** `src/services/artistService.ts`, `server.cjs`, `searchEngine.cjs`
- **Artwork Rendering:** `src/components/common/CoverImage.tsx`, `src/services/network/artworkManager.ts`
- **Offline Vault:** `src/services/offline/offlineDownloadService.ts`, `src/services/offline/offlineDownloadStore.ts`
- **AutoMix:** `src/services/automix/audioAnalyzerService.ts`, `src/services/automix/lumenAutoMixService.ts`

## 2. Baseline Network Consumption by User Action

| User Action | Primary Network Consumers | Baseline Inefficiencies Identified |
|---|---|---|
| **App Launch** | Auth/Firebase hydration, OTA manifest check, initial recommendation shelves, cover art thumbnails | `CoverImage.tsx` defaulted to `size = 600` even for 40–48 px row thumbnails (~65–80 KB each instead of ~8–12 KB at 150 px). |
| **Searching Songs** | Parallel queries across iTunes, JioSaavn, and Deezer via `ArtistService.searchProgressive` | Zero TTL caching for repeated identical queries; typing/re-opening the same search re-queried all 3 remote providers. |
| **Opening Playlists / Artist Profiles** | Cover art grids + catalog metadata | Full-size 500–600 px cover URLs fetched for compact list rows; no Data Saver downsizing cap. |
| **Playing a Song** | JioSaavn CDN AAC stream (`_96.mp4`, `_160.mp4`, `_320.mp4`) | No separate Wi-Fi vs. Mobile Data quality policy, no Android `ConnectivityManager` / System Data Saver check, and no hysteresis to prevent flapping. |
| **Skipping / Mix Next** | Next-track stream resolution + AutoMix windowed PCM analysis | Speculative preloading ran regardless of metered cellular state or Android Data Saver restrictions. |
| **Offline Downloads** | App-private `.lmn` downloads in `offlineDownloadService.ts` | No cellular Wi-Fi-only gate; downloads started immediately even on metered mobile data. |
| **Background / Social** | Firestore listeners (Friends, Pass the Aux) | Needed explicit policy flags (`allowBackgroundSocialPolling`, `allowSpeculativePreload`) tied to Data Saver state. |

## 3. Data Usage Categories & Accounting

`LumenDataUsageMonitor` (`src/services/network/dataUsageMonitor.ts`) now separates real observed network traffic into five categories:

1. **Audio** (`audioBytes`) — resolved stream transfers and playback bitrate rate estimates (`MB/hr` derived strictly from active bitrate or observed duration).
2. **Artwork** (`artworkBytes`) — cover art fetches & responsive sizing cache hits/misses.
3. **Catalog** (`catalogBytes`) — search queries, artist metadata, and album fetches.
4. **Social** (`socialBytes`) — friends, shares, and Pass the Aux sync traffic.
5. **Other** (`otherBytes`) — auxiliary requests.

On Android, `LumenAudioPlugin.getNetworkAndTrafficStats()` additionally reports real OS-level UID totals (`TrafficStats.getUidRxBytes` / `getUidTxBytes`) alongside `ConnectivityManager` metered and System Data Saver (`RESTRICT_BACKGROUND_STATUS_ENABLED`) flags.
