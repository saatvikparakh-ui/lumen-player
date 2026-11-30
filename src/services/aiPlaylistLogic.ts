import type { Track } from '../types/music';

export interface ParsedAiPrompt {
  targetDurationSeconds: number;
  title: string;
  searchQueries: string[];
}

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'with', 'for', 'and', 'or', 'of', 'to', 'in', 'on', 'by',
  'playlist', 'mix', 'session', 'songs', 'tracks', 'music', 'vibe', 'vibes',
  'minute', 'minutes', 'min', 'mins', 'hour', 'hours', 'hr', 'hrs', 'like',
  'create', 'make', 'generate', 'me', 'some', 'good', 'best'
]);

/**
 * Extracts duration target, playlist title, and diverse search queries from a natural-language prompt.
 */
export function parseAiPlaylistPrompt(prompt: string, defaultDurationSec = 2400): ParsedAiPrompt {
  const raw = (prompt || '').trim();
  const lower = raw.toLowerCase();

  let targetDurationSeconds = defaultDurationSec;
  const minMatch = lower.match(/(\d+)\s*[-\s]*(?:minute|minutes|min|mins)\b/);
  const hrMatch = lower.match(/(\d+(?:\.\d+)?)\s*[-\s]*(?:hour|hours|hr|hrs)\b/);
  if (minMatch) {
    targetDurationSeconds = Math.max(900, Math.min(5400, parseInt(minMatch[1], 10) * 60));
  } else if (hrMatch) {
    targetDurationSeconds = Math.max(900, Math.min(7200, Math.round(parseFloat(hrMatch[1]) * 3600)));
  }

  const likeMatch = raw.match(/\blike\s+([A-Za-z0-9\s&'.-]+?)(?:$|,|\band\b|\bwith\b|\bfor\b)/i);
  const cleanedCoreWords = raw
    .replace(/\b\d+\s*[-\s]*(?:minute|minutes|min|mins|hour|hours|hr|hrs)\b/gi, ' ')
    .replace(/[^a-zA-Z0-9\s'-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOP_WORDS.has(w.toLowerCase()));

  const queries: string[] = [];
  if (likeMatch?.[1]) {
    queries.push(likeMatch[1].trim());
  }
  if (cleanedCoreWords.length > 0) {
    queries.push(cleanedCoreWords.slice(0, 5).join(' '));
  }

  const isNightDrive = lower.includes('night') || lower.includes('drive') || lower.includes('driving');
  const isPsychedelicRock = lower.includes('psychedelic') || (lower.includes('rock') && isNightDrive);
  const isSynthwave = lower.includes('synthwave') || lower.includes('dreamy');
  const isGymTrap = lower.includes('gym') || lower.includes('workout') || lower.includes('rage') || lower.includes('trap');
  const isChillStudy = lower.includes('chill') || lower.includes('study') || lower.includes('late-night');

  let title = 'LUMEN AI Mix';
  if (isPsychedelicRock) {
    title = 'Midnight Psychedelic Drive';
    queries.push('Tame Impala psychedelic rock', 'Pond Unknown Mortal Orchestra', 'Pink Floyd Khruangbin');
  } else if (isNightDrive) {
    title = 'Midnight Drive Session';
    queries.push('Kavinsky Nightcall M83', 'The Weeknd After Hours', 'Cigarettes After Sex');
  } else if (isChillStudy) {
    title = likeMatch?.[1] ? `${likeMatch[1].trim()} Haze & Focus` : 'Late-Night Focus Session';
    queries.push('Tame Impala chill', 'Men I Trust', 'Mac DeMarco chill');
  } else if (isGymTrap) {
    title = 'Adrenaline Rage & Bass';
    queries.push('Travis Scott hype', 'Playboi Carti rage', 'Future Metro Boomin');
  } else if (isSynthwave) {
    title = 'Neon Dreamwave Horizon';
    queries.push('M83 Midnight City', 'Beach House indie pop', 'The Midnight synthwave');
  } else if (cleanedCoreWords.length > 0) {
    const titleWords = cleanedCoreWords.slice(0, 4).map((w) => w.charAt(0).toUpperCase() + w.slice(1));
    title = `${titleWords.join(' ')} Mix`;
  }

  const dedupedQueries = Array.from(new Set(queries.map((q) => q.trim()).filter(Boolean))).slice(0, 4);
  if (dedupedQueries.length === 0) {
    dedupedQueries.push('indie alternative chill');
  }

  return {
    targetDurationSeconds,
    title,
    searchQueries: dedupedQueries
  };
}

/**
 * Sequences candidate tracks cleanly into a playlist up to targetDurationSeconds,
 * deduplicating tracks and capping consecutive repeats from any single artist.
 */
export function sequenceAiTracks(candidates: Track[], targetDurationSeconds: number): {
  tracks: Track[];
  totalDurationSeconds: number;
} {
  const seen = new Set<string>();
  const artistCounts = new Map<string, number>();
  const uniquePool: Track[] = [];

  for (const t of candidates) {
    if (!t?.title) continue;
    const key = `${(t.artist || '').toLowerCase().trim()}::${t.title.toLowerCase().trim()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    uniquePool.push(t);
  }

  const selected: Track[] = [];
  let totalDurationSeconds = 0;
  let lastArtist = '';

  const maxPerArtist = uniquePool.length >= 16 ? 2 : 3;
  const remaining = [...uniquePool];

  while (remaining.length > 0) {
    let pickIndex = remaining.findIndex((t) => {
      const a = (t.artist || '').toLowerCase().trim();
      const count = artistCounts.get(a) || 0;
      return a !== lastArtist && count < maxPerArtist;
    });
    if (pickIndex === -1) {
      pickIndex = remaining.findIndex((t) => (artistCounts.get((t.artist || '').toLowerCase().trim()) || 0) < maxPerArtist);
    }
    if (pickIndex === -1) pickIndex = 0;

    const [picked] = remaining.splice(pickIndex, 1);
    const dur = picked.duration && picked.duration > 30 ? picked.duration : 210;

    if (totalDurationSeconds + dur <= targetDurationSeconds + 180 || selected.length < 6) {
      selected.push(picked);
      totalDurationSeconds += dur;
      const a = (picked.artist || '').toLowerCase().trim();
      lastArtist = a;
      artistCounts.set(a, (artistCounts.get(a) || 0) + 1);
    }

    if (totalDurationSeconds >= targetDurationSeconds && selected.length >= 8) {
      break;
    }
    if (selected.length >= 20) break;
  }

  return { tracks: selected, totalDurationSeconds };
}
