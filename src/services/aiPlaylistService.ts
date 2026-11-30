import { Track } from '../types/music';
import { ApiClient } from './apiClient';
import { StreamingService } from './streamingService';
import { LikedService } from './likedService';
import { parseAiPlaylistPrompt, sequenceAiTracks } from './aiPlaylistLogic';

export { parseAiPlaylistPrompt, sequenceAiTracks, type ParsedAiPrompt } from './aiPlaylistLogic';

export interface GeneratedAiPlaylist {
  title: string;
  description: string;
  tracks: Track[];
  totalDurationSeconds: number;
  targetDurationSeconds: number;
}

/**
 * Generates a curated playlist reliably on Desktop, Mobile, and Web:
 * runs direct verified track discovery in parallel with the cloud recommendation engine
 * (explicitly targeting cloud Render instead of dead localhost audio ports) so Create with AI
 * never fails with relative `/api/...` network errors or returns an empty playlist.
 */
export async function generateAiPlaylist(
  prompt: string,
  targetDurationSeconds?: number
): Promise<GeneratedAiPlaylist> {
  const parsed = parseAiPlaylistPrompt(prompt, targetDurationSeconds || 2400);
  const goalDuration = targetDurationSeconds || parsed.targetDurationSeconds;

  const queryBatchesPromise = Promise.all(
    parsed.searchQueries.map((q) => StreamingService.searchVerifiedTracks(q).catch(() => [] as Track[]))
  );

  const cloudPromise = (async (): Promise<Partial<GeneratedAiPlaylist> | null> => {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4500);
      const res = await fetch(`${ApiClient.PRODUCTION_CLOUD_URL}/api/recommendations/generate-playlist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt, targetDuration: goalDuration }),
        signal: controller.signal
      });
      clearTimeout(timer);
      if (!res.ok) return null;
      const data = await res.json();
      if (data?.success && data?.playlist && Array.isArray(data.playlist.tracks) && data.playlist.tracks.length >= 4) {
        return data.playlist;
      }
    } catch {
      // Cloud fallback failed/timed out — client-side verified discovery handles it seamlessly
    }
    return null;
  })();

  const [cloudPlaylist, batches] = await Promise.all([cloudPromise, queryBatchesPromise]);

  const interleaved: Track[] = [];
  if (cloudPlaylist?.tracks?.length) {
    interleaved.push(...cloudPlaylist.tracks);
  }
  const maxLen = batches.reduce((m, b) => Math.max(m, b.length), 0);
  for (let i = 0; i < maxLen; i++) {
    for (const batch of batches) {
      if (batch[i]) interleaved.push(batch[i]);
    }
  }

  if (interleaved.length === 0) {
    const liked = LikedService.getLikedTracks();
    if (liked.length > 0) {
      interleaved.push(...liked);
    }
  }

  const sequenced = sequenceAiTracks(interleaved, goalDuration);
  if (sequenced.tracks.length === 0) {
    throw new Error('Could not find matching tracks right now. Check your internet connection and try again.');
  }

  return {
    title: cloudPlaylist?.title || parsed.title,
    description:
      cloudPlaylist?.description ||
      `Curated by LUMEN AI Recommendation Engine from request: "${prompt.trim()}"`,
    tracks: sequenced.tracks,
    totalDurationSeconds: sequenced.totalDurationSeconds,
    targetDurationSeconds: goalDuration
  };
}
