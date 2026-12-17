# Ballast Phase 5: laporan tuning grafik dan telemetri bandwidth

Tujuan: (1) menuning rendering grafik Ballast ke tampilan yang lebih halus di renderer GenUI (jalur melengkung, isian gradien, label waktu sumbu, dan garis ambang), dan (2) menambahkan telemetri bandwidth end to end (counter jaringan dan disk read/write di Go core, rate yang dipersistensikan, poin history, tile spec, dan sparkline), tanpa mengubah bentuk payload lama secara tidak aditif dan tanpa dependensi baru.

## Part A: tuning grafik (spec, renderer, builder)

### Skema spec (`lib/ui-spec.ts`)

Field baru bersifat opsional dan terbatas (aditif, payload lama tetap valid):

- Node `chart`: `smooth?: boolean`, `gradient?: boolean`, `axisLabels?: boolean`, dan `thresholds?` berupa array maksimal 3 entri `{value, label?, tone?}`. `value` wajib finite (`z.number().finite()`), `label` maksimal 24 karakter. Jumlah threshold lebih dari 3, nilai tak hingga, NaN, dan label berlebih ditolak zod; renderer juga melewatkan nilai di luar domain plot.
- Node `sparkline`: `smooth?: boolean` dan `gradient?: boolean`.

### Renderer (`components/genui-renderer.tsx`)

- Smoothing: helper murni `smoothPathD` mengubah satu segmen polipoint menjadi kurva kubik Bezier dari konversi Catmull-Rom (titik kontrol dari selisih tetangga dibagi 6, ujung segmen diduplikasi), yang melewati setiap titik data. Bila `smooth` false/absent, polipoint lama dipakai persis. Nilai null tetap memecah segmen seperti sebelumnya; segmen satu titik tetap menjadi lingkaran.
- Gradien: bila `gradient=true` pada area chart dan sparkline, lukisan isian memakai SVG `linearGradient` vertikal per instance (id dari `useId` React dengan karakter kolon dibuang, stop 0.35 di atas menuju 0.02 di bawah, warna mengikuti kelas tone yang ada lewat `currentColor`). Garis stroke tidak berubah. Untuk chart batang gradien dan garis ambang sengaja dilewati: batang tetap memakai fill tone per batang yang ada, karena gradien SVG pada batang HTML tidak punya padanan yang aman tanpa mengganti mesin lukisnya.
- Label sumbu: bila `axisLabels=true`, maksimal 5 label dari `node.labels` ditempatkan merata di bawah plot sebagai SVG `<text>` muted. Label pertama start-anchored dan terakhir end-anchored agar tidak meluber; viewBox bertambah strip 16 unit dan tinggi elemen SVG naik setara (h-24 ke h-[7rem]) supaya skala plot tidak terkompresi.
- Threshold: satu garis horizontal putus-putus (`stroke-dasharray 4 4`) melintasi plot pada y hasil skala nilai threshold terhadap domain gabungan semua series, dengan label kecil rata kanan di atas garis bila ada. Nilai di luar domain atau tak hingga dilewati. Berlaku untuk area/line; dilewati untuk bar.
- `SparklineView` kini memakai komponen `AreaLines` yang sama dengan chart (domain min/max sparkline diteruskan), menghilangkan duplikasi lukisan lama tanpa mengubah bentuk akhir. Tidak ada `dangerouslySetInnerHTML`; semua string spec tetap teks React.

### Builder (`lib/ui-builder.ts`, `lib/pressure.ts`)

- Chart headroom mendapat `smooth: true`, `gradient: true`, `axisLabels: true`.
- Garis threshold diturunkan dari `pressure.thresholds` lewat helper baru `headroomBytesAtUsedPercent(totalBytes, percent)` di `lib/pressure.ts`, yaitu `totalBytes * (1 - percent/100)` yang dibulatkan ke byte utuh. Helper ini adalah invers persis dari `gradePercent` yang memberi level pressure (used fraction terhadap total), jadi garis yang digambar adalah batas yang sama dengan yang dinilai, bukan formula kedua. Label `warn` dan `critical` hanya dimasukkan bila nilai byte keduanya berbeda dan berada di dalam domain plot `[0, max chart]`.
- Semua sparkline dashboard yang ada (CPU, Memory, Temperature, GPU temperature, iGPU busy/VCN) mendapat `smooth: true` dan `gradient: true`.

## Part B: telemetri bandwidth dan disk IO

