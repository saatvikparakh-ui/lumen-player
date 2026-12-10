import React, { useState, useEffect, useMemo } from 'react';
import {
  Sparkles,
  Check,
  Search,
  X,
  Flame,
  Plus,
  Globe,
  ChevronDown,
  MapPin
} from 'lucide-react';
import { PreferenceService } from '../../services/preferenceService';
import { FirebaseAuthService } from '../../services/firebaseAuthService';
import { ArtistService } from '../../services/artistService';
import { StreamingService } from '../../services/streamingService';
import {
  RegionService,
  RegionProfile,
  buildArtistDeckForProfile,
  buildRegionProfile
} from '../../services/regionService';
import { RegionalArtistEntry } from '../../data/regionalArtists';
import { getCoverGradient, getInitials } from '../../utils/artwork';
import { applyResponsiveArtworkSize } from '../../services/network/artworkManager';

interface Props {
  isOpen: boolean;
  onComplete: () => void;
  dominantColor?: string;
  userName?: string;
}

type LaneFilter = 'all' | 'native' | 'national' | 'english';

export const TasteOnboardingModal: React.FC<Props> = ({
  isOpen,
  onComplete,
  dominantColor = '#63E8FF',
  userName
}) => {
  const [selectedArtists, setSelectedArtists] = useState<string[]>(() => {
    try {
      if (!PreferenceService.hasExplicitUserArtistSelection()) return [];
      const prefs = PreferenceService.getPreferences();
      return prefs.favoriteArtists || [];
    } catch (_) {
      return [];
    }
  });

  const [regionProfile, setRegionProfile] = useState<RegionProfile>(() => RegionService.getInstantProfile());
  const [liveRegionalExtras, setLiveRegionalExtras] = useState<RegionalArtistEntry[]>([]);
  const [laneFilter, setLaneFilter] = useState<LaneFilter>('all');
  const [isRegionPickerOpen, setIsRegionPickerOpen] = useState(false);

  const [searchInput, setSearchInput] = useState('');
  const [liveSearchResults, setLiveSearchResults] = useState<RegionalArtistEntry[]>([]);
  const [portraitCache, setPortraitCache] = useState<Record<string, string>>({});

  const supportedCountries = useMemo(() => RegionService.getSupportedCountries(), []);
  const activeCountrySubs = useMemo(() => {
    return supportedCountries.find((c) => c.code === regionProfile.countryCode)?.subRegions || [];
  }, [supportedCountries, regionProfile.countryCode]);

  // 1. Zero-permission background geo detection on modal open (when user hasn't explicitly chosen a region yet)
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    RegionService.detectRegionAsync()
      .then((detected) => {
        if (cancelled) return;
        setRegionProfile((prev) => {
          if (prev.detectedSource === 'saved') return prev;
          return detected;
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  // 2. Fetch live top regional hits once per country (compact cached call)
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    setLiveRegionalExtras([]);
    RegionService.fetchLiveRegionalArtists(regionProfile.countryCode, regionProfile.nationalLanguage)
      .then((extras) => {
        if (!cancelled && extras.length > 0) {
          setLiveRegionalExtras(extras);
          setPortraitCache((prev) => {
            const next = { ...prev };
            for (const item of extras) {
              if (item.avatarUrl && !next[item.name.toLowerCase()]) {
                next[item.name.toLowerCase()] = item.avatarUrl;
              }
            }
            return next;
          });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isOpen, regionProfile.countryCode, regionProfile.nationalLanguage]);

  const artistDeck = useMemo(
    () => buildArtistDeckForProfile(regionProfile, liveRegionalExtras),
    [regionProfile, liveRegionalExtras]
  );

  // 3. Lazy-hydrate portraits for visible regional cards in compact bursts (reuses cached results)
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    const candidates = artistDeck.allArtists.slice(0, 18);
    const missing = candidates.filter(
      (a) => !a.avatarUrl && !portraitCache[a.name.toLowerCase()]
    );
    if (missing.length === 0) return;

    const timer = setTimeout(async () => {
      for (const artist of missing.slice(0, 12)) {
        if (cancelled) break;
        try {
          const hits = await ArtistService.searchArtists(artist.name);
          const match = hits?.find((h) => h.avatarUrl);
          if (!cancelled && match?.avatarUrl) {
            const crisp =
              applyResponsiveArtworkSize(match.avatarUrl, 240, { preferWebp: true, upgradeSaavnSmall: true }) ||
              match.avatarUrl;
            setPortraitCache((prev) => ({
              ...prev,
              [artist.name.toLowerCase()]: crisp
            }));
          }
        } catch (_) {}
      }
    }, 120);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [isOpen, artistDeck]);

  // 4. Live artist search across active regional list + global API
  useEffect(() => {
    const q = searchInput.trim().toLowerCase();
    if (!q) {
      setLiveSearchResults([]);
      return;
    }

    const localFiltered = artistDeck.allArtists.filter(
      (a) => a.name.toLowerCase().includes(q) || a.genre.toLowerCase().includes(q)
    );
    const formatted = q
      .split(' ')
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(' ');

    const initialDiscovered: RegionalArtistEntry[] = [...localFiltered];
    if (!initialDiscovered.some((a) => a.name.toLowerCase() === q)) {
      initialDiscovered.unshift({
        name: formatted,
        genre: 'Custom Artist',
        lane: 'english',
        languageLabel: 'Custom',
        avatarUrl: null
      });
    }
    setLiveSearchResults(initialDiscovered);

    const timer = setTimeout(async () => {
      try {
        const [remoteArtists, remoteTracks] = await Promise.all([
          ArtistService.searchArtists(q).catch(() => []),
          StreamingService.searchVerifiedTracks(q).catch(() => [])
        ]);

        const names = new Set(initialDiscovered.map((a) => a.name.toLowerCase()));
        const combined = [...initialDiscovered];

        for (const ra of remoteArtists || []) {
          if (!names.has(ra.name.toLowerCase())) {
            combined.push({
              name: ra.name,
              genre: ra.genre || 'Verified Artist',
              lane: 'national',
              languageLabel: 'Verified',
              avatarUrl: ra.avatarUrl || null
            });
            names.add(ra.name.toLowerCase());
          }
        }

        for (const rt of remoteTracks || []) {
          if (rt.artist && !names.has(rt.artist.toLowerCase())) {
            combined.push({
              name: rt.artist,
              genre: `Artist of "${rt.title}"`,
              lane: 'national',
              languageLabel: 'Track Match',
              avatarUrl: rt.artworkUrl || null
            });
            names.add(rt.artist.toLowerCase());
          }
        }

        setLiveSearchResults(combined);
      } catch (_) {}
    }, 150);

    return () => clearTimeout(timer);
  }, [searchInput, artistDeck]);

  const displayedArtists = useMemo(() => {
    const q = searchInput.trim().toLowerCase();
    if (q) {
      const localFiltered = artistDeck.allArtists.filter(
        (a) => a.name.toLowerCase().includes(q) || a.genre.toLowerCase().includes(q)
      );
      const names = new Set(localFiltered.map((a) => a.name.toLowerCase()));
      const combined = [...localFiltered];
      for (const r of liveSearchResults) {
        if (!names.has(r.name.toLowerCase())) {
          combined.push(r);
          names.add(r.name.toLowerCase());
        }
      }
      return combined;
    }

    if (laneFilter === 'native') return artistDeck.nativeArtists;
    if (laneFilter === 'national') return artistDeck.nationalArtists;
    if (laneFilter === 'english') return artistDeck.englishArtists;
    return artistDeck.allArtists;
  }, [searchInput, liveSearchResults, laneFilter, artistDeck]);

  const dynamicSuggestedArtists = useMemo(() => {
    const suggestions: RegionalArtistEntry[] = [];
    const seen = new Set<string>(selectedArtists.map((a) => a.toLowerCase()));
    for (const artist of selectedArtists) {
      const related = RegionService.getRelatedArtists(artist, seen);
      for (const item of related) {
        if (!seen.has(item.name.toLowerCase())) {
          suggestions.push(item);
          seen.add(item.name.toLowerCase());
        }
      }
    }
    return suggestions.slice(0, 6);
  }, [selectedArtists]);

  if (!isOpen) return null;

  const hasSeparateNativeAndNational =
    artistDeck.nativeArtists.length > 0 &&
    regionProfile.nativeLanguage.toLowerCase() !== regionProfile.nationalLanguage.toLowerCase();

  const handleSelectCountry = (countryCode: string) => {
    const next = buildRegionProfile(countryCode, null, 'saved');
    setRegionProfile(next);
    setLaneFilter('all');
  };

  const handleSelectSubRegion = (subId: string) => {
    const next = buildRegionProfile(regionProfile.countryCode, subId, 'saved');
    setRegionProfile(next);
    setLaneFilter('all');
    setIsRegionPickerOpen(false);
  };

  const toggleArtist = (name: string) => {
    setSelectedArtists((prev) =>
      prev.includes(name) ? prev.filter((a) => a !== name) : [...prev, name]
    );
  };

  const handleAddCustomArtist = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const clean = searchInput.trim();
    if (clean) {
      const formatted = clean
        .split(' ')
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(' ');
      if (!selectedArtists.includes(formatted)) {
        setSelectedArtists((prev) => [...prev, formatted]);
      }
      setSearchInput('');
    }
  };

  const handleFinish = () => {
    const genrePool: string[] = [];
    for (const a of selectedArtists) {
      const found = artistDeck.allArtists.find((p) => p.name.toLowerCase() === a.toLowerCase());
      if (found) {
        found.genre
          .split('/')
          .map((g) => g.trim())
          .forEach((g) => genrePool.push(g));
      }
    }
    const derivedGenres = Array.from(new Set(genrePool)).slice(0, 5);

    // Save region profile + iTunes country + explicit user artist selections
    RegionService.saveProfile({ ...regionProfile, detectedSource: 'saved' });
    const currentPrefs = PreferenceService.getPreferences();
    PreferenceService.savePreferences(
      {
        ...currentPrefs,
        favoriteArtists: selectedArtists,
        favoriteGenres:
          derivedGenres.length > 0
            ? derivedGenres
            : ['Pop', 'Indie & Alternative', 'R&B / Soul']
      },
      true
    );

    const curUser = FirebaseAuthService.getCurrentUser();
    if (curUser) {
      FirebaseAuthService.setOnboardingComplete(curUser.uid, true);
    }

    onComplete();
  };

  const regionBadgeText =
    activeCountrySubs.length > 0 && hasSeparateNativeAndNational
      ? `${regionProfile.countryName} · ${regionProfile.nativeLanguage} / ${regionProfile.nationalLanguage} / English`
      : !regionProfile.isEnglishPrimary
        ? `${regionProfile.countryName} · ${regionProfile.nationalLanguage} / English`
        : `${regionProfile.countryName} · Top & Global`;

  return (
    <div className="fixed inset-0 z-50 bg-black/85 backdrop-blur-2xl flex items-center justify-center p-3 sm:p-6 select-none animate-fadeIn">
      <div
        className="w-full max-w-2xl max-h-[92vh] rounded-3xl bg-gradient-to-br from-white/[0.12] via-white/[0.04] to-black/90 border-t border-l border-white/40 border-r border-b border-black/60 backdrop-blur-3xl shadow-2xl p-5 sm:p-7 flex flex-col relative overflow-hidden"
        style={{
          boxShadow: `0 30px 80px rgba(0, 0, 0, 0.95), inset 0 1.5px 1.5px 0 rgba(255, 255, 255, 0.35), 0 0 40px -5px ${dominantColor}50`
        }}
      >
        <div
          className="pointer-events-none absolute w-96 h-96 -top-20 -right-20 rounded-full blur-[100px] opacity-25"
          style={{ backgroundColor: dominantColor }}
        />

        {/* Header + Interactive Region Switcher Pill */}
        <div className="mb-4 relative z-20">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <span className="px-2.5 py-0.5 rounded-full bg-lumen-cyan/15 border border-lumen-cyan/30 text-[10px] font-mono text-lumen-cyan uppercase tracking-widest font-bold">
              Region Taste Setup
            </span>

            <button
              type="button"
              onClick={() => setIsRegionPickerOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/10 hover:bg-white/15 border border-white/20 text-[11px] font-medium text-white transition-all cursor-pointer"
              title="Change your region & native language"
            >
              <MapPin className="w-3 h-3 text-lumen-cyan shrink-0" />
              <span className="truncate max-w-[240px]">{regionBadgeText}</span>
              <ChevronDown className={`w-3 h-3 text-white/60 transition-transform ${isRegionPickerOpen ? 'rotate-180' : ''}`} />
            </button>
          </div>

          {isRegionPickerOpen && (
            <div className="mb-3 p-3 rounded-2xl bg-black/80 border border-white/20 backdrop-blur-2xl space-y-2.5 animate-fadeIn">
              <div className="flex items-center justify-between text-[11px] font-mono text-white/70">
                <span className="flex items-center gap-1.5">
                  <Globe className="w-3.5 h-3.5 text-lumen-cyan" />
                  Select Country / Storefront
                </span>
                <button
                  type="button"
                  onClick={() => setIsRegionPickerOpen(false)}
                  className="text-white/50 hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {supportedCountries.map((c) => {
                  const active = c.code === regionProfile.countryCode;
                  return (
                    <button
                      key={c.code}
                      type="button"
                      onClick={() => handleSelectCountry(c.code)}
                      className={`px-2.5 py-1 rounded-full text-[11px] font-medium transition-all cursor-pointer ${
                        active
                          ? 'bg-lumen-cyan text-black font-bold'
                          : 'bg-white/5 hover:bg-white/15 text-white/80 border border-white/10'
                      }`}
                    >
                      {c.name}
                    </button>
                  );
                })}
              </div>

              {activeCountrySubs.length > 0 && (
                <div className="pt-2 border-t border-white/10 space-y-1.5">
                  <div className="text-[10px] font-mono text-white/55 uppercase tracking-wider">
                    Native / Regional Scene in {regionProfile.countryName}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {activeCountrySubs.map((sub) => {
                      const active = sub.id === regionProfile.subRegionId;
                      return (
                        <button
                          key={sub.id}
                          type="button"
                          onClick={() => handleSelectSubRegion(sub.id)}
                          className={`px-2.5 py-1 rounded-full text-[11px] font-medium transition-all cursor-pointer ${
                            active
                              ? 'bg-pink-500 text-white font-bold shadow-md'
                              : 'bg-white/5 hover:bg-white/15 text-white/80 border border-white/10'
                          }`}
                        >
                          {sub.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          <h2 className="text-xl sm:text-2xl font-black text-white tracking-tight">
            Pick your favorite artists
          </h2>
          <p className="text-xs text-white/60 mt-0.5">
            {`Welcome${userName ? `, ${userName}` : ''}! Configured for ${regionProfile.countryName} (${regionProfile.nativeLanguage}, ${regionProfile.nationalLanguage} & English).`}
          </p>
        </div>

        {/* Search + Language Lane Filter Tabs + Grid */}
        <div className="space-y-3 relative z-10 flex-1 overflow-hidden flex flex-col">
          <form onSubmit={handleAddCustomArtist} className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 text-white/40 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search any artist or song (Native, Hindi, English, Global)..."
                className="w-full pl-8 pr-8 py-2.5 bg-white/5 border border-white/15 rounded-xl text-xs text-white placeholder-white/40 focus:outline-none focus:border-lumen-cyan transition-colors"
                autoFocus
              />
              {searchInput && (
                <button
                  type="button"
                  onClick={() => setSearchInput('')}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-white/40 hover:text-white"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
            <button
              type="submit"
              disabled={!searchInput.trim()}
              className="px-4 py-2.5 rounded-xl bg-lumen-cyan hover:bg-lumen-cyan/80 text-black text-xs font-bold transition-all disabled:opacity-40 flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add</span>
            </button>
          </form>

          {/* Region Language Filter Tabs */}
          {!searchInput.trim() && (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setLaneFilter('all')}
                className={`px-3 py-1 rounded-full text-[11px] font-semibold transition-all cursor-pointer ${
                  laneFilter === 'all'
                    ? 'bg-white text-black shadow'
                    : 'bg-white/5 text-white/75 hover:bg-white/15 border border-white/10'
                }`}
              >
                All Mix
              </button>
              {hasSeparateNativeAndNational && (
                <button
                  type="button"
                  onClick={() => setLaneFilter('native')}
                  className={`px-3 py-1 rounded-full text-[11px] font-semibold transition-all cursor-pointer ${
                    laneFilter === 'native'
                      ? 'bg-pink-500 text-white shadow'
                      : 'bg-white/5 text-white/75 hover:bg-white/15 border border-white/10'
                  }`}
                >
                  {regionProfile.nativeLanguage}
                </button>
              )}
              <button
                type="button"
                onClick={() => setLaneFilter('national')}
                className={`px-3 py-1 rounded-full text-[11px] font-semibold transition-all cursor-pointer ${
                  laneFilter === 'national'
                    ? 'bg-lumen-cyan text-black shadow'
                    : 'bg-white/5 text-white/75 hover:bg-white/15 border border-white/10'
                }`}
              >
                {regionProfile.isEnglishPrimary
                  ? `${regionProfile.countryName} Hits`
                  : regionProfile.nationalLanguage}
              </button>
              {(!regionProfile.isEnglishPrimary || artistDeck.englishArtists.length > 0) && (
                <button
                  type="button"
                  onClick={() => setLaneFilter('english')}
                  className={`px-3 py-1 rounded-full text-[11px] font-semibold transition-all cursor-pointer ${
                    laneFilter === 'english'
                      ? 'bg-violet-400 text-black shadow'
                      : 'bg-white/5 text-white/75 hover:bg-white/15 border border-white/10'
                  }`}
                >
                  English / Global
                </button>
              )}
            </div>
          )}

          {/* Region-Aware Dynamic "Suggested Based On Your Sound" */}
          {dynamicSuggestedArtists.length > 0 && !searchInput && (
            <div className="p-2.5 rounded-2xl bg-white/[0.03] border border-white/10 space-y-1.5">
              <div className="flex items-center gap-1.5 text-[10px] font-mono text-pink-400 uppercase tracking-widest font-bold">
                <Flame className="w-3.5 h-3.5" />
                <span>Suggested Based On Your Sound</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {dynamicSuggestedArtists.map((s) => (
                  <button
                    key={s.name}
                    type="button"
                    onClick={() => toggleArtist(s.name)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white/5 hover:bg-white/15 border border-white/10 hover:border-pink-500/40 text-[11px] font-medium text-white/90 transition-all cursor-pointer group"
                  >
                    <Plus className="w-3 h-3 text-pink-400 group-hover:scale-125 transition-transform" />
                    <span>{s.name}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Artists Grid */}
          <div className="flex-1 overflow-y-auto no-scrollbar pr-1 min-h-[180px] max-h-64 sm:max-h-72">
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
              {displayedArtists.map((artist) => {
                const isSelected = selectedArtists.includes(artist.name);
                const resolvedAvatar = artist.avatarUrl || portraitCache[artist.name.toLowerCase()] || null;
                const [c1, c2] = getCoverGradient(artist.name, artist.languageLabel);
                const initials = getInitials(artist.name, artist.name);

                return (
                  <button
                    key={`${artist.lane}_${artist.name}`}
                    type="button"
                    onClick={() => toggleArtist(artist.name)}
                    className={`p-3 rounded-2xl border text-left transition-all duration-200 flex flex-col justify-between group cursor-pointer ${
                      isSelected
                        ? 'bg-white/15 border-lumen-cyan/70 shadow-md ring-1 ring-lumen-cyan/40 scale-[1.02]'
                        : 'bg-white/[0.04] border-white/10 hover:bg-white/[0.08]'
                    }`}
                  >
                    <div className="flex items-center justify-between w-full mb-2">
                      {resolvedAvatar ? (
                        <img
                          src={resolvedAvatar}
                          alt={artist.name}
                          className="w-8 h-8 rounded-full object-cover border border-white/25"
                          loading="lazy"
                          decoding="async"
                        />
                      ) : (
                        <div
                          className="w-8 h-8 rounded-full flex items-center justify-center text-[10px] font-mono font-bold text-white border border-white/20"
                          style={{ background: `linear-gradient(135deg, ${c1}, ${c2})` }}
                        >
                          {initials}
                        </div>
                      )}
                      <div className="flex items-center gap-1.5">
                        <span className="px-1.5 py-0.5 rounded-md bg-white/[0.07] text-[9px] font-mono text-white/65">
                          {artist.languageLabel}
                        </span>
                        <div
                          className={`w-5 h-5 rounded-full flex items-center justify-center transition-colors ${
                            isSelected ? 'bg-lumen-cyan text-black' : 'border border-white/20'
                          }`}
                        >
                          {isSelected && <Check className="w-3 h-3 stroke-[3]" />}
                        </div>
                      </div>
                    </div>
                    <span className="text-xs font-bold text-white truncate block">
                      {artist.name}
                    </span>
                    <span className="text-[10px] text-white/45 font-mono truncate block mt-0.5">
                      {artist.genre}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Selected Artists Pills Bar */}
          {selectedArtists.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-white/10 max-h-20 overflow-y-auto no-scrollbar">
              <span className="text-[10px] font-mono text-white/50 uppercase tracking-widest mr-1">
                Selected ({selectedArtists.length}):
              </span>
              {selectedArtists.map((a) => (
                <span
                  key={a}
                  onClick={() => toggleArtist(a)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-lumen-cyan/15 border border-lumen-cyan/30 text-[11px] font-medium text-lumen-cyan cursor-pointer hover:bg-red-500/20 hover:text-red-300 hover:border-red-500/40 transition-colors"
                  title="Click to remove"
                >
                  <span>{a}</span>
                  <X className="w-3 h-3" />
                </span>
              ))}
            </div>
          )}

          {/* Finish Button */}
          <button
            type="button"
            onClick={handleFinish}
            disabled={selectedArtists.length === 0}
            className="w-full mt-1 py-3 rounded-xl font-bold text-xs text-black transition-all flex items-center justify-center gap-2 shadow-xl hover:scale-[1.01] active:scale-95 disabled:opacity-40 cursor-pointer"
            style={{
              backgroundColor: dominantColor,
              boxShadow: `0 0 25px ${dominantColor}60`
            }}
          >
            <Sparkles className="w-4 h-4" />
            <span>Curate My Sound</span>
          </button>
        </div>
      </div>
    </div>
  );
};
