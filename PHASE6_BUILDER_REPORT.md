# Ballast Phase 6 (builder): laporan heatmap kalender, histogram headroom, audit 1h

Tujuan: memasang variasi grafik yang lebih kaya ke spec overview dan services Ballast pada lapisan builder saja, yaitu (1) heatmap kalender 90 hari per monitor di spec Services, (2) histogram distribusi headroom di spec overview, dan (3) verifikasi jalur sparkline range 1h agar pergantian 6h ke 1h tidak menghasilkan grafik yang pecah atau terpotong, tanpa mengedit contract, server, store, spec, atau renderer.

## 1. Helper `calendarizeStrip90` (`lib/ui-builder.ts`, diekspor untuk test)

Algoritma persis seperti yang ditugaskan, murni dan tanpa sorting tambahan:

1. Input kosong menghasilkan `[]`.
2. Offset hari kerja dihitung dari bucket pertama dalam waktu LOKAL: `(getDay() + 6) % 7`, dengan Senin = 0 sampai Minggu = 6.
3. Sel terisi sebanyak offset tersebut di depan (nilai 0, artinya tidak ada data), lalu setiap bucket dipetakan berurutan sesuai urutan yang diberikan strip dari store (naik menurut `atMs`, berakhir sekarang): `ok === true` menjadi 1, `ok === false` menjadi 2, selain itu 0.
4. Array sel digembok ke kelipatan 7 dengan padding 0 di akhir, lalu dipotong menjadi kolom minggu yang masing-masing tepat 7 sel.

Padding adalah sel eksplisit bernilai 0 (no data), bukan hasil probe karangan. Strip 90 hari menghasilkan paling banyak 14 minggu (90 hari ditambah maks 6 sel awal lalu digembok ke 7), jauh di bawah batas skema heatmap 53 minggu.

Keputusan yang dicatat: helper tidak mengurutkan ulang input. Urutan naik dari store adalah kontraknya, sama seperti pemakaian strip mentah yang sudah ada sebelumnya. Mengurutkan ulang di builder akan menyembunyikan bug urutan di sumber data, bukan memperbaikinya.

## 2. Wiring Services (`buildServicesSpec`)

Di dalam blok `strip90 !== null` yang sudah ada, setelah node strip `90d` dan sebelum baris metrik, builder kini mendorong node heatmap hanya bila hasil kalendarisasi tidak kosong:

```ts
{ kind: "heatmap", label: "90 days", weeks, ariaLabel: strip90Summary }
```

`strip90Summary` adalah string ringkasan yang sama persis dengan `ariaLabel` strip 90d yang sudah ada (nama monitor, jumlah hari ok, jumlah hari gagal, jumlah hari tanpa probe), kini dihitung sekali dan dipakai bersama oleh kedua node. Urutan anak kartu monitor menjadi: baris pill dan URL, strip 24h, strip 90d, heatmap, baris metrik, baris tombol.

Tidak ada shim yang diperlukan. Saat typecheck dijalankan, `lib/ui-spec.ts` dari worker paralel sudah memuat kind `heatmap` dengan bentuk persis yang disepakati (union di baris 84, skema zod baris 253 sampai 264, batas `SPEC_MAX_HEATMAP_WEEKS = 53`), sehingga builder memakai tipe `UiNode` yang nyata secara langsung. Pemeriksaan awal sesi ini memang menemukan kind tersebut belum ada, lalu ditemukan sudah mendarat di tengah sesi; keputusan shim per instruksi kickoff didasarkan pada keadaan tipe saat typecheck, bukan tebakan.

## 3. Histogram distribusi headroom (`buildOverviewSpec`)

Ditambahkan setelah `historyCard` dan kartu-kartu sparkline dashboard (`dashboardCards`), sebelum kartu `Memory by kind`, hanya bila semua syarat berikut terpenuhi: `chartPoints.length >= 12` dan `max > min` dari nilai headroom yang terplot.

Aturan binning (konstanta bernama `HEADROOM_HISTOGRAM_BINS = 12`):