### Counter Go (`go/ballast-core/io.go`, `io_linux.go`, `io_other.go`)

- `/proc/net/dev`: parser murni `parseNetDevTotals` menjumlahkan `rx_bytes` (field data 1) dan `tx_bytes` (field data 9) semua interface kecuali `lo`; baris malformed dilewati; file hilang atau tanpa interface yang dapat dipakai menghasilkan null.
- `/proc/diskstats`: parser murni `parseDiskstatsTotals` menjumlahkan sectors read (field 6) dan sectors written (field 10) hanya untuk whole disk yang cocok dengan regex nama `sd[a-z]+`, `vd[a-z]+`, `nvme[0-9]+n[0-9]+`, atau `mmcblk[0-9]+`, lalu dikali 512 byte per sektor. Partisi (`sda1`, `nvme0n1p2`), `loop`, dan `ram` tidak pernah cocok.
- Hasilnya satu objek `io` aditif pada `MemorySample` JSON: `{diskReadBytesTotal, diskWriteBytesTotal, netRxBytesTotal, netTxBytesTotal}` sebagai uint64 atau null per sumber. Jalur Linux di `main.go` mengisinya lewat flag `--net-dev` dan `--diskstats` (default jalur /proc asli); `io_other.go` adalah stub non-Linux yang mengembalikan nil sehingga cross-compile darwin tetap utuh dan output darwin tidak berubah (field `omitempty`).

### Contract dan jalur TS (`lib/contract.ts`, `lib/memory.ts`, `lib/gocore.ts`, `lib/host-contract.ts`, `host.ts`)

- `memorySampleSchema.io` opsional nullable (`ioCountersSchema` baru, tiap counter number nullable).
- `metricPointSchema` dan `dashboardPointSchema` mendapat `diskReadBps`, `diskWriteBps`, `netRxBps`, `netTxBps` opsional nullable.
- Sampler fallback TS mengisi `io` dengan null eksplisit pada jalur darwin dan Linux, didokumentasikan di kode: fallback tidak mem-parse /proc/net/dev atau /proc/diskstats; Go Linux adalah pemilik counter.
- Shim `goSampleToMemorySample` meneruskan `io` dengan penyempitan defensif (finite dan non-negatif saja, selain itu null). Host contract mendapat field `io` aditif opsional dan `host.ts` memetakannya dari output Go (`mapGoIo`); jalur TS host membawanya lewat spread sampel yang sama.

### Rate, persistensi, dan history (`lib/store.ts`)

- Migrasi append-only terakhir: tabel `metric_rates(machine_key, at_ms, disk_read_bps, disk_write_bps, net_rx_bps, net_tx_bps, PRIMARY KEY(machine_key, at_ms))`.
- Titik derivasi rate adalah `recordMetricSample`, di bawah throttle 10 detik yang sama: sampel yang ter-throttle tidak menulis baris metrik, extras, rates, dan tidak menggeser counter sebelumnya. Store menyimpan counter sebelumnya per mesin di memori (`prevIoCounters`); rate per channel adalah `deltaBytes * 1000 / deltaMs` bila delta waktu positif dan delta counter tidak negatif. Counter yang mundur (reset/wrap/reboot) menghasilkan null untuk channel itu dan nilai baru menjadi basis delta berikutnya.
- Sampel pertama dengan data IO hanya mengisi counter sebelumnya dan tidak menulis baris rate (tidak ada rate karangan pertama). Sampel tanpa counter yang dapat dipakai sama sekali (null fallback TS, darwin) tidak menulis baris dan tidak menggeser basis.
- Sweep: `metric_rates` dihapus pada horizon retensi raw 48 jam yang sama di `sweepMetrics`, tanpa rollup. `metricsHistory` jalur raw (termasuk ekor raw pada jalur merged) melakukan LEFT JOIN ke `metric_rates` pada `(machine_key, at_ms)` dan merata-ratakan rate per bucket bersama agregat lain; poin rollup membaca rate null secara eksplisit. Konsekuensinya poin history lebih tua dari 48 jam membaca rate null.
- Helper `latestRates(machineKey, nowMs?)` mengembalikan baris rate terbaru beserta `ageMs` untuk tile overview, atau null bila belum ada.
- Semantik cadence yang jujur: rate adalah rata-rata atas interval guard antara dua sampel yang diterima (umumnya 10 sampai 60 detik tergantung cadence dan level). Burst pendek di dalam interval diratakan ke rata-rata interval itu; angka ini bukan throughput sesaat dan tidak boleh dibaca sebagai puncak.

