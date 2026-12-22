import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';

const kept = new Map<string, unknown>();

/** useState that survives the component unmounting (a tab switch), for this page visit only. */
export function useKept<T>(key: string, initial: T | (() => T)): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState<T>(() =>
    kept.has(key) ? (kept.get(key) as T) : typeof initial === 'function' ? (initial as () => T)() : initial,
  );
  const latest = useRef(value);
  latest.current = value;
  // Written outside React's updater so a result that arrives after a tab switch is not lost.
  const set = useCallback<Dispatch<SetStateAction<T>>>(
    (next) => {
      const resolved = typeof next === 'function' ? (next as (v: T) => T)(latest.current) : next;
      latest.current = resolved;
      kept.set(key, resolved);
      setValue(resolved);
    },
    [key],
  );
  useEffect(() => {
    kept.set(key, latest.current);
  }, [key]);
  return [value, set];
}

export type AppTab = 'plan' | 'schedule' | 'map' | 'info';

// A hash never reaches a server or the service worker, so direct links work on every host and offline.
const TAB_HASH: Record<AppTab, string> = { plan: 'rencana', schedule: 'jadwal', map: 'peta', info: 'profil' };

function tabFromUrl(): AppTab {
  const hash = window.location.hash.slice(1);
  return (Object.keys(TAB_HASH) as AppTab[]).find((tab) => TAB_HASH[tab] === hash) ?? 'plan';
}

/** The main tab, mirrored in the URL so Back, Forward, reload and links work. */
export function useTabRoute(): [AppTab, (tab: AppTab) => void] {
  const [tab, setTab] = useState<AppTab>(tabFromUrl);

  useEffect(() => {
    // A reload while a dialog was open leaves its history entry behind.
    if (window.history.state?.dialog) window.history.back();
    const onPop = () => setTab(tabFromUrl());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const go = useCallback((next: AppTab) => {
    if (next !== tabFromUrl()) {
      // Only the tab goes in the URL: never places, coordinates or anything personal.
      const url = `${window.location.pathname}#${TAB_HASH[next]}`;
      // Leaving from a dialog reuses its history entry, so Back skips the closed dialog.
      if (window.history.state?.dialog) window.history.replaceState(null, '', url);
      else window.history.pushState(null, '', url);
    }
    setTab(next);
  }, []);

  return [tab, go];
}
