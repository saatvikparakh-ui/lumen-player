import type { Track } from '../../types/music';
import {
  buildOfflineRecordId,
  buildOfflineRecordingKey,
  type OfflineDownloadRecord,
  type OfflineVaultStats
} from './offlineDownloadTypes.ts';
import { resolveAuthorizedOfflineSource } from './offlineDownloadProviders.ts';
import { DefaultOfflineVaultDriver, type OfflineVaultDriver } from './offlineVaultStorage.ts';
import { LumenStreamingQualityManager } from '../network/streamingQualityManager.ts';

const INDEX_STORAGE_KEY = 'lumen_offline_vault_index_v1';

export interface OfflineIndexStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface OfflineDownloadResult {
  ok: boolean;
  record?: OfflineDownloadRecord;
  authorizationRequired?: boolean;
  message: string;
}

export class OfflineDownloadManager {
  private records = new Map<string, OfflineDownloadRecord>();
  private activeBlobUrls = new Map<string, string>(); // recordId -> blob: URL
  private listeners = new Set<() => void>();
  private activeAccountId = 'guest';
  private initialized = false;
  private driver: OfflineVaultDriver;
  private indexStorage: OfflineIndexStorage | null;

  constructor(
    driver: OfflineVaultDriver = DefaultOfflineVaultDriver,
    indexStorage: OfflineIndexStorage | null = typeof localStorage !== 'undefined' ? localStorage : null
  ) {
    this.driver = driver;
    this.indexStorage = indexStorage;
  }

  init(accountId?: string | null): void {
    if (accountId !== undefined) {
      this.activeAccountId = (accountId || 'guest').trim() || 'guest';
    }
    if (this.initialized) return;
    this.initialized = true;
    this.loadIndex();
    void this.driver.cleanupStalePartials().catch(() => {});
  }

  setActiveAccount(accountId: string | null): void {
    this.activeAccountId = (accountId || 'guest').trim() || 'guest';
    this.notify();
  }

  getActiveAccountId(): string {
    return this.activeAccountId;
  }

  subscribe(listener: () => void): () => void {
    this.init();
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    this.listeners.forEach((fn) => {
      try { fn(); } catch {}
    });
  }

