import type { Track } from '../types/music';
import type { AuxParticipant, AuxPlaybackState, AuxQueueItem, AuxSession } from '../types/auxTypes';

/**
 * Strips base64 `data:` images and oversized inline URLs so Aux payloads stay tiny (<25 KB for 50 tracks)
 * and never overflow Supabase Realtime Broadcast (~250 KB) or Firestore (1 MiB) limits.
 */
export function sanitizeAuxPhotoUrl(url?: string | null): string | null {
  if (!url || typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (!trimmed || trimmed.startsWith('data:') || trimmed.length > 512) {
    return null;
  }
  return trimmed;
}

/**
 * Compacts a Track to lean, cross-device safe fields (strips host-only blob/loopback stream URLs & undefineds).
 */
export function compactTrackForAux(track: Track): Track {
  const rawStream = track.streamUrl ? String(track.streamUrl) : '';
  const safeStream =
    rawStream.startsWith('blob:') ||
    rawStream.startsWith('file://') ||
    rawStream.includes('127.0.0.1') ||
    rawStream.includes('localhost:')
      ? ''
      : rawStream;

  const base: Track = {
    id: String(track.id || `trk_${Date.now()}`),
    path: String(track.path || ''),
    filename: String(track.filename || ''),
    title: String(track.title || 'Unknown Title'),
    artist: String(track.artist || 'Unknown Artist'),
    album: String(track.album || ''),
    duration: Number(track.duration) || 0,
    artworkUrl: sanitizeAuxPhotoUrl(track.artworkUrl) || (track.artworkUrl && !String(track.artworkUrl).startsWith('data:') ? String(track.artworkUrl) : null),
    hasArtwork: Boolean(track.artworkUrl),
    streamUrl: safeStream,
    addedAt: Number(track.addedAt) || Date.now()
  };

  if ((track as any).provider) {
    (base as any).provider = String((track as any).provider);
  }
  if ((track as any).providerTrackId) {
    (base as any).providerTrackId = String((track as any).providerTrackId);
  }
  return base;
}

/**
 * Produces a lean, undefined-free AuxSession snapshot safe for Supabase Broadcast, Postgres JSONB, and Firestore.
 */
export function compactAuxSessionForCloud(session: AuxSession): AuxSession {
  const compacted: AuxSession = {
    ...session,
    participants: (session.participants || []).map((p) => ({
      ...p,
      photoURL: sanitizeAuxPhotoUrl(p.photoURL)
    })),
    queue: (session.queue || []).map((q) => ({
      ...q,
      addedByPhotoURL: sanitizeAuxPhotoUrl(q.addedByPhotoURL),
      track: compactTrackForAux(q.track)
    }))
  };
  return JSON.parse(JSON.stringify(compacted)) as AuxSession;
}

/**
 * Detects legacy malformed room IDs synthesized from invite share IDs (e.g. `aux_share_aux_<sid>_<uid>`).
 */
export function isOrphanAuxSessionId(sessionId?: string | null): boolean {
  if (!sessionId || typeof sessionId !== 'string') return false;
  return sessionId.startsWith('aux_share_aux_') || sessionId.startsWith('share_aux_');
}

/**
 * Extracts the canonical `aux_...` session ID from any invite / share record, checking:
 * 1) explicit `sessionId` / `session_id` (healing orphan `aux_share_aux_*` prefixes if needed)
 * 2) `session.id`
 * 3) `playlist.id` (where Supabase `song_shares` stores the AuxSession JSON)
 * 4) `song.auxSessionId` / `song.sessionId` (where Supabase `song_shares` stores lightweight metadata)
 * 5) Deterministic share ID pattern `share_aux_<sessionId>_<recipientUid>`
 */
export function resolveAuxInviteSessionId(item: any): string | null {
  if (!item || typeof item !== 'object') return null;

  const extractRealId = (raw?: unknown): string | null => {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith('aux_share_aux_') || trimmed.startsWith('share_aux_')) {
      const m = trimmed.match(/(?:aux_)?share_aux_(aux_[0-9]+_[a-z0-9]+)/i);
      if (m && m[1]) return m[1];
    }
    return trimmed;
  };

  const candidates = [
    item.sessionId,
    item.session_id,
    item.session?.id,
    item.playlist?.id,
    item.song?.auxSessionId,
    item.song?.sessionId,
    item.id
  ];

  for (const cand of candidates) {
    const resolved = extractRealId(cand);
    if (resolved && !resolved.startsWith('share_')) {
      return resolved;
    }
  }

  return null;
}

