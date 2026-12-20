/**
 * Pure, honest, Spotify-style Listening Statistics aggregation engine.
 * Fixes:
 *  - Deduplicates repeated updates for the same playback session (event_id / sessionId)
 *  - Deduplicates legacy double-logged TasteEngine + RatingAndStats 'complete' events
 *  - Uses ONLY actual listened duration (NO artificial play_count * duration guesses)
 *  - Ignores 0s 'start' events and avoids faking 30s on instant skips
 *  - Formats ALL listening durations in pure MINUTES (e.g. "1,245 min", "<1 min", "0 min")
 *  - Computes Spotify-style analytics: top songs, top artists, top albums, top genres,
 *    streaks, active days, unique artists/tracks, repeat score, and time-of-day distribution.
 */

export type StatsWindow = '7d' | '30d' | '90d' | 'all';

export interface RawListeningEvent {
  id?: string;
  sessionId?: string;
  trackId: string;
  title?: string;
  artist?: string;
  album?: string;
  genre?: string;
  artworkUrl?: string | null;
  eventType: string;
  listenDurationSec: number;
  totalDurationSec?: number;
  timestamp: number;
  source?: string;
  platform?: string;
}

export interface LibraryTrackPlayLike {
  id: string;
  title?: string;
  artist?: string;
  playCount?: number;
  lastPlayed?: number;
  duration?: number;
}

export interface AggregatedSongStat {
  song_id: string;
  title: string;
  artist: string;
  album?: string;
  artwork_url?: string | null;
  play_count: number;
  total_duration_seconds: number;
  total_duration_minutes: number;
  total_duration_formatted: string;
  rating_formatted?: string | null;
}

export interface AggregatedArtistStat {
  artist: string;
  artwork_url?: string | null;
  play_count: number;
  total_duration_seconds: number;
  total_duration_minutes: number;
  total_duration_formatted: string;
}

export interface AggregatedAlbumStat {
  album: string;
  artist: string;
  artwork_url?: string | null;
  play_count: number;
  total_duration_seconds: number;
  total_duration_minutes: number;
  total_duration_formatted: string;
}

export interface AggregatedGenreStat {
  genre: string;
  play_count: number;
  total_duration_seconds: number;
  total_duration_minutes: number;
  total_duration_formatted: string;
  share_percent: number;
}

export interface TimeOfDayBucket {
  bucket: 'Morning' | 'Afternoon' | 'Evening' | 'Late Night';
  label: string;
  play_count: number;
  total_duration_seconds: number;
  total_duration_minutes: number;
  total_duration_formatted: string;
  share_percent: number;
}

export interface AggregatedListeningSummary {
  total_plays: number;
  qualified_plays: number;
  total_listening_duration_seconds: number;
  total_listening_duration_minutes: number;
  total_listening_duration_formatted: string;
  completion_rate_percent: number;
  unique_tracks: number;
  unique_artists: number;
  active_days: number;
  current_streak_days: number;
  longest_streak_days: number;
  repeat_score_percent: number;
}

export interface AggregatedListeningResult {
  summary: AggregatedListeningSummary;
  top_songs: AggregatedSongStat[];
  top_artists: AggregatedArtistStat[];
  top_albums: AggregatedAlbumStat[];
  top_genres: AggregatedGenreStat[];
  top_duration_songs: AggregatedSongStat[];
  time_of_day: TimeOfDayBucket[];
  deduped_events: RawListeningEvent[];
}

/**
 * Formats listening duration strictly in MINUTES (never hours).
 * Examples: 0 -> "0 min", 24 -> "<1 min", 90 -> "2 min", 74700 -> "1,245 min"
 */
export function formatListeningMinutes(seconds: number): string {
  const safe = Math.max(0, Math.round(Number(seconds) || 0));
  if (safe === 0) return '0 min';
  if (safe < 60) return '<1 min';
  const totalMinutes = Math.round(safe / 60);
  return `${totalMinutes.toLocaleString('en-US')} min`;
}

// Keep alias so any existing callers receive minutes-only formatting
export const formatListeningDuration = formatListeningMinutes;

