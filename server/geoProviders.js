import { getStations, haversineMeters, getCurrentWibHHMM } from './railEngine.js';
import { isGoogleMapsUrl, parseGoogleMapsLink } from './googleMapsLinkParser.js';

const PHOTON_TIMEOUT_MS = 5000;
const OSRM_TIMEOUT_MS = 2500;
const CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_CACHE_ENTRIES = 250;

class LruCache {
  constructor(maxSize = MAX_CACHE_ENTRIES, ttlMs = CACHE_TTL_MS) {
    this.maxSize = maxSize;
    this.ttlMs = ttlMs;
    this.map = new Map();
  }

  get(key) {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      this.map.delete(key);
      return undefined;
    }
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  set(key, value) {
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.maxSize) {
      const oldestKey = this.map.keys().next().value;
      this.map.delete(oldestKey);
    }
    this.map.set(key, { value, expiresAt: Date.now() + this.ttlMs });
  }
}

const photonCache = new LruCache(200, CACHE_TTL_MS);
const routeCache = new LruCache(300, CACHE_TTL_MS);

export const LANDMARKS = [
  {
    label: 'Pondok Pinang',
    subtitle: 'Kebayoran Lama, Jakarta Selatan',
    lat: -6.2715,
    lng: 106.7755,
    keywords: ['pondok pinang', 'kebayoran lama', 'pondok indah', 'lebak bulus'],
  },
  {
    label: 'Senopati / SCBD',
    subtitle: 'Kebayoran Baru, Jakarta Selatan',
    lat: -6.2300,
    lng: 106.8095,
    keywords: ['senopati', 'scbd', 'sudirman central business district', 'kebayoran baru'],
  },
  {
    label: 'Caffe X / Kopi Kalyan Senopati',
    subtitle: 'Jl. Cikajang / Senopati, Jakarta Selatan',
    lat: -6.2368,
    lng: 106.8112,
    keywords: ['caffe x', 'cafe x', 'kopi kalyan', 'kopi', 'senopati', 'cikajang'],
  },
  {
    label: 'Kemang Raya',
    subtitle: 'Mampang Prapatan, Jakarta Selatan',
    lat: -6.2608,
    lng: 106.8133,
    keywords: ['kemang', 'kemang raya', 'kemang village'],
  },
  {
    label: 'Blok M Square',
    subtitle: 'Melawai, Kebayoran Baru, Jakarta Selatan',
    lat: -6.2443,
    lng: 106.7982,
    keywords: ['blok m', 'blok m square', 'melawai', 'm bloc'],
  },
  {
    label: 'Plaza Senayan',
    subtitle: 'Gelora, Tanah Abang, Jakarta Pusat',
    lat: -6.2254,
    lng: 106.7991,
    keywords: ['plaza senayan', 'senayan', 'senayan city', 'gbk'],
  },
  {
    label: 'Grand Indonesia / Bundaran HI',
    subtitle: 'Thamrin, Jakarta Pusat',
    lat: -6.1950,
    lng: 106.8209,
    keywords: ['grand indonesia', 'gi', 'bundaran hi', 'thamrin', 'plaza indonesia'],
  },
  {
    label: 'Sudirman / Dukuh Atas',
    subtitle: 'Kawasan TOD Dukuh Atas, Jakarta Pusat',
    lat: -6.2008,
    lng: 106.8229,
    keywords: ['sudirman', 'dukuh atas', 'tod dukuh atas', 'bni city'],
  },
  {
    label: 'Kuningan / Mega Kuningan',
    subtitle: 'Setiabudi, Jakarta Selatan',
    lat: -6.2292,
    lng: 106.8266,
    keywords: ['kuningan', 'mega kuningan', 'rasuna said', 'setiabudi'],
  },
  {
    label: 'Menteng',
    subtitle: 'Menteng, Jakarta Pusat',
    lat: -6.1956,
    lng: 106.8364,
    keywords: ['menteng', 'taman suropati', 'cikini'],
  },
  {
    label: 'Kota Tua Jakarta',
    subtitle: 'Pinangsia, Taman Sari, Jakarta Barat',
    lat: -6.1352,
    lng: 106.8133,
    keywords: ['kota tua', 'fatahillah', 'glodok'],
  },
  {
    label: 'Bogor / Kebun Raya',
    subtitle: 'Paledang, Bogor Tengah, Kota Bogor',
    lat: -6.5976,
    lng: 106.7996,
    keywords: ['bogor', 'kebun raya bogor', 'kebun raya', 'istana bogor'],
  },
  {
    label: 'Botani Square Bogor',
    subtitle: 'Baranangsiang, Kota Bogor',
    lat: -6.6015,
    lng: 106.8071,
    keywords: ['botani square', 'botani', 'baranangsiang', 'ipb'],
  },
  {
    label: 'Alun-Alun Bogor',
    subtitle: 'Pabaton, Bogor Tengah, Kota Bogor',
    lat: -6.5950,
    lng: 106.7897,
    keywords: ['alun-alun bogor', 'alun alun bogor', 'taman topi'],
  },
  {
    label: 'BSD City / AEON',
    subtitle: 'Pagedangan, Tangerang',
    lat: -6.3042,
    lng: 106.6439,
    keywords: ['bsd', 'bsd city', 'aeon bsd', 'ice bsd', 'the breeze'],
  },
  {
    label: 'Bintaro Jaya Xchange',
    subtitle: 'Pondok Aren, Tangerang Selatan',
    lat: -6.2849,
    lng: 106.7279,
    keywords: ['bintaro', 'bintaro jaya xchange', 'bxc', 'jurangmangu'],
  },
  {
    label: 'Metropolitan Mall Bekasi',
    subtitle: 'Jl. KH Noer Ali, Kalimalang, Bekasi Selatan',
    lat: -6.2486,
    lng: 106.9925,
    keywords: ['metropolitan mall', 'mall metropolitan', 'metmal', 'mm bekasi', 'metropolitan bekasi'],
  },
  {
    label: 'Summarecon Bekasi',
    subtitle: 'Marga Mulya, Bekasi Utara',
    lat: -6.2261,
    lng: 107.0010,
    keywords: ['summarecon bekasi', 'smb', 'bekasi'],
  },
  {
    label: 'Kampus UI Depok',
    subtitle: 'Pondok Cina, Beji, Depok',
    lat: -6.3607,
    lng: 106.8272,
    keywords: ['ui', 'universitas indonesia', 'kampus ui', 'depok', 'balairung ui'],
  },
  {
    label: 'Margonda Depok',
    subtitle: 'Beji / Pancoran Mas, Depok',
    lat: -6.3738,
    lng: 106.8331,
    keywords: ['margonda', 'margo city', 'detos', 'depok'],
  },
  {
    label: 'Cilegon Center Mall',
    subtitle: 'Jl. Jend. A. Yani, Ketileng, Cilegon',
    // Position from OpenStreetMap (Photon); the old value was Stasiun Cilegon's.
    lat: -6.02407,
    lng: 106.07003,
    keywords: ['cilegon', 'cilegon center mall', 'ccm'],
  },
  {
    label: 'Alun-Alun Serang',
    subtitle: 'Kotabaru, Serang, Banten',
    lat: -6.1180,
    lng: 106.1503,
    keywords: ['serang', 'alun-alun serang', 'alun alun serang'],
  },
  {
    label: 'Galuh Mas Karawang',
    subtitle: 'Telukjambe Timur, Karawang',
    lat: -6.3228,
    lng: 107.2912,
    keywords: ['galuh mas', 'karawang', 'kcp'],
  },
  {
    label: 'Pusat Kota Tangerang',
    subtitle: 'Sukasari, Kota Tangerang',
    lat: -6.1783,
    lng: 106.6319,
    keywords: ['tangerang', 'pusat kota tangerang', 'tangcity', 'pasar lama'],
  },
  {
    label: 'Monas / Gambir',
    subtitle: 'Gambir, Jakarta Pusat',
    lat: -6.1754,
    lng: 106.8272,
    keywords: ['monas', 'monumen nasional', 'gambir', 'merdeka'],
  },
  {
    label: 'PIK / Pantai Indah Kapuk',
    subtitle: 'Penjaringan, Jakarta Utara',
    lat: -6.1092,
    lng: 106.7407,
    keywords: ['pik', 'pantai indah kapuk', 'pik avenue'],
  },
];

