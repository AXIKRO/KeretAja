# KeretAja

Asisten perjalanan pintar **KRL Commuter Line Jabodetabek** dan **KA Lokal penyambung** (Merak, Walahar, Jatiluhur) berbasis **Web App Mobile-First / Progressive Web App (PWA)** dengan arsitektur *zero-cost* (tanpa API berbayar).

## Fitur Utama

1. **Jadwal KRL & KA Lokal Hybrid + Cache Offline**: Papan keberangkatan per stasiun & arah, hitung mundur, detail stasiun singgah, indikator sumber data (`Jadwal GAPEKA` / `Terkoreksi Laporan`), dan cache offline di IndexedDB.
2. **Peta Interaktif Stasiun & Info Akses**: Peta jalur rel resmi, deteksi stasiun terdekat, pintu masuk/keluar & aksesibilitas, area parkir, titik drop-off Ojol, serta integrasi halte TransJakarta / JakLingko / MRT / LRT.
3. **Prediksi Jam Berangkat (`N-1` Backward Planning)**: Masukkan target jam tiba (mis. `10:00`), aplikasi otomatis menghitung mundur jam keluar rumah dengan kereta pengaman `N-1` (`X - 10 menit`), perbandingan `N` (mepet) / `N-1` (aman) / `N-2` (santai), slider kustomisasi buffer, peringatan jeda KA Lokal (>45 mnt), countdown live, dan ekspor `.ics` / Google Calendar.
4. **Routing Multimodal Door-to-Door**: Kombinasi stasiun naik & turun terbaik (dengan 2–3 alternatif cepat), pencarian 4-lapis (stasiun lokal, Photon OSM, **tempel link Google Maps**, & pin di peta), serta perbandingan **Jalan Kaki vs Transum vs Ojol** lengkap dengan kisaran tarif dan deep link Google Maps, Gojek, & Grab.
5. **Posisi Kereta Real-Time (Hybrid)**: Visualisasi pergerakan kereta aktif di atas jalur rel berdasarkan interpolasi jadwal GAPEKA yang dikoreksi secara dinamis oleh laporan delay komunitas.

## Arsitektur Zero-Cost (First Launch Rp0)

- **Frontend**: React 19 + TypeScript + Vite + Vanilla CSS (mobile-first Swiss/Japanese commuter wayfinding design).
- **Peta & Tile**: MapLibre GL JS + OpenFreeMap vector tiles (+ fallback skematis SVG jika WebGL tidak tersedia).
- **Pencarian Lokasi**: Indeks lokal stasiun & landmark + Photon (OSM) + parser aman link Google Maps (dengan proteksi SSRF whitelist domain & blokir IP privat).
- **Routing Jalan**: OSRM public driving dengan cache grid, fallback Haversine×1.35, koreksi kecepatan jalan kaki realistis, dan matriks faktor kemacetan jam sibuk Jabodetabek (WIB).
- **Backend & Deploy**: Express 5 (`server/app.js`) yang dapat dijalankan lokal (`server.js`) maupun langsung di Vercel Serverless Functions (`api/index.js` + `vercel.json`).

## Menjalankan Secara Lokal

```bash
# Install dependensi (bun atau npm)
bun install

# Jalankan mode pengembangan (frontend Vite + jalankan server API di port 8080)
npm start
# di terminal lain:
npm run dev

# Build produksi & jalankan single server
bun run build
npm start
```

Buka `http://localhost:8080`.

## Pengujian

```bash
# Unit test engine jadwal, CSA N-1, tarif, link parser & SSRF guard, laporan komunitas
npm run test:unit

# End-to-end test Playwright (pastikan server berjalan atau biarkan skrip yang mengetes)
python3 tests/e2e/run_e2e.py
```

## Deploy ke Cloudflare Pages

1. Build aplikasi dengan `npm run build` (menghasilkan `dist/`).
2. Konfigurasi sudah tersedia di `wrangler.toml` dan seluruh endpoint `/api/v1/*` dijalankan otomatis lewat **Cloudflare Pages Functions** (`functions/api/[[path]].js`).
3. Deploy lewat CLI: `npx wrangler pages deploy dist --project-name=keretaja --branch=main`.

## Deploy ke Vercel

1. Hubungkan repositori `AXIKRO/KeretAja` di dashboard Vercel.
2. Vercel akan membaca `vercel.json` secara otomatis (`buildCommand: npm run build`, `outputDirectory: dist`, `/api/*` → `/api/index.js`).
3. Tidak diperlukan API key, kartu kredit, maupun environment variable tambahan.
