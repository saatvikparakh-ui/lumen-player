import { useEffect, useState } from 'react';

const activeOverlays = new Set<string>();
const listeners = new Set<() => void>();

function notify(): void {
  listeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // ignore
    }
  });
}

export function setMiniPlayerSuppressed(overlayId: string, suppressed: boolean): void {
  const had = activeOverlays.has(overlayId);
  if (suppressed && !had) {
    activeOverlays.add(overlayId);
    notify();
  } else if (!suppressed && had) {
    activeOverlays.delete(overlayId);
    notify();
  }
}

export function isMiniPlayerSuppressed(): boolean {
  return activeOverlays.size > 0;
}

/**
 * Call in any full-screen modal, sheet, picker, or carousel (e.g. Start Pass the Aux,
 * Add to Aux, Guess the Song, Queue Carousel, Settings) so MobileMiniPlayer and
 * MobileBottomNav automatically hide while the overlay is open.
 */
export function useSuppressMiniPlayer(isOpen: boolean, overlayId: string): void {
  useEffect(() => {
    setMiniPlayerSuppressed(overlayId, Boolean(isOpen));
    return () => {
      setMiniPlayerSuppressed(overlayId, false);
    };
  }, [isOpen, overlayId]);
}

export function useIsMiniPlayerSuppressed(): boolean {
  const [suppressed, setSuppressed] = useState<boolean>(() => activeOverlays.size > 0);
  useEffect(() => {
    const sync = () => setSuppressed(activeOverlays.size > 0);
    listeners.add(sync);
    sync();
    return () => {
      listeners.delete(sync);
    };
  }, []);
  return suppressed;
}