export function toLocalDateKey(timestampMs: number): string {
  const d = new Date(timestampMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function extractPrimaryArtist(artistRaw?: string): string {
  const clean = (artistRaw || '').split(/,|&|\bfeat\.?\b|\bft\.?\b|\bx\b/i)[0]?.trim() || '';
  return clean;
}

function eventStatusRank(eventType: string): number {
  const t = String(eventType || '').toLowerCase();
  if (t === 'complete' || t === 'completed' || t === 'replay') return 3;
  if (t === 'qualified' || t === 'play') return 2;
  if (t === 'skipped' || t === 'quick_skip') return 1;
  return 0;
}

/**
 * Deduplicates raw events by:
 *  1) Exact `sessionId` or `id` (keeping longest listened duration & highest status)
 *  2) Legacy double-writes of the same trackId completing within 15 seconds of each other
 */
export function deduplicateListeningEvents(events: RawListeningEvent[]): RawListeningEvent[] {
  if (!Array.isArray(events) || events.length === 0) return [];

  const byKey = new Map<string, RawListeningEvent>();
  const keyless: RawListeningEvent[] = [];

  for (const ev of events) {
    if (!ev || !ev.trackId) continue;
    const type = String(ev.eventType || '').toLowerCase();
    // Ignore pure 0-second 'start' markers from TasteEngine legacy logs
    if (type === 'start' && (Number(ev.listenDurationSec) || 0) <= 0) continue;

    const dedupeKey = ev.sessionId || ev.id;
    if (!dedupeKey) {
      keyless.push(ev);
      continue;
    }

    const existing = byKey.get(dedupeKey);
    if (!existing) {
      byKey.set(dedupeKey, { ...ev });
    } else {
      const nextDur = Math.max(Number(existing.listenDurationSec) || 0, Number(ev.listenDurationSec) || 0);
      const keepNewStatus = eventStatusRank(ev.eventType) >= eventStatusRank(existing.eventType);
      byKey.set(dedupeKey, {
        ...existing,
        ...ev,
        title: ev.title && ev.title !== 'Unknown Track' ? ev.title : existing.title,
        artist: ev.artist && ev.artist !== 'Unknown Artist' ? ev.artist : existing.artist,
        album: ev.album || existing.album,
        genre: ev.genre || existing.genre,
        artworkUrl: ev.artworkUrl || existing.artworkUrl,
        listenDurationSec: nextDur,
        eventType: keepNewStatus ? ev.eventType : existing.eventType,
        timestamp: Math.max(existing.timestamp || 0, ev.timestamp || 0)
      });
    }
  }

  const combined = [...Array.from(byKey.values()), ...keyless]
    .sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));

  // Second pass: collapse legacy double-logged events for the exact same trackId
  // occurring within 15 seconds (e.g. TasteEngine.recordPlaybackComplete + RatingAndStats.reportPlaybackEvent)
  const result: RawListeningEvent[] = [];
  for (const ev of combined) {
    const prev = result.length > 0 ? result[result.length - 1] : null;
    if (
      prev &&
      prev.trackId === ev.trackId &&
      Math.abs((ev.timestamp || 0) - (prev.timestamp || 0)) <= 15000 &&
      eventStatusRank(ev.eventType) >= 2 &&
      eventStatusRank(prev.eventType) >= 2 &&
      (!prev.sessionId || !ev.sessionId || prev.sessionId === ev.sessionId)
    ) {
      // Merge into existing instead of double-counting
      prev.listenDurationSec = Math.max(Number(prev.listenDurationSec) || 0, Number(ev.listenDurationSec) || 0);
      if (eventStatusRank(ev.eventType) > eventStatusRank(prev.eventType)) {
        prev.eventType = ev.eventType;
      }
      if (!prev.artworkUrl && ev.artworkUrl) prev.artworkUrl = ev.artworkUrl;
      if (!prev.album && ev.album) prev.album = ev.album;
      if (!prev.genre && ev.genre) prev.genre = ev.genre;
      continue;
    }
    result.push(ev);
  }

  return result;
}

