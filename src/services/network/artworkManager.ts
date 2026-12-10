import { LumenStreamingQualityManager } from './streamingQualityManager.ts';
import { LumenDataUsageMonitor } from './dataUsageMonitor.ts';

const MAX_CACHE_ENTRIES = 600;
const WEBP_FALLBACK_URLS = new Set<string>();

export interface CrispArtworkOptions {
  requestedSize?: number;
  className?: string;
  artist?: string | null;
  album?: string | null;
  title?: string | null;
  isHero?: boolean;
  preferWebp?: boolean;
}

export function normalizeAlbumCacheKey(
  artist?: string | null,
  album?: string | null,
  title?: string | null
): string {
  const cleanArtist = (artist || '').toLowerCase().split(/[,&]|feat\.?/i)[0].replace(/[^a-z0-9\u0900-\u097f]/g, '').trim();
  const cleanAlbum = (album || '').toLowerCase().replace(/\[.*?\]|\(.*?\)/g, '').replace(/[^a-z0-9\u0900-\u097f]/g, '').trim();
  const cleanTitle = (title || '').toLowerCase().replace(/\[.*?\]|\(.*?\)/g, '').replace(/[^a-z0-9\u0900-\u097f]/g, '').trim();
  const target = cleanAlbum && cleanAlbum !== 'single' && cleanAlbum !== 'unknownalbum'
    ? `alb:${cleanAlbum}`
    : (cleanTitle ? `trk:${cleanTitle}` : '');
  if (!cleanArtist && !target) return '';
  return `${cleanArtist}::${target}`;
}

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
 * Computes crisp high-DPI size tiers without wasting extra data:
 * - Standardizes into 2 shared CDN cache buckets (360px for lists/cards, 600px for hero/featured)
 * - Hero covers allow 600px (only ~36 KB in WebP) so the main player artwork is never blurry
 */
export function computeCrispArtworkTier(opts: CrispArtworkOptions = {}): number {
  const decision = LumenStreamingQualityManager.getDecision();
  const prefs = LumenStreamingQualityManager.getPreferences();
  const cls = opts.className || '';
  const requested = opts.requestedSize || 600;

  // Detect explicit hero covers (full player, album hero, large cards >= 500px)
  const isHeroSlot = Boolean(opts.isHero) || requested >= 550;
  if (isHeroSlot) {
    // Even on strict Data Saver, 500/600px WebP (~36 KB) for 1 hero image is sharp and light
    return prefs.artworkDataSaving ? 500 : 600;
  }

  // Collapse tiny fragments (100/120/140/150/200/240/280/300) into ONE crisp 360px bucket
  // so small thumbnails on 2.5x-3x DPR mobile screens stay sharp AND share one HTTP cache URL!
  if (/\b(w-8|w-9|w-10|w-11|w-12|w-14|h-8|h-9|h-10|h-11|h-12|h-14)\b/.test(cls) && requested <= 240) {
    return decision.artworkMaxPx <= 250 ? 240 : 360;
  }

  return decision.artworkMaxPx <= 250 ? 360 : (requested >= 500 && decision.artworkMaxPx >= 500 ? 600 : 360);
}

/**
 * Rewrites supported CDN artwork URLs (Apple/iTunes & JioSaavn) to the exact responsive pixel dimension
 * so thumbnails never download full 600x600 or 1000x1000 images.
 */
export function applyResponsiveArtworkSize(
  url: string | null | undefined,
  px: number,
  options?: { preferWebp?: boolean; upgradeSaavnSmall?: boolean }
): string | null {
  if (!url) return null;
  let out = url.trim();
  const preferWebp = Boolean(options?.preferWebp) && !WEBP_FALLBACK_URLS.has(out);

  // iTunes / Apple Music CDN: /600x600bb.jpg -> /{px}x{px}bb.(webp|jpg)
  if (/mzstatic\.com/i.test(out)) {
    out = out.replace(/\/\d{2,4}x\d{2,4}(bb|cc|sr)?\.(jpg|jpeg|png|webp)/i, (_m, variant = 'bb', ext = 'jpg') => {
      const safeVar = variant || 'bb';
      const targetExt = preferWebp && (safeVar === 'bb' || !safeVar) ? 'webp' : ext;
      return `/${px}x${px}${safeVar}.${targetExt}`;
    });
  }

  // JioSaavn CDN only exposes crisp 500x500 (never drop to blurry 150x150 unless <= 160 explicitly)
  if (/saavncdn\.com/i.test(out)) {
    const threshold = options?.upgradeSaavnSmall ? 100 : 180;
    const saavnSize = px <= threshold ? '150x150' : '500x500';
    out = out.replace(/_\d{2,4}x\d{2,4}\.(jpg|jpeg|png|webp)/i, `_${saavnSize}.$1`);
  }
  return out;
}