function scoreTextMatch(queryNorm, targetTexts) {
  let best = 0;
  const tokens = queryNorm.split(/\s+/).filter(Boolean);
  for (const rawText of targetTexts) {
    if (!rawText) continue;
    const text = rawText.toLowerCase();
    if (text === queryNorm) {
      best = Math.max(best, 120);
    } else if (text.startsWith(queryNorm)) {
      best = Math.max(best, 95);
    } else if (text.includes(queryNorm)) {
      best = Math.max(best, 80);
    } else if (tokens.length > 0) {
      let matchedTokens = 0;
      for (const t of tokens) {
        if (text.includes(t)) matchedTokens += 1;
      }
      if (matchedTokens === tokens.length) {
        best = Math.max(best, 65);
      } else if (matchedTokens > 0) {
        best = Math.max(best, 30 * (matchedTokens / tokens.length));
      }
    }
  }
  return best;
}

// Fallback for when the public Photon instance rejects/times out (common from shared Worker IPs).
async function fetchNominatimPlaces(query) {
  const url = new URL('https://nominatim.openstreetmap.org/search');
  url.searchParams.set('q', query.trim());
  url.searchParams.set('format', 'jsonv2');
  url.searchParams.set('limit', '6');
  url.searchParams.set('countrycodes', 'id');
  url.searchParams.set('viewbox', '105.9,-5.9,107.6,-6.8');
  url.searchParams.set('bounded', '1');
  try {
    const res = await fetch(url.href, {
      signal: AbortSignal.timeout(PHOTON_TIMEOUT_MS),
      headers: { 'User-Agent': 'KeretAja/1.0 (+https://github.com/AXIKRO/KeretAja)', Accept: 'application/json' },
    });
    if (!res.ok) return [];
    const rows = await res.json();
    return (Array.isArray(rows) ? rows : [])
      .map((r) => ({
        label: r.name || String(r.display_name || '').split(',')[0] || 'Lokasi',
        subtitle: String(r.display_name || '').split(',').slice(1, 4).join(',').trim() || 'Jabodetabek & Sekitarnya',
        lat: Number(r.lat),
        lng: Number(r.lon),
        source: 'nominatim',
      }))
      .filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lng));
  } catch {
    return [];
  }
}

