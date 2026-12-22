function luminance(rgb: number[]): number {
  const [r, g, b] = rgb.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * Darkens a line colour only as far as white text on it needs (WCAG 4.5:1), keeping its hue.
 * Use it for filled badges; map lines keep the livery colour.
 */
export function underWhiteText(color: string): string {
  if (!/^#[0-9a-f]{6}$/i.test(color)) return color;
  let rgb = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
  while (1.05 / (luminance(rgb) + 0.05) < 4.5) rgb = rgb.map((v) => Math.floor(v * 0.97));
  return `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}
