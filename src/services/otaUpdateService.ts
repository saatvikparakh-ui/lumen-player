import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import {
  compareVersions,
  decideAndroidOtaAction,
  sanitizeOtaError,
  type AndroidOtaDecision,
  type OtaManifest
} from './otaUpdateLogic';

export const BUILTIN_APP_VERSION = '2.6.8';
export const BUILTIN_WEB_BUNDLE_VERSION = '2.6.8';

const MANIFEST_URLS = [
  'https://raw.githubusercontent.com/saatvikparakh-ui/lumen-player/main/ota-manifest.json',
  'https://lumen-player.onrender.com/api/ota/manifest',
  'https://github.com/saatvikparakh-ui/lumen-player/releases/latest/download/ota-manifest.json'
];

interface LumenOtaNativePlugin {
  getAppInfo(): Promise<{
    platform: 'android';
    nativeVersionCode: number;
    nativeVersionName: string;
    activeWebBundleVersion: string;
    hasCustomWebBundle: boolean;
    lastRollbackReason?: string;
  }>;
  notifyAppReady(): Promise<{ confirmed: boolean }>;
  downloadAndStageWebBundle(options: {
    url: string;
    version: string;
    sha256?: string;
    applyImmediately?: boolean;
  }): Promise<{ staged: boolean; version: string; applied: boolean }>;
  applyPendingWebBundle(): Promise<{ applied: boolean }>;
  resetToBuiltinBundle(): Promise<{ reset: boolean }>;
  canRequestPackageInstalls(): Promise<{ canInstall: boolean }>;
  openInstallPermissionSettings(): Promise<{ opened: boolean }>;
  downloadAndInstallApk(options: {
    url: string;
    fallbackUrl?: string;
    sha256?: string;
  }): Promise<{ needsInstallPermission: boolean; launchedInstaller: boolean }>;
  showUpdateNotification?(options: {
    version: string;
    message: string;
  }): Promise<{ notified: boolean }>;
  saveBackgroundSyncConfig(options: {
    userId: string;
    username: string;
    supabaseUrl: string;
    supabaseAnonKey: string;
    appVersion: string;
  }): Promise<{ saved: boolean }>;
  clearBackgroundSyncUser(): Promise<{ cleared: boolean }>;
  addListener(
    eventName: 'onOtaProgress',
    listenerFunc: (event: {
      kind: 'web' | 'apk';
      stage: string;
      percent: number;
      message?: string;
    }) => void
  ): Promise<PluginListenerHandle>;
}

const LumenOtaNative = registerPlugin<LumenOtaNativePlugin>('LumenOta');

/**
 * Syncs logged-in user identity + Supabase config to Android's native WorkManager
 * so closed-app notifications work for App Updates, Friend Requests, and Aux/Social invites.
 */
export async function syncAndroidBackgroundNotifications(params: {
  userId?: string | null;
  username?: string | null;
}): Promise<void> {
  if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== 'android') return;
  try {
    if (!params.userId && !params.username) {
      await LumenOtaNative.clearBackgroundSyncUser();
      return;
    }
    const env = (import.meta as any).env || {};
    await LumenOtaNative.saveBackgroundSyncConfig({
      userId: params.userId || '',
      username: (params.username || '').replace(/^@/, '').trim().toLowerCase(),
      supabaseUrl: env.VITE_SUPABASE_URL || 'https://dyhoiurkonczinwvfhdp.supabase.co',
      supabaseAnonKey: env.VITE_SUPABASE_ANON_KEY || '',
      appVersion: BUILTIN_APP_VERSION
    });
  } catch (_) {}
}

export type OtaBannerState =
  | 'idle'
  | 'checking'
  | 'up_to_date'
  | 'updated_notice'
  | 'web_downloading'
  | 'web_ready_to_apply'
  | 'apk_available'
  | 'apk_needs_permission'
  | 'apk_downloading'
  | 'windows_downloading'
  | 'windows_ready_to_restart'
  | 'error';

export interface OtaSnapshot {
  platform: 'android' | 'windows' | 'web';
  state: OtaBannerState;
  currentVersion: string;
  nativeVersionCode?: number;
  activeWebBundleVersion?: string;
  availableVersion: string | null;
  percent: number;
  message: string | null;
  releaseNotes: string | null;
  dismissed: boolean;
  lastCheckedAt: number | null;
  pendingApk?: {
    url: string;
    fallbackUrl?: string;
    sha256: string;
    versionName: string;
    versionCode: number;
  } | null;
}

