import React, { memo, useEffect, useRef } from 'react';
import { AudioEngine } from '../../services/audioEngine';
import { withAlpha } from '../../services/colorSampler';

interface Props {
  palette: [string, string, string, string];
  bassScale: number;
  isPlaying: boolean;
  spectrumBars?: number[];
  isPhone?: boolean;
}

/**
 * Desktop Player sidebars matching the Playlist Player widget's pure neon glow style,
 * scaled up for full desktop screens and driven via a 40 FPS direct-DOM rAF transient
 * envelope so both bars lock tightly to kick/bass/snare beats without root re-renders.
 */
export const PerimeterLedFrame: React.FC<Props> = memo(({
  palette,
  bassScale,
  isPlaying,
  spectrumBars = [40, 60, 80, 50, 70, 90, 60, 40],
  isPhone = false
}) => {
  const leftBarRef = useRef<HTMLDivElement>(null);
  const rightBarRef = useRef<HTMLDivElement>(null);

  const mainColor = palette[0] || '#EC4899';
  const accentColor = palette[1] || mainColor;

  const restHeight = isPhone ? 20 : 34;

  useEffect(() => {
    if (isPhone) return;

    const applyBarStyle = (
      el: HTMLDivElement | null,
      heightPct: number,
      glowIntensity: number
    ) => {
      if (!el) return;
      const spreadInner = Math.round(18 + glowIntensity * 14);
      const spreadOuter = Math.round(44 + glowIntensity * 34);
      el.style.height = `${heightPct.toFixed(1)}%`;
      el.style.opacity = isPlaying ? String(0.88 + glowIntensity * 0.12) : '0.78';
      el.style.boxShadow =
        `0 0 ${spreadInner}px 4px ${withAlpha(mainColor, 0.95)}, ` +
        `0 0 ${spreadOuter}px 12px ${withAlpha(accentColor, isPlaying ? 0.52 + glowIntensity * 0.25 : 0.35)}`;
    };

    if (!isPlaying) {
      applyBarStyle(leftBarRef.current, restHeight, 0.15);
      applyBarStyle(rightBarRef.current, restHeight, 0.15);
      return;
    }

    let animId = 0;
    let lastFrameTime = 0;
    const freqData = new Uint8Array(32);

    // Track adaptive sliding baseline so loud tracks still show clear drum/bass kicks
    let leftFloor = 0.2;
    let rightFloor = 0.2;
    let leftLevel = 0;
    let rightLevel = 0;

    const tick = (now: number) => {
      if (!document.hidden && now - lastFrameTime >= 24) {
        lastFrameTime = now;
        AudioEngine.getFrequencyData(freqData);

        // Sub-bass & kick (bins 0..3) vs Punch & mids (bins 3..10)
        const rawLeftNorm = (freqData[0] * 1.3 + freqData[1] * 1.15 + freqData[2] + freqData[3] * 0.85) / (255 * 4.3);
        const rawRightNorm = (freqData[3] + freqData[4] * 1.1 + freqData[5] * 1.1 + freqData[6] + freqData[8] + freqData[10]) / (255 * 6.2);

        // Slow floor adaptation (tracks sustained loudness so kicks stay punchy)
        leftFloor = leftFloor * 0.95 + Math.min(rawLeftNorm, leftFloor + 0.12) * 0.05;
        rightFloor = rightFloor * 0.95 + Math.min(rawRightNorm, rightFloor + 0.12) * 0.05;

        // Combine overall energy with transient punch above sliding baseline
        const leftPunch = Math.max(0, rawLeftNorm - leftFloor * 0.72) * 1.9 + rawLeftNorm * 0.42;
        const rightPunch = Math.max(0, rawRightNorm - rightFloor * 0.72) * 1.9 + rawRightNorm * 0.42;

        const targetLeft = Math.min(1, Math.pow(Math.max(0, leftPunch), 1.05));
        const targetRight = Math.min(1, Math.pow(Math.max(0, rightPunch), 1.05));

        // Fast attack on beat hit, musical glide decay between beats
        leftLevel = targetLeft > leftLevel
          ? leftLevel * 0.22 + targetLeft * 0.78
          : leftLevel * 0.78 + targetLeft * 0.22;
        rightLevel = targetRight > rightLevel
          ? rightLevel * 0.22 + targetRight * 0.78
          : rightLevel * 0.78 + targetRight * 0.22;

        const leftHeight = restHeight + leftLevel * 48;   // 34% .. 82%
        const rightHeight = restHeight + rightLevel * 48; // 34% .. 82%

        applyBarStyle(leftBarRef.current, leftHeight, leftLevel);
        applyBarStyle(rightBarRef.current, rightHeight, rightLevel);
      }

      animId = requestAnimationFrame(tick);
    };

    animId = requestAnimationFrame(tick);
    return () => {
      if (animId) cancelAnimationFrame(animId);
    };
  }, [isPlaying, isPhone, mainColor, accentColor, restHeight]);

  // Initial / phone fallback dimensions
  const leftAvg =
    spectrumBars.length >= 4
      ? (spectrumBars[0] + spectrumBars[1] + spectrumBars[2] + spectrumBars[3]) / 4
      : 45;
  const rightAvg =
    spectrumBars.length >= 8
      ? (spectrumBars[4] + spectrumBars[5] + spectrumBars[6] + spectrumBars[7]) / 4
      : 45;
  const bassBoost = Math.max(0, (bassScale - 1) * 18);
  const initialLeft = isPlaying && isPhone ? Math.min(44, Math.max(20, 18 + leftAvg * 0.24 + bassBoost)) : restHeight;
  const initialRight = isPlaying && isPhone ? Math.min(44, Math.max(20, 18 + rightAvg * 0.24 + bassBoost)) : restHeight;
  const initialGlow = `0 0 20px 4px ${withAlpha(mainColor, 0.9)}, 0 0 48px 10px ${withAlpha(accentColor, 0.45)}`;

  return (
    <div className="fixed inset-0 pointer-events-none z-30 overflow-hidden select-none">
      {/* Left vertical neon bar */}
      <div
        ref={leftBarRef}
        className={`pointer-events-none absolute top-1/2 -translate-y-1/2 z-20 rounded-r-full blur-[1px] will-change-[height,box-shadow,opacity] ${
          isPhone ? 'left-1.5 w-1.5 transition-all duration-100' : 'left-3 w-2.5 sm:w-3'
        }`}
        style={{
          height: `${initialLeft}%`,
          backgroundColor: mainColor,
          boxShadow: initialGlow,
          opacity: isPlaying ? 0.92 : 0.78
        }}
      />

      {/* Right vertical neon bar */}
      <div
        ref={rightBarRef}
        className={`pointer-events-none absolute top-1/2 -translate-y-1/2 z-20 rounded-l-full blur-[1px] will-change-[height,box-shadow,opacity] ${
          isPhone ? 'right-1.5 w-1.5 transition-all duration-100' : 'right-3 w-2.5 sm:w-3'
        }`}
        style={{
          height: `${initialRight}%`,
          backgroundColor: mainColor,
          boxShadow: initialGlow,
          opacity: isPlaying ? 0.92 : 0.78
        }}
      />
    </div>
  );
});
