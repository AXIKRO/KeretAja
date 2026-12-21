# PRD KeretAja v2: fitur peluncuran

Salinan repo dari Claude Doc "PRD KeretAja v2: fitur peluncuran" (21 Des 2026).

## Ringkasan dan tujuan

KeretAja membantu penumpang KRL Jabodetabek dan KA Lokal tahu kapan harus keluar rumah, naik dari stasiun mana, dan turun di mana. Versi 2 menambah panduan stasiun, rute pintu ke pintu dari alamat, alarm turun, dan filter tujuan, tanpa API berbayar dan tanpa mengarang data jadwal.

Tujuan:
- Orang bisa mengetik alamat (mis. Jl. Radio Dalam) dan tujuan (mis. Cilegon Center Mall) lalu dapat rencana lengkap.
- Di stasiun transit, orang tahu jalur peron mana untuk arah mana.
- Orang tidak kelewatan stasiun tujuan.
- Semua angka yang bukan data resmi diberi label "perkiraan".

## Fitur dan kriteria terima

| Prioritas | Fitur | Kriteria terima | Status |
|---|---|---|---|
| P0 | Pencarian alamat | "Jl. Radio Dalam" dan "Cilegon Center Mall" muncul di saran dan bisa dipilih | Selesai |
| P0 | Rute pintu ke pintu | Rencana berisi ke stasiun, kereta, transit, keluar stasiun, ke tujuan; 2 sampai 4 pilihan stasiun naik dan turun | Selesai |
| P0 | Ikon stasiun di peta | Semua stasiun punya pin; stasiun transit lebih menonjol; label kecil muncul saat zoom | Selesai |
| P0 | Popup stasiun: arah peron | Tab Peron berisi jalur dan arah, dengan sumber | Selesai (26 stasiun) |
| P0 | Filter tujuan ("Turun di") | Di Tanah Abang, pilih Cikarang hanya menampilkan kereta yang berhenti di Cikarang | Selesai |
| P1 | Alarm turun | Getar dan bunyi satu stasiun sebelum tujuan, pakai GPS | Selesai (perlu layar menyala; iPhone tidak bisa getar dari web) |
| P1 | Perkiraan posisi kereta | Rincian kereta menunjukkan posisi perkiraan dan menit sampai stasiun kamu | Selesai, berlabel perkiraan |
| P1 | Fasilitas sekitar 300 m | Minimarket, ATM, parkir motor dari OpenStreetMap, dengan jarak dan tautan arah | Selesai (62 stasiun) |
| P1 | Disclaimer merek | Teks tidak berafiliasi dengan merek mana pun | Selesai |
| P2 | Gerbong terdekat tangga transit | Hanya tampil jika ada sumber terpercaya | Dicari ulang 21 Des: tidak ada sumber resmi; data komunitas (aplikasi tiba, berita detik) tanpa lisensi, jadi tidak dipakai |
| P2 | Nomor KA GAPEKA 2026 | Nomor dari data resmi | Selesai: 1.172 perjalanan dari KP DJKA 116/2026 |
| P2 | Mode offline | Jadwal, peta skematik, info stasiun, rencana antar stasiun tanpa sinyal | Selesai (cari alamat tetap butuh internet) |

## Sumber data dan batasan

- Peta, fasilitas sekitar: OpenStreetMap (ODbL), disimpan sebagai berkas statis.
- Tata letak peron: tabel tata letak di id.wikipedia, ditautkan di setiap stasiun.
- Geocoding: Photon dan Nominatim (gratis), dengan perluasan singkatan (Jl, Gg, Kel, Kec, jaksel, dll).
- Google Places tidak dipakai karena butuh billing.
- 168Railway tidak punya API publik; memakai datanya butuh izin pemiliknya.
- Jadwal: GAPEKA 2026 resmi (KP DJKA 116 Tahun 2026, Kemenhub, berlaku 1 Des 2026), diekstrak ke `data/gapeka2026_krl_compact.txt` dan dibangun ulang dengan `node scripts/build-schedules.mjs`. Kereta fakultatif (nomor berakhiran F) tidak dimasukkan. Perjalanan tambahan dari KAI Commuter di luar keputusan ini belum tercatat. Stasiun baru: Jatake, Tigaraksa, Pondok Rajeg; "Telaga Murni" yang lama ternyata Cibitung.
- Getar di iPhone tidak didukung browser; alarm memakai bunyi dan notifikasi.

## Di luar cakupan dan risiko

- Kepadatan per gerbong (dibatalkan).
- Peta dasar (ubin peta) saat offline; yang tampil peta skematik.
- Risiko: jadwal perkiraan bisa beda dengan papan stasiun; pola jalur peron bisa berubah.

## Rencana uji

- Unit test: `npm run test:unit` (mesin, filter tujuan, data stasiun, singkatan alamat).
- `tsc --noEmit` dan `npm run build` bersih.
- Uji manual di preview Cloudflare dengan lebar layar ponsel: alamat ke Cilegon, popup Manggarai (Peron, Sekitar), filter Tanah Abang ke Cikarang, rincian kereta.

## Round 4 (21 Dec 2026, night): desktop hub and rider tools

- Desktop: left nav rail, one map that stays put across tabs, resizable and foldable left panel (drag, arrow keys, double-click resets; width saved).
- Map: live trains are one GPU map layer, positions run on the device clock, so they no longer jump back every 15 s or move on zoom. Trips past midnight now show.
- Station info ribbon: platforms, nearest minimarket, ATM, motor parking, lifts, escalators and toilets in one strip, in the station sheet and the schedule view. Lifts, escalators and toilets come from OpenStreetMap (200 m); "belum terdata" means not mapped yet.
- Last train: every result for a trip tonight shows today's last train to that station, and warns when it is an hour away or less.
- Favourite routes: save a station pair as Pulang, Ke kantor or Favorit; the planner home shows the next train with a minute countdown and the last train when it is near. API: `GET /api/v1/routes/next?from=&to=`.
- Not done: official KAI Commuter disruption notices. The official site (commuterline.id → kci.id) was not reachable and there is no public feed; we do not use private KAI APIs.
