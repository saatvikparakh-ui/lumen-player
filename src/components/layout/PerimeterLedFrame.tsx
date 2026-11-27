import React, { useState, useEffect, useRef, memo } from 'react';

interface Props {
  palette: [string, string, string, string];
  bassScale: number;
  isPlaying: boolean;
  spectrumBars?: number[];
  isPhone?: boolean;
}

export const PerimeterLedFrame: React.FC<Props> = memo(({
  palette,
  bassScale,
  isPlaying,
  spectrumBars = [40, 60, 80, 50, 70, 90, 60, 40],
  isPhone = false
}) => {
  const chaseSpeed = isPlaying ? `${Math.max(5, 9 / bassScale)}s` : '16s';

  // Hardware-accelerated beat tracking without React state thrashing
  const instantBass = (spectrumBars[0] * 1.5 + spectrumBars[1] * 1.2 + spectrumBars[2]) / 3.7;
  const avgRightFlow = (spectrumBars[3] + spectrumBars[4] + spectrumBars[5]) / 3;
  const leftHeight = isPlaying ? Math.min(88, Math.max(22, instantBass * 0.72 + (bassScale - 1) * 65)) : 20;
  const rightHeight = isPlaying ? Math.min(88, Math.max(22, avgRightFlow * 0.72 + (bassScale - 1) * 65)) : 20;

  const mainColor = palette[0] || '#06B6D4';
  const accentColor = palette[1] || mainColor;
  const beamGlow = isPlaying
    ? isPhone
      ? `0 0 18px 3px ${mainColor}, 0 0 36px 8px ${accentColor}75`
      : `0 0 ${Math.round(28 + (bassScale - 1) * 70)}px ${Math.round(6 + (bassScale - 1) * 14)}px ${mainColor}, 0 0 54px 12px ${accentColor}65`
    : `0 0 16px 2px ${mainColor}80`;

  return (
    <div className="fixed inset-0 pointer-events-none z-30 overflow-hidden select-none">
      {/*
        DUAL FLOATING INSET BEAT-REACTIVE GLOW SIDEBARS (LEFT & RIGHT)
        Zero full-screen edge border — clean floating bars matching the Playlist Player layout on both Desktop & Android.
      */}
      <div
        className={`pointer-events-none absolute top-1/2 -translate-y-1/2 rounded-full transition-[height,box-shadow,background-color] duration-75 ease-out ${
          isPhone ? 'left-2.5 w-1.5' : 'left-5 w-2'
        }`}
        style={{
          height: `${leftHeight}%`,
          backgroundColor: mainColor,
          boxShadow: beamGlow,
          opacity: isPlaying ? 0.96 : 0.55
        }}
      />
      <div
        className={`pointer-events-none absolute top-1/2 -translate-y-1/2 rounded-full transition-[height,box-shadow,background-color] duration-75 ease-out ${
          isPhone ? 'right-2.5 w-1.5' : 'right-5 w-2'
        }`}
        style={{
          height: `${rightHeight}%`,
          backgroundColor: mainColor,
          boxShadow: beamGlow,
          opacity: isPlaying ? 0.96 : 0.55
        }}
      />
    </div>
  );
});
