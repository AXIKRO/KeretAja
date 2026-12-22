import React, { useCallback, useEffect, useRef, useState } from 'react';
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react';

/** Rencanakan keeps the map prominent; Jadwal and Profil give the panel the room. */
type Lead = 'map' | 'content';
const STORAGE_KEYS: Record<Lead, string> = {
  map: 'keretaja.panelWidth',
  content: 'keretaja.panelWidth.content',
};
const MIN_W = 320;
const RAIL_W = 92; // keep in step with .app-shell.has-rail

function maxWidth(lead: Lead): number {
  const limit =
    lead === 'map'
      ? Math.min(680, Math.round(window.innerWidth * 0.55))
      : Math.min(960, window.innerWidth - RAIL_W - 360);
  return Math.max(MIN_W, limit);
}

function clamp(w: number, lead: Lead): number {
  return Math.min(maxWidth(lead), Math.max(MIN_W, Math.round(w)));
}

function defaultWidth(lead: Lead): number {
  return lead === 'map'
    ? clamp(Math.min(480, Math.max(420, window.innerWidth * 0.29)), lead)
    : clamp((window.innerWidth - RAIL_W) * 0.6, lead);
}

function readStored(lead: Lead): number | null {
  try {
    const v = Number(window.localStorage.getItem(STORAGE_KEYS[lead]));
    return Number.isFinite(v) && v > 0 ? v : null;
  } catch {
    return null;
  }
}

/** Tell the map its box changed size (MapLibre listens to window resize). */
function nudgeMap() {
  window.dispatchEvent(new Event('resize'));
}

interface Props {
  panel: React.ReactNode;
  map: React.ReactNode;
  lead: Lead;
  /** The map tab hides the panel; the toggle brings it back. */
  collapsed?: boolean;
  onExpand?: () => void;
}

/**
 * Desktop layout: a side panel the user can drag wider or narrower (or fold away),
 * beside one map that stays mounted, so switching tabs never reloads it.
 */
export const ResizableSplit: React.FC<Props> = ({ panel, map, lead, collapsed = false, onExpand }) => {
  const rootRef = useRef<HTMLDivElement | null>(null);
  // Widths the user chose by hand; null means "use the default for this window".
  const [chosen, setChosen] = useState(() => ({ map: readStored('map'), content: readStored('content') }));
  // A content tab with no width of its own still honours the one chosen on Rencanakan.
  const width = clamp(chosen[lead] ?? chosen.map ?? defaultWidth(lead), lead);
  const [, setWindowWidth] = useState(() => window.innerWidth);
  const [folded, setFolded] = useState(false);
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{ startX: number; startW: number; w: number } | null>(null);
  const hidden = collapsed || folded;

  const commit = useCallback(
    (w: number) => {
      const next = clamp(w, lead);
      setChosen((c) => ({ ...c, [lead]: next }));
      try {
        window.localStorage.setItem(STORAGE_KEYS[lead], String(next));
      } catch {}
      requestAnimationFrame(nudgeMap);
    },
    [lead]
  );

  useEffect(() => {
    requestAnimationFrame(nudgeMap);
  }, [hidden, width]);

  useEffect(() => {
    const onResize = () => setWindowWidth(window.innerWidth);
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
    d.w = clamp(d.startW + e.clientX - d.startX, lead);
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
    else if (e.key === 'End') commit(maxWidth(lead));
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
        aria-valuemax={maxWidth(lead)}
        aria-valuenow={hidden ? 0 : width}
        tabIndex={hidden ? -1 : 0}
        onPointerDown={hidden ? undefined : onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={() => commit(defaultWidth(lead))}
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