async function fetchPhotonPlaces(query, biasLatLng) {
  const normalized = query.trim().toLowerCase();
  const cacheKey = biasLatLng
    ? `${normalized}:${biasLatLng.lat.toFixed(2)},${biasLatLng.lng.toFixed(2)}`
    : normalized;
  const cached = photonCache.get(cacheKey);
  if (cached) return cached;

  const url = new URL('https://photon.komoot.io/api/');
  url.searchParams.set('q', query.trim());
  url.searchParams.set('bbox', '105.9,-6.8,107.6,-5.9');
  url.searchParams.set('limit', '6');
  if (biasLatLng && Number.isFinite(biasLatLng.lat) && Number.isFinite(biasLatLng.lng)) {
    url.searchParams.set('lat', String(biasLatLng.lat));
    url.searchParams.set('lon', String(biasLatLng.lng));
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PHOTON_TIMEOUT_MS);

  try {
    const res = await fetch(url.href, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'KeretAja/1.0 (+https://github.com/AXIKRO/KeretAja)',
        Accept: 'application/json',
      },
    });
    clearTimeout(timer);
    if (!res.ok) return [];
    const data = await res.json();
    const features = Array.isArray(data?.features) ? data.features : [];
    const results = [];
    for (const f of features) {
      const coords = f?.geometry?.coordinates;
      if (!Array.isArray(coords) || coords.length < 2) continue;
      const lng = Number(coords[0]);
      const lat = Number(coords[1]);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
      const p = f.properties || {};
      const label = p.name || p.street || p.district || p.city || 'Lokasi';
      const subParts = [p.street !== label ? p.street : null, p.district, p.city, p.state]
        .filter(Boolean);
      results.push({
        label,
        subtitle: subParts.join(', ') || 'Jabodetabek & Sekitarnya',
        lat,
        lng,
        source: 'photon',
      });
    }
    photonCache.set(cacheKey, results);
    return results;
  } catch {
    clearTimeout(timer);
    return [];
  }
}

