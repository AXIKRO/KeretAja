function isIPv4(ip) {
  if (typeof ip !== 'string') return false;
  const parts = ip.split('.');
  if (parts.length !== 4) return false;
  return parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) >= 0 && Number(p) <= 255 && (p === '0' || !p.startsWith('0')));
}

function isIPv6(ip) {
  if (typeof ip !== 'string' || !ip.includes(':')) return false;
  return expandIPv6Groups(ip) !== null;
}

function isIpLiteral(host) {
  return isIPv4(host) || isIPv6(host);
}

const ALLOWED_HOSTS = new Set([
  'maps.app.goo.gl',
  'goo.gl',
  'google.com',
  'www.google.com',
  'maps.google.com',
]);

const PATH_REQUIRED_HOSTS = new Set([
  'goo.gl',
  'google.com',
  'www.google.com',
]);

const MAX_REDIRECT_HOPS = 2;
const FETCH_TIMEOUT_MS = 3000;
const MAX_HTML_BYTES = 262144;

function badRequestError(message) {
  const err = new Error(message);
  err.statusCode = 400;
  return err;
}

function normalizeHost(hostname) {
  return String(hostname || '').trim().toLowerCase().replace(/\.+$/, '');
}

function hasValidMapsPath(host, pathname) {
  if (!PATH_REQUIRED_HOSTS.has(host)) return true;
  return pathname === '/maps' || pathname.startsWith('/maps/');
}

export function isGoogleMapsUrl(input) {
  if (typeof input !== 'string') return false;
  const trimmed = input.trim();
  if (!/^https?:\/\//i.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    const host = normalizeHost(parsed.hostname);
    if (!ALLOWED_HOSTS.has(host)) return false;
    return hasValidMapsPath(host, parsed.pathname);
  } catch {
    return false;
  }
}

function isPrivateOrReservedIPv4(ip) {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // multicast & reserved
  return false;
}

