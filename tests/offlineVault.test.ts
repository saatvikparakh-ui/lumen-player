import test from 'node:test';
import assert from 'node:assert/strict';

import {
  isStrictRecordingMatch,
  type OfflineDownloadRecord
} from '../src/services/offline/offlineDownloadTypes.ts';
import { OfflineDownloadManager } from '../src/services/offline/offlineDownloadService.ts';
import type { OfflineVaultDriver } from '../src/services/offline/offlineVaultStorage.ts';
import type { Track } from '../src/types/music.ts';

function createMemoryVaultDriver() {
  const files = new Map<string, { bytes: Uint8Array; mimeType: string }>();
  const driver: OfflineVaultDriver = {
    async saveAtomic(relativePath, bytes, mimeType) {
      if (bytes.byteLength < 4096) {
        return { ok: false, byteLength: 0, error: 'Too small' };
      }
      files.set(relativePath, { bytes: new Uint8Array(bytes), mimeType });
      return { ok: true, byteLength: bytes.byteLength };
    },
    async readBytes(relativePath) {
      const f = files.get(relativePath);
      if (!f) return { ok: false, error: 'Not found' };
      return { ok: true, bytes: f.bytes, mimeType: f.mimeType };
    },
    async deleteFile(relativePath) {
      return files.delete(relativePath);
    },
    async cleanupStalePartials() {
      let removed = 0;
      for (const k of Array.from(files.keys())) {
        if (k.endsWith('.part')) {
          files.delete(k);
          removed++;
        }
      }
      return removed;
    }
  };
  return { driver, files };
}

function createMemoryIndexStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => {
      map.set(k, v);
    }
  };
}

test('Offline Vault: strict recording matcher rejects live, remix, a cappella, and unrelated same-title tracks', () => {
  const studioTrack = { title: 'Call Out My Name', artist: 'The Weeknd', duration: 228 };

  // Exact studio match passes
  assert.equal(
    isStrictRecordingMatch(studioTrack, { title: 'Call Out My Name', artist: 'The Weeknd', durationSec: 235 }).matched,
    true
  );
  // A Cappella rejected
  assert.equal(
    isStrictRecordingMatch(studioTrack, { title: 'Call Out My Name (A Cappella)', artist: 'The Weeknd', durationSec: 224 }).matched,
    false
  );
  // Live rejected
  assert.equal(
    isStrictRecordingMatch(studioTrack, { title: 'Call Out My Name (Live)', artist: 'The Weeknd', durationSec: 240 }).matched,
    false
  );
  // Remix rejected
  assert.equal(
    isStrictRecordingMatch(studioTrack, { title: 'Call Out My Name (Remix)', artist: 'The Weeknd', durationSec: 228 }).matched,
    false
  );
  // Unrelated artist with identical title rejected
  assert.equal(
    isStrictRecordingMatch(studioTrack, { title: 'Call Out My Name', artist: '24US', durationSec: 228 }).matched,
    false
  );
});

test('Offline Vault: atomic storage, 1 file serves 3 playlists, zero streamUrl mutation, and cold-start airplane playback', async () => {
  const { driver, files } = createMemoryVaultDriver();
  const indexStore = createMemoryIndexStorage();
  const mgr = new OfflineDownloadManager(driver, indexStore);
  mgr.init('user_42');

  const trackB: Track = {
    id: 'cat_track_b',
    title: 'After Hours',
    artist: 'The Weeknd',
    album: 'After Hours',
    duration: 361,
    artworkUrl: 'https://example.com/art.jpg',
    hasArtwork: true,
    streamUrl: 'https://cdn.example.com/original_stream_b.mp4'
  };

  // Simulate saving B into app-private vault while B is queued for AutoMix
  const fakeAudioBytes = new Uint8Array(16384);
  fakeAudioBytes.fill(0x55);

  const res = await mgr.importBytesIntoPrivateVault({
    track: trackB,
    bytes: fakeAudioBytes,
    format: 'audio/mp4',
    qualityLabel: '320kbps AAC'
  });

  assert.equal(res.ok, true);
  assert.equal(res.record?.state, 'ready');
  // 1. Download completion MUST NEVER mutate catalog track.streamUrl!
  assert.equal(trackB.streamUrl, 'https://cdn.example.com/original_stream_b.mp4');
  // 2. Stored in app-private relative .lmn path (not public device folder)
  assert.ok(res.record!.relativeFilePath.endsWith('.lmn'));
  assert.equal(files.size, 1);

  // 3. Same single saved file serves 3 different playlists referencing the same recording
  const pl1Track = { id: 'cat_track_b', title: 'After Hours', artist: 'The Weeknd' };
  const pl2Track = { id: 'pl2_alias_id', title: 'After Hours', artist: 'The Weeknd' };
  const pl3Track = { id: 'pl3_alias_id', title: 'After Hours (Deluxe)', artist: 'The Weeknd' };
  assert.equal(mgr.isTrackAvailableOffline(pl1Track), true);
  assert.equal(mgr.isTrackAvailableOffline(pl2Track), true);
  assert.equal(mgr.isTrackAvailableOffline(pl3Track), true);
  assert.equal(files.size, 1);

  // 4. Cold-start in airplane mode: brand-new manager instance loads index & resolves private file
  const coldStartMgr = new OfflineDownloadManager(driver, indexStore);
  coldStartMgr.init('user_42');
  const playback = await coldStartMgr.resolveOfflinePlaybackUrl(trackB);
  assert.ok(playback !== null && playback.url.length > 0);
  assert.equal(playback!.record.trackId, 'cat_track_b');

  // 5. Interrupted transfer from previous session NEVER appears as ready on cold start
  const corruptedList: OfflineDownloadRecord[] = [
    ...coldStartMgr.getRecordsForActiveAccount(),
    {
      id: 'user_42__interrupted__high',
      accountId: 'user_42',
      trackId: 'interrupted',
      recordingKey: 'artist::interrupted',
      title: 'Interrupted Song',
      artist: 'Artist',
      durationSec: 200,
      providerId: 'personal-subsonic',
      sourceMediaId: 'src_99',
      format: 'audio/mpeg',
      qualityLabel: '320kbps',
      state: 'downloading',
      bytesDownloaded: 1024,
      totalBytes: 5000000,
      relativeFilePath: 'user_42/interrupted.lmn',
      createdAt: Date.now(),
      updatedAt: Date.now()
    }
  ];
  indexStore.setItem('lumen_offline_vault_index_v1', JSON.stringify(corruptedList));

  const coldStart2 = new OfflineDownloadManager(driver, indexStore);
  coldStart2.init('user_42');
  assert.equal(
    coldStart2.isTrackAvailableOffline({ id: 'interrupted', title: 'Interrupted Song', artist: 'Artist' }),
    false
  );
  const failedRec = coldStart2.findRecordForTrack({ id: 'interrupted', title: 'Interrupted Song', artist: 'Artist' });
  assert.equal(failedRec?.state, 'failed');
});
