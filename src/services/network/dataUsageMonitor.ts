export type DataUsageCategory = 'audio' | 'artwork' | 'catalog' | 'social' | 'other';

export interface ObservedRequestSample {
  id: string;
  timestamp: number;
  category: DataUsageCategory;
  label: string;
  bytes: number;
  cached: boolean;
  deduplicated?: boolean;
}

export interface DataUsageSnapshot {
  networkType: string;
  isMetered: boolean;
  androidDataSaver: boolean;
  audioBytes: number;
  artworkBytes: number;
  catalogBytes: number;
  socialBytes: number;
  otherBytes: number;
  totalObservedBytes: number;
  osUidRxBytes: number | null;
  osUidTxBytes: number | null;
  requestCount: number;
  duplicateRequestsAvoided: number;
  cacheHits: number;
  cacheMisses: number;
  rebufferEvents: number;
  currentStreamBitrateKbps: number | null;
  playbackDurationSec: number;
  abandonedPreloadBytes: number;
  estimatedMbPerHour: number | null;
  recentRequests: ObservedRequestSample[];
  sessionStartedAt: number;
}

class LumenDataUsageMonitorClass {
  private audioBytes = 0;
  private artworkBytes = 0;
  private catalogBytes = 0;
  private socialBytes = 0;
  private otherBytes = 0;
  private osUidRxBytes: number | null = null;
  private osUidTxBytes: number | null = null;
  private requestCount = 0;
  private duplicateRequestsAvoided = 0;
  private cacheHits = 0;
  private cacheMisses = 0;
  private rebufferEvents = 0;
  private currentStreamBitrateKbps: number | null = null;
  private playbackDurationSec = 0;
  private abandonedPreloadBytes = 0;
  private networkType = 'unknown';
  private isMetered = false;
  private androidDataSaver = false;
  private recentRequests: ObservedRequestSample[] = [];
  private sessionStartedAt = Date.now();
  private listeners = new Set<(snap: DataUsageSnapshot) => void>();
  private emitTimer: ReturnType<typeof setTimeout> | null = null;

  setNetworkContext(type: string, isMetered: boolean, androidDataSaver: boolean): void {
    if (
      this.networkType === type &&
      this.isMetered === isMetered &&
      this.androidDataSaver === androidDataSaver
    ) {
      return;
    }
    this.networkType = type;
    this.isMetered = isMetered;
    this.androidDataSaver = androidDataSaver;
    this.emit();
  }

  setOsTrafficStats(rxBytes: number | null, txBytes: number | null): void {
    const nextRx = typeof rxBytes === 'number' && rxBytes >= 0 ? rxBytes : null;
    const nextTx = typeof txBytes === 'number' && txBytes >= 0 ? txBytes : null;
    if (this.osUidRxBytes === nextRx && this.osUidTxBytes === nextTx) {
      return;
    }
    this.osUidRxBytes = nextRx;
    this.osUidTxBytes = nextTx;
    this.emit();
  }

  setStreamBitrateKbps(kbps: number | null): void {
    if (this.currentStreamBitrateKbps === kbps) {
      return;
    }
    this.currentStreamBitrateKbps = kbps;
    this.emit();
  }

  addPlaybackSeconds(sec: number): void {
    if (sec > 0 && sec < 15) {
      this.playbackDurationSec += sec;
    }
  }

  recordTransfer(category: DataUsageCategory, bytes: number, label: string, cached = false): void {
    const safeBytes = Math.max(0, Math.round(bytes || 0));
    this.requestCount++;
    if (cached) {
      this.cacheHits++;
    } else {
      this.cacheMisses++;
      if (category === 'audio') this.audioBytes += safeBytes;
      else if (category === 'artwork') this.artworkBytes += safeBytes;
      else if (category === 'catalog') this.catalogBytes += safeBytes;
      else if (category === 'social') this.socialBytes += safeBytes;
      else this.otherBytes += safeBytes;
    }

    if (this.listeners.size > 0) {
      this.recentRequests = [
        {
          id: `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
          timestamp: Date.now(),
          category,
          label: label.slice(0, 72),
          bytes: cached ? 0 : safeBytes,
          cached
        },
        ...this.recentRequests
      ].slice(0, 24);
      this.emit();
    }
  }

  recordDuplicateAvoided(category: DataUsageCategory, label: string): void {
    this.duplicateRequestsAvoided++;
    this.cacheHits++;
    if (this.listeners.size > 0) {
      this.recentRequests = [
        {
          id: `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
          timestamp: Date.now(),
          category,
          label: `[Dedup] ${label.slice(0, 64)}`,
          bytes: 0,
          cached: true,
          deduplicated: true
        },
        ...this.recentRequests
      ].slice(0, 24);
      this.emit();
    }
  }