class LumenArtworkManagerClass {
  private urlCache = new Map<string, string>();
  private albumBestCache = new Map<string, { url: string; px: number }>();
  private seenNetworkUrls = new Set<string>();

  getCachedArtwork(cacheKey: string): string | null {
    const hit = this.urlCache.get(cacheKey);
    if (hit) {
      LumenDataUsageMonitor.recordCacheHit('artwork', cacheKey);
      return hit;
    }
    return null;
  }

  /**
   * Upward cache reuse: if this album/track was already cached at >= requested resolution,
   * return the sharper already-cached URL directly so smaller widgets reuse the HTTP cache (0 extra bytes).
   */
  getBestCachedForAlbum(artist?: string | null, album?: string | null, title?: string | null, minPx = 0): string | null {
    const key = normalizeAlbumCacheKey(artist, album, title);
    if (!key) return null;
    const entry = this.albumBestCache.get(key);
    if (entry && entry.px >= minPx && !WEBP_FALLBACK_URLS.has(entry.url)) {
      LumenDataUsageMonitor.recordDuplicateAvoided('artwork', `Shared ${entry.px}px`);
      return entry.url;
    }
    return null;
  }

  rememberArtwork(
    cacheKey: string,
    url: string,
    px: number,
    meta?: { artist?: string | null; album?: string | null; title?: string | null }
  ): void {
    if (!cacheKey || !url) return;
    if (this.urlCache.size >= MAX_CACHE_ENTRIES) {
      const oldest = this.urlCache.keys().next().value;
      if (oldest) this.urlCache.delete(oldest);
    }
    this.urlCache.set(cacheKey, url);

    if (meta) {
      const albumKey = normalizeAlbumCacheKey(meta.artist, meta.album, meta.title);
      if (albumKey) {
        const existing = this.albumBestCache.get(albumKey);
        if (!existing || px >= existing.px) {
          if (this.albumBestCache.size >= MAX_CACHE_ENTRIES) {
            const oldestAlb = this.albumBestCache.keys().next().value;
            if (oldestAlb) this.albumBestCache.delete(oldestAlb);
          }
          this.albumBestCache.set(albumKey, { url, px });
        }
      }
    }

    if (!this.seenNetworkUrls.has(url) && /^https?:\/\//i.test(url)) {
      this.seenNetworkUrls.add(url);
      const isWebp = /\.webp(\?|$)/i.test(url);
      const approxBytes = isWebp
        ? (px <= 250 ? 11000 : px <= 400 ? 18000 : 36000)
        : (px <= 150 ? 9500 : px <= 360 ? 28000 : 62000);
      LumenDataUsageMonitor.recordTransfer('artwork', approxBytes, `Cover ${px}px${isWebp ? ' WebP' : ''}`, false);
    } else if (this.seenNetworkUrls.has(url)) {
      LumenDataUsageMonitor.recordDuplicateAvoided('artwork', `Cover ${px}px`);
    }
  }

  /**
   * Resolves the sharpest URL possible without extra data:
   * 1) Reuses an already-cached higher-res copy for the same album (0 extra bytes)
   * 2) Selects WebP on mzstatic.com (~3x smaller) and shared 360/600px buckets
   */
  resolveCrispArtworkUrl(rawUrl: string | null | undefined, opts: CrispArtworkOptions = {}): {
    url: string | null;
    px: number;
  } {
    const px = computeCrispArtworkTier(opts);
    const sharedBetter = this.getBestCachedForAlbum(opts.artist, opts.album, opts.title, px);
    if (sharedBetter) {
      return { url: sharedBetter, px };
    }
    if (!rawUrl) return { url: null, px };

    const formatted = applyResponsiveArtworkSize(rawUrl, px, {
      preferWebp: opts.preferWebp !== false,
      upgradeSaavnSmall: true
    });
    return { url: formatted, px };
  }

  markWebpUnsupported(url: string): string {
    WEBP_FALLBACK_URLS.add(url);
    return url.replace(/\.webp(\?.*)?$/i, '.jpg$1');
  }

  shouldSkipSpeculativeHeal(): boolean {
    const net = LumenStreamingQualityManager.getNetworkState();
    const prefs = LumenStreamingQualityManager.getPreferences();
    return net.type === 'offline' || prefs.mobileDataSaver || prefs.artworkDataSaving || net.androidDataSaver;
  }

  clearMemoryCache(): void {
    this.urlCache.clear();
    this.albumBestCache.clear();
    this.seenNetworkUrls.clear();
  }
}

export const LumenArtworkManager = new LumenArtworkManagerClass();