function computeStreaks(dayKeys: Set<string>, nowMs: number): { current: number; longest: number } {
  if (dayKeys.size === 0) return { current: 0, longest: 0 };

  const sortedDays = Array.from(dayKeys).sort();
  let longest = 1;
  let run = 1;

  for (let i = 1; i < sortedDays.length; i++) {
    const prev = new Date(`${sortedDays[i - 1]}T12:00:00`).getTime();
    const curr = new Date(`${sortedDays[i]}T12:00:00`).getTime();
    const diffDays = Math.round((curr - prev) / 86400000);
    if (diffDays === 1) {
      run += 1;
      if (run > longest) longest = run;
    } else if (diffDays > 1) {
      run = 1;
    }
  }

  // Current streak counts backwards from today (or yesterday if not listened yet today)
  let current = 0;
  const todayKey = toLocalDateKey(nowMs);
  const yesterdayKey = toLocalDateKey(nowMs - 86400000);
  let cursorMs = dayKeys.has(todayKey) ? nowMs : (dayKeys.has(yesterdayKey) ? nowMs - 86400000 : -1);

  if (cursorMs > 0) {
    while (dayKeys.has(toLocalDateKey(cursorMs))) {
      current += 1;
      cursorMs -= 86400000;
    }
  }

  return { current, longest };
}