  recordCacheHit(category: DataUsageCategory, label: string): void {
    this.cacheHits++;
    if (this.listeners.size > 0) {
      this.recentRequests = [
        {
          id: `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
          timestamp: Date.now(),
          category,
          label: `[Cache] ${label.slice(0, 64)}`,
          bytes: 0,
          cached: true
        },
        ...this.recentRequests
      ].slice(0, 24);
      this.emit();
    }
  }

  recordRebuffer(): void {
    this.rebufferEvents++;
    this.emit();
  }

  recordAbandonedPreload(bytes: number): void {
    if (bytes > 0) {
      this.abandonedPreloadBytes += Math.round(bytes);
      this.emit();
    }
  }

  resetSessionCounters(): void {
    this.audioBytes = 0;
    this.artworkBytes = 0;
    this.catalogBytes = 0;
    this.socialBytes = 0;
    this.otherBytes = 0;
    this.requestCount = 0;
    this.duplicateRequestsAvoided = 0;
    this.cacheHits = 0;
    this.cacheMisses = 0;
    this.rebufferEvents = 0;
    this.playbackDurationSec = 0;
    this.abandonedPreloadBytes = 0;
    this.recentRequests = [];
    this.sessionStartedAt = Date.now();
    this.emit();
  }

  getSnapshot(): DataUsageSnapshot {
    const totalObservedBytes =
      this.audioBytes + this.artworkBytes + this.catalogBytes + this.socialBytes + this.otherBytes;
    // Honest estimated MB/hr from observed playback bitrate or observed audio bytes
    let estimatedMbPerHour: number | null = null;
    if (this.currentStreamBitrateKbps && this.currentStreamBitrateKbps > 0) {
      // kbps * 3600s / 8 / 1024 = MB/hr
      estimatedMbPerHour = Number(((this.currentStreamBitrateKbps * 3600) / (8 * 1024)).toFixed(1));
    } else if (this.playbackDurationSec >= 30 && totalObservedBytes > 0) {
      const bytesPerHour = (totalObservedBytes / this.playbackDurationSec) * 3600;
      estimatedMbPerHour = Number((bytesPerHour / (1024 * 1024)).toFixed(1));
    }

    return {
      networkType: this.networkType,
      isMetered: this.isMetered,
      androidDataSaver: this.androidDataSaver,
      audioBytes: this.audioBytes,
      artworkBytes: this.artworkBytes,
      catalogBytes: this.catalogBytes,
      socialBytes: this.socialBytes,
      otherBytes: this.otherBytes,
      totalObservedBytes,
      osUidRxBytes: this.osUidRxBytes,
      osUidTxBytes: this.osUidTxBytes,
      requestCount: this.requestCount,
      duplicateRequestsAvoided: this.duplicateRequestsAvoided,
      cacheHits: this.cacheHits,
      cacheMisses: this.cacheMisses,
      rebufferEvents: this.rebufferEvents,
      currentStreamBitrateKbps: this.currentStreamBitrateKbps,
      playbackDurationSec: Math.round(this.playbackDurationSec),
      abandonedPreloadBytes: this.abandonedPreloadBytes,
      estimatedMbPerHour,
      recentRequests: [...this.recentRequests],
      sessionStartedAt: this.sessionStartedAt
    };
  }

  subscribe(fn: (snap: DataUsageSnapshot) => void): () => void {
    this.listeners.add(fn);
    fn(this.getSnapshot());
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    if (this.listeners.size === 0 || this.emitTimer) return;
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null;
      if (this.listeners.size === 0) return;
      const snap = this.getSnapshot();
      this.listeners.forEach((fn) => {
        try { fn(snap); } catch {}
      });
    }, 350);
  }
}

export const LumenDataUsageMonitor = new LumenDataUsageMonitorClass();
