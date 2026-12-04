import test from 'node:test';
import assert from 'node:assert/strict';

import type { Track } from '../src/types/music.ts';
import type { TrackAnalysis } from '../src/services/automix/autoMixTypes.ts';
import {
  detectTrackCapabilities,
  planBuildToCueTransition
} from '../src/services/mixstudio/buildToCuePlanner.ts';
import { MixProjectStore } from '../src/services/mixstudio/mixProjectStore.ts';
import { MY_MIXES_PLAYLIST_ID } from '../src/services/mixstudio/mixStudioTypes.ts';

const TRACK_A: Track = {
  id: 'trk_a',
  path: 'stream://saavn/a',
  filename: 'a.mp4',
  title: 'Starboy',
  artist: 'The Weeknd',
  album: 'Starboy',
  duration: 230,
  artworkUrl: 'https://example.com/a.jpg',
  hasArtwork: true,
  streamUrl: 'https://cdn.example.com/a_320.mp4',
  addedAt: 1700000000000
};

const TRACK_B: Track = {
  id: 'trk_b',
  path: 'stream://saavn/b',
  filename: 'b.mp4',
  title: 'Blinding Lights',
  artist: 'The Weeknd',
  album: 'After Hours',
  duration: 200,
  artworkUrl: 'https://example.com/b.jpg',
  hasArtwork: true,
  streamUrl: 'https://cdn.example.com/b_320.mp4',
  addedAt: 1700000001000
};

const LOCAL_TRACK: Track = {
  ...TRACK_A,
  id: 'trk_local',
  path: 'local://music/demo.wav',
  streamUrl: 'http://127.0.0.1:3847/audio/demo.wav'
};

const ANALYSIS_120: TrackAnalysis = {
  trackId: 'trk_b',
  analysisVersion: 2,
  durationSec: 200,
  bpm: 120,
  tempoConfidence: 0.9,
  tempoStability: 0.95,
  meter: '4/4',
  beats: Array.from({ length: 240 }, (_, i) => i * 0.5),
  downbeats: Array.from({ length: 60 }, (_, i) => i * 2.0),
  phrases: [],
  sections: [],
  vocalRegions: [],
  key: { root: 9, name: 'A minor', mode: 'minor', camelot: '8A', confidence: 0.85 },
  vocalRatioIntro: 0.2,
  vocalRatioOutro: 0.2,
  loudnessLufs: -12,
  peakLinear: 0.9,
  loudnessProfile: [-12, -12, -12],
  energyProfile: [0.5, 0.7, 0.9],
  spectralCentroidAvg: 1800,
  bassRatioAvg: 0.35,
  midRatioAvg: 0.4,
  highRatioAvg: 0.25,
  introEndSec: 16,
  outroStartSec: 170,
  silenceStartSec: 0,
  silenceEndSec: 199,
  energyIntro: 0.5,
  energyOutro: 0.5,
  candidateExitPoints: [],
  candidateEntryPoints: [],
  capability: 'full_pcm',
  analyzedAt: Date.now()
};

test('planBuildToCueTransition computes exact 4-bar natural buildup before landing cue at 120 BPM', () => {
  const plan = planBuildToCueTransition({
    deckA: TRACK_A,
    deckB: TRACK_B,
    analysisA: { ...ANALYSIS_120, trackId: 'trk_a', bpm: 120 },
    analysisB: ANALYSIS_120,
    requestedLandingCueSec: 80.1,
    buildupPreset: 'medium', // 4 bars @ 120 BPM = 8.0s
    cueSnapMode: 'downbeat',
    style: 'intelligent',
    mode: 'simple'
  });

  // 80.1 snaps cleanly to nearest downbeat 80.0 (within tolerance)
  assert.equal(plan.resolvedLandingCueSec, 80.0);
  assert.equal(plan.buildupBars, 4);
  assert.equal(plan.buildupDurationSec, 8.0);
  assert.equal(plan.buildupStartSec, 72.0);
  assert.equal(plan.useLoopExtension, false);
  assert.equal(plan.strategy, 'bass-swap');
  assert.equal(plan.tempoRatio, 1.0);
});

test('planBuildToCueTransition engages loop extension when landing cue is near track start in DJ mode', () => {
  const plan = planBuildToCueTransition({
    deckA: TRACK_A,
    deckB: TRACK_B,
    analysisA: { ...ANALYSIS_120, trackId: 'trk_a', bpm: 120 },
    analysisB: ANALYSIS_120,
    requestedLandingCueSec: 4.0,
    buildupPreset: 'long', // 8 bars = 16s > 4.0s
    cueSnapMode: 'exact',
    style: 'loop-extension',
    mode: 'dj',
    djControls: { loopEnabled: true, loopBars: 2 }
  });

  assert.equal(plan.useLoopExtension, true);
  assert.ok(plan.loopRegion);
  assert.equal(plan.loopRegion?.bars, 2);
});

test('detectTrackCapabilities enforces honest export eligibility (local allowed, streamed catalog blocked)', () => {
  const localCap = detectTrackCapabilities(LOCAL_TRACK);
  assert.equal(localCap.canExportAudio, true);
  assert.equal(localCap.exportBlockedReason, null);

  const streamCap = detectTrackCapabilities(TRACK_A);
  assert.equal(streamCap.canStream, true);
  assert.equal(streamCap.canExportAudio, false);
  assert.ok(streamCap.exportBlockedReason);
});

test('MixProjectStore encodes/decodes shareable Mix Recipes cleanly', () => {
  const encoded = MixProjectStore.encodeSharePayload({
    id: 'mix_1',
    formatVersion: 1,
    name: 'Starboy -> Blinding Lights Drop',
    createdAt: 1700000000000,
    updatedAt: 1700000000000,
    deckA: TRACK_A,
    deckB: TRACK_B,
    landingCueSec: 80,
    exitCueSec: 170,
    buildupPreset: 'medium',
    customBuildupBars: 4,
    cueSnapMode: 'downbeat',
    style: 'bass-swap',
    djControls: {
      crossfader: 0,
      syncEnabled: true,
      quantizeEnabled: true,
      assistedDj: true,
      tempoOffsetPct: 0,
      eqA: { lowDb: 0, midDb: 0, highDb: 0, filterValue: 0 },
      eqB: { lowDb: 0, midDb: 0, highDb: 0, filterValue: 0 },
      loopEnabled: false,
      loopBars: 4,
      fxEchoWet: 0,
      fxFilterSweep: true,
      hotCuesA: [],
      hotCuesB: []
    },
    lastPlan: null
  });

  const decoded = MixProjectStore.decodeSharePayload(encoded);
  assert.ok(decoded);
  assert.equal(decoded?.name, 'Starboy -> Blinding Lights Drop');
  assert.equal(decoded?.deckA.title, 'Starboy');
  assert.equal(decoded?.deckB.title, 'Blinding Lights');
  assert.equal(decoded?.landingCueSec, 80);
  assert.equal(decoded?.style, 'bass-swap');
  assert.equal(MY_MIXES_PLAYLIST_ID, 'lumen_my_mixes_playlist');
});
