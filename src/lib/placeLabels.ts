export interface MapLabel {
  key: string;
  /** Centre of the dot the label belongs to. */
  x: number;
  y: number;
  text: string;
  fontSize: number;
}

type Box = [number, number, number, number];

const overlaps = (a: Box, b: Box) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

/**
 * Greedy placement: labels arrive in priority order. Each tries the right of its
 * dot, then the left, and is left out if both sides hit something or leave the map.
 */
export function placeLabels<T extends MapLabel>(
  labels: T[],
  width: number,
  height: number,
  dots: { x: number; y: number; r: number }[] = [],
): (T & { textX: number; anchor: 'start' | 'end' })[] {
  const taken: Box[] = dots.map((d) => [d.x - d.r, d.y - d.r, d.x + d.r, d.y + d.r]);
  const placed: (T & { textX: number; anchor: 'start' | 'end' })[] = [];
  for (const label of labels) {
    // shortcut: estimated glyph width, not measured; measure if labels ever clip or gap badly.
    const w = label.text.length * label.fontSize * 0.6;
    const half = label.fontSize / 2 + 1;
    for (const anchor of ['start', 'end'] as const) {
      const textX = anchor === 'start' ? label.x + 10 : label.x - 10;
      const left = anchor === 'start' ? textX : textX - w;
      const box: Box = [left, label.y - half, left + w, label.y + half];
      if (box[0] < 0 || box[2] > width || box[1] < 0 || box[3] > height) continue;
      if (taken.some((t) => overlaps(box, t))) continue;
      taken.push(box);
      placed.push({ ...label, textX, anchor });
      break;
    }
  }
  return placed;
}