- 12 bin dengan lebar sama antara minimum dan maksimum headroom pada `chartPoints` yang sama persis dengan yang digambar chart area. Karena sumbernya array yang sama, jumlah semua hitungan selalu sama dengan `chartPoints.length`.
- Indeks bin suatu nilai adalah `floor((value - min) / width)`, dijepit ke bin terakhir untuk nilai maksimum.
- Label bin adalah tepi bawah bin diformat dengan `formatBytes` yang sudah ada.
- Node chart memakai `chartKind: "bar"`, satu seri bernama `Samples`, `unit: "samples"`, dan `source: "range distribution"`.
- Judul kartu persis `Headroom distribution`.

Kartu dilewati sama sekali untuk kurang dari 12 poin (histogram dari segelintir sampel tidak mengatakan apa pun) dan untuk rentang nol (`max == min`, tidak ada bin yang bisa digambar). Tidak ada data yang dibuat: setiap hitungan adalah poin nyata dari seri yang sudah ditampilkan.

## 4. Audit jalur 1h di lapisan builder: tidak ditemukan misalignment

Kesimpulan: tidak ada bug keselarasan yang konkret di builder, jadi perilaku builder tidak diubah untuk butir ini. Bukti per jalur:

- Chart area pada range non-default: `chartPoints` dibangun dengan memfilter poin metrik yang `headroomBytes` nya non-null, lalu `labels` dan `values` dipetakan dari array `chartPoints` yang sama. Panjang selalu sejajar; tidak ada filter terpisah di sisi label.
- Sparkline dashboard: setiap `values` dibangun dengan `points.map(...)` per field (CPU, Memory, Temperature, GPU, busy, dan IO). Panjang array selalu sama dengan `points.length` dan null dipertahankan di posisinya, tidak pernah difilter keluar. Satu-satunya pemfilteran null ada di perhitungan `min`/`max` (`paddedRange`) dan pencarian `latest`, dan keduanya tidak mengubah array nilai yang dikirim.
- Sumber poin pada 1h: server memasok `dashboardPoints` yang sudah dipetakan dari `metricPoints` untuk semua range non-default (`server.ts` baris 1401 sampai 1404), dan fallback builder memakai pemetaan yang sama bila `dashboardPoints` absen. Pemetaan itu 1:1 terhadap poin metrik.
- Sisi tampilan: `segmentsOf` di `components/genui-renderer.tsx` (baris 52 sampai 88) sudah menjembatani run null pendek (maksimal 2 sampel) dengan interpolasi linear, persis mitigasi yang membuat range 1h dulu terlihat pecah menurut komentar di kode tersebut. Gap yang lebih panjang tetap putus secara visual, yang memang benar.
- Kasus ujung yang terverifikasi bukan bug: bila semua temperatur null, `paddedRange` menghasilkan rentang kosong sehingga `min`/`max` sparkline absen; renderer menggantinya dari nilai numerik yang ada (atau 0 dan 1 bila tidak ada), dan segmen kosong berarti tidak ada garis yang digambar, dengan label latest `--`. Itu placeholder yang jujur, bukan grafik yang terpotong.

Satu perilaku lama yang teramati dan sengaja tidak diubah di irisan ini: pemetaan metrik ke poin dashboard mengubah `memUsedPercent` null menjadi 0. Itu bukan misalignment panjang (array tetap sejajar), berada di `lib/dashboard-history.ts` di luar file tugas, dan mengubahnya adalah keputusan kontrak tersendiri, bukan perbaikan keselarasan.

Test baru mengunci bukti ini: pada range 1h dengan null berserakan, nilai CPU tetap `[10, null, 20, null, 30]`, nilai temperatur tetap `[60, null, 62, null, 64]`, semua panjang sparkline sama dengan jumlah poin metrik, dan chart area sejajar (4 label untuk 4 nilai headroom non-null).

## File yang berubah (milik worker ini saja)

