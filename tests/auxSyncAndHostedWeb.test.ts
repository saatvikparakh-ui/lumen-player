import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compactAuxSessionForCloud,
  isOrphanAuxSessionId,
  mergeAuxSessions,
  resolveAuxInviteSessionId,
  sanitizeAuxPhotoUrl
} from '../src/services/auxSyncLogic.ts';
import { ApiClient } from '../src/services/apiClient.ts';
import type { AuxSession } from '../src/types/auxTypes.ts';

function makeSession(overrides: Partial<AuxSession> = {}): AuxSession {
  return {
    id: 'aux_1796909672712_e8hds',
    hostUserId: 'host_uid',
    hostUsername: 'saat',
    hostDisplayName: 'Saat',
    title: 'Saat Aux Jam',
    status: 'active',
    mode: 'open_queue',
    settings: {
      canReorder: true,
      explicitFiltering: false,
      maxTracksPerParticipant: 100,
      inactivityTimeoutMinutes: 60,
      duplicatePolicy: 'warn_allow'
    },
    participants: [
      {
        id: 'part_host_uid',
        sessionId: 'aux_1796909672712_e8hds',
        userId: 'host_uid',
        username: 'saat',
        displayName: 'Saat',
        photoURL: null,
        role: 'host',
        invitationStatus: 'accepted',
        joinedAt: 1000,
        lastSeenAt: 1000
      }
    ],
    queue: [],
    currentQueueItemId: null,
    events: [],
    createdAt: 1000,
    updatedAt: 1000,
    expiresAt: 100000,
    version: 1,
    ...overrides
  };
}

test('resolveAuxInviteSessionId recovers canonical aux room ID from playlist, song metadata, share ID, or malformed orphan ID', () => {
  // Supabase row where socialService dropped top-level sessionId but kept playlist.id / song.auxSessionId / share id
  assert.equal(
    resolveAuxInviteSessionId({
      id: 'share_aux_aux_1796909672712_e8hds_WczAtgWohYNMaXuosztFAg8Aacn1',
      type: 'aux_invite',
      playlist: { id: 'aux_1796909672712_e8hds' }
    }),
    'aux_1796909672712_e8hds'
  );

  assert.equal(
    resolveAuxInviteSessionId({
      id: 'share_aux_aux_1796909672712_e8hds_WczAtgWohYNMaXuosztFAg8Aacn1',
      type: 'aux_invite',
      song: { auxSessionId: 'aux_1796909672712_e8hds' }
    }),
    'aux_1796909672712_e8hds'
  );

  assert.equal(
    resolveAuxInviteSessionId({
      id: 'share_aux_aux_1796909672712_e8hds_WczAtgWohYNMaXuosztFAg8Aacn1',
      type: 'aux_invite'
    }),
    'aux_1796909672712_e8hds'
  );

  assert.equal(
    isOrphanAuxSessionId('aux_share_aux_aux_1796909672712_e8hds_WczAtgWohYNMaXuosztFAg8Aacn1'),
    true
  );
  assert.equal(
    resolveAuxInviteSessionId({
      sessionId: 'aux_share_aux_aux_1796909672712_e8hds_WczAtgWohYNMaXuosztFAg8Aacn1'
    }),
    'aux_1796909672712_e8hds'
  );
});

