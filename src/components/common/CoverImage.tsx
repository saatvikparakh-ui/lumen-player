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
  computeResponsiveArtworkSize,
  applyResponsiveArtworkSize
} from '../../services/network/artworkManager';

interface Props {
  src?: string | null;
  alt?: string;
  className?: string;
  title?: string;
  artist?: string;
  album?: string;
  size?: number;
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
  style,
  loading = 'lazy',
  onResolved
}) => {
  // Fallback stages:
  // 0: High-res primary URL
  // 1: Low-res thumbnail (100x100)
  // 2: Client-side iTunes search by title + artist
  // 3: Gradient placeholder with initials (failsafe)
  const effectiveSize = computeResponsiveArtworkSize(size, className);
  const [stage, setStage] = useState<number>(0);
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(() => {
    const canonical = getVerifiedCanonicalCover(title, artist, album, effectiveSize);
    if (canonical) return applyResponsiveArtworkSize(canonical, effectiveSize);
    return applyResponsiveArtworkSize(getArtworkUrl(src, effectiveSize), effectiveSize);
  });
  const [hasAttemptedHeal, setHasAttemptedHeal] = useState(false);

  useEffect(() => {
    let isMounted = true;
    const targetPx = computeResponsiveArtworkSize(size, className);
    const cacheKey = `${(artist || '').toLowerCase()}::${(title || '').toLowerCase()}::${targetPx}`;

    // 1. Always prefer verified official studio album covers
    const canonical = getVerifiedCanonicalCover(title, artist, album, targetPx);
    if (canonical) {
      const sized = applyResponsiveArtworkSize(canonical, targetPx) || canonical;
      LumenArtworkManager.rememberArtwork(cacheKey, sized, targetPx);
      setResolvedUrl(sized);
      setStage(0);
      if (sized !== src) {
        onResolved?.(sized);
      }
      return;
    }

    const formatted = applyResponsiveArtworkSize(getArtworkUrl(src, targetPx), targetPx);

    // 2. If src is valid and NOT a suspect mood-compilation/karaoke URL, render immediately
    if (formatted && !isSuspectArtworkUrl(formatted)) {
      LumenArtworkManager.rememberArtwork(cacheKey, formatted, targetPx);
      setResolvedUrl(formatted);
      setStage(0);
      setHasAttemptedHeal(false);
      return;
    }

    // 3. Respect Data Saver / offline: skip speculative remote healing if we already have a usable cover
    if (formatted && LumenArtworkManager.shouldSkipSpeculativeHeal()) {
      setResolvedUrl(formatted);
      setStage(0);
      return;
    }

    // 4. Check memory artwork cache before hitting remote iTunes search
    const cached = LumenArtworkManager.getCachedArtwork(cacheKey);
    if (cached) {
      setResolvedUrl(cached);
      setStage(0);
      return;
    }

    // 5. When src is missing or suspect, heal on-demand (skipped when offline)
    if (title && artist && title !== 'Unknown Title' && !LumenArtworkManager.shouldSkipSpeculativeHeal()) {
      setResolvedUrl(formatted || null);
      setStage(formatted ? 0 : 2);
      fetchItunesCover(title, artist, album).then((healed) => {
        if (isMounted && healed) {
          const sizedHeal = applyResponsiveArtworkSize(healed, targetPx) || healed;
          LumenArtworkManager.rememberArtwork(cacheKey, sizedHeal, targetPx);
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
  }, [src, size, title, artist, album]);

  const handleError = async () => {
    if (stage === 0) {
      // Step 1: Try smaller size if iTunes URL
      if (resolvedUrl && resolvedUrl.includes('mzstatic.com')) {
        const smaller = getArtworkUrl(resolvedUrl, 100);
        if (smaller && smaller !== resolvedUrl) {
          setStage(1);
          setResolvedUrl(smaller);
          return;
        }
      }
    }

    // Step 2: Try client-side iTunes query if title and artist are present
    if (!hasAttemptedHeal && title && artist && title !== 'Unknown Title') {
      setHasAttemptedHeal(true);
      setStage(2);
      try {
        const healed = await fetchItunesCover(title, artist, album);
        if (healed && healed !== resolvedUrl) {
          setResolvedUrl(healed);
          setStage(0);
          onResolved?.(healed);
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
      onError={handleError}
    />
  );
};
