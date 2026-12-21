import React, { useState, useEffect, useRef } from 'react';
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
  Share2,
  ChevronDown
} from 'lucide-react';
import { LyricLine } from '../../types/music';
import { AudioEngine } from '../../services/audioEngine';
import { fetchUniversalLyrics } from '../../services/lyricsService';
import { extractDominantColor, extractDominantColorSync, withAlpha } from '../../services/colorSampler';
import { LikedService } from '../../services/likedService';
import { FirebaseAuthService } from '../../services/firebaseAuthService';
import { CoverImage } from '../common/CoverImage';
import { ArtistLinks } from '../common/ArtistLinks';
import { MixNextButton } from '../common/MixNextButton';
import { WatchSoundService } from '../../services/watchSoundService';
import { MobilePlayerCard, type PlayerStageProps } from './MobilePlayerCard';

function formatTime(sec: number): string {
  if (!sec || isNaN(sec)) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

export const CenterStageView: React.FC<PlayerStageProps> = (props) => {
  if (props.isPhone) {
    return <MobilePlayerCard {...props} />;
  }
  return <DesktopCenterStage {...props} />;
};

const DesktopCenterStage: React.FC<PlayerStageProps> = ({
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
  onShareTrack,
  onCollapse
}) => {
  const [currentTime, setCurrentTime] = useState(0);
  const [liveDuration, setLiveDuration] = useState(0);
  const [scrubTime, setScrubTime] = useState<number | null>(null);
  const scrubTimeRef = useRef<number | null>(null);
  const [lyrics, setLyrics] = useState<LyricLine[] | null>(null);
  const [isShuffle, setIsShuffle] = useState(false);
  const [repeatMode, setRepeatMode] = useState<'off' | 'all' | 'one'>(() => AudioEngine.getRepeatMode());
  const [, setLikeTick] = useState(0);

  const ambientHaloRef = useRef<HTMLDivElement>(null);
  const albumCardRef = useRef<HTMLDivElement>(null);
  const scrubberRef = useRef<HTMLDivElement>(null);
  const isDraggingRef = useRef(false);

  // Desktop 5-Second Inactivity Idle Mode: respects prefers-reduced-motion, keyboard focus,
  // and user-controlled "Always show controls" toggle.
  const [alwaysShowControls, setAlwaysShowControls] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('lumen_always_show_player_controls');
      if (saved === '1') return true;
      if (saved === '0') return false;
      if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
        return true;
      }
    } catch (_) {}
    return false;
  });
  const [isControlsVisible, setIsControlsVisible] = useState(true);
  const isControlsVisibleRef = useRef(isControlsVisible);
  const idleTimerRef = useRef<any>(null);

  useEffect(() => {
    isControlsVisibleRef.current = isControlsVisible;
  }, [isControlsVisible]);

  const toggleAlwaysShowControls = () => {
    setAlwaysShowControls((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('lumen_always_show_player_controls', next ? '1' : '0');
      } catch (_) {}
      if (next) setIsControlsVisible(true);
      return next;
    });
  };

  useEffect(() => {
    if (alwaysShowControls) {
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
      setIsControlsVisible(true);
      return;
    }

    const resetIdle = () => {
      setIsControlsVisible(true);
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
      idleTimerRef.current = setTimeout(() => {
        // Never hide controls while a control inside the page has keyboard focus
        const active = document.activeElement;
        if (active && active !== document.body && active.closest('button, input, [role="slider"], a')) {
          return;
        }
        setIsControlsVisible(false);
      }, 5000);
    };

    resetIdle();
    window.addEventListener('mousemove', resetIdle);
    window.addEventListener('keydown', resetIdle);
    window.addEventListener('mousedown', resetIdle);
    window.addEventListener('focusin', resetIdle);

    return () => {
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current);
      window.removeEventListener('mousemove', resetIdle);
      window.removeEventListener('keydown', resetIdle);
      window.removeEventListener('mousedown', resetIdle);
      window.removeEventListener('focusin', resetIdle);
    };
  }, [alwaysShowControls]);

  // Keep Heart icon synchronized with LikedService updates elsewhere in the app
  useEffect(() => {
    return LikedService.onLikedChange(() => {
      setLikeTick(t => t + 1);
    });
  }, []);

  // 1a. Audio time listener with proper cleanup (zero listener leaks; paused while dragging scrubber)
  useEffect(() => {
    setCurrentTime(AudioEngine.getCurrentTime());
    const initDur = AudioEngine.getDuration();
    if (initDur > 0) setLiveDuration(initDur);

    const unsub = AudioEngine.onTimeUpdate((time, dur) => {
      if (dur && dur > 0) {
        setLiveDuration(dur);
      }
      if (isDraggingRef.current) return;
      setCurrentTime(prev => (Math.abs(prev - time) >= 0.2 || time === 0 ? time : prev));
    });
    return () => unsub();
  }, []);

  // 1b. Bass pulse GPU transform — ONLY runs while actively playing & visible
  useEffect(() => {
    if (!isPlaying) {
      if (ambientHaloRef.current) ambientHaloRef.current.style.transform = 'scale3d(1, 1, 1)';
      if (albumCardRef.current) albumCardRef.current.style.transform = 'scale3d(1, 1, 1)';
      return;
    }

    let animId = 0;
    let lastPulseTime = 0;
    const freqData = new Uint8Array(32);

    const checkBassPulse = (timestamp: number) => {
      if (!document.hidden && timestamp - lastPulseTime > 32) {
        lastPulseTime = timestamp;
        AudioEngine.getFrequencyData(freqData);
        const bassAvg = (freqData[0] + freqData[1] + freqData[2] + freqData[3]) / 4;
        const normalizedBass = 1 + (bassAvg / 255) * 0.18;

        const isIdle = !isControlsVisibleRef.current;
        const haloScale = normalizedBass * (isIdle ? 1.15 : 1.0);
        if (ambientHaloRef.current) {
          ambientHaloRef.current.style.transform = `scale3d(${haloScale}, ${haloScale}, 1)`;
        }
        if (albumCardRef.current) {
          const beatPulse = (normalizedBass - 1) * 0.22;
          const finalScale = 1.0 + beatPulse;
          albumCardRef.current.style.transform = `scale3d(${finalScale}, ${finalScale}, 1)`;
        }
      }

      animId = requestAnimationFrame(checkBassPulse);
    };

    animId = requestAnimationFrame(checkBassPulse);
    return () => cancelAnimationFrame(animId);
  }, [isPlaying]);

  // 2. Color extraction & universal lyrics fetch on track or artwork change
  useEffect(() => {
    if (!currentTrack?.id) return;

    setLyrics(null);
    setLiveDuration(0);

    const art = currentTrack.artworkUrl;
    if (art) {
      const immediate = extractDominantColorSync(art);
      onSetDominantColor(immediate.dominant, immediate.palette);

      extractDominantColor(art).then((sample) => {
        onSetDominantColor(sample.dominant, sample.palette);
      });
    } else if (currentTrack.title) {
      const immediate = extractDominantColorSync(`${currentTrack.title} ${currentTrack.artist || ''}`);
      onSetDominantColor(immediate.dominant, immediate.palette);
    }

    fetchUniversalLyrics(currentTrack.artist, currentTrack.title, currentTrack.videoId).then((res) => {
      setLyrics(res);
    });
  }, [currentTrack?.id, currentTrack?.artworkUrl, currentTrack?.title]);

  // 3. Find current, previous, and upcoming sung lines for kinetic typography
  let currentSungIndex = -1;
  let currentSungLine: string | null = null;
  let prevSungLine: string | null = null;
  let nextSungLine: string | null = null;

  if (lyrics && lyrics.length > 0) {
    for (let i = 0; i < lyrics.length; i++) {
      if (currentTime >= lyrics[i].time) {
        currentSungIndex = i;
        currentSungLine = lyrics[i].text;
      } else {
        break;
      }
    }
    if (currentSungIndex > 0) {
      prevSungLine = lyrics[currentSungIndex - 1]?.text || null;
    }
    if (currentSungIndex >= 0 && currentSungIndex < lyrics.length - 1) {
      nextSungLine = lyrics[currentSungIndex + 1]?.text || null;
    }
  }

  const duration = liveDuration || currentTrack?.actualMediaDuration || currentTrack?.duration || 0;

  const computeTimeFromClientX = (clientX: number): number => {
    if (!duration || !scrubberRef.current) return 0;
    const rect = scrubberRef.current.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return ratio * duration;
  };

  const handleScrubStart = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    e.preventDefault();
    if (!duration) return;
    isDraggingRef.current = true;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch (_) {}
    const t = computeTimeFromClientX(e.clientX);
    scrubTimeRef.current = t;
    setScrubTime(t);
  };

  const handleScrubMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingRef.current || !duration) return;
    e.preventDefault();
    const t = computeTimeFromClientX(e.clientX);
    scrubTimeRef.current = t;
    setScrubTime(t);
  };

  const handleScrubEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingRef.current) return;
    isDraggingRef.current = false;
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch (_) {}
    const t = e.type === 'pointercancel' && scrubTimeRef.current !== null
      ? scrubTimeRef.current
      : computeTimeFromClientX(e.clientX);
    scrubTimeRef.current = null;
    setScrubTime(null);
    setCurrentTime(t);
    AudioEngine.seek(t);
  };

  const displayTime = scrubTime !== null ? scrubTime : currentTime;
  const displayProgress = duration > 0 ? Math.max(0, Math.min(1, displayTime / duration)) : 0;

  return (
    <div
      className="relative w-full h-full bg-transparent text-[#F1F4FC] overflow-hidden select-none flex flex-col items-center justify-center transition-colors duration-700"
    >
      {/* Desktop Collapse Down Button */}
      {onCollapse && (
        <button
          type="button"
          onClick={onCollapse}
          style={{ WebkitAppRegion: 'no-drag' } as any}
          className={`absolute top-[max(1rem,env(safe-area-inset-top))] left-4 z-50 p-2.5 rounded-full bg-black/45 hover:bg-black/75 border border-white/15 text-white/80 hover:text-white backdrop-blur-xl shadow-xl transition-all duration-300 active:scale-90 flex items-center justify-center min-w-[42px] min-h-[42px] cursor-pointer ${
            isControlsVisible ? 'opacity-100' : 'opacity-0 pointer-events-none'
          }`}
          title="Collapse Player"
        >
          <ChevronDown className="w-5 h-5" />
        </button>
      )}

      {/* Lightweight atmospheric vignette over App's unified living artwork backdrop (hidden in Pure Dark Mode) */}
      <div data-lumen-ambient-backdrop="true" className="pointer-events-none fixed inset-0 z-0 bg-gradient-to-b from-black/35 via-black/25 to-black/70" />

      {/* Subtle Ambient Radial Bloom directly behind artwork (hidden in Pure Dark Mode) */}
      <div
        ref={ambientHaloRef}
        data-lumen-ambient-backdrop="true"
        className="pointer-events-none absolute w-[280px] h-[280px] sm:w-[560px] sm:h-[560px] rounded-full blur-[64px] sm:blur-[160px] opacity-30 transition-colors duration-700 -z-10"
        style={{
          backgroundColor: dominantColor,
          transform: 'scale(1)'
        }}
      />

      {/* LIVING CENTER STAGE */}
      <div className={`w-full max-w-4xl h-full min-h-[85vh] flex items-center justify-center relative z-20 px-4 sm:px-6 transition-all duration-700 ease-out ${
        isControlsVisible
          ? 'pt-4 pb-[calc(76px+env(safe-area-inset-bottom))] sm:pb-6'
          : 'pt-0 pb-0'
      }`}>
        {/* STAGE 0: NO TRACK SELECTED LIVING RETRO STAGE */}
        {!currentTrack && (
          <div className="flex flex-col items-center justify-center text-center animate-fadeIn select-none w-full max-w-lg my-auto py-10 px-8 rounded-3xl bg-white/[0.04] border border-white/15 backdrop-blur-2xl shadow-2xl">
            <div
              className="relative w-44 h-44 sm:w-52 sm:h-52 rounded-full overflow-hidden bg-black/80 border-2 border-white/20 shadow-2xl flex items-center justify-center mb-6"
              style={{
                boxShadow: `0 20px 60px -10px ${withAlpha(dominantColor, 0.44)}, 0 0 35px ${withAlpha(dominantColor, 0.31)}`
              }}
            >
              <Disc3 className="w-24 h-24 text-white/40 animate-spin-slow stroke-[1.2]" />
              <div
                className="absolute w-10 h-10 rounded-full border border-white/30 flex items-center justify-center"
                style={{ backgroundColor: dominantColor }}
              >
                <div className="w-2.5 h-2.5 rounded-full bg-black" />
              </div>
            </div>

            <span className="text-[10px] font-mono uppercase tracking-widest text-lumen-cyan font-bold mb-1">
              NOW PLAYING PLAYER
            </span>
            <h2 className="text-xl sm:text-2xl font-black text-white tracking-tight mb-2">
              No Track Selected
            </h2>
            <p className="text-xs text-white/60 max-w-xs mb-6 font-outfit">
              Select any song from your personalized Home feed or Playlists to launch high-fidelity playback.
            </p>

            <button
              type="button"
              onClick={() => {
                WatchSoundService.playTick(1.0);
                if (onCollapse) onCollapse();
              }}
              className="flex items-center gap-2 px-6 py-2.5 rounded-full bg-white text-black font-bold text-xs shadow-xl hover:scale-105 active:scale-95 transition-all cursor-pointer"
            >
              <Music className="w-4 h-4 text-black" />
              <span>Explore Songs & Mixes</span>
            </button>
          </div>
        )}

        {/* STAGE 1: CENTERED ALBUM ART + CONTROLS + LYRICS PILL */}
        {activeStage === 'album' && currentTrack && (
          <div className="flex flex-col items-center justify-center text-center animate-fadeIn select-none w-full max-w-lg my-auto">
            <div
              ref={albumCardRef}
              className={`relative rounded-3xl overflow-hidden bg-black border border-white/20 shadow-2xl flex items-center justify-center flex-shrink-0 will-change-transform transition-[width,height,box-shadow] duration-700 ease-out z-10 ${
                !isControlsVisible
                  ? 'w-64 h-64 sm:w-72 sm:h-72 md:w-80 md:h-80 shadow-[0_30px_90px_rgba(0,0,0,0.9)]'
                  : 'w-52 h-52 sm:w-60 sm:h-60 md:w-72 md:h-72'
              }`}
              style={{
                boxShadow: `0 25px 70px -10px ${withAlpha(dominantColor, 0.5)}, 0 0 45px ${withAlpha(dominantColor, 0.38)}`
              }}
            >
              <CoverImage
                src={currentTrack.artworkUrl || null}
                alt={currentTrack.title}
                title={currentTrack.title}
                artist={currentTrack.artist}
                album={currentTrack.album}
                size={800}
                isHero
                className="w-full h-full object-cover"
                onResolved={(healedUrl) => {
                  if (currentTrack && (!currentTrack.artworkUrl || currentTrack.artworkUrl !== healedUrl)) {
                    currentTrack.artworkUrl = healedUrl;
                    currentTrack.hasArtwork = true;
                    AudioEngine.updateCurrentTrackArtwork(healedUrl);
                    const immediate = extractDominantColorSync(healedUrl);
                    onSetDominantColor(immediate.dominant, immediate.palette);
                    extractDominantColor(healedUrl).then((sample) => {
                      onSetDominantColor(sample.dominant, sample.palette);
                    });
                    try {
                      const userKey = FirebaseAuthService.getCurrentUser()?.uid || 'local';
                      localStorage.setItem(`lumen_last_played_${userKey}`, JSON.stringify(currentTrack));
                      localStorage.setItem('lumen_last_played_track', JSON.stringify(currentTrack));
                    } catch (_) {}
                  }
                }}
              />
            </div>

            <div className={`w-full max-w-md text-center transition-all duration-700 ease-out relative z-20 ${
              !isControlsVisible
                ? 'mt-8 sm:mt-10 py-1 px-2 bg-transparent opacity-100 scale-105'
                : 'mt-5 py-1 px-2 bg-transparent opacity-100 scale-100'
            }`}>
              <div className="flex items-center justify-center gap-2 max-w-full">
                <h2 className="font-black tracking-tight text-white truncate text-2xl sm:text-3xl" title={currentTrack.title}>
                  {currentTrack.title}
                </h2>
                {currentTrack.isExplicitPreview && (
                  <span
                    className="text-[9px] font-mono px-2 py-0.5 rounded-full bg-amber-500/25 border border-amber-400/40 text-amber-300 font-bold uppercase tracking-wider flex-shrink-0"
                    title="30-second official sample preview. Full master is offline."
                  >
                    Preview (30s)
                  </span>
                )}
              </div>
              <div
                className="font-medium text-white/70 truncate text-sm sm:text-base mt-1"
                title={currentTrack.artist}
              >
                <ArtistLinks
                  artist={currentTrack.artist}
                  onSelectArtist={onSelectArtist}
                  linkClassName="hover:text-white hover:underline cursor-pointer transition-colors"
                />
              </div>
            </div>

            {/* PLAYBACK CONTROLS (COLLAPSES AND FADES OUT AFTER 5s IDLE ON DESKTOP) */}
            <div className={`w-full flex flex-col items-center overflow-hidden transition-all duration-700 ease-out ${
              isControlsVisible
                ? 'max-h-[380px] opacity-100 mt-2 pointer-events-auto translate-y-0'
                : 'max-h-0 opacity-0 mt-0 pointer-events-none translate-y-4'
            }`}>
              {/* Tactile Draggable Timeline Scrubber Bar */}
              <div className="w-full max-w-md mt-5 px-2">
                <div
                  ref={scrubberRef}
                  onPointerDown={handleScrubStart}
                  onPointerMove={handleScrubMove}
                  onPointerUp={handleScrubEnd}
                  onPointerCancel={handleScrubEnd}
                  className="group relative w-full py-3 cursor-pointer flex items-center touch-none"
                >
                  <div className="relative w-full h-1.5 group-hover:h-2 bg-white/15 rounded-full transition-all flex items-center">
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `${displayProgress * 100}%`,
                        backgroundColor: dominantColor,
                        boxShadow: `0 0 12px ${dominantColor}`
                      }}
                    />
                    <div
                      className="absolute w-3.5 h-3.5 rounded-full bg-white shadow-lg -translate-x-1/2 group-hover:scale-125 transition-transform"
                      style={{
                        left: `${displayProgress * 100}%`,
                        boxShadow: `0 0 10px ${dominantColor}`
                      }}
                    />
                  </div>
                </div>

                <div className="flex justify-between items-center text-[11px] font-mono text-white/55 -mt-1 px-0.5">
                  <span>{formatTime(displayTime)}</span>
                  <span>{formatTime(duration)}</span>
                </div>
              </div>

              {/* Bold Primary Transport Controls */}
              <div className="flex items-center justify-center gap-5 sm:gap-7 mt-4">
                <button
                  type="button"
                  onClick={() => {
                    WatchSoundService.playTick(1.0);
                    setIsShuffle(AudioEngine.toggleShuffle());
                  }}
                  className={`p-2.5 rounded-full transition-all active:scale-90 cursor-pointer ${
                    isShuffle ? 'text-lumen-cyan bg-lumen-cyan/15' : 'text-white/45 hover:text-white hover:bg-white/5'
                  }`}
                  title={isShuffle ? 'Shuffle On' : 'Shuffle Off'}
                >
                  <Shuffle className="w-4 h-4 sm:w-[18px] sm:h-[18px]" />
                </button>

                <button
                  type="button"
                  onClick={onPrevTrack}
                  className="p-2.5 rounded-full text-white/85 hover:text-white hover:bg-white/10 transition-all hover:scale-110 active:scale-90 cursor-pointer"
                  title="Previous Track"
                >
                  <SkipBack className="w-6 h-6 fill-current" />
                </button>

                <button
                  type="button"
                  onClick={onTogglePlay}
                  className="w-16 h-16 rounded-full bg-white text-black flex items-center justify-center shadow-2xl hover:scale-105 active:scale-95 transition-all cursor-pointer"
                  style={{
                    boxShadow: `0 10px 30px ${withAlpha(dominantColor, 0.38)}`
                  }}
                  title={isPlaying ? 'Pause' : 'Play'}
                >
                  {isPlaying ? (
                    <Pause className="w-7 h-7 fill-black" />
                  ) : (
                    <Play className="w-7 h-7 fill-black translate-x-0.5" />
                  )}
                </button>

                <button
                  type="button"
                  onClick={onNextTrack}
                  className="p-2.5 rounded-full text-white/85 hover:text-white hover:bg-white/10 transition-all hover:scale-110 active:scale-90 cursor-pointer"
                  title="Next Track"
                >
                  <SkipForward className="w-6 h-6 fill-current" />
                </button>

                <button
                  type="button"
                  onClick={() => {
                    WatchSoundService.playTick(1.0);
                    setRepeatMode(AudioEngine.toggleRepeat());
                  }}
                  className={`p-2.5 rounded-full transition-all active:scale-90 cursor-pointer ${
                    repeatMode !== 'off' ? 'text-lumen-cyan bg-lumen-cyan/15' : 'text-white/45 hover:text-white hover:bg-white/5'
                  }`}
                  title={`Repeat: ${repeatMode === 'off' ? 'Off' : repeatMode === 'all' ? 'All' : 'One'}`}
                >
                  {repeatMode === 'one' ? (
                    <Repeat1 className="w-4 h-4 sm:w-[18px] sm:h-[18px]" />
                  ) : (
                    <Repeat className="w-4 h-4 sm:w-[18px] sm:h-[18px]" />
                  )}
                </button>
              </div>

              {/* Tidy Single Liquid Glass Bottom Action Bar */}
              <div className="mt-5 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-full bg-white/[0.06] border border-white/15 backdrop-blur-xl shadow-xl">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (currentTrack) {
                      WatchSoundService.playTick(1.1);
                      LikedService.toggleLike(currentTrack);
                      setLikeTick(t => t + 1);
                    }
                  }}
                  className="p-2.5 rounded-full hover:bg-white/10 text-white/75 hover:text-rose-400 transition-all active:scale-90 cursor-pointer"
                  title={currentTrack && LikedService.isLiked(currentTrack.id) ? 'Unlike Song' : 'Like Song'}
                >
                  <Heart className={`w-4 h-4 ${currentTrack && LikedService.isLiked(currentTrack.id) ? 'text-rose-500 fill-rose-500' : ''}`} />
                </button>

                <div className="w-[1px] h-4 bg-white/10" />

                <button
                  type="button"
                  onClick={onToggleStage}
                  className="flex items-center gap-1.5 px-4 py-1.5 rounded-full hover:bg-white/10 text-xs font-semibold text-white/90 hover:text-white transition-all active:scale-95 cursor-pointer"
                >
                  <AlignLeft className="w-3.5 h-3.5 text-lumen-cyan" />
                  <span>Lyrics</span>
                </button>

                {currentTrack && (
                  <>
                    <div className="w-[1px] h-4 bg-white/10" />
                    <MixNextButton dominantColor={dominantColor} compact showLabel />
                  </>
                )}

                {onOpenAddToPlaylist && currentTrack && (
                  <>
                    <div className="w-[1px] h-4 bg-white/10" />
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenAddToPlaylist(currentTrack);
                      }}
                      className="p-2.5 rounded-full hover:bg-white/10 text-white/75 hover:text-white transition-all active:scale-90 cursor-pointer"
                      title="Add to Playlist"
                    >
                      <FolderPlus className="w-4 h-4" />
                    </button>
                  </>
                )}

                {currentTrack && onShareTrack && (
                  <>
                    <div className="w-[1px] h-4 bg-white/10" />
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onShareTrack(currentTrack);
                      }}
                      className="p-2.5 rounded-full hover:bg-white/10 text-white/75 hover:text-lumen-cyan transition-all active:scale-90 cursor-pointer"
                      title="Share Song with Friends"
                    >
                      <Share2 className="w-4 h-4" />
                    </button>
                  </>
                )}

                {onOpenQueue && (
                  <>
                    <div className="w-[1px] h-4 bg-white/10" />
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenQueue();
                      }}
                      className="p-2.5 rounded-full hover:bg-white/10 text-white/75 hover:text-lumen-cyan transition-all active:scale-90 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-lumen-cyan"
                      title="Play Queue & Autoplay"
                      aria-label="Open play queue"
                    >
                      <ListMusic className="w-4 h-4 text-lumen-cyan" />
                    </button>
                  </>
                )}

                <div className="w-[1px] h-4 bg-white/10" />
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleAlwaysShowControls();
                  }}
                  aria-pressed={alwaysShowControls}
                  aria-label={alwaysShowControls ? 'Allow player controls to auto-hide' : 'Always show player controls'}
                  title={alwaysShowControls ? 'Controls pinned (click to auto-hide)' : 'Auto-hide after 5s (click to pin controls)'}
                  className={`px-2.5 py-1.5 rounded-full text-[11px] font-semibold transition-all active:scale-90 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-lumen-cyan ${
                    alwaysShowControls
                      ? 'bg-lumen-cyan/20 text-lumen-cyan'
                      : 'text-white/65 hover:text-white hover:bg-white/10'
                  }`}
                >
                  {alwaysShowControls ? 'Pinned' : 'Auto-hide'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* STAGE 2: CLEAN APPLE MUSIC STYLE KARAOKE (ORIGINAL DESKTOP LYRICS SYSTEM) */}
        {activeStage === 'lyrics' && (
          <div
            onClick={onToggleStage}
            className="w-full h-full flex flex-col items-center justify-center text-center px-4 sm:px-12 animate-fadeIn select-none relative z-10 cursor-pointer"
            title="Click anywhere to return to Album Cover"
          >
            {currentSungLine ? (
              <div key={currentSungLine} className="relative z-10 flex flex-col items-center justify-center max-w-4xl px-4 animate-fadeIn transition-all duration-300">
                {prevSungLine && (
                  <p className="font-syne text-sm sm:text-base md:text-lg font-semibold text-white/40 tracking-tight mb-3 transition-all duration-300 max-w-2xl line-clamp-2">
                    {prevSungLine}
                  </p>
                )}

                <div className="py-2 sm:py-3">
                  <h1
                    className={`font-syne font-black tracking-tight leading-snug select-none text-white max-w-3xl ${
                      currentSungLine.length > 50
                        ? 'text-xl sm:text-2xl md:text-3xl lg:text-4xl'
                        : currentSungLine.length > 25
                        ? 'text-2xl sm:text-3xl md:text-4xl lg:text-5xl'
                        : 'text-3xl sm:text-4xl md:text-5xl lg:text-6xl'
                    }`}
                    style={{
                      textShadow: `0 0 24px rgba(255, 255, 255, 0.5), 0 0 50px ${withAlpha(dominantColor, 0.55)}`
                    }}
                  >
                    {currentSungLine}
                  </h1>
                </div>

                {nextSungLine && (
                  <p className="font-syne text-sm sm:text-base md:text-lg font-semibold text-white/40 tracking-tight mt-3 transition-all duration-300 max-w-2xl line-clamp-2">
                    {nextSungLine}
                  </p>
                )}
              </div>
            ) : lyrics && lyrics.length > 0 ? (
              <div className="relative z-10 flex flex-col items-center justify-center animate-pulse">
                <Music
                  className="w-14 h-14 mb-3"
                  style={{ color: dominantColor, filter: `drop-shadow(0 0 15px ${withAlpha(dominantColor, 0.7)})` }}
                />
                <span
                  className="text-xl sm:text-2xl font-black tracking-wider font-syne uppercase text-white"
                  style={{ textShadow: `0 0 20px ${withAlpha(dominantColor, 0.6)}` }}
                >
                  Listening...
                </span>
              </div>
            ) : (
              <div className="relative z-10 flex flex-col items-center justify-center text-white/40">
                <Music className="w-12 h-12 mb-2.5 opacity-30 text-lumen-cyan" />
                <span className="text-sm font-medium font-syne">Instrumental or Syncing Lyrics...</span>
              </div>
            )}

            <div className="relative z-10 mt-10" onClick={(e) => { e.stopPropagation(); onToggleStage(); }}>
              <button
                type="button"
                className="flex items-center gap-2 px-5 py-2 rounded-full bg-white/10 hover:bg-white/20 border border-white/20 text-xs font-semibold text-white/90 hover:text-white transition-all shadow-lg hover:scale-105 active:scale-95 cursor-pointer"
                style={{
                  boxShadow: `0 0 16px ${withAlpha(dominantColor, 0.35)}`
                }}
              >
                <Disc3 className="w-3.5 h-3.5 text-lumen-cyan" />
                <span>Show Artwork</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