- `lib/ui-builder.ts`: helper `calendarizeStrip90` yang diekspor, konstanta `HEADROOM_HISTOGRAM_BINS`, blok histogram di `buildOverviewSpec`, dan wiring node heatmap di `buildServicesSpec`.
- `test/ui-spec.test.mjs`: 9 test baru (4 untuk `calendarizeStrip90`, 2 untuk wiring heatmap Services, 2 untuk histogram, 1 untuk keselarasan 1h).
- `PHASE6_BUILDER_REPORT.md`: laporan ini.

Tidak ada file lain yang disentuh worker ini. Perubahan pada `lib/ui-spec.ts`, `components/genui-renderer.tsx`, dan `test/ui-heatmap-schema.test.mjs` yang muncul selama sesi adalah milik worker paralel dan hanya dibaca untuk verifikasi bentuk dan perilaku.

## Test dan typecheck (output nyata)

Baseline diukur sebelum kode disentuh pada sesi ini: `npm test` hijau dengan 138 test.

Sesudah perubahan, perintah yang sama menghasilkan (154 = 138 baseline + 9 test baru worker ini + 7 test dari file worker paralel yang mendarat selama sesi):

```text
ℹ tests 154
ℹ pass 154
ℹ fail 0
```

Perintah `npm run typecheck` keluar bersih tanpa output error. `bb plugin build` sengaja tidak dijalankan, dan tidak ada commit atau reload, sesuai instruksi (parent yang mengintegrasikan dan membangun).

Catatan integrasi untuk parent: tidak ada shim yang perlu dibersihkan. Bentuk node heatmap yang dipakai builder persis bentuk kesepakatan tugas dan persis tipe yang sudah ada di `lib/ui-spec.ts`: `{ kind: "heatmap", label: string, weeks: Array<Array<0|1|2|null>>, ariaLabel?: string }`. Node histogram memakai node `chart` bar yang sudah ada, jadi renderer tidak butuh perubahan untuk butir ini di luar pekerjaan paralelnya sendiri.

## Batas yang disengaja

- Heatmap mengasumsikan urutan strip naik dari store apa adanya; helper tidak mengurutkan ulang dan tidak menyisipkan hari yang hilang di tengah strip (bucket yang hilang di tengah menjadi minggu yang lebih pendek dari potongan aslinya, bukan sel rekayasa).
- Label histogram hanya tepi bawah tiap bin. Rentang penuh tiap bin bisa dibaca dari dua label berurutan, tetapi label atas bin terakhir tidak digambar.
- Bin dengan lebar sama berarti outlier tunggal dapat menekan lebar bin efektif. Itu konsekuensi langsung dari aturan binning yang disepakati, bukan bug.
- Histogram hanya membaca `chartPoints` pada range aktif; mengganti range mengganti distribusinya, sama seperti chart area di atasnya.

## Prinsip poteto-mode yang mengubah pilihan konkret

File `/home/todayz/.agents/skills/poteto-mode/worker.md` dibaca sebelum pekerjaan lain, sesuai baris pertama kickoff.

- "Never call a tool that shows a person a question. Make any choice you can undo, then say what you chose and why": nama seri histogram `Samples`, posisi kartu setelah area dashboard, dan keputusan memakai tipe heatmap nyata berdasarkan keadaan `ui-spec.ts` saat typecheck (bukan shim yang ditebak dari keadaan awal sesi) semuanya diputuskan sendiri dan dicatat di sini.
- "The change must be no worse than its base and pass its own tests": baseline 138 test hijau diukur lebih dulu, dan angka yang sama menjadi pagarnya sampai akhir sesi.
- "Hold or block only for a failing run at this head or a bug a user would hit": audit 1h tidak menemukan bug misalignment, jadi tidak ada perilaku builder yang dikarang untuk mengatasinya; temuan negatifnya dilaporkan dengan bukti alih-alih interpolasi baru di builder.
- "Put evidence logs, run histories and long tables in a file": seluruh bukti (aturan padding, aturan binning, jalur audit per fungsi, dan output test verbatim) berada di laporan ini.