  private loadIndex(): void {
    if (!this.indexStorage) return;
    try {
      const raw = this.indexStorage.getItem(INDEX_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as OfflineDownloadRecord[];
      if (!Array.isArray(parsed)) return;
      let dirty = false;
      for (const rec of parsed) {
        if (!rec?.id) continue;
        // An interrupted transfer from a previous session MUST NEVER appear as finished!
        if (rec.state === 'downloading' || rec.state === 'queued') {
          rec.state = 'failed';
          rec.errorMessage = 'Transfer interrupted before completion';
          dirty = true;
        }
        this.records.set(rec.id, rec);
      }
      if (dirty) this.persistIndex();
    } catch {
      // Ignore corrupt index
    }
  }

  private persistIndex(): void {
    if (!this.indexStorage) return;
    try {
      this.indexStorage.setItem(INDEX_STORAGE_KEY, JSON.stringify(Array.from(this.records.values())));
    } catch {
      // Ignore quota errors
    }
  }

  /**
   * Returns all offline records for the active account, newest first.
   */
  getRecordsForActiveAccount(): OfflineDownloadRecord[] {
    this.init();
    return Array.from(this.records.values())
      .filter((r) => r.accountId === this.activeAccountId)
      .sort((a, b) => (b.completedAt || b.updatedAt) - (a.completedAt || a.updatedAt));
  }

  getStats(): OfflineVaultStats {
    const list = this.getRecordsForActiveAccount();
    let readyCount = 0;
    let totalBytes = 0;
    let inProgressCount = 0;
    for (const r of list) {
      if (r.state === 'ready') {
        readyCount++;
        totalBytes += r.bytesDownloaded || r.totalBytes || 0;
      } else if (r.state === 'downloading' || r.state === 'queued') {
        inProgressCount++;
      }
    }
    return { readyCount, totalBytes, inProgressCount };
  }

  /**
   * Finds a deduplicated offline record for a track across playlists & albums:
   * matches by exact (accountId + trackId) first, then canonical (accountId + recordingKey).
   */
  findRecordForTrack(track: Pick<Track, 'id' | 'title' | 'artist'>): OfflineDownloadRecord | null {
    this.init();
    const acc = this.activeAccountId;
    const recKey = buildOfflineRecordingKey(track);

    let byRecordingKey: OfflineDownloadRecord | null = null;
    for (const r of this.records.values()) {
      if (r.accountId !== acc) continue;
      if (r.trackId === track.id) {
        if (r.state === 'ready') return r;
        if (!byRecordingKey) byRecordingKey = r;
      }
      if (r.recordingKey === recKey && r.state === 'ready') {
        byRecordingKey = r;
      }
    }
    return byRecordingKey;
  }

  isTrackAvailableOffline(track: Pick<Track, 'id' | 'title' | 'artist'>): boolean {
    const rec = this.findRecordForTrack(track);
    return rec?.state === 'ready';
  }

  /**
   * Resolves a ready app-private file to an internal playback URL (blob: URL) for offline playback.
   * NEVER mutates the catalog Track object or streamUrl!
   */
  async resolveOfflinePlaybackUrl(track: Pick<Track, 'id' | 'title' | 'artist'>): Promise<{ url: string; record: OfflineDownloadRecord } | null> {
    this.init();
    const rec = this.findRecordForTrack(track);
    if (!rec || rec.state !== 'ready') return null;

    const cached = this.activeBlobUrls.get(rec.id);
    if (cached) {
      return { url: cached, record: rec };
    }

    const read = await this.driver.readBytes(rec.relativeFilePath);
    if (!read.ok || !read.bytes || read.bytes.byteLength < 4096) {
      return null;
    }

    if (typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      const copy = read.bytes.buffer.slice(read.bytes.byteOffset, read.bytes.byteOffset + read.bytes.byteLength) as ArrayBuffer;
      const blob = new Blob([copy], { type: read.mimeType || rec.format || 'audio/mpeg' });
      const blobUrl = URL.createObjectURL(blob);
      this.activeBlobUrls.set(rec.id, blobUrl);
      return { url: blobUrl, record: rec };
    }

    // Node/test environment fallback
    return { url: `lumen-vault://${rec.relativeFilePath}`, record: rec };
  }

  /**
   * Imports a user-selected local audio file directly into Lumen's app-private vault,
   * linked to a catalog track ID (or standalone imported track). Stored privately inside the app,
   * never copied to public Downloads/Music folders.
   */
  async importBytesIntoPrivateVault(params: {
    track: Track;
    bytes: Uint8Array;
    format?: string;
    qualityLabel?: string;
    sourceMediaId?: string;
  }): Promise<OfflineDownloadResult> {
    this.init();
    const { track, bytes, format = 'audio/mpeg', qualityLabel = 'Original Private Audio', sourceMediaId } = params;
    const acc = this.activeAccountId;
    const recId = buildOfflineRecordId(acc, track.id, 'original');
    const relativeFilePath = `${acc.replace(/[^a-zA-Z0-9_-]/g, '_')}/${recId}.lmn`;
    const now = Date.now();

    const record: OfflineDownloadRecord = {
      id: recId,
      accountId: acc,
      trackId: track.id,
      recordingKey: buildOfflineRecordingKey(track),
      title: track.title,
      artist: track.artist,
      album: track.album,
      artworkUrl: track.artworkUrl ?? null,
      durationSec: track.actualMediaDuration || track.duration || 0,
      providerId: 'local-vault-import',
      sourceMediaId: sourceMediaId || track.id,
      format,
      qualityLabel,
      state: 'downloading',
      bytesDownloaded: 0,
      totalBytes: bytes.byteLength,
      relativeFilePath,
      errorMessage: null,
      createdAt: now,
      updatedAt: now,
      completedAt: null
    };

    this.records.set(recId, record);
    this.persistIndex();
    this.notify();

    const saved = await this.driver.saveAtomic(relativeFilePath, bytes, format);
    if (!saved.ok) {
      record.state = 'failed';
      record.errorMessage = saved.error || 'Private vault validation failed';
      record.updatedAt = Date.now();
      this.records.set(recId, { ...record });
      this.persistIndex();
      this.notify();
      return { ok: false, record, message: record.errorMessage };
    }

    record.state = 'ready';
    record.bytesDownloaded = saved.byteLength;
    record.totalBytes = saved.byteLength;
    record.completedAt = Date.now();
    record.updatedAt = record.completedAt;
    record.errorMessage = null;
    this.records.set(recId, { ...record });
    this.persistIndex();
    this.notify();

    return {
      ok: true,
      record,
      message: `Saved "${track.title}" to Lumen's private offline vault`
    };
  }

  /**
   * Dedicated Download entry point (invoked ONLY when user taps Save Offline / Download).
   * Completely separate from ordinary Play and AutoMix caches.
   * NEVER mutates track.streamUrl, restarts playback, or interrupts AutoMix!
   */
  async downloadTrack(track: Track): Promise<OfflineDownloadResult> {
    this.init();
    if (!track?.id) {
      return { ok: false, message: 'Invalid track' };
    }

    // Deduplicate across playlists & albums: if already ready, reuse immediately!
    const existing = this.findRecordForTrack(track);
    if (existing && existing.state === 'ready') {
      return {
        ok: true,
        record: existing,
        message: `"${track.title}" is already saved offline`
      };
    }

    // Respect Wi-Fi-only download preference: queue until Wi-Fi instead of burning cellular data
    const netPerm = LumenStreamingQualityManager.canDownloadOfflineNow();
    if (!netPerm.allowed) {
      const acc = this.activeAccountId;
      const recId = buildOfflineRecordId(acc, track.id, 'high');
      const queuedRec: OfflineDownloadRecord = {
        id: recId,
        accountId: acc,
        trackId: track.id,
        recordingKey: buildOfflineRecordingKey(track),
        title: track.title,
        artist: track.artist,
        album: track.album,
        artworkUrl: track.artworkUrl ?? null,
        durationSec: track.actualMediaDuration || track.duration || 0,
        providerId: 'personal-subsonic',
        sourceMediaId: track.id,
        format: 'audio/mpeg',
        qualityLabel: 'Queued for Wi-Fi',
        state: 'queued',
        bytesDownloaded: 0,
        totalBytes: 0,
        relativeFilePath: `${acc.replace(/[^a-zA-Z0-9_-]/g, '_')}/${recId}.lmn`,
        errorMessage: netPerm.reason || 'Waiting for Wi-Fi',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        completedAt: null
      };
      this.records.set(recId, queuedRec);
      this.persistIndex();
      this.notify();
      return {
        ok: false,
        record: queuedRec,
        message: netPerm.reason || 'Download queued until Wi-Fi is available'
      };
    }

    const resolved = await resolveAuthorizedOfflineSource(track);
    if (!resolved.ok || !resolved.candidate) {
      return {
        ok: false,
        authorizationRequired: Boolean(resolved.authorizationRequired),
        message:
          resolved.reason ||
          'Authorized offline source required — connect your personal server or import an audio file in Settings → Offline Vault.'
      };
    }

    const cand = resolved.candidate;
    const acc = this.activeAccountId;
    const recId = buildOfflineRecordId(acc, track.id, 'high');
    const relativeFilePath = `${acc.replace(/[^a-zA-Z0-9_-]/g, '_')}/${recId}.lmn`;
    const now = Date.now();

    const record: OfflineDownloadRecord = {
      id: recId,
      accountId: acc,
      trackId: track.id,
      recordingKey: buildOfflineRecordingKey(track),
      title: track.title,
      artist: track.artist,
      album: track.album,
      artworkUrl: track.artworkUrl ?? null,
      durationSec: track.actualMediaDuration || track.duration || cand.expectedDurationSec || 0,
      providerId: cand.providerId,
      sourceMediaId: cand.sourceMediaId,
      format: cand.format,
      qualityLabel: cand.qualityLabel,
      state: 'downloading',
      bytesDownloaded: 0,
      totalBytes: 0,
      relativeFilePath,
      errorMessage: null,
      createdAt: now,
      updatedAt: now,
      completedAt: null
    };

    this.records.set(recId, record);
    this.persistIndex();
    this.notify();

    try {
      const response = await fetch(cand.downloadUrl, {
        method: 'GET',
        headers: cand.headers
      });
      if (!response.ok) {
        throw new Error(`Authorized download returned HTTP ${response.status}`);
      }

      const contentLength = parseInt(response.headers.get('content-length') || '0', 10) || 0;
      record.totalBytes = contentLength;

      let bytes: Uint8Array;
      if (response.body && typeof response.body.getReader === 'function') {
        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let received = 0;
        let lastEmit = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            chunks.push(value);
            received += value.byteLength;
            record.bytesDownloaded = received;
            const t = Date.now();
            if (t - lastEmit > 160) {
              lastEmit = t;
              this.records.set(recId, { ...record, updatedAt: t });
              this.notify();
            }
          }
        }
        bytes = new Uint8Array(received);
        let offset = 0;
        for (const c of chunks) {
          bytes.set(c, offset);
          offset += c.byteLength;
        }
      } else {
        const ab = await response.arrayBuffer();
        bytes = new Uint8Array(ab);
      }

      // Validate expected content-length if provided by server
      if (contentLength > 0 && bytes.byteLength < contentLength * 0.95) {
        throw new Error(`Incomplete transfer (${bytes.byteLength} of ${contentLength} bytes)`);
      }

      const saved = await this.driver.saveAtomic(relativeFilePath, bytes, cand.format);
      if (!saved.ok) {
        throw new Error(saved.error || 'Failed to validate private vault file');
      }

      record.state = 'ready';
      record.bytesDownloaded = saved.byteLength;
      record.totalBytes = saved.byteLength;
      record.completedAt = Date.now();
      record.updatedAt = record.completedAt;
      record.errorMessage = null;
      this.records.set(recId, { ...record });
      this.persistIndex();
      this.notify();

      return {
        ok: true,
        record,
        message: `Saved "${track.title}" offline (${cand.qualityLabel})`
      };
    } catch (err: any) {
      record.state = 'failed';
      record.errorMessage = err?.message || 'Offline transfer failed';
      record.updatedAt = Date.now();
      this.records.set(recId, { ...record });
      this.persistIndex();
      this.notify();
      return { ok: false, record, message: record.errorMessage || 'Offline transfer failed' };
    }
  }

  async deleteOfflineRecord(recordId: string): Promise<boolean> {
    this.init();
    const rec = this.records.get(recordId);
    if (!rec) return false;

    const blobUrl = this.activeBlobUrls.get(recordId);
    if (blobUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      try { URL.revokeObjectURL(blobUrl); } catch {}
    }
    this.activeBlobUrls.delete(recordId);

    await this.driver.deleteFile(rec.relativeFilePath);
    this.records.delete(recordId);
    this.persistIndex();
    this.notify();
    return true;
  }
}

export const OfflineDownloadService = new OfflineDownloadManager();
