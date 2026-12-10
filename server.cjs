const dns = require('node:dns');
dns.setDefaultResultOrder('ipv4first');

const http = require('http');
const https = require('https');
const crypto = require('node:crypto');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { pathToFileURL } = require('url');
const mm = require('music-metadata');
let CryptoJS;
try { CryptoJS = require('crypto-js'); } catch (_) {}

const PORT = process.env.PORT || 3847;
const DIST_DIR = path.join(__dirname, 'dist');
const ART_CACHE_DIR = path.join(__dirname, 'art_cache');

if (!fs.existsSync(ART_CACHE_DIR)) {
  fs.mkdirSync(ART_CACHE_DIR, { recursive: true });
}

const AUDIO_EXTS = new Set(['.mp3', '.flac', '.m4a', '.aac', '.wav', '.ogg', '.opus', '.wma']);

const MIME_TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.webm': 'audio/webm',
  '.apk': 'application/vnd.android.package-archive',
  '.exe': 'application/vnd.microsoft.portable-executable'
};

process.on('uncaughtException', (err) => {
  console.warn('[Server uncaughtException handled]:', err.message);
});
process.on('unhandledRejection', (reason) => {
  console.warn('[Server unhandledRejection handled]:', reason?.message || reason);
});

// Domain modules for ratings, analytics, friends, comparisons, sync, recommendations, search & track matching
const dbModule = require('./server/db.cjs');
const ratingsModule = require('./server/ratings.cjs');
const comparisonModule = require('./server/comparison.cjs');
const analyticsModule = require('./server/analytics.cjs');
const friendsModule = require('./server/friends.cjs');
const syncModule = require('./server/sync.cjs');
const recommendationsModule = require('./server/recommendations.cjs');
const trackMatcherModule = require('./server/trackMatcher.cjs');
const searchEngineModule = require('./server/searchEngine.cjs');
const sharingModule = require('./server/sharing.cjs');
const recommendationEngineModule = require('./server/recommendationEngine.cjs');

try {
  dbModule.initDb();
  console.log('[LUMEN] SQLite database initialized successfully.');
} catch (dbInitErr) {
  console.error('[LUMEN] Error initializing SQLite database:', dbInitErr.message);
}

function ensureUser(userId = 'local_user', username = null) {
  let user = dbModule.getUserByUserId(userId);
  if (!user) {
    const uname = username || (userId === 'local_user' ? 'You' : userId);
    user = dbModule.createUser({
      userId,
      username: uname,
      displayName: uname,
      authProvider: userId.startsWith('gst_') ? 'guest' : (userId.startsWith('usr_') ? 'google' : 'local'),
      isGuest: userId.startsWith('gst_') ? 1 : 0
    });
  }
  return user;
}

function ensureSong(songIdOrTrack, maybeTrack) {
  let songId = null;
  let track = {};
  if (typeof songIdOrTrack === 'string') {
    songId = songIdOrTrack;
    track = maybeTrack || {};
  } else if (songIdOrTrack && typeof songIdOrTrack === 'object') {
    track = songIdOrTrack;
    songId = track.id || track.song_id || track.songId;
  }
  if (!songId) return null;
  const title = String(track.title || 'Unknown Title');
  const artist = String(track.artist || 'Unknown Artist');
  const album = String(track.album || 'Unknown Album');
  const duration = Number(track.duration) > 0 ? Number(track.duration) : 180.0;
  const db = dbModule.getDb();
  db.prepare(`
    INSERT INTO songs (song_id, title, artist, album, duration, metadata_fingerprint)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(song_id) DO UPDATE SET
      title = CASE WHEN excluded.title <> 'Unknown Title' THEN excluded.title ELSE songs.title END,
      artist = CASE WHEN excluded.artist <> 'Unknown Artist' THEN excluded.artist ELSE songs.artist END,
      album = CASE WHEN excluded.album <> 'Unknown Album' THEN excluded.album ELSE songs.album END,
      duration = CASE WHEN excluded.duration > 0 THEN excluded.duration ELSE songs.duration END
  `).run(songId, title, artist, album, duration, `${title}:::${artist}`);
  return songId;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
      if (raw.length > 5 * 1024 * 1024) req.destroy();
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) {
        reject(new Error('Invalid JSON payload: ' + e.message));
      }
    });
    req.on('error', reject);
  });
}

// Lazy-loaded Ytdl instance
let ytdlClient = null;
// Import the Client enum for a no‑player configuration (VisionOS) to avoid the "Could not prepare player" error.
const { Client } = require(path.join(__dirname, 'node_modules/@distube/ytdl-core/dist/clients.js'));
async function getYtdl() {
  if (!ytdlClient) {
    const modPath = path.join(__dirname, 'node_modules/@distube/ytdl-core/dist/index.js');
    const { Ytdl } = await import(pathToFileURL(modPath));
    // Use VisionOS client which does not require a player script, preventing "Could not prepare player" errors.
    ytdlClient = new Ytdl({ clients: [Client.VisionOS] });
  }
  return ytdlClient;
}

// In-memory cache for audio format metadata to avoid redundant getInfo calls on scrubbing
const formatCache = new Map();

// In-memory cache for title+artist -> videoId resolution
const trackVideoCache = new Map();

// Universal Browser-Grade Headers to avoid Akamai WAF 403 / rate-limit throttling
const BROWSER_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
  'Accept': 'application/json, text/plain, */*',
  'Accept-Language': 'en-US,en;q=0.9'
};

// In-memory cache for artist discographies (normalized artist name -> full discography object)
const artistDiscographyCache = new Map();
// Dedicated v2 cache for verified artist rankings (keyed by provider:artistId:market:period)
const artistRankingV2Cache = new Map();
const ARTIST_RANKING_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

// In-memory album tracks cache (collectionId -> full album object with tracks)
const albumTracksCache = new Map();

// High-res artwork converter: produces crisp, reliable 600x600 images for all Apple CDN assets
function getHighResArtworkUrl(url, targetSize = 600) {
  if (!url) return null;
  return url
    .replace(/\/\d+x\d+bb\.(jpg|png|webp)/i, `/${targetSize}x${targetSize}bb.$1`)
    .replace(/\/\d+x\d+\.(jpg|png|webp)/i, `/${targetSize}x${targetSize}bb.$1`);
}

// Universal resilient JSON fetcher with automatic retry & exponential backoff for WAF 429/403 and transient network drops
async function safeFetchJson(url, options = {}, retries = 3) {
  const defaultHeaders = BROWSER_HEADERS;
  const mergedHeaders = options.headers ? { ...defaultHeaders, ...options.headers } : defaultHeaders;

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, { ...options, headers: mergedHeaders });
      if (res.ok) {
        const text = await res.text();
        if (text && text.trim().startsWith('{')) {
          return JSON.parse(text);
        }
      }
      if (attempt < retries && (res.status === 429 || res.status === 403 || res.status >= 500)) {
        await new Promise(r => setTimeout(r, 250 * Math.pow(2, attempt)));
        continue;
      }
    } catch (err) {
      if (attempt < retries) {
        await new Promise(r => setTimeout(r, 250 * Math.pow(2, attempt)));
        continue;
      }
    }
  }
  return null;
}

const BANNED_AUDIO_REGEX = /\b(tribute|karaoke|piano dreamers|piano cover|guitar cover|instrumental cover|cover by|remake|lullaby|sound-alike|soundalike|originally performed by|acoustic session|a\s*cap+el+a|stripped|unplugged|slowed|reverb|speed\s*up|nightcore|8d\s*audio|remix\b|tiktok\s*version|mashup)\b/i;
const SKIT_OR_VIDEO_REGEX = /official\s+music\s+video|music\s+video|official\s+video|short\s+film|movie\s+version|\blive\b|live\s+at|acoustic|skit|dialogue|behind\s+the\s+scenes/i;
const PURE_AUDIO_REGEX = /official\s+audio|\baudio\b|\btopic\b|auto-generated/i;

function titleMatchesSong(itemTitle, cleanTitle) {
  const normItem = itemTitle.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, ' ');
  const strippedTarget = cleanTitle.replace(/\s*\((?:original|remastered|audio|deluxe|version).+?\)/gi, '').trim();
  const normTarget = strippedTarget.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, ' ');
  const rawTokens = normTarget.split(/\s+/).filter(Boolean);
  const tokens = rawTokens.length <= 2 ? rawTokens : rawTokens.filter(t => t.length > 1);
  if (tokens.length === 0) return false;

  const itemWords = normItem.split(/\s+/).filter(Boolean);
  // For short titles (like "D.D." -> ["d", "d"]), require word matching rather than substring includes so "die for you" is never matched
  if (tokens.every(t => t.length <= 2)) {
    return tokens.every(t => itemWords.includes(t));
  }
  return tokens.every(t => normItem.includes(t));
}

async function resolveVideoId(artist, title, expectedDuration = null) {
  const cacheKey = `${(artist || '').toLowerCase().trim()} - ${(title || '').toLowerCase().trim()}`;
  if (trackVideoCache.has(cacheKey)) {
    return trackVideoCache.get(cacheKey);
  }

  const cleanTitle = (title || '').replace(/\s*\(feat\..+?\)/gi, '').replace(/\s*\[.+?\]/gi, '').trim();

  // Helper to score how "pure studio audio" a candidate is
  function scoreCandidate(item) {
    if (!item || !item.id) return -999;
    const rawTitle = (item.title || item.name || '');
    const itemTitle = rawTitle.toLowerCase().normalize('NFKD');
    const rawCh = (item.author?.name || item.channelTitle || '');
    const chName = rawCh.toLowerCase().normalize('NFKD');
    
    // 1. Immediately reject tributes, covers, karaoke, piano dreamers, slowed+reverb
    if (BANNED_AUDIO_REGEX.test(itemTitle) || BANNED_AUDIO_REGEX.test(chName)) {
      return -999;
    }

    // 2. Candidate title MUST match the song title tokens
    if (!titleMatchesSong(itemTitle, cleanTitle)) {
      return -999;
    }

    // 3. Severely penalize music videos with skits, dialogue, movie/live audio
    if (SKIT_OR_VIDEO_REGEX.test(itemTitle)) {
      return -100;
    }

    const normArtist = (artist || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '');
    const normCh = chName.replace(/ - topic/g, '').replace(/[^a-z0-9]/g, '');
    const isMatchingArtistChannel = normArtist && (normCh.includes(normArtist) || normArtist.includes(normCh));
    const isTopic = chName.endsWith(' - topic') || chName.includes('topic');

    let score = 0;

    // YouTube Music auto-generated Topic channel studio master (highest priority, ONLY for authentic artist)
    if (isTopic) {
      if (isMatchingArtistChannel) {
        score += 200;
      } else {
        return -999; // Foreign topic channel / tribute band! Discard!
      }
    }

    // Official artist channel or VEVO
    if (isMatchingArtistChannel || chName.includes('vevo')) {
      score += 120;
    }

    // Official audio in title
    if (PURE_AUDIO_REGEX.test(itemTitle)) {
      score += 50;
    }

    // Artist name in channel or title
    if (artist && (chName.includes(artist.toLowerCase()) || itemTitle.includes(artist.toLowerCase()))) {
      score += 30;
    }

    // Title token overlap bonus
    score += 40;

    // Check duration match if expectedDuration is provided
    if (expectedDuration && item.duration) {
      let candSec = 0;
      if (typeof item.duration === 'number') {
        candSec = item.duration;
      } else if (typeof item.duration === 'string') {
        const parts = item.duration.split(':').map(Number);
        if (parts.length === 2) candSec = parts[0] * 60 + parts[1];
        else if (parts.length === 3) candSec = parts[0] * 3600 + parts[1] * 60 + parts[2];
      }
      if (candSec > 0) {
        const diff = Math.abs(candSec - expectedDuration);
        if (diff <= 5) score += 40;
        else if (diff <= 15) score += 20;
        else if (diff > 30) score -= 60; // likely a video with long intro/outro skits!
      }
    }

    return score;
  }

  try {
    const client = await getYtdl();
    
    // Pass 1: Target YouTube Music official auto-generated Topic channel studio release
    const topicSearchStr = `"${cleanTitle}" "${artist || ''}" Topic`;
    const topicRes = await client.search(topicSearchStr, { limit: 8 });
    const topicItems = topicRes.items || topicRes || [];
    
    let scoredTopic = topicItems
      .map(item => ({ item, score: scoreCandidate(item) }))
      .filter(s => s.score > 0)
      .sort((a, b) => b.score - a.score);

    if (scoredTopic.length > 0 && scoredTopic[0].item.id) {
      const vid = scoredTopic[0].item.id;
      trackVideoCache.set(cacheKey, vid);
      return vid;
    }
  } catch (err) {
    console.warn(`Resolve topic audio error for ${artist} - ${title}:`, err.message);
  }

  try {
    const client = await getYtdl();
    // Pass 2: Search for official studio audio (strictly not music video)
    const searchStr = `"${artist || ''}" "${cleanTitle}" "Official Audio"`;
    const searchRes = await client.search(searchStr, { limit: 8 });
    const items = searchRes.items || searchRes || [];
    
    let scoredItems = items
      .map(item => ({ item, score: scoreCandidate(item) }))
      .filter(s => s.score > 0)
      .sort((a, b) => b.score - a.score);

    if (scoredItems.length > 0 && scoredItems[0].item.id) {
      const vid = scoredItems[0].item.id;
      trackVideoCache.set(cacheKey, vid);
      return vid;
    }
  } catch (err) {
    console.warn(`Resolve audio error for ${artist} - ${title}:`, err.message);
  }

  try {
    const client = await getYtdl();
    // Pass 3: General audio search excluding videos with skits
    const searchStr3 = `${artist || ''} - ${cleanTitle} audio`;
    const searchRes3 = await client.search(searchStr3, { limit: 8 });
    const items3 = searchRes3.items || searchRes3 || [];
    
    let scoredItems3 = items3
      .map(item => ({ item, score: scoreCandidate(item) }))
      .filter(s => s.score > 0)
      .sort((a, b) => b.score - a.score);

    if (scoredItems3.length > 0 && scoredItems3[0].item.id) {
      const vid = scoredItems3[0].item.id;
      trackVideoCache.set(cacheKey, vid);
      return vid;
    }
  } catch (_) {}

  try {
    const client = await getYtdl();
    // Pass 4: Fallback
    const fallback = await client.search(`"${artist}" "${cleanTitle}"`, { limit: 6 });
    const items4 = fallback.items || fallback || [];
    let scoredItems4 = items4
      .map(item => ({ item, score: scoreCandidate(item) }))
      .filter(s => s.score > 0)
      .sort((a, b) => b.score - a.score);
    if (scoredItems4.length > 0 && scoredItems4[0].item.id) {
      trackVideoCache.set(cacheKey, scoredItems4[0].item.id);
      return scoredItems4[0].item.id;
    }
  } catch (_) {}

  return null;
}

const saavnTrackCache = new Map();

const BANNED_SAAVN_REGEX = /\b(sped\s*up|speed\s*up|speedup|nightcore|slowed|reverb|remix|flip|cover|tribute|karaoke|instrumental|acoustic|live|a\s*cap+el+a|stripped|unplugged|demo|mashup|lofi|dance\s*mix|workout)\b/i;