export function mergeAuxParticipants(
  primary: AuxParticipant[] = [],
  secondary: AuxParticipant[] = []
): AuxParticipant[] {
  const map = new Map<string, AuxParticipant>();
  for (const p of primary) {
    if (p?.userId) map.set(p.userId, p);
  }
  for (const p of secondary) {
    if (!p?.userId) continue;
    const existing = map.get(p.userId);
    if (
      !existing ||
      (existing.invitationStatus === 'invited' && p.invitationStatus === 'accepted') ||
      (p.lastSeenAt || 0) > (existing.lastSeenAt || 0)
    ) {
      map.set(p.userId, { ...(existing || {}), ...p });
    }
  }
  return Array.from(map.values());
}

function pickNewerPlaybackState(
  a?: AuxPlaybackState | null,
  b?: AuxPlaybackState | null
): AuxPlaybackState | undefined {
  if (!a && !b) return undefined;
  if (!a) return b || undefined;
  if (!b) return a || undefined;
  const seqA = Number(a.sequence || 0);
  const seqB = Number(b.sequence || 0);
  if (seqB > seqA) return b;
  if (seqA > seqB) return a;
  return Number(b.updatedAt || 0) >= Number(a.updatedAt || 0) ? b : a;
}

/**
 * Merges two snapshots of the same Aux room without letting empty join snapshots clobber a populated queue
 * and while unioning tracks added independently unless explicitly removed via `track_removed` events.
 */
export function mergeAuxSessions(
  currentBest: AuxSession | null,
  incoming: AuxSession | null
): AuxSession | null {
  if (!incoming) return currentBest;
  if (!currentBest) return incoming;
  if (currentBest.id !== incoming.id) return currentBest;

  const verA = Number(currentBest.version || 0);
  const updA = Number(currentBest.updatedAt || 0);
  const verB = Number(incoming.version || 0);
  const updB = Number(incoming.updatedAt || 0);

  const incomingIsNewer = verB > verA || (verB === verA && updB >= updA);
  const primary = incomingIsNewer ? incoming : currentBest;
  const secondary = incomingIsNewer ? currentBest : incoming;

  const primaryQueue = Array.isArray(primary.queue) ? primary.queue : [];
  const secondaryQueue = Array.isArray(secondary.queue) ? secondary.queue : [];

  // Collect explicit track_removed IDs and check if a reorder/shuffle/vote happened on primary
  const removedItemIds = new Set<string>();
  const combinedEventsMap = new Map<string, any>();
  for (const ev of [...(primary.events || []), ...(secondary.events || [])]) {
    if (ev?.id && !combinedEventsMap.has(ev.id)) {
      combinedEventsMap.set(ev.id, ev);
    }
    if (ev?.eventType === 'track_removed' && ev?.payload?.itemId) {
      removedItemIds.add(String(ev.payload.itemId));
    }
  }
  const mergedEvents = Array.from(combinedEventsMap.values())
    .sort((x, y) => Number(y.createdAt || 0) - Number(x.createdAt || 0))
    .slice(0, 50);

  // Never let an empty queue overwrite a populated queue unless explicit removals cleared it
  const hasExplicitRemoval =
    primary.events?.some((e) => e.eventType === 'track_removed') ||
    removedItemIds.size > 0;

  let mergedQueue: AuxQueueItem[];
  if (primaryQueue.length === 0 && secondaryQueue.length > 0 && !hasExplicitRemoval) {
    mergedQueue = secondaryQueue;
  } else {
    const queueMap = new Map<string, AuxQueueItem>();
    for (const q of primaryQueue) {
      if (q?.id && !removedItemIds.has(q.id)) {
        queueMap.set(q.id, q);
      }
    }
    // Preserve tracks added concurrently on the secondary snapshot if not removed or already present
    for (const q of secondaryQueue) {
      if (!q?.id || removedItemIds.has(q.id)) continue;
      if (!queueMap.has(q.id)) {
        // Only resurrect items added recently or when primary didn't perform a newer explicit removal
        const primaryRemovedAfter = (primary.events || []).some(
          (e) => e.eventType === 'track_removed' && Number(e.createdAt || 0) >= Number(q.addedAt || 0)
        );
        if (!primaryRemovedAfter) {
          queueMap.set(q.id, q);
        }
      }
    }
    mergedQueue = Array.from(queueMap.values());
  }

  const playbackState = pickNewerPlaybackState(currentBest.playbackState, incoming.playbackState);
  const resolvedCurrentItemId =
    playbackState?.itemId ||
    primary.currentQueueItemId ||
    secondary.currentQueueItemId ||
    mergedQueue.find((q) => q.status === 'playing')?.id ||
    mergedQueue[0]?.id ||
    null;

  return {
    ...primary,
    participants: mergeAuxParticipants(primary.participants, secondary.participants),
    queue: mergedQueue,
    currentQueueItemId: resolvedCurrentItemId,
    playbackState,
    events: mergedEvents,
    version: Math.max(verA, verB),
    updatedAt: Math.max(updA, updB)
  };
}