test('compactAuxSessionForCloud strips giant base64 photoURLs and local blob/loopback stream URLs', () => {
  const giantDataUri = 'data:image/jpeg;base64,' + 'A'.repeat(25000);
  const queue = Array.from({ length: 51 }, (_, i) => ({
    id: `aux_q_${i}`,
    sessionId: 'aux_1796909672712_e8hds',
    track: {
      id: `trk_${i}`,
      path: '',
      filename: '',
      title: `Track ${i}`,
      artist: 'Tame Impala',
      album: 'Currents',
      duration: 210,
      artworkUrl: 'https://is1-ssl.mzstatic.com/image/thumb/1000x1000bb.jpg',
      streamUrl: i % 2 === 0 ? 'http://127.0.0.1:3847/api/stream' : 'https://cdn.example.com/a.mp3',
      hasArtwork: true,
      addedAt: 1000 + i
    },
    addedByUserId: 'host_uid',
    addedByUsername: 'saat',
    addedByDisplayName: 'Saat',
    addedByPhotoURL: giantDataUri,
    position: i + 1,
    status: i === 0 ? ('playing' as const) : ('pending' as const),
    votes: { host_uid: 1 },
    voteCount: 1,
    addedAt: 1000 + i
  }));

  const rawSession = makeSession({
    participants: [
      {
        id: 'part_host',
        sessionId: 'aux_1796909672712_e8hds',
        userId: 'host_uid',
        username: 'saat',
        displayName: 'Saat',
        photoURL: giantDataUri,
        role: 'host',
        invitationStatus: 'accepted',
        joinedAt: 1000,
        lastSeenAt: 1000
      }
    ],
    queue
  });

  const compacted = compactAuxSessionForCloud(rawSession);
  const serialized = JSON.stringify(compacted);
  assert.ok(serialized.length < 35000, `Expected compact payload < 35 KB, got ${serialized.length}`);
  assert.equal(compacted.participants[0].photoURL, null);
  assert.equal(compacted.queue[0].addedByPhotoURL, null);
  assert.equal(compacted.queue[0].track.streamUrl, '');
  assert.equal(compacted.queue[1].track.streamUrl, 'https://cdn.example.com/a.mp3');
  assert.equal(sanitizeAuxPhotoUrl('https://cdn.example.com/avatar.webp'), 'https://cdn.example.com/avatar.webp');
});

test('mergeAuxSessions preserves host tracks when friend join arrives with empty queue & respects track_removed', () => {
  const trackItem = {
    id: 'aux_q_1',
    sessionId: 'aux_1796909672712_e8hds',
    track: {
      id: 'trk_1',
      path: '',
      filename: '',
      title: 'Nangs',
      artist: 'Tame Impala',
      duration: 108,
      hasArtwork: false,
      addedAt: 1500
    },
    addedByUserId: 'host_uid',
    addedByUsername: 'saat',
    addedByDisplayName: 'Saat',
    position: 1,
    status: 'playing' as const,
    votes: { host_uid: 1 },
    voteCount: 1,
    addedAt: 1500
  };

  const hostRoom = makeSession({ queue: [trackItem], version: 2, updatedAt: 2000 });
  const friendJoinSnapshot = makeSession({
    queue: [],
    version: 3,
    updatedAt: 2100,
    participants: [
      ...hostRoom.participants,
      {
        id: 'part_friend',
        sessionId: hostRoom.id,
        userId: 'friend_uid',
        username: 'test',
        displayName: 'Test',
        photoURL: null,
        role: 'participant',
        invitationStatus: 'accepted',
        joinedAt: 2100,
        lastSeenAt: 2100
      }
    ]
  });

  const merged = mergeAuxSessions(hostRoom, friendJoinSnapshot)!;
  assert.equal(merged.queue.length, 1);
  assert.equal(merged.participants.length, 2);

  // Explicit removal removes item even if stale snapshot still has it
  const removed = makeSession({
    queue: [],
    version: 4,
    updatedAt: 3000,
    events: [
      {
        id: 'evt_rem_1',
        sessionId: hostRoom.id,
        actorUserId: 'host_uid',
        actorUsername: 'saat',
        eventType: 'track_removed',
        payload: { itemId: 'aux_q_1' },
        createdAt: 3000,
        sequence: 2
      }
    ]
  });
  const mergedAfterRemove = mergeAuxSessions(hostRoom, removed)!;
  assert.equal(mergedAfterRemove.queue.length, 0);
});

test('ApiClient on hosted HTTPS web (playlumen.vercel.app) never probes 127.0.0.1 or localhost', () => {
  const prevWin = (globalThis as any).window;
  try {
    (globalThis as any).window = {
      location: {
        protocol: 'https:',
        hostname: 'playlumen.vercel.app',
        origin: 'https://playlumen.vercel.app',
        port: ''
      }
    };
    assert.equal(ApiClient.isHostedPublicWeb(), true);
    const urls = ApiClient.getCandidateUrls();
    assert.ok(urls.includes(ApiClient.PRODUCTION_CLOUD_URL));
    assert.equal(urls.some((u) => u.includes('127.0.0.1') || u.includes('localhost')), false);
    assert.equal(ApiClient.getBaseUrl(), ApiClient.PRODUCTION_CLOUD_URL);
  } finally {
    (globalThis as any).window = prevWin;
  }
});
