import { LumenDataUsageMonitor } from './dataUsageMonitor.ts';

export type SmartQualityProfile =
  | 'automatic'
  | 'data_saver'
  | 'normal'
  | 'high'
  | 'very_high';

export type ResolvedStreamTier = 'low' | 'balanced' | 'high';

export interface LumenNetworkState {
  type: 'wifi' | 'cellular' | 'ethernet' | 'offline' | 'unknown';
  isMetered: boolean;
  androidDataSaver: boolean;
  downlinkMbps: number | null;
  effectiveType: string;
}

export interface SmartDataPreferences {
  mobileDataSaver: boolean;
  wifiQuality: SmartQualityProfile;
  cellularQuality: SmartQualityProfile;
  downloadOverCellular: boolean;
  artworkDataSaving: boolean;
}

export interface QualitySelectionDecision {
  requestedProfile: SmartQualityProfile;
  resolvedTier: ResolvedStreamTier;
  targetBitrateKbps: number;
  reason: string;
  artworkMaxPx: number;
  allowSpeculativePreload: boolean;
  allowBackgroundSocialPolling: boolean;
}

export const SMART_DATA_SETTINGS_KEY = 'lumen_smart_data_settings_v1';

export const DEFAULT_SMART_DATA_PREFS: SmartDataPreferences = {
  mobileDataSaver: false,
  wifiQuality: 'very_high',
  cellularQuality: 'automatic',
  downloadOverCellular: false,
  artworkDataSaving: false
};

const VALID_PROFILES = new Set<SmartQualityProfile>([
  'automatic',
  'data_saver',
  'normal',
  'high',
  'very_high'
]);

export function sanitizeSmartDataPrefs(
  raw: Partial<SmartDataPreferences> | null | undefined
): SmartDataPreferences {
  const input = raw && typeof raw === 'object' ? raw : {};
  return {
    mobileDataSaver: typeof input.mobileDataSaver === 'boolean' ? input.mobileDataSaver : DEFAULT_SMART_DATA_PREFS.mobileDataSaver,
    wifiQuality:
      typeof input.wifiQuality === 'string' && VALID_PROFILES.has(input.wifiQuality as SmartQualityProfile)
        ? (input.wifiQuality as SmartQualityProfile)
        : DEFAULT_SMART_DATA_PREFS.wifiQuality,
    cellularQuality:
      typeof input.cellularQuality === 'string' && VALID_PROFILES.has(input.cellularQuality as SmartQualityProfile)
        ? (input.cellularQuality as SmartQualityProfile)
        : DEFAULT_SMART_DATA_PREFS.cellularQuality,
    downloadOverCellular:
      typeof input.downloadOverCellular === 'boolean'
        ? input.downloadOverCellular
        : DEFAULT_SMART_DATA_PREFS.downloadOverCellular,
    artworkDataSaving:
      typeof input.artworkDataSaving === 'boolean'
        ? input.artworkDataSaving
        : DEFAULT_SMART_DATA_PREFS.artworkDataSaving
  };
}

/**
 * Pure deterministic quality selector with hysteresis support.
 * Maps requested profile + live network state to the genuinely supported stream tier
 * without ever fabricating unavailable bitrates.
 */
