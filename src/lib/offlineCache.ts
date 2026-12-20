import type { RailLine, Station, TrainDeparture } from '@shared/types';

const DB_NAME = 'keretaja-offline';
const DB_VERSION = 1;
const STORE_CATALOG = 'catalog';
const STORE_DEPARTURES = 'departures';

export interface CachedCatalogPayload {
  key: 'stations_catalog';
  version: string;
  stations: Station[];
  lines: RailLine[];
  savedAt: string;
}

export interface CachedDeparturesPayload {
  stationId: string;
  station: Station;
  timeWib: string;
  departures: TrainDeparture[];
  savedAt: string;
}

function openOfflineDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      if (typeof window === 'undefined' || !('indexedDB' in window) || !window.indexedDB) {
        resolve(null);
        return;
      }
      const req = window.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_CATALOG)) {
          db.createObjectStore(STORE_CATALOG, { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains(STORE_DEPARTURES)) {
          db.createObjectStore(STORE_DEPARTURES, { keyPath: 'stationId' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function cacheStationsCatalog(data: {
  version: string;
  stations: Station[];
  lines: RailLine[];
}): Promise<void> {
  const db = await openOfflineDb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_CATALOG, 'readwrite');
      const store = tx.objectStore(STORE_CATALOG);
      const record: CachedCatalogPayload = {
        key: 'stations_catalog',
        version: data.version,
        stations: data.stations,
        lines: data.lines,
        savedAt: new Date().toISOString(),
      };
      store.put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    // Fail softly
  } finally {
    db.close();
  }
}

export async function getCachedStationsCatalog(): Promise<CachedCatalogPayload | null> {
  const db = await openOfflineDb();
  if (!db) return null;
  try {
    return await new Promise<CachedCatalogPayload | null>((resolve) => {
      const tx = db.transaction(STORE_CATALOG, 'readonly');
      const store = tx.objectStore(STORE_CATALOG);
      const req = store.get('stations_catalog');
      req.onsuccess = () => resolve((req.result as CachedCatalogPayload) || null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  } finally {
    db.close();
  }
}

export async function cacheStationDepartures(
  stationId: string,
  payload: {
    station: Station;
    timeWib: string;
    departures: TrainDeparture[];
  },
): Promise<void> {
  const db = await openOfflineDb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_DEPARTURES, 'readwrite');
      const store = tx.objectStore(STORE_DEPARTURES);
      const record: CachedDeparturesPayload = {
        stationId,
        station: payload.station,
        timeWib: payload.timeWib,
        departures: payload.departures,
        savedAt: new Date().toISOString(),
      };
      store.put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    // Fail softly
  } finally {
    db.close();
  }
}

export async function getCachedStationDepartures(
  stationId: string,
): Promise<CachedDeparturesPayload | null> {
  const db = await openOfflineDb();
  if (!db) return null;
  try {
    return await new Promise<CachedDeparturesPayload | null>((resolve) => {
      const tx = db.transaction(STORE_DEPARTURES, 'readonly');
      const store = tx.objectStore(STORE_DEPARTURES);
      const req = store.get(stationId);
      req.onsuccess = () => resolve((req.result as CachedDeparturesPayload) || null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  } finally {
    db.close();
  }
}