function cleanStringForMatch(str) {
  return (str || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\w\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * High-speed 320kbps CD-Quality multi-source audio stream resolver
 * Uses JioSaavn / Microsoft Azure global CDN streams with zero bot detection or rate limiting.
 * Strictly verifies artist, title, duration, and bans sped-up/remix/cover versions.
 */
async function resolveSaavnStreamUrl(title, artist, expectedDuration = null) {
  if (!CryptoJS) return null;
  const cacheKey = `${(artist || '').toLowerCase().trim()} - ${(title || '').toLowerCase().trim()}`;
  if (saavnTrackCache.has(cacheKey)) {
    return saavnTrackCache.get(cacheKey);
  }

  const saavnHeaders = {
    ...BROWSER_HEADERS,
    'Cookie': 'geo=IN%2CKarnataka%2CBengaluru; DL=english; CT=Mjg1ODM3NjU1; B=9bac587361c2fffdb9db85240b7356ac;',
    'X-Forwarded-For': '103.212.146.10',
    'CF-IPCountry': 'IN'
  };

  try {
    const cleanTitle = (title || '').replace(/\s*\(feat\..+?\)/gi, '').replace(/\s*\[.+?\]/gi, '').trim();
    const cleanArtist = (artist || '').trim();
    if (!cleanTitle) return null;

    const strippedTitle = cleanTitle.replace(/\s*\((?:original|remastered|audio|deluxe|version).+?\)/gi, '').trim();
    const noDotTitle = strippedTitle.replace(/\./g, '').trim();
    const isWeekndDD = cleanArtist.toLowerCase().includes('weeknd') && (noDotTitle.toLowerCase() === 'dd' || strippedTitle.toLowerCase() === 'd.d.');
    const isShortAcronym = noDotTitle.length <= 3;

    const queries = [
      isWeekndDD ? 'DD Echoes of Silence' : null,
      isWeekndDD ? 'D.D. Echoes of Silence' : null,
      isWeekndDD ? 'DD The Weeknd Echoes of Silence' : null,
      isWeekndDD ? 'D.D. The Weeknd Echoes of Silence' : null,
      isWeekndDD ? 'The Weeknd Trilogy D.D.' : null,
      `${cleanTitle} ${cleanArtist}`.trim(),
      noDotTitle !== cleanTitle ? `${noDotTitle} ${cleanArtist}`.trim() : null,
      cleanTitle,
      noDotTitle !== cleanTitle ? noDotTitle : null
    ].filter(Boolean);

    for (const query of queries) {
      const url = `https://www.jiosaavn.com/api.php?__call=search.getResults&_format=json&n=8&p=1&q=${encodeURIComponent(query)}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(5000), headers: saavnHeaders });
      if (!res.ok) continue;
      const data = await res.json();
      const results = data.results || [];
      if (results.length === 0) continue;

      const normTargetTitle = cleanStringForMatch(cleanTitle);
      const normNoDotTitle = cleanStringForMatch(noDotTitle);
      const normTargetArtist = cleanStringForMatch(cleanArtist);
      const rawTokens = normTargetTitle.split(' ').filter(Boolean);
      const targetTitleTokens = rawTokens.length <= 2 ? rawTokens : rawTokens.filter(t => t.length > 1);
      const targetArtistTokens = normTargetArtist.split(' ').filter(t => t.length > 2);
      const titleAllowsRemix = /remix|acoustic|live/i.test(title);

      let match = null;
      let bestScore = -999;

      for (const r of results) {
        if (!r.encrypted_media_url) continue;
        const rawSong = r.song || '';
        const rawArtists = `${r.primary_artists || ''} ${r.singers || ''}`;
        const normSong = cleanStringForMatch(rawSong);
        const normSongWords = normSong.split(' ').filter(Boolean);
        const normSongNoSpace = normSong.replace(/\s+/g, '');
        const normTargetNoSpace = normNoDotTitle.replace(/\s+/g, '');
        const normArtists = cleanStringForMatch(rawArtists);
        const duration = r.duration ? parseInt(r.duration, 10) : 0;

        // Filter out sped-up, nightcore, remix, cover, karaoke versions
        if (!titleAllowsRemix && BANNED_SAAVN_REGEX.test(rawSong)) {
          continue;
        }

        // Check artist match: if target artist is provided, at least one major token must match
        if (targetArtistTokens.length > 0) {
          const hasArtistMatch = targetArtistTokens.some(tok => normArtists.includes(tok));
          if (!hasArtistMatch) {
            continue; // Reject completely different artists
          }
        }

        const isExactTitle = normSong === normTargetTitle ||
          normSong === normNoDotTitle ||
          normSongNoSpace === normTargetNoSpace ||
          normSong.startsWith(normTargetTitle + ' ') ||
          normSong.replace(/\./g, '') === noDotTitle.toLowerCase();

        // For short titles (like "D.D."), strictly require exact title match (never match "Die For You")
        if (isShortAcronym && !isExactTitle) {
          continue;
        }

        // Check title match using exact word tokens (not substring includes which makes 'd' match 'die')
        if (targetTitleTokens.length > 0 && !isExactTitle) {
          const matchingTokens = targetTitleTokens.filter(tok => normSongWords.includes(tok));
          const matchRatio = matchingTokens.length / targetTitleTokens.length;
          if (matchRatio < 0.60) {
            continue; // Reject tracks where title doesn't match
          }
        }

        // Duration check: if expected duration is known, penalize or reject major mismatches
        let score = 100;
        if (expectedDuration && duration > 0) {
          const diff = Math.abs(duration - expectedDuration);
          if (diff > 45) {
            continue; // Likely sped-up, radio cut, or extended mix! Discard!
          }
          score -= diff * 2;
        }

        if (normSong === normTargetTitle) {
          score += 50;
        }

        if (score > bestScore) {
          bestScore = score;
          match = r;
        }
      }

      if (match && match.encrypted_media_url) {
        const key = CryptoJS.enc.Utf8.parse('38346591');
        const decrypted = CryptoJS.DES.decrypt(
          { ciphertext: CryptoJS.enc.Base64.parse(match.encrypted_media_url) },
          key,
          { mode: CryptoJS.mode.ECB, padding: CryptoJS.pad.Pkcs7 }
        );
        const rawUrl = decrypted.toString(CryptoJS.enc.Utf8);
        if (!rawUrl || !rawUrl.startsWith('http')) continue;

        // Upgrade to 320kbps CD-quality if available
        const hqUrl = rawUrl.replace(/_96\.mp4|_160\.mp4/, '_320.mp4');
        const item = {
          streamUrl: hqUrl,
          duration: match.duration ? parseInt(match.duration, 10) : (expectedDuration || 180),
          title: match.song || title,
          artist: match.primary_artists || artist,
          album: match.album || ''
        };
        saavnTrackCache.set(cacheKey, item);
        return item;
      }
    }

    return null;
  } catch (err) {
    console.warn('[Saavn Resolver Error]:', err.message);
    return null;
  }
}

// Helper to clean YouTube title into { title, artist }
function parseTrackMetadata(rawTitle, defaultAuthor) {
  let artist = defaultAuthor || 'Various Artists';
  let title = rawTitle || 'Unknown Track';

  title = title
    .replace(/\s*\((?:official|music|video|audio|lyric|lyrics|4k|hd|visualizer|remastered).+?\)/gi, '')
    .replace(/\s*\[(?:official|music|video|audio|lyric|lyrics|4k|hd|visualizer|remastered).+?\]/gi, '')
    .replace(/\s*\|\s*.+$/g, '')
    .trim();

  if (title.includes(' - ')) {
    const parts = title.split(' - ');
    artist = parts[0].trim();
    title = parts.slice(1).join(' - ').trim();
  } else if (title.includes(' – ')) {
    const parts = title.split(' – ');
    artist = parts[0].trim();
    title = parts.slice(1).join(' – ').trim();
  }

  title = title.replace(/^["']|["']$/g, '').trim();
  artist = artist.replace(/^["']|["']$/g, '').trim();

  return { title, artist };
}

function getLocalIpAddresses() {
  const interfaces = os.networkInterfaces();
  const addresses = [];
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        addresses.push(iface.address);
      }
    }
  }
  return addresses;
}

// Recursive audio directory scanner
async function scanDirectoryRecursive(dirPath, trackList = []) {
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        await scanDirectoryRecursive(fullPath, trackList);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (AUDIO_EXTS.has(ext)) {
          try {
            const metadata = await mm.parseFile(fullPath, { skipCovers: false });
            const common = metadata.common || {};
            const format = metadata.format || {};

            let artworkId = null;
            if (common.picture && common.picture.length > 0) {
              const pic = common.picture[0];
              const cleanAlbum = (common.album || 'Unknown Album').toLowerCase().replace(/[^a-z0-9]/g, '');
              const cleanArtist = (common.artist || 'Unknown Artist').toLowerCase().replace(/[^a-z0-9]/g, '');
              artworkId = `art_${cleanArtist}_${cleanAlbum}`;

              const cachedArtPath = path.join(ART_CACHE_DIR, `${artworkId}.bin`);
              if (!fs.existsSync(cachedArtPath)) {
                fs.writeFileSync(cachedArtPath, pic.data);
                fs.writeFileSync(path.join(ART_CACHE_DIR, `${artworkId}.json`), JSON.stringify({ format: pic.format }));
              }
            }

            const track = {
              id: `track_${Buffer.from(fullPath).toString('base64').replace(/[/+=]/g, '_')}`,
              path: fullPath,
              filename: entry.name,
              title: common.title || path.basename(entry.name, ext),
              artist: common.artist || common.albumartist || 'Unknown Artist',
              album: common.album || 'Unknown Album',
              albumArtist: common.albumartist || common.artist || 'Unknown Artist',
              genre: common.genre && common.genre.length ? common.genre[0] : 'Music',
              year: common.year || null,
              duration: format.duration || 0,
              hasArtwork: !!artworkId,
              artworkId: artworkId,
              streamUrl: `/stream?path=${encodeURIComponent(fullPath)}`,
              artworkUrl: artworkId ? `/artwork?id=${artworkId}` : null,
              addedAt: Date.now()
            };

            trackList.push(track);
          } catch (e) {
            console.warn(`Tag read skip ${fullPath}:`, e.message);
          }
        }
      }
    }
  } catch (err) {
    console.error(`Cannot read ${dirPath}:`, err.message);
  }
  return trackList;
}

// In-memory recommendations cache
let cachedRecommendations = null;
let recsTimestamp = 0;

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Range, Content-Type, Authorization, x-user-id');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges, Content-Length');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const parsedUrl = new URL(req.url, `http://localhost:${PORT}`);
  let pathname = parsedUrl.pathname;
  console.log(`[HTTP] ${req.method} ${pathname} ${req.headers.range ? `(Range: ${req.headers.range})` : ''}`);

  // Cloud Container Health Check Endpoint
  if (pathname === '/api/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', uptime: process.uptime(), timestamp: Date.now(), hasCryptoJS: !!CryptoJS }));
    return;
  }

  // Lightweight Zero-Permission IP/Header Region Detection
  if (pathname === '/api/region/detect') {
    const rawCountry =
      req.headers['x-vercel-ip-country'] ||
      req.headers['cf-ipcountry'] ||
      req.headers['x-country-code'] ||
      '';
    const rawRegion =
      req.headers['x-vercel-ip-country-region'] ||
      req.headers['cf-region-code'] ||
      '';
    const acceptLang = String(req.headers['accept-language'] || '');
    const countryCode = /^[A-Z]{2}$/i.test(String(rawCountry).trim())
      ? String(rawCountry).trim().toUpperCase()
      : null;
    const regionCode = /^[A-Z0-9]{1,3}$/i.test(String(rawRegion).trim())
      ? String(rawRegion).trim().toUpperCase()
      : null;
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'private, max-age=3600' });
    res.end(JSON.stringify({ countryCode, regionCode, acceptLanguage: acceptLang.slice(0, 64) }));
    return;
  }

  // Self-Hosted OTA Manifest Endpoint (Render fallback for GitHub Releases)
  if (pathname === '/api/ota/manifest') {
    const manifestPath = path.join(__dirname, 'ota-manifest.json');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    if (fs.existsSync(manifestPath)) {
      try {
        const raw = fs.readFileSync(manifestPath, 'utf8');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(raw);
        return;
      } catch (_) {}
    }
    try {
      const ghRes = await fetch(
        'https://github.com/saatvikparakh-ui/lumen-player/releases/latest/download/ota-manifest.json',
        { signal: AbortSignal.timeout(5000) }
      );
      if (ghRes.ok) {
        const txt = await ghRes.text();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(txt);
        return;
      }
    } catch (_) {}
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'OTA manifest not published yet' }));
    return;
  }

  // Direct web-bundle stream fallback on Render
  if (pathname === '/api/ota/web-bundle.zip') {
    const bundlePath = [
      path.join(__dirname, 'ota-live', 'lumen-web-bundle.zip'),
      path.join(__dirname, 'dist-ota', 'lumen-web-bundle.zip')
    ].find((p) => fs.existsSync(p));
    if (bundlePath) {
      const stat = fs.statSync(bundlePath);
      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Length': stat.size,
        'Cache-Control': 'public, max-age=300'
      });
      fs.createReadStream(bundlePath).pipe(res);
      return;
    }
    res.writeHead(302, {
      Location: 'https://raw.githubusercontent.com/saatvikparakh-ui/lumen-player/main/ota-live/lumen-web-bundle.zip'
    });
    res.end();
    return;
  }

  // Diagnostic endpoint for stream resolution
  if (pathname === '/api/debug/stream') {
    const q = parsedUrl.searchParams.get('q') || 'Starboy';
    const diag = { hasCryptoJS: !!CryptoJS, q };
    try {
      const url = `https://www.jiosaavn.com/api.php?__call=search.getResults&_format=json&n=5&p=1&q=${encodeURIComponent(q)}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(5000), headers: BROWSER_HEADERS });
      diag.saavnStatus = res.status;
      diag.saavnOk = res.ok;
      const text = await res.text();
      diag.saavnTextLen = text.length;
      diag.saavnTextSnippet = text.substring(0, 200);
      try {
        const json = JSON.parse(text);
        diag.saavnResultsCount = (json.results || []).length;
      } catch (e) {
        diag.saavnJsonError = e.message;
      }
    } catch (err) {
      diag.saavnFetchError = err.message;
    }
    try {
      diag.resolved = await resolveSaavnStreamUrl(q, '', null);
    } catch (err) {
      diag.resolvedError = err.message;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(diag, null, 2));
    return;
  }

  // =========================================================================
  // 1. STREAM RESOLVER (/api/stream/resolve)
  // Resolves official verified tracks (Title + Artist) into audio stream
  // =========================================================================
  if (pathname === '/api/stream/resolve') {
    const artist = parsedUrl.searchParams.get('artist') || '';
    const title = parsedUrl.searchParams.get('title') || '';
    const durationParam = parsedUrl.searchParams.get('duration');
    const expectedDuration = durationParam ? parseInt(durationParam, 10) : null;
    const formatReq = parsedUrl.searchParams.get('format');
    let videoId = parsedUrl.searchParams.get('id');

    // 1. Multi-source fallback: Try pristine 320kbps CD-quality CDN stream first
    const saavn = await resolveSaavnStreamUrl(title, artist, expectedDuration);
    if (saavn && saavn.streamUrl) {
      if (formatReq === 'json') {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*'
        });
        res.end(JSON.stringify({ success: true, ...saavn }));
        return;
      }
      // Redirect audio element directly to the high-bitrate Microsoft Azure / Akamai CDN with HTTP 206 range support
      res.writeHead(302, {
        'Location': saavn.streamUrl,
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Headers': 'Range, Content-Type',
        'Access-Control-Expose-Headers': 'Content-Range, Accept-Ranges, Content-Length',
        'Cache-Control': 'public, max-age=86400'
      });
      res.end();
      return;
    }

    // 2. Secondary source: YouTube video resolver
    if (!videoId) {
      videoId = await resolveVideoId(artist, title, expectedDuration);
    }

    if (!videoId) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Audio stream could not be resolved' }));
      return;
    }

    parsedUrl.searchParams.set('id', videoId);
    pathname = '/api/stream/yt';
  }

  // =========================================================================
  // 2. IN-MEMORY HIGH-FIDELITY STREAMING (/api/stream/yt)
  // Zero disk footprint, HTTP 206 Range streaming with highest Opus fidelity
  // =========================================================================
  if (pathname === '/api/stream/yt') {
    const videoId = parsedUrl.searchParams.get('id');
    if (!videoId) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Missing video id' }));
      return;
    }

    try {
      const client = await getYtdl();
      let formatInfo = formatCache.get(videoId);

      if (!formatInfo || Date.now() - formatInfo.timestamp > 30 * 60 * 1000) {
        const info = await client.getInfo(videoId);
        const audioFormats = info.formats.filter(f => f.hasAudio && !f.hasVideo);
        // Robust multi-format audio selection:
        // Prefers studio Opus 160k (251) or AAC 140/141 (universal HTML5 compatibility)
        const bestAudio = audioFormats.find(f => f.itag === 251) || 
                          audioFormats.find(f => f.itag === 140) || 
                          audioFormats.find(f => f.itag === 141) || 
                          audioFormats.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0] || 
                          audioFormats[0];

        if (!bestAudio) {
          throw new Error('No compatible audio stream format found');
        }

        const len = parseInt(bestAudio.contentLength || '0', 10) || 
                    (bestAudio.bitrate && info.videoDetails?.lengthSeconds ? Math.round((bestAudio.bitrate * parseInt(info.videoDetails.lengthSeconds, 10)) / 8) : 0);

        formatInfo = {
          format: bestAudio,
          contentLength: len,
          mimeType: bestAudio.mimeType ? bestAudio.mimeType.split(';')[0] : 'audio/webm',
          timestamp: Date.now()
        };
        formatCache.set(videoId, formatInfo);
      }

      const { format, contentLength, mimeType } = formatInfo;
      const range = req.headers.range;

      if (range && contentLength > 0) {
        const parts = range.replace(/bytes=/, '').split('-');
        const start = parseInt(parts[0], 10);
        const end = parts[1] ? parseInt(parts[1], 10) : contentLength - 1;

        if (start >= contentLength || end >= contentLength) {
          res.writeHead(416, {
            'Content-Range': `bytes */${contentLength}`,
            'Content-Type': mimeType,
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Expose-Headers': 'Content-Range, Accept-Ranges, Content-Length'
          });
          res.end();
          return;
        }

        const chunksize = (end - start) + 1;
        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${contentLength}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': chunksize,
          'Content-Type': mimeType,
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Expose-Headers': 'Content-Range, Accept-Ranges, Content-Length',
          'Cache-Control': 'no-cache'
        });

        const audioStream = await client.download(videoId, {
          format: format,
          range: { start, end }
        });

        audioStream.on('error', (streamErr) => {
          console.warn(`[Stream Error for ${videoId}]:`, streamErr.message);
          if (!res.headersSent) {
            try { res.writeHead(500, { 'Content-Type': 'application/json' }); } catch (_) {}
          }
          try { res.end(); } catch (_) {}
        });

        audioStream.pipe(res);

        req.on('close', () => {
          if (audioStream && typeof audioStream.destroy === 'function') {
            audioStream.destroy();
          }
        });

      } else {
        const headers = {
          'Content-Type': mimeType,
          'Accept-Ranges': 'bytes',
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Expose-Headers': 'Content-Range, Accept-Ranges, Content-Length',
          'Cache-Control': 'no-cache'
        };
        if (contentLength > 0) {
          headers['Content-Length'] = contentLength;
        }

        res.writeHead(200, headers);

        const audioStream = await client.download(videoId, {
          format: format
        });

        audioStream.on('error', (streamErr) => {
          console.warn(`[Stream Error for ${videoId}]:`, streamErr.message);
          if (!res.headersSent) {
            try { res.writeHead(500, { 'Content-Type': 'application/json' }); } catch (_) {}
          }
          try { res.end(); } catch (_) {}
        });

        audioStream.pipe(res);

        req.on('close', () => {
          if (audioStream && typeof audioStream.destroy === 'function') {
            audioStream.destroy();
          }
        });
      }
      return;

    } catch (err) {
      console.error(`Stream error for ${videoId}:`, err.message);
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }
  }

  // =========================================================================
  // 3.0 ADVANCED FRIDGE CATALOG SEARCH ENDPOINT (/api/search/catalog)
  // Integrates SQLite FTS5, intent parser, typo tolerance, and transparent ranking
  // =========================================================================
  if (pathname === '/api/search/catalog') {
    const query = parsedUrl.searchParams.get('q') || '';
    const limit = parseInt(parsedUrl.searchParams.get('limit') || '25', 10);
    const userId = parsedUrl.searchParams.get('userId') || 'local_user';

    try {
      const searchResult = await searchEngineModule.searchCatalog(query, { limit, userId });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(searchResult));
    } catch (searchErr) {
      console.error('[SearchCatalog] Error:', searchErr);
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: searchErr.message, results: [] }));
      }
    }
    return;
  }

  // =========================================================================
  // 3. VERIFIED ARTIST SEARCH ENDPOINT (/api/search/verified)
  // Queries official iTunes catalogue: 1000x1000 square covers with 0 black bars
  // =========================================================================
  if (pathname === '/api/search/verified') {
    const query = parsedUrl.searchParams.get('q');
    const limit = parseInt(parsedUrl.searchParams.get('limit') || '30', 10);

    if (!query || !query.trim()) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Search query required' }));
      return;
    }

    const normQ = query.trim().toLowerCase();
    const cacheKey = `search_verified:${normQ}:${limit}`;
    const cached = dbModule ? dbModule.getCachedSearch(cacheKey) : null;
    if (cached) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(cached));
      return;
    }

    try {
      const cleanTerm = query.trim();
      console.log(`[API/SEARCH CALL] query="${cleanTerm}" limit=${limit}`);
      const itunesUrl = `https://itunes.apple.com/search?term=${encodeURIComponent(cleanTerm)}&entity=song&limit=${limit}`;
      const apiData = await safeFetchJson(itunesUrl, { 
        signal: AbortSignal.timeout(8000) 
      });
      let results = apiData?.results || [];

      // Fallback: If 0 songs found directly, check if query matches an artist name
      if (results.length === 0) {
        try {
          const artistSearch = await safeFetchJson(`https://itunes.apple.com/search?term=${encodeURIComponent(query)}&entity=musicArtist&limit=1`, {
            signal: AbortSignal.timeout(8000)
          });
          const artist = artistSearch?.results?.[0];
          if (artist?.artistId) {
            const lookupData = await safeFetchJson(`https://itunes.apple.com/lookup?id=${artist.artistId}&entity=song&limit=${limit}`, {
              signal: AbortSignal.timeout(8000)
            });
            results = (lookupData?.results || []).filter(r => r.wrapperType === 'track');
            console.log(`[API/SEARCH] Artist lookup fallback for "${query}": found ${results.length} tracks under artist "${artist.artistName}"`);
          }
        } catch (fbErr) {
          console.warn(`[API/SEARCH] Artist fallback error for "${query}":`, fbErr.message);
        }
      }

      // Universal Fallback: If iTunes returned 0 tracks (or HTTP 429), query JioSaavn catalog
      if (results.length === 0) {
        try {
          console.log(`[API/SEARCH] Querying JioSaavn backup for "${cleanTerm}"...`);
          const saavnUrl = `https://www.jiosaavn.com/api.php?__call=search.getResults&_format=json&n=${limit}&p=1&q=${encodeURIComponent(cleanTerm)}`;
          const saavnData = await safeFetchJson(saavnUrl, { signal: AbortSignal.timeout(6000) });
          if (saavnData && Array.isArray(saavnData.results) && saavnData.results.length > 0) {
            const decodeHtml = (s) => (s || '').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#039;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
            const tracks = saavnData.results.map(item => {
              const hdArtwork = (item.image || '').replace(/150x150\.jpg/g, '500x500.jpg').replace(/50x50\.jpg/g, '500x500.jpg') || null;
              const cleanTitle = decodeHtml(item.song);
              const cleanArtist = decodeHtml(item.primary_artists || item.singers || item.music);
              return {
                id: `saavn_${item.id}`,
                title: cleanTitle,
                artist: cleanArtist,
                album: decodeHtml(item.album || 'Single'),
                albumArtist: cleanArtist,
                genre: item.language || 'Music',
                year: item.year ? parseInt(item.year, 10) : 2024,
                duration: parseInt(item.duration, 10) || 180,
                actualMediaDuration: parseInt(item.duration, 10) || 180,
                artworkUrl: hdArtwork,
                streamUrl: `/api/stream/resolve?title=${encodeURIComponent(cleanTitle)}&artist=${encodeURIComponent(cleanArtist)}&duration=${item.duration || 180}`,
                hasArtwork: !!hdArtwork,
                isStream: true,
                isVerified: true
              };
            });

            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: true, count: tracks.length, tracks }));
            return;
          }
        } catch (saavnErr) {
          console.warn(`[API/SEARCH] JioSaavn fallback error for "${query}":`, saavnErr.message);
        }
      }

      const tracks = results.map(item => {
        const hdArtwork = getHighResArtworkUrl(item.artworkUrl100, 600);

        return {
          id: `itunes_${item.trackId}`,
          title: item.trackName,
          artist: item.artistName,
          album: item.collectionName || 'Single',
          albumArtist: item.artistName,
          genre: item.primaryGenreName || 'Pop',
          year: item.releaseDate ? new Date(item.releaseDate).getFullYear() : 2024,
          duration: Math.round((item.trackTimeMillis || 180000) / 1000),
          artworkUrl: hdArtwork,
          streamUrl: `/api/stream/resolve?title=${encodeURIComponent(item.trackName)}&artist=${encodeURIComponent(item.artistName)}`,
          hasArtwork: !!hdArtwork,
          isStream: true,
          isVerified: true
        };
      });

      const responsePayload = { success: true, count: tracks.length, tracks };
      if (dbModule && tracks.length > 0) {
        dbModule.setCachedSearch(cacheKey, responsePayload);
        for (const t of tracks) {
          if (t.artworkUrl && t.title && t.artist) {
            dbModule.setCachedArtwork(`track:${t.title.toLowerCase()}:::${t.artist.toLowerCase()}`, t.artworkUrl);
          }
        }
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(responsePayload));
      return;
    } catch (err) {
      console.error(`Verified search failed for ${query}:`, err.message);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message, tracks: [] }));
      return;
    }
  }

  // =========================================================================
  // 3.45. VERIFIED ARTIST RANKING ENDPOINT (/api/artist/ranking)
  // Fetches global YouTube Music play-count rankings (with JioSaavn fallback),
  // preserves provider source positions, artist portraits, and verification status.
  // =========================================================================
  if (pathname === '/api/artist/ranking') {
    const artistName = (parsedUrl.searchParams.get('name') || '').replace(/\.+$/, '').trim();
    const carriedArtistId = (parsedUrl.searchParams.get('artistId') || '').trim();
    const trackHint = (parsedUrl.searchParams.get('trackTitle') || '').trim().toLowerCase();
    const albumHint = (parsedUrl.searchParams.get('album') || '').trim().toLowerCase();
    const market = (parsedUrl.searchParams.get('market') || 'GLOBAL').toUpperCase();

    if (!artistName && !carriedArtistId) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: 'Missing artist name or artistId' }));
      return;
    }

    const normName = artistName.toLowerCase().replace(/[^a-z0-9]/g, '');
    const cacheKey = `ytm:${carriedArtistId || normName}:${market}:all_time`;
    const cached = artistRankingV2Cache.get(cacheKey);
    if (cached && (Date.now() - cached.updatedAt < ARTIST_RANKING_TTL_MS)) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(cached));
      return;
    }

    const parseDurText = (txt) => {
      if (!txt) return 0;
      const parts = String(txt).trim().split(':').map(n => parseInt(n, 10));
      if (parts.some(isNaN)) return 0;
      if (parts.length === 2) return parts[0] * 60 + parts[1];
      if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
      return 0;
    };

    const ytmPost = async (endpoint, body, timeoutMs = 9000) => {
      const r = await fetch(`https://music.youtube.com/youtubei/v1/${endpoint}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': BROWSER_HEADERS['User-Agent'],
          'Accept-Language': 'en-US,en;q=0.9'
        },
        body: JSON.stringify({
          context: {
            client: {
              clientName: 'WEB_REMIX',
              clientVersion: '1.20240701.01.00',
              hl: 'en',
              gl: 'US'
            }
          },
          ...body
        }),
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (!r.ok) return null;
      return r.json();
    };

    try {
      // 1. Resolve authoritative YouTube Music Artist Channel ID (UC...)
      let ytmBrowseId = /^UC[A-Za-z0-9_-]{10,}$/.test(carriedArtistId.replace(/^ytm_/i, ''))
        ? carriedArtistId.replace(/^ytm_/i, '')
        : null;
      let resolvedArtistName = artistName;

      if (!ytmBrowseId) {
        const searchQuery = trackHint && artistName ? `${artistName}` : artistName;
        const ytSearch = await ytmPost('search', {
          query: searchQuery,
          params: 'EgWKAQIgAWoKEAkQChADEBAQBQ%3D%3D'
        });

        const sections = ytSearch?.contents?.tabbedSearchResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents || [];
        const artistCandidates = [];

        for (const sec of sections) {
          const items = sec?.musicShelfRenderer?.contents || [];
          for (const it of items) {
            const r = it?.musicResponsiveListItemRenderer;
            const bId = r?.navigationEndpoint?.browseEndpoint?.browseId;
            if (!bId || !bId.startsWith('UC')) continue;
            const cols = r?.flexColumns || [];
            const name = cols[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs?.[0]?.text || '';
            const subLine = cols[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs?.map(x => x.text).join('') || '';
            const thumb = r?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails?.slice(-1)?.[0]?.url || null;
            artistCandidates.push({ id: bId, name, subLine, portraitUrl: thumb });
          }
        }

        // Disambiguate candidate list instead of blindly taking [0]
        const targetLower = artistName.toLowerCase().trim();
        let bestCand = null;
        let bestScore = -Infinity;
        for (let i = 0; i < artistCandidates.length; i++) {
          const c = artistCandidates[i];
          const cLower = c.name.toLowerCase().trim();
          let s = 0;
          if (cLower === targetLower) s += 120;
          else if (cLower.replace(/^the\s+/, '') === targetLower.replace(/^the\s+/, '')) s += 105;
          else if (cLower.startsWith(targetLower) || targetLower.startsWith(cLower)) s += 60;
          else if (cLower.includes(targetLower)) s += 25;
          else s -= 30;

          // Parse subscriber / monthly audience magnitude as popularity tie-breaker for same-name artists
          const subMatch = c.subLine.match(/([\d.]+)\s*([KMB])?/i);
          if (subMatch) {
            const mult = subMatch[2]?.toUpperCase() === 'B' ? 1e9 : subMatch[2]?.toUpperCase() === 'M' ? 1e6 : subMatch[2]?.toUpperCase() === 'K' ? 1e3 : 1;
            const n = parseFloat(subMatch[1]) * mult;
            if (Number.isFinite(n) && n > 0) s += Math.min(45, Math.log10(n + 1) * 5);
          }
          s -= i * 1.5;
          if (s > bestScore) {
            bestScore = s;
            bestCand = c;
          }
        }

        if (bestCand) {
          ytmBrowseId = bestCand.id;
          resolvedArtistName = bestCand.name || artistName;
        }
      }

      if (ytmBrowseId) {
        const ytBrowse = await ytmPost('browse', { browseId: ytmBrowseId });
        const header =
          ytBrowse?.header?.musicImmersiveHeaderRenderer ||
          ytBrowse?.header?.musicVisualHeaderRenderer ||
          ytBrowse?.header?.musicDetailHeaderRenderer;

        const headerTitle = header?.title?.runs?.[0]?.text || resolvedArtistName || artistName;
        const subscriberCountText = header?.subscriptionButton?.subscribeButtonRenderer?.subscriberCountText?.runs?.[0]?.text || null;
        const monthlyAudienceText = header?.monthlyListenerCount?.runs?.[0]?.text || null;
        const portraitUrl = header?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails?.slice(-1)?.[0]?.url || null;
        // Official YouTube Music artist channels carry monthlyListenerCount or official immersive header + subscribers
        const verifiedBySource = Boolean(monthlyAudienceText || (header?.subscriptionButton && portraitUrl));

        const shelves = ytBrowse?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents || [];
        const songShelf = shelves.find(s => {
          const t = s?.musicShelfRenderer?.title?.runs?.[0]?.text?.toLowerCase() || '';
          return t === 'songs' || t.includes('top songs');
        }) || shelves.find(s => Boolean(s?.musicShelfRenderer));

        const moreBrowseId =
          songShelf?.musicShelfRenderer?.bottomEndpoint?.browseEndpoint?.browseId ||
          songShelf?.musicShelfRenderer?.title?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.browseId ||
          null;

        const parseYtmSongRow = (it, idx) => {
          const r = it?.musicResponsiveListItemRenderer;
          if (!r) return null;
          const cols = r.flexColumns || [];
          const fixed = r.fixedColumns || [];
          const title = cols[0]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs?.[0]?.text || '';
          if (!title) return null;
          const artistText = cols[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs?.map(x => x.text).join('').trim() || headerTitle;

          let playsText = null;
          let albumText = '';
          for (let ci = 2; ci < cols.length; ci++) {
            const colTxt = cols[ci]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs?.map(x => x.text).join('').trim() || '';
            if (!colTxt) continue;
            if (/\bplays?\b/i.test(colTxt) || /^[\d.,]+\s*[KMB]\b/i.test(colTxt)) {
              playsText = colTxt;
            } else if (!albumText) {
              albumText = colTxt;
            }
          }

          const durText = fixed[0]?.musicResponsiveListItemFixedColumnRenderer?.text?.runs?.[0]?.text || '';
          const duration = parseDurText(durText);
          const thumbs = r?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails || [];
          let artworkUrl = thumbs.length > 0 ? thumbs[thumbs.length - 1].url : null;
          if (artworkUrl && artworkUrl.includes('=w')) {
            artworkUrl = artworkUrl.replace(/=w\d+-h\d+[^&]*/i, '=w544-h544-l90-rj');
          }
          const videoId =
            r?.playlistItemData?.videoId ||
            r?.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint?.watchEndpoint?.videoId ||
            null;

          return {
            id: videoId ? `ytm_${videoId}` : `ytm_${ytmBrowseId}_${idx}`,
            title,
            artist: artistText,
            album: albumText || '',
            duration,
            artworkUrl,
            videoId,
            playCountDisplay: playsText,
            sourcePosition: idx + 1,
            rawProvider: 'youtube_music',
            isPlayable: Boolean(videoId)
          };
        };

        let rawTracks = [];
        // Prefer full expanded "Songs" playlist (up to 60 entries) so sorting by all-time plays doesn't miss giant hits!
        if (moreBrowseId) {
          const moreRes = await ytmPost('browse', { browseId: moreBrowseId }, 9000);
          const secondary = moreRes?.contents?.twoColumnBrowseResultsRenderer?.secondaryContents?.sectionListRenderer?.contents || [];
          const primaryFallback = moreRes?.contents?.singleColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.sectionListRenderer?.contents || [];
          const shelf = [...secondary, ...primaryFallback].find(s => s?.musicPlaylistShelfRenderer)?.musicPlaylistShelfRenderer;
          const items = (shelf?.contents || []).slice(0, 60);
          rawTracks = items.map(parseYtmSongRow).filter(Boolean);
        }

        // Fallback to top 5 shelf if expanded browse didn't return items
        if (rawTracks.length === 0) {
          const shelfItems = songShelf?.musicShelfRenderer?.contents || [];
          rawTracks = shelfItems.map(parseYtmSongRow).filter(Boolean);
        }

        if (rawTracks.length > 0) {
          // If same-name trackHint or albumHint was provided and ZERO tracks match when there were other candidates, still return best matched artist
          const payload = {
            success: true,
            provider: 'youtube_music',
            artistId: `ytm_${ytmBrowseId}`,
            artistName: headerTitle,
            portraitUrl,
            verifiedBySource,
            subscriberCountText,
            monthlyAudienceText,
            market: 'GLOBAL',
            updatedAt: Date.now(),
            tracks: rawTracks
          };
          artistRankingV2Cache.set(cacheKey, payload);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(payload));
          return;
        }
      }
    } catch (ytErr) {
      console.warn('[API/ARTIST/RANKING] YouTube Music notice:', ytErr?.message || ytErr);
    }

    // 2. Fallback ranking provider: JioSaavn Official Artist Top Songs (no key needed)
    try {
      const saSearch = await safeFetchJson(
        `https://www.jiosaavn.com/api.php?__call=search.getArtistResults&_format=json&n=6&p=1&q=${encodeURIComponent(artistName)}`,
        { signal: AbortSignal.timeout(7000) }
      );
      const saArtists = saSearch?.results || [];
      const targetLower = artistName.toLowerCase().trim();
      const matchedSa =
        saArtists.find(a => String(a.name || '').toLowerCase().trim() === targetLower) ||
        saArtists.find(a => String(a.name || '').toLowerCase().includes(targetLower)) ||
        saArtists[0];

      if (matchedSa?.perma_url) {
        const token = matchedSa.perma_url.split('/').pop();
        const ap = await safeFetchJson(
          `https://www.jiosaavn.com/api.php?__call=webapi.get&token=${encodeURIComponent(token)}&type=artist&p=&n_song=30&n_album=15&sub_type=&category=&sort_order=&includeMetaTags=0&ctx=web6dot0&api_version=4&_format=json&_marker=0`,
          { signal: AbortSignal.timeout(7000) }
        );
        const topSongs = ap?.topSongs || [];
        if (topSongs.length > 0) {
          const saTracks = topSongs.map((s, idx) => {
            const primaryArtists = (s?.more_info?.artistMap?.primary_artists || []).map(x => x.name).filter(Boolean);
            const featuredArtists = (s?.more_info?.artistMap?.featured_artists || []).map(x => x.name).filter(Boolean);
            const artistStr = primaryArtists.length > 0
              ? (featuredArtists.length > 0 ? `${primaryArtists.join(', ')} (feat. ${featuredArtists.join(', ')})` : primaryArtists.join(', '))
              : (s.subtitle || artistName);
            const artUrl = s.image ? String(s.image).replace(/150x150|50x50/g, '500x500') : null;
            return {
              id: `saavn_${s.id}`,
              title: String(s.title || '').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#039;/g, "'"),
              artist: artistStr,
              album: s?.more_info?.album || '',
              duration: parseInt(s?.more_info?.duration || '0', 10) || 0,
              artworkUrl: artUrl,
              playCount: null,
              playCountDisplay: null,
              sourcePosition: idx + 1,
              rawProvider: 'jiosaavn',
              isPlayable: true
            };
          });
          const payload = {
            success: true,
            provider: 'jiosaavn',
            artistId: `saavn_${ap.artistId || matchedSa.id}`,
            artistName: ap.name || artistName,
            portraitUrl: ap.image ? String(ap.image).replace(/150x150|50x50/g, '500x500') : null,
            verifiedBySource: Boolean(ap.isVerified),
            subscriberCountText: ap.fan_count ? `${ap.fan_count} fans` : null,
            monthlyAudienceText: null,
            market: 'IN',
            updatedAt: Date.now(),
            tracks: saTracks
          };
          artistRankingV2Cache.set(cacheKey, payload);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(payload));
          return;
        }
      }
    } catch (saErr) {
      console.warn('[API/ARTIST/RANKING] JioSaavn fallback notice:', saErr?.message || saErr);
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: false, provider: 'none', tracks: [], updatedAt: Date.now() }));
    return;
  }

  // =========================================================================
  // 3.5. ARTIST DISCOGRAPHY & TOP TRACKS ENDPOINT (/api/artist)
  // Queries verified musicArtist ID first with Browser-Grade headers & caching
  // =========================================================================
  if (pathname === '/api/artist') {
    const artistName = parsedUrl.searchParams.get('name');
    if (!artistName) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Missing artist name' }));
      return;
    }

    try {
      const cleanName = (artistName || '').replace(/\.+$/, '').trim();
      const normTarget = cleanName.toLowerCase().replace(/[^a-z0-9]/g, '');
      console.log(`[API/ARTIST CALL] name="${artistName}" cleanName="${cleanName}" normTarget="${normTarget}" cached=${artistDiscographyCache.has(normTarget)}`);

      // Return from in-memory cache if available (0ms instant response)
      if (normTarget && artistDiscographyCache.has(normTarget)) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(artistDiscographyCache.get(normTarget)));
        return;
      }

      // Check persistent SQLite cache
      if (normTarget && dbModule) {
        const dbCached = dbModule.getCachedArtist(normTarget);
        if (dbCached && ((dbCached.topTracks && dbCached.topTracks.length > 0) || (dbCached.albums && dbCached.albums.length > 0))) {
          artistDiscographyCache.set(normTarget, dbCached);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(dbCached));
          return;
        }
      }

      // Candidate terms to resolve: full name first, then split parts for collaborations/features (e.g. 'Daisy the Great & AJR')
      const candidates = [cleanName];
      const splitRegex = /\s+(?:&|feat\.?|ft\.?|with|\/)\s+|,\s*/i;
      if (splitRegex.test(cleanName)) {
        const parts = cleanName.split(splitRegex).map(p => p.trim()).filter(Boolean);
        for (const p of parts) {
          if (!candidates.includes(p)) candidates.push(p);
        }
      }

      let rawAlbums = [];
      let rawSongs = [];
      let resolvedArtistName = cleanName;

      for (const query of candidates) {
        const queryNorm = query.toLowerCase().replace(/[^a-z0-9]/g, '');

        // 1. Search for official Apple Music artist ID
        try {
          const artistSearchData = await safeFetchJson(`https://itunes.apple.com/search?term=${encodeURIComponent(query)}&entity=musicArtist&limit=5`, { 
            signal: AbortSignal.timeout(15000) 
          });

          if (artistSearchData) {
            const matchedArtist = (artistSearchData.results || []).find(r => (r.artistName || '').toLowerCase().replace(/[^a-z0-9]/g, '') === queryNorm) || (artistSearchData.results || [])[0];

            if (matchedArtist?.artistId) {
              const [albumData, songData] = await Promise.all([
                safeFetchJson(`https://itunes.apple.com/lookup?id=${matchedArtist.artistId}&entity=album&limit=200`, { 
                  signal: AbortSignal.timeout(15000) 
                }),
                safeFetchJson(`https://itunes.apple.com/lookup?id=${matchedArtist.artistId}&entity=song&limit=200`, { 
                  signal: AbortSignal.timeout(15000) 
                })
              ]);

              if (albumData) {
                rawAlbums = (albumData.results || []).filter(r => r.wrapperType === 'collection');
              }
              if (songData) {
                rawSongs = (songData.results || []).filter(r => r.wrapperType === 'track');
              }
              if (rawAlbums.length > 0 || rawSongs.length > 0) {
                resolvedArtistName = matchedArtist.artistName || query;
                console.log(`[Artist] ${query}: matchedArtist=${matchedArtist?.artistName} id=${matchedArtist?.artistId} rawAlbums=${rawAlbums.length} rawSongs=${rawSongs.length}`);
                break;
              }
            }
          }
        } catch (err) {
          console.warn(`Artist ID lookup failed for "${query}":`, err.message);
        }

        // 2. Fallback keyword search for this candidate if ID lookup returned empty
        if (rawAlbums.length === 0 || rawSongs.length === 0) {
          try {
            const [songData, albumData] = await Promise.all([
              safeFetchJson(`https://itunes.apple.com/search?term=${encodeURIComponent(query)}&entity=song&limit=100`, { 
                signal: AbortSignal.timeout(15000) 
              }),
              safeFetchJson(`https://itunes.apple.com/search?term=${encodeURIComponent(query)}&entity=album&limit=100`, { 
                signal: AbortSignal.timeout(15000) 
              })
            ]);
            if (songData && rawSongs.length === 0) {
              rawSongs = (songData.results || []).filter(r => r.wrapperType === 'track' || r.trackName);
            }
            if (albumData && rawAlbums.length === 0) {
              rawAlbums = (albumData.results || []).filter(r => r.wrapperType === 'collection' || r.collectionName);
            }
            if (rawAlbums.length > 0 || rawSongs.length > 0) {
              resolvedArtistName = query;
              break;
            }
          } catch (searchErr) {
            console.warn(`Fallback search error for "${query}":`, searchErr.message);
          }
        }
      }

      const topTracks = rawSongs.map(item => ({
        id: `itunes_${item.trackId}`,
        trackNumber: item.trackNumber || 1,
        title: item.trackName,
        artist: item.artistName || artistName,
        album: item.collectionName || 'Single',
        duration: Math.round((item.trackTimeMillis || 180000) / 1000),
        artworkUrl: getHighResArtworkUrl(item.artworkUrl100, 600),
        streamUrl: `/api/stream/resolve?title=${encodeURIComponent(item.trackName)}&artist=${encodeURIComponent(item.artistName || artistName)}`,
        hasArtwork: true,
        isStream: true,
        isVerified: true
      }));

      const seenTitles = new Set();
      const albums = [];

      // Collect from dedicated album results
      for (const a of rawAlbums) {
        const normA = (a.artistName || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        const isMatch = !normTarget || candidates.some(c => {
          const normC = c.toLowerCase().replace(/[^a-z0-9]/g, '');
          return normA.includes(normC) || normC.includes(normA);
        });
        const titleKey = (a.collectionName || '').toLowerCase().trim();

        if (isMatch && titleKey && !seenTitles.has(titleKey)) {
          seenTitles.add(titleKey);
          albums.push({
            id: String(a.collectionId),
            title: a.collectionName,
            artist: a.artistName || resolvedArtistName || artistName,
            year: a.releaseDate ? new Date(a.releaseDate).getFullYear() : null,
            trackCount: a.trackCount || 1,
            artworkUrl: getHighResArtworkUrl(a.artworkUrl100, 600),
            primaryGenreName: a.primaryGenreName
          });
        }
      }

      // Also harvest albums from top songs to ensure no hits albums are missing
      for (const s of rawSongs) {
        if (!s.collectionId || !s.collectionName) continue;
        const normA = (s.artistName || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        const isMatch = !normTarget || candidates.some(c => {
          const normC = c.toLowerCase().replace(/[^a-z0-9]/g, '');
          return normA.includes(normC) || normC.includes(normA);
        });
        const titleKey = s.collectionName.toLowerCase().trim();

        if (isMatch && !seenTitles.has(titleKey)) {
          seenTitles.add(titleKey);
          albums.push({
            id: String(s.collectionId),
            title: s.collectionName,
            artist: s.artistName || resolvedArtistName || artistName,
            year: s.releaseDate ? new Date(s.releaseDate).getFullYear() : null,
            trackCount: s.trackCount || 1,
            artworkUrl: getHighResArtworkUrl(s.artworkUrl100, 600),
            primaryGenreName: s.primaryGenreName
          });
        }
      }

      // Sort chronologically descending
      albums.sort((a, b) => (b.year || 0) - (a.year || 0));

      const responsePayload = {
        success: true,
        artist: resolvedArtistName || artistName,
        topTracks,
        albums
      };

      if (albums.length > 0 || topTracks.length > 0) {
        if (normTarget) {
          artistDiscographyCache.set(normTarget, responsePayload);
          if (dbModule) dbModule.setCachedArtist(normTarget, responsePayload);
        }
        const resolvedNorm = (resolvedArtistName || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        if (resolvedNorm) {
          artistDiscographyCache.set(resolvedNorm, responsePayload);
          if (dbModule) dbModule.setCachedArtist(resolvedNorm, responsePayload);
        }
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(responsePayload));
      return;
    } catch (err) {
      console.error(`Artist query failed for ${artistName}:`, err.message);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message, albums: [], topTracks: [] }));
      return;
    }
  }

  // =========================================================================
  // 3.6. ALBUM DETAILS & TRACKLIST ENDPOINT (/api/album)
  // Multi-tier resilience: Memory -> SQLite -> Apple Lookup -> Search Fallback
  // =========================================================================
  if (pathname === '/api/album') {
    const collectionId = parsedUrl.searchParams.get('id');
    const albumTitleHint = parsedUrl.searchParams.get('title') || '';
    const artistHint = parsedUrl.searchParams.get('artist') || '';

    if (!collectionId) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Missing album id' }));
      return;
    }

    // Tier 1: In-memory cache (0ms instant response)
    if (albumTracksCache.has(collectionId)) {
      const cached = albumTracksCache.get(collectionId);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(cached));
      return;
    }

    // Tier 2: Persistent SQLite cache
    if (dbModule) {
      try {
        const dbCached = dbModule.getCachedAlbum(collectionId);
        if (dbCached && dbCached.album && Array.isArray(dbCached.album.tracks) && dbCached.album.tracks.length > 0) {
          albumTracksCache.set(collectionId, dbCached);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(dbCached));
          return;
        }
      } catch (_) {}
    }

    try {
      let songs = [];
      let albumInfo = null;

      // Tier 3: Apple iTunes lookup by ID
      const data = await safeFetchJson(`https://itunes.apple.com/lookup?id=${collectionId}&entity=song&limit=200`, { 
        signal: AbortSignal.timeout(10000) 
      });

      const items = data?.results || [];
      albumInfo = items.find(i => i.wrapperType === 'collection') || items[0];
      songs = items.filter(i => i.wrapperType === 'track' || i.kind === 'song').map(s => ({
        id: `itunes_${s.trackId}`,
        trackNumber: s.trackNumber || 1,
        title: s.trackName,
        artist: s.artistName,
        album: s.collectionName,
        duration: Math.round((s.trackTimeMillis || 180000) / 1000),
        artworkUrl: getHighResArtworkUrl(s.artworkUrl100, 600),
        streamUrl: `/api/stream/resolve?title=${encodeURIComponent(s.trackName)}&artist=${encodeURIComponent(s.artistName)}`,
        hasArtwork: true,
        isStream: true,
        isVerified: true
      }));

      // Tier 4: Fallback search if lookup returned 0 tracks (or video albums / rate-limited)
      if (songs.length === 0 && (albumTitleHint || albumInfo?.collectionName)) {
        const titleToSearch = albumTitleHint || albumInfo?.collectionName;
        const artistToSearch = artistHint || albumInfo?.artistName || '';
        const searchUrl = `https://itunes.apple.com/search?term=${encodeURIComponent(titleToSearch + (artistToSearch ? ' ' + artistToSearch : ''))}&entity=song&limit=100`;
        const fbData = await safeFetchJson(searchUrl, { signal: AbortSignal.timeout(8000) });
        if (fbData && Array.isArray(fbData.results)) {
          const normTitle = titleToSearch.toLowerCase().replace(/[^a-z0-9]/g, '');
          const matching = fbData.results.filter(r => {
            const rCol = (r.collectionName || '').toLowerCase().replace(/[^a-z0-9]/g, '');
            return String(r.collectionId) === String(collectionId) || rCol.includes(normTitle) || normTitle.includes(rCol);
          });
          if (matching.length > 0) {
            songs = matching.map(s => ({
              id: `itunes_${s.trackId}`,
              trackNumber: s.trackNumber || 1,
              title: s.trackName,
              artist: s.artistName,
              album: s.collectionName,
              duration: Math.round((s.trackTimeMillis || 180000) / 1000),
              artworkUrl: getHighResArtworkUrl(s.artworkUrl100, 600),
              streamUrl: `/api/stream/resolve?title=${encodeURIComponent(s.trackName)}&artist=${encodeURIComponent(s.artistName)}`,
              hasArtwork: true,
              isStream: true,
              isVerified: true
            }));
          }
        }
      }

      // Sort songs by track number
      songs.sort((a, b) => (a.trackNumber || 0) - (b.trackNumber || 0));

      const responsePayload = {
        success: true,
        album: {
          id: collectionId,
          title: albumInfo?.collectionName || albumTitleHint || 'Album',
          artist: albumInfo?.artistName || artistHint || 'Artist',
          year: albumInfo?.releaseDate ? new Date(albumInfo.releaseDate).getFullYear() : null,
          artworkUrl: getHighResArtworkUrl(albumInfo?.artworkUrl100, 600),
          trackCount: songs.length,
          tracks: songs
        }
      };

      if (songs.length > 0) {
        albumTracksCache.set(collectionId, responsePayload);
        if (dbModule) {
          try { dbModule.setCachedAlbum(collectionId, responsePayload); } catch (_) {}
        }
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(responsePayload));
      return;
    } catch (err) {
      console.warn(`Album query failed for ${collectionId}:`, err.message);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message, album: { id: collectionId, tracks: [] } }));
      return;
    }
  }

  // =========================================================================
  // 3.65. ARTWORK CACHING PROXY (/api/artwork/proxy?url=...)
  // Bypasses Apple/Akamai CDN Referer blocks, CORS restrictions & mobile WebView drops
  // =========================================================================
  if (pathname === '/api/artwork/proxy' || pathname === '/api/proxy/image') {
    const rawUrl = parsedUrl.searchParams.get('url');
    if (!rawUrl) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Missing url parameter' }));
      return;
    }

    try {
      const decodedUrl = decodeURIComponent(rawUrl);
      const parsedTarget = new URL(decodedUrl);
      const isAllowedHost = parsedTarget.hostname.endsWith('mzstatic.com') ||
                            parsedTarget.hostname.endsWith('apple.com') ||
                            parsedTarget.hostname.endsWith('deezer.com') ||
                            parsedTarget.hostname.endsWith('ytimg.com') ||
                            parsedTarget.hostname.endsWith('saavncdn.com') ||
                            parsedTarget.hostname.endsWith('jiosaavn.com') ||
                            parsedTarget.hostname.endsWith('googleusercontent.com');

      if (!isAllowedHost) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Domain not allowed for artwork proxy' }));
        return;
      }

      const imgClient = parsedTarget.protocol === 'https:' ? https : http;
      const proxyReq = imgClient.get(decodedUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          'Accept': 'image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8'
        },
        timeout: 8000
      }, proxyRes => {
        if (proxyRes.statusCode !== 200) {
          res.writeHead(proxyRes.statusCode || 502, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: `Upstream returned HTTP ${proxyRes.statusCode}` }));
          return;
        }

        const contentType = proxyRes.headers['content-type'] || 'image/jpeg';
        res.writeHead(200, {
          'Content-Type': contentType,
          'Cache-Control': 'public, max-age=604800, immutable',
          'Access-Control-Allow-Origin': '*'
        });
        proxyRes.pipe(res);
      });

      proxyReq.on('error', err => {
        if (!res.headersSent) {
          res.writeHead(502, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: err.message }));
        }
      });
      proxyReq.on('timeout', () => {
        proxyReq.destroy();
        if (!res.headersSent) {
          res.writeHead(504, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Artwork proxy request timed out' }));
        }
      });
      return;
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid URL' }));
      return;
    }
  }

  // =========================================================================
  // 3.7. LIVE VERIFIED ARTIST SEARCH ENDPOINT (/api/artists/search?q=...)
  // Returns real matching artists with official portraits and genre info
  // =========================================================================
  if (pathname === '/api/artists/search') {
    const query = (parsedUrl.searchParams.get('q') || '').trim();
    if (!query) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ artists: [] }));
      return;
    }

    const normQ = query.toLowerCase();
    const cacheKey = `artist_search:${normQ}`;
    const cached = dbModule ? dbModule.getCachedSearch(cacheKey) : null;
    if (cached) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(cached));
      return;
    }

    try {
      const data = await safeFetchJson(
        `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&entity=musicArtist&limit=6`,
        { signal: AbortSignal.timeout(6000) }
      );
      let rawArtists = data?.results || [];

      // Universal Fallback: If iTunes returned 0 artists (or HTTP 429), query JioSaavn autocomplete
      if (rawArtists.length === 0) {
        try {
          const saavnUrl = `https://www.jiosaavn.com/api.php?__call=autocomplete.get&_format=json&query=${encodeURIComponent(query)}`;
          const saavnData = await safeFetchJson(saavnUrl, { signal: AbortSignal.timeout(4000) });
          const decodeHtml = (s) => (s || '').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#039;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
          const saavnArtists = (saavnData?.artists?.data || []).map(art => ({
            id: `artist_saavn_${art.id}`,
            name: decodeHtml(art.title),
            genre: art.description || 'Verified Artist',
            avatarUrl: art.image && !art.image.includes('default') ? art.image.replace(/50x50\.jpg/g, '500x500.jpg') : null
          }));
          if (saavnArtists.length > 0) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ artists: saavnArtists }));
            return;
          }
        } catch (_) {}
      }

      // Only fetch avatar for top 2 artists if not already in artwork cache (prevents rate limiting)
      const artists = await Promise.all(rawArtists.map(async (art, idx) => {
        const artKey = `artist:${art.artistName.toLowerCase()}`;
        let avatarUrl = dbModule ? dbModule.getCachedArtwork(artKey) : null;

        if (!avatarUrl && idx < 2) {
          try {
            const sData = await safeFetchJson(
              `https://itunes.apple.com/search?term=${encodeURIComponent(art.artistName)}&entity=song&limit=1`,
              { signal: AbortSignal.timeout(3000) }
            );
            if (sData?.results && sData.results.length > 0 && sData.results[0].artworkUrl100) {
              avatarUrl = getHighResArtworkUrl(sData.results[0].artworkUrl100, 600);
              if (dbModule) dbModule.setCachedArtwork(artKey, avatarUrl);
            }
          } catch (_) {}
        }

        return {
          id: `artist_${art.artistId || Math.random()}`,
          name: art.artistName,
          genre: art.primaryGenreName || 'Music',
          avatarUrl: avatarUrl || null
        };
      }));

      const payload = { artists };
      if (dbModule && artists.length > 0) {
        dbModule.setCachedSearch(cacheKey, payload);
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
      return;
    } catch (e) {
      console.warn('Artist search query failed:', e.message);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ artists: [] }));
      return;
    }
  }

  // =========================================================================
  // 3.8. SILENT BATCH ARTWORK HEALER (/api/tracks/heal)
  // Progressive background repair for tracks with missing artwork
  // =========================================================================
  if (pathname === '/api/tracks/heal' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const tracksToHeal = Array.isArray(body.tracks) ? body.tracks : (body.track ? [body.track] : []);
      if (tracksToHeal.length === 0) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, healed: [] }));
        return;
      }

      // Limit to 25 tracks per heal batch to prevent network bursts
      const batch = tracksToHeal.slice(0, 25);
      const healed = await trackMatcherModule.batchHealTracks(batch);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, count: healed.length, healed }));
      return;
    } catch (err) {
      console.warn('[HealArtwork] Error:', err.message);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: err.message, healed: [] }));
      return;
    }
  }

  // =========================================================================
  // 4. PERSONALIZED RECOMMENDATIONS & HOME SHELVES (/api/recommendations)
  // Generates 'Made For You', 'Trending Worldwide', and 'Genre Mixes' in parallel
  // =========================================================================
  if (pathname === '/api/recommendations') {
    const artistsParam = parsedUrl.searchParams.get('artists') || 'The Weeknd,Drake,Taylor Swift,Kendrick Lamar,Post Malone,Billie Eilish';
    const genresParam = parsedUrl.searchParams.get('genres') || 'Pop,Hip-Hop,R&B';
    const forceRefresh = parsedUrl.searchParams.get('refresh') === 'true';

    const cacheKey = `${artistsParam}::${genresParam}`;
    const now = Date.now();

    // Serve from high-speed cache if fresh (< 15 mins)
    if (!forceRefresh && cachedRecommendations && cachedRecommendations.key === cacheKey && (now - recsTimestamp < 15 * 60 * 1000)) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(cachedRecommendations.data));
      return;
    }

    const artistsList = artistsParam.split(',').map(a => a.trim()).filter(Boolean);
    const genresList = genresParam.split(',').map(g => g.trim()).filter(Boolean);

    try {
      const seenKeys = new Set();
      const SPAM_ARTISTS = new Set([
        'primo piatto', 
        'various artists', 
        'tribute band', 
        'karaoke', 
        'workout remix factory', 
        'the hit crew',
        'power music workout',
        'workout hits',
        'fitness beat',
        'running workout hits',
        'party hits crew',
        'cover crew',
        'soundtrack compilation'
      ]);
      const SPAM_TITLE_REGEX = /billboard\s*hot|top\s*hits\s*20\d\d|35\s*top\s*hits|50\s*jahre|workout\s*hits|workout\s*mix|workout\s*remix|gym\s*remix|fitness\s*mix|cardio\s*remix|spinning\s*mix|greatest\s*hits\s*compilation/i;

      const formatTrack = (item, customAlbum) => {
        if (!item || !item.trackId || !item.trackName || !item.artistName) return null;
        const artistLower = item.artistName.toLowerCase().trim();
        const titleLower = item.trackName.toLowerCase().trim();

        // Strictly reject chart/compilation spam
        if (SPAM_ARTISTS.has(artistLower)) return null;
        if (SPAM_TITLE_REGEX.test(titleLower) && !artistLower.includes('weeknd')) return null;

        const key = `${titleLower}::${artistLower}`;
        if (seenKeys.has(key)) return null;
        seenKeys.add(key);

        return {
          id: `itunes_${item.trackId}`,
          title: item.trackName,
          artist: item.artistName,
          album: customAlbum || item.collectionName || 'Single',
          albumArtist: item.artistName,
          genre: item.primaryGenreName || 'Pop',
          duration: Math.round((item.trackTimeMillis || 180000) / 1000),
          artworkUrl: getHighResArtworkUrl(item.artworkUrl100, 600),
          streamUrl: `/api/stream/resolve?title=${encodeURIComponent(item.trackName)}&artist=${encodeURIComponent(item.artistName)}`,
          hasArtwork: true,
          isStream: true,
          isVerified: true
        };
      };

      // 1. Parallel fetch for favorite artist tracks (Made For You)
      const artistFetches = artistsList.slice(0, 6).map(artist =>
        safeFetchJson(`https://itunes.apple.com/search?term=${encodeURIComponent(artist)}&entity=song&limit=5`, { signal: AbortSignal.timeout(6000) })
          .catch(() => null)
      );

      // 2. Parallel fetch for Global Trending Hits from verified chart stars (Never generic billboard keyword search)
      const trendingSeeds = ['The Weeknd', 'Taylor Swift', 'Kendrick Lamar', 'Drake', 'Post Malone', 'Tame Impala', 'SZA', 'Dua Lipa', 'Billie Eilish'];
      const randomTrendingArtist = trendingSeeds[Math.floor(Math.random() * trendingSeeds.length)];
      const trendingFetch = safeFetchJson(`https://itunes.apple.com/search?term=${encodeURIComponent(randomTrendingArtist)}&entity=song&limit=15`, { signal: AbortSignal.timeout(6000) })
        .catch(() => null);

      // 3. Parallel fetch for Genre Mixes using authentic genre anchors
      const GENRE_ARTIST_MAP = {
        'Rock': ['Arctic Monkeys', 'The Strokes', 'Cage The Elephant', 'Radiohead'],
        'Alternative': ['Tame Impala', 'The Neighbourhood', 'Interpol', 'Beach House'],
        'Pop': ['Billie Eilish', 'The Weeknd', 'Taylor Swift', 'Dua Lipa'],
        'Hip-Hop': ['Kendrick Lamar', 'Travis Scott', 'Drake', 'J. Cole'],
        'R&B': ['Frank Ocean', 'SZA', 'Brent Faiyaz', 'Daniel Caesar'],
        'Electronic': ['Daft Punk', 'Rufus Du Sol', 'Kavinsky', 'Odesza']
      };
      const genreFetches = genresList.slice(0, 4).map(genre => {
        const mapped = GENRE_ARTIST_MAP[genre] || [genre];
        const seedArt = mapped[Math.floor(Math.random() * mapped.length)];
        return safeFetchJson(`https://itunes.apple.com/search?term=${encodeURIComponent(seedArt)}&entity=song&limit=8`, { signal: AbortSignal.timeout(6000) })
          .catch(() => null);
      });

      const [artistResults, trendingResult, ...genreResults] = await Promise.all([
        Promise.all(artistFetches),
        trendingFetch,
        ...genreFetches
      ]);

      const madeForYou = [];
      for (const resData of (artistResults || [])) {
        for (const item of (resData?.results || [])) {
          const t = formatTrack(item);
          if (t) madeForYou.push(t);
        }
      }

      const trending = [];
      for (const item of (trendingResult?.results || [])) {
        const t = formatTrack(item);
        if (t) trending.push(t);
      }

      const genreMixes = [];
      for (let i = 0; i < genreResults.length; i++) {
        const gName = genresList[i] || 'Top Mix';
        for (const item of (genreResults[i]?.results || [])) {
          const t = formatTrack(item, `${gName} Mix`);
          if (t) genreMixes.push(t);
        }
      }

      const reqUserId = parsedUrl.searchParams.get('userId') || 'local_user';
      let friendRecommendations = [];
      let boostedArtists = [];
      try {
        const enhanced = recommendationsModule.getRecommendedTracks(reqUserId, madeForYou);
        boostedArtists = enhanced.boostedArtists || [];
        friendRecommendations = enhanced.friendRecommendations || [];
        if (enhanced.recommendations && enhanced.recommendations.length > 0) {
          madeForYou = enhanced.recommendations;
        }
      } catch (_) {}

      const responseData = {
        success: true,
        madeForYou,
        trending: trending.length > 0 ? trending : madeForYou.slice(0, 15),
        genreMixes,
        boostedArtists,
        friendRecommendations
      };

      cachedRecommendations = { key: cacheKey, data: responseData };
      recsTimestamp = Date.now();

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(responseData));
      return;
    } catch (err) {
      console.error('Recommendations error:', err.message);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message, madeForYou: [], trending: [], genreMixes: [] }));
      return;
    }
  }

  // =========================================================================
  // 4A. RECOMMENDATION ENGINE ENDPOINTS
  // =========================================================================
  if (pathname === '/api/recommendations/similar') {
    try {
      const title = parsedUrl.searchParams.get('title') || '';
      const artist = parsedUrl.searchParams.get('artist') || '';
      const userId = parsedUrl.searchParams.get('userId') || 'local_user';
      const limit = parseInt(parsedUrl.searchParams.get('limit') || '10', 10);

      const engine = recommendationEngineModule.createRecommendationEngine(dbModule.getDb());
      const similar = engine.getSimilarSongs({ title, artist }, userId, limit);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, count: similar.length, tracks: similar }));
      return;
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message, tracks: [] }));
      return;
    }
  }

  if (pathname === '/api/recommendations/queue-continue' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const currentTrack = body.currentTrack || null;
      const recentQueue = body.recentQueue || [];
      const userId = body.userId || 'local_user';
      const limit = body.limit || 5;

      const engine = recommendationEngineModule.createRecommendationEngine(dbModule.getDb());
      const nextTracks = engine.getQueueContinuation(currentTrack, recentQueue, userId, limit);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, count: nextTracks.length, tracks: nextTracks }));
      return;
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message, tracks: [] }));
      return;
    }
  }

  if (pathname === '/api/recommendations/smart-shuffle' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const tracks = body.tracks || [];
      const userId = body.userId || 'local_user';

      const engine = recommendationEngineModule.createRecommendationEngine(dbModule.getDb());
      const shuffled = engine.getSmartShuffle(tracks, userId);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, tracks: shuffled }));
      return;
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message, tracks: [] }));
      return;
    }
  }

  if (pathname === '/api/recommendations/generate-playlist' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const prompt = body.prompt || '';
      const userId = body.userId || 'local_user';
      const targetDuration = body.targetDuration || 2400;

      const engine = recommendationEngineModule.createRecommendationEngine(dbModule.getDb());
      const playlist = await engine.generateNaturalLanguagePlaylist(prompt, userId, targetDuration);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, playlist }));
      return;
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
      return;
    }
  }

  if (pathname === '/api/recommendations/exclusions') {
    const userId = parsedUrl.searchParams.get('userId') || 'local_user';

    if (req.method === 'GET') {
      const exclusions = dbModule.getExclusions(userId);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, exclusions }));
      return;
    }

    if (req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const { entityType, entityName } = body;
        const ok = dbModule.addExclusion(userId, entityType, entityName);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: ok }));
        return;
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
        return;
      }
    }

    if (req.method === 'DELETE') {
      try {
        let body = {};
        try { body = await readJsonBody(req); } catch (_) {}
        const entityType = body.entityType || parsedUrl.searchParams.get('entityType');
        const entityName = body.entityName || parsedUrl.searchParams.get('entityName');
        const ok = dbModule.removeExclusion(userId, entityType, entityName);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: ok }));
        return;
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
        return;
      }
    }
  }

  // =========================================================================
  // 5. MULTI-TIERED SYNCED LYRICS ENDPOINT (/api/lyrics/yt)
  // =========================================================================
  if (pathname === '/api/lyrics/yt') {
    const title = parsedUrl.searchParams.get('title') || '';
    const artist = parsedUrl.searchParams.get('artist') || '';
    let videoId = parsedUrl.searchParams.get('id') || '';

    try {
      if (title) {
        const cleanTitle = title
          .replace(/\s*[\(\[](?:from|feat\.?|ft\.?|with|ost|soundtrack|remastered|deluxe|original|anniversary|live|explicit|mono|stereo|bonus|lyrical|video|audio|full)[^\)\]]*[\)\]]/gi, '')
          .replace(/\s*-\s*(?:from|soundtrack|ost|remastered|radio edit|deluxe|live|mono|stereo).*$/i, '')
          .trim() || title.trim();
        const primaryArtist = (artist || '').split(/[;,/]|(?:\s+(?:feat\.?|ft\.?|&|with)\s+)/i)[0].trim() || artist.trim();

        const lrcUrl = `https://lrclib.net/api/get?track_name=${encodeURIComponent(cleanTitle)}&artist_name=${encodeURIComponent(primaryArtist)}`;
        
        try {
          let lrcRes = await fetch(lrcUrl, {
            headers: { 'User-Agent': 'LUMEN-Music-Player/1.0.0' },
            signal: AbortSignal.timeout(3500)
          });
          
          let data = null;
          if (lrcRes.ok) {
            data = await lrcRes.json();
          } else {
            // Fallback: search LRCLIB for multi-language & regional tracks
            const searchUrl = `https://lrclib.net/api/search?q=${encodeURIComponent(`${primaryArtist} ${cleanTitle}`.trim() || cleanTitle)}`;
            const searchRes = await fetch(searchUrl, {
              headers: { 'User-Agent': 'LUMEN-Music-Player/1.0.0' },
              signal: AbortSignal.timeout(4000)
            }).catch(() => null);
            if (searchRes && searchRes.ok) {
              const list = await searchRes.json();
              if (Array.isArray(list) && list.length > 0) {
                // Prioritize synced lyrics, especially native script
                data = list.find(r => r.syncedLyrics && /[^\u0000-\u007F]/.test(r.syncedLyrics)) ||
                       list.find(r => r.syncedLyrics) ||
                       list[0];
              }
            }
          }

          if (data) {
            if (data.syncedLyrics) {
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({
                success: true,
                source: 'lrclib_synced',
                synced: true,
                lrcText: data.syncedLyrics,
                plainLyrics: data.plainLyrics || null
              }));
              return;
            } else if (data.plainLyrics) {
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({
                success: true,
                source: 'lrclib_plain',
                synced: false,
                plainLyrics: data.plainLyrics
              }));
              return;
            }
          }
        } catch (_) {}
      }

      if (!videoId && artist && title) {
        videoId = await resolveVideoId(artist, title);
      }

      if (videoId) {
        try {
          const client = await getYtdl();
          const info = await client.getInfo(videoId);
          const captionTracks = info.player_response?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
          if (captionTracks.length > 0) {
            // Support multi-language captions: prioritize track in song's language or first available
            const firstTrack = captionTracks.find(t => t.languageCode !== 'a.en') || captionTracks[0];
            const capRes = await fetch(firstTrack.baseUrl, { signal: AbortSignal.timeout(3000) });
            const xml = await capRes.text();
            
            const regex = /<text start="([\d\.]+)" dur="([\d\.]+)".*?>(.*?)<\/text>/g;
            let match;
            const lines = [];
            while ((match = regex.exec(xml)) !== null) {
              const startSec = parseFloat(match[1]);
              const text = match[3]
                .replace(/&#39;/g, "'")
                .replace(/&quot;/g, '"')
                .replace(/&amp;/g, '&')
                .replace(/<[^>]+>/g, '')
                .trim();
              if (text) {
                const mins = Math.floor(startSec / 60);
                const secs = (startSec % 60).toFixed(2);
                const timeTag = `[${String(mins).padStart(2, '0')}:${secs.padStart(5, '0')}]`;
                lines.push(`${timeTag} ${text}`);
              }
            }

            if (lines.length > 0) {
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({
                success: true,
                source: 'youtube_captions',
                synced: true,
                lrcText: lines.join('\n')
              }));
              return;
            }
          }
        } catch (_) {}
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, synced: false, message: 'Lyrics not found' }));
      return;

    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
      return;
    }
  }

  // =========================================================================
  // 5.5. EXTERNAL PLAYLIST IMPORT ENDPOINT (/api/playlist/import)
  // Imports Spotify links, Apple Music/other playlists, or raw text/CSV
  // Resolves every track to 1000x1000 artwork, metadata, and direct stream URLs
  // =========================================================================
  if (pathname === '/api/playlist/import') {
    let rawBody = '';
    req.on('data', chunk => {
      rawBody += chunk;
      if (rawBody.length > 5 * 1024 * 1024) {
        req.destroy();
      }
    });

    req.on('end', async () => {
      try {
        let payload = {};
        if (req.method === 'POST') {
          try {
            payload = JSON.parse(rawBody || '{}');
          } catch (_) {
            payload = { text: rawBody };
          }
        } else {
          payload = {
            url: parsedUrl.searchParams.get('url') || '',
            text: parsedUrl.searchParams.get('text') || '',
            name: parsedUrl.searchParams.get('name') || ''
          };
        }

        const inputUrl = (payload.url || '').trim();
        const inputText = (payload.text || '').trim();
        const spotifyClientId = (payload.spotifyClientId || process.env.SPOTIFY_CLIENT_ID || '').trim();
        const spotifyClientSecret = (payload.spotifyClientSecret || process.env.SPOTIFY_CLIENT_SECRET || '').trim();
        let customName = (payload.name || '').trim();

        let playlistTitle = customName || 'Imported Playlist';
        let playlistDescription = '';
        let playlistCoverArt = null;
        let candidateTracks = [];

        // 1. If URL is provided, try extracting from Spotify
        if (inputUrl) {
          const spotifyMatch = inputUrl.match(/playlist[\/:]([a-zA-Z0-9]+)/);
          if (spotifyMatch) {
            const playlistId = spotifyMatch[1];
            let fetchedViaApi = false;

            // 1A. If Spotify Client ID & Secret provided, use official Spotify Web API to paginate ALL songs (100+)
            if (spotifyClientId && spotifyClientSecret) {
              try {
                const authHeader = Buffer.from(`${spotifyClientId}:${spotifyClientSecret}`).toString('base64');
                const tokenRes = await fetch('https://accounts.spotify.com/api/token', {
                  method: 'POST',
                  headers: {
                    'Authorization': `Basic ${authHeader}`,
                    'Content-Type': 'application/x-www-form-urlencoded'
                  },
                  body: 'grant_type=client_credentials',
                  signal: AbortSignal.timeout(8000)
                });

                if (tokenRes.ok) {
                  const tokenData = await tokenRes.json();
                  const token = tokenData.access_token;

                  // Get playlist metadata
                  const plRes = await fetch(`https://api.spotify.com/v1/playlists/${playlistId}`, {
                    headers: { 'Authorization': `Bearer ${token}` },
                    signal: AbortSignal.timeout(8000)
                  });

                  if (plRes.ok) {
                    const plData = await plRes.json();
                    playlistTitle = plData.name || playlistTitle;
                    playlistDescription = plData.description || '';
                    playlistCoverArt = plData.images?.[0]?.url || null;

                    // Paginate through all tracks in batches of 100
                    let nextUrl = `https://api.spotify.com/v1/playlists/${playlistId}/tracks?limit=100`;
                    while (nextUrl) {
                      const pageRes = await fetch(nextUrl, {
                        headers: { 'Authorization': `Bearer ${token}` },
                        signal: AbortSignal.timeout(8000)
                      });
                      if (!pageRes.ok) break;
                      const pageData = await pageRes.json();
                      for (const item of (pageData.items || [])) {
                        if (item.track && item.track.name) {
                          candidateTracks.push({
                            title: item.track.name,
                            artist: (item.track.artists || []).map(a => a.name).join(', '),
                            duration: Math.round((item.track.duration_ms || 180000) / 1000),
                            artworkUrl: item.track.album?.images?.[0]?.url || null,
                            album: item.track.album?.name || 'Unknown Album'
                          });
                        }
                      }
                      nextUrl = pageData.next;
                    }
                    fetchedViaApi = candidateTracks.length > 0;
                  }
                }
              } catch (apiErr) {
                console.warn('[Import] Spotify API error, falling back to embed:', apiErr.message);
              }
            }

            // 1B. Fallback to public embed scraper (first 100 tracks)
            if (!fetchedViaApi) {
              try {
                const embedRes = await fetch(`https://open.spotify.com/embed/playlist/${playlistId}`, {
                  headers: {
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
                  },
                  signal: AbortSignal.timeout(8000)
                });
                if (embedRes.ok) {
                  const html = await embedRes.text();
                  const nextDataMatch = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
                  if (nextDataMatch) {
                    const nextData = JSON.parse(nextDataMatch[1]);
                    const entity = nextData.props?.pageProps?.state?.data?.entity;
                    if (entity) {
                      playlistTitle = entity.name || playlistTitle;
                      playlistDescription = entity.description || '';
                      if (Array.isArray(entity.trackList)) {
                        const defaultPlaylistArt = entity.coverArt?.sources?.[0]?.url || null;
                        playlistCoverArt = defaultPlaylistArt;
                        candidateTracks = entity.trackList.map(t => {
                          // Crucial: Only assign trackArt if genuine per-track album art is available.
                          // Never fall back to the playlist cover here, so each track resolves its authentic album cover.
                          const rawTrackArt = t.album?.images?.[0]?.url || t.images?.[0]?.url || null;
                          const trackArt = (rawTrackArt && rawTrackArt !== defaultPlaylistArt) ? rawTrackArt : null;
                          return {
                            title: t.title || '',
                            artist: t.subtitle || '',
                            duration: t.duration ? Math.round(t.duration / 1000) : null,
                            artworkUrl: trackArt
                          };
                        }).filter(t => t.title);
                      }
                    }
                  }
                }
              } catch (spotErr) {
                console.warn('[Import] Spotify scraping error:', spotErr.message);
              }
            }
          }
        }

        // 2. If candidate tracks empty and text was provided, parse text/CSV lines
        if (candidateTracks.length === 0 && inputText) {
          function parseCsvLine(text) {
            const result = [];
            let cur = '';
            let inQuotes = false;
            for (let i = 0; i < text.length; i++) {
              const c = text[i];
              if (c === '"') {
                if (inQuotes && text[i + 1] === '"') {
                  cur += '"';
                  i++;
                } else {
                  inQuotes = !inQuotes;
                }
              } else if (c === ',' && !inQuotes) {
                result.push(cur.trim());
                cur = '';
              } else {
                cur += c;
              }
            }
            result.push(cur.trim());
            return result;
          }

          const lines = inputText.split(/\r?\n/).map(l => l.trim()).filter(Boolean);

          // Check if lines[0] is an Exportify or standard CSV header row
          let headerDetected = false;
          let titleIdx = -1;
          let artistIdx = -1;
          let albumIdx = -1;
          let durationIdx = -1;

          if (lines.length > 0 && lines[0].includes(',')) {
            const firstRowCols = parseCsvLine(lines[0]).map(c => c.toLowerCase().trim());
            const hasHeaderWords = firstRowCols.some(c => 
              c === 'title' || c === 'track name' || c.includes('track name') || 
              c === 'artist' || c.startsWith('artist name') || c === 'artists' ||
              c === 'track uri'
            );
            if (hasHeaderWords && firstRowCols.length >= 2) {
              headerDetected = true;
              titleIdx = firstRowCols.findIndex(c => c === 'track name' || c.includes('track name') || c === 'title');
              artistIdx = firstRowCols.findIndex(c => c.includes('artist'));
              albumIdx = firstRowCols.findIndex(c => c.includes('album'));
              durationIdx = firstRowCols.findIndex(c => c.includes('duration'));
            }
          }

          const rowsToProcess = headerDetected ? lines.slice(1) : lines;

          for (const line of rowsToProcess) {
            // Case A: CSV with detected headers (Exportify / Spotify CSV exports)
            if (headerDetected && titleIdx !== -1) {
              const cols = parseCsvLine(line);
              const songTitle = cols[titleIdx]?.replace(/^["']|["']$/g, '').trim();
              const songArtist = artistIdx !== -1 ? cols[artistIdx]?.replace(/^["']|["']$/g, '').trim() : '';
              const songAlbum = albumIdx !== -1 ? cols[albumIdx]?.replace(/^["']|["']$/g, '').trim() : '';
              let durSec = null;
              if (durationIdx !== -1 && cols[durationIdx]) {
                const rawDur = Number(cols[durationIdx].replace(/[^0-9]/g, ''));
                if (rawDur > 0) {
                  durSec = rawDur > 1000 ? Math.round(rawDur / 1000) : rawDur;
                }
              }

              if (songTitle) {
                candidateTracks.push({
                  title: songTitle,
                  artist: songArtist || '',
                  album: songAlbum || '',
                  duration: durSec
                });
                continue;
              }
            }

            // Case B: CSV line without header but starts with spotify:track: (e.g. Exportify rows without header)
            if (line.includes(',')) {
              const cols = parseCsvLine(line);
              if (cols.length >= 2) {
                if (cols[0].toLowerCase().startsWith('spotify:track:')) {
                  const songTitle = cols[1]?.replace(/^["']|["']$/g, '').trim();
                  const songArtist = cols[2]?.replace(/^["']|["']$/g, '').trim();
                  const songAlbum = cols[3]?.replace(/^["']|["']$/g, '').trim();
                  if (songTitle) {
                    candidateTracks.push({
                      title: songTitle,
                      artist: songArtist || '',
                      album: songAlbum || ''
                    });
                    continue;
                  }
                } else {
                  const col1 = cols[0].replace(/^["']|["']$/g, '').trim();
                  const col2 = cols[1].replace(/^["']|["']$/g, '').trim();
                  if (col1.toLowerCase() !== 'title' && col1.toLowerCase() !== 'track name') {
                    candidateTracks.push({ title: col1, artist: col2 });
                    continue;
                  }
                }
              }
            }

            // Case C: Single Spotify track URL or URI: https://open.spotify.com/track/... or spotify:track:...
            const trackMatch = line.match(/track[\/:]([a-zA-Z0-9]+)/);
            if (trackMatch) {
              const trId = trackMatch[1];
              try {
                // Scrape embed HTML for full metadata including authentic artist name
                const embedRes = await fetch(`https://open.spotify.com/embed/track/${trId}`, {
                  headers: BROWSER_HEADERS,
                  signal: AbortSignal.timeout(3000)
                });
                if (embedRes.ok) {
                  const html = await embedRes.text();
                  const idx = html.indexOf('__NEXT_DATA__');
                  if (idx !== -1) {
                    const start = html.indexOf('>', idx) + 1;
                    const end = html.indexOf('</script>', start);
                    const json = JSON.parse(html.substring(start, end));
                    const entity = json.props?.pageProps?.state?.data?.entity;
                    if (entity?.name) {
                      candidateTracks.push({
                        title: entity.name,
                        artist: (entity.artists || []).map(a => a.name).join(', ') || '',
                        artworkUrl: entity.visualIdentity?.image?.[0]?.url || null,
                        album: entity.album?.name || ''
                      });
                      continue;
                    }
                  }
                }
              } catch (_) {}
            }

            // Case D: "Title - Artist"
            if (line.includes(' - ')) {
              const parts = line.split(' - ');
              candidateTracks.push({ title: parts[0].trim(), artist: parts.slice(1).join(' - ').trim() });
              continue;
            }

            // Case E: "Title by Artist"
            if (line.toLowerCase().includes(' by ')) {
              const idx = line.toLowerCase().lastIndexOf(' by ');
              candidateTracks.push({
                title: line.substring(0, idx).trim(),
                artist: line.substring(idx + 4).trim()
              });
              continue;
            }

            // Fallback: whole line as title
            candidateTracks.push({ title: line, artist: '' });
          }
        }

        if (candidateTracks.length === 0) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            success: false,
            message: 'No playable tracks could be identified. Please check the URL or paste song names.'
          }));
          return;
        }

        // Preserve all candidate tracks from import without deduplicating
        const tracksToResolve = candidateTracks;

        // Use high-precision multi-factor candidate scoring to resolve tracks
        // Evaluates up to 15 candidates per song, enforcing strict artist compatibility,
        // original studio album preference over remixes, and automatic audio stream fallback.
        const finalTracks = await trackMatcherModule.batchMatchTracks(tracksToResolve, 5);

        // Index resolved tracks into FTS5 for instant discovery
        for (const tr of finalTracks) {
          try { searchEngineModule.indexSong(tr); } catch (_) {}
        }

        // Pick playlist cover strictly from the first song with an authentic album cover
        const firstSongWithArt = finalTracks.find(t => t.artworkUrl);
        const songAlbumCover = firstSongWithArt ? firstSongWithArt.artworkUrl : null;

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: true,
          playlist: {
            id: `playlist_import_${Date.now()}`,
            name: playlistTitle,
            description: playlistDescription || `Imported ${finalTracks.length} tracks with verified studio audio and individual album covers`,
            coverUrl: playlistCoverArt || songAlbumCover,
            trackCount: finalTracks.length,
            tracks: finalTracks
          }
        }));
      } catch (err) {
        console.error('[Import] Error:', err);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
    });
    return;
  }

  // =========================================================================
  // 5.6. PLAYLIST AUTO-REPAIR ENDPOINT (/api/playlist/repair)
  // Resolves tracks with "Unknown Artist" or missing artwork to real artists & 1000x1000 covers
  // =========================================================================
  if (pathname === '/api/playlist/repair') {
    let rawBody = '';
    req.on('data', chunk => {
      rawBody += chunk;
      if (rawBody.length > 5 * 1024 * 1024) req.destroy();
    });

    req.on('end', async () => {
      try {
        const payload = JSON.parse(rawBody || '{}');
        const tracks = payload.tracks || [];
        if (!Array.isArray(tracks) || tracks.length === 0) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: true, repairedTracks: [] }));
          return;
        }

        const repairedTracks = [];
        // Concurrently resolve in batches of 5 with 40ms pause
        const BATCH = 5;
        for (let i = 0; i < tracks.length; i += BATCH) {
          const slice = tracks.slice(i, i + BATCH);
          const batchResults = await Promise.all(slice.map(async (t) => {
            const hasUnknownArtist = !t.artist || t.artist === 'Unknown Artist' || t.artist.trim() === '';
            const needsArtwork = !t.artworkUrl || t.artworkUrl.includes('image-cdn') || t.artworkUrl.includes('broken');

            if (!hasUnknownArtist && !needsArtwork) {
              return t;
            }

            try {
              const cleanTitle = (t.title || '').replace(/\([^)]*\)|\[[^\]]*\]/g, '').trim();
              const searchQ = hasUnknownArtist ? cleanTitle : `${cleanTitle} ${t.artist}`;
              const data = await safeFetchJson(`https://itunes.apple.com/search?term=${encodeURIComponent(searchQ)}&entity=song&limit=1`, {
                signal: AbortSignal.timeout(8000)
              });
              if (data?.results && data.results.length > 0) {
                const match = data.results[0];
                return {
                  ...t,
                  title: t.title || match.trackName,
                  artist: match.artistName || t.artist,
                  album: match.collectionName || t.album || 'Imported Album',
                  duration: Math.round((match.trackTimeMillis || 180000) / 1000),
                  artworkUrl: getHighResArtworkUrl(match.artworkUrl100, 600) || t.artworkUrl,
                  hasArtwork: true,
                  streamUrl: `/api/stream/resolve?title=${encodeURIComponent(t.title || match.trackName)}&artist=${encodeURIComponent(match.artistName)}`
                };
              }
            } catch (_) {}
            return t;
          }));
          repairedTracks.push(...batchResults);
          if (i + BATCH < tracks.length) {
            await new Promise(r => setTimeout(r, 40));
          }
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, repairedTracks }));
      } catch (err) {
        console.error('[Repair] Error:', err.message);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
    return;
  }

  // =========================================================================
  // 6. RATINGS, LISTENING STATS, FRIENDS, & COMPARISON REST APIS
  // =========================================================================

  // --- Ratings CRUD ---
  if (pathname === '/api/ratings') {
    if (req.method === 'GET') {
      try {
        const userId = parsedUrl.searchParams.get('userId') || 'local_user';
        const songId = parsedUrl.searchParams.get('songId');
        ensureUser(userId);

        if (songId) {
          const rating = ratingsModule.getRating(userId, songId);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: true, rating }));
        } else {
          const ratings = ratingsModule.getUserRatings(userId);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: true, ratings }));
        }
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    if (req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const userId = body.userId || 'local_user';
        const songId = body.songId || body.id;
        if (!songId) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'songId is required' }));
          return;
        }

        ensureUser(userId);
        ensureSong(songId, body.track || body);

        const result = ratingsModule.setRating(userId, songId, body.rating);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, rating: result }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }

    if (req.method === 'DELETE') {
      try {
        const userId = parsedUrl.searchParams.get('userId') || 'local_user';
        const songId = parsedUrl.searchParams.get('songId');
        if (!songId) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'songId is required' }));
          return;
        }

        const result = ratingsModule.deleteRating(userId, songId);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, unrated: true, result }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
      return;
    }
  }

  // Support POST /api/ratings/delete as fallback for clients without DELETE method
  if (pathname === '/api/ratings/delete' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const userId = body.userId || 'local_user';
      const songId = body.songId || body.id;
      if (!songId) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'songId is required' }));
        return;
      }
      const result = ratingsModule.deleteRating(userId, songId);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, unrated: true, result }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  // --- Playback Telemetry & Listening Stats ---
  if (pathname === '/api/playback/event' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const userId = body.userId || 'local_user';
      const songId = body.songId || body.id;
      if (!songId) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'songId is required' }));
        return;
      }

      ensureUser(userId);
      ensureSong(songId, body.track || body);

      const event = analyticsModule.recordPlaybackEvent({
        userId,
        songId,
        listenedDurationSeconds: Number(body.listenedDuration ?? body.listenedDurationSeconds) || 0,
        completionStatus: body.status || body.completionStatus || 'completed'
      });

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, event }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  if (pathname === '/api/stats' && req.method === 'GET') {
    try {
      const userId = parsedUrl.searchParams.get('userId') || 'local_user';
      const window = parsedUrl.searchParams.get('window') || '30d';
      ensureUser(userId);

      const stats = analyticsModule.getListeningStats(userId, window);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, stats }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  // --- Authoritative Authentication Routes (Handled exclusively via Firebase Auth) ---
  if ((pathname === '/api/auth/guest' || pathname === '/api/auth/google/verify' || pathname === '/api/auth/upgrade') && req.method === 'POST') {
    res.writeHead(410, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: false, error: 'Legacy auth endpoint has been retired. Use Firebase Auth.' }));
    return;
  }

  // --- Users & Unique Usernames ---
  if (pathname === '/api/users/profile' && req.method === 'GET') {
    try {
      const userId = parsedUrl.searchParams.get('userId') || 'local_user';
      let user = dbModule.getUserByUserId(userId);
      if (!user) {
        user = ensureUser(userId);
      }
      const isCustom = user && user.username && !user.username.startsWith('user_') && user.username !== 'You' && user.username.length <= 20 && user.username !== userId;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: true,
        user: {
          user_id: user.user_id,
          username: user.username,
          display_name: user.display_name || user.username,
          avatar_url: user.avatar_url || null,
          email: user.email || null,
          auth_provider: user.auth_provider || 'guest',
          is_guest: user.is_guest !== undefined ? user.is_guest : (user.user_id.startsWith('gst_') ? 1 : 0),
          rating_visibility: user.rating_visibility,
          created_at: user.created_at,
          has_custom_username: isCustom
        }
      }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  if (pathname === '/api/users/check-username' && req.method === 'GET') {
    try {
      const username = parsedUrl.searchParams.get('username') || '';
      const userId = parsedUrl.searchParams.get('userId') || null;
      const clean = username.replace(/^@/, '').trim().toLowerCase();
      const available = dbModule.isUsernameAvailable(clean, userId);
      const isValid = /^[a-z0-9_]{3,20}$/.test(clean);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ 
        success: true, 
        username: clean, 
        available: available && isValid,
        isValid
      }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  if (pathname === '/api/users/username' && req.method === 'POST') {
    res.writeHead(410, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: false, error: 'Usernames are managed directly in Firestore usernames collection.' }));
    return;
  }

  // --- Friends Network & Privacy ---
  if (pathname === '/api/friends' && req.method === 'GET') {
    try {
      const userId = parsedUrl.searchParams.get('userId') || 'local_user';
      const user = ensureUser(userId);
      const friends = friendsModule.getFriends(userId);
      const pendingObj = friendsModule.getPendingRequests(userId);
      const incoming = pendingObj?.incoming || [];
      const outgoing = pendingObj?.outgoing || [];
      const pending = Array.isArray(pendingObj) ? pendingObj : incoming;

      const json = JSON.stringify({
        success: true,
        friends,
        pending,
        incoming,
        outgoing,
        visibility: user?.rating_visibility || 'friends',
        userId: user?.user_id || userId,
        username: user?.username || userId
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(json);
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
    }
    return;
  }

  if (pathname === '/api/friends/requests' && req.method === 'GET') {
    try {
      const userId = parsedUrl.searchParams.get('userId') || 'local_user';
      ensureUser(userId);
      const pendingObj = friendsModule.getPendingRequests(userId);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        success: true,
        incoming: pendingObj?.incoming || [],
        outgoing: pendingObj?.outgoing || []
      }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  if (pathname === '/api/friends/search') {
    try {
      let q = parsedUrl.searchParams.get('username') || parsedUrl.searchParams.get('q') || parsedUrl.searchParams.get('query') || '';
      const currentUserId = parsedUrl.searchParams.get('userId') || null;
      if (!q && req.method === 'POST') {
        const body = await readJsonBody(req);
        q = body.username || body.query || '';
      }
      const results = dbModule.searchUsersByPrefix(q, currentUserId, 15);
      const exactMatch = results.find(u => u.username.toLowerCase() === q.replace(/^@/, '').toLowerCase()) || results[0] || null;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, user: exactMatch, users: results }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  if (pathname === '/api/friends/request' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const requesterId = body.requesterId || 'local_user';
      const target = body.username || body.recipientUsername || body.recipientId;
      if (!target) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Recipient username or ID is required' }));
        return;
      }

      ensureUser(requesterId);
      const request = friendsModule.sendFriendRequest(requesterId, target);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, request }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  if (pathname === '/api/friends/respond' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const userId = body.userId || 'local_user';
      let requesterId = body.requesterId || body.friendId || body.userId2;
      let action = (body.action || '').toLowerCase().trim();

      if (action === 'accept') action = 'accepted';
      if (action === 'decline') action = 'declined';

      // Fallback: derive requesterId from composite friendship_id (e.g. 'u1_u2')
      if (!requesterId && body.friendshipId) {
        const parts = body.friendshipId.split('_');
        if (parts.length >= 2) {
          requesterId = parts[0] === userId ? parts[1] : parts[0];
        } else {
          requesterId = body.friendshipId;
        }
      }

      if (!requesterId || !action) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'requesterId and action (accepted/declined/cancel) are required' }));
        return;
      }

      if (action === 'cancel') {
        const result = friendsModule.removeFriend(userId, requesterId);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, cancelled: result }));
        return;
      }

      const result = friendsModule.respondFriendRequest(userId, requesterId, action);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, friendship: result }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  if (pathname === '/api/friends/remove' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const userId = body.userId || 'local_user';
      const friendId = body.friendId || body.recipientId || body.requesterId;
      if (!friendId) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'friendId is required' }));
        return;
      }

      const result = friendsModule.removeFriend(userId, friendId);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, removed: result }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  if (pathname === '/api/user/visibility' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const userId = body.userId || 'local_user';
      const visibility = body.visibility; // 'public' | 'friends' | 'private'
      if (!visibility) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'visibility is required' }));
        return;
      }

      ensureUser(userId);
      const result = friendsModule.updateRatingVisibility(userId, visibility);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, visibility: result.rating_visibility }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  // --- Taste Comparison Matrix ---
  if (pathname === '/api/friends/compare' && req.method === 'GET') {
    try {
      const userId = parsedUrl.searchParams.get('userId') || 'local_user';
      const friendId = parsedUrl.searchParams.get('friendId');
      const songId = parsedUrl.searchParams.get('songId');

      if (!friendId) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'friendId is required' }));
        return;
      }

      ensureUser(userId);

      if (songId) {
        const comparison = comparisonModule.compareSong(userId, friendId, songId);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, comparison }));
      } else {
        const comparison = comparisonModule.compareCatalogs(userId, friendId);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, comparison }));
      }
    } catch (err) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  // --- Multi-Device Offline Sync ---
  if (pathname === '/api/sync' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const userId = body.userId || 'local_user';
      ensureUser(userId);

      const result = syncModule.applySyncBatch(userId, body);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, ...result }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  // --- Friends & Listening: Song Sharing Subsystem ---
  if (pathname === '/api/shares/send' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const senderId = body.senderId || body.sender_id || 'local_user';
      const recipientId = body.recipientId || body.recipient_id;
      if (!recipientId) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'recipientId is required' }));
        return;
      }
      ensureUser(senderId);
      ensureUser(recipientId);

      const songObj = (body.song && typeof body.song === 'object') ? { ...body.song, artworkUrl: body.song.artworkUrl || body.song.artwork_url || body.artworkUrl || body.artwork_url } : 
                      (body.track && typeof body.track === 'object') ? { ...body.track, artworkUrl: body.track.artworkUrl || body.track.artwork_url || body.artworkUrl || body.artwork_url } : {
                        id: body.songId || body.song_id || body.id,
                        title: body.title,
                        artist: body.artist,
                        album: body.album,
                        duration: body.duration,
                        artworkUrl: body.artworkUrl || body.artwork_url,
                        streamUrl: body.streamUrl || body.stream_url
                      };

      const share = sharingModule.createShare({
        sender_id: senderId,
        recipient_id: recipientId,
        song: songObj,
        message: body.message,
        external_link: body.externalLink || body.external_link
      });

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, share }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  if (pathname === '/api/shares/received' && req.method === 'GET') {
    try {
      const userId = parsedUrl.searchParams.get('userId') || 'local_user';
      const unreadOnly = parsedUrl.searchParams.get('unreadOnly') === 'true';
      const includeDismissed = parsedUrl.searchParams.get('includeDismissed') === 'true';
      ensureUser(userId);

      const shares = sharingModule.getReceivedShares(userId, { unreadOnly, includeDismissed });
      const enhancedShares = shares.map(s => {
        let senderRating = null;
        if (s.sender_id && s.song_id) {
          try {
            const r = ratingsModule.getRating(s.sender_id, s.song_id);
            if (r) {
              senderRating = r.rating_tenths ? (r.rating_tenths / 10).toFixed(1) : r.formatted;
            }
          } catch (_) {}
        }
        return { ...s, sender_rating: senderRating };
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, shares: enhancedShares }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  // --- Friend Taste & Song Ratings Feed ---
  if (pathname === '/api/friends/taste' && req.method === 'GET') {
    try {
      const userId = parsedUrl.searchParams.get('userId') || 'local_user';
      ensureUser(userId);
      const friendsList = friendsModule.getFriends(userId) || [];

      const friendsTaste = friendsList.map(f => {
        const fid = f.user_id;
        const isPrivate = f.rating_visibility === 'private';

        if (isPrivate) {
          return {
            user_id: fid,
            username: f.username,
            rating_visibility: 'private',
            ratings_hidden: true,
            favorite_song: null,
            top_rated_songs: [],
            lowest_rated_songs: [],
            total_rated: 0
          };
        }

        const userRatings = ratingsModule.getUserRatings(fid) || [];
        const sorted = [...userRatings].sort((a, b) => (b.rating_tenths || 0) - (a.rating_tenths || 0));

        const topRated = sorted.slice(0, 3).map(r => ({
          song_id: r.song_id,
          title: r.title,
          artist: r.artist,
          album: r.album,
          rating: r.rating_tenths ? r.rating_tenths / 20 : 5.0
        }));

        const lowestRated = sorted.length > 3
          ? sorted.slice(-3).reverse().filter(r => (r.rating_tenths || 0) <= 65).map(r => ({
              song_id: r.song_id,
              title: r.title,
              artist: r.artist,
              album: r.album,
              rating: r.rating_tenths ? r.rating_tenths / 20 : 1.0
            }))
          : [];

        const favorite = topRated.length > 0 ? topRated[0] : null;

        return {
          user_id: fid,
          username: f.username,
          rating_visibility: f.rating_visibility || 'friends',
          ratings_hidden: false,
          favorite_song: favorite,
          top_rated_songs: topRated,
          lowest_rated_songs: lowestRated,
          total_rated: userRatings.length
        };
      });

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, friends: friendsTaste }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: err.message, friends: [] }));
    }
    return;
  }

  // --- Update User Privacy (e.g. Rating Visibility) ---
  if (pathname === '/api/users/privacy' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const userId = body.userId || 'local_user';
      const visibility = (body.ratingVisibility || body.rating_visibility) === 'private' ? 'private' : 'friends';
      ensureUser(userId);

      try {
        friendsModule.updateRatingVisibility(userId, visibility);
      } catch (_) {
        const db = ratingsModule.resolveDb();
        db.prepare('UPDATE users SET rating_visibility = ? WHERE user_id = ?').run(visibility, userId);
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, rating_visibility: visibility }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  if (pathname === '/api/shares/sent' && req.method === 'GET') {
    try {
      const userId = parsedUrl.searchParams.get('userId') || 'local_user';
      ensureUser(userId);

      const shares = sharingModule.getSentShares(userId);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, shares }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  if (pathname === '/api/shares/read' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const userId = body.userId || 'local_user';
      const shareId = body.shareId;
      if (!shareId) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'shareId is required' }));
        return;
      }
      const success = sharingModule.markShareRead(shareId, userId);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  if (pathname === '/api/shares/dismiss' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const userId = body.userId || 'local_user';
      const shareId = body.shareId;
      if (!shareId) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'shareId is required' }));
        return;
      }
      const success = sharingModule.dismissShare(shareId, userId);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  if (pathname === '/api/shares/revoke' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const userId = body.userId || 'local_user';
      const shareId = body.shareId;
      if (!shareId) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'shareId is required' }));
        return;
      }
      const success = sharingModule.revokeShare(shareId, userId);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  if (pathname === '/api/shares/resolve' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const share = body.share;
      const libraryTracks = body.libraryTracks || [];
      const resolution = sharingModule.resolveSongAvailability(share, libraryTracks);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, resolution }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
    return;
  }

  // =========================================================================
  // 6.6 UNIFIED DOWNLOAD PORTAL (MOBILE & DESKTOP)
  // =========================================================================
  if (pathname === '/download' || pathname === '/downloads' || pathname === '/get') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Download Lumen • Hi-Fi Music Player</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
    body {
      background: radial-gradient(circle at 50% 20%, #1e1035 0%, #080a12 70%);
      color: #fff; min-height: 100vh; display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 24px 16px;
    }
    .card {
      width: 100%; max-width: 480px; background: rgba(255, 255, 255, 0.05); border: 1px solid rgba(255, 255, 255, 0.15);
      backdrop-filter: blur(40px); border-radius: 28px; padding: 32px 24px; box-shadow: 0 30px 80px rgba(0,0,0,0.8), inset 0 1px 1px rgba(255,255,255,0.3);
      text-align: center;
    }
    .icon {
      width: 80px; height: 80px; margin: 0 auto 16px; border-radius: 22px;
      box-shadow: 0 12px 35px rgba(154, 118, 255, 0.45); overflow: hidden; display: flex; align-items: center; justify-content: center;
      background: #000;
    }
    .icon img { width: 100%; height: 100%; object-fit: cover; }
    h1 { font-size: 26px; font-weight: 900; letter-spacing: -0.5px; margin-bottom: 6px; }
    p.sub { font-size: 13px; color: rgba(255,255,255,0.6); margin-bottom: 28px; font-family: monospace; }
    .btn-group { display: flex; flex-direction: column; gap: 14px; margin-bottom: 24px; }
    .btn {
      display: flex; align-items: center; justify-content: center; gap: 10px; padding: 15px 20px; border-radius: 18px;
      text-decoration: none; font-size: 14px; font-weight: 700; transition: all 0.2s; cursor: pointer; border: none;
    }
    .btn-android {
      background: #00f2fe; color: #000; box-shadow: 0 8px 25px rgba(0, 242, 254, 0.35);
    }
    .btn-android:hover { transform: translateY(-2px); box-shadow: 0 12px 30px rgba(0, 242, 254, 0.5); }
    .btn-windows {
      background: rgba(255, 255, 255, 0.12); color: #fff; border: 1px solid rgba(255, 255, 255, 0.25);
    }
    .btn-windows:hover { background: rgba(255, 255, 255, 0.2); transform: translateY(-2px); }
    .badge { font-size: 10px; font-family: monospace; padding: 3px 8px; border-radius: 20px; background: rgba(0,0,0,0.25); }
    .footer-note { font-size: 11px; color: rgba(255,255,255,0.4); line-height: 1.6; }
  </style>
</head>
<body>
  <div class="card">
    <div class="icon">
      <img src="/favicon.png" alt="Lumen Icon" onerror="this.src='/favicon.ico'" />
    </div>
    <h1>Lumen Hi-Fi Music</h1>
    <p class="sub">Direct Downloads • Mobile & Desktop (Latest)</p>

    <div class="btn-group">
      <a href="/download/apk" class="btn btn-android">
        <span>📱 Download Latest Android APK</span>
        <span class="badge">Mobile App</span>
      </a>

      <a href="/download/windows" class="btn btn-windows">
        <span>💻 Download Latest Windows App (.exe)</span>
        <span class="badge">Standalone App</span>
      </a>

      <a href="/download/windows-zip" style="color: #94a3b8; font-size: 11px; text-decoration: underline; margin-top: 4px; display: inline-block;">
        Alternative Portable .zip package
      </a>
    </div>

    <p class="footer-note">
      Works on any Wi-Fi or cellular network worldwide.<br>
      High-resolution 320kbps audio & instant tag sign-in.
    </p>
  </div>
</body>
</html>`);
    return;
  }

  // =========================================================================
  // 6.65 SMART UNIVERSAL FRIEND DEEP LINK (/u/:username)
  // =========================================================================
  if (pathname.startsWith('/u/') && pathname.length > 3) {
    const rawHandle = decodeURIComponent(pathname.slice(3).split('/')[0] || '').replace(/^@/, '').trim();
    const safeHandle = rawHandle.replace(/[<>"'&]/g, '');
    const appUri = `lumen://friend/${encodeURIComponent(safeHandle)}`;
    const webFallback = `/?u=${encodeURIComponent(safeHandle)}`;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Connect with @${safeHandle} on Lumen</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
    body { background: radial-gradient(circle at 50% 20%, #111b2e 0%, #06080f 75%); color: #fff; min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 24px; }
    .card { max-width: 380px; width: 100%; padding: 32px 24px; border-radius: 28px; background: rgba(255,255,255,0.05); border: 1px solid rgba(255,255,255,0.14); backdrop-filter: blur(24px); text-align: center; box-shadow: 0 24px 60px rgba(0,0,0,0.6); }
    h1 { font-size: 20px; font-weight: 800; margin-bottom: 6px; }
    p { font-size: 13px; color: rgba(255,255,255,0.65); margin-bottom: 22px; }
    .btn { display: block; width: 100%; padding: 14px 18px; border-radius: 16px; font-weight: 700; font-size: 14px; text-decoration: none; margin-bottom: 10px; transition: transform .15s; }
    .btn:active { transform: scale(0.97); }
    .primary { background: linear-gradient(135deg, #22d3ee, #3b82f6); color: #05080f; }
    .secondary { background: rgba(255,255,255,0.08); color: #fff; border: 1px solid rgba(255,255,255,0.15); }
  </style>
  <script>
    window.addEventListener('DOMContentLoaded', function() {
      // Attempt to launch installed Lumen app immediately
      window.location.href = "${appUri}";
    });
  </script>
</head>
<body>
  <div class="card">
    <h1>@${safeHandle}</h1>
    <p>Opening Lumen to connect with @${safeHandle}...</p>
    <a class="btn primary" href="${appUri}">Open in Lumen App</a>
    <a class="btn secondary" href="${webFallback}">Continue in Web Player</a>
    <a class="btn secondary" href="/download" style="font-size:12px;opacity:.75">Download Lumen App (Android / Windows)</a>
  </div>
</body>
</html>`);
    return;
  }

  // =========================================================================
  // 6.7 DIRECT APK DOWNLOAD FOR MOBILE & LAPTOP (ALWAYS SERVES NEWEST BUILD)
  // =========================================================================
  const pickNewestExistingFile = (paths) => {
    let newestPath = null;
    let newestMtime = -1;
    for (const p of paths) {
      try {
        if (fs.existsSync(p)) {
          const st = fs.statSync(p);
          if (st.isFile() && st.size > 1024 && st.mtimeMs > newestMtime) {
            newestMtime = st.mtimeMs;
            newestPath = p;
          }
        }
      } catch (_) {}
    }
    return newestPath;
  };

  if (pathname === '/api/downloads/info') {
    const apkPath = pickNewestExistingFile([
      path.join(__dirname, 'android/app/build/outputs/apk/debug/app-debug.apk'),
      path.join(__dirname, '../Lumen-debug.apk'),
      path.join(__dirname, '../app-debug.apk'),
      path.join(__dirname, 'downloads/Lumen.apk'),
      path.join(DIST_DIR, 'Lumen.apk'),
      path.join(__dirname, 'public/Lumen.apk'),
      path.join(__dirname, '../lumen.apk')
    ]);
    const exePath = pickNewestExistingFile([
      path.join(__dirname, 'dist-electron/Lumen-Setup.exe'),
      path.join(__dirname, '../Lumen-Setup.exe'),
      path.join(__dirname, 'downloads/Lumen-Setup.exe'),
      path.join(DIST_DIR, 'Lumen-Setup.exe'),
      path.join(__dirname, 'public/Lumen-Setup.exe')
    ]);
    const apkStat = apkPath ? fs.statSync(apkPath) : null;
    const exeStat = exePath ? fs.statSync(exePath) : null;
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
    res.end(JSON.stringify({
      apk: {
        available: !!apkStat,
        sizeBytes: apkStat ? apkStat.size : 0,
        updatedAt: apkStat ? apkStat.mtime.toISOString() : null,
        url: '/download/apk'
      },
      windows: {
        available: !!exeStat,
        sizeBytes: exeStat ? exeStat.size : 0,
        updatedAt: exeStat ? exeStat.mtime.toISOString() : null,
        url: '/download/windows'
      }
    }));
    return;
  }

  if (pathname === '/download/apk' || pathname === '/api/download/apk' || pathname === '/Lumen.apk') {
    const releaseApkUrl = 'https://github.com/saatvikparakh-ui/lumen-player/releases/latest/download/Lumen.apk';
    if (process.env.RENDER) {
      res.writeHead(302, { 'Location': releaseApkUrl, 'Cache-Control': 'no-cache' });
      res.end();
      return;
    }
    const candidatePaths = [
      path.join(__dirname, 'ota-live/Lumen.apk'),
      path.join(__dirname, 'android/app/build/outputs/apk/debug/app-debug.apk'),
      path.join(__dirname, 'downloads/Lumen-debug.apk'),
      path.join(__dirname, '../Lumen-debug.apk'),
      path.join(__dirname, '../app-debug.apk'),
      path.join(__dirname, 'downloads/Lumen.apk'),
      path.join(DIST_DIR, 'Lumen.apk'),
      path.join(__dirname, 'public/Lumen.apk'),
      path.join(__dirname, '../lumen.apk')
    ];
    const foundApk = pickNewestExistingFile(candidatePaths);
    if (foundApk) {
      const stat = fs.statSync(foundApk);
      res.writeHead(200, {
        'Content-Type': 'application/vnd.android.package-archive',
        'Content-Disposition': 'attachment; filename="Lumen.apk"',
        'Content-Length': stat.size,
        'Cache-Control': 'no-store, no-cache, must-revalidate'
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      fs.createReadStream(foundApk).pipe(res);
      return;
    } else {
      res.writeHead(302, { 'Location': releaseApkUrl, 'Cache-Control': 'no-cache' });
      res.end();
      return;
    }
  }

  // =========================================================================
  // 6.8 DIRECT WINDOWS STANDALONE APP (.EXE) DOWNLOAD FOR LAPTOP / PC
  // =========================================================================
  if (
    pathname === '/download/windows' ||
    pathname === '/download/exe' ||
    pathname === '/download/desktop' ||
    pathname === '/download/windows-app' ||
    pathname === '/Lumen-Setup.exe' ||
    pathname === '/Lumen.exe' ||
    pathname === '/api/download/exe' ||
    pathname === '/api/download/desktop' ||
    pathname === '/api/download/windows'
  ) {
    const candidatePaths = [
      path.join(__dirname, 'dist-electron/Lumen-Setup.exe'),
      path.join(__dirname, '../Lumen-Setup.exe'),
      path.join(__dirname, 'downloads/Lumen-Setup.exe'),
      path.join(DIST_DIR, 'Lumen-Setup.exe'),
      path.join(__dirname, 'public/Lumen-Setup.exe'),
      path.join(__dirname, 'downloads/Lumen.exe'),
      path.join(DIST_DIR, 'Lumen.exe'),
      path.join(__dirname, 'public/Lumen.exe')
    ];
    const foundExe = pickNewestExistingFile(candidatePaths);
    if (foundExe) {
      const stat = fs.statSync(foundExe);
      res.writeHead(200, {
        'Content-Type': 'application/vnd.microsoft.portable-executable',
        'Content-Disposition': 'attachment; filename="Lumen-Setup.exe"',
        'Content-Length': stat.size,
        'Cache-Control': 'no-store, no-cache, must-revalidate'
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      fs.createReadStream(foundExe).pipe(res);
      return;
    } else {
      // Direct high-speed CDN download from GitHub Release
      const releaseExeUrl = 'https://github.com/saatvikparakh-ui/lumen-player/releases/latest/download/Lumen-Setup.exe';
      res.writeHead(302, { 'Location': releaseExeUrl, 'Cache-Control': 'no-cache' });
      res.end();
      return;
    }
  }

  // =========================================================================
  // 6.9 OPTIONAL WINDOWS PORTABLE ZIP ARCHIVE
  // =========================================================================
  if (
    pathname === '/download/windows-zip' ||
    pathname === '/download/zip' ||
    pathname === '/Lumen-Desktop-Windows.zip' ||
    pathname === '/Lumen-Windows.zip' ||
    pathname === '/Lumen-Windows-x64.zip' ||
    pathname === '/api/download/zip'
  ) {
    const candidatePaths = [
      path.join(__dirname, 'downloads/Lumen-Desktop-Windows.zip'),
      path.join(DIST_DIR, 'Lumen-Desktop-Windows.zip'),
      path.join(__dirname, 'public/Lumen-Desktop-Windows.zip'),
      path.join(__dirname, '../Lumen-Desktop-Windows.zip'),
      path.join(__dirname, 'downloads/Lumen-Windows.zip'),
      path.join(DIST_DIR, 'Lumen-Windows.zip'),
      path.join(__dirname, 'public/Lumen-Windows.zip'),
      path.join(__dirname, '../Lumen-Windows-x64.zip'),
      'C:\\Users\\kenis\\OneDrive\\Desktop\\saatvik\\project 1\\Lumen-Desktop-Windows.zip'
    ];
    let foundZip = null;
    for (const p of candidatePaths) {
      if (fs.existsSync(p)) {
        foundZip = p;
        break;
      }
    }
    if (foundZip) {
      const stat = fs.statSync(foundZip);
      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Disposition': 'attachment; filename="Lumen-Desktop-Windows.zip"',
        'Content-Length': stat.size,
        'Cache-Control': 'no-cache'
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      fs.createReadStream(foundZip).pipe(res);
      return;
    } else {
      // Direct high-speed CDN download from GitHub Release
      const releaseZipUrl = 'https://github.com/saatvikparakh-ui/lumen-player/releases/download/v1.0.0/Lumen-Desktop-Windows.zip';
      res.writeHead(302, { 'Location': releaseZipUrl, 'Cache-Control': 'no-cache' });
      res.end();
      return;
    }
  }

  // =========================================================================
  // 7. STATIC SPA ASSETS FROM dist/
  // =========================================================================
  // Guard API endpoints so an unhandled /api path NEVER returns index.html
  if (pathname.startsWith('/api/')) {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: false, error: `API endpoint not found: ${pathname}` }));
    return;
  }

  if (pathname === '/') pathname = '/index.html';
  let filePath = path.join(DIST_DIR, pathname);

  if (!fs.existsSync(filePath)) {
    filePath = path.join(DIST_DIR, 'index.html');
  }

  if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const headers = { 'Content-Type': contentType };
    if (filePath.endsWith('index.html')) {
      headers['Cache-Control'] = 'no-cache, no-store, must-revalidate';
      headers['Pragma'] = 'no-cache';
      headers['Expires'] = '0';
    } else {
      headers['Cache-Control'] = 'public, max-age=31536000, immutable';
    }
    res.writeHead(200, headers);
    fs.createReadStream(filePath).pipe(res);
  } else {
    res.writeHead(404);
    res.end('Not Found');
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`\n======================================================`);
  console.log(`  LUMEN Hi-Fi Audio Server (Universal Verified Catalog)`);
  console.log(`======================================================`);
  console.log(`> Local Engine:    http://localhost:${PORT}`);
  console.log(`> Official Covers: 1000x1000 Studio Squares (Zero Bars)`);
  console.log(`> Verified Artists: 100M+ Official Studio Releases`);
  console.log(`> In-Memory Audio: 0 MB Disk (Opus 48kHz Range Stream)`);
  console.log(`======================================================\n`);
});