export function selectStreamingQualityPolicy(params: {
  prefs: SmartDataPreferences;
  network: LumenNetworkState;
  recentRebuffers: number;
  previousTier?: ResolvedStreamTier | null;
  msSinceLastChange?: number;
}): QualitySelectionDecision {
  const { prefs, network, recentRebuffers, previousTier, msSinceLastChange = 60000 } = params;
  const isCellularOrMetered = network.type === 'cellular' || network.isMetered;
  const effectiveDataSaver = prefs.mobileDataSaver || network.androidDataSaver;

  const activeProfile: SmartQualityProfile = effectiveDataSaver
    ? 'data_saver'
    : isCellularOrMetered
      ? prefs.cellularQuality
      : prefs.wifiQuality;

  let resolvedTier: ResolvedStreamTier = 'high';
  let targetBitrateKbps = 320;
  let reason = 'Wi-Fi Very High quality (320 kbps)';

  if (activeProfile === 'data_saver') {
    resolvedTier = 'low';
    targetBitrateKbps = 96; // Lowest permitted CDN variant (96 kbps AAC)
    reason = network.androidDataSaver
      ? 'Android System Data Saver active (lowest permitted tier: 96 kbps)'
      : 'Mobile Data Saver enabled (lowest permitted tier: 96 kbps)';
  } else if (activeProfile === 'normal') {
    resolvedTier = 'low';
    targetBitrateKbps = 96;
    reason = 'Normal quality selected (96 kbps)';
  } else if (activeProfile === 'high') {
    resolvedTier = 'balanced';
    targetBitrateKbps = 160;
    reason = 'High quality selected (160 kbps)';
  } else if (activeProfile === 'very_high') {
    resolvedTier = 'high';
    targetBitrateKbps = 320;
    reason = 'Very High quality selected (320 kbps)';
  } else {
    // Automatic mode
    const isPoorConn =
      network.effectiveType === 'slow-2g' ||
      network.effectiveType === '2g' ||
      (network.downlinkMbps !== null && network.downlinkMbps < 1.2) ||
      recentRebuffers >= 2;

    if (isPoorConn) {
      resolvedTier = 'low';
      targetBitrateKbps = 96;
      reason = 'Automatic: poor connectivity / rebuffering detected (96 kbps)';
    } else if (isCellularOrMetered) {
      resolvedTier = 'low';
      targetBitrateKbps = 96;
      reason = 'Automatic on mobile/metered network (96 kbps)';
    } else {
      resolvedTier = 'high';
      targetBitrateKbps = 320;
      reason = 'Automatic on unmetered Wi-Fi (320 kbps)';
    }

    // Hysteresis: avoid rapid quality flapping on brief fluctuations (< 15s) unless emergency rebuffer
    if (previousTier && previousTier !== resolvedTier && msSinceLastChange < 15000 && recentRebuffers < 2) {
      resolvedTier = previousTier;
      targetBitrateKbps = previousTier === 'high' ? 320 : previousTier === 'balanced' ? 160 : 96;
      reason = `Automatic hysteresis hold (${targetBitrateKbps} kbps)`;
    }
  }

  const lowDataMode = effectiveDataSaver || resolvedTier === 'low';
  const artworkMaxPx =
    prefs.artworkDataSaving || effectiveDataSaver
      ? 250
      : isCellularOrMetered
        ? 400
        : 600;

  return {
    requestedProfile: activeProfile,
    resolvedTier,
    targetBitrateKbps,
    reason,
    artworkMaxPx,
    allowSpeculativePreload: !lowDataMode && !isCellularOrMetered,
    allowBackgroundSocialPolling: !effectiveDataSaver && !network.androidDataSaver
  };
}

class LumenStreamingQualityManagerClass {
  private prefs: SmartDataPreferences = { ...DEFAULT_SMART_DATA_PREFS };
  private network: LumenNetworkState = {
    type: 'unknown',
    isMetered: false,
    androidDataSaver: false,
    downlinkMbps: null,
    effectiveType: '4g'
  };
  private recentRebuffers = 0;
  private lastTier: ResolvedStreamTier | null = null;
  private lastTierChangeAt = 0;
  private loaded = false;
  private listeners = new Set<() => void>();

