# Lumen Network Optimizations

## 1. Responsive Artwork Pipeline (`LumenArtworkManager`)

Implemented in `src/services/network/artworkManager.ts` and wired into `src/components/common/CoverImage.tsx`:

- **Context-Aware Sizing:** Maps UI usage (`thumbnail`, `card`, `player`, `fullscreen`) to right-sized dimensions (`150 px` for list thumbnails, `300 px` for cards, `500–600 px` for full covers).
- **CDN URL Dimension Rewriting:** Safely rewrites supported CDN size tokens (`mzstatic.com` `{w}x{h}bb` and `saavncdn.com` `-500x500` / `-150x150`) to avoid downloading 600 px images into 40 px list rows.
- **Data Saver Cap:** When **Mobile Data Saver** or **Artwork Data Saving** is enabled, caps requested covers at `250 px` and skips redundant background cover-healing fetches.
- **In-Memory URL Cache & Accounting:** Deduplicates repeated cover URL transforms and records cache hits/misses into `LumenDataUsageMonitor`.

## 2. Catalog & Search Caching

Implemented in `src/services/artistService.ts`:

- **5-Minute TTL Search Cache:** `ArtistService.searchProgressive` caches normalized query results for 5 minutes (up to 60 entries) so repeated searches return immediately with zero network requests and log a cache hit in `LumenDataUsageMonitor`.
- **Popular-First Ranking Preserved:** Cache stores the already-ranked, popularity-descending results used by both the main search bar and the Queue carousel search.

## 3. Cellular-Safe Offline Downloads

Implemented in `src/services/offline/offlineDownloadService.ts`:

- **Wi-Fi Only by Default:** `LumenStreamingQualityManager.canDownloadOfflineNow()` blocks cellular downloads unless the user explicitly enables **Download Over Mobile Data**.
- **Strict Separation of Vault vs. Temporary Cache:** Clearing temporary app caches or resetting network counters never touches the user's app-private offline `.lmn` vault.

## 4. Stream Resolution Integration

Implemented in `src/services/clientStreamResolver.ts`:

- Consults `LumenStreamingQualityManager.getDecision()` for every track resolution, passing the resolved bitrate tier (`low` / `balanced` / `high`) to the CDN variant selector and reporting active bitrate + cache hits to `LumenDataUsageMonitor`.

## 5. Repository Declutter

Removed 433.3 MB of stale root build binaries and superseded SQL scripts (`Lumen-Desktop-Windows.zip`, `Lumen-Setup.exe`, `Lumen.apk`, `supabase_part1_tables.sql`, `supabase_part2_realtime.sql`, `supabase_schema.sql`, `generate-icons.ps1`) while preserving all active schemas (`supabase_setup_all.sql`, `supabase_automix_cache.sql`) and `ota-live/Lumen.apk`.
