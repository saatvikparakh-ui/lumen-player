import type { Track } from '../types/music';

export interface ParsedSearchQuery {
  rawQuery: string;
  titleQuery: string;
  artistQuery: string;
  providerQuery: string;
  isByArtistQuery: boolean;
}

export interface SearchTasteContext {
  likedTrackKeys: Set<string>;
  likedArtistSet: Set<string>;
  favoriteArtistSet: Set<string>;
  ratedTrackKeys: Set<string>;
}

/**
 * Parses natural queries like "<song> by <artist>" (e.g. partial or full title + artist)
 * while stripping the literal connector word "by" for remote catalog providers.
 */
export function parseSearchQuery(raw: string): ParsedSearchQuery {
  const trimmed = (raw || '').trim();
  const byMatch = trimmed.match(/^(.+?)\s+by\s+(.+)$/i);
  if (byMatch) {
    const titleQuery = byMatch[1].trim();
    const artistQuery = byMatch[2].trim();
    if (titleQuery.length >= 2 && artistQuery.length >= 2) {
      return {
        rawQuery: trimmed,
        titleQuery,
        artistQuery,
        providerQuery: `${titleQuery} ${artistQuery}`,
        isByArtistQuery: true
      };
    }
  }
  return {
    rawQuery: trimmed,
    titleQuery: trimmed,
    artistQuery: '',
    providerQuery: trimmed,
    isByArtistQuery: false
  };
}

function scoreSingleField(text: string, query: string, allowShortExactBoost: boolean): number {
  const q = (query || '').trim().toLowerCase();
  const qNorm = q.replace(/[^a-z0-9]/g, '');
  const qTokens = q.split(/\s+/).filter(Boolean);
  const low = (text || '').toLowerCase().trim();
  const norm = low.replace(/[^a-z0-9]/g, '');
  if (!low || !q) return 0;

  // For short queries (<= 4 chars), moderate exact-title score so obscure 3-letter tracks
  // cannot hijack a user's taste/library prefix match 0.5s after remote results arrive.
  if (low === q || (qNorm && norm === qNorm)) {
    return !allowShortExactBoost && qNorm.length <= 4 ? 116 : 152;
  }
  if (low.startsWith(q) || (qNorm && norm.startsWith(qNorm))) return 108;
  const words = low.split(/[\s\-()]+/).filter(Boolean);
  if (words.some((w) => w.startsWith(q))) return 82;
  if (low.includes(q)) return 62;
  if (qTokens.length > 1 && qTokens.every((tok) => low.includes(tok))) return 56;
  // Partial token overlap for forgiving multi-word queries
  if (qTokens.length > 1) {
    const matched = qTokens.filter((tok) => tok.length >= 2 && low.includes(tok)).length;
    if (matched >= Math.ceil(qTokens.length * 0.6)) return 36;
  }
  return 0;
}

function artistMatchesQuery(trackArtist: string, artistQuery: string): number {
  const ta = (trackArtist || '').toLowerCase().trim();
  const aq = (artistQuery || '').toLowerCase().trim();
  if (!ta || !aq) return 0;
  const taNorm = ta.replace(/[^a-z0-9]/g, '');
  const aqNorm = aq.replace(/[^a-z0-9]/g, '');
  if (ta === aq || (aqNorm && taNorm === aqNorm)) return 140;
  // Check individual credited artists split by comma / feat / &
  const parts = ta.split(/,|&|\bfeat\.?\b|\bft\.?\b/i).map((p) => p.trim()).filter(Boolean);
  if (parts.some((p) => p === aq || p.replace(/[^a-z0-9]/g, '') === aqNorm)) return 135;
  if (parts.some((p) => p.startsWith(aq)) || ta.startsWith(aq)) return 110;
  if (ta.includes(aq)) return 85;
  const aqTokens = aq.split(/\s+/).filter((w) => w.length >= 2);
  if (aqTokens.length > 0 && aqTokens.every((w) => ta.includes(w))) return 75;
  return 0;
}

/**
 * Scores a track against a search query using:
 * 1. Explicit "<title> by <artist>" precision + partial-title-by-artist matching
 * 2. Personal taste affinity (Liked songs, Playlists, Rated tracks, Favorite Artists)
 * 3. Short-prefix stability (prevents 3-letter obscure exact titles from overriding user taste)
 * 4. Anti-clutter penalties (karaoke/tribute/slowed)
 */
export function scoreTrackForSearch(
  track: Track,
  rawQuery: string,
  taste: SearchTasteContext
): number {
  const parsed = parseSearchQuery(rawQuery);
  const q = parsed.rawQuery.toLowerCase();
  const trackArtistLow = (track.artist || '').toLowerCase().trim();
  const trackTitleLow = (track.title || '').toLowerCase().trim();
  const tk = `${trackArtistLow}::${trackTitleLow}`;

  let s = 0;

  if (parsed.isByArtistQuery) {
    const tScore = scoreSingleField(track.title, parsed.titleQuery, true);
    const aScore = artistMatchesQuery(track.artist, parsed.artistQuery);

    if (aScore > 0 && tScore > 0) {
      // Exact or partial title + matching artist -> top of results!
      s = tScore + aScore + 85;
    } else if (aScore > 0) {
      // Same artist (great for "<partial title> by <artist>" showing similar songs by that artist)
      s = aScore + 20;
    } else if (tScore > 0) {
      // Title matched, but wrong artist -> demote strongly below artist matches
      s = tScore - 65;
    } else {
      s = -50;
    }
  } else {
    const titleScore = scoreSingleField(track.title, parsed.rawQuery, false);
    const artistScore = scoreSingleField(track.artist, parsed.rawQuery, true) * 0.82;
    const comboScore = scoreSingleField(`${track.title} ${track.artist}`, parsed.rawQuery, true) * 0.68;
    s = Math.max(titleScore, artistScore, comboScore);
  }

  // Personal taste affinity boost (Liked/Saved/Rated songs & Favorite/Liked artists)
  const isLikedOrSaved = taste.likedTrackKeys.has(tk);
  const isRated = taste.ratedTrackKeys.has(tk);
  const artistParts = trackArtistLow.split(/,|&|\bfeat\.?\b|\bft\.?\b/i).map((p) => p.trim()).filter(Boolean);
  const matchesFavoriteArtist =
    taste.favoriteArtistSet.has(trackArtistLow) ||
    artistParts.some((p) => taste.favoriteArtistSet.has(p));
  const matchesLikedArtist =
    taste.likedArtistSet.has(trackArtistLow) ||
    artistParts.some((p) => taste.likedArtistSet.has(p));

  if (isLikedOrSaved) s += 62;
  else if (isRated) s += 48;

  if (matchesFavoriteArtist) s += 40;
  else if (matchesLikedArtist) s += 30;

  // Penalize covers / karaoke / slowed / sped-up clutter unless explicitly searched
  if (
    /\b(karaoke|tribute|sped up|slowed|8d audio|cover version)\b/i.test(track.title) &&
    !/\b(karaoke|tribute|sped|slowed|cover)\b/i.test(q)
  ) {
    s -= 65;
  }

  if (track.artworkUrl) s += 5;
  return s;
}
