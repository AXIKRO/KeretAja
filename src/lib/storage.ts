import type { FavoriteRoute, FavoriteRouteKind, RoutineTrip, SavedPlace, UserPreferences } from '@shared/types';

const KEYS = {
  clientId: 'keretaja.clientId.v1',
  savedPlaces: 'keretaja.savedPlaces.v1',
  routineTrips: 'keretaja.routineTrips.v1',
  preferences: 'keretaja.preferences.v1',
  favoriteStations: 'keretaja.favoriteStations.v1',
  favoriteRoutes: 'keretaja.favoriteRoutes.v1',
} as const;

const DEFAULT_PREFERENCES: UserPreferences = {
  arrivalBufferMin: 10,
  entryBufferMin: 10,
  accessMode: 'motorcycle',
  displayAuthor: 'Komuter',
};

function safeReadJson<T>(key: string, fallback: T): T {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return fallback;
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function safeWriteJson<T>(key: string, value: T): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

function generateId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function getClientId(): string {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return 'komuter_session';
    }
    const existing = window.localStorage.getItem(KEYS.clientId);
    if (existing && existing.trim()) return existing;
    const created = generateId('ka');
    window.localStorage.setItem(KEYS.clientId, created);
    return created;
  } catch {
    return 'komuter_session';
  }
}

export function getSavedPlaces(): SavedPlace[] {
  const list = safeReadJson<SavedPlace[]>(KEYS.savedPlaces, []);
  return Array.isArray(list) ? list : [];
}

export type NewSavedPlaceInput = Omit<SavedPlace, 'id' | 'createdAt'> &
  Partial<Pick<SavedPlace, 'id' | 'createdAt'>>;

export function addSavedPlace(place: NewSavedPlaceInput): SavedPlace[] {
  const current = getSavedPlaces();
  const nextItem: SavedPlace = {
    ...place,
    id: place.id || generateId('place'),
    createdAt: place.createdAt || new Date().toISOString(),
  };
  const updated = [nextItem, ...current.filter((p) => p.id !== nextItem.id)];
  safeWriteJson(KEYS.savedPlaces, updated);
  return updated;
}

export function deleteSavedPlace(id: string): SavedPlace[] {
  const updated = getSavedPlaces().filter((p) => p.id !== id);
  safeWriteJson(KEYS.savedPlaces, updated);
  return updated;
}

export function getRoutineTrips(): RoutineTrip[] {
  const list = safeReadJson<RoutineTrip[]>(KEYS.routineTrips, []);
  return Array.isArray(list) ? list : [];
}

export type NewRoutineTripInput = Omit<RoutineTrip, 'id' | 'createdAt'> &
  Partial<Pick<RoutineTrip, 'id' | 'createdAt'>>;

export function addRoutineTrip(trip: NewRoutineTripInput): RoutineTrip[] {
  const current = getRoutineTrips();
  const nextItem: RoutineTrip = {
    ...trip,
    id: trip.id || generateId('routine'),
    createdAt: trip.createdAt || new Date().toISOString(),
  };
  const updated = [nextItem, ...current.filter((t) => t.id !== nextItem.id)];
  safeWriteJson(KEYS.routineTrips, updated);
  return updated;
}

export function deleteRoutineTrip(id: string): RoutineTrip[] {
  const updated = getRoutineTrips().filter((t) => t.id !== id);
  safeWriteJson(KEYS.routineTrips, updated);
  return updated;
}

export function getPreferences(): UserPreferences {
  const stored = safeReadJson<Partial<UserPreferences>>(KEYS.preferences, {});
  return {
    arrivalBufferMin:
      typeof stored.arrivalBufferMin === 'number' && Number.isFinite(stored.arrivalBufferMin)
        ? Math.max(0, Math.min(30, stored.arrivalBufferMin))
        : DEFAULT_PREFERENCES.arrivalBufferMin,
    entryBufferMin:
      typeof stored.entryBufferMin === 'number' && Number.isFinite(stored.entryBufferMin)
        ? Math.max(5, Math.min(25, stored.entryBufferMin))
        : DEFAULT_PREFERENCES.entryBufferMin,
    accessMode:
      stored.accessMode === 'walk' ||
      stored.accessMode === 'motorcycle' ||
      stored.accessMode === 'car'
        ? stored.accessMode
        : DEFAULT_PREFERENCES.accessMode,
    displayAuthor:
      typeof stored.displayAuthor === 'string' && stored.displayAuthor.trim()
        ? stored.displayAuthor.trim().slice(0, 40)
        : DEFAULT_PREFERENCES.displayAuthor,
  };
}

export function savePreferences(prefs: UserPreferences): UserPreferences {
  const normalized: UserPreferences = {
    arrivalBufferMin: Math.max(0, Math.min(30, Math.round(prefs.arrivalBufferMin))),
    entryBufferMin: Math.max(5, Math.min(25, Math.round(prefs.entryBufferMin))),
    accessMode: prefs.accessMode,
    displayAuthor: prefs.displayAuthor.trim().slice(0, 40) || 'Komuter',
  };
  safeWriteJson(KEYS.preferences, normalized);
  return normalized;
}

export function getFavoriteStationIds(): string[] {
  const list = safeReadJson<string[]>(KEYS.favoriteStations, ['THB', 'MRI', 'SUD']);
  return Array.isArray(list) ? list : ['THB', 'MRI', 'SUD'];
}

export function toggleFavoriteStationId(id: string): string[] {
  const current = getFavoriteStationIds();
  const exists = current.includes(id);
  const updated = exists ? current.filter((item) => item !== id) : [id, ...current];
  safeWriteJson(KEYS.favoriteStations, updated);
  return updated;
}

export const FAVORITE_ROUTES_EVENT = 'keretaja:favorite-routes';

export function getFavoriteRoutes(): FavoriteRoute[] {
  const list = safeReadJson<FavoriteRoute[]>(KEYS.favoriteRoutes, []);
  return Array.isArray(list) ? list.filter((r) => r && r.fromStationId && r.toStationId) : [];
}

function writeFavoriteRoutes(list: FavoriteRoute[]): FavoriteRoute[] {
  safeWriteJson(KEYS.favoriteRoutes, list);
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(FAVORITE_ROUTES_EVENT));
  return list;
}

/** Home and work hold one route each; saving again replaces it. Others stack, newest first, max 6. */
export function saveFavoriteRoute(kind: FavoriteRouteKind, fromStationId: string, toStationId: string): FavoriteRoute[] {
  const current = getFavoriteRoutes().filter(
    (r) =>
      !(kind !== 'other' && r.kind === kind) &&
      !(r.fromStationId === fromStationId && r.toStationId === toStationId),
  );
  const item: FavoriteRoute = {
    id: generateId('route'),
    kind,
    fromStationId,
    toStationId,
    createdAt: new Date().toISOString(),
  };
  return writeFavoriteRoutes([item, ...current].slice(0, 8));
}

export function deleteFavoriteRoute(id: string): FavoriteRoute[] {
  return writeFavoriteRoutes(getFavoriteRoutes().filter((r) => r.id !== id));
}