### Server dan UI (`server.ts`, `lib/ui-builder.ts`, `lib/dashboard-history.ts`, `lib/format.ts`)

- Pencatatan tidak berubah tempatnya: guard lokal dan `readPressureRemote` sudah memanggil `recordMetricSample`, dan sampel remote kini membawa `io` bila host mengirimnya, jadi rate mengalir untuk keduanya. Host darwin mengirim null dan tidak menulis baris rate.
- `buildUiSpec` overview kini membaca `store.metricsHistory` pada semua range (sebelumnya hanya non-default) karena seri itulah satu-satunya sumber rate untuk sparkline pada range default 6 jam, di mana ring buffer dashboard tidak menghitung rate. `historyMeta` tetap null pada range default sehingga teks resolusi tidak berubah. `store.latestRates(machineKey)` diteruskan ke `buildOverviewSpec` sebagai input baru `latestRates`.
- Tile metrik: `Disk read`, `Disk write`, `Net down`, `Net up` ditambahkan setelah tile `Disk /` di baris metrik headroom, masing-masing hanya bila channel rate-nya non-null. Formatting memakai helper murni baru `formatBps` di `lib/format.ts` (byte utuh di bawah 1 KiB, satu desimal di atasnya: `999 B/s`, `1.5 KB/s`, `1.0 MB/s`). Helper lama `formatRate` tidak dipakai untuk tile ini karena formatnya per menit untuk sinyal swap.
- Sparkline: hingga empat sparkline IO kondisional (Disk read, Disk write, Net down, Net up), satu per channel yang punya data non-null pada poin aktif, `min` tetap 0, `max` otomatis, `smooth` dan `gradient` true, latest diformat dengan `formatBps`. Sumber poin mengikuti urutan ketersediaan: poin dashboard aktif (yang pada range non-default sudah memetakan rate lewat `dashboardPointFromMetricPoint`) atau, bila tidak membawa rate, `metricPoints` yang disuplai server. Poin ring buffer dari sampel (`dashboardPointFromSample`) tidak membawa rate karena delta counter tidak dihitung di sana; store adalah titik derivasi satu-satunya.
- `dashboardPointFromMetricPoint` meneruskan keempat rate (null bila poin metrik tidak membawanya).

## File yang berubah

Baru:

- `go/ballast-core/io.go`, `io_linux.go`, `io_other.go`: parser murni counter, pembacaan file Linux, stub non-Linux.
- `go/ballast-core/phase5_test.go`: 4 test Go baru.
- `test/phase5.test.mjs`: 11 test TS baru.
- `PHASE5_REPORT.md`: laporan ini.

Berubah:

- `lib/ui-spec.ts`: field chart/sparkline Phase 5 dan tipe `ChartThreshold`.
- `components/genui-renderer.tsx`: smoothing Catmull-Rom, gradien per instance, label sumbu, garis threshold, reuse `AreaLines` untuk sparkline.
- `lib/ui-builder.ts`: default chart headroom, tile rate kondisional, sparkline IO kondisional, flag smoothing/gradien pada semua sparkline.
- `lib/pressure.ts`: helper `headroomBytesAtUsedPercent`.
- `lib/format.ts`: helper `formatBps`.
- `lib/contract.ts`: `ioCountersSchema`, field `io` pada sampel, field rate pada metric dan dashboard point.
- `lib/memory.ts`: `io` null eksplisit pada fallback TS.
- `lib/store.ts`: tabel dan insert `metric_rates`, derivasi rate, sweep 48 jam, join history raw dan ekor raw merged, `latestRates`.
- `lib/gocore.ts`: penerusan dan penyempitan `io` dari output Go.
- `lib/host-contract.ts` dan `host.ts`: field `io` aditif pada kontrak host dan pemetaannya.
- `lib/dashboard-history.ts`: rate diteruskan pada mapping dari metric point.
- `server.ts`: `io` pada sampel remote, pembacaan seri metrik pada semua range overview, `latestRates` ke builder.
- `go/ballast-core/memory.go`: field `Io` omitempty pada `MemorySample`.
- `go/ballast-core/main.go`: flag `--net-dev`/`--diskstats` dan wiring Linux.
- `test/metrics.test.mjs`: ekspektasi `dashboardPointFromMetricPoint` diperbarui dengan sadar untuk empat field rate null baru.