const ADDRESS_ABBREVIATIONS = [
  [/\b(jl|jln)\.?(?=\s)/gi, 'Jalan'],
  [/\bgg\.?(?=\s)/gi, 'Gang'],
  [/\bkel\.?(?=\s)/gi, 'Kelurahan'],
  [/\bkec\.?(?=\s)/gi, 'Kecamatan'],
  [/\bjaksel\b/gi, 'Jakarta Selatan'],
  [/\bjakpus\b/gi, 'Jakarta Pusat'],
  [/\bjaktim\b/gi, 'Jakarta Timur'],
  [/\bjakbar\b/gi, 'Jakarta Barat'],
  [/\bjakut\b/gi, 'Jakarta Utara'],
];

export function expandIndonesianAbbreviations(text) {
  let out = String(text);
  for (const [re, full] of ADDRESS_ABBREVIATIONS) out = out.replace(re, full);
  return out.replace(/\s+/g, ' ').trim();
}

export async function searchPlaces(query, biasLatLng = null) {
  const trimmed = typeof query === 'string' ? query.trim() : '';
  if (!trimmed) {
    return LANDMARKS.slice(0, 8).map((lm) => ({
      label: lm.label,
      subtitle: lm.subtitle,
      lat: lm.lat,
      lng: lm.lng,
      source: 'landmark',
    }));
  }

  if (isGoogleMapsUrl(trimmed)) {
    const parsed = await parseGoogleMapsLink(trimmed);
    return [
      {
        label: parsed.label,
        subtitle: 'Dari tautan Google Maps',
        lat: parsed.lat,
        lng: parsed.lng,
        source: 'google_maps_link',
      },
    ];
  }

  const queryNorm = trimmed.toLowerCase();
  const candidates = [];

  // (a) Local stations
  const stations = getStations();
  for (const st of stations) {
    const rawName = st.name || '';
    const displayName = /^stasiun\s+/i.test(rawName) ? rawName : `Stasiun ${rawName}`;
    const codeLabel = st.officialCode && st.officialCode !== st.id ? `${st.officialCode}/${st.id}` : st.id;
    // A station's own name beats a match on its city ("Bogor" -> Stasiun Bogor, not Citayam).
    const score = Math.max(
      scoreTextMatch(queryNorm, [
        rawName,
        displayName,
        st.id,
        st.officialCode || '',
        ...(Array.isArray(st.aliases) ? st.aliases : []),
      ]),
      scoreTextMatch(queryNorm, [st.city]) * 0.5,
    );
    if (score >= 25) {
      candidates.push({
        score: score + 10, // prioritize exact station matches
        item: {
          label: displayName,
          subtitle: `${codeLabel} · ${st.city} · ${(st.lines || []).join(', ')}`,
          lat: st.lat,
          lng: st.lng,
          stationId: st.id,
          source: 'station',
        },
      });
    }
  }

  // (b) Curated landmarks
  for (const lm of LANDMARKS) {
    const score = scoreTextMatch(queryNorm, [lm.label, lm.subtitle, ...(lm.keywords || [])]);
    if (score >= 25) {
      candidates.push({
        score: score + 5,
        item: {
          label: lm.label,
          subtitle: lm.subtitle,
          lat: lm.lat,
          lng: lm.lng,
          source: 'landmark',
        },
      });
    }
  }

  // (c) Photon OSM search (skip external network call if query is < 2 chars)
  if (trimmed.length >= 2) {
    // OSM spells streets out ("Jalan"), people type "Jl." — search the expanded form.
    const expanded = expandIndonesianAbbreviations(trimmed);
    let photonResults = await fetchPhotonPlaces(expanded, biasLatLng);
    if (photonResults.length < 3) {
      const extra = await fetchNominatimPlaces(expanded);
      photonResults = [...photonResults, ...extra];
    }
    for (let i = 0; i < photonResults.length; i += 1) {
      candidates.push({
        score: 50 - i * 3,
        item: photonResults[i],
      });
    }
  }

  // Optional proximity tie-breaker
  if (biasLatLng && Number.isFinite(biasLatLng.lat) && Number.isFinite(biasLatLng.lng)) {
    for (const c of candidates) {
      const distKm = haversineMeters(biasLatLng.lat, biasLatLng.lng, c.item.lat, c.item.lng) / 1000;
      c.score += Math.max(0, 5 - distKm * 0.1);
    }
  }

  candidates.sort((a, b) => b.score - a.score);

  const deduped = [];
  for (const { item } of candidates) {
    const normLabel = item.label.toLowerCase().replace(/^stasiun\s+/, '').trim();
    const isDuplicate = deduped.some((existing) => {
      if (item.stationId && existing.stationId === item.stationId) return true;
      const existingNorm = existing.label.toLowerCase().replace(/^stasiun\s+/, '').trim();
      const closeDist = haversineMeters(existing.lat, existing.lng, item.lat, item.lng) < 80;
      return (normLabel === existingNorm && closeDist) || (item.source === existing.source && normLabel === existingNorm);
    });
    if (!isDuplicate) {
      deduped.push(item);
    }
    if (deduped.length >= 8) break;
  }

  return deduped;
}

