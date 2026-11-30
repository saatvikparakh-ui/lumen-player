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
 * Desktop Player sidebars matching the Playlist Player widget's pure neon glow style:
 * medium w-2 (8px) thickness with balanced, musical 32%–56% beat-synced travel so it
 * feels tight with the rhythm without being too thin, too fat, or over-animated.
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

  const restHeight = isPhone ? 20 : 32;

  useEffect(() => {
    if (isPhone) return;

    const applyBarStyle = (
      el: HTMLDivElement | null,
      heightPct: number,
      glowIntensity: number
    ) => {
      if (!el) return;
      const spreadInner = Math.round(14 + glowIntensity * 8);
      const spreadOuter = Math.round(32 + glowIntensity * 18);
      el.style.height = `${heightPct.toFixed(1)}%`;
      el.style.opacity = isPlaying ? String(0.84 + glowIntensity * 0.14) : '0.76';
      el.style.boxShadow =
        `0 0 ${spreadInner}px 3px ${withAlpha(mainColor, 0.92)}, ` +
        `0 0 ${spreadOuter}px 8px ${withAlpha(accentColor, isPlaying ? 0.44 + glowIntensity * 0.18 : 0.32)}`;
    };

    if (!isPlaying) {
      applyBarStyle(leftBarRef.current, restHeight, 0.12);
      applyBarStyle(rightBarRef.current, restHeight, 0.12);
      return;
    }

    let animId = 0;
    let lastFrameTime = 0;
    const freqData = new Uint8Array(32);

    // Balanced adaptive floor so beats move crisply between 32% and 56% without frantic swings
    let leftFloor = 0.25;
    let rightFloor = 0.25;
    let leftLevel = 0;
    let rightLevel = 0;

    const tick = (now: number) => {
      if (!document.hidden && now - lastFrameTime >= 33) {
        lastFrameTime = now;
        AudioEngine.getFrequencyData(freqData);

        const rawLeftNorm = (freqData[0] * 1.2 + freqData[1] * 1.1 + freqData[2] + freqData[3] * 0.9) / (255 * 4.2);
        const rawRightNorm = (freqData[3] + freqData[4] * 1.1 + freqData[5] * 1.1 + freqData[6] + freqData[8] + freqData[10]) / (255 * 6.2);

        leftFloor = leftFloor * 0.95 + Math.min(rawLeftNorm, leftFloor + 0.1) * 0.05;
        rightFloor = rightFloor * 0.95 + Math.min(rawRightNorm, rightFloor + 0.1) * 0.05;

        const leftPunch = Math.max(0, rawLeftNorm - leftFloor * 0.78) * 1.15 + rawLeftNorm * 0.36;
        const rightPunch = Math.max(0, rawRightNorm - rightFloor * 0.78) * 1.15 + rawRightNorm * 0.36;

        const targetLeft = Math.min(1, Math.max(0, leftPunch));
        const targetRight = Math.min(1, Math.max(0, rightPunch));

        // Controlled attack and silky musical decay
        leftLevel = targetLeft > leftLevel
          ? leftLevel * 0.45 + targetLeft * 0.55
          : leftLevel * 0.86 + targetLeft * 0.14;
        rightLevel = targetRight > rightLevel
          ? rightLevel * 0.45 + targetRight * 0.55
          : rightLevel * 0.86 + targetRight * 0.14;

        const leftHeight = restHeight + leftLevel * 24;   // 32% .. 56%
        const rightHeight = restHeight + rightLevel * 24; // 32% .. 56%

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
  const initialGlow = `0 0 16px 3px ${withAlpha(mainColor, 0.9)}, 0 0 36px 8px ${withAlpha(accentColor, 0.42)}`;

  return (
    <div className="fixed inset-0 pointer-events-none z-30 overflow-hidden select-none">
      {/* Left vertical neon bar */}
      <div
        ref={leftBarRef}
        className={`pointer-events-none absolute top-1/2 -translate-y-1/2 z-20 rounded-r-full blur-[0.75px] will-change-[height,box-shadow,opacity] ${
          isPhone ? 'left-1.5 w-1.5 transition-all duration-100' : 'left-3 w-2'
        }`}
        style={{
          height: `${initialLeft}%`,
          backgroundColor: mainColor,
          boxShadow: initialGlow,
          opacity: isPlaying ? 0.9 : 0.76
        }}
      />

      {/* Right vertical neon bar */}
      <div
        ref={rightBarRef}
        className={`pointer-events-none absolute top-1/2 -translate-y-1/2 z-20 rounded-l-full blur-[0.75px] will-change-[height,box-shadow,opacity] ${
          isPhone ? 'right-1.5 w-1.5 transition-all duration-100' : 'right-3 w-2'
        }`}
        style={{
          height: `${initialRight}%`,
          backgroundColor: mainColor,
          boxShadow: initialGlow,
          opacity: isPlaying ? 0.9 : 0.76
        }}
      />
    </div>
  );
});