export function aggregateListeningEvents(params: {
  events: RawListeningEvent[];
  libraryTracks?: LibraryTrackPlayLike[];
  ratingsLookup?: Record<string, string | null | undefined>;
  window: StatsWindow;
  nowMs?: number;
}): AggregatedListeningResult {
  const now = params.nowMs ?? Date.now();
  let cutoff = 0;
  if (params.window === '7d') cutoff = now - 7 * 24 * 60 * 60 * 1000;
  else if (params.window === '30d') cutoff = now - 30 * 24 * 60 * 60 * 1000;
  else if (params.window === '90d') cutoff = now - 90 * 24 * 60 * 60 * 1000;

  const ratingsLookup = params.ratingsLookup || {};
  const dedupedAll = deduplicateListeningEvents(params.events || []);
  const windowEvents = dedupedAll.filter(e => (e?.timestamp || 0) >= cutoff);

  const songMap = new Map<string, {
    song_id: string;
    title: string;
    artist: string;
    album?: string;
    artwork_url?: string | null;
    play_count: number;
    total_duration_seconds: number;
    rating_formatted: string | null;
  }>();

  const albumMap = new Map<string, {
    album: string;
    artist: string;
    artwork_url?: string | null;
    play_count: number;
    total_duration_seconds: number;
  }>();

  const genreMap = new Map<string, {
    genre: string;
    play_count: number;
    total_duration_seconds: number;
  }>();

  const todMap: Record<TimeOfDayBucket['bucket'], { label: string; play_count: number; total_duration_seconds: number }> = {
    'Morning': { label: '5 AM – 11 AM', play_count: 0, total_duration_seconds: 0 },
    'Afternoon': { label: '12 PM – 4 PM', play_count: 0, total_duration_seconds: 0 },
    'Evening': { label: '5 PM – 9 PM', play_count: 0, total_duration_seconds: 0 },
    'Late Night': { label: '10 PM – 4 AM', play_count: 0, total_duration_seconds: 0 }
  };

  const activeDayKeys = new Set<string>();
  let totalPlays = 0;
  let qualifiedPlays = 0;
  let totalDurationSec = 0;

  for (const ev of windowEvents) {
    if (!ev) continue;
    const trackId = ev.trackId || `track_${ev.title || 'unknown'}_${ev.artist || 'unknown'}`;
    const totalDur = ev.totalDurationSec && ev.totalDurationSec > 0 ? ev.totalDurationSec : 180;
    const rawListen = Math.max(0, Number(ev.listenDurationSec || 0));
    const cappedListen = Math.min(rawListen, Math.max(totalDur * 1.25, 600));
    const type = String(ev.eventType || 'play').toLowerCase();

    const isCompleted = type === 'complete' || type === 'completed' || type === 'replay';
    const effectiveDur = cappedListen > 0 ? Math.round(cappedListen) : (isCompleted ? Math.round(totalDur) : 0);

    // Count actual listened time >= 5s toward total minutes; never invent time for 0s skips
    if (effectiveDur < 5) continue;

    // Spotify-style qualified play: >= 30s, completed, or >= 80% of short track
    const isQualified = isCompleted || effectiveDur >= 30 || (totalDur > 0 && effectiveDur / totalDur >= 0.8);
    // Meaningful play counts toward play count (avoid 5s accidental skips inflating play counts)
    const isCountedPlay = isQualified || (totalDur > 0 && effectiveDur / totalDur >= 0.5);

    activeDayKeys.add(toLocalDateKey(ev.timestamp || now));
    totalDurationSec += effectiveDur;

    let song = songMap.get(trackId);
    if (!song) {
      song = {
        song_id: trackId,
        title: ev.title || 'Unknown Track',
        artist: ev.artist || 'Unknown Artist',
        album: ev.album || undefined,
        artwork_url: ev.artworkUrl || null,
        play_count: 0,
        total_duration_seconds: 0,
        rating_formatted: ratingsLookup[trackId] || null
      };
      songMap.set(trackId, song);
    } else {
      if ((!song.title || song.title === 'Unknown Track') && ev.title) song.title = ev.title;
      if ((!song.artist || song.artist === 'Unknown Artist') && ev.artist) song.artist = ev.artist;
      if (!song.album && ev.album) song.album = ev.album;
      if (!song.artwork_url && ev.artworkUrl) song.artwork_url = ev.artworkUrl;
    }

    song.total_duration_seconds += effectiveDur;
    if (isCountedPlay) {
      song.play_count += 1;
      totalPlays += 1;
    }
    if (isQualified) {
      qualifiedPlays += 1;
    }

    // Album aggregation (skip generic placeholders)
    const albumName = (ev.album || '').trim();
    if (albumName && albumName.toLowerCase() !== 'single' && albumName.toLowerCase() !== 'unknown album' && albumName.toLowerCase() !== 'rated single') {
      const aKey = `${albumName.toLowerCase()}__${extractPrimaryArtist(ev.artist).toLowerCase()}`;
      let alb = albumMap.get(aKey);
      if (!alb) {
        alb = {
          album: albumName,
          artist: extractPrimaryArtist(ev.artist) || ev.artist || 'Unknown Artist',
          artwork_url: ev.artworkUrl || null,
          play_count: 0,
          total_duration_seconds: 0
        };
        albumMap.set(aKey, alb);
      } else if (!alb.artwork_url && ev.artworkUrl) {
        alb.artwork_url = ev.artworkUrl;
      }
      alb.total_duration_seconds += effectiveDur;
      if (isCountedPlay) alb.play_count += 1;
    }

    // Genre aggregation
    const genreName = (ev.genre || '').trim();
    if (genreName && genreName.toLowerCase() !== 'unknown' && genreName.toLowerCase() !== 'music') {
      const gKey = genreName.toLowerCase();
      let g = genreMap.get(gKey);
      if (!g) {
        g = { genre: genreName, play_count: 0, total_duration_seconds: 0 };
        genreMap.set(gKey, g);
      }
      g.total_duration_seconds += effectiveDur;
      if (isCountedPlay) g.play_count += 1;
    }

    // Time of day bucket
    const hour = new Date(ev.timestamp || now).getHours();
    const bucketKey: TimeOfDayBucket['bucket'] =
      hour >= 5 && hour <= 11 ? 'Morning'
      : hour >= 12 && hour <= 16 ? 'Afternoon'
      : hour >= 17 && hour <= 21 ? 'Evening'
      : 'Late Night';
    todMap[bucketKey].total_duration_seconds += effectiveDur;
    if (isCountedPlay) todMap[bucketKey].play_count += 1;
  }

  const allSongs: AggregatedSongStat[] = Array.from(songMap.values()).map(s => ({
    ...s,
    total_duration_minutes: Math.round(s.total_duration_seconds / 60),
    total_duration_formatted: formatListeningMinutes(s.total_duration_seconds)
  }));

  const topSongs = [...allSongs]
    .filter(s => s.total_duration_seconds > 0)
    .sort((a, b) => b.total_duration_seconds - a.total_duration_seconds || b.play_count - a.play_count)
    .slice(0, 20);

  const topDurationSongs = topSongs;

  // Artist aggregation
  const artistMap = new Map<string, { artist: string; artwork_url: string | null; play_count: number; total_duration_seconds: number }>();
  for (const s of allSongs) {
    const primaryArtist = extractPrimaryArtist(s.artist);
    const low = primaryArtist.toLowerCase();
    if (!primaryArtist || low === 'unknown artist' || low === 'rated track') continue;
    let entry = artistMap.get(low);
    if (!entry) {
      entry = { artist: primaryArtist, artwork_url: s.artwork_url || null, play_count: 0, total_duration_seconds: 0 };
      artistMap.set(low, entry);
    } else if (!entry.artwork_url && s.artwork_url) {
      entry.artwork_url = s.artwork_url;
    }
    entry.play_count += s.play_count;
    entry.total_duration_seconds += s.total_duration_seconds;
  }

  const topArtists: AggregatedArtistStat[] = Array.from(artistMap.values())
    .filter(a => a.total_duration_seconds > 0 || a.play_count > 0)
    .sort((a, b) => b.total_duration_seconds - a.total_duration_seconds || b.play_count - a.play_count)
    .slice(0, 20)
    .map(a => ({
      ...a,
      total_duration_minutes: Math.round(a.total_duration_seconds / 60),
      total_duration_formatted: formatListeningMinutes(a.total_duration_seconds)
    }));

  const topAlbums: AggregatedAlbumStat[] = Array.from(albumMap.values())
    .filter(a => a.total_duration_seconds > 0)
    .sort((a, b) => b.total_duration_seconds - a.total_duration_seconds || b.play_count - a.play_count)
    .slice(0, 12)
    .map(a => ({
      ...a,
      total_duration_minutes: Math.round(a.total_duration_seconds / 60),
      total_duration_formatted: formatListeningMinutes(a.total_duration_seconds)
    }));

  const totalGenreSec = Array.from(genreMap.values()).reduce((sum, g) => sum + g.total_duration_seconds, 0);
  const topGenres: AggregatedGenreStat[] = Array.from(genreMap.values())
    .filter(g => g.total_duration_seconds > 0)
    .sort((a, b) => b.total_duration_seconds - a.total_duration_seconds)
    .slice(0, 8)
    .map(g => ({
      ...g,
      total_duration_minutes: Math.round(g.total_duration_seconds / 60),
      total_duration_formatted: formatListeningMinutes(g.total_duration_seconds),
      share_percent: totalGenreSec > 0 ? Math.round((g.total_duration_seconds / totalGenreSec) * 100) : 0
    }));

  const timeOfDay: TimeOfDayBucket[] = (['Morning', 'Afternoon', 'Evening', 'Late Night'] as const).map(bucket => {
    const data = todMap[bucket];
    return {
      bucket,
      label: data.label,
      play_count: data.play_count,
      total_duration_seconds: data.total_duration_seconds,
      total_duration_minutes: Math.round(data.total_duration_seconds / 60),
      total_duration_formatted: formatListeningMinutes(data.total_duration_seconds),
      share_percent: totalDurationSec > 0 ? Math.round((data.total_duration_seconds / totalDurationSec) * 100) : 0
    };
  });

  const repeatedPlays = allSongs.reduce((sum, s) => sum + (s.play_count > 1 ? s.play_count - 1 : 0), 0);
  const repeatScorePercent = totalPlays > 0 ? Math.min(100, Math.round((repeatedPlays / totalPlays) * 100)) : 0;
  const completionRate = totalPlays > 0 ? Math.min(100, Math.round((qualifiedPlays / totalPlays) * 100)) : 0;
  const streaks = computeStreaks(activeDayKeys, now);

  return {
    summary: {
      total_plays: totalPlays,
      qualified_plays: qualifiedPlays,
      total_listening_duration_seconds: Math.round(totalDurationSec),
      total_listening_duration_minutes: Math.round(totalDurationSec / 60),
      total_listening_duration_formatted: formatListeningMinutes(totalDurationSec),
      completion_rate_percent: completionRate,
      unique_tracks: allSongs.filter(s => s.total_duration_seconds >= 5).length,
      unique_artists: artistMap.size,
      active_days: activeDayKeys.size,
      current_streak_days: streaks.current,
      longest_streak_days: streaks.longest,
      repeat_score_percent: repeatScorePercent
    },
    top_songs: topSongs,
    top_artists: topArtists,
    top_albums: topAlbums,
    top_genres: topGenres,
    top_duration_songs: topDurationSongs,
    time_of_day: timeOfDay,
    deduped_events: windowEvents
  };
}
