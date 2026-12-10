import {
  COUNTRY_REGION_CONFIGS,
  GLOBAL_ENGLISH_ARTISTS,
  REGIONAL_RELATED_ARTISTS,
  type RegionalArtistEntry,
  type SubRegionOption
} from '../data/regionalArtists.ts';
import { ApiClient } from './apiClient.ts';
import { PreferenceService } from './preferenceService.ts';

export interface RegionProfile {
  countryCode: string;
  countryName: string;
  subRegionId: string | null;
  subRegionLabel: string | null;
  nativeLanguage: string;
  nationalLanguage: string;
  isEnglishPrimary: boolean;
  detectedSource: 'saved' | 'geo-api' | 'locale' | 'default';
}

export interface RegionalArtistDeck {
  profile: RegionProfile;
  nativeArtists: RegionalArtistEntry[];
  nationalArtists: RegionalArtistEntry[];
  englishArtists: RegionalArtistEntry[];
  allArtists: RegionalArtistEntry[];
}

const REGION_STORAGE_KEY = 'lumen_region_profile_v1';
const REGION_CHARTS_CACHE_PREFIX = 'lumen_region_charts_v1_';

const TIMEZONE_TO_COUNTRY: Record<string, string> = {
  'Asia/Kolkata': 'IN',
  'Asia/Calcutta': 'IN',
  'America/New_York': 'US',
  'America/Chicago': 'US',
  'America/Denver': 'US',
  'America/Los_Angeles': 'US',
  'America/Phoenix': 'US',
  'Europe/London': 'GB',
  'America/Toronto': 'CA',
  'America/Vancouver': 'CA',
  'America/Montreal': 'CA',
  'Asia/Tokyo': 'JP',
  'Asia/Seoul': 'KR',
  'America/Sao_Paulo': 'BR',
  'Europe/Madrid': 'ES',
  'America/Mexico_City': 'MX',
  'Europe/Berlin': 'DE',
  'Europe/Paris': 'FR',
  'Africa/Lagos': 'NG',
  'Asia/Dubai': 'AE',
  'Australia/Sydney': 'AU',
  'Australia/Melbourne': 'AU'
};

const LANG_TO_IN_SUBREGION: Record<string, string> = {
  pa: 'in-pb',
  ta: 'in-ta',
  te: 'in-te',
  mr: 'in-mr',
  ml: 'in-ml',
  kn: 'in-kn',
  bn: 'in-bn',
  gu: 'in-gu',
  hi: 'in-hi'
};

function getDisplayCountryName(countryCode: string): string {
  const known = COUNTRY_REGION_CONFIGS[countryCode]?.countryName;
  if (known) return known;
  try {
    if (typeof Intl !== 'undefined' && (Intl as any).DisplayNames) {
      const dn = new (Intl as any).DisplayNames(['en'], { type: 'region' });
      return dn.of(countryCode) || countryCode;
    }
  } catch (_) {}
  return countryCode;
}

export function buildRegionProfile(
  countryCodeRaw: string,
  subRegionCodeOrId?: string | null,
  source: RegionProfile['detectedSource'] = 'locale'
): RegionProfile {
  const countryCode = (countryCodeRaw || 'IN').toUpperCase();
  const cfg = COUNTRY_REGION_CONFIGS[countryCode];

  if (!cfg) {
    return {
      countryCode,
      countryName: getDisplayCountryName(countryCode),
      subRegionId: null,
      subRegionLabel: null,
      nativeLanguage: 'Local',
      nationalLanguage: 'Local',
      isEnglishPrimary: false,
      detectedSource: source
    };
  }

  let sub: SubRegionOption | undefined;
  if (cfg.subRegions && cfg.subRegions.length > 0) {
    if (subRegionCodeOrId) {
      const needle = subRegionCodeOrId.toUpperCase();
      sub =
        cfg.subRegions.find((s) => s.id.toUpperCase() === needle) ||
        cfg.subRegions.find((s) => s.regionCodes?.some((rc) => rc.toUpperCase() === needle));
    }
    if (!sub && cfg.defaultSubRegionId) {
      sub = cfg.subRegions.find((s) => s.id === cfg.defaultSubRegionId) || cfg.subRegions[0];
    }
  }

  return {
    countryCode: cfg.countryCode,
    countryName: cfg.countryName,
    subRegionId: sub?.id || null,
    subRegionLabel: sub?.label || null,
    nativeLanguage: sub?.nativeLanguage || cfg.nationalLanguage,
    nationalLanguage: cfg.nationalLanguage,
    isEnglishPrimary: cfg.isEnglishPrimary,
    detectedSource: source
  };
}

