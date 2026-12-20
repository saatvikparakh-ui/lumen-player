import assert from 'node:assert/strict';
import {
  aggregateListeningEvents,
  deduplicateListeningEvents,
  formatListeningMinutes,
  RawListeningEvent
} from '../src/services/listeningStatsLogic';

// 1. Minutes-only formatting (NEVER hours)
assert.equal(formatListeningMinutes(0), '0 min');
assert.equal(formatListeningMinutes(29), '<1 min');
assert.equal(formatListeningMinutes(60), '1 min');
assert.equal(formatListeningMinutes(3600), '60 min');
assert.equal(formatListeningMinutes(74700), '1,245 min');

// 2. Deduplication by sessionId (mid-song flush + final finish)
const now = Date.parse('2026-12-20T18:00:00Z');
const sessionEvents: RawListeningEvent[] = [
  {
    id: 'sess_abc',
    sessionId: 'sess_abc',
    trackId: 't1',
    title: 'Starboy',
    artist: 'The Weeknd',
    album: 'Starboy',
    genre: 'Pop',
    eventType: 'skipped',
    listenDurationSec: 25,
    totalDurationSec: 230,
    timestamp: now - 200000
  },
  {
    id: 'sess_abc',
    sessionId: 'sess_abc',
    trackId: 't1',
    title: 'Starboy',
    artist: 'The Weeknd',
    album: 'Starboy',
    genre: 'Pop',
    eventType: 'complete',
    listenDurationSec: 230,
    totalDurationSec: 230,
    timestamp: now
  }
];

const deduped = deduplicateListeningEvents(sessionEvents);
assert.equal(deduped.length, 1, 'Mid-song flush + completion must collapse into 1 event');
assert.equal(deduped[0].listenDurationSec, 230);
assert.equal(deduped[0].eventType, 'complete');

// 3. Legacy double-write collapse (TasteEngine + RatingAndStats within 15s)
const legacyDupes: RawListeningEvent[] = [
  { id: 'ev_1', trackId: 't2', title: 'Blinding Lights', artist: 'The Weeknd', eventType: 'complete', listenDurationSec: 200, totalDurationSec: 200, timestamp: now - 2000 },
  { id: 'ev_2', trackId: 't2', title: 'Blinding Lights', artist: 'The Weeknd', eventType: 'complete', listenDurationSec: 200, totalDurationSec: 200, timestamp: now }
];
assert.equal(deduplicateListeningEvents(legacyDupes).length, 1, 'Legacy double-logged completes must collapse');

// 4. Aggregation: pure minutes, no fake 30s on 0s skip, streak, top artists/albums/genres
const mixedEvents: RawListeningEvent[] = [
  ...deduped,
  { id: 'ev_skip0', sessionId: 's_skip0', trackId: 't3', title: 'Skip', artist: 'Nobody', eventType: 'skipped', listenDurationSec: 0, totalDurationSec: 180, timestamp: now },
  { id: 'ev_start', sessionId: 's_start', trackId: 't3', title: 'Skip', artist: 'Nobody', eventType: 'start', listenDurationSec: 0, totalDurationSec: 180, timestamp: now },
  { id: 'ev_prevday', sessionId: 's_prev', trackId: 't1', title: 'Starboy', artist: 'The Weeknd', album: 'Starboy', genre: 'Pop', eventType: 'complete', listenDurationSec: 230, totalDurationSec: 230, timestamp: now - 86400000 },
  { id: 'ev_old', sessionId: 's_old', trackId: 't9', title: 'Old Song', artist: 'Classic', eventType: 'complete', listenDurationSec: 3600, totalDurationSec: 3600, timestamp: now - 40 * 86400000 }
];

const stats30 = aggregateListeningEvents({ events: mixedEvents, window: '30d', nowMs: now });
assert.equal(stats30.summary.total_plays, 2, 'Only 2 real plays in 30d');
assert.equal(stats30.summary.total_listening_duration_seconds, 460);
assert.equal(stats30.summary.total_listening_duration_formatted, '8 min');
assert.equal(stats30.summary.current_streak_days, 2);
assert.equal(stats30.top_artists[0].artist, 'The Weeknd');
assert.equal(stats30.top_albums[0].album, 'Starboy');
assert.equal(stats30.top_genres[0].genre, 'Pop');
assert.equal(stats30.summary.repeat_score_percent, 50);

const statsAll = aggregateListeningEvents({ events: mixedEvents, window: 'all', nowMs: now });
assert.equal(statsAll.summary.total_plays, 3);
assert.equal(statsAll.summary.total_listening_duration_formatted, '68 min');

console.log('ALL_LISTENING_STATS_TESTS_PASSED');
