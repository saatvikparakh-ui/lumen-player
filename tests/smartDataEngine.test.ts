import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_SMART_DATA_PREFS,
  LumenStreamingQualityManager,
  selectStreamingQualityPolicy,
  type LumenNetworkState
} from '../src/services/network/streamingQualityManager.ts';
import {
  computeResponsiveArtworkSize,
  applyResponsiveArtworkSize
} from '../src/services/network/artworkManager.ts';
import { LumenDataUsageMonitor } from '../src/services/network/dataUsageMonitor.ts';

const WIFI_NET: LumenNetworkState = {
  type: 'wifi',
  isMetered: false,
  androidDataSaver: false,
  downlinkMbps: 50,
  effectiveType: '4g'
};

const CELLULAR_NET: LumenNetworkState = {
  type: 'cellular',
  isMetered: true,
  androidDataSaver: false,
  downlinkMbps: 8,
  effectiveType: '4g'
};

test('selectStreamingQualityPolicy picks 320 kbps on unmetered Wi-Fi with Very High', () => {
  const decision = selectStreamingQualityPolicy({
    prefs: { ...DEFAULT_SMART_DATA_PREFS, wifiQuality: 'very_high' },
    network: WIFI_NET,
    recentRebuffers: 0
  });
  assert.equal(decision.resolvedTier, 'high');
  assert.equal(decision.targetBitrateKbps, 320);
  assert.equal(decision.allowSpeculativePreload, true);
  assert.equal(decision.artworkMaxPx, 600);
});

test('selectStreamingQualityPolicy picks 96 kbps and pauses preload on cellular Automatic', () => {
  const decision = selectStreamingQualityPolicy({
    prefs: { ...DEFAULT_SMART_DATA_PREFS, cellularQuality: 'automatic' },
    network: CELLULAR_NET,
    recentRebuffers: 0
  });
  assert.equal(decision.resolvedTier, 'low');
  assert.equal(decision.targetBitrateKbps, 96);
  assert.equal(decision.allowSpeculativePreload, false);
  assert.equal(decision.artworkMaxPx, 400);
});

test('Android System Data Saver overrides Wi-Fi Very High and caps artwork at 250px', () => {
  const decision = selectStreamingQualityPolicy({
    prefs: { ...DEFAULT_SMART_DATA_PREFS, wifiQuality: 'very_high' },
    network: { ...WIFI_NET, androidDataSaver: true },
    recentRebuffers: 0
  });
  assert.equal(decision.requestedProfile, 'data_saver');
  assert.equal(decision.resolvedTier, 'low');
  assert.equal(decision.targetBitrateKbps, 96);
  assert.equal(decision.artworkMaxPx, 250);
  assert.equal(decision.allowSpeculativePreload, false);
  assert.equal(decision.allowBackgroundSocialPolling, false);
});

test('Automatic mode applies 15s hysteresis unless emergency rebuffering occurs', () => {
  const held = selectStreamingQualityPolicy({
    prefs: { ...DEFAULT_SMART_DATA_PREFS, cellularQuality: 'automatic' },
    network: CELLULAR_NET,
    recentRebuffers: 0,
    previousTier: 'high',
    msSinceLastChange: 4000
  });
  assert.equal(held.resolvedTier, 'high');
  assert.equal(held.targetBitrateKbps, 320);

  const emergencyDrop = selectStreamingQualityPolicy({
    prefs: { ...DEFAULT_SMART_DATA_PREFS, cellularQuality: 'automatic' },
    network: CELLULAR_NET,
    recentRebuffers: 2,
    previousTier: 'high',
    msSinceLastChange: 4000
  });
  assert.equal(emergencyDrop.resolvedTier, 'low');
  assert.equal(emergencyDrop.targetBitrateKbps, 96);
});

test('computeResponsiveArtworkSize & applyResponsiveArtworkSize downsize thumbnails and CDN URLs', () => {
  assert.equal(computeResponsiveArtworkSize(600, 'w-10 h-10 rounded-lg', 600), 150);
  assert.equal(computeResponsiveArtworkSize(600, 'w-full h-full', 250), 250);

  const itunesUrl = 'https://is1-ssl.mzstatic.com/image/thumb/Music/600x600bb.jpg';
  assert.equal(
    applyResponsiveArtworkSize(itunesUrl, 150),
    'https://is1-ssl.mzstatic.com/image/thumb/Music/150x150bb.jpg'
  );

  const saavnUrl = 'https://c.saavncdn.com/123/cover_500x500.jpg';
  assert.equal(
    applyResponsiveArtworkSize(saavnUrl, 150),
    'https://c.saavncdn.com/123/cover_150x150.jpg'
  );
});

test('LumenDataUsageMonitor records transfers, cache hits, OS stats, and resets cleanly', () => {
  LumenDataUsageMonitor.resetSessionCounters();
  LumenDataUsageMonitor.setStreamBitrateKbps(96);
  LumenDataUsageMonitor.recordTransfer('catalog', 4096, 'Search: Starboy', false);
  LumenDataUsageMonitor.recordCacheHit('catalog', 'Search: Starboy');
  LumenDataUsageMonitor.recordDuplicateAvoided('artwork', 'Cover 150px');
  LumenDataUsageMonitor.setOsTrafficStats(123456, 7890);

  const snap = LumenDataUsageMonitor.getSnapshot();
  assert.equal(snap.catalogBytes, 4096);
  assert.equal(snap.cacheHits, 2);
  assert.equal(snap.duplicateRequestsAvoided, 1);
  assert.equal(snap.osUidRxBytes, 123456);
  assert.equal(snap.osUidTxBytes, 7890);
  assert.equal(snap.estimatedMbPerHour, 42.2);

  LumenDataUsageMonitor.resetSessionCounters();
  const afterReset = LumenDataUsageMonitor.getSnapshot();
  assert.equal(afterReset.totalObservedBytes, 0);
  assert.equal(afterReset.requestCount, 0);
});

test('LumenStreamingQualityManager.getDecision() is pure and never emits during render (prevents React #301)', () => {
  let emissions = 0;
  const unsub = LumenDataUsageMonitor.subscribe(() => {
    emissions++;
  });
  // Initial subscribe callback fires once
  assert.equal(emissions, 1);

  // Repeated getDecision() calls during render must NEVER emit
  LumenStreamingQualityManager.getDecision();
  LumenStreamingQualityManager.getDecision();
  LumenStreamingQualityManager.getDecision();
  assert.equal(emissions, 1);
  unsub();
});
