import type { Track } from '../../types/music';

export type OfflineDownloadState =
  | 'queued'
  | 'downloading'
  | 'ready'
  | 'paused'
  | 'failed';

export type OfflineProviderId =
  | 'local-vault-import'
  | 'personal-subsonic'
  | 'authorized-direct';

export interface OfflineDownloadRecord {
  id: string; // Deterministic key: `${accountId}::${trackId}::${quality}`
  accountId: string;
  trackId: string;
  recordingKey: string; // Normalized artist::title for cross-playlist deduplication
  title: string;
  artist: string;
  album?: string;
  artworkUrl?: string | null;
  durationSec: number;
  providerId: OfflineProviderId;
  sourceMediaId: string; // Stable provider-side media ID (never a temporary signed URL)
  format: string; // e.g. 'audio/mp4', 'audio/mpeg', 'audio/flac'
  qualityLabel: string; // e.g. '320kbps AAC', 'FLAC Lossless', 'Original File'
  state: OfflineDownloadState;
  bytesDownloaded: number;
  totalBytes: number;
  relativeFilePath: string; // App-private relative path (never in public device storage)
  errorMessage?: string | null;
  createdAt: number;
  updatedAt: number;
  completedAt?: number | null;
}

export interface OfflineVaultStats {
  readyCount: number;
  totalBytes: number;
  inProgressCount: number;
}

export interface PersonalServerConfig {
  enabled: boolean;
  baseUrl: string; // e.g. https://music.myhome.example
  username: string;
  tokenOrPassword: string;
}

export interface AuthorizedDownloadCandidate {
  providerId: OfflineProviderId;
  sourceMediaId: string;
  downloadUrl: string;
  format: string;
  qualityLabel: string;
  expectedDurationSec?: number;
  headers?: Record<string, string>;
}

export interface OfflineProviderResolveResult {
  ok: boolean;
  candidate?: AuthorizedDownloadCandidate;
  authorizationRequired?: boolean;
  reason?: string;
}

export interface OfflineDownloadProvider {
  readonly id: OfflineProviderId;
  readonly displayName: string;
  canHandle(track: Track): boolean;
  resolveAuthorizedDownload(track: Track): Promise<OfflineProviderResolveResult>;
}

export function buildOfflineRecordingKey(track: Pick<Track, 'title' | 'artist'>): string {
  const norm = (s?: string) =>
    (s || '')
      .toLowerCase()
      .normalize('NFKD')
      .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  return `${norm(track.artist) || 'unknown'}::${norm(track.title) || 'untitled'}`;
}

export function buildOfflineRecordId(accountId: string, trackId: string, quality = 'high'): string {
  const safeAcc = (accountId || 'guest').replace(/[^a-zA-Z0-9_-]/g, '_');
  const safeTrack = (trackId || 'unknown').replace(/[^a-zA-Z0-9_-]/g, '_');
  const safeQ = (quality || 'high').replace(/[^a-zA-Z0-9_-]/g, '_');
  return `${safeAcc}__${safeTrack}__${safeQ}`;
}

/**
 * Validates that a candidate recording strictly matches the catalog track's
 * title, credited artist, duration, and version (studio vs live / remix / a cappella).
 * Never silently saves a merely similar result.
 */
export function isStrictRecordingMatch(
  catalogTrack: Pick<Track, 'title' | 'artist' | 'duration'>,
  candidate: { title: string; artist: string; durationSec?: number }
): { matched: boolean; reason?: string } {
  const norm = (s: string) =>
    (s || '')
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^\w\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  const variantTagRegex = /\b(live|remix|acoustic|a\s*cap+el+a|sped\s*up|slowed|karaoke|tribute|instrumental|cover)\b/i;
  const catVariants = new Set((catalogTrack.title.match(new RegExp(variantTagRegex, 'gi')) || []).map((v) => norm(v)));
  const candVariants = new Set((candidate.title.match(new RegExp(variantTagRegex, 'gi')) || []).map((v) => norm(v)));

  for (const v of candVariants) {
    if (!catVariants.has(v)) {
      return { matched: false, reason: `Version mismatch: candidate is "${v}" while catalog track is studio/original` };
    }
  }
  for (const v of catVariants) {
    if (!candVariants.has(v)) {
      return { matched: false, reason: `Version mismatch: catalog track requires "${v}"` };
    }
  }

  const stripParens = (s: string) => norm(s.replace(/\([^)]*\)|\[[^\]]*\]/g, ' '));
  const catTitle = stripParens(catalogTrack.title);
  const candTitle = stripParens(candidate.title);
  if (!catTitle || !candTitle || (catTitle !== candTitle && !candTitle.startsWith(catTitle + ' ') && !catTitle.startsWith(candTitle + ' '))) {
    return { matched: false, reason: `Title mismatch ("${candidate.title}" vs "${catalogTrack.title}")` };
  }

  const catArtistTokens = norm(catalogTrack.artist).split(' ').filter((t) => t.length > 2);
  const candArtistNorm = norm(candidate.artist);
  if (catArtistTokens.length > 0 && !catArtistTokens.some((tok) => candArtistNorm.includes(tok))) {
    return { matched: false, reason: `Artist mismatch ("${candidate.artist}" vs "${catalogTrack.artist}")` };
  }

  if (
    typeof catalogTrack.duration === 'number' &&
    catalogTrack.duration > 20 &&
    typeof candidate.durationSec === 'number' &&
    candidate.durationSec > 20
  ) {
    const diff = Math.abs(catalogTrack.duration - candidate.durationSec);
    if (diff > 15) {
      return {
        matched: false,
        reason: `Duration mismatch (${candidate.durationSec}s vs expected ${catalogTrack.duration}s)`
      };
    }
  }

  return { matched: true };
}