function getWibClockInfo(dateInput) {
  if (typeof dateInput === 'string' && /^\d{1,2}:\d{2}$/.test(dateInput.trim())) {
    const [hh, mm] = dateInput.trim().split(':').map(Number);
    const nowDay = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Jakarta',
      weekday: 'short',
    }).format(new Date());
    return {
      minutes: hh * 60 + mm,
      isWeekend: nowDay === 'Sat' || nowDay === 'Sun',
    };
  }

  const d = dateInput instanceof Date ? dateInput : new Date();
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
    hour12: false,
  }).formatToParts(d);

  let hour = 0;
  let minute = 0;
  let weekday = '';
  for (const p of parts) {
    if (p.type === 'hour') hour = Number(p.value) % 24;
    if (p.type === 'minute') minute = Number(p.value);
    if (p.type === 'weekday') weekday = p.value;
  }

  return {
    minutes: hour * 60 + minute,
    isWeekend: weekday === 'Sat' || weekday === 'Sun',
  };
}

export function getTrafficMultiplier(dateWib = null, mode = 'motorcycle', isWeekendOverride = undefined) {
  if (mode === 'walk') {
    return { multiplier: 1.0, label: 'Jalan Kaki' };
  }

  const info = getWibClockInfo(dateWib || getCurrentWibHHMM());
  const isWeekend = typeof isWeekendOverride === 'boolean' ? isWeekendOverride : info.isWeekend;
  const mins = info.minutes;
  const isMotor = mode === 'motorcycle';

  // Morning Peak: 06:30 - 09:30 (390..570)
  if (mins >= 390 && mins < 570) {
    if (isWeekend) {
      return {
        multiplier: isMotor ? 1.10 : 1.20,
        label: 'Ramai Lancar (Akhir Pekan)',
      };
    }
    return {
      multiplier: isMotor ? 1.30 : 1.65,
      label: 'Padat (Jam Sibuk Pagi)',
    };
  }

  // Midday: 09:30 - 16:00 (570..960)
  if (mins >= 570 && mins < 960) {
    if (isWeekend) {
      return {
        multiplier: isMotor ? 1.20 : 1.40,
        label: 'Ramai (Akhir Pekan)',
      };
    }
    return {
      multiplier: isMotor ? 1.15 : 1.30,
      label: 'Ramai Lancar',
    };
  }

  // Evening Peak: 16:00 - 20:00 (960..1200)
  if (mins >= 960 && mins < 1200) {
    if (isWeekend) {
      return {
        multiplier: isMotor ? 1.25 : 1.45,
        label: 'Padat (Akhir Pekan)',
      };
    }
    return {
      multiplier: isMotor ? 1.35 : 1.75,
      label: 'Padat (Jam Sibuk Sore)',
    };
  }

  // Night: 20:00 - 06:30
  return {
    multiplier: isMotor ? 1.05 : 1.10,
    label: 'Lancar',
  };
}

function roundTo1k(value) {
  return Math.round(value / 1000) * 1000;
}