  init(): void {
    if (this.loaded) return;
    this.loaded = true;
    this.loadPrefs();
    this.refreshBrowserNetworkInfo();

    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => {
        this.refreshBrowserNetworkInfo();
        void this.refreshNativeAndroidStats();
      });
      window.addEventListener('offline', () => {
        this.updateNetworkState({ ...this.network, type: 'offline' });
      });
      const conn = (navigator as any)?.connection;
      if (conn && typeof conn.addEventListener === 'function') {
        conn.addEventListener('change', () => {
          this.refreshBrowserNetworkInfo();
          void this.refreshNativeAndroidStats();
        });
      }
      void this.refreshNativeAndroidStats();
    }
  }

  private loadPrefs(): void {
    try {
      if (typeof localStorage === 'undefined') return;
      const raw = localStorage.getItem(SMART_DATA_SETTINGS_KEY);
      if (raw) {
        this.prefs = sanitizeSmartDataPrefs(JSON.parse(raw));
      }
    } catch {
      this.prefs = { ...DEFAULT_SMART_DATA_PREFS };
    }
  }

  private savePrefs(): void {
    try {
      if (typeof localStorage === 'undefined') return;
      localStorage.setItem(SMART_DATA_SETTINGS_KEY, JSON.stringify(this.prefs));
    } catch {
      // ignore
    }
  }

  refreshBrowserNetworkInfo(): void {
    if (typeof navigator === 'undefined') return;
    if (navigator.onLine === false) {
      this.updateNetworkState({ ...this.network, type: 'offline' });
      return;
    }
    const conn = (navigator as any)?.connection;
    if (!conn) return;
    const rawType = String(conn.type || '').toLowerCase();
    const effType = String(conn.effectiveType || '4g').toLowerCase();
    const type: LumenNetworkState['type'] =
      rawType === 'wifi'
        ? 'wifi'
        : rawType === 'cellular'
          ? 'cellular'
          : rawType === 'ethernet'
            ? 'ethernet'
            : effType === '2g' || effType === 'slow-2g' || effType === '3g'
              ? 'cellular'
              : this.network.type !== 'unknown'
                ? this.network.type
                : 'wifi';
    const isMetered = type === 'cellular' || Boolean(conn.saveData);
    const downlinkMbps = typeof conn.downlink === 'number' && Number.isFinite(conn.downlink) ? conn.downlink : null;
    this.updateNetworkState({
      type,
      isMetered,
      androidDataSaver: this.network.androidDataSaver || Boolean(conn.saveData),
      downlinkMbps,
      effectiveType: effType
    });
  }

  async refreshNativeAndroidStats(): Promise<void> {
    if (typeof window === 'undefined') return;
    try {
      const cap = (window as any).Capacitor;
      if (!cap || !cap.isNativePlatform?.() || cap.getPlatform?.() !== 'android') return;
      const plugin = cap.Plugins?.LumenAudio;
      if (!plugin || typeof plugin.getNetworkAndTrafficStats !== 'function') return;
      const stats = await plugin.getNetworkAndTrafficStats();
      if (!stats) return;
      const validType =
        stats.networkType === 'wifi' ||
        stats.networkType === 'cellular' ||
        stats.networkType === 'ethernet' ||
        stats.networkType === 'offline'
          ? stats.networkType
          : this.network.type;
      const downlinkMbps =
        typeof stats.downlinkKbps === 'number' && stats.downlinkKbps > 0
          ? Number((stats.downlinkKbps / 1000).toFixed(2))
          : this.network.downlinkMbps;
      this.updateNetworkState({
        type: validType,
        isMetered: Boolean(stats.isMetered),
        androidDataSaver: Boolean(stats.androidDataSaver),
        downlinkMbps,
        effectiveType: this.network.effectiveType
      });
      LumenDataUsageMonitor.setOsTrafficStats(
        typeof stats.uidRxBytes === 'number' && stats.uidRxBytes >= 0 ? stats.uidRxBytes : null,
        typeof stats.uidTxBytes === 'number' && stats.uidTxBytes >= 0 ? stats.uidTxBytes : null
      );
    } catch {
      // Ignore on web/desktop or older native builds
    }
  }

  updateNetworkState(next: LumenNetworkState): void {
    const unchanged =
      this.network.type === next.type &&
      this.network.isMetered === next.isMetered &&
      this.network.androidDataSaver === next.androidDataSaver &&
      this.network.downlinkMbps === next.downlinkMbps &&
      this.network.effectiveType === next.effectiveType;
    if (unchanged) return;
    this.network = { ...next };
    LumenDataUsageMonitor.setNetworkContext(next.type, next.isMetered, next.androidDataSaver);
    const decision = this.getDecision();
    LumenDataUsageMonitor.setStreamBitrateKbps(decision.targetBitrateKbps);
    this.notify();
  }

  getNetworkState(): LumenNetworkState {
    this.init();
    return { ...this.network };
  }

  getPreferences(): SmartDataPreferences {
    this.init();
    return { ...this.prefs };
  }

  updatePreferences(patch: Partial<SmartDataPreferences>): SmartDataPreferences {
    this.init();
    this.prefs = sanitizeSmartDataPrefs({ ...this.prefs, ...patch });
    this.savePrefs();
    const decision = this.getDecision();
    LumenDataUsageMonitor.setStreamBitrateKbps(decision.targetBitrateKbps);
    this.notify();
    return this.getPreferences();
  }

  recordRebufferEvent(): void {
    this.recentRebuffers++;
    LumenDataUsageMonitor.recordRebuffer();
    // Decay rebuffer count after 45s of stable playback
    setTimeout(() => {
      this.recentRebuffers = Math.max(0, this.recentRebuffers - 1);
    }, 45000);
  }

  /**
   * Pure read-only policy evaluation — safe to call during React render without
   * triggering state updates or subscriber notifications.
   */
  getDecision(): QualitySelectionDecision {
    this.init();
    const now = Date.now();
    const decision = selectStreamingQualityPolicy({
      prefs: this.prefs,
      network: this.network,
      recentRebuffers: this.recentRebuffers,
      previousTier: this.lastTier,
      msSinceLastChange: now - this.lastTierChangeAt
    });
    if (decision.resolvedTier !== this.lastTier) {
      this.lastTier = decision.resolvedTier;
      this.lastTierChangeAt = now;
    }
    return decision;
  }

  canDownloadOfflineNow(): { allowed: boolean; reason?: string } {
    this.init();
    if (this.network.type === 'offline') {
      return { allowed: false, reason: 'Offline — download queued until connection is restored' };
    }
    const isCellular = this.network.type === 'cellular' || this.network.isMetered;
    if (isCellular && !this.prefs.downloadOverCellular) {
      return { allowed: false, reason: 'Mobile data downloads are disabled — queued for Wi-Fi' };
    }
    return { allowed: true };
  }

  subscribe(fn: () => void): () => void {
    this.init();
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private notify(): void {
    this.listeners.forEach((fn) => {
      try { fn(); } catch {}
    });
  }
}

export const LumenStreamingQualityManager = new LumenStreamingQualityManagerClass();
