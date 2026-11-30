import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Disc3,
  AlignLeft,
  Music,
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Shuffle,
  Repeat,
  Repeat1,
  Heart,
  ListMusic,
  FolderPlus,
  ChevronDown,
} from 'lucide-react';
import { Track, LyricLine } from '../../types/music';
import { AudioEngine } from '../../services/audioEngine';
import { fetchUniversalLyrics } from '../../services/lyricsService';
import {
  extractDominantColor,
  extractDominantColorSync,
  toAccessibleAccentColor,
  withAlpha,
} from '../../services/colorSampler';
import { LikedService } from '../../services/likedService';
import { CoverImage } from '../common/CoverImage';
import { ArtistLinks } from '../common/ArtistLinks';
import { WatchSoundService } from '../../services/watchSoundService';

interface Props {
  currentTrack: Track | null;
  isPlaying: boolean;
  activeStage: 'album' | 'lyrics';
  onToggleStage: () => void;
  dominantColor: string;
  onSetDominantColor: (color: string, palette?: [string, string, string, string]) => void;
  onSelectArtist: (artist: string) => void;
  onTogglePlay?: () => void;
  onNextTrack?: () => void;
  onPrevTrack?: () => void;
  onOpenQueue?: () => void;
  onOpenAddToPlaylist?: (track: Track) => void;
  onCollapse?: () => void;
  bassScale?: number;
  spectrumBars?: number[];
  isPureDark?: boolean;
}