function computeOjolFareRange(distanceKm, mode) {
  if (mode === 'walk') {
    return { fareMinIdr: 0, fareMaxIdr: 0 };
  }
  const motorMin = distanceKm <= 2.5
    ? 10000
    : roundTo1k(10000 + (distanceKm - 2.5) * 2600);
  const motorMax = distanceKm <= 2.5
    ? 13000
    : roundTo1k(12000 + (distanceKm - 2.5) * 3400);

  if (mode === 'motorcycle') {
    return { fareMinIdr: motorMin, fareMaxIdr: motorMax };
  }

  // Car (~1.9x - 2.3x motor, minimum Rp16.000)
  return {
    fareMinIdr: Math.max(16000, roundTo1k(motorMin * 1.9)),
    fareMaxIdr: Math.max(20000, roundTo1k(motorMax * 2.3)),
  };
}

export function buildTransitGoogleMapsUrl(origin, dest) {
  return `https://www.google.com/maps/dir/?api=1&origin=${origin.lat},${origin.lng}&destination=${dest.lat},${dest.lng}&travelmode=transit`;
}

async function fetchOsrmBaseRoute(oLat, oLng, dLat, dLng, straightMeters) {
  const key = `${oLat.toFixed(3)},${oLng.toFixed(3)}->${dLat.toFixed(3)},${dLng.toFixed(3)}`;
  const cached = routeCache.get(key);
  if (cached) return cached;

  const url = `https://router.project-osrm.org/route/v1/driving/${oLng},${oLat};${dLng},${dLat}?overview=full&geometries=geojson`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), OSRM_TIMEOUT_MS);

  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'KeretAja/1.0',
        Accept: 'application/json',
      },
    });
    clearTimeout(timer);
    if (!res.ok) throw new Error(`OSRM HTTP ${res.status}`);
    const data = await res.json();
    const route = data?.routes?.[0];
    if (!route || !Number.isFinite(route.distance)) {
      throw new Error('No OSRM route');
    }
    const result = {
      distanceMeters: Math.max(1, Math.round(route.distance)),
      durationSec: Number.isFinite(route.duration) ? route.duration : null,
      geometry: Array.isArray(route.geometry?.coordinates) && route.geometry.coordinates.length >= 2
        ? route.geometry.coordinates
        : [[oLng, oLat], [dLng, dLat]],
      source: 'osrm',
    };
    routeCache.set(key, result);
    return result;
  } catch {
    clearTimeout(timer);
    return {
      distanceMeters: Math.max(1, Math.round(straightMeters * 1.35)),
      durationSec: null,
      geometry: [[oLng, oLat], [dLng, dLat]],
      source: 'fallback',
    };
  }
}

const tableCache = new LruCache(200, CACHE_TTL_MS);

export async function fetchOsrmStationTable(point, stations = []) {
  const oLat = Number(point?.lat);
  const oLng = Number(point?.lng);
  if (!Number.isFinite(oLat) || !Number.isFinite(oLng) || !Array.isArray(stations) || stations.length === 0) {
    return null;
  }

  const validStations = stations.filter((s) => Number.isFinite(Number(s?.lat)) && Number.isFinite(Number(s?.lng)));
  if (validStations.length === 0) return null;

  const key = `${oLat.toFixed(3)},${oLng.toFixed(3)}|${validStations.map((s) => s.id).join(',')}`;
  const cached = tableCache.get(key);
  if (cached) return cached;

  const coords = [`${oLng},${oLat}`, ...validStations.map((s) => `${s.lng},${s.lat}`)].join(';');
  const destinationsParam = validStations.map((_, i) => i + 1).join(';');
  const url = `https://router.project-osrm.org/table/v1/driving/${coords}?sources=0&destinations=${destinationsParam}&annotations=distance,duration`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), OSRM_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'KeretAja/1.0',
        Accept: 'application/json',
      },
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = await res.json();
    const distances = data?.distances?.[0];
    const durations = data?.durations?.[0];
    if (!Array.isArray(distances) || distances.length !== validStations.length) return null;

    const map = new Map();
    validStations.forEach((st, idx) => {
      const dist = distances[idx];
      const dur = Array.isArray(durations) ? durations[idx] : null;
      if (Number.isFinite(dist) && dist >= 0) {
        map.set(st.id, {
          distanceMeters: Math.max(1, Math.round(dist)),
          durationSec: Number.isFinite(dur) ? dur : null,
        });
      }
    });
    if (map.size > 0) {
      tableCache.set(key, map);
      return map;
    }
    return null;
  } catch {
    clearTimeout(timer);
    return null;
  }
}

