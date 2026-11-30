import React, { memo } from 'react';
import { withAlpha } from '../../services/colorSampler';

interface Props {
  palette: [string, string, string, string];
  bassScale: number;
  isPlaying: boolean;
  spectrumBars?: number[];
  isPhone?: boolean;
}

/**
 * Desktop Player sidebars matching the Playlist Player widget's exact neon glow style:
 * pure album-colored bars hugging the left and right screen edges (no outer box/border,
 * no white filament line, calm beat-synced height pulse).
 */
export const PerimeterLedFrame: React.FC<Props> = memo(({
  palette,
  bassScale,
  isPlaying,
  spectrumBars = [40, 60, 80, 50, 70, 90, 60, 40],
  isPhone = false
}) => {
  const leftAvg =
    spectrumBars.length >= 4
      ? (spectrumBars[0] + spectrumBars[1] + spectrumBars[2] + spectrumBars[3]) / 4
      : 45;
  const rightAvg =
    spectrumBars.length >= 8
      ? (spectrumBars[4] + spectrumBars[5] + spectrumBars[6] + spectrumBars[7]) / 4
      : 45;

  const bassBoost = Math.max(0, (bassScale - 1) * 18);
  const leftHeight = isPlaying ? Math.min(42, Math.max(20, 18 + leftAvg * 0.24 + bassBoost)) : 20;
  const rightHeight = isPlaying ? Math.min(42, Math.max(20, 18 + rightAvg * 0.24 + bassBoost)) : 20;

  const mainColor = palette[0] || '#EC4899';
  const barBoxShadow = `0 0 16px 3px ${withAlpha(mainColor, isPlaying ? 0.95 : 0.72)}`;

  return (
    <div className="fixed inset-0 pointer-events-none z-30 overflow-hidden select-none">
      {/* Left vertical neon bar */}
      <div
        className={`pointer-events-none absolute top-1/2 -translate-y-1/2 w-1.5 z-20 rounded-r-full transition-all duration-100 blur-[1px] ${
          isPhone ? 'left-1.5' : 'left-2.5'
        }`}
        style={{
          height: `${leftHeight}%`,
          backgroundColor: mainColor,
          boxShadow: barBoxShadow,
          opacity: isPlaying ? 1 : 0.78
        }}
      />

      {/* Right vertical neon bar */}
      <div
        className={`pointer-events-none absolute top-1/2 -translate-y-1/2 w-1.5 z-20 rounded-l-full transition-all duration-100 blur-[1px] ${
          isPhone ? 'right-1.5' : 'right-2.5'
        }`}
        style={{
          height: `${rightHeight}%`,
          backgroundColor: mainColor,
          boxShadow: barBoxShadow,
          opacity: isPlaying ? 1 : 0.78
        }}
      />
    </div>
  );
});