function formatTime(sec: number): string {
  if (!sec || isNaN(sec) || sec <= 0) return '--:--';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

export const CenterStageView: React.FC<Props> = ({
  currentTrack,
  isPlaying,
  activeStage,
  onToggleStage,
  dominantColor,
  onSetDominantColor,
  onSelectArtist,
  onTogglePlay,
  onNextTrack,
  onPrevTrack,
  onOpenQueue,
  onOpenAddToPlaylist,
  onCollapse,
  bassScale = 1,
  spectrumBars = [],
  isPureDark = true,
}) => {
  const [currentTime, setCurrentTime] = useState<number>(() => AudioEngine.getCurrentTime());
  const [duration, setDuration] = useState<number>(() => AudioEngine.getDuration());
  const [lyrics, setLyrics] = useState<LyricLine[] | null>(null);
  const [isLoadingLyrics, setIsLoadingLyrics] = useState(false);
  const [isShuffle, setIsShuffle] = useState(false);
  const [repeatMode, setRepeatMode] = useState<'off' | 'all' | 'one'>(() => AudioEngine.getRepeatMode());
  const [likedVersion, setLikedVersion] = useState(0);
  const [resolvedSongColor, setResolvedSongColor] = useState<string | null>(null);

  // Scrubber drag state
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [scrubTime, setScrubTime] = useState<number | null>(null);
  const scrubberRef = useRef<HTMLDivElement>(null);
  const isScrubbingRef = useRef(false);
  const activeLyricRef = useRef<HTMLButtonElement | null>(null);

  // Subscribe to liked track changes
  useEffect(() => {
    const unsub = LikedService.onLikedChange(() => {
      setLikedVersion((v) => v + 1);
    });
    return unsub;
  }, []);

  // Subscribe to playback time updates
  useEffect(() => {
    setCurrentTime(AudioEngine.getCurrentTime());
    setDuration(AudioEngine.getDuration() || currentTrack?.duration || 0);

    const unsub = AudioEngine.onTimeUpdate((time, dur) => {
      if (!isScrubbingRef.current) {
        setCurrentTime(time);
      }
      if (dur && !isNaN(dur) && dur > 0) {
        setDuration(dur);
      }
    });
    return unsub;
  }, [currentTrack?.id, currentTrack?.duration]);

  // Color extraction + lyrics fetch whenever currentTrack changes
  useEffect(() => {
    if (!currentTrack) {
      setLyrics(null);
      setResolvedSongColor(null);
      return;
    }

    let cancelled = false;
    setLyrics(null);
    setIsLoadingLyrics(true);

    const artSource = currentTrack.artworkUrl || currentTrack.title;
    const syncSample = extractDominantColorSync(artSource);
    setResolvedSongColor(syncSample.dominant);

    if (currentTrack.artworkUrl) {
      extractDominantColor(currentTrack.artworkUrl)
        .then((sample) => {
          if (cancelled || !sample?.dominant) return;
          setResolvedSongColor(sample.dominant);
          onSetDominantColor(sample.dominant, sample.palette);
        })
        .catch(() => {});
    }

    fetchUniversalLyrics(currentTrack.artist, currentTrack.title, currentTrack.videoId)
      .then((res) => {
        if (cancelled) return;
        setLyrics(res);
      })
      .catch(() => {
        if (!cancelled) setLyrics(null);
      })
      .finally(() => {
        if (!cancelled) setIsLoadingLyrics(false);
      });

    return () => {
      cancelled = true;
    };
  }, [currentTrack?.id, currentTrack?.artworkUrl]);

  // Compute active synced lyric index
  const effectiveTime = isScrubbing && scrubTime !== null ? scrubTime : currentTime;
  let currentSungIndex = -1;
  if (lyrics && lyrics.length > 0) {
    for (let i = 0; i < lyrics.length; i++) {
      if (effectiveTime >= lyrics[i].time) {
        currentSungIndex = i;
      } else {
        break;
      }
    }
  }

  // Smooth auto-scroll inside in-card lyrics view
  useEffect(() => {
    if (activeStage === 'lyrics' && activeLyricRef.current) {
      activeLyricRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [activeStage, currentSungIndex]);

  // Pointer scrubbing helpers
  const computeTimeFromClientX = useCallback(
    (clientX: number): number => {
      const rect = scrubberRef.current?.getBoundingClientRect();
      const total = duration > 0 ? duration : currentTrack?.duration || 0;
      if (!rect || rect.width <= 0 || total <= 0) return 0;
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      return ratio * total;
    },
    [duration, currentTrack?.duration]
  );

  const handleScrubStart = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!currentTrack) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    isScrubbingRef.current = true;
    setIsScrubbing(true);
    setScrubTime(computeTimeFromClientX(e.clientX));
  };

  const handleScrubMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isScrubbingRef.current) return;
    setScrubTime(computeTimeFromClientX(e.clientX));
  };

  const handleScrubEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isScrubbingRef.current) return;
    const finalTime = computeTimeFromClientX(e.clientX);
    isScrubbingRef.current = false;
    setIsScrubbing(false);
    setScrubTime(null);
    setCurrentTime(finalTime);
    AudioEngine.seek(finalTime);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore if capture was already released
    }
  };

  const activeColor = resolvedSongColor || dominantColor || '#06b6d4';
  const accentTextColor = toAccessibleAccentColor(activeColor);
  const safeBass = Math.max(1, Math.min(1.16, bassScale || 1));

  // Calm beat-synced edge bar heights matching PlaylistView's right-pane widget
  const rawLeft =
    spectrumBars.length >= 4
      ? (spectrumBars[0] + spectrumBars[1] + spectrumBars[2] + spectrumBars[3]) / 4
      : (safeBass - 1) * 320;
  const rawRight =
    spectrumBars.length >= 8
      ? (spectrumBars[4] + spectrumBars[5] + spectrumBars[6] + spectrumBars[7]) / 4
      : (safeBass - 1) * 320;

  const leftBarHeight = isPlaying
    ? Math.min(46, Math.max(18, rawLeft * 0.72))
    : 16;
  const rightBarHeight = isPlaying
    ? Math.min(46, Math.max(18, rawRight * 0.72))
    : 16;

  const totalDuration = duration > 0 ? duration : currentTrack?.duration || 0;
  const progressPct = totalDuration > 0 ? Math.max(0, Math.min(100, (effectiveTime / totalDuration) * 100)) : 0;

  // Trigger re-read when likedVersion increments
  const isLiked = currentTrack ? (likedVersion >= 0 && LikedService.isLiked(currentTrack.id)) : false;

  if (!currentTrack) {
    return (
      <div className="h-full w-full flex items-center justify-center px-4 pt-16 pb-24 sm:pb-8 select-none">
        <div className="w-full max-w-[384px] min-h-[500px] flex flex-col items-center justify-center rounded-3xl bg-gradient-to-br from-white/[0.06] via-white/[0.02] to-white/[0.01] border border-white/10 p-7 backdrop-blur-3xl shadow-2xl text-zinc-500">
          <Music className="w-12 h-12 mb-3 opacity-30" />
          <p className="text-sm font-medium text-zinc-400">Pick a song to start listening</p>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full w-full flex flex-col items-center justify-center relative px-4 pt-[max(3.75rem,calc(env(safe-area-inset-top)+2.75rem))] pb-[max(5.25rem,calc(env(safe-area-inset-bottom)+4.5rem))] sm:pt-16 sm:pb-6 overflow-hidden select-none">
      {/* Mobile collapse trigger kept discreet in top-left outside the card */}
      {onCollapse && (
        <button
          onClick={() => {
            WatchSoundService.playTick(1.0);
            onCollapse();
          }}
          className="sm:hidden fixed top-[max(0.85rem,env(safe-area-inset-top))] left-4 z-40 w-9 h-9 rounded-full bg-white/[0.06] border border-white/10 flex items-center justify-center text-zinc-300 hover:text-white backdrop-blur-xl transition-colors"
          title="Minimize Player"
          aria-label="Minimize Player"
        >
          <ChevronDown className="w-5 h-5" />
        </button>
      )}

      {/* 1:1 Unified Player Card matching PlaylistView right-pane Player */}
      <div
        className={`w-full max-w-[384px] h-[min(590px,calc(100dvh-10.25rem))] sm:h-[min(620px,calc(100vh-8rem))] flex flex-col justify-between rounded-3xl p-6 sm:p-7 backdrop-blur-3xl shadow-2xl relative overflow-hidden ${
          isPureDark
            ? 'bg-gradient-to-br from-white/[0.05] via-black/75 to-black/90 border border-white/10'
            : 'bg-gradient-to-br from-white/[0.08] via-white/[0.03] to-white/[0.02] border border-white/15'
        }`}
      >
        {/* Dynamic 3px LED perimeter frame synchronized to beat & album cover */}
        <div
          className="absolute inset-0 rounded-3xl pointer-events-none transition-all duration-150 z-20"
          style={{
            border: `3px solid ${activeColor}`,
            boxShadow: `inset 0 0 ${Math.round(24 * safeBass)}px ${withAlpha(activeColor, 0.32)}, 0 0 ${Math.round(36 * safeBass)}px ${withAlpha(activeColor, 0.28)}`,
            opacity: 0.9 + (safeBass - 1) * 0.4,
          }}
        />

        {/* Vertical Spectral Flow Columns hugging Left & Right card edges */}
        <div
          className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 w-1.5 z-20 rounded-r-full transition-all duration-100 blur-[1px]"
          style={{
            height: `${leftBarHeight}%`,
            backgroundColor: activeColor,
            boxShadow: `0 0 16px 3px ${activeColor}`,
          }}
        />
        <div
          className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 w-1.5 z-20 rounded-l-full transition-all duration-100 blur-[1px]"
          style={{
            height: `${rightBarHeight}%`,
            backgroundColor: activeColor,
            boxShadow: `0 0 16px 3px ${activeColor}`,
          }}
        />

        {/* Subtle ambient corner glow in non-pure-dark mode */}
        {!isPureDark && (
          <div
            className="pointer-events-none absolute -top-24 left-1/2 -translate-x-1/2 w-72 h-72 rounded-full blur-3xl opacity-25 z-0"
            style={{ backgroundColor: activeColor }}
          />
        )}

        {/* STAGE 1: ALBUM ART + TRACK INFO */}
        {activeStage === 'album' ? (
          <div className="flex-1 flex flex-col items-center justify-center relative z-10 min-h-0">
            <div
              onClick={onToggleStage}
              className="w-48 h-48 sm:w-56 sm:h-56 aspect-square rounded-2xl overflow-hidden shadow-2xl border border-white/15 relative group cursor-pointer flex-shrink-0"
              title="Tap to view lyrics"
            >
              <CoverImage
                src={currentTrack.artworkUrl || null}
                title={currentTrack.title}
                artist={currentTrack.artist}
                album={currentTrack.album}
                alt={currentTrack.title}
                size={600}
                loading="eager"
                className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-[1.02]"
                onResolved={(healedUrl) => {
                  currentTrack.artworkUrl = healedUrl;
                  currentTrack.hasArtwork = true;
                  AudioEngine.updateCurrentTrackArtwork(healedUrl);
                  extractDominantColor(healedUrl)
                    .then((sample) => {
                      if (sample?.dominant) {
                        setResolvedSongColor(sample.dominant);
                        onSetDominantColor(sample.dominant, sample.palette);
                      }
                    })
                    .catch(() => {});
                }}
              />

              {/* Subtle top-left Add to Playlist button (hover reveal on desktop, accessible tap) */}
              {onOpenAddToPlaylist && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    WatchSoundService.playTick(1.0);
                    onOpenAddToPlaylist(currentTrack);
                  }}
                  className="absolute top-2.5 left-2.5 z-20 w-7 h-7 rounded-full bg-black/65 backdrop-blur-md border border-white/15 flex items-center justify-center text-white/80 hover:text-white opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity shadow-lg"
                  title="Add to playlist"
                >
                  <FolderPlus className="w-3.5 h-3.5" />
                </button>
              )}

              {/* Floating Lyrics Pill matching PlaylistView right-pane player */}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  WatchSoundService.playTick(1.0);
                  onToggleStage();
                }}
                className="absolute top-2.5 right-2.5 z-20 px-2.5 py-1 rounded-full bg-black/70 backdrop-blur-md border border-white/15 text-[11px] font-medium text-white/95 hover:text-white hover:bg-black/85 flex items-center gap-1.5 shadow-lg transition-all"
                title="View synced lyrics"
              >
                <AlignLeft className="w-3 h-3" style={{ color: accentTextColor }} />
                <span>Lyrics</span>
              </button>
            </div>

            <div className="mt-5 text-center w-full px-2">
              <h2 className="text-base sm:text-lg font-bold text-white truncate tracking-tight">
                {currentTrack.title}
              </h2>
              <div className="text-xs sm:text-sm text-zinc-400 truncate mt-0.5">
                <ArtistLinks artist={currentTrack.artist} onSelectArtist={onSelectArtist} />
              </div>
            </div>
          </div>
        ) : (
          /* STAGE 2: IN-CARD KINETIC SYNCED LYRICS VIEW */
          <div className="flex-1 flex flex-col relative z-10 min-h-0 overflow-hidden">
            {/* Lyrics Header */}
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-white/10 flex-shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-9 h-9 rounded-lg overflow-hidden border border-white/15 flex-shrink-0">
                  <CoverImage
                    src={currentTrack.artworkUrl || null}
                    title={currentTrack.title}
                    artist={currentTrack.artist}
                    album={currentTrack.album}
                    alt={currentTrack.title}
                    size={160}
                    className="w-full h-full object-cover"
                  />
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-bold text-white truncate">{currentTrack.title}</p>
                  <p className="text-[11px] text-zinc-400 truncate">{currentTrack.artist}</p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  WatchSoundService.playTick(1.0);
                  onToggleStage();
                }}
                className="px-2.5 py-1 rounded-full bg-white/10 hover:bg-white/15 border border-white/15 text-[11px] font-medium text-white flex items-center gap-1.5 flex-shrink-0 transition-colors"
              >
                <Disc3 className="w-3 h-3" style={{ color: accentTextColor }} />
                <span>Cover</span>
              </button>
            </div>

            {/* Scrollable Synced Lyrics List */}
            <div className="flex-1 overflow-y-auto py-4 px-1 space-y-3 scrollbar-none">
              {isLoadingLyrics ? (
                <div className="h-full flex items-center justify-center text-xs text-zinc-400">
                  Loading lyrics...
                </div>
              ) : lyrics && lyrics.length > 0 ? (
                lyrics.map((line, idx) => {
                  const isActive = idx === currentSungIndex;
                  const isPast = idx < currentSungIndex;
                  return (
                    <button
                      key={`${idx}-${line.time}`}
                      ref={isActive ? activeLyricRef : null}
                      type="button"
                      onClick={() => {
                        setCurrentTime(line.time);
                        AudioEngine.seek(line.time);
                      }}
                      className={`w-full text-left block transition-all duration-300 rounded-lg px-2 py-1 ${
                        isActive
                          ? 'text-white font-bold text-sm sm:text-base scale-[1.01]'
                          : isPast
                          ? 'text-zinc-500 text-xs sm:text-sm hover:text-zinc-300'
                          : 'text-zinc-400 text-xs sm:text-sm hover:text-zinc-200'
                      }`}
                      style={
                        isActive
                          ? { textShadow: `0 0 18px ${withAlpha(activeColor, 0.56)}` }
                          : undefined
                      }
                    >
                      {line.text || '♪'}
                    </button>
                  );
                })
              ) : (
                <div className="h-full flex flex-col items-center justify-center text-center text-zinc-500 px-4">
                  <AlignLeft className="w-6 h-6 mb-2 opacity-40" />
                  <p className="text-xs font-medium text-zinc-400">
                    Instrumental or lyrics unavailable
                  </p>
                </div>
              )}
            </div>
          </div>
        )}

        {/* BOTTOM SCRUBBER & SYMMETRICAL 7-ICON TRANSPORT DOCK */}
        <div className="w-full mt-auto pt-4 space-y-4 relative z-10 flex-shrink-0">
          {/* Inline Pointer-Draggable Scrubber Row */}
          <div className="flex items-center gap-2.5 px-1">
            <span
              className="text-[11px] font-mono tabular-nums min-w-[34px] text-left"
              style={{ color: currentTime > 0 || isScrubbing ? accentTextColor : '#71717a' }}
            >
              {formatTime(effectiveTime)}
            </span>

            <div
              ref={scrubberRef}
              onPointerDown={handleScrubStart}
              onPointerMove={handleScrubMove}
              onPointerUp={handleScrubEnd}
              onPointerCancel={handleScrubEnd}
              className="flex-1 h-5 flex items-center cursor-pointer touch-none group"
              role="slider"
              aria-label="Seek track progress"
              aria-valuemin={0}
              aria-valuemax={Math.round(totalDuration)}
              aria-valuenow={Math.round(effectiveTime)}
            >
              <div className="w-full h-1 rounded-full bg-white/15 relative overflow-visible">
                <div
                  className="h-full rounded-full transition-[width] duration-75"
                  style={{
                    width: `${progressPct}%`,
                    backgroundColor: activeColor,
                    boxShadow: `0 0 10px ${withAlpha(activeColor, 0.56)}`,
                  }}
                />
                {totalDuration > 0 && (
                  <div
                    className="w-2.5 h-2.5 rounded-full bg-white absolute top-1/2 -translate-y-1/2 -translate-x-1/2 shadow-md transition-transform group-hover:scale-125"
                    style={{
                      left: `${progressPct}%`,
                      boxShadow: `0 0 10px ${activeColor}`,
                    }}
                  />
                )}
              </div>
            </div>

            <span className="text-[11px] font-mono tabular-nums text-zinc-500 min-w-[34px] text-right">
              {formatTime(totalDuration)}
            </span>
          </div>

          {/* 7-Button Symmetrical Transport Dock: Heart, Shuffle, Prev, Play/Pause, Next, Repeat, Queue */}
          <div className="flex items-center justify-between px-1">
            <button
              type="button"
              onClick={() => {
                WatchSoundService.playTick(1.1);
                LikedService.toggleLike(currentTrack);
              }}
              className="p-2 text-zinc-400 hover:text-white transition-colors"
              title={isLiked ? 'Remove from Liked Songs' : 'Like Song'}
              aria-label={isLiked ? 'Remove from Liked Songs' : 'Like Song'}
            >
              <Heart
                className="w-4 h-4 transition-colors"
                style={isLiked ? { color: activeColor, fill: activeColor } : undefined}
              />
            </button>

            <button
              type="button"
              onClick={() => {
                WatchSoundService.playTick(1.0);
                setIsShuffle(AudioEngine.toggleShuffle());
              }}
              className="p-2 text-zinc-400 hover:text-white transition-colors"
              title={isShuffle ? 'Shuffle On' : 'Shuffle Off'}
              aria-label="Toggle Shuffle"
            >
              <Shuffle
                className="w-4 h-4 transition-colors"
                style={isShuffle ? { color: accentTextColor } : undefined}
              />
            </button>

            <button
              type="button"
              onClick={() => {
                WatchSoundService.playTick(1.0);
                onPrevTrack?.();
              }}
              className="p-2 text-zinc-200 hover:text-white transition-transform active:scale-90"
              title="Previous Track"
              aria-label="Previous Track"
            >
              <SkipBack className="w-5 h-5 fill-current" />
            </button>

            <button
              type="button"
              onClick={() => {
                WatchSoundService.playTick(1.1);
                onTogglePlay?.();
              }}
              className="w-12 h-12 rounded-full flex items-center justify-center text-white shadow-lg transition-transform hover:scale-105 active:scale-95"
              style={{
                backgroundColor: activeColor,
                boxShadow: `0 0 22px ${withAlpha(activeColor, 0.52)}`,
              }}
              title={isPlaying ? 'Pause' : 'Play'}
              aria-label={isPlaying ? 'Pause' : 'Play'}
            >
              {isPlaying ? (
                <Pause className="w-5 h-5 fill-current" />
              ) : (
                <Play className="w-5 h-5 fill-current ml-0.5" />
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                WatchSoundService.playTick(1.0);
                onNextTrack?.();
              }}
              className="p-2 text-zinc-200 hover:text-white transition-transform active:scale-90"
              title="Next Track"
              aria-label="Next Track"
            >
              <SkipForward className="w-5 h-5 fill-current" />
            </button>

            <button
              type="button"
              onClick={() => {
                WatchSoundService.playTick(1.0);
                setRepeatMode(AudioEngine.toggleRepeat());
              }}
              className="p-2 text-zinc-400 hover:text-white transition-colors"
              title={`Repeat: ${repeatMode}`}
              aria-label="Toggle Repeat"
            >
              {repeatMode === 'one' ? (
                <Repeat1 className="w-4 h-4" style={{ color: accentTextColor }} />
              ) : (
                <Repeat
                  className="w-4 h-4"
                  style={repeatMode === 'all' ? { color: accentTextColor } : undefined}
                />
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                WatchSoundService.playTick(1.0);
                onOpenQueue?.();
              }}
              className="p-2 text-zinc-400 hover:text-white transition-colors"
              title="Queue"
              aria-label="Open Queue"
            >
              <ListMusic className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
