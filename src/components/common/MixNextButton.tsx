import React, { useEffect, useState } from 'react';
import { Check, AlertCircle, X } from 'lucide-react';
import { LumenAutoMixService } from '../../services/automix/lumenAutoMixService';
import type { AutoMixSnapshot } from '../../services/automix/autoMixTypes';
import { withAlpha } from '../../services/colorSampler';
import { WatchSoundService } from '../../services/watchSoundService';

interface Props {
  dominantColor?: string;
  compact?: boolean;
  showLabel?: boolean;
  hideInlineTooltip?: boolean;
}

/**
 * Custom overlapping-waveforms icon representing two musical signals blending into one
 * (distinct from standard Next and Shuffle icons).
 */
const AutoMixWavesIcon: React.FC<{ className?: string; animated?: boolean }> = ({
  className = 'w-3.5 h-3.5',
  animated = false
}) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.1"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={`${className} ${animated ? 'motion-safe:animate-pulse' : ''}`}
    aria-hidden="true"
  >
    {/* Outgoing descending waveform */}
    <path d="M2 15c2.2-5 4.4-5 6.6 0 1.4 3.1 2.8 3.1 4.2 0" opacity="0.65" />
    {/* Incoming ascending waveform blending into primary groove */}
    <path d="M8.5 11.5c1.9-5.5 4.1-5.5 6 0s4.1 5.5 6 0l1.5-3.5" />
  </svg>
);

export const MixNextButton: React.FC<Props> = ({
  dominantColor = '#06b6d4',
  compact = false,
  showLabel = false,
  hideInlineTooltip = false
}) => {
  const [snap, setSnap] = useState<AutoMixSnapshot>(() => LumenAutoMixService.getMixSnapshot());
  const [showTooltip, setShowTooltip] = useState(false);

  useEffect(() => {
    return LumenAutoMixService.subscribe(setSnap);
  }, []);

  const isBusy =
    snap.state === 'PREPARING' ||
    snap.state === 'WAITING_FOR_BEAT' ||
    snap.state === 'MIXING';
  const isCompleted = snap.state === 'COMPLETED';
  const isWarning = snap.state === 'UNAVAILABLE' || snap.state === 'ERROR';

  const handleClick = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    WatchSoundService.playTick(isBusy ? 0.9 : 1.15);
    if (isBusy) {
      void LumenAutoMixService.cancelPendingMix();
    } else {
      void LumenAutoMixService.mixNext();
    }
  };

  const tooltipText = isBusy
    ? snap.statusMessage || 'Mixing to next track (tap to cancel)'
    : isWarning && snap.statusMessage
      ? snap.statusMessage
      : 'Mix Next — Beat-match and transition to the next song';

  return (
    <div
      className="relative inline-flex items-center"
      onMouseEnter={() => setShowTooltip(true)}
      onMouseLeave={() => setShowTooltip(false)}
    >
      <button
        type="button"
        onClick={handleClick}
        onTouchEnd={(e) => e.stopPropagation()}
        title={tooltipText}
        aria-label={isBusy ? 'Cancel active mix' : 'Mix Next'}
        data-automix-state={snap.state}
        className={`group relative flex items-center justify-center gap-1 rounded-full border backdrop-blur-xl transition-all duration-200 select-none cursor-pointer active:scale-95 ${
          compact
            ? showLabel
              ? 'px-2.5 py-1 text-[11px] font-semibold min-h-[28px]'
              : 'w-7 h-7 sm:w-8 sm:h-7 px-1.5 text-[11px] min-h-[28px]'
            : 'px-2.5 py-1 text-xs font-semibold min-h-[30px]'
        } ${
          isCompleted
            ? 'bg-emerald-500/20 text-emerald-300 border-emerald-400/45'
            : isWarning
              ? 'bg-amber-500/15 text-amber-300 border-amber-400/35'
              : isBusy
                ? 'text-white border-white/40 bg-white/[0.14]'
                : 'bg-white/[0.08] text-white/75 border-white/15 hover:text-white hover:bg-white/[0.14] hover:border-white/30'
        }`}
        style={
          isBusy
            ? {
                borderColor: withAlpha(dominantColor, 0.72),
                boxShadow: `0 0 12px ${withAlpha(dominantColor, 0.42)}, inset 0 1px 0 rgba(255,255,255,0.28)`
              }
            : !isCompleted && !isWarning
              ? {
                  boxShadow: `0 0 8px ${withAlpha(dominantColor, 0.16)}, inset 0 1px 0 rgba(255,255,255,0.2)`
                }
              : undefined
        }
      >
        {isCompleted ? (
          <Check className="w-3.5 h-3.5 text-emerald-300 flex-shrink-0" />
        ) : isWarning ? (
          <AlertCircle className="w-3.5 h-3.5 text-amber-300 flex-shrink-0" />
        ) : snap.state === 'PREPARING' || snap.state === 'WAITING_FOR_BEAT' ? (
          <AutoMixWavesIcon className="w-3.5 h-3.5 flex-shrink-0" animated />
        ) : snap.state === 'MIXING' ? (
          <span className="relative flex items-center justify-center">
            <AutoMixWavesIcon className="w-3.5 h-3.5 group-hover:opacity-0 transition-opacity" animated />
            <X className="w-3.5 h-3.5 absolute inset-0 opacity-0 group-hover:opacity-100 transition-opacity text-white" />
          </span>
        ) : (
          <AutoMixWavesIcon
            className="w-3.5 h-3.5 flex-shrink-0 transition-transform group-hover:scale-105"
          />
        )}

        {showLabel && (
          <span className="truncate max-w-[68px]">
            {snap.state === 'PREPARING'
              ? 'Prep...'
              : snap.state === 'WAITING_FOR_BEAT'
                ? 'Sync...'
                : snap.state === 'MIXING'
                  ? 'Mixing'
                  : 'Mix Next'}
          </span>
        )}
      </button>

      {/* Subtle hover status / explanation tooltip when not rendered inside clipped containers */}
      {!hideInlineTooltip && showTooltip && (
        <div
          className="hidden sm:block pointer-events-none absolute bottom-full mb-2.5 left-1/2 -translate-x-1/2 z-[90] w-max max-w-[230px] px-2.5 py-1.5 rounded-xl bg-black/90 border border-white/15 backdrop-blur-2xl text-[10px] text-white/90 shadow-xl"
        >
          <div className="font-bold text-white flex items-center gap-1.5">
            <span>Mix Next</span>
            {isBusy && snap.strategy && (
              <span
                className="w-1.5 h-1.5 rounded-full"
                style={{ backgroundColor: dominantColor }}
              />
            )}
          </div>
          <div className="text-[9.5px] text-white/60 leading-snug mt-0.5">
            {isBusy || isWarning
              ? tooltipText
              : 'Beat-match and transition to the next song.'}
          </div>
        </div>
      )}
    </div>
  );
};