export async function resolveGoogleMapsLocation(rawUrl) {
  try {
    return await parseGoogleMapsLink(rawUrl);
  } catch (err) {
    if (err?.extractedLabel) {
      const matches = await searchPlaces(err.extractedLabel);
      const top = matches.find((m) => Number.isFinite(m?.lat) && Number.isFinite(m?.lng));
      if (top) {
        return {
          label: top.label || err.extractedLabel,
          lat: top.lat,
          lng: top.lng,
          source: 'google_maps_link',
        };
      }
    }
    throw err;
  }
}

export async function computeRoute(
  origin,
  dest,
  mode = 'motorcycle',
  departureTimeHHMM = null,
  isWeekend = false,
) {
  const oLat = Number(origin.lat);
  const oLng = Number(origin.lng);
  const dLat = Number(dest.lat);
  const dLng = Number(dest.lng);

  const straightMeters = haversineMeters(oLat, oLng, dLat, dLng);
  const travelmode = mode === 'walk' ? 'walking' : 'driving';
  const deepLinks = {
    googleMaps: `https://www.google.com/maps/dir/?api=1&origin=${oLat},${oLng}&destination=${dLat},${dLng}&travelmode=${travelmode}`,
    ...(mode !== 'walk'
      ? {
          gojek: 'https://gojek.link/goride',
          grab: 'https://grab.onelink.me/2695613898',
        }
      : {}),
  };

  if (straightMeters < 15) {
    return {
      distanceMeters: 0,
      distanceKm: 0,
      durationMin: mode === 'walk' ? 2 : 0,
      baseDurationMin: mode === 'walk' ? 2 : 0,
      trafficMultiplier: 1.0,
      trafficLabel: mode === 'walk' ? 'Jalan Kaki' : 'Lancar',
      mode,
      source: 'fallback',
      geometry: [[oLng, oLat], [dLng, dLat]],
      fareMinIdr: 0,
      fareMaxIdr: 0,
      deepLinks,
    };
  }

  const baseRoute = await fetchOsrmBaseRoute(oLat, oLng, dLat, dLng, straightMeters);

  // CRITICAL WALK FIX: never trust OSRM driving duration for walk mode
  if (mode === 'walk') {
    const walkMeters = Math.round(Math.min(baseRoute.distanceMeters, Math.max(straightMeters * 1.25, 1)));
    const durationMin = Math.max(2, Math.ceil(walkMeters / 75)); // ~4.5 km/h
    return {
      distanceMeters: walkMeters,
      distanceKm: Number((walkMeters / 1000).toFixed(2)),
      durationMin,
      baseDurationMin: durationMin,
      trafficMultiplier: 1.0,
      trafficLabel: 'Jalan Kaki',
      mode: 'walk',
      source: baseRoute.source,
      geometry: baseRoute.geometry,
      fareMinIdr: 0,
      fareMaxIdr: 0,
      deepLinks,
    };
  }

  const distanceMeters = baseRoute.distanceMeters;
  const distanceKm = Number((distanceMeters / 1000).toFixed(2));
  const traffic = getTrafficMultiplier(departureTimeHHMM || getCurrentWibHHMM(), mode, isWeekend);

  const urbanSpeedKmh = mode === 'motorcycle' ? 26 : 28;
  const urbanBaseMin = (distanceKm / urbanSpeedKmh) * 60;
  const blendedBaseMin = baseRoute.durationSec
    ? 0.6 * urbanBaseMin + 0.4 * (baseRoute.durationSec / 60)
    : urbanBaseMin;
  const baseDurationMin = Math.max(distanceMeters > 300 ? 4 : 1, Math.round(blendedBaseMin));
  const durationMin = Math.max(baseDurationMin, Math.round(baseDurationMin * traffic.multiplier));
  const { fareMinIdr, fareMaxIdr } = computeOjolFareRange(distanceKm, mode);

  return {
    distanceMeters,
    distanceKm,
    durationMin,
    baseDurationMin,
    trafficMultiplier: traffic.multiplier,
    trafficLabel: traffic.label,
    mode,
    source: baseRoute.source,
    geometry: baseRoute.geometry,
    fareMinIdr,
    fareMaxIdr,
    deepLinks,
  };
}
