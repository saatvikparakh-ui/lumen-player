import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildArtistDeckForProfile,
  buildRegionProfile,
  RegionService
} from '../src/services/regionService.ts';
import {
  LumenArtworkManager,
  applyResponsiveArtworkSize,
  computeCrispArtworkTier,
  normalizeAlbumCacheKey
} from '../src/services/network/artworkManager.ts';

test('Region profile configures Native + National + English lanes accurately for India states and global markets', () => {
  const tn = buildRegionProfile('IN', 'TN', 'geo-api');
  assert.equal(tn.countryCode, 'IN');
  assert.equal(tn.nativeLanguage, 'Tamil');
  assert.equal(tn.nationalLanguage, 'Hindi');
  const tnDeck = buildArtistDeckForProfile(tn);
  assert.ok(tnDeck.nativeArtists.some((a) => a.name === 'Anirudh Ravichander'));
  assert.ok(tnDeck.nationalArtists.some((a) => a.name === 'Arijit Singh'));
  assert.ok(tnDeck.englishArtists.some((a) => a.name === 'The Weeknd'));

  const pb = buildRegionProfile('IN', 'PB', 'geo-api');
  assert.equal(pb.nativeLanguage, 'Punjabi');
  const pbDeck = buildArtistDeckForProfile(pb);
  assert.ok(pbDeck.nativeArtists.some((a) => a.name === 'Diljit Dosanjh'));

  const jp = buildRegionProfile('JP', null, 'locale');
  assert.equal(jp.nationalLanguage, 'Japanese');
  const jpDeck = buildArtistDeckForProfile(jp);
  assert.ok(jpDeck.nativeArtists.some((a) => a.name === 'YOASOBI'));
  assert.ok(jpDeck.englishArtists.some((a) => a.name === 'Daft Punk'));

  const seeds = RegionService.getRegionalSeedArtists(tn);
  assert.ok(seeds.length >= 3, 'regional cold-start seeds balance native, national, and english');
});

test('Zero-extra-data crisp artwork upgrades to WebP, keeps hero sharp, and reuses cached album art', () => {
  LumenArtworkManager.clearMemoryCache();

  // 1. iTunes 600px converts to WebP (~36 KB vs ~110 KB JPG)
  const raw = 'https://is1-ssl.mzstatic.com/image/thumb/Music126/v4/test/886443969834.jpg/100x100bb.jpg';
  const hero = applyResponsiveArtworkSize(raw, 600, { preferWebp: true, upgradeSaavnSmall: true });
  assert.equal(hero, 'https://is1-ssl.mzstatic.com/image/thumb/Music126/v4/test/886443969834.jpg/600x600bb.webp');

  // 2. Hero cover keeps high crisp tier regardless of thumbnail CSS shortcuts
  assert.equal(computeCrispArtworkTier({ requestedSize: 800, isHero: true }), 600);
  // Small thumbnail standardizes to 360px bucket instead of blurry 150px
  assert.equal(computeCrispArtworkTier({ requestedSize: 150, className: 'w-11 h-11' }), 360);

  // 3. JioSaavn avoids blurry 150x150 when upgradeSaavnSmall is active
  const saavnThumb = 'https://c.saavncdn.com/123/test_150x150.jpg';
  assert.equal(
    applyResponsiveArtworkSize(saavnThumb, 360, { upgradeSaavnSmall: true }),
    'https://c.saavncdn.com/123/test_500x500.jpg'
  );

  // 4. Upward cache reuse: once 600px album art is remembered, small MiniPlayer/Queue widgets reuse it (0 new bytes)
  const albumKey = normalizeAlbumCacheKey('The Weeknd', 'Starboy', 'Die For You');
  LumenArtworkManager.rememberArtwork(`${albumKey}::600`, hero!, 600, {
    artist: 'The Weeknd',
    album: 'Starboy',
    title: 'Die For You'
  });

  const miniResolved = LumenArtworkManager.resolveCrispArtworkUrl(raw, {
    requestedSize: 150,
    className: 'w-11 h-11',
    artist: 'The Weeknd',
    album: 'Starboy',
    title: 'Die For You'
  });
  assert.equal(miniResolved.url, hero, 'small widget reuses already-cached 600px WebP without extra request');
});
