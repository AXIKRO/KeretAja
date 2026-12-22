// Keyboard access for map markers: the whole map is one tab stop, arrow keys walk between markers.

export interface Point {
  x: number;
  y: number;
}

/** Index of the closest point in the arrow's direction, or `from` if there is none. */
export function nextInDirection(points: Point[], from: number, key: string): number {
  const a = points[from];
  const forward = key === 'ArrowRight' || key === 'ArrowDown' ? 1 : -1;
  const sideways = key === 'ArrowRight' || key === 'ArrowLeft';
  let best = from;
  let bestScore = Infinity;
  points.forEach((p, i) => {
    const dx = p.x - a.x;
    const dy = p.y - a.y;
    const stacked = Math.abs(dx) < 1 && Math.abs(dy) < 1;
    // Markers on the same spot are walked in order, so none is unreachable.
    const along = stacked ? (i - from) * 0.001 * forward : (sideways ? dx : dy) * forward;
    if (i === from || along <= 0) return;
    const score = along + (stacked ? 0 : 2 * Math.abs(sideways ? dy : dx));
    if (score < bestScore) {
      best = i;
      bestScore = score;
    }
  });
  return best;
}

type Marker = HTMLElement | SVGElement;

function markersInView(root: Element) {
  const view = root.getBoundingClientRect();
  return Array.from(root.querySelectorAll<Marker>('[data-marker]'))
    .map((el) => {
      const box = (el.querySelector('circle, .station-pin') ?? el).getBoundingClientRect();
      return { el, x: box.x + box.width / 2, y: box.y + box.height / 2 };
    })
    .filter((m) => m.x >= view.left && m.x <= view.right && m.y >= view.top && m.y <= view.bottom);
}

/** Exactly one visible marker answers to Tab. Call after markers or the view change. */
export function ensureTabStop(root: Element) {
  const shown = markersInView(root);
  const current = root.querySelector('[data-marker][tabindex="0"]');
  if (current && shown.some((m) => m.el === current)) return;
  current?.setAttribute('tabindex', '-1');
  shown[0]?.el.setAttribute('tabindex', '0');
}

/** Put on the markers' container as onKeyDownCapture, so arrows do not also pan the map. */
export function markerKeys(e: {
  key: string;
  target: EventTarget;
  currentTarget: Element;
  preventDefault(): void;
  stopPropagation(): void;
}) {
  const target = e.target as Marker;
  if (!target.matches('[data-marker]')) return;
  // HTML buttons click themselves; SVG groups do not.
  if ((e.key === 'Enter' || e.key === ' ') && target instanceof SVGElement) {
    e.preventDefault();
    target.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return;
  }
  if (!/^(Arrow(Up|Down|Left|Right)|Home|End)$/.test(e.key)) return;
  e.preventDefault();
  e.stopPropagation();
  const shown = markersInView(e.currentTarget);
  if (!shown.length) return;
  const from = Math.max(0, shown.findIndex((m) => m.el === target));
  const to = e.key === 'Home' ? 0 : e.key === 'End' ? shown.length - 1 : nextInDirection(shown, from, e.key);
  target.setAttribute('tabindex', '-1');
  shown[to].el.setAttribute('tabindex', '0');
  shown[to].el.focus();
}
