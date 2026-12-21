import React, { useCallback, useEffect, useRef, useState } from 'react';
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';

const STORAGE_KEY = 'keretaja.panelWidth';
const DEFAULT_W = 420;
const MIN_W = 320;

function maxWidth(): number {
  return Math.max(MIN_W, Math.min(680, Math.round(window.innerWidth * 0.55)));
}

function clamp(w: number): number {
  return Math.min(maxWidth(), Math.max(MIN_W, Math.round(w)));
}

function readStored(): number {
  try {
    const v = Number(window.localStorage.getItem(STORAGE_KEY));
    return Number.isFinite(v) && v > 0 ? clamp(v) : DEFAULT_W;
  } catch {
    return DEFAULT_W;
  }
}

/** Tell the map its box changed size (MapLibre listens to window resize). */
function nudgeMap() {
  window.dispatchEvent(new Event('resize'));
}

interface Props {
  panel: React.ReactNode;
  map: React.ReactNode;
  /** The map tab hides the panel; the toggle brings it back. */
  collapsed?: boolean;
  onExpand?: () => void;
}

/**
 * Desktop layout: a side panel the user can drag wider or narrower (or fold away),
 * beside one map that stays mounted, so switching tabs never reloads it.
 */
export const ResizableSplit: React.FC<Props> = ({ panel, map, collapsed = false, onExpand }) => {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState<number>(() => (typeof window === 'undefined' ? DEFAULT_W : readStored()));
  const [folded, setFolded] = useState(false);
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{ startX: number; startW: number; w: number } | null>(null);
  const hidden = collapsed || folded;

  const commit = useCallback((w: number) => {
    const next = clamp(w);
    setWidth(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, String(next));
    } catch {}
    requestAnimationFrame(nudgeMap);
  }, []);

  useEffect(() => {
    requestAnimationFrame(nudgeMap);
  }, [hidden]);

  useEffect(() => {
    const onResize = () => setWidth((w) => clamp(w));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { startX: e.clientX, startW: width, w: width };
    setDragging(true);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d) return;
    d.w = clamp(d.startW + e.clientX - d.startX);
    // Write the width straight to the element while dragging: no React render per pixel.
    rootRef.current?.style.setProperty('--panel-w', `${d.w}px`);
  };

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d) return;
    e.currentTarget.releasePointerCapture(e.pointerId);
    dragRef.current = null;
    setDragging(false);
    commit(d.w);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 64 : 16;
    if (e.key === 'ArrowLeft') commit(width - step);
    else if (e.key === 'ArrowRight') commit(width + step);
    else if (e.key === 'Home') commit(MIN_W);
    else if (e.key === 'End') commit(maxWidth());
    else return;
    e.preventDefault();
  };

  const toggle = () => {
    if (collapsed) {
      onExpand?.();
      setFolded(false);
    } else {
      setFolded((f) => !f);
    }
  };

  return (
    <div
      ref={rootRef}
      className={`split-layout${hidden ? ' is-folded' : ''}${dragging ? ' is-dragging' : ''}`}
      style={{ '--panel-w': `${width}px` } as React.CSSProperties}
    >
      <aside className="split-panel" aria-hidden={hidden || undefined} inert={hidden || undefined}>
        {panel}
      </aside>
      <div
        className="split-handle"
        role="separator"
        aria-orientation="vertical"
        aria-label="Ubah lebar panel"
        aria-valuemin={MIN_W}
        aria-valuemax={typeof window === 'undefined' ? 680 : maxWidth()}
        aria-valuenow={hidden ? 0 : width}
        tabIndex={hidden ? -1 : 0}
        onPointerDown={hidden ? undefined : onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={() => commit(DEFAULT_W)}
        onKeyDown={onKeyDown}
        title="Geser untuk mengubah lebar, klik dua kali untuk ukuran awal"
      />
      <button
        type="button"
        className="split-toggle"
        onClick={toggle}
        aria-label={hidden ? 'Tampilkan panel' : 'Sembunyikan panel'}
        title={hidden ? 'Tampilkan panel' : 'Sembunyikan panel'}
      >
        {hidden ? <PanelLeftOpen size={16} aria-hidden="true" /> : <PanelLeftClose size={16} aria-hidden="true" />}
      </button>
      <div className="split-map">{map}</div>
    </div>
  );
};