Tidak ada dependensi baru (Go stdlib saja, tanpa dependensi npm baru), tidak ada batas poin chart/sparkline yang berubah, dan tidak ada setting threshold baru.

## Estimasi penyimpanan `metric_rates`

Satu baris per sampel yang diterima throttle per mesin. Pada cadence 10 detik berarti 8.640 baris/hari; dengan empat kolom REAL ditambah primary key, kira-kira 60 byte per baris termasuk overhead index, jadi sekitar 0,5 MB/hari dan sekitar 1 MB untuk jendela retensi penuh 48 jam per mesin. Angka ini sebanding dengan baris `metric_extras` yang sudah ada pada cadence yang sama.

## Test dan typecheck (output nyata)

Baseline sebelum perubahan pada sesi ini: `npm test` hijau dengan 124 test, `go test ./...` di `go/ballast-core` hijau (cached ok).

Perintah `go test ./...` (di `go/ballast-core`): exit 0, output `ok ballastcore`. Jumlah fungsi test lewat `go test -v` yang dihitung sesi ini adalah 77 baris `=== RUN`, termasuk 4 test Phase 5 baru: penjumlahan net/dev dengan loopback dikecualikan dan baris malformed dilewati, penjumlahan diskstats whole-disk saja (partisi `sda1`/`nvme0n1p2`, `loop`, `ram`, dan baris nomor rusak dikecualikan, dikali 512), bentuk null JSON pada objek io, dan degradasi file hilang menjadi null tanpa menggagalkan sampel. `go vet ./...` juga bersih.

Perintah `npm test`: exit 0. Ringkasan output nyata:

```
ℹ tests 135
ℹ pass 135
ℹ fail 0
```

Rinciannya: 124 test baseline tetap hijau (dengan satu pembaruan ekspektasi sadar pada mapping dashboard point di atas), ditambah 11 test baru di `test/phase5.test.mjs` yang mencakup penerimaan dan penolakan skema tuning grafik (lebih dari 3 threshold, threshold tak hingga/NaN, label berlebih), aditivitas contract io dan rate, ambang `formatBps` (999 B/s, 1500 menjadi 1.5 KB/s, 1 MiB menjadi 1.0 MB/s), flag dan nilai threshold chart headroom dari fixture (total 1000, warn 85 menjadi 150 byte, critical 95 menjadi 50 byte, kasus batas berimpit dan di luar domain), flag pada semua sparkline lama, tile dan sparkline IO yang hanya muncul dengan data rate, derivasi rate persis dalam B/s dari dua sampel berurutan, sampel pertama tanpa baris rate, sampel ter-throttle yang tidak menulis rate dan tidak menggeser basis counter, reset counter yang menghasilkan null lalu basis baru, nol baris untuk sampel tanpa counter yang dapat dipakai, join history raw, rate null pada poin rollup, dan sweep yang menghapus rate lama.

Perintah `npm run typecheck`: exit 0, tanpa output error.

Verifikasi tambahan sesi ini (bukan build plugin): binary Go yang dibangun ke direktori temp khusus pengukuran (bukan `scripts/build-go.sh`, bukan `bb plugin build`, dan hasilnya dibuang setelah dipakai) menjalankan `sample` dan melaporkan counter io nyata dari /proc mesin sesi ini (disk read/write total dan net rx/tx total semuanya terisi), dan cross-compile `GOOS=darwin GOARCH=arm64` berhasil sehingga stub `io_other.go` terbukti menutup kompilasi darwin. Angka counter itu potret mesin sesi ini, bukan janji untuk mesin lain.

Sesuai aturan irisan, `bb plugin build` dan `scripts/build-go.sh` SENGAJA tidak dijalankan di sesi ini, tidak ada commit, dan tidak ada reload plugin. Parent membangun plugin dan binary Go sekali setelah review.

## Batas yang disengaja

- Tidak ada rincian per interface atau per disk: hanya total agregat semua interface non-loopback dan semua whole disk. Memecahnya berarti skema counter per perangkat, di luar irisan ini.
- Rate tidak di-rollup: sesudah 48 jam poin history membaca rate null, sama seperti extras Phase 4.
- Darwin dan fallback TS tidak punya counter: `io` null, tidak ada baris rate, tile dan sparkline IO absen. Validitasnya bukan nol buatan; contract sengaja nullable untuk menandainya.
- Bar chart melewatkan gradien dan garis threshold; sparkline tidak punya label sumbu atau threshold (fieldnya memang tidak ada pada node sparkline).
- Rate adalah rata-rata interval guard (10 sampai 60 detik), bukan pengukuran sesaat; burst yang lebih pendek dari interval terlihat sebagai rata-rata yang lebih rendah.
- Counter sebelumnya disimpan di memori store: restart plugin mengosongkannya, sehingga rate pertama sesudah restart baru tersedia pada sampel berikutnya.

