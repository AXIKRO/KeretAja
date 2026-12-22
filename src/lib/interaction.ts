import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type TouchEvent as ReactTouchEvent,
} from 'react';

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]';

const openDialogs: RefObject<HTMLElement | null>[] = [];

/**
 * Modal behaviour for one dialog: focus moves in, Tab stays inside, Escape and Back close it,
 * the page behind does not scroll, and focus returns to the opener.
 * Attach the returned ref to the dialog panel (which needs tabIndex={-1}).
 */
export function useDialog<T extends HTMLElement>(open: boolean, onClose: () => void) {
  const ref = useRef<T | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null;
    openDialogs.push(ref);
    document.documentElement.style.overflow = 'hidden';
    // One history entry, so the Back button closes the dialog before it leaves the tab.
    if (!window.history.state?.dialog) window.history.pushState({ dialog: true }, '');
    ref.current?.focus({ preventScroll: true });

    const onPop = () => {
      if (!window.history.state?.dialog) closeRef.current();
    };
    const onKey = (e: KeyboardEvent) => {
      const panel = ref.current;
      if (!panel || openDialogs[openDialogs.length - 1] !== ref) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        closeRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const items = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (el) => el.tabIndex >= 0 && el.getClientRects().length > 0,
      );
      const at = document.activeElement;
      const first = items[0];
      const last = items[items.length - 1];
      const outside = !panel.contains(at);
      if (e.shiftKey && (outside || at === first || at === panel)) {
        e.preventDefault();
        last?.focus();
      } else if (!e.shiftKey && (outside || at === last)) {
        e.preventDefault();
        first?.focus();
      }
    };
    window.addEventListener('popstate', onPop);
    document.addEventListener('keydown', onKey);

    return () => {
      window.removeEventListener('popstate', onPop);
      document.removeEventListener('keydown', onKey);
      openDialogs.splice(openDialogs.indexOf(ref), 1);
      if (openDialogs.length === 0) document.documentElement.style.overflow = '';
      if (opener?.isConnected) opener.focus({ preventScroll: true });
      // Deferred: React StrictMode closes and reopens at once, which must not go back.
      window.setTimeout(() => {
        if (openDialogs.length === 0 && window.history.state?.dialog) window.history.back();
      });
    };
  }, [open]);

  return ref;
}

/** Drag a dialog down by its handle or header to close it (touch and pen only). */
export function useDragToClose(panel: RefObject<HTMLElement | null>, onClose: () => void) {
  const drag = useRef<{ id: number; y: number; at: number; dy: number } | null>(null);

  const move = (dy: string, transition: string) => {
    if (!panel.current) return;
    panel.current.style.transition = transition;
    panel.current.style.transform = dy;
  };

  const end = (e: ReactPointerEvent, cancelled: boolean) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    const flick = d.dy > 30 && d.dy / Math.max(1, e.timeStamp - d.at) > 0.5;
    if (!cancelled && (d.dy > 100 || flick)) {
      move('translateY(100vh)', 'transform 180ms var(--ease-out)');
      window.setTimeout(onClose, 180);
    } else {
      move('', 'transform 200ms var(--ease-out)');
    }
  };

  return {
    onPointerDown: (e: ReactPointerEvent) => {
      // A second finger is ignored, and buttons in the header stay buttons.
      if (e.pointerType === 'mouse' || drag.current) return;
      if ((e.target as Element).closest('button, a, input, select')) return;
      drag.current = { id: e.pointerId, y: e.clientY, at: e.timeStamp, dy: 0 };
      e.currentTarget.setPointerCapture(e.pointerId);
    },
    onPointerMove: (e: ReactPointerEvent) => {
      const d = drag.current;
      if (!d || d.id !== e.pointerId) return;
      d.dy = Math.max(0, e.clientY - d.y);
      move(`translateY(${d.dy}px)`, 'none');
    },
    onPointerUp: (e: ReactPointerEvent) => end(e, false),
    onPointerCancel: (e: ReactPointerEvent) => end(e, true),
  };
}

/** A sideways drag that starts on something that itself moves sideways is not a swipe. */
function ownsSideways(target: Element, root: Element): boolean {
  for (let el: Element | null = target; el && el !== root; el = el.parentElement) {
    if (el.matches('input, select, textarea')) return true;
    if (el.scrollWidth > el.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(el).overflowX)) return true;
  }
  return false;
}

