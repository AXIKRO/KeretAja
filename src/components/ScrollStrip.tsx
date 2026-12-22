import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { scrollBehavior } from '../lib/interaction';

const SELECTED = '.active, .is-active, [aria-selected="true"], [aria-pressed="true"]';
/** Room an arrow button covers at each edge. */
const EDGE = 40;

/**
 * A one-line horizontal strip of chips or tabs. Touch scrolls it natively; mouse users get
 * previous and next buttons, shown only while there is more that way. The wheel is left alone
 * so the page keeps scrolling. Props go to the scrolling element itself.
 */
export const ScrollStrip: React.FC<React.HTMLAttributes<HTMLDivElement>> = ({ children, style, ...props }) => {
  const ref = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ left: false, right: false });

  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const left = el.scrollLeft > 1;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setMore((m) => (m.left === left && m.right === right ? m : { left, right }));
  }, []);

  /** Scrolls the strip only, never the page. */
  const reveal = (item: Element) => {
    const el = ref.current!;
    const box = el.getBoundingClientRect();
    const chip = item.getBoundingClientRect();
    const by =
      chip.left < box.left + EDGE && el.scrollLeft > 0
        ? chip.left - box.left - EDGE
        : chip.right > box.right - EDGE
          ? chip.right - box.right + EDGE
          : 0;
    if (by) el.scrollBy({ left: by, behavior: scrollBehavior() });
  };

  useEffect(() => {
    const el = ref.current!;
    let selected: Element | null = null;
    const update = () => {
      const now = el.querySelector(SELECTED);
      if (now && now !== selected) reveal(now);
      selected = now;
      measure();
    };
    update();
    const resize = new ResizeObserver(measure);
    resize.observe(el);
    const changes = new MutationObserver(update);
    changes.observe(el, {
      subtree: true,
      childList: true,
      characterData: true,
      attributeFilter: ['class', 'aria-selected', 'aria-pressed'],
    });
    void document.fonts?.ready.then(measure);
    return () => {
      resize.disconnect();
      changes.disconnect();
    };
  }, [measure]);

  const arrow = (side: -1 | 1) => (
    // Mouse only: keyboard and screen reader users reach every chip by tabbing through the strip.
    <button
      type="button"
      className={`strip-btn ${side < 0 ? 'is-left' : 'is-right'}`}
      tabIndex={-1}
      aria-hidden="true"
      title={side < 0 ? 'Geser ke kiri' : 'Geser ke kanan'}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => ref.current?.scrollBy({ left: side * ref.current.clientWidth * 0.7, behavior: scrollBehavior() })}
    >
      {side < 0 ? <ChevronLeft size={16} /> : <ChevronRight size={16} />}
    </button>
  );

  return (
    <div className="strip">
      {more.left && arrow(-1)}
      <div
        {...props}
        ref={ref}
        style={
          {
            ...style,
            '--fade-l': more.left ? '40px' : '0px',
            '--fade-r': more.right ? '40px' : '0px',
          } as React.CSSProperties
        }
        onScroll={measure}
        onFocus={(e) => {
          // Keyboard focus only: moving a chip on mouse down would swallow the click.
          if (e.target.matches(':focus-visible')) reveal(e.target);
        }}
      >
        {children}
      </div>
      {more.right && arrow(1)}
    </div>
  );
};