## Risiko

- Counter 64-bit/32-bit wrap: kernel menghitung dalam 64-bit untuk sumber ini pada arsitektur umum, tetapi reset counter (reboot, namespace, driver) menghasilkan delta negatif yang oleh store diubah menjadi null untuk channel itu, bukan lonjakan palsu. Counter yang wrap tanpa reset terlihat sama seperti reset dan diperlakukan sama.
- Namespace jaringan kontainer: `/proc/net/dev` mencerminkan network namespace proses yang membaca. Pada konteks binary host yang berjalan di host, itu adalah namespace host yang benar; bila binary kelak dijalankan di dalam kontainer dengan namespace sendiri, totalnya adalah total namespace itu, bukan host. Dokumen ini mencatatnya sebagai batas sumber, bukan bug.
- Device-mapper dan LVM: filter whole-disk tidak mengenal perangkat `dm-*`, jadi volume di atas device-mapper (termasuk banyak instalasi LVM dan enkripsi penuh berbasis dm-crypt) tidak terhitung pada disk rate; yang terhitung adalah disk fisik di bawahnya bila cocok dengan pola nama. Rate disk karena itu adalah batas bawah aktivitas blok perangkat fisik yang dikenali, bukan total mutlak pada semua konfigurasi.
- Nilai counter dapat melewati batas integer aman JavaScript (2^53) setelah bertahun-tahun pada mesin sibuk; shim menerima angka apa adanya dari JSON dan store menyaring finite/non-negatif. Dampak praktisnya pada delta antar sampel berurutan jauh di bawah presisi yang berguna untuk tile, tetapi total absolut yang sangat besar dapat kehilangan digit terakhir.
- Label sumbu adalah string ISO mentah dari `node.labels` (keputusan builder yang ada tidak diubah); pada domain sempit label panjang dapat berdesakan, dibatasi maksimal 5 label dan anchoring ujung.

## Prinsip poteto-mode yang dibaca dan mengubah pilihan konkret

File daun yang benar benar dibaca sesi ini adalah `/home/todayz/.agents/skills/poteto-mode/worker.md`, dibaca sebelum pekerjaan lain sesuai kepala penugasan.

Pilihan konkret yang berubah karenanya:

- Jangan pernah memanggil alat yang menunjukkan pertanyaan kepada manusia, buat pilihan yang bisa dibalik lalu katakan apa yang dipilih dan mengapa: garis threshold tidak dibuatkan setting baru melainkan diturunkan dari threshold pressure yang ada lewat satu helper bersama di `lib/pressure.ts`; bar chart melewatkan gradien/threshold dengan alasan mesin lukisnya didokumentasikan di renderer dan laporan ini; sampel pertama tanpa baris rate dan rate rata-rata interval dinyatakan sebagai keputusan final irisan di laporan, bukan pertanyaan terbuka.
- Perubahan harus tidak lebih buruk dari basisnya dan lulus testnya sendiri: baseline 124 test TS dan go test hijau dijalankan sebelum kode disentuh, dan angka yang sama menjadi pagarnya, berakhir di 135 test TS hijau, go test hijau dengan 4 test baru (77 total), typecheck bersih, cross-compile darwin ke temp yang menangkap kebutuhan stub, dan sampel live binary temp yang membuktikan counter nyata terisi.
- Tahan atau blok hanya untuk run yang gagal pada head ini atau bug yang akan menimpa pengguna, dan laporkan masalah basis dalam satu baris: tidak ada kegagalan tersisa; tiga kegagalan run pertama (fixture diskstats Go yang nomornya ternyata ter-parse sah, float dust pada boundary threshold, dan ekspektasi null pada mapping lama) diperbaiki di akarnya (fixture, pembulatan byte pada helper, ekspektasi test yang diperbarui dengan sadar) dan bukan disembunyikan.
- Taruh log bukti dan tabel panjang di file: angka test verbatim, hitungan test Go, potret counter live, dan estimasi penyimpanan berada di laporan ini sebagai satu-satunya bukti, bukan hanya di ringkasan chat.
