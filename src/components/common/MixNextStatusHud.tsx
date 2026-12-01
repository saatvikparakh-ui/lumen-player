import React, { useEffect, useState } from 'react';
import { Check, AlertCircle, Disc3, X } from 'lucide-react';
import { LumenAutoMixService } from '../../services/automix/lumenAutoMixService';
import type { AutoMixSnapshot, MixStrategy } from '../../services/automix/autoMixTypes';
import { withAlpha } from '../../services/colorSampler';
import { WatchSoundService } from '../../services/watchSoundService';

interface Props {
  dominantColor?: string;
  compact?: boolean;
}

const STRATEGY_LABEL: Record<MixStrategy, string> = {
  'beat-blend': 'Beat-Matched Blend',
  'bass-swap': 'Bass-Swap Transition',
  'phrase-cut': 'Phrase-Aligned Cut',
  'energy-blend': 'Energy Blend',
  'filter-blend': 'Filter Tail Blend',
  'short-echo': 'Echo-Out Handoff',
  'smooth-crossfade': 'Smooth Crossfade',
  'gapless': 'Gapless Album'
};

/**
 * Floating Smoked Obsidian Liquid Glass HUD card positioned cleanly above
 * both Desktop and Mobile mini-players with zero clipping.
 */
export const MixNextStatusHud: React.FC<Props> = ({
  dominantColor = '#06b6d4',
  compact = false
}) => {
  const [snap, setSnap] = useState<AutoMixSnapshot>(() => LumenAutoMixService.getMixSnapshot());

  useEffect(() => {
    return LumenAutoMixService.subscribe(setSnap);
  }, []);

  if (snap.state === 'IDLE') return null;

  const isBusy =
    snap.state === 'PREPARING' ||
    snap.state === 'WAITING_FOR_BEAT' ||
    snap.state === 'MIXING';
  const isSuccess = snap.state === 'COMPLETED';
  const isErrorOrWarn =
    snap.state === 'UNAVAILABLE' ||
    snap.state === 'ERROR' ||
    snap.state === 'CANCELLED';

  const heading =
    snap.state === 'PREPARING'
      ? 'Preparing Mix'
      : snap.state === 'WAITING_FOR_BEAT'
        ? snap.lastPlan?.beatAligned
          ? 'Locking Downbeat'
          : 'Cuing Transition'
        : snap.state === 'MIXING'
          ? 'Mixing Next'
          : snap.state === 'COMPLETED'
            ? 'Transition Complete'
            : snap.state === 'CANCELLED'
              ? 'Mix Cancelled'
              : 'Mix Notice';

  const strategyText = snap.strategy ? STRATEGY_LABEL[snap.strategy] : null;
  const pctProgress = Math.max(0, Math.min(100, Math.round((snap.progress || 0) * 100)));

  const handleCancel = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    WatchSoundService.playTick(0.9);
    void LumenAutoMixService.cancelPendingMix();
  };

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      onTouchEnd={(e) => e.stopPropagation()}
      role="status"
      aria-live="polite"
      className={`relative overflow-hidden rounded-2xl border border-white/20 bg-[#090c14]/88 backdrop-blur-2xl select-none transition-all duration-300 pointer-events-auto ${
        compact ? 'w-full px-3.5 py-2.5' : 'w-[360px] max-w-[90vw] px-3.5 py-2.5'
      }`}
      style={{
        boxShadow: `0 18px 42px -6px rgba(0,0,0,0.88), 0 0 28px -8px ${withAlpha(
          dominantColor,
          isBusy ? 0.55 : 0.25
        )}, inset 0 1px 1.5px rgba(255,255,255,0.28)`
      }}
    >
      {/* Crisp top specular refraction edge */}
      <div className="pointer-events-none absolute inset-x-3 top-0 h-[1px] bg-gradient-to-r from-transparent via-white/45 to-transparent" />

      <div className="flex items-center gap-3">
        {/* Incoming Artwork / State Emblem */}
        <div className="relative w-10 h-10 rounded-xl overflow-hidden bg-white/[0.06] border border-white/20 flex-shrink-0 flex items-center justify-center">
          {snap.incomingArtworkUrl ? (
            <img
              src={snap.incomingArtworkUrl}
              alt=""
              className="w-full h-full object-cover"
            />
          ) : (
            <Disc3
              className={`w-5 h-5 ${
                isBusy ? 'motion-safe:animate-spin text-white/80' : 'text-white/50'
              }`}
              style={isBusy ? { animationDuration: '4s' } : undefined}
            />
          )}
          {isSuccess && (
            <div className="absolute inset-0 bg-emerald-500/75 flex items-center justify-center">
              <Check className="w-5 h-5 text-white stroke-[2.7]" />
            </div>
          )}
          {isErrorOrWarn && (
            <div className="absolute inset-0 bg-amber-500/75 flex items-center justify-center">
              <AlertCircle className="w-5 h-5 text-black stroke-[2.4]" />
            </div>
          )}
        </div>

        {/* Status Copy + Musical Telemetry */}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span
              className="inline-block w-1.5 h-1.5 rounded-full flex-shrink-0"
              style={{
                backgroundColor: isSuccess
                  ? '#34d399'
                  : isErrorOrWarn
                    ? '#fbbf24'
                    : dominantColor
              }}
            />
            <span className="text-[10.5px] font-bold uppercase tracking-wider text-white/85">
              {heading}
            </span>
            {strategyText && isBusy && (
              <span className="text-[9.5px] px-1.5 py-0.5 rounded-full bg-white/[0.08] border border-white/10 text-white/75 truncate">
                {strategyText}
              </span>
            )}
          </div>

          <div className="text-xs font-semibold text-white truncate mt-0.5">
            {snap.incomingTrackTitle
              ? snap.incomingTrackArtist
                ? `${snap.incomingTrackTitle} • ${snap.incomingTrackArtist}`
                : snap.incomingTrackTitle
              : snap.statusMessage || 'Ready'}
          </div>

          {/* Real DSP BPM / Key telemetry when available, otherwise clean status message */}
          {(snap.outgoingBpm || snap.incomingBpm || snap.outgoingCamelot || snap.incomingCamelot) && isBusy ? (
            <div className="flex items-center flex-wrap gap-1.5 mt-1 text-[10px] font-mono text-white/60">
              {snap.outgoingBpm && snap.incomingBpm ? (
                <span>
                  {Math.round(snap.outgoingBpm)} → {Math.round(snap.incomingBpm)} BPM
                </span>
              ) : snap.incomingBpm ? (
                <span>{Math.round(snap.incomingBpm)} BPM</span>
              ) : null}
              {snap.outgoingCamelot && snap.incomingCamelot && (
                <>
                  <span className="text-white/25">•</span>
                  <span>
                    {snap.outgoingCamelot} → {snap.incomingCamelot}
                  </span>
                </>
              )}
              {typeof snap.tempoMatchPct === 'number' && snap.tempoMatchPct !== 0 && (
                <>
                  <span className="text-white/25">•</span>
                  <span style={{ color: dominantColor }}>
                    {snap.tempoMatchPct > 0 ? `+${snap.tempoMatchPct}%` : `${snap.tempoMatchPct}%`}
                  </span>
                </>
              )}
            </div>
          ) : snap.statusMessage && snap.incomingTrackTitle ? (
            <div className="text-[10px] text-white/55 truncate mt-0.5">{snap.statusMessage}</div>
          ) : null}
        </div>

        {/* Cancel Action while Mixing / Preparing */}
        {isBusy && (
          <button
            type="button"
            onClick={handleCancel}
            className="flex-shrink-0 px-2.5 py-1 rounded-full bg-white/10 hover:bg-white/20 border border-white/20 text-[10.5px] font-semibold text-white/90 flex items-center gap-1 transition-all active:scale-95 cursor-pointer"
            title="Cancel transition"
          >
            <X className="w-3 h-3" />
            <span>Cancel</span>
          </button>
        )}
      </div>

      {/* Liquid Glass Real-Time Mix Progress Bar */}
      {isBusy && (
        <div className="mt-2 h-1 w-full rounded-full bg-white/10 overflow-hidden">
          <div
            className="h-full rounded-full transition-all duration-100"
            style={{
              width: `${snap.state === 'MIXING' ? Math.max(4, pctProgress) : 14}%`,
              backgroundColor: dominantColor,
              boxShadow: `0 0 10px ${withAlpha(dominantColor, 0.85)}`
            }}
          />
        </div>
      )}
    </div>
  );
};
