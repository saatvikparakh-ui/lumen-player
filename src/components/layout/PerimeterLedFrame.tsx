import React, { memo } from 'react';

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
  // Calm, damped beat response (never jumping wildly across the whole screen)
  const leftAvg = (spectrumBars[0] + spectrumBars[1] + spectrumBars[2] + spectrumBars[3]) / 4;
  const rightAvg = (spectrumBars[4] + spectrumBars[5] + spectrumBars[6] + spectrumBars[7]) / 4;

  const bassBoost = Math.max(0, (bassScale - 1) * 18);
  const leftHeight = isPlaying ? Math.min(44, Math.max(20, 18 + leftAvg * 0.22 + bassBoost)) : 20;
  const rightHeight = isPlaying ? Math.min(44, Math.max(20, 18 + rightAvg * 0.22 + bassBoost)) : 20;

  const mainColor = palette[0] || '#EC4899';
  const accentColor = palette[1] || mainColor;
  const glowSpread = isPlaying ? Math.round(22 + Math.max(0, bassScale - 1) * 28) : 16;

  const barBoxShadow = isPlaying
    ? `0 0 10px 2px ${mainColor}, 0 0 ${glowSpread}px 5px ${mainColor}C0, 0 0 ${glowSpread * 2}px 12px ${accentColor}55`
    : `0 0 12px 2px ${mainColor}90, 0 0 26px 5px ${accentColor}40`;

  const tubeGradient = `linear-gradient(180deg, ${accentColor} 0%, ${mainColor} 50%, ${accentColor} 100%)`;

  return (
    <div className="fixed inset-0 pointer-events-none z-30 overflow-hidden select-none">
      {/* LEFT 3D NEON SCI-GLOW BAR (NO OUTER FRAME) */}
      <div
        className={`pointer-events-none absolute top-1/2 -translate-y-1/2 transition-[height,opacity] duration-200 ease-out ${
          isPhone ? 'left-2 w-1.5' : 'left-3 w-2'
        }`}
        style={{
          height: `${leftHeight}%`,
          opacity: isPlaying ? 1 : 0.72
        }}
      >
        {/* Wide atmospheric ambient wall-bloom */}
        <div
          className="absolute -inset-y-6 -left-2 -right-8 rounded-full blur-2xl transition-all duration-300"
          style={{
            background: `radial-gradient(ellipse at left center, ${mainColor}75 0%, ${accentColor}30 48%, transparent 80%)`,
            opacity: isPlaying ? 0.85 : 0.45
          }}
        />
        {/* Outer glowing neon body */}
        <div
          className="relative w-full h-full rounded-r-full blur-[0.6px] transition-[box-shadow,background] duration-200 flex items-center justify-start pl-[1px]"
          style={{
            background: tubeGradient,
            boxShadow: barBoxShadow
          }}
        >
          {/* Hot 3D inner cylindrical neon filament core */}
          <div
            className="w-[2px] h-[82%] rounded-full opacity-90"
            style={{
              background:
                'linear-gradient(180deg, rgba(255,255,255,0.12) 0%, rgba(255,255,255,0.95) 50%, rgba(255,255,255,0.12) 100%)',
              boxShadow: '0 0 6px rgba(255,255,255,0.85)'
            }}
          />
        </div>
      </div>

      {/* RIGHT 3D NEON SCI-GLOW BAR (NO OUTER FRAME) */}
      <div
        className={`pointer-events-none absolute top-1/2 -translate-y-1/2 transition-[height,opacity] duration-200 ease-out ${
          isPhone ? 'right-2 w-1.5' : 'right-3 w-2'
        }`}
        style={{
          height: `${rightHeight}%`,
          opacity: isPlaying ? 1 : 0.72
        }}
      >
        {/* Wide atmospheric ambient wall-bloom */}
        <div
          className="absolute -inset-y-6 -right-2 -left-8 rounded-full blur-2xl transition-all duration-300"
          style={{
            background: `radial-gradient(ellipse at right center, ${mainColor}75 0%, ${accentColor}30 48%, transparent 80%)`,
            opacity: isPlaying ? 0.85 : 0.45
          }}
        />
        {/* Outer glowing neon body */}
        <div
          className="relative w-full h-full rounded-l-full blur-[0.6px] transition-[box-shadow,background] duration-200 flex items-center justify-end pr-[1px]"
          style={{
            background: tubeGradient,
            boxShadow: barBoxShadow
          }}
        >
          {/* Hot 3D inner cylindrical neon filament core */}
          <div
            className="w-[2px] h-[82%] rounded-full opacity-90"
            style={{
              background:
                'linear-gradient(180deg, rgba(255,255,255,0.12) 0%, rgba(255,255,255,0.95) 50%, rgba(255,255,255,0.12) 100%)',
              boxShadow: '0 0 6px rgba(255,255,255,0.85)'
            }}
          />
        </div>
      </div>
    </div>
  );
});
