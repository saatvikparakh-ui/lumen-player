import React from 'react';
import { X, Play, Music } from 'lucide-react';
import { Track } from '../../types/music';
import { AudioEngine } from '../../services/audioEngine';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  currentTrack: Track | null;
}

export const QueueDrawer: React.FC<Props> = ({ isOpen, onClose, currentTrack }) => {
  if (!isOpen) return null;

  const queue = AudioEngine.getQueue();

  return (
    <>
      {/* Mobile backdrop overlay */}
      <div
        onClick={onClose}
        aria-hidden="true"
        className="fixed inset-0 z-[95] bg-black/60 backdrop-blur-sm sm:hidden animate-fadeIn"
      />
      <aside
        role="dialog"
        aria-label="Play Queue"
        className="fixed top-0 right-0 w-full sm:w-84 h-full sm:h-[calc(100vh-6rem)] bg-lumen-panel/95 border-l border-white/15 z-[100] flex flex-col shadow-2xl backdrop-blur-xl animate-in slide-in-from-right duration-200 pb-[max(1rem,env(safe-area-inset-bottom))]"
      >
        {/* Header */}
        <div className="p-4 border-b border-white/10 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Music className="w-4 h-4 text-lumen-cyan flex-shrink-0" />
            <h3 className="text-sm font-bold text-white truncate">Play Queue</h3>
            <span className="text-xs font-mono text-white/70 flex-shrink-0">({queue.length})</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close play queue"
            title="Close play queue"
            className="w-9 h-9 rounded-lg flex items-center justify-center text-white/75 hover:text-white hover:bg-white/15 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-lumen-cyan flex-shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Queue List */}
        <div className="flex-1 overflow-y-auto p-3 space-y-2">
          {/* Currently Playing Card */}
          {currentTrack && (
            <div className="mb-4">
              <span className="text-[11px] font-mono uppercase tracking-wider text-lumen-cyan font-bold block mb-1.5 px-1">
                Now Playing
              </span>
              <div className="p-3 rounded-xl bg-white/[0.08] border border-lumen-cyan/50 shadow-led-cyan flex items-center gap-3">
                <div className="w-11 h-11 rounded-lg bg-lumen-panel border border-white/15 overflow-hidden flex-shrink-0">
                  {currentTrack.artworkUrl ? (
                    <img src={currentTrack.artworkUrl} alt="" className="w-full h-full object-cover" />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-lumen-cyan text-xs font-bold">♪</div>
                  )}
                </div>
                <div className="truncate flex-1 min-w-0">
                  <p className="text-sm font-semibold text-white truncate">{currentTrack.title}</p>
                  <p className="text-xs text-white/75 truncate">{currentTrack.artist}</p>
                </div>
              </div>
            </div>
          )}

          <div className="flex items-center justify-between px-1 mb-1">
            <span className="text-[11px] font-mono uppercase tracking-wider text-white/65 font-bold">
              Up Next
            </span>
          </div>

          {queue.length === 0 ? (
            <div className="py-10 text-center text-xs text-white/65">
              Queue is empty. Select a song or album to begin playing.
            </div>
          ) : (
            queue.map((track, idx) => {
              const isCurrent = currentTrack?.id === track.id;
              return (
                <button
                  type="button"
                  key={`${track.id}_${idx}`}
                  onClick={() => AudioEngine.playTrack(track)}
                  aria-label={`Play ${track.title} by ${track.artist}`}
                  title={`Play ${track.title}`}
                  className={`w-full text-left px-2.5 py-2 min-h-[52px] rounded-xl flex items-center gap-3 cursor-pointer group transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-lumen-cyan ${
                    isCurrent
                      ? 'bg-white/[0.12] border border-lumen-cyan/40'
                      : 'hover:bg-white/[0.08] border border-transparent'
                  }`}
                >
                  <span className="w-5 text-center text-xs font-mono text-white/60 group-hover:text-lumen-cyan flex-shrink-0">
                    {idx + 1}
                  </span>
                  <div className="w-9 h-9 rounded-lg bg-lumen-panel border border-white/15 overflow-hidden flex-shrink-0">
                    {track.artworkUrl ? (
                      <img src={track.artworkUrl} alt="" className="w-full h-full object-cover" />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-xs text-white/60">♪</div>
                    )}
                  </div>
                  <div className="truncate flex-1 min-w-0">
                    <p className={`text-xs sm:text-[13px] truncate ${isCurrent ? 'text-lumen-cyan font-bold' : 'text-white font-medium'}`}>
                      {track.title}
                    </p>
                    <p className="text-xs text-white/70 truncate">{track.artist}</p>
                  </div>
                  <Play className="w-4 h-4 text-lumen-cyan opacity-45 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity flex-shrink-0" />
                </button>
              );
            })
          )}
        </div>
      </aside>
    </>
  );
};
