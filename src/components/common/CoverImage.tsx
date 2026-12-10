import React, { useState, useEffect } from 'react';
import {
  getArtworkUrl,
  getInitials,
  getCoverGradient,
  fetchItunesCover,
  getVerifiedCanonicalCover,
  isSuspectArtworkUrl
} from '../../utils/artwork';
import {
  LumenArtworkManager,
  applyResponsiveArtworkSize,
  computeCrispArtworkTier,
  normalizeAlbumCacheKey
} from '../../services/network/artworkManager';

interface Props {
  src?: string | null;
  alt?: string;
  className?: string;
  title?: string;
  artist?: string;
  album?: string;
  size?: number;
  isHero?: boolean;
  style?: React.CSSProperties;
  loading?: 'lazy' | 'eager';
  onResolved?: (url: string) => void;
}

export const CoverImage: React.FC<Props> = ({
  src,
  alt = 'Album Artwork',
  className = 'w-full h-full object-cover',
  title,
  artist,
  album,
  size = 600,
  isHero,
  style,
  loading = 'lazy',
  onResolved
}) => {
  // Fallback stages:
  // 0: Crisp WebP/JPEG unified tier (360px / 600px) with album-level cache reuse
  // 1: Downgraded crisp JPG (360px -> 150px only if higher fails)
  // 2: Client-side iTunes search by title + artist
  // 3: Gradient placeholder with initials (failsafe)
  const heroFlag = isHero ?? (size >= 550);
  const initialResolved = LumenArtworkManager.resolveCrispArtworkUrl(getArtworkUrl(src, 600), {
    requestedSize: size,
    className,
    artist,
    album,
    title,
    isHero: heroFlag
  });
  const effectiveSize = initialResolved.px;
  const [stage, setStage] = useState<number>(0);
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(() => {
    const canonical = getVerifiedCanonicalCover(title, artist, album, effectiveSize);
    if (canonical) {
      return applyResponsiveArtworkSize(canonical, effectiveSize, { preferWebp: true, upgradeSaavnSmall: true });
    }
    return initialResolved.url;
  });
  const [hasAttemptedHeal, setHasAttemptedHeal] = useState(false);

  useEffect(() => {
    let isMounted = true;
    const targetPx = computeCrispArtworkTier({
      requestedSize: size,
      className,
      artist,
      album,
      title,
      isHero: heroFlag
    });
    const albumOrTrackKey = normalizeAlbumCacheKey(artist, album, title) || `${(artist || '').toLowerCase()}::${(title || '').toLowerCase()}`;
    const cacheKey = `${albumOrTrackKey}::${targetPx}`;

    // 1. Always prefer verified official studio album covers
    const canonical = getVerifiedCanonicalCover(title, artist, album, targetPx);
    if (canonical) {
      const sized = applyResponsiveArtworkSize(canonical, targetPx, { preferWebp: true, upgradeSaavnSmall: true }) || canonical;
      LumenArtworkManager.rememberArtwork(cacheKey, sized, targetPx, { artist, album, title });
      setResolvedUrl(sized);
      setStage(0);
      if (sized !== src) {
        onResolved?.(sized);
      }
      return;
    }

    // 2. Check album-shared / upward cache BEFORE making any different-size CDN request
    const sharedBetter = LumenArtworkManager.getBestCachedForAlbum(artist, album, title, targetPx);
    if (sharedBetter && !isSuspectArtworkUrl(sharedBetter)) {
      setResolvedUrl(sharedBetter);
      setStage(0);
      return;
    }

    const formatted = applyResponsiveArtworkSize(getArtworkUrl(src, targetPx), targetPx, {
      preferWebp: true,
      upgradeSaavnSmall: true
    });

    // 3. If src is valid and NOT a suspect mood-compilation/karaoke URL, render immediately
    if (formatted && !isSuspectArtworkUrl(formatted)) {
      LumenArtworkManager.rememberArtwork(cacheKey, formatted, targetPx, { artist, album, title });
      setResolvedUrl(formatted);
      setStage(0);
      setHasAttemptedHeal(false);
      return;
    }

    // 4. Respect Data Saver / offline: skip speculative remote healing if we already have a usable cover
    if (formatted && LumenArtworkManager.shouldSkipSpeculativeHeal()) {
      setResolvedUrl(formatted);
      setStage(0);
      return;
    }

    // 5. Check memory artwork cache before hitting remote iTunes search
    const cached = LumenArtworkManager.getCachedArtwork(cacheKey);
    if (cached) {
      setResolvedUrl(cached);
      setStage(0);
      return;
    }

    // 6. When src is missing or suspect, heal on-demand (skipped when offline)
    if (title && artist && title !== 'Unknown Title' && !LumenArtworkManager.shouldSkipSpeculativeHeal()) {
      setResolvedUrl(formatted || null);
      setStage(formatted ? 0 : 2);
      fetchItunesCover(title, artist, album).then((healed) => {
        if (isMounted && healed) {
          const sizedHeal =
            applyResponsiveArtworkSize(healed, targetPx, { preferWebp: true, upgradeSaavnSmall: true }) || healed;
          LumenArtworkManager.rememberArtwork(cacheKey, sizedHeal, targetPx, { artist, album, title });
          setResolvedUrl(sizedHeal);
          setStage(0);
          onResolved?.(sizedHeal);
        } else if (isMounted && !formatted) {
          setStage(3); // fallback to gradient
        }
      }).catch(() => {
        if (isMounted && !formatted) setStage(3);
      });
      return;
    }

    setResolvedUrl(null);
    setStage(3);
    setHasAttemptedHeal(false);

    return () => {
      isMounted = false;
    };
  }, [src, size, heroFlag, title, artist, album]);

  const handleError = async () => {
    if (resolvedUrl && /\.webp(\?|$)/i.test(resolvedUrl)) {
      // Fallback cleanly to standard .jpg at the same resolution before downgrading pixels
      const jpgFallback = LumenArtworkManager.markWebpUnsupported(resolvedUrl);
      if (jpgFallback !== resolvedUrl) {
        setResolvedUrl(jpgFallback);
        return;
      }
    }

    if (stage === 0) {
      // Try crisp 360px JPG fallback first instead of jumping straight to blurry 100px
      if (resolvedUrl && resolvedUrl.includes('mzstatic.com')) {
        const midRes = getArtworkUrl(resolvedUrl, 360);
        if (midRes && midRes !== resolvedUrl) {
          setStage(1);
          setResolvedUrl(midRes);
          return;
        }
      }
    } else if (stage === 1 && resolvedUrl && resolvedUrl.includes('mzstatic.com')) {
      const compactRes = getArtworkUrl(resolvedUrl, 150);
      if (compactRes && compactRes !== resolvedUrl) {
        setStage(2);
        setResolvedUrl(compactRes);
        return;
      }
    }

    // Step 2: Try client-side iTunes query if title and artist are present
    if (!hasAttemptedHeal && title && artist && title !== 'Unknown Title') {
      setHasAttemptedHeal(true);
      setStage(2);
      try {
        const healed = await fetchItunesCover(title, artist, album);
        if (healed && healed !== resolvedUrl) {
          const sizedHeal = applyResponsiveArtworkSize(healed, effectiveSize, { preferWebp: true, upgradeSaavnSmall: true }) || healed;
          setResolvedUrl(sizedHeal);
          setStage(0);
          onResolved?.(sizedHeal);
          return;
        }
      } catch (_) {}
    }

    // Step 3: Permanent fallback to styled gradient with initials
    setStage(3);
  };

  // Stage 2: Active resolving state with subtle shimmer
  if (stage === 2 && !resolvedUrl) {
    return (
      <div 
        className={`flex items-center justify-center bg-black/60 relative overflow-hidden select-none ${className}`}
        style={style}
        aria-label="Loading album cover..."
      >
        <div className="absolute inset-0 bg-gradient-to-tr from-white/[0.04] via-white/[0.12] to-transparent animate-pulse" />
        <div className="w-5 h-5 rounded-full border border-white/20 border-t-white/80 animate-spin" />
      </div>
    );
  }

  if (stage === 3 || !resolvedUrl) {
    const initials = getInitials(title, artist);
    const [c1, c2] = getCoverGradient(title, artist);
    return (
      <div 
        className={`flex items-center justify-center font-mono font-bold select-none text-white text-xs ${className}`}
        style={{
          background: `linear-gradient(135deg, ${c1}, ${c2})`,
          ...style
        }}
        aria-label={alt}
      >
        <span className="drop-shadow-md tracking-wider opacity-90">{initials}</span>
      </div>
    );
  }

  return (
    <img
      src={resolvedUrl}
      alt={alt}
      className={className}
      style={style}
      loading={loading}
      decoding="async"
      onError={handleError}
    />
  );
};
