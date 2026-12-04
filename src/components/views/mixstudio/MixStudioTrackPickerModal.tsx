import React, { useState, useEffect, useMemo } from 'react';
import { X, Search, Disc3, Heart, ListMusic, Clock, Loader2, Check } from 'lucide-react';
import type { CustomPlaylist, Track } from '../../../types/music';
import { ArtistService } from '../../../services/artistService';
import { LikedService } from '../../../services/likedService';
import { CoverImage } from '../../common/CoverImage';
import { useSuppressMiniPlayer } from '../../../services/uiOverlayRegistry';

interface Props {
  isOpen: boolean;
  deckLabel: 'A' | 'B';
  playlists: CustomPlaylist[];
  suggestedTracks: Track[];
  selectedTrackId?: string | null;
  onSelectTrack: (track: Track) => void;
  onClose: () => void;
}

export const MixStudioTrackPickerModal: React.FC<Props> = ({
  isOpen,
  deckLabel,
  playlists,
  suggestedTracks,
  selectedTrackId,
  onSelectTrack,
  onClose
}) => {
  useSuppressMiniPlayer(isOpen, 'mixstudio-track-picker');
  const [sourceTab, setSourceTab] = useState<'search' | 'liked' | 'playlists' | 'recent'>('search');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Track[]>([]);
  const [isSearching, setIsSearching] = useState(false);

  const likedTracks = useMemo(() => (isOpen ? LikedService.getLikedTracks() : []), [isOpen]);
  const playlistTracks = useMemo(() => {
    if (!isOpen) return [];
    const seen = new Set<string>();
    const out: Track[] = [];
    for (const pl of playlists) {
      for (const t of pl.tracks || []) {
        if (!t?.id || seen.has(t.id)) continue;
        seen.add(t.id);
        out.push(t);
      }
    }
    return out;
  }, [isOpen, playlists]);

  useEffect(() => {
    if (!isOpen || sourceTab !== 'search') return;
    const q = query.trim();
    if (q.length < 2) {
      setResults([]);
      setIsSearching(false);
      return;
    }
    let cancelled = false;
    setIsSearching(true);
    const ctrl = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        await ArtistService.searchProgressive(
          q,
          (partial) => {
            if (!cancelled && partial.tracks) {
              setResults(partial.tracks.slice(0, 20));
            }
          },
          ctrl.signal
        );
      } catch {
        // ignore abort
      } finally {
        if (!cancelled) setIsSearching(false);
      }
    }, 260);
    return () => {
      cancelled = true;
      ctrl.abort();
      window.clearTimeout(timer);
    };
  }, [isOpen, sourceTab, query]);

  if (!isOpen) return null;

  const visibleTracks =
    sourceTab === 'search'
      ? query.trim().length >= 2
        ? results
        : suggestedTracks.slice(0, 20)
      : sourceTab === 'liked'
        ? likedTracks
        : sourceTab === 'playlists'
          ? playlistTracks
          : suggestedTracks.slice(0, 25);

  return (
    <div
      className="fixed inset-0 z-[130] bg-black/80 backdrop-blur-2xl flex items-end sm:items-center justify-center sm:p-5 animate-fadeIn"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg h-[88dvh] sm:h-[78vh] rounded-t-3xl sm:rounded-3xl bg-[#0B0F1A]/98 border border-white/15 flex flex-col overflow-hidden shadow-2xl"
      >
        {/* Header */}
        <div className="px-4 py-3.5 border-b border-white/10 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2.5">
            <span
              className={`w-7 h-7 rounded-xl text-xs font-black flex items-center justify-center ${
                deckLabel === 'A'
                  ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-400/40'
                  : 'bg-pink-500/20 text-pink-300 border border-pink-400/40'
              }`}
            >
              {deckLabel}
            </span>
            <div>
              <div className="text-sm font-bold text-white">Select Deck {deckLabel} Song</div>
              <div className="text-[11px] text-white/55">
                {deckLabel === 'A' ? 'Outgoing track' : 'Incoming track (Build-to-Cue target)'}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close song picker"
            className="w-9 h-9 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center text-white/75 hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Source Tabs */}
        <div className="px-3 py-2 border-b border-white/10 grid grid-cols-4 gap-1.5 shrink-0">
          {(
            [
              { id: 'search', label: 'Search', icon: Search },
              { id: 'liked', label: 'Liked', icon: Heart },
              { id: 'playlists', label: 'Playlists', icon: ListMusic },
              { id: 'recent', label: 'Suggested', icon: Clock }
            ] as const
          ).map((t) => {
            const Icon = t.icon;
            const active = sourceTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setSourceTab(t.id)}
                className={`py-2 px-2 rounded-xl text-[11px] font-bold flex items-center justify-center gap-1 border cursor-pointer ${
                  active
                    ? 'bg-lumen-cyan/20 text-lumen-cyan border-lumen-cyan/50'
                    : 'bg-white/[0.04] text-white/65 border-white/10 hover:text-white'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{t.label}</span>
              </button>
            );
          })}
        </div>

        {/* Search Input */}
        {sourceTab === 'search' && (
          <div className="px-3.5 pt-3 pb-2 shrink-0">
            <div className="relative">
              <Search className="w-4 h-4 text-white/45 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search any song or artist..."
                autoFocus
                className="w-full pl-10 pr-9 py-2.5 rounded-xl bg-black/50 border border-white/15 text-xs text-white placeholder-white/45 focus:outline-none focus:border-lumen-cyan"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-white/50 hover:text-white"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        )}

        {/* Track List */}
        <div
          className="flex-1 overflow-y-auto px-3.5 py-2 space-y-1.5 no-scrollbar"
          style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom, 16px))' }}
        >
          {isSearching && (
            <div className="flex items-center justify-center gap-2 py-6 text-xs text-white/60">
              <Loader2 className="w-4 h-4 animate-spin text-lumen-cyan" />
              <span>Searching catalog...</span>
            </div>
          )}

          {!isSearching && visibleTracks.length === 0 && (
            <div className="py-10 text-center text-xs text-white/50">
              <Disc3 className="w-7 h-7 mx-auto mb-2 opacity-40" />
              <div>No songs found here yet.</div>
            </div>
          )}

          {visibleTracks.map((tr) => {
            const isPicked = selectedTrackId === tr.id;
            return (
              <button
                key={tr.id}
                type="button"
                onClick={() => {
                  onSelectTrack(tr);
                  onClose();
                }}
                className={`w-full p-2 rounded-xl flex items-center gap-2.5 text-left transition-all cursor-pointer border ${
                  isPicked
                    ? 'bg-lumen-cyan/15 border-lumen-cyan/50'
                    : 'bg-white/[0.04] border-transparent hover:bg-white/[0.08]'
                }`}
              >
                <div className="w-10 h-10 rounded-lg overflow-hidden shrink-0 bg-black/40">
                  <CoverImage
                    src={tr.artworkUrl}
                    title={tr.title}
                    artist={tr.artist}
                    size={120}
                    className="w-full h-full object-cover"
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-bold text-white truncate">{tr.title}</div>
                  <div className="text-[11px] text-white/60 truncate">{tr.artist}</div>
                </div>
                {isPicked && <Check className="w-4 h-4 text-lumen-cyan shrink-0" />}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