export function detectLocaleFallback(): { countryCode: string; subRegionHint: string | null } {
  let countryCode = '';
  let subRegionHint: string | null = null;

  try {
    if (typeof navigator !== 'undefined') {
      const langs = Array.isArray(navigator.languages) && navigator.languages.length > 0
        ? navigator.languages
        : [navigator.language].filter(Boolean);

      for (const raw of langs) {
        const clean = String(raw || '').trim();
        const parts = clean.split(/[-_]/);
        const langPart = (parts[0] || '').toLowerCase();
        const regionPart = (parts[1] || '').toUpperCase();
        if (!subRegionHint && LANG_TO_IN_SUBREGION[langPart]) {
          subRegionHint = LANG_TO_IN_SUBREGION[langPart];
        }
        if (!countryCode && /^[A-Z]{2}$/.test(regionPart)) {
          countryCode = regionPart;
        }
      }
    }
  } catch (_) {}

  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz && TIMEZONE_TO_COUNTRY[tz]) {
      const tzCountry = TIMEZONE_TO_COUNTRY[tz];
      // Timezone strongly indicates physical region even if OS UI is en-US
      if (!countryCode || (countryCode === 'US' && tzCountry !== 'US')) {
        countryCode = tzCountry;
      }
    }
  } catch (_) {}

  if (!countryCode) {
    countryCode = 'IN';
  }

  if (countryCode === 'IN' && !subRegionHint) {
    subRegionHint = 'in-hi';
  }

  return { countryCode, subRegionHint };
}

export function buildArtistDeckForProfile(
  profile: RegionProfile,
  extraArtists: RegionalArtistEntry[] = []
): RegionalArtistDeck {
  const cfg = COUNTRY_REGION_CONFIGS[profile.countryCode];
  const sub = cfg?.subRegions?.find((s) => s.id === profile.subRegionId) || cfg?.subRegions?.[0];

  const dedupePush = (target: RegionalArtistEntry[], list: RegionalArtistEntry[], seen: Set<string>) => {
    for (const item of list) {
      const key = item.name.trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      target.push(item);
    }
  };

  const nativeSeen = new Set<string>();
  const nationalSeen = new Set<string>();
  const englishSeen = new Set<string>();

  const nativeArtists: RegionalArtistEntry[] = [];
  const nationalArtists: RegionalArtistEntry[] = [];
  const englishArtists: RegionalArtistEntry[] = [];

  if (sub?.nativeArtists) {
    dedupePush(nativeArtists, sub.nativeArtists, nativeSeen);
  }
  dedupePush(
    nativeArtists,
    extraArtists.filter((a) => a.lane === 'native'),
    nativeSeen
  );

  if (cfg?.nationalArtists) {
    dedupePush(nationalArtists, cfg.nationalArtists, nationalSeen);
  }
  dedupePush(
    nationalArtists,
    extraArtists.filter((a) => a.lane === 'national'),
    nationalSeen
  );

  dedupePush(
    englishArtists,
    cfg?.englishArtists || GLOBAL_ENGLISH_ARTISTS,
    englishSeen
  );

  // Build balanced interleaved All list: Native + National + English without duplicate names
  const allSeen = new Set<string>();
  const allArtists: RegionalArtistEntry[] = [];
  const maxLen = Math.max(nativeArtists.length, nationalArtists.length, englishArtists.length);
  for (let i = 0; i < maxLen; i++) {
    for (const pool of [nativeArtists, nationalArtists, englishArtists]) {
      const candidate = pool[i];
      if (!candidate) continue;
      const key = candidate.name.trim().toLowerCase();
      if (allSeen.has(key)) continue;
      allSeen.add(key);
      allArtists.push(candidate);
    }
  }

  return {
    profile,
    nativeArtists,
    nationalArtists,
    englishArtists,
    allArtists
  };
}