/** Horizontal touch swipe: 1 for leftwards (next), -1 for rightwards (previous). */
export function useSwipe(onSwipe: (step: 1 | -1) => void) {
  const start = useRef<{ x: number; y: number } | null>(null);
  return {
    onTouchStart: (e: ReactTouchEvent) => {
      const t = e.touches[0];
      start.current =
        e.touches.length === 1 && !ownsSideways(e.target as Element, e.currentTarget)
          ? { x: t.clientX, y: t.clientY }
          : null;
    },
    onTouchEnd: (e: ReactTouchEvent) => {
      const from = start.current;
      start.current = null;
      if (!from || e.touches.length > 0) return;
      const dx = e.changedTouches[0].clientX - from.x;
      const dy = e.changedTouches[0].clientY - from.y;
      if (Math.abs(dx) > 60 && Math.abs(dx) > 2 * Math.abs(dy)) onSwipe(dx < 0 ? 1 : -1);
    },
    onTouchCancel: () => {
      start.current = null;
    },
  };
}

/** Arrow, Home and End keys for a role="tablist"; the focused tab is selected. */
export function tabListKeys(e: ReactKeyboardEvent<HTMLElement>) {
  const tabs = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]'));
  const at = tabs.indexOf(document.activeElement as HTMLElement);
  const n = tabs.length;
  const to = { ArrowRight: (at + 1) % n, ArrowLeft: (at - 1 + n) % n, Home: 0, End: n - 1 }[e.key];
  if (at < 0 || to === undefined) return;
  e.preventDefault();
  tabs[to].focus();
  tabs[to].click();
}

/**
 * ARIA combobox keys for a text box with a popup list. Give the list `listId`, and each entry
 * role="option", an id, tabIndex={-1} and aria-selected={activeId === its id}.
 */
export function useCombobox(listId: string, open: boolean, setOpen: (open: boolean) => void) {
  const [active, setActive] = useState('');
  useEffect(() => {
    if (!open) setActive('');
  }, [open]);
  const activeId = open ? active : '';

  const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Tab') return setOpen(false);
    if (e.key === 'Escape') {
      if (open) e.preventDefault();
      return setOpen(false);
    }
    const options = Array.from(document.getElementById(listId)?.querySelectorAll<HTMLElement>('[role="option"]') ?? []);
    const at = options.findIndex((o) => o.id === activeId);
    const n = options.length;
    if (e.key === 'Enter') {
      if (at >= 0) {
        e.preventDefault();
        options[at].click();
      }
      return;
    }
    // Home and End move the text caret until the reader has stepped into the list.
    const to = {
      ArrowDown: (at + 1) % n,
      ArrowUp: at <= 0 ? n - 1 : at - 1,
      Home: at >= 0 ? 0 : undefined,
      End: at >= 0 ? n - 1 : undefined,
    }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    if (!open) return setOpen(true);
    if (!options[to]) return;
    setActive(options[to].id);
    options[to].scrollIntoView({ block: 'nearest' });
  };

  return {
    activeId,
    reset: () => setActive(''),
    inputProps: {
      role: 'combobox',
      'aria-expanded': open,
      'aria-controls': listId,
      'aria-activedescendant': activeId || undefined,
      'aria-autocomplete': 'list' as const,
      onKeyDown,
    },
  };
}

// One polite live region for the whole app. It has to exist before its text changes.
const liveRegion = typeof document === 'undefined' ? null : document.createElement('div');
if (liveRegion) {
  liveRegion.className = 'sr-only';
  liveRegion.setAttribute('role', 'status');
  document.body.appendChild(liveRegion);
}

/** Say something to screen readers without moving focus or interrupting. */
export function announce(message: string) {
  if (!liveRegion) return;
  liveRegion.textContent = '';
  window.setTimeout(() => {
    liveRegion.textContent = message;
  }, 100);
}

/** Announce a message each time it changes to something new. */
export function useAnnounce(message: string | null | undefined) {
  useEffect(() => {
    if (message) announce(message);
  }, [message]);
}

/** For scrolls started from code: CSS cannot override the behaviour passed to scrollTo(). */
export function scrollBehavior(): ScrollBehavior {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
}
