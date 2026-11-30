/**
 * Dependency-free color parsing and RGB interpolation utilities shared between
 * UI theming and pure unit tests without pulling browser/DOM APIs.
 */

export function parseColorRgb(color?: string | null): [number, number, number] | null {
  if (!color || typeof color !== 'string') return null;
  const c = color.trim();
  const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c);
  if (hexMatch) {
    let hex = hexMatch[1];
    if (hex.length === 3) {
      hex = hex.split('').map(ch => ch + ch).join('');
    }
    return [
      parseInt(hex.slice(0, 2), 16),
      parseInt(hex.slice(2, 4), 16),
      parseInt(hex.slice(4, 6), 16)
    ];
  }
  const rgbMatch = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/i.exec(c);
  if (rgbMatch) {
    return [
      Math.min(255, Number(rgbMatch[1])),
      Math.min(255, Number(rgbMatch[2])),
      Math.min(255, Number(rgbMatch[3]))
    ];
  }
  return null;
}

/** Convert any hex or rgb(...) color string into valid rgba(r, g, b, alpha). */
export function withAlpha(color: string | null | undefined, alpha: number): string {
  const rgb = parseColorRgb(color) || [99, 232, 255];
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`;
}

/**
 * Smoothly blends between two CSS colors across AutoMix transition progress t in [0, 1].
 */
export function interpolateColor(
  colorA: string | null | undefined,
  colorB: string | null | undefined,
  t: number
): string {
  const u = Math.max(0, Math.min(1, t));
  const a = parseColorRgb(colorA) || [255, 46, 147];
  const b = parseColorRgb(colorB) || a;
  const r = Math.round(a[0] + (b[0] - a[0]) * u);
  const g = Math.round(a[1] + (b[1] - a[1]) * u);
  const bl = Math.round(a[2] + (b[2] - a[2]) * u);
  return `rgb(${r}, ${g}, ${bl})`;
}

export function interpolatePalette(
  palA: [string, string, string, string],
  palB: [string, string, string, string],
  t: number
): [string, string, string, string] {
  return [
    interpolateColor(palA[0], palB[0], t),
    interpolateColor(palA[1], palB[1], t),
    interpolateColor(palA[2], palB[2], t),
    interpolateColor(palA[3], palB[3], t)
  ];
}