export class RegionService {
  static getSupportedCountries(): Array<{ code: string; name: string; subRegions: SubRegionOption[] }> {
    return Object.values(COUNTRY_REGION_CONFIGS).map((c) => ({
      code: c.countryCode,
      name: c.countryName,
      subRegions: c.subRegions || []
    }));
  }

  static getSavedProfile(): RegionProfile | null {
    try {
      const prefs = PreferenceService.getPreferences();
      if (prefs?.regionProfile?.countryCode) {
        return {
          countryCode: prefs.regionProfile.countryCode,
          countryName: prefs.regionProfile.countryName,
          subRegionId: prefs.regionProfile.subRegionId ?? null,
          subRegionLabel: prefs.regionProfile.subRegionLabel ?? null,
          nativeLanguage: prefs.regionProfile.nativeLanguage,
          nationalLanguage: prefs.regionProfile.nationalLanguage,
          isEnglishPrimary: Boolean(prefs.regionProfile.isEnglishPrimary),
          detectedSource: 'saved'
        };
      }
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(REGION_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed?.countryCode) return { ...parsed, detectedSource: 'saved' };
        }
      }
    } catch (_) {}
    return null;
  }

  static saveProfile(profile: RegionProfile): void {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(REGION_STORAGE_KEY, JSON.stringify(profile));
        localStorage.setItem('lumen_itunes_country', profile.countryCode);
      }
      const prefs = PreferenceService.getPreferences();
      PreferenceService.savePreferences({
        ...prefs,
        regionProfile: {
          countryCode: profile.countryCode,
          countryName: profile.countryName,
          subRegionId: profile.subRegionId,
          subRegionLabel: profile.subRegionLabel,
          nativeLanguage: profile.nativeLanguage,
          nationalLanguage: profile.nationalLanguage,
          isEnglishPrimary: profile.isEnglishPrimary
        }
      });
    } catch (_) {}
  }

  /**
   * Resolves fast synchronous profile from saved preference or OS/timezone locale.
   */
  static getInstantProfile(): RegionProfile {
    const saved = this.getSavedProfile();
    if (saved) return saved;
    const { countryCode, subRegionHint } = detectLocaleFallback();
    return buildRegionProfile(countryCode, subRegionHint, 'locale');
  }

  /**
   * Zero-permission geo enrichment: probes Lumen backend headers first, then fast lightweight
   * country endpoint once (cached in localStorage for 7 days).
   */
  static async detectRegionAsync(): Promise<RegionProfile> {
    const saved = this.getSavedProfile();
    if (saved) return saved;

    const localeFallback = detectLocaleFallback();

    // 1. Check Lumen backend /api/region/detect
    try {
      const geo = await ApiClient.get<{
        countryCode?: string;
        regionCode?: string;
      }>('/api/region/detect', { timeoutMs: 2200 });

      if (geo?.countryCode && /^[A-Z]{2}$/i.test(geo.countryCode)) {
        const profile = buildRegionProfile(
          geo.countryCode,
          geo.regionCode || localeFallback.subRegionHint,
          'geo-api'
        );
        try { localStorage.setItem('lumen_itunes_country', profile.countryCode); } catch (_) {}
        return profile;
      }
    } catch (_) {}

    // 2. Fallback to lightweight edge-friendly IP country API (returns only 2-letter country)
    try {
      const res = await fetch('https://api.country.is/', { signal: AbortSignal.timeout(2200) });
      if (res.ok) {
        const data = await res.json();
        if (data?.country && /^[A-Z]{2}$/i.test(data.country)) {
          const profile = buildRegionProfile(
            data.country,
            localeFallback.subRegionHint,
            'geo-api'
          );
          try { localStorage.setItem('lumen_itunes_country', profile.countryCode); } catch (_) {}
          return profile;
        }
      }
    } catch (_) {}

    const fallback = buildRegionProfile(localeFallback.countryCode, localeFallback.subRegionHint, 'locale');
    try { localStorage.setItem('lumen_itunes_country', fallback.countryCode); } catch (_) {}
    return fallback;
  }

  /**
   * Fetches live regional chart artists (1 compact request, cached 24h) for countries
   * without full local packs or to keep local top lists fresh.
   */
  static async fetchLiveRegionalArtists(countryCode: string, nativeLang: string): Promise<RegionalArtistEntry[]> {
    const cc = (countryCode || 'IN').toUpperCase();
    const cacheKey = `${REGION_CHARTS_CACHE_PREFIX}${cc}`;
    try {
      const cachedRaw = sessionStorage.getItem(cacheKey);
      if (cachedRaw) {
        const cached = JSON.parse(cachedRaw);
        if (Array.isArray(cached)) return cached;
      }
    } catch (_) {}

    const out: RegionalArtistEntry[] = [];
    const seen = new Set<string>();

    // Query Apple iTunes storefront search for top hits in that country
    try {
      const term = encodeURIComponent(cc === 'IN' ? 'top hindi' : 'top hits');
      const res = await fetch(
        `https://itunes.apple.com/search?term=${term}&country=${cc}&entity=song&limit=18`,
        { signal: AbortSignal.timeout(3500) }
      );
      if (res.ok) {
        const data = await res.json();
        for (const item of data?.results || []) {
          const name = String(item.artistName || '').split(/[,&]|feat\.?/i)[0].trim();
          const key = name.toLowerCase();
          if (!name || seen.has(key) || /various artists/i.test(name)) continue;
          seen.add(key);
          const art = item.artworkUrl100
            ? String(item.artworkUrl100).replace(/\/\d+x\d+bb\.(jpg|png|webp)/i, '/360x360bb.webp')
            : null;
          out.push({
            name,
            genre: item.primaryGenreName || 'Regional Hit',
            lane: COUNTRY_REGION_CONFIGS[cc]?.isEnglishPrimary ? 'national' : 'national',
            languageLabel: nativeLang || cc,
            avatarUrl: art
          });
          if (out.length >= 8) break;
        }
      }
    } catch (_) {}

    if (out.length > 0) {
      try { sessionStorage.setItem(cacheKey, JSON.stringify(out)); } catch (_) {}
    }
    return out;
  }

  static getRelatedArtists(artistName: string, excludeLower: Set<string>): RegionalArtistEntry[] {
    const exact = REGIONAL_RELATED_ARTISTS[artistName];
    if (!exact) return [];
    return exact.filter((item) => !excludeLower.has(item.name.toLowerCase()));
  }

  /**
   * Returns cold-start seed artists balancing Native + National + English for TasteEngineService.
   */
  static getRegionalSeedArtists(profile?: RegionProfile | null): string[] {
    const active = profile || this.getInstantProfile();
    const deck = buildArtistDeckForProfile(active);
    const seeds: string[] = [];
    if (deck.nativeArtists[0]) seeds.push(deck.nativeArtists[0].name);
    if (deck.nationalArtists[0]) seeds.push(deck.nationalArtists[0].name);
    if (deck.englishArtists[0]) seeds.push(deck.englishArtists[0].name);
    if (deck.nativeArtists[1]) seeds.push(deck.nativeArtists[1].name);
    if (deck.nationalArtists[1]) seeds.push(deck.nationalArtists[1].name);
    if (deck.englishArtists[1]) seeds.push(deck.englishArtists[1].name);
    return Array.from(new Set(seeds));
  }
}
