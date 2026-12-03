import type { Track } from '../../types/music';
import {
  isStrictRecordingMatch,
  type OfflineDownloadProvider,
  type OfflineProviderResolveResult,
  type PersonalServerConfig
} from './offlineDownloadTypes.ts';

const PERSONAL_SERVER_STORAGE_KEY = 'lumen_offline_personal_server_v1';

export function loadPersonalServerConfig(): PersonalServerConfig {
  try {
    if (typeof localStorage === 'undefined') {
      return { enabled: false, baseUrl: '', username: '', tokenOrPassword: '' };
    }
    const raw = localStorage.getItem(PERSONAL_SERVER_STORAGE_KEY);
    if (!raw) return { enabled: false, baseUrl: '', username: '', tokenOrPassword: '' };
    const parsed = JSON.parse(raw);
    return {
      enabled: Boolean(parsed?.enabled),
      baseUrl: typeof parsed?.baseUrl === 'string' ? parsed.baseUrl.trim().replace(/\/+$/, '') : '',
      username: typeof parsed?.username === 'string' ? parsed.username.trim() : '',
      tokenOrPassword: typeof parsed?.tokenOrPassword === 'string' ? parsed.tokenOrPassword : ''
    };
  } catch {
    return { enabled: false, baseUrl: '', username: '', tokenOrPassword: '' };
  }
}

export function savePersonalServerConfig(cfg: PersonalServerConfig): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(
      PERSONAL_SERVER_STORAGE_KEY,
      JSON.stringify({
        enabled: Boolean(cfg.enabled),
        baseUrl: (cfg.baseUrl || '').trim().replace(/\/+$/, ''),
        username: (cfg.username || '').trim(),
        tokenOrPassword: cfg.tokenOrPassword || ''
      })
    );
  } catch {
    // ignore storage quota errors
  }
}

/**
 * Authorized Provider 1: User's own Navidrome / Jellyfin / Subsonic personal media server.
 * Completely separate from ordinary playback resolution; invoked ONLY when tapping Save Offline.
 */
export const PersonalSubsonicOfflineProvider: OfflineDownloadProvider = {
  id: 'personal-subsonic',
  displayName: 'Personal Media Server (Subsonic / Navidrome)',

  canHandle(_track: Track): boolean {
    const cfg = loadPersonalServerConfig();
    return Boolean(cfg.enabled && cfg.baseUrl && cfg.username && cfg.tokenOrPassword);
  },

  async resolveAuthorizedDownload(track: Track): Promise<OfflineProviderResolveResult> {
    const cfg = loadPersonalServerConfig();
    if (!cfg.enabled || !cfg.baseUrl || !cfg.username || !cfg.tokenOrPassword) {
      return {
        ok: false,
        authorizationRequired: true,
        reason: 'No personal media server configured'
      };
    }

    try {
      const authParams = new URLSearchParams({
        u: cfg.username,
        p: cfg.tokenOrPassword,
        v: '1.16.1',
        c: 'LumenOfflineVault',
        f: 'json'
      });
      const searchUrl = `${cfg.baseUrl}/rest/search3.view?${authParams.toString()}&query=${encodeURIComponent(
        `${track.title} ${track.artist}`.trim()
      )}&songCount=8&albumCount=0&artistCount=0`;

      const res = await fetch(searchUrl, { method: 'GET' });
      if (!res.ok) {
        return { ok: false, reason: `Personal server returned HTTP ${res.status}` };
      }
      const data = await res.json();
      const songs: any[] = data?.['subsonic-response']?.searchResult3?.song || [];

      for (const song of songs) {
        const check = isStrictRecordingMatch(track, {
          title: song.title || '',
          artist: song.artist || '',
          durationSec: typeof song.duration === 'number' ? song.duration : undefined
        });
        if (!check.matched) continue;

        const downloadUrl = `${cfg.baseUrl}/rest/download.view?${authParams.toString()}&id=${encodeURIComponent(
          String(song.id)
        )}`;
        const mime = song.contentType || 'audio/mpeg';
        const bitrate = song.bitRate ? `${song.bitRate} kbps` : 'Original';
        const ext = song.suffix ? String(song.suffix).toUpperCase() : 'AUDIO';
        return {
          ok: true,
          candidate: {
            providerId: 'personal-subsonic',
            sourceMediaId: String(song.id),
            downloadUrl,
            format: mime,
            qualityLabel: `${bitrate} ${ext}`,
            expectedDurationSec: song.duration
          }
        };
      }

      return {
        ok: false,
        reason: `No exact studio match found on your personal server for "${track.title}" by ${track.artist}`
      };
    } catch (err: any) {
      return {
        ok: false,
        reason: err?.message || 'Could not reach personal media server'
      };
    }
  }
};

/**
 * Authorized Provider 2: Local / User-Owned Direct File URLs (e.g. file://, blob:, localhost).
 */
export const AuthorizedLocalDirectProvider: OfflineDownloadProvider = {
  id: 'authorized-direct',
  displayName: 'Local / Authorized Direct Audio',

  canHandle(track: Track): boolean {
    const url = track.streamUrl || '';
    return (
      track.playbackType === 'local' ||
      url.startsWith('blob:') ||
      url.startsWith('file://') ||
      url.startsWith('http://127.0.0.1') ||
      url.startsWith('http://localhost')
    );
  },

  async resolveAuthorizedDownload(track: Track): Promise<OfflineProviderResolveResult> {
    if (!this.canHandle(track) || !track.streamUrl) {
      return { ok: false, authorizationRequired: true, reason: 'Track is not an authorized local audio source' };
    }
    return {
      ok: true,
      candidate: {
        providerId: 'authorized-direct',
        sourceMediaId: track.id,
        downloadUrl: track.streamUrl,
        format: 'audio/mpeg',
        qualityLabel: 'Original Local Audio',
        expectedDurationSec: track.duration
      }
    };
  }
};

const REGISTERED_PROVIDERS: OfflineDownloadProvider[] = [
  AuthorizedLocalDirectProvider,
  PersonalSubsonicOfflineProvider
];

/**
 * Resolves an authorized offline download source for a catalog track.
 * Surfaces authorization dependency explicitly when no authorized provider is available.
 */
export async function resolveAuthorizedOfflineSource(
  track: Track
): Promise<OfflineProviderResolveResult> {
  const errors: string[] = [];
  let hadConfiguredProvider = false;

  for (const provider of REGISTERED_PROVIDERS) {
    if (!provider.canHandle(track)) continue;
    hadConfiguredProvider = true;
    const res = await provider.resolveAuthorizedDownload(track);
    if (res.ok && res.candidate) {
      return res;
    }
    if (res.reason) errors.push(`${provider.displayName}: ${res.reason}`);
  }

  if (!hadConfiguredProvider) {
    return {
      ok: false,
      authorizationRequired: true,
      reason:
        'No authorized offline download source configured for this track. Import an audio file into the Private Offline Vault or connect your personal Navidrome/Subsonic server in Settings → Offline Vault.'
    };
  }

  return {
    ok: false,
    authorizationRequired: false,
    reason: errors.join(' | ') || 'Could not verify an exact recording match for offline saving.'
  };
}