function expandIPv6Groups(rawIp) {
  let ip = rawIp.toLowerCase();
  if (ip.includes('%')) return null; // Reject zone identifiers

  // Handle dotted IPv4 tail (e.g. ::ffff:127.0.0.1)
  const lastColon = ip.lastIndexOf(':');
  if (lastColon !== -1 && ip.slice(lastColon + 1).includes('.')) {
    const ipv4Part = ip.slice(lastColon + 1);
    if (!isIPv4(ipv4Part)) return null;
    const octets = ipv4Part.split('.').map(Number);
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    ip = `${ip.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const halves = ip.split('::');
  if (halves.length > 2) return null;

  const left = halves[0] ? halves[0].split(':').filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':').filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 && left.length !== 8) return null;
  if (halves.length === 2 && missing < 1) return null;

  const full = halves.length === 2
    ? [...left, ...Array(missing).fill('0'), ...right]
    : left;

  if (full.length !== 8) return null;
  const groups = full.map((g) => Number.parseInt(g, 16));
  if (groups.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff)) return null;
  return groups;
}

function isPrivateOrReservedIPv6(ip) {
  const groups = expandIPv6Groups(ip);
  if (!groups) return true;

  const isAllZeroPrefix = groups.slice(0, 5).every((g) => g === 0);
  // :: (unspecified) and ::1 (loopback)
  if (isAllZeroPrefix && groups[5] === 0 && groups[6] === 0 && (groups[7] === 0 || groups[7] === 1)) {
    return true;
  }
  // ::ffff:0:0/96 (IPv4-mapped) or ::/96 (IPv4-compatible)
  if (isAllZeroPrefix && (groups[5] === 0xffff || groups[5] === 0)) {
    const a = (groups[6] >> 8) & 0xff;
    const b = groups[6] & 0xff;
    const c = (groups[7] >> 8) & 0xff;
    const d = groups[7] & 0xff;
    if (isPrivateOrReservedIPv4(`${a}.${b}.${c}.${d}`)) return true;
  }
  // fc00::/7 (Unique local)
  if ((groups[0] & 0xfe00) === 0xfc00) return true;
  // fe80::/10 (Link-local)
  if ((groups[0] & 0xffc0) === 0xfe80) return true;
  // fec0::/10 (Site-local deprecated)
  if ((groups[0] & 0xffc0) === 0xfec0) return true;
  // ff00::/8 (Multicast)
  if ((groups[0] & 0xff00) === 0xff00) return true;
  // 2001:db8::/32 (Documentation)
  if (groups[0] === 0x2001 && groups[1] === 0x0db8) return true;

  return false;
}

function validateWhitelistedUrl(rawUrl) {
  if (typeof rawUrl !== 'string') {
    throw badRequestError('Tautan Google Maps harus berupa teks URL yang valid.');
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) {
    throw badRequestError('Tautan Google Maps kosong atau terlalu panjang.');
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw badRequestError('Format tautan Google Maps tidak valid.');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw badRequestError('Protokol tautan tidak diizinkan. Gunakan HTTPS Google Maps.');
  }

  if (parsed.username || parsed.password) {
    throw badRequestError('Tautan tidak boleh mengandung kredensial.');
  }

  if (parsed.port !== '') {
    throw badRequestError('Port non-standar tidak diizinkan pada tautan.');
  }

  const host = normalizeHost(parsed.hostname);
  if (!host || host.startsWith('[') || isIpLiteral(host)) {
    throw badRequestError('Alamat IP langsung tidak diizinkan pada tautan Google Maps.');
  }

  if (!ALLOWED_HOSTS.has(host)) {
    throw badRequestError(`Domain "${host}" bukan domain Google Maps yang diizinkan.`);
  }

  if (!hasValidMapsPath(host, parsed.pathname)) {
    throw badRequestError('Tautan Google harus mengarah ke path /maps.');
  }

  // Upgrade http -> https only for already-validated Google Maps hosts
  parsed.protocol = 'https:';
  return parsed;
}

async function assertSafeResolvedHost(hostname) {
  // On non-Node runtimes (e.g. Cloudflare Workers), edge egress policy blocks private/loopback IPs;
  // strict host whitelist + IP literal checks still run unconditionally above.
  const isNodeRuntime = typeof globalThis.process !== 'undefined' && Boolean(globalThis.process.versions?.node);
  if (!isNodeRuntime) {
    return;
  }

  let records;
  try {
    const dnsMod = 'node:' + 'dns';
    const dns = await import(/* @vite-ignore */ dnsMod);
    records = await dns.default.promises.lookup(hostname, { all: true });
  } catch {
    throw badRequestError(`Gagal memverifikasi DNS untuk host "${hostname}".`);
  }

  if (!Array.isArray(records) || records.length === 0) {
    throw badRequestError(`Tidak ada record DNS valid untuk host "${hostname}".`);
  }

  for (const record of records) {
    const addr = String(record.address || '');
    if (isIPv4(addr)) {
      if (isPrivateOrReservedIPv4(addr)) {
        throw badRequestError('Akses diblokir: alamat IP tujuan termasuk jaringan privat/terlarang.');
      }
    } else if (isIPv6(addr)) {
      if (isPrivateOrReservedIPv6(addr)) {
        throw badRequestError('Akses diblokir: alamat IPv6 tujuan termasuk jaringan privat/terlarang.');
      }
    } else {
      throw badRequestError('Akses diblokir: alamat IP hasil resolusi tidak valid.');
    }
  }
}

function isValidCoordPair(lat, lng) {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

function extractLabelFromUrl(urlObj) {
  const placeMatch = urlObj.pathname.match(/\/maps\/place\/([^/]+)/i);
  if (placeMatch && placeMatch[1]) {
    try {
      const decoded = decodeURIComponent(placeMatch[1].replace(/\+/g, ' ')).trim();
      if (decoded && !/^-?\d+(\.\d+)?,\s*-?\d+(\.\d+)?$/.test(decoded)) {
        return decoded;
      }
    } catch {
      // ignore malformed URI escape
    }
  }

  const qParam = urlObj.searchParams.get('q') || urlObj.searchParams.get('query');
  if (qParam) {
    const cleaned = qParam.replace(/^loc:/i, '').replace(/\+/g, ' ').trim();
    if (cleaned && !/^-?\d+(\.\d+)?,\s*-?\d+(\.\d+)?$/.test(cleaned)) {
      return cleaned;
    }
  }

  return 'Lokasi Google Maps';
}

function extractCoordinatesFromUrl(urlObj) {
  const href = urlObj.href;

  // Prefer exact pin (!3d...!4d...) over viewport center (@lat,lng)
  const pinMatch = href.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/);
  if (pinMatch) {
    const lat = Number.parseFloat(pinMatch[1]);
    const lng = Number.parseFloat(pinMatch[2]);
    if (isValidCoordPair(lat, lng)) {
      return {
        label: extractLabelFromUrl(urlObj),
        lat,
        lng,
        source: 'google_maps_link',
      };
    }
  }

  const atMatch = href.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
  if (atMatch) {
    const lat = Number.parseFloat(atMatch[1]);
    const lng = Number.parseFloat(atMatch[2]);
    if (isValidCoordPair(lat, lng)) {
      return {
        label: extractLabelFromUrl(urlObj),
        lat,
        lng,
        source: 'google_maps_link',
      };
    }
  }

  for (const key of ['q', 'll', 'center', 'query', 'sll']) {
    const val = urlObj.searchParams.get(key);
    if (!val) continue;
    const coordMatch = val.match(/(?:loc:)?\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/i);
    if (coordMatch) {
      const lat = Number.parseFloat(coordMatch[1]);
      const lng = Number.parseFloat(coordMatch[2]);
      if (isValidCoordPair(lat, lng)) {
        return {
          label: extractLabelFromUrl(urlObj),
          lat,
          lng,
          source: 'google_maps_link',
        };
      }
    }
  }

  return null;
}

function isInsideJabodetabekBantenJabar(lat, lng) {
  return lat >= -7.3 && lat <= -5.7 && lng >= 105.5 && lng <= 108.1;
}

function extractCoordinatesFromHtml(html, fallbackLabel = 'Lokasi Google Maps') {
  if (!html) return null;
  const patterns = [
    { regex: /!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/, explicitPin: true },
    { regex: /@(-?\d+\.\d+),(-?\d+\.\d+)/, explicitPin: false },
    { regex: /center=(-?\d+\.\d+)(?:%2C|,) (-?\d+\.\d+)/i, explicitPin: false },
    { regex: /center=(-?\d+\.\d+)(?:%2C|,)(-?\d+\.\d+)/i, explicitPin: false },
    { regex: /\[null,null,(-?\d+\.\d+),(-?\d+\.\d+)\]/, explicitPin: false },
  ];
  for (const { regex, explicitPin } of patterns) {
    const match = html.match(regex);
    if (match) {
      const lat = Number.parseFloat(match[1]);
      const lng = Number.parseFloat(match[2]);
      if (isValidCoordPair(lat, lng) && (explicitPin || isInsideJabodetabekBantenJabar(lat, lng))) {
        return {
          label: fallbackLabel,
          lat,
          lng,
          source: 'google_maps_link',
        };
      }
    }
  }
  return null;
}

async function readLimitedText(response, maxBytes) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let out = '';
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        out += decoder.decode(value, { stream: true });
      }
    }
    out += decoder.decode();
  } finally {
    try {
      await reader.cancel();
    } catch {
      // ignore cancel errors
    }
  }
  return out;
}

export async function parseGoogleMapsLink(rawUrl) {
  let currentUrl = validateWhitelistedUrl(rawUrl);
  let lastExtractedLabel = extractLabelFromUrl(currentUrl);

  // Short-circuit immediately if coordinates are already present in the validated URL
  const directMatch = extractCoordinatesFromUrl(currentUrl);
  if (directMatch) {
    return directMatch;
  }

  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
    const host = normalizeHost(currentUrl.hostname);
    await assertSafeResolvedHost(host);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    let response;
    try {
      response = await fetch(currentUrl.href, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; KeretAja/1.0)',
          Accept: 'text/html,application/xhtml+xml',
        },
      });
    } catch (err) {
      clearTimeout(timer);
      if (err?.name === 'AbortError') {
        throw badRequestError('Permintaan ke tautan Google Maps kehabisan waktu (timeout).');
      }
      throw badRequestError('Gagal mengambil tautan Google Maps.');
    }
    clearTimeout(timer);

    if (response.status >= 300 && response.status < 400) {
      const locationHeader = response.headers.get('location');
      if (!locationHeader) {
        throw badRequestError('Tautan Google Maps mengembalikan redirect kosong.');
      }
      if (hop >= MAX_REDIRECT_HOPS) {
        throw badRequestError('Terlalu banyak redirect pada tautan Google Maps.');
      }

      let nextRaw;
      try {
        nextRaw = new URL(locationHeader, currentUrl.href).href;
      } catch {
        throw badRequestError('URL redirect Google Maps tidak valid.');
      }

      currentUrl = validateWhitelistedUrl(nextRaw);
      const nextLabel = extractLabelFromUrl(currentUrl);
      if (nextLabel && nextLabel !== 'Lokasi Google Maps') {
        lastExtractedLabel = nextLabel;
      }
      const redirectedMatch = extractCoordinatesFromUrl(currentUrl);
      if (redirectedMatch) {
        return redirectedMatch;
      }
      continue;
    }

    if (response.ok) {
      const html = await readLimitedText(response, MAX_HTML_BYTES);
      const label = extractLabelFromUrl(currentUrl) || lastExtractedLabel;
      if (label && label !== 'Lokasi Google Maps') {
        lastExtractedLabel = label;
      }
      const htmlMatch = extractCoordinatesFromHtml(html, lastExtractedLabel || 'Lokasi Google Maps');
      if (htmlMatch) {
        return htmlMatch;
      }
    }

    break;
  }

  const err = badRequestError('Koordinat lokasi tidak ditemukan pada tautan Google Maps tersebut.');
  if (lastExtractedLabel && lastExtractedLabel !== 'Lokasi Google Maps') {
    err.extractedLabel = lastExtractedLabel;
  }
  throw err;
}