class OtaUpdateManager {
  private initialized = false;
  private listeners = new Set<(snap: OtaSnapshot) => void>();
  private progressHandle: PluginListenerHandle | null = null;
  private electronUnsub: (() => void) | null = null;
  private lastNotifiedVersion: string | null = null;
  private lastCheckStartedAt = 0;
  private isCheckInFlight = false;
  private periodicCheckTimer: ReturnType<typeof setInterval> | null = null;

  private state: OtaSnapshot = {
    platform: this.detectPlatform(),
    state: 'idle',
    currentVersion: BUILTIN_APP_VERSION,
    activeWebBundleVersion: BUILTIN_WEB_BUNDLE_VERSION,
    availableVersion: null,
    percent: 0,
    message: null,
    releaseNotes: null,
    dismissed: false,
    lastCheckedAt: null,
    pendingApk: null
  };

  private detectPlatform(): 'android' | 'windows' | 'web' {
    try {
      if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android') {
        return 'android';
      }
    } catch {
      // ignore
    }
    if (typeof window !== 'undefined' && Boolean((window as any).lumenAPI?.checkForUpdates)) {
      return 'windows';
    }
    return 'web';
  }

  getSnapshot(): OtaSnapshot {
    return { ...this.state };
  }

  subscribe(fn: (snap: OtaSnapshot) => void): () => void {
    this.listeners.add(fn);
    fn(this.getSnapshot());
    return () => this.listeners.delete(fn);
  }

  private emit(patch: Partial<OtaSnapshot>): void {
    this.state = { ...this.state, ...patch };
    const snap = this.getSnapshot();
    this.listeners.forEach((fn) => {
      try {
        fn(snap);
      } catch {
        // ignore
      }
    });
  }

  dismissBanner(): void {
    this.emit({ dismissed: true });
  }

  private checkAndNotifyPostUpdate(activeVersion: string): void {
    try {
      const cleanVer = (activeVersion || '').trim();
      if (!cleanVer) return;
      const LAST_RUNNING_KEY = 'lumen_last_running_version_v1';
      const prev = localStorage.getItem(LAST_RUNNING_KEY);
      localStorage.setItem(LAST_RUNNING_KEY, cleanVer);
      if (prev && prev !== cleanVer) {
        const msg = `Lumen has been updated to v${cleanVer}!`;
        const platform = this.detectPlatform();
        if (platform === 'android' && LumenOtaNative.showUpdateNotification) {
          LumenOtaNative.showUpdateNotification({ version: cleanVer, message: msg }).catch(() => {});
        } else if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
          try {
            new Notification('Lumen Updated', { body: msg });
          } catch {}
        }
        this.emit({
          state: 'updated_notice',
          availableVersion: cleanVer,
          percent: 100,
          message: msg,
          dismissed: false
        });
        setTimeout(() => {
          if (this.state.state === 'updated_notice') {
            this.emit({ state: 'up_to_date', dismissed: true });
          }
        }, 7000);
      }
    } catch {}
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;

    const platform = this.detectPlatform();
    this.emit({ platform });

    if (platform === 'android') {
      try {
        // Confirm boot success immediately so rollback watchdog marks current bundle healthy
        await LumenOtaNative.notifyAppReady();
        const info = await LumenOtaNative.getAppInfo();
        const activeBundleVer =
          info.activeWebBundleVersion && info.activeWebBundleVersion !== 'builtin'
            ? info.activeWebBundleVersion.split('+')[0]
            : BUILTIN_WEB_BUNDLE_VERSION;
        const nativeVer = info.nativeVersionName || BUILTIN_APP_VERSION;
        const runningVer =
          compareVersions(BUILTIN_APP_VERSION, activeBundleVer) > 0
            ? BUILTIN_APP_VERSION
            : compareVersions(activeBundleVer, nativeVer) > 0
            ? activeBundleVer
            : nativeVer;
        this.emit({
          currentVersion: runningVer,
          nativeVersionCode: info.nativeVersionCode,
          activeWebBundleVersion: info.activeWebBundleVersion
        });
        this.checkAndNotifyPostUpdate(runningVer);

        this.progressHandle = await LumenOtaNative.addListener('onOtaProgress', (ev) => {
          if (ev.kind === 'web') {
            if (ev.stage === 'error') {
              this.emit({ state: 'error', message: ev.message || 'Web update failed.' });
            } else if (ev.stage === 'ready') {
              this.emit({
                state: 'web_ready_to_apply',
                percent: 100,
                message: 'New Lumen update downloaded. Tap to apply now.',
                dismissed: false
              });
            } else {
              this.emit({
                state: 'web_downloading',
                percent: ev.percent,
                message: ev.message || `Updating Lumen (${ev.percent}%)...`
              });
            }
          } else if (ev.kind === 'apk') {
            if (ev.stage === 'error') {
              this.emit({ state: 'error', message: ev.message || 'APK download failed.' });
            } else {
              this.emit({
                state: 'apk_downloading',
                percent: ev.percent,
                message: ev.message || `Downloading Android update (${ev.percent}%)...`
              });
            }
          }
        });

        // Check quickly after launch (2s), on app foreground resume, and periodically every 15 min
        setTimeout(() => {
          void this.checkForUpdates({ silent: true });
        }, 2000);

        if (typeof document !== 'undefined') {
          document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') {
              const elapsed = Date.now() - this.lastCheckStartedAt;
              if (elapsed > 2 * 60 * 1000) {
                void this.checkForUpdates({ silent: true });
              }
            }
          });
        }

        if (!this.periodicCheckTimer) {
          this.periodicCheckTimer = setInterval(() => {
            void this.checkForUpdates({ silent: true });
          }, 15 * 60 * 1000);
        }
      } catch {
        // Non-fatal
      }
      return;
    }

    if (platform === 'windows') {
      const api = (window as any).lumenAPI;
      try {
        const info = await api.getAppInfo?.();
        if (info?.version) {
          this.emit({ currentVersion: info.version });
          this.checkAndNotifyPostUpdate(info.version);
        }
        if (info?.status) {
          this.applyElectronStatus(info.status);
        }
        if (api.onUpdateStatus) {
          this.electronUnsub = api.onUpdateStatus((status: any) => {
            this.applyElectronStatus(status);
          });
        }
      } catch {
        // ignore
      }
    }
  }

  private notifyNewVersion(version: string | null | undefined, message: string): void {
    const cleanVer = (version || '').trim();
    if (!cleanVer || this.lastNotifiedVersion === cleanVer) return;
    this.lastNotifiedVersion = cleanVer;

    // Also store latest seen version so users get notified every time a newer version appears
    try {
      const prevSeen = localStorage.getItem('lumen_last_notified_ota_ver');
      if (prevSeen === cleanVer) {
        // Still show the in-app banner every launch until updated; avoid duplicate OS toast spam inside same version
      } else {
        localStorage.setItem('lumen_last_notified_ota_ver', cleanVer);
        const platform = this.detectPlatform();
        if (platform === 'android' && LumenOtaNative.showUpdateNotification) {
          LumenOtaNative.showUpdateNotification({ version: cleanVer, message }).catch(() => {});
        } else if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
          try {
            new Notification(`Lumen v${cleanVer} Available`, { body: message });
          } catch {}
        }
      }
    } catch {}
  }

  private applyElectronStatus(status: any): void {
    if (!status) return;
    if (status.state === 'checking') {
      this.emit({
        state: 'checking',
        message: 'Checking for updates...'
      });
    } else if (status.state === 'downloading') {
      const ver = status.availableVersion || this.state.availableVersion;
      const msg = status.message || `Downloading update (${status.percent || 0}%)...`;
      this.notifyNewVersion(ver, `Lumen v${ver || 'new'} is downloading in the background.`);
      this.emit({
        state: 'windows_downloading',
        availableVersion: ver,
        percent: status.percent || 0,
        releaseNotes: status.releaseNotes || this.state.releaseNotes,
        message: msg,
        dismissed: false
      });
    } else if (status.state === 'downloaded') {
      const ver = status.availableVersion || this.state.availableVersion;
      const msg = status.message || `Lumen v${ver || ''} is ready. Restart to update.`;
      this.notifyNewVersion(ver, msg);
      this.emit({
        state: 'windows_ready_to_restart',
        availableVersion: ver,
        percent: 100,
        releaseNotes: status.releaseNotes || this.state.releaseNotes,
        message: msg,
        dismissed: false
      });
    } else if (status.state === 'up_to_date') {
      this.emit({
        state: 'up_to_date',
        availableVersion: null,
        percent: 0,
        message: 'You are on the latest version.',
        lastCheckedAt: Date.now()
      });
    } else if (status.state === 'error') {
      this.emit({
        state: 'error',
        message: sanitizeOtaError(status.message)
      });
    }
  }

  private async fetchManifest(): Promise<OtaManifest | null> {
    for (const url of MANIFEST_URLS) {
      try {
        const cacheBust = `${url}${url.includes('?') ? '&' : '?'}t=${Date.now()}`;
        const res = await fetch(cacheBust, { cache: 'no-store' });
        if (!res.ok) continue;
        const json = (await res.json()) as OtaManifest;
        if (json && (json.webBundleVersion || json.androidNative || json.windows)) {
          return json;
        }
      } catch {
        // Try next mirror (GitHub Releases -> GitHub Raw -> Render API)
      }
    }
    return null;
  }

  async checkForUpdates(opts: { silent?: boolean } = {}): Promise<void> {
    if (this.isCheckInFlight && opts.silent) return;
    this.isCheckInFlight = true;
    this.lastCheckStartedAt = Date.now();
    try {
      await this.runCheckForUpdates(opts);
    } finally {
      this.isCheckInFlight = false;
    }
  }

  private async runCheckForUpdates(opts: { silent?: boolean } = {}): Promise<void> {
    const platform = this.detectPlatform();
    if (!opts.silent) {
      this.emit({ state: 'checking', message: 'Checking for updates...', dismissed: false });
    }

    if (platform === 'windows') {
      const api = (window as any).lumenAPI;
      if (api?.checkForUpdates) {
        await api.checkForUpdates();
      }
      this.emit({ lastCheckedAt: Date.now() });
      return;
    }

    if (platform === 'android') {
      try {
        const [info, manifest] = await Promise.all([
          LumenOtaNative.getAppInfo(),
          this.fetchManifest()
        ]);

        if (!manifest) {
          if (!opts.silent) {
            this.emit({
              state: 'error',
              message: 'Could not reach update server. Check your internet connection.',
              lastCheckedAt: Date.now()
            });
          }
          return;
        }

        const decision: AndroidOtaDecision = decideAndroidOtaAction(manifest, {
          nativeVersionCode: info.nativeVersionCode,
          nativeVersionName: info.nativeVersionName,
          activeWebBundleVersion: info.activeWebBundleVersion,
          builtinWebBundleVersion: BUILTIN_WEB_BUNDLE_VERSION
        });

        if (decision.kind === 'native_apk_update') {
          // Loop guard: never keep re-prompting/re-downloading the exact same APK sha256
          // if the user already installed it (prevents infinite update loops on stale manifests).
          try {
            const lastSha = localStorage.getItem('lumen_last_applied_apk_sha256');
            if (decision.apkSha256 && lastSha && lastSha === decision.apkSha256) {
              this.emit({
                state: 'up_to_date',
                availableVersion: null,
                percent: 0,
                message: `Lumen v${info.nativeVersionName} is up to date.`,
                lastCheckedAt: Date.now()
              });
              return;
            }
          } catch {}

          const msg = `Updating Lumen to v${decision.versionName}...`;
          this.notifyNewVersion(decision.versionName, `Lumen v${decision.versionName} is downloading automatically.`);
          this.emit({
            state: 'apk_available',
            availableVersion: decision.versionName,
            releaseNotes: decision.releaseNotes,
            percent: 2,
            message: msg,
            dismissed: false,
            lastCheckedAt: Date.now(),
            pendingApk: {
              url: decision.apkUrl,
              fallbackUrl: decision.apkFallbackUrl,
              sha256: decision.apkSha256,
              versionName: decision.versionName,
              versionCode: decision.versionCode
            }
          });
          // Automatically start downloading with live progress bar if install permission is already granted!
          try {
            const perm = await LumenOtaNative.canRequestPackageInstalls();
            if (perm.canInstall) {
              void this.startApkInstall();
            }
          } catch {}
          return;
        }

        if (decision.kind === 'web_bundle_update') {
          const detectedCleanVer = decision.webBundleVersion.split('+')[0];
          this.notifyNewVersion(detectedCleanVer, `Updating Lumen to v${detectedCleanVer}...`);
          this.emit({
            state: 'web_downloading',
            availableVersion: decision.webBundleVersion,
            releaseNotes: decision.releaseNotes,
            percent: 5,
            message: `Auto-updating Lumen to v${decision.webBundleVersion.split('+')[0]}...`,
            dismissed: false,
            lastCheckedAt: Date.now()
          });

          try {
            await LumenOtaNative.downloadAndStageWebBundle({
              url: decision.webBundleUrl,
              version: decision.webBundleVersion,
              sha256: decision.webBundleSha256,
              applyImmediately: false
            });
          } catch (primaryErr) {
            if (decision.webBundleFallbackUrl) {
              await LumenOtaNative.downloadAndStageWebBundle({
                url: decision.webBundleFallbackUrl,
                version: decision.webBundleVersion,
                sha256: decision.webBundleSha256,
                applyImmediately: false
              });
            } else {
              throw primaryErr;
            }
          }

          const cleanVer = decision.webBundleVersion.split('+')[0];
          const readyMsg = `Lumen updated to v${cleanVer}! Applying now...`;
          this.notifyNewVersion(cleanVer, `Lumen has been updated to v${cleanVer}.`);
          this.emit({
            state: 'web_ready_to_apply',
            availableVersion: decision.webBundleVersion,
            percent: 100,
            message: readyMsg,
            dismissed: false
          });
          // Automatically apply the staged web/UI update without requiring a manual button press!
          setTimeout(() => {
            void this.applyWebUpdateNow();
          }, 900);
          return;
        }

        const effectiveActiveVer =
          info.activeWebBundleVersion && info.activeWebBundleVersion !== 'builtin'
            ? info.activeWebBundleVersion.split('+')[0]
            : BUILTIN_WEB_BUNDLE_VERSION;
        const displayVer =
          compareVersions(BUILTIN_APP_VERSION, effectiveActiveVer) > 0
            ? BUILTIN_APP_VERSION
            : effectiveActiveVer;
        this.emit({
          state: 'up_to_date',
          currentVersion: displayVer,
          availableVersion: null,
          percent: 0,
          message: `Lumen v${displayVer} is up to date.`,
          lastCheckedAt: Date.now()
        });
      } catch (err: any) {
        if (!opts.silent) {
          this.emit({
            state: 'error',
            message: sanitizeOtaError(err, 'Update check failed.'),
            lastCheckedAt: Date.now()
          });
        }
      }
      return;
    }

    // Web browser build updates automatically on page reload
    this.emit({
      state: 'up_to_date',
      message: 'Web app updates automatically on refresh.',
      lastCheckedAt: Date.now()
    });
  }

  async applyWebUpdateNow(): Promise<void> {
    if (this.detectPlatform() !== 'android') return;
    try {
      await LumenOtaNative.applyPendingWebBundle();
    } catch (err: any) {
      this.emit({ state: 'error', message: sanitizeOtaError(err, 'Could not apply update.') });
    }
  }

  async startApkInstall(): Promise<void> {
    if (this.detectPlatform() !== 'android' || !this.state.pendingApk) return;
    const apkMeta = this.state.pendingApk;
    try {
      const perm = await LumenOtaNative.canRequestPackageInstalls();
      if (!perm.canInstall) {
        this.emit({
          state: 'apk_needs_permission',
          message: 'Allow "Install unknown apps" for Lumen, then tap Install Now.'
        });
        await LumenOtaNative.openInstallPermissionSettings();
        return;
      }

      this.emit({
        state: 'apk_downloading',
        percent: 2,
        message: `Downloading Lumen v${apkMeta.versionName}...`
      });

      let res: { needsInstallPermission: boolean; launchedInstaller: boolean };
      try {
        res = await LumenOtaNative.downloadAndInstallApk({
          url: apkMeta.url,
          fallbackUrl: apkMeta.fallbackUrl,
          sha256: apkMeta.sha256
        });
      } catch (primaryErr) {
        if (apkMeta.fallbackUrl && apkMeta.fallbackUrl !== apkMeta.url) {
          res = await LumenOtaNative.downloadAndInstallApk({
            url: apkMeta.fallbackUrl,
            sha256: apkMeta.sha256
          });
        } else {
          throw primaryErr;
        }
      }

      if (res.needsInstallPermission) {
        this.emit({
          state: 'apk_needs_permission',
          message: 'Allow "Install unknown apps" for Lumen to install updates directly.'
        });
        await LumenOtaNative.openInstallPermissionSettings();
      } else if (res.launchedInstaller) {
        try {
          if (apkMeta.sha256) {
            localStorage.setItem('lumen_last_applied_apk_sha256', apkMeta.sha256);
          }
        } catch {}
        this.emit({
          state: 'apk_available',
          percent: 100,
          message: 'Installer opened. Tap Install to finish updating.'
        });
      }
    } catch (err: any) {
      this.emit({
        state: 'error',
        message: sanitizeOtaError(err, 'Could not download Android update.')
      });
    }
  }

  async installWindowsUpdateNow(): Promise<void> {
    if (this.detectPlatform() !== 'windows') return;
    const api = (window as any).lumenAPI;
    await api?.installUpdate?.();
  }
}

export const OtaUpdateService = new OtaUpdateManager();
