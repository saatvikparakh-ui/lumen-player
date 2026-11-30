import assert from 'node:assert/strict';
import test from 'node:test';
import { parseAiPlaylistPrompt, sequenceAiTracks } from '../src/services/aiPlaylistLogic.ts';
import type { Track } from '../src/types/music.ts';

function makeTrack(idx: number, artist: string, duration = 220): Track {
  return {
    id: `t_${idx}`,
    path: '',
    filename: '',
    title: `Song ${idx}`,
    artist,
    album: 'Test Album',
    duration,
    hasArtwork: true,
    streamUrl: `/api/stream?id=${idx}`,
    addedAt: idx
  };
}

test('parseAiPlaylistPrompt extracts duration, vibe title, and diverse search queries', () => {
  const parsed = parseAiPlaylistPrompt('40-minute night-driving playlist with psychedelic rock');
  assert.equal(parsed.targetDurationSeconds, 2400);
  assert.equal(parsed.title, 'Midnight Psychedelic Drive');
  assert.ok(parsed.searchQueries.length >= 2);
  assert.ok(parsed.searchQueries.some((q) => q.toLowerCase().includes('psychedelic')));
});

test('parseAiPlaylistPrompt supports explicit artist seeds cleanly', () => {
  const parsed = parseAiPlaylistPrompt('Chill late-night study session like Tame Impala');
  assert.equal(parsed.targetDurationSeconds, 2400);
  assert.ok(parsed.searchQueries.some((q) => q.toLowerCase().includes('tame impala')));
});

test('sequenceAiTracks deduplicates and fills target duration with artist variety', () => {
  const candidates: Track[] = [
    makeTrack(1, 'Tame Impala', 240),
    makeTrack(1, 'Tame Impala', 240), // duplicate
    makeTrack(2, 'Tame Impala', 240),
    makeTrack(3, 'Tame Impala', 240),
    makeTrack(4, 'Pink Floyd', 300),
    makeTrack(5, 'Khruangbin', 230),
    makeTrack(6, 'Pond', 220),
    makeTrack(7, 'Unknown Mortal Orchestra', 210),
    makeTrack(8, 'MGMT', 250),
    makeTrack(9, 'Temples', 240),
    makeTrack(10, 'King Gizzard', 260),
    makeTrack(11, 'Beach House', 270)
  ];

  const res = sequenceAiTracks(candidates, 2400);
  assert.ok(res.tracks.length >= 8);
  // First two tracks shouldn't repeat the same artist when alternatives exist
  assert.notEqual(res.tracks[0].artist, res.tracks[1].artist);
  // Deduplication removes exact duplicate Track 1
  const ids = res.tracks.map((t) => `${t.artist}::${t.title}`);
  assert.equal(new Set(ids).size, res.tracks.length);
});
