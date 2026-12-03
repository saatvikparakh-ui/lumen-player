import { LumenStreamingQualityManager } from './streamingQualityManager.ts';
import { LumenDataUsageMonitor } from './dataUsageMonitor.ts';

const MAX_CACHE_ENTRIES = 600;

export function computeResponsiveArtworkSize(
  requestedSize: number,
  className = '',
  maxAllowedPx?: number
): number {
  const cap = maxAllowedPx ?? LumenStreamingQualityManager.getDecision().artworkMaxPx;
  const cls = className || '';

  // Detect small track thumbnails (<= 64px CSS) -> never fetch 600x600 for tiny song rows!
  let target = requestedSize || 600;
  if (/\b(w-8|w-9|w-10|w-11|w-12|w-14|h-8|h-9|h-10|h-11|h-12|h-14)\b/.test(cls) && target > 150) {
    target = 150;
  } else if (/\b(w-16|w-20|w-24|w-28|w-32|w-36|w-40)\b/.test(cls) && target > 300) {
    target = 300;
  }

  return Math.max(100, Math.min(target, cap));
}

/**
 * Rewrites supported CDN artwork URLs (Apple/iTunes & JioSaavn) to the exact responsive pixel dimension
 * so thumbnails never download full 600x600 or 1000x1000 images.
 */
export function applyResponsiveArtworkSize(url: string | null | undefined, px: number): string | null {
  if (!url) return null;
  let out = url;
  // iTunes / Apple Music CDN: /600x600bb.jpg -> /{px}x{px}bb.jpg
  if (/mzstatic\.com/i.test(out)) {
    out = out.replace(/\/\d{2,4}x\d{2,4}(bb|cc|sr)?\.(jpg|jpeg|png|webp)/i, `/${px}x${px}$1.$2`);
  }
  // JioSaavn CDN: _500x500.jpg -> _150x150.jpg when px <= 180
  if (/saavncdn\.com/i.test(out)) {
    const saavnSize = px <= 180 ? '150x150' : '500x500';
    out = out.replace(/_\d{2,4}x\d{2,4}\.(jpg|jpeg|png|webp)/i, `_${saavnSize}.$1`);
  }
  return out;
}

class LumenArtworkManagerClass {
  private urlCache = new Map<string, string>();
  private seenNetworkUrls = new Set<string>();

  getCachedArtwork(cacheKey: string): string | null {
    const hit = this.urlCache.get(cacheKey);
    if (hit) {
      LumenDataUsageMonitor.recordCacheHit('artwork', cacheKey);
      return hit;
    }
    return null;
  }

  rememberArtwork(cacheKey: string, url: string, px: number): void {
    if (!cacheKey || !url) return;
    if (this.urlCache.size >= MAX_CACHE_ENTRIES) {
      const oldest = this.urlCache.keys().next().value;
      if (oldest) this.urlCache.delete(oldest);
    }
    this.urlCache.set(cacheKey, url);

    if (!this.seenNetworkUrls.has(url) && /^https?:\/\//i.test(url)) {
      this.seenNetworkUrls.add(url);
      // Conservative size estimate per dimension tier (only counted once per unique URL)
      const approxBytes = px <= 150 ? 9500 : px <= 300 ? 24000 : px <= 450 ? 42000 : 68000;
      LumenDataUsageMonitor.recordTransfer('artwork', approxBytes, `Cover ${px}px`, false);
    } else if (this.seenNetworkUrls.has(url)) {
      LumenDataUsageMonitor.recordDuplicateAvoided('artwork', `Cover ${px}px`);
    }
  }

  shouldSkipSpeculativeHeal(): boolean {
    const net = LumenStreamingQualityManager.getNetworkState();
    const prefs = LumenStreamingQualityManager.getPreferences();
    return net.type === 'offline' || prefs.mobileDataSaver || prefs.artworkDataSaving || net.androidDataSaver;
  }

  clearMemoryCache(): void {
    this.urlCache.clear();
    this.seenNetworkUrls.clear();
  }
}

export const LumenArtworkManager = new LumenArtworkManagerClass();
