import React, { useState, useEffect, useRef } from 'react';
import { 
  X, 
  Trash2, 
  Play, 
  Disc3, 
  Music, 
  Sparkles, 
  Plus, 
  ArrowLeft,
  Check, 
  ChevronLeft, 
  ChevronRight,
  ListMusic,
  GripVertical,
  ArrowUp,
  ArrowDown,
  ListStart,
  ThumbsDown,
  Infinity as InfinityIcon,
  Search,
  Loader2
} from 'lucide-react';
import { Track } from '../../types/music';
import { AudioEngine } from '../../services/audioEngine';
import { AutoplayQueueItem } from '../../services/autoplayEngine';
import { StreamingService } from '../../services/streamingService';
import { ArtistService } from '../../services/artistService';
import { WatchSoundService } from '../../services/watchSoundService';
import { CoverImage } from '../common/CoverImage';
import { useSuppressMiniPlayer } from '../../services/uiOverlayRegistry';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  currentTrack: Track | null;
  dominantColor: string;
  onPlayTrack: (track: Track) => void;
  onSaveQueueAsPlaylist: (tracks: Track[]) => void;
}

function formatDuration(sec: number): string {
  if (!sec || isNaN(sec)) return '--:--';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

export const QueueDrawer: React.FC<Props> = ({
  isOpen,
  onClose,
  currentTrack,
  dominantColor,
  onPlayTrack,
  onSaveQueueAsPlaylist
}) => {
  const [priorityQueue, setPriorityQueue] = useState<Track[]>([]);
  const [upcomingContext, setUpcomingContext] = useState<Track[]>([]);
  const [autoplayQueue, setAutoplayQueue] = useState<AutoplayQueueItem[]>(() => AudioEngine.getAutoplayQueue());
  const [autoplayEnabled, setAutoplayEnabled] = useState<boolean>(() => AudioEngine.isAutoplayEnabled());
  const [viewMode, setViewMode] = useState<'queue' | 'addSongs'>('queue');
  const [draggedPriorityIdx, setDraggedPriorityIdx] = useState<number | null>(null);
  const [draggedContextIdx, setDraggedContextIdx] = useState<number | null>(null);

  useSuppressMiniPlayer(isOpen, 'queue-drawer-modal');
  
  // Carousel state
  const [suggestedPool, setSuggestedPool] = useState<Track[]>([]);
  const [activeCardIndex, setActiveCardIndex] = useState(0);
  const [addedTracks, setAddedTracks] = useState<Set<string>>(new Set());
  const [carouselSearchOpen, setCarouselSearchOpen] = useState(false);
  const [carouselSearchQuery, setCarouselSearchQuery] = useState('');
  const [carouselSearchResults, setCarouselSearchResults] = useState<Track[]>([]);
  const [isCarouselSearching, setIsCarouselSearching] = useState(false);
  const carouselContainerRef = useRef<HTMLDivElement | null>(null);
  const carouselSearchInputRef = useRef<HTMLInputElement | null>(null);
  const carouselSearchAbortRef = useRef<AbortController | null>(null);

  // Refresh queue lists
  const refreshQueues = () => {
    setPriorityQueue(AudioEngine.getPriorityQueue());
    setUpcomingContext(AudioEngine.getUpcomingContextQueue());
    setAutoplayQueue(AudioEngine.getAutoplayQueue());
    setAutoplayEnabled(AudioEngine.isAutoplayEnabled());
  };

  const handleToggleAutoplay = () => {
    const next = !autoplayEnabled;
    WatchSoundService.playTick(next ? 1.2 : 0.9);
    setAutoplayEnabled(next);
    AudioEngine.setAutoplayEnabled(next);
    refreshQueues();
  };

  const handleReorderPriority = (from: number, to: number) => {
    if (from < 0 || from >= priorityQueue.length || to < 0 || to >= priorityQueue.length) return;
    AudioEngine.reorderPriorityQueue(from, to);
    WatchSoundService.playTick(1.1);
    refreshQueues();
  };

  const handleReorderContext = (from: number, to: number) => {
    if (from < 0 || from >= upcomingContext.length || to < 0 || to >= upcomingContext.length) return;
    AudioEngine.reorderUpcomingContext(from, to);
    WatchSoundService.playTick(1.1);
    refreshQueues();
  };

  const handlePromoteToNext = (idx: number) => {
    AudioEngine.promoteToPriority(idx);
    WatchSoundService.playTick(1.2);
    refreshQueues();
  };

  useEffect(() => {
    if (isOpen) {
      refreshQueues();
      // Load context-aware suggestions anchored to currentTrack & user's taste
      StreamingService.getQueueRecommendations(
        currentTrack, 
        [...priorityQueue, ...upcomingContext], 
        24
      ).then(pool => {
        setSuggestedPool(pool);
      });
    } else {
      setViewMode('queue');
      setCarouselSearchOpen(false);
      setCarouselSearchQuery('');
      setCarouselSearchResults([]);
    }
    const unsub = AudioEngine.onQueueChange(() => {
      refreshQueues();
    });
    return unsub;
  }, [isOpen, currentTrack]);

  // Carousel inline search powered by the exact same ArtistService progressive search & ranking engine
  useEffect(() => {
    const trimmed = carouselSearchQuery.trim();
    if (!trimmed) {
      setCarouselSearchResults([]);
      setIsCarouselSearching(false);
      return;
    }

    const instant = ArtistService.searchInstantLocal(trimmed);
    if (instant.tracks.length > 0) {
      setCarouselSearchResults(instant.tracks.slice(0, 30));
      setActiveCardIndex(0);
    }

    if (carouselSearchAbortRef.current) {
      carouselSearchAbortRef.current.abort();
    }
    const controller = new AbortController();
    carouselSearchAbortRef.current = controller;

    setIsCarouselSearching(true);
    const timer = setTimeout(() => {
      ArtistService.searchProgressive(
        trimmed,
        (partial, isFinal) => {
          if (controller.signal.aborted) return;
          if (partial.tracks.length > 0) {
            setCarouselSearchResults(partial.tracks.slice(0, 30));
            setActiveCardIndex((prev) => (prev >= partial.tracks.length ? 0 : prev));
          } else if (isFinal) {
            setCarouselSearchResults([]);
            setActiveCardIndex(0);
          }
          if (isFinal) setIsCarouselSearching(false);
        },
        controller.signal
      ).catch(() => {
        if (!controller.signal.aborted) setIsCarouselSearching(false);
      });
    }, 85);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [carouselSearchQuery]);

  if (!isOpen) return null;

  const isSearchingMode = carouselSearchQuery.trim().length > 0;
  const activePool = isSearchingMode ? carouselSearchResults : suggestedPool;

  const totalUpcoming = priorityQueue.length + upcomingContext.length;

  const handleClearAll = () => {
    AudioEngine.clearUpcomingQueue();
    refreshQueues();
  };

  const handleRemovePriority = (idx: number) => {
    AudioEngine.removeFromPriorityQueue(idx);
    refreshQueues();
  };

  const handleRemoveContext = (idx: number) => {
    AudioEngine.removeFromUpcomingContext(idx);
    refreshQueues();
  };

  const handleSaveAsPlaylist = () => {
    const allQueue = [];
    if (currentTrack) allQueue.push(currentTrack);
    allQueue.push(...priorityQueue);
    allQueue.push(...upcomingContext);
    if (allQueue.length > 0) {
      onSaveQueueAsPlaylist(allQueue);
      onClose();
    }
  };

  const handleAddSongToQueue = (track: Track) => {
    AudioEngine.addToQueue(track);
    WatchSoundService.playTick(1.2);
    setAddedTracks(prev => new Set(prev).add(track.id));
    refreshQueues();
  };

  // Scroll carousel with mechanical watch crown sound effect
  const handleScrollToCard = (newIndex: number) => {
    if (newIndex < 0 || newIndex >= activePool.length) return;
    if (newIndex !== activeCardIndex) {
      WatchSoundService.playTick(1.0);
      setActiveCardIndex(newIndex);
    }
  };

  const handleWheelCarousel = (e: React.WheelEvent) => {
    if (Math.abs(e.deltaX) > 10 || Math.abs(e.deltaY) > 10) {
      const delta = e.deltaX !== 0 ? e.deltaX : e.deltaY;
      if (delta > 0 && activeCardIndex < activePool.length - 1) {
        handleScrollToCard(activeCardIndex + 1);
      } else if (delta < 0 && activeCardIndex > 0) {
        handleScrollToCard(activeCardIndex - 1);
      }
    }
  };

  return (
    <div 
      onClick={onClose}
      className="fixed inset-0 z-[80] bg-black/75 backdrop-blur-md flex justify-end select-none animate-fadeIn sm:p-4"
    >
      <div 
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:w-[460px] h-full sm:h-[calc(100vh-2rem)] rounded-none sm:rounded-3xl bg-gradient-to-br from-white/[0.14] via-white/[0.05] to-black/90 border-l sm:border border-white/20 backdrop-blur-3xl shadow-2xl flex flex-col overflow-hidden relative"
        style={{
          boxShadow: `0 25px 70px rgba(0, 0, 0, 0.95), inset 0 1.5px 1.5px 0 rgba(255, 255, 255, 0.35), 0 0 30px -5px ${dominantColor}40`
        }}
      >
        {/* Ambient Top Glow */}
        <div 
          className="pointer-events-none absolute w-80 h-80 -top-20 -right-20 rounded-full blur-[100px] opacity-25"
          style={{ backgroundColor: dominantColor }}
        />

        {/* Header Bar */}
        <div className="flex items-center justify-between p-5 border-b border-white/10 relative z-10 flex-shrink-0">
          <div className="flex items-center gap-2.5">
            {viewMode === 'addSongs' ? (
              <button
                onClick={() => setViewMode('queue')}
                className="p-1.5 rounded-full bg-white/10 hover:bg-white/20 text-white transition-colors flex items-center justify-center mr-1"
                title="Back to Queue"
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
            ) : (
              <ListMusic className="w-5 h-5 text-lumen-cyan" />
            )}
            <div>
              <h3 className="text-base font-bold text-white tracking-tight">
                {viewMode === 'addSongs' ? 'Add Songs to Queue' : 'Play Queue'}
              </h3>
              <p className="text-[10px] font-mono text-white/50">
                {viewMode === 'addSongs' 
                  ? 'Browse verified tracks' 
                  : `${totalUpcoming} tracks upcoming`}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {viewMode === 'queue' && totalUpcoming > 0 && (
              <button
                onClick={handleClearAll}
                className="px-2.5 py-1 rounded-lg bg-white/5 hover:bg-red-500/20 text-[11px] text-white/60 hover:text-red-400 border border-white/10 transition-colors"
              >
                Clear
              </button>
            )}
            <button
              onClick={onClose}
              className="p-1.5 rounded-full bg-white/10 hover:bg-white/20 text-white/70 hover:text-white transition-colors"
              title="Close Queue"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* VIEW MODE 1: 3D COVER FLOW CAROUSEL TO ADD SONGS WITH MECHANICAL WATCH TICK SOUND */}
        {viewMode === 'addSongs' ? (
          <div 
            onWheel={handleWheelCarousel}
            className="flex-1 flex flex-col items-center justify-between p-6 relative z-10 overflow-hidden"
          >
            {/* Top Carousel Counter + Inline Search Bar */}
            <div className="w-full space-y-2.5">
              <div className="flex items-center justify-between w-full text-xs font-mono text-white/50 px-2">
                <span className="flex items-center gap-1.5 text-lumen-cyan">
                  {isSearchingMode ? (
                    <Search className="w-3.5 h-3.5" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5" />
                  )}
                  <span>{isSearchingMode ? 'Search Results' : 'Recommended Curations'}</span>
                </span>
                <span>
                  {activePool.length > 0 ? `${Math.min(activeCardIndex + 1, activePool.length)} / ${activePool.length}` : '0 / 0'}
                </span>
              </div>

              {carouselSearchOpen && (
                <div className="relative flex items-center w-full">
                  <Search className="w-3.5 h-3.5 text-lumen-cyan absolute left-3.5 pointer-events-none" />
                  <input
                    ref={carouselSearchInputRef}
                    type="text"
                    value={carouselSearchQuery}
                    onChange={(e) => {
                      setCarouselSearchQuery(e.target.value);
                      setActiveCardIndex(0);
                    }}
                    placeholder="Search song, artist, or song by artist..."
                    className="w-full pl-9 pr-9 py-2.5 rounded-2xl bg-white/[0.08] border border-white/20 text-xs text-white placeholder-white/40 focus:outline-none focus:border-lumen-cyan/70 backdrop-blur-xl transition-colors"
                  />
                  {isCarouselSearching ? (
                    <Loader2 className="w-3.5 h-3.5 text-lumen-cyan animate-spin absolute right-3" />
                  ) : carouselSearchQuery ? (
                    <button
                      type="button"
                      onClick={() => {
                        setCarouselSearchQuery('');
                        setActiveCardIndex(0);
                        carouselSearchInputRef.current?.focus();
                      }}
                      className="p-1 rounded-full bg-white/10 hover:bg-white/20 text-white/70 absolute right-2.5 cursor-pointer"
                      title="Clear search"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  ) : null}
                </div>
              )}
            </div>

            {/* 3D Liquid Glass Cover Flow Reel */}
            <div 
              ref={carouselContainerRef}
              className="w-full flex-1 flex items-center justify-center relative perspective-[1000px] my-4"
            >
              {activePool.length > 0 ? (
                <div className="relative w-64 h-80 flex items-center justify-center">
                  {/* Surrounding ghost cards for 3D depth */}
                  {activePool.map((track, idx) => {
                    const offset = idx - activeCardIndex;
                    if (Math.abs(offset) > 2) return null;

                    const isCurrent = offset === 0;
                    const rotateY = offset * -25;
                    const translateX = offset * 90;
                    const translateZ = -Math.abs(offset) * 110;
                    const scale = isCurrent ? 1 : 0.82;
                    const opacity = isCurrent ? 1 : Math.max(0.2, 0.65 - Math.abs(offset) * 0.25);

                    return (
                      <div
                        key={track.id}
                        onClick={() => handleScrollToCard(idx)}
                        style={{
                          transform: `translateX(${translateX}px) translateZ(${translateZ}px) rotateY(${rotateY}deg) scale(${scale})`,
                          opacity,
                          zIndex: 20 - Math.abs(offset)
                        }}
                        className={`absolute w-56 sm:w-60 rounded-3xl p-4 bg-gradient-to-br from-white/[0.18] via-white/[0.06] to-black/80 border border-white/30 backdrop-blur-2xl shadow-2xl transition-all duration-300 flex flex-col items-center text-center cursor-pointer ${
                          isCurrent ? 'ring-2 ring-lumen-cyan/50 shadow-cyan-500/20' : ''
                        }`}
                      >
                        {/* Artwork */}
                        <div 
                          className="w-40 h-40 rounded-2xl overflow-hidden shadow-2xl border border-white/20 mb-2 relative flex-shrink-0"
                          style={{ boxShadow: `0 15px 35px -5px ${dominantColor}50` }}
                        >
                          <CoverImage 
                            src={track.artworkUrl} 
                            alt={track.title} 
                            title={track.title}
                            artist={track.artist}
                            album={track.album}
                            size={300}
                            className="w-full h-full object-cover" 
                          />
                        </div>

                        <span className="text-[9px] font-mono tracking-wider uppercase px-2 py-0.5 rounded-full bg-lumen-cyan/15 text-lumen-cyan border border-lumen-cyan/30 mb-1 max-w-[90%] truncate">
                          {isSearchingMode
                            ? idx === 0
                              ? 'Top Search Match'
                              : `Result #${idx + 1}`
                            : currentTrack?.artist
                              ? `Kindred to ${currentTrack.artist}`
                              : 'Taste Engine Match'}
                        </span>

                        <h4 className="text-sm font-bold text-white tracking-tight truncate w-full px-1" title={track.title}>
                          {track.title}
                        </h4>
                        <p className="text-xs text-white/60 truncate w-full px-1 mt-0.5">
                          {track.artist}
                        </p>
                        <span className="text-[10px] font-mono text-white/40 mt-1">
                          {formatDuration(track.duration)}
                        </span>

                        {/* 1-Tap Add to Queue Button */}
                        {isCurrent && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              handleAddSongToQueue(track);
                            }}
                            className={`mt-4 w-full py-2 px-4 rounded-full font-bold text-xs flex items-center justify-center gap-1.5 transition-all shadow-lg active:scale-95 ${
                              addedTracks.has(track.id)
                                ? 'bg-emerald-500 text-black'
                                : 'bg-lumen-cyan text-black hover:scale-105'
                            }`}
                          >
                            {addedTracks.has(track.id) ? (
                              <>
                                <Check className="w-3.5 h-3.5 stroke-[3]" />
                                <span>In Queue</span>
                              </>
                            ) : (
                              <>
                                <Plus className="w-3.5 h-3.5 stroke-[3]" />
                                <span>Add to Queue</span>
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center text-white/40">
                  {isSearchingMode && !isCarouselSearching ? (
                    <>
                      <Search className="w-7 h-7 text-white/30 mb-2" />
                      <span className="text-xs font-mono">No matching songs found</span>
                    </>
                  ) : (
                    <>
                      <Disc3 className="w-8 h-8 animate-spin text-lumen-cyan mb-2" />
                      <span className="text-xs font-mono">
                        {isSearchingMode ? 'Searching songs...' : 'Loading recommendations...'}
                      </span>
                    </>
                  )}
                </div>
              )}
            </div>

            {/* Stepper controls with Search button centered between Prev and Next */}
            <div className="w-full flex items-center justify-between gap-2 pt-2 border-t border-white/10">
              <button
                onClick={() => handleScrollToCard(activeCardIndex - 1)}
                disabled={activeCardIndex <= 0}
                className="p-2 rounded-full bg-white/10 hover:bg-white/20 text-white disabled:opacity-30 transition-all flex items-center gap-1 text-xs font-mono cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
                <span className="hidden sm:inline">Prev</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  const nextOpen = !carouselSearchOpen;
                  setCarouselSearchOpen(nextOpen);
                  WatchSoundService.playTick(1.1);
                  if (nextOpen) {
                    setTimeout(() => carouselSearchInputRef.current?.focus(), 60);
                  } else {
                    setCarouselSearchQuery('');
                    setActiveCardIndex(0);
                  }
                }}
                className={`px-3.5 py-2 rounded-full border transition-all flex items-center gap-1.5 text-xs font-bold cursor-pointer active:scale-95 ${
                  carouselSearchOpen
                    ? 'bg-lumen-cyan text-black border-lumen-cyan shadow-[0_0_18px_rgba(6,182,212,0.45)]'
                    : 'bg-white/10 hover:bg-white/20 text-white border-white/15'
                }`}
                title="Search songs to add to queue"
              >
                <Search className="w-3.5 h-3.5" />
                <span>Search</span>
              </button>

              <button
                onClick={() => handleScrollToCard(activeCardIndex + 1)}
                disabled={activeCardIndex >= activePool.length - 1}
                className="p-2 rounded-full bg-white/10 hover:bg-white/20 text-white disabled:opacity-30 transition-all flex items-center gap-1 text-xs font-mono cursor-pointer"
              >
                <span className="hidden sm:inline">Next</span>
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>

            {/* Return to Queue Button */}
            <button
              onClick={() => setViewMode('queue')}
              className="w-full mt-3 mb-6 py-3 rounded-xl bg-white/15 hover:bg-white/25 active:scale-95 text-white text-xs font-bold transition-all text-center border border-white/10 shadow-lg"
            >
              Done & Return to Queue
            </button>
          </div>
        ) : (
          /* VIEW MODE 2: STANDARD PLAY QUEUE LIST */
          <>
            <div className="flex-1 overflow-y-auto no-scrollbar p-5 space-y-6 relative z-10">
              {/* NOW PLAYING SECTION */}
              {currentTrack && (
                <div>
                  <h4 className="text-[10px] font-mono uppercase tracking-widest text-lumen-cyan mb-2.5 flex items-center gap-1.5">
                    <Disc3 className="w-3.5 h-3.5 animate-spin" />
                    <span>Now Playing</span>
                  </h4>
                  <div className="flex items-center gap-3 p-3 rounded-2xl bg-white/[0.08] border border-white/15 shadow-lg">
                    <div className="w-12 h-12 rounded-xl overflow-hidden bg-black/60 flex-shrink-0 shadow-md">
                      <CoverImage 
                        src={currentTrack.artworkUrl} 
                        alt={currentTrack.title} 
                        title={currentTrack.title}
                        artist={currentTrack.artist}
                        album={currentTrack.album}
                        size={150}
                        className="w-full h-full object-cover" 
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      <h5 className="text-xs font-bold text-white truncate">{currentTrack.title}</h5>
                      <p className="text-[11px] text-white/60 truncate">{currentTrack.artist}</p>
                    </div>
                    <span className="text-xs font-mono text-lumen-cyan font-bold">
                      {formatDuration(currentTrack.duration)}
                    </span>
                  </div>
                </div>
              )}

              {/* USER QUEUED (NEXT IN QUEUE) */}
              {priorityQueue.length > 0 && (
                <div>
                  <h4 className="text-[10px] font-mono uppercase tracking-widest text-white/50 mb-2.5 flex items-center justify-between">
                    <span className="flex items-center gap-1.5 text-lumen-cyan">
                      <span>Up Next ({priorityQueue.length})</span>
                    </span>
                    <button
                      onClick={handleClearAll}
                      className="text-[9px] text-white/40 hover:text-red-400 font-normal transition-colors"
                    >
                      Clear Queue
                    </button>
                  </h4>
                  <div className="space-y-1.5">
                    {priorityQueue.map((track, idx) => (
                      <div
                        key={`priority-${track.id}-${idx}`}
                        draggable
                        onDragStart={(e) => {
                          e.dataTransfer.setData('text/plain', String(idx));
                          setDraggedPriorityIdx(idx);
                        }}
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={(e) => {
                          e.preventDefault();
                          const from = draggedPriorityIdx ?? parseInt(e.dataTransfer.getData('text/plain'), 10);
                          if (!isNaN(from) && from !== idx) {
                            handleReorderPriority(from, idx);
                          }
                          setDraggedPriorityIdx(null);
                        }}
                        className={`group flex items-center justify-between p-2.5 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 transition-all ${
                          draggedPriorityIdx === idx ? 'opacity-40 border-lumen-cyan border-dashed' : ''
                        }`}
                      >
                        {/* Drag Handle & Up/Down Steppers */}
                        <div className="flex items-center gap-0.5 mr-1.5 flex-shrink-0">
                          <div 
                            className="p-1 cursor-grab active:cursor-grabbing text-white/30 hover:text-lumen-cyan transition-colors" 
                            title="Drag to reorder"
                          >
                            <GripVertical className="w-3.5 h-3.5" />
                          </div>
                          <div className="flex flex-col">
                            {idx > 0 && (
                              <button 
                                onClick={(e) => { e.stopPropagation(); handleReorderPriority(idx, idx - 1); }}
                                className="p-0.5 text-white/50 hover:text-white"
                                title="Move Up"
                              >
                                <ArrowUp className="w-2.5 h-2.5" />
                              </button>
                            )}
                            {idx < priorityQueue.length - 1 && (
                              <button 
                                onClick={(e) => { e.stopPropagation(); handleReorderPriority(idx, idx + 1); }}
                                className="p-0.5 text-white/50 hover:text-white"
                                title="Move Down"
                              >
                                <ArrowDown className="w-2.5 h-2.5" />
                              </button>
                            )}
                          </div>
                        </div>

                        <div 
                          onClick={() => onPlayTrack(track)}
                          className="flex items-center gap-2.5 min-w-0 flex-1 cursor-pointer"
                        >
                          <div className="w-8 h-8 rounded-lg overflow-hidden bg-black/60 flex-shrink-0">
                            <CoverImage 
                              src={track.artworkUrl} 
                              alt={track.title} 
                              title={track.title}
                              artist={track.artist}
                              album={track.album}
                              size={100}
                              className="w-full h-full object-cover" 
                            />
                          </div>
                          <div className="min-w-0 flex-1">
                            <h5 className="text-xs font-semibold text-white/90 truncate">{track.title}</h5>
                            <p className="text-[10px] text-white/50 truncate">{track.artist}</p>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 ml-2">
                          <span className="text-[10px] font-mono text-white/40">
                            {formatDuration(track.duration)}
                          </span>
                          <button
                            onClick={() => handleRemovePriority(idx)}
                            className="p-1 text-white/40 hover:text-red-400 opacity-80 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity"
                            title="Remove from queue"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* CONTEXT QUEUE (FROM ALBUM OR PLAYLIST) */}
              {upcomingContext.length > 0 && (
                <div>
                  <h4 className="text-[10px] font-mono uppercase tracking-widest text-white/50 mb-2.5 flex items-center justify-between">
                    <span>Next From Source ({upcomingContext.length})</span>
                  </h4>
                  <div className="space-y-1.5">
                    {upcomingContext.map((track, idx) => (
                      <div
                        key={`context-${track.id}-${idx}`}
                        draggable
                        onDragStart={(e) => {
                          e.dataTransfer.setData('text/plain', String(idx));
                          setDraggedContextIdx(idx);
                        }}
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={(e) => {
                          e.preventDefault();
                          const from = draggedContextIdx ?? parseInt(e.dataTransfer.getData('text/plain'), 10);
                          if (!isNaN(from) && from !== idx) {
                            handleReorderContext(from, idx);
                          }
                          setDraggedContextIdx(null);
                        }}
                        className={`group flex items-center justify-between p-2.5 rounded-xl hover:bg-white/[0.06] border border-transparent hover:border-white/10 transition-all ${
                          draggedContextIdx === idx ? 'opacity-40 border-lumen-cyan border-dashed' : ''
                        }`}
                      >
                        {/* Drag Handle & Up/Down Steppers */}
                        <div className="flex items-center gap-0.5 mr-1.5 flex-shrink-0">
                          <div 
                            className="p-1 cursor-grab active:cursor-grabbing text-white/20 hover:text-white/60 transition-colors" 
                            title="Drag to reorder"
                          >
                            <GripVertical className="w-3.5 h-3.5" />
                          </div>
                          <div className="flex flex-col">
                            {idx > 0 && (
                              <button 
                                onClick={(e) => { e.stopPropagation(); handleReorderContext(idx, idx - 1); }}
                                className="p-0.5 text-white/50 hover:text-white"
                                title="Move Up"
                              >
                                <ArrowUp className="w-2.5 h-2.5" />
                              </button>
                            )}
                            {idx < upcomingContext.length - 1 && (
                              <button 
                                onClick={(e) => { e.stopPropagation(); handleReorderContext(idx, idx + 1); }}
                                className="p-0.5 text-white/50 hover:text-white"
                                title="Move Down"
                              >
                                <ArrowDown className="w-2.5 h-2.5" />
                              </button>
                            )}
                          </div>
                        </div>

                        <div 
                          onClick={() => onPlayTrack(track)}
                          className="flex items-center gap-2.5 min-w-0 flex-1 cursor-pointer"
                        >
                          <div className="w-8 h-8 rounded-lg overflow-hidden bg-black/60 flex-shrink-0">
                            <CoverImage 
                              src={track.artworkUrl} 
                              alt={track.title} 
                              title={track.title}
                              artist={track.artist}
                              album={track.album}
                              size={100}
                              className="w-full h-full object-cover" 
                            />
                          </div>
                          <div className="min-w-0 flex-1">
                            <h5 className="text-xs font-semibold text-white/90 truncate">{track.title}</h5>
                            <p className="text-[10px] text-white/50 truncate">{track.artist}</p>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 ml-2">
                          <button
                            onClick={(e) => { e.stopPropagation(); handlePromoteToNext(idx); }}
                            className="p-1 text-white/50 hover:text-lumen-cyan opacity-80 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity"
                            title="Play Next in Queue"
                          >
                            <ListStart className="w-3.5 h-3.5" />
                          </button>
                          <span className="text-[10px] font-mono text-white/40">
                            {formatDuration(track.duration)}
                          </span>
                          <button
                            onClick={() => handleRemoveContext(idx)}
                            className="p-1 text-white/40 hover:text-red-400 opacity-80 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity"
                            title="Remove from upcoming"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* PERSONALIZED AUTOPLAY SECTION (SEPARATE FROM USER EXPLICIT QUEUE) */}
              <div className="pt-2 border-t border-white/10">
                <div className="flex items-center justify-between mb-2.5">
                  <div className="flex items-center gap-1.5">
                    <InfinityIcon className={`w-3.5 h-3.5 ${autoplayEnabled ? 'text-lumen-cyan' : 'text-white/35'}`} />
                    <div>
                      <h4 className="text-[10px] font-mono uppercase tracking-widest text-white/80 font-bold">
                        Autoplay · Recommended for you
                      </h4>
                      <p className="text-[10px] text-white/40">
                        {autoplayEnabled
                          ? 'Plays after your queue finishes based on your session & taste'
                          : 'Off — playback stops at the end of your queue'}
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={handleToggleAutoplay}
                    className={`relative w-10 h-5 rounded-full transition-colors cursor-pointer flex-shrink-0 border ${
                      autoplayEnabled
                        ? 'bg-lumen-cyan/80 border-lumen-cyan'
                        : 'bg-white/10 border-white/20'
                    }`}
                    title={autoplayEnabled ? 'Disable Personalized Autoplay' : 'Enable Personalized Autoplay'}
                  >
                    <span
                      className={`absolute top-0.5 w-3.5 h-3.5 rounded-full bg-white shadow transition-transform ${
                        autoplayEnabled ? 'translate-x-5 left-0' : 'translate-x-0.5 left-0'
                      }`}
                    />
                  </button>
                </div>

                {autoplayEnabled ? (
                  autoplayQueue.length > 0 ? (
                    <div className="space-y-1.5">
                      {autoplayQueue.map((item, idx) => (
                        <div
                          key={`auto-${item.recordingKey}-${idx}`}
                          className="group flex items-center justify-between p-2.5 rounded-xl bg-white/[0.03] hover:bg-white/[0.07] border border-white/[0.06] hover:border-white/15 transition-all"
                        >
                          <div
                            onClick={() => onPlayTrack(item.track)}
                            className="flex items-center gap-2.5 min-w-0 flex-1 cursor-pointer"
                          >
                            <div className="w-9 h-9 rounded-lg overflow-hidden bg-black/60 flex-shrink-0 border border-white/10">
                              <CoverImage
                                src={item.track.artworkUrl}
                                alt={item.track.title}
                                title={item.track.title}
                                artist={item.track.artist}
                                album={item.track.album}
                                size={100}
                                className="w-full h-full object-cover"
                              />
                            </div>
                            <div className="min-w-0 flex-1">
                              <h5 className="text-xs font-semibold text-white/90 truncate">{item.track.title}</h5>
                              <p className="text-[10px] text-white/50 truncate">{item.track.artist}</p>
                              <span className="inline-block mt-0.5 text-[9px] font-mono px-1.5 py-0.2 rounded bg-lumen-cyan/10 text-lumen-cyan/90 border border-lumen-cyan/20 truncate max-w-full">
                                {item.reason}
                              </span>
                            </div>
                          </div>

                          <div className="flex items-center gap-1 ml-2 flex-shrink-0">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                WatchSoundService.playTick(1.1);
                                AudioEngine.playNext(item.track);
                                refreshQueues();
                              }}
                              className="p-1.5 rounded-lg text-white/50 hover:text-lumen-cyan hover:bg-white/10 transition-colors cursor-pointer"
                              title="Play Next in Queue"
                            >
                              <ListStart className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                WatchSoundService.playTick(0.85);
                                AudioEngine.dismissAutoplayTrack(item.recordingKey, true);
                                refreshQueues();
                              }}
                              className="p-1.5 rounded-lg text-white/40 hover:text-amber-300 hover:bg-amber-500/15 transition-colors cursor-pointer"
                              title="Not for me (dismiss & refine taste)"
                            >
                              <ThumbsDown className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="py-6 text-center text-xs text-white/40">
                      <Sparkles className="w-5 h-5 mx-auto mb-1.5 opacity-40 text-lumen-cyan" />
                      <p>Play a song to build your personalized autoplay queue.</p>
                    </div>
                  )
                ) : (
                  upcomingContext.length === 0 && priorityQueue.length === 0 && (
                    <div className="py-8 text-center text-xs text-white/40">
                      <Music className="w-7 h-7 mx-auto mb-2 opacity-30 text-lumen-cyan" />
                      <p>Queue ends after the current track.</p>
                    </div>
                  )
                )}
              </div>
            </div>

            {/* Drawer Footer Actions with "+ Add Songs to Queue" option directly above Save Queue as Playlist */}
            <div className="p-4 border-t border-white/10 flex-shrink-0 relative z-10 space-y-2">
              {/* Prominently requested Add Songs Option */}
              <button
                onClick={() => setViewMode('addSongs')}
                className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl bg-lumen-cyan/20 hover:bg-lumen-cyan text-lumen-cyan hover:text-black font-bold text-xs transition-all border border-lumen-cyan/30 shadow-md cursor-pointer hover:scale-[1.01] active:scale-98"
              >
                <Sparkles className="w-4 h-4" />
                <span>+ Add Songs to Queue (Cover Flow Carousel)</span>
              </button>

              {totalUpcoming > 0 && (
                <button
                  onClick={handleSaveAsPlaylist}
                  className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl bg-white text-black font-bold text-xs shadow-lg hover:scale-102 transition-transform cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>Save Queue as Playlist</span>
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
