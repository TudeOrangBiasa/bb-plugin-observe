# Ballast Observability Phase 3: laporan backend

Tujuan: menyelesaikan backend observability Ballast berupa ekspor metrik format Prometheus, halaman status read-only bila permukaan HTTP plugin SDK benar benar mendukungnya, wiring eskalasi saat monitor turun lewat jalur eskalasi guard yang sudah ada, dan strip uptime 90 hari pada payload daftar monitor.

## Permukaan penyajian yang ada dan yang dibangun

Permukaan HTTP ternyata benar benar ada. Bukti dari SDK terpasang (`node_modules/@get-bb/plugin-sdk`, pin 0.6.37): tipe `PluginHttp` pada `bundled-types/bb-plugin-sdk.d.ts` mengekspos `bb.http.route(method, path, handler, opts)` dengan opsi auth `"local" | "none" | "token"`, terpasang (mount) pada `/api/v1/plugins/<id>/http/<path>`. Plugin terpasang lain di mesin ini juga memakai `bb.http.route("GET", ...)` dengan auth default local. Jadi jalur HTTP yang diambil, bukan CLI sebagai pengganti. CLI tetap ditambahkan sebagai jalan keluar kedua yang murah (lihat bawah), bukan sebagai satu-satunya jalur.

Backend yang dibangun di `server.ts`:

- `GET /metrics` pada path relatif plugin `/metrics` (URL penuh: `/api/v1/plugins/<id>/http/metrics`), handler `bb.http.route` mengembalikan `new Response(currentExposition(), { "Content-Type": "text/plain; version=0.0.4; charset=utf-8", "Cache-Control": "no-store" })`. Auth memakai mode `"token"`: scraper Prometheus bukan klien browser dan tidak mengirim Origin aplikasi BB lokal, jadi auth default `"local"` akan menolaknya. Mode token menerima header `x-bb-plugin-token` (nilai dari `bb plugin token <id>`) atau query `?token=`. Contoh konfigurasi scrape:

  ```yaml
  scrape_configs:
    - job_name: ballast
      http_headers:
        x-bb-plugin-token: ["<token plugin>"]
      static_configs:
        - targets: ["127.0.0.1:<port server bb>"]
  ```

  dengan path target `/api/v1/plugins/<id>/http/metrics`.

- `GET /status` pada path relatif plugin `/status` (URL penuh: `/api/v1/plugins/<id>/http/status`), halaman HTML status (keputusan di bawah). Konsumennya manusia di aplikasi BB lokal, jadi auth default SDK `"local"` dipertahankan tanpa opsi tambahan.

- CLI `bb ballast export-metrics`: terdaftar pada daftar command `bb.cli.register` yang sudah ada dan mencetak string exposition yang persis sama ke stdout lewat pembangun yang sama (`currentExposition`). Ini berguna saat scraper tidak bisa menjangkau HTTP plugin, dan tidak butuh token. Jalur utama tetap HTTP sesuai tugas.

Kedua rute HTTP bersifat render read-only dari state store; tidak ada yang memicu sampel baru atau probe baru, mengikuti pola RPC `metricsHistory` yang sudah ada.

## Daftar metrik Prometheus

Pembangunan exposition difaktorkan ke fungsi murni `buildPrometheusExposition(sample, monitors)` di `lib/prometheus.ts` (sample datar plus seri monitor masuk, string keluar), sehingga bisa diuji tanpa HTTP. Gauges sampel:

- `ballast_headroom_bytes`
- `ballast_used_bytes`
- `ballast_swap_used_bytes`
- `ballast_compressed_bytes`
- `ballast_cpu_used_percent`
- `ballast_load1`
- `ballast_cpu_temp_celsius`
- `ballast_gpu_temp_celsius`
- `ballast_gpu_busy_percent`
- `ballast_vcn_busy_percent`

Seri monitor (label `monitor="<nama monitor>"`):

- `ballast_monitor_up` (1 bila probe terakhir sukses, 0 bila gagal)
- `ballast_monitor_latency_ms`
- `ballast_monitor_uptime_24h_percent`

Aturan format yang ditegakkan builder dan diuji: nilai null atau non-finite menghilangkan serinya sama sekali (monitor yang belum pernah diprobe tidak mengekspor `ballast_monitor_up` sama sekali, bukan 0); baris HELP dan TYPE keluar sekali per keluarga metrik dan hanya bila keluarga itu punya minimal satu seri; nilai label di-escape untuk backslash, tanda kutip, dan newline; output berakhir tepat satu newline (kosong bila tidak ada yang bisa diekspor).

Sumber sampel: `currentExposition` di `server.ts` memakai sampel hidup `lastPressure` bila ada (satu-satunya jalur yang membawa `usedBytes`), dan bila belum ada memakai baris terbaru `metric_samples` lewat metode baru `Store.latestMetricSample`. Tabel `metric_samples` tidak punya kolom used bytes, sehingga pada jalur cadangan itu `ballast_used_bytes` bernilai null dan hilang dari output. Itu disengaja dan didokumentasikan di kode, bukan diisi angka karangan.

`ballast_monitor_up` mengikuti hasil probe terakhir (`monitor.lastOk`): satu kegagalan sudah berarti probe terakhir gagal walau transisi down (yang butuh 2 kegagalan beruntun) belum terkonfirmasi, dan monitor paused tetap melaporkan hasil terakhir yang diketahui. Monitor yang belum pernah diprobe tidak mengekspor seri up sama sekali.

## Strip 90 hari

`Store.monitorUptime` digeneralisasi dengan parameter `bucketCount` (default 60, perilaku strip60 lama tidak berubah) dan `monitorsWithUptime` sekarang mengisi field baru `strip90`: tepat 90 bucket berlebar 1 hari yang berakhir di `nowMs`, dengan semantik sama seperti strip60 (false bila ada probe gagal pada hari itu, true bila ada probe dan semuanya sukses, null bila tidak ada probe sama sekali). Field contract `MonitorWithUptime.strip90` ditambahkan sebagai field opsional aditif di `lib/contract.ts`, sehingga payload lama dan konsumen lama tetap valid; test membuktikan payload dengan dan tanpa `strip90` sama sama lolos skema.

Satu perbaikan penting saat menggeneralisasi: agregasi bucket sekarang dilakukan di SQL (`GROUP BY` indeks bucket, satu baris per bucket tidak kosong) alih-alih menarik semua baris probe ke JavaScript. Cara lama untuk jendela 90 hari berarti memindai sekitar 130 ribu baris per monitor pada cadence 60 detik setiap kali daftar dibaca; sekarang paling banyak 90 baris agregat per monitor. Payload daftar tetap terbatasi secara struktur: maksimal 50 monitor dikali 90 poin kecil.

## Halaman status: ya, dibangun

Karena permukaan HTTP ada, halaman status dibangun di `GET /status` dengan renderer murni `renderStatusPage(monitors, generatedAtMs)` di `lib/status-page.ts` (baru): satu dokumen HTML mandiri, hanya `<style>` inline, tanpa script dan tanpa aset eksternal. Isinya: status keseluruhan, lalu tabel per monitor berisi nama, URL, state, terakhir diprobe, latensi, dan uptime 24 jam, plus cap waktu render.

Derivasi status keseluruhan (keputusan yang didokumentasikan di kode): `down` bila ada monitor berstate down; selain itu `degraded` bila ada monitor pending atau paused; selain itu `up`, termasuk kasus nol monitor (tidak ada yang bisa turun). Semua nama dan URL monitor di-escape HTML (`& < > " '`), dan test memakai nama bermuatan `<script>alert(1)</script>` untuk membuktikan tag itu keluar sebagai teks tidak berbahaya, bukan elemen aktif. Header respons memasang `Content-Security-Policy: default-src 'none'` dan `X-Content-Type-Options: nosniff` sebagai lapis kedua.

## Eskalasi monitor turun: terpasang (wired)

Jalur eskalasi yang sudah ada diteliti dulu. `escalate()` di `server.ts` memang tidak bisa dipanggil apa adanya untuk monitor turun: promptnya dibangun khusus tekanan memori dari objek `Snapshot` dan plan Relief, ia menolak berjalan bila tidak ada kandidat memori yang actionable, dan judul threadnya soal headroom memori. Monitor yang turun saat memori sehat hampir selalu mentok di penolakan itu, dan kalaupun lolos promptnya menyuruh agen mengerjakan masalah yang salah.

Wiring penyebabnya ukuran terkecil yang aman: ekor `threads.spawn` pada `escalate()` diekstrak menjadi helper bersama `spawnEscalationThread(config, title, prompt)`; gerbang memory path (cek proyek, cek plan actionable) dan pesan hasil memory path tidak berubah. Pada `transitionedDown` saja di `tickProbes`, setelah event `monitor-down` dan publish realtime yang sudah ada, kode sekarang:

1. membaca config, lalu meminta keputusan ke fungsi murni `shouldEscalateMonitor` (di `lib/store.ts`, teruji tanpa spawn thread nyata): benar hanya bila transisi down terjadi, `agentEscalation` aktif, proyek eskalasi terkonfigurasi, dan berada di luar cooldown;
2. menandai meta baru `last-monitor-escalation` SEBELUM spawn (sama seperti rung memori menandai cooldownnya sebelum memanggil `escalate`), dengan cooldown sendiri 15 menit (`MONITOR_ESCALATION_COOLDOWN_MS`), terpisah dari cooldown memori 20 menit, supaya monitor yang flap tidak membanjiri thread;
3. memanggil helper spawn bersama dengan prompt khusus monitor (diagnosa layanan: cek ulang URL, cari proses/port, baca log yang jelas; dilarang memakai `ballast_relieve` atau membunuh proses untuk ini) dan judul `Service down - <nama>`;
4. mencatat event guard tambahan beraksi `escalated` atau `suppressed` dengan threadId hasilnya (bila tidak ada thread, detailnya menyebut alasannya), persis pola pencatatan rung memori.

Hasil spawn tetap fire-and-forget terhadap loop guard seperti probe lain: `tickProbes` dipanggil tanpa await dari loop, dan kegagalan baca config atau spawn tertangkap oleh catch probe yang sudah ada, jadi eskalasi yang gagal tidak pernah menjatuhkan sampling tekanan.

Bukti keputusan ini bukan sekadar berhasil dikompilasi: jejak `escalate()` lama dibaca baris per baris sebelum ekstraksi, dan test keputusan murni mengunci empat gerbangnya (transisi, opt-in, proyek terkonfigurasi, cooldown termasuk batas persisnya: tepat di tepi cooldown masih ditahan, satu milidetik sesudahnya lolos).

## File yang diubah

- `lib/contract.ts`: field aditif opsional `strip90` pada `monitorWithUptimeSchema`. Tidak ada perubahan semantik setting atau skema lain.
- `lib/store.ts`: `monitorUptime` digeneralisasi per `bucketCount` dengan agregasi SQL; komposisi `strip90` pada `monitorsWithUptime`; metode baru `latestMetricSample`; konstanta cooldown dan meta eskalasi monitor; fungsi murni `shouldEscalateMonitor`.
- `lib/prometheus.ts` (baru): builder exposition murni, escaping label, dan pemetaan sample/monitor ke bentuk ekspor.
- `lib/status-page.ts` (baru): renderer halaman status murni dan derivasi status keseluruhan.
- `server.ts`: ekstraksi `spawnEscalationThread` dari `escalate()` (perilaku memory path tidak berubah), wiring eskalasi monitor pada transisi down di `tickProbes`, dua rute HTTP (`/metrics` token auth, `/status` auth local default), helper `currentExposition`, dan command CLI `export-metrics`.
- `test/phase3-backend.test.mjs` (baru): 7 test baru (strip90, latestMetricSample, builder Prometheus x3, halaman status dan escaping, keputusan eskalasi).
- `PHASE3_REPORT.md` (baru): laporan ini.

`lib/probes.ts` dibaca tetapi tidak perlu diubah: probing dan transisi state tidak berubah pada fase ini. Tidak ada file frontend, `lib/dashboard-history.ts`, `lib/memory.ts`, atau `go/` yang disentuh worker ini. Catatan untuk worker frontend: payload `monitorsList` sekarang selalu membawa `strip90` (90 poin per monitor) bila ingin dirender; field contract-nya opsional agar komposisi lama tidak pecah.

## Test dan typecheck (output nyata)

Baseline sebelum slice ini: 89 test hijau (sesuai laporan Phase 2). Slice ini menambah 7 test, total menjadi 96.

Perintah `npm test` (ringkasan output nyata ekor terakhir):

```
ℹ tests 96
ℹ pass 96
ℹ fail 0
```

Rinciannya: 89 test lama tetap hijau (termasuk suite monitor Phase 2 yang memakai bucket `monitorUptime` versi SQL, dan suite metrics), ditambah `test/phase3-backend.test.mjs` dengan 7 test: strip90 tepat 90 bucket menaik dengan hari ok/tercampur/gagal/kosong menjadi true/false/false/null dan kontrak aditif; `latestMetricSample` baris terbaru dan null saat kosong; builder Prometheus mengeluarkan semua gauge dengan HELP/TYPE sekali per keluarga; builder menghilangkan seri null dan non-finite; escaping label untuk quote/backslash/newline; halaman status meng-escape nama `<script>` bermuatan dan menurunkan status keseluruhan; `shouldEscalateMonitor` mengunci gerbang transisi/opt-in/proyek/cooldown.

Perintah `npm run typecheck` run terakhir: exit 0, tanpa output error. Satu catatan kejujuran proses: run pertama typecheck pada slice ini sempat menangkap satu error di `components/settings-panel.tsx` (file worker frontend yang sedang berjalan paralel dan bukan file slice ini); run berikutnya setelah file itu selesai diedit worker frontend bersih dengan exit 0. Worker ini tidak menyentuh file frontend tersebut untuk memperbaikinya.

Sesuai instruksi slice, `bb plugin build` dan `scripts/build-go.sh` SENGAJA tidak dijalankan di sesi ini. Parent membangun plugin sekali setelah kedua worker selesai untuk menghindari race pada `dist/`, lalu me-reload dan memverifikasi. Tidak ada commit dan tidak ada reload plugin dari sesi ini.

## Batas yang disengaja

- `ballast_used_bytes` hanya ada pada jalur sampel hidup; jalur cadangan dari baris tersimpan tidak punya kolomnya dan seri itu hilang, bukan ditebak.
- Halaman status adalah potret statis per request: tidak ada auto-refresh, tidak ada script. Memuat ulang halaman di browser adalah cara menyegarkan.
- Eskalasi monitor hanya memicu thread diagnosa. Promptnya secara eksplisit melarang memakai relief Ballast atau membunuh proses untuk masalah ini, dan cooldown tetap terkonsumsi walau spawn gagal, mengikuti pola rung memori yang sudah ada.
- Tidak ada perubahan target probe, interval, atau semantik setting apa pun. Satu-satunya penambahan state persisten adalah key meta cooldown eskalasi monitor.
- Metrik monitor memakai label nama monitor apa adanya (bukan URL), jadi nama yang diganti pengguna akan tampak sebagai seri baru di Prometheus sampai seri lama kedaluwarsa oleh retensi Prometheus sendiri.

## Risiko

- Paparan endpoint: `/metrics` dilindungi token plugin per SDK, tetapi bentuk query `?token=` bisa bocor lewat log dan riwayat bila operator memilihnya; header `x-bb-plugin-token` adalah bentuk yang direkomendasikan dan dicontohkan di atas. `/status` memakai auth local default SDK, jadi siapa pun yang bisa membuka aplikasi BB lokal bisa melihatnya; halaman itu memang hanya untuk manusia lokal, dan memuat URL monitor (yang tidak ikut di exposition metrik).
- Kardinalitas label: nama monitor adalah nilai label, dan monitor dibatasi 50 oleh store, jadi kardinalitas per keluarga terbatasi 50 seri. Mengganti nama monitor membuat seri baru dan membiarkan seri lama sekarat sesuai retensi Prometheus; risiko ini inheren pada desain label per nama dan dibatasi cap 50 tersebut.
- Nama monitor bermuatan karakter khusus (kutip, backslash, newline) sudah diuji untuk kedua permukaan: escaping label Prometheus dan escaping HTML halaman status. Nama tersebut adalah input pengguna sendiri, jadi ini pertahanan terhadap kerusakan format, bukan terhadap pemilik mesin.
- First-card n/a: papan Ballast tidak punya konsep kartu pertama bawaan, jadi tidak ada padanan kartu pertama yang terpengaruh perubahan ini; kartu pertama yang dilihat pengguna tetap PressureBand seperti sebelumnya.
- Eskalasi monitor men-spawn thread berpermission full di proyek eskalasi yang sama dengan eskalasi memori, hanya bila operator mengaktifkan `agentEscalation` dan memilih proyeknya, yaitu gerbang opt-in yang sama persis dengan rung memori yang sudah ada.

## Prinsip poteto-mode yang dibaca dan mengubah pilihan konkret

File daun yang benar benar dibaca sesi ini: `/home/todayz/.agents/skills/poteto-mode/worker.md`.

Pilihan konkret yang berubah karenanya:

- Bar adalah seluruh bar: kickoff slice ini adalah standarnya, jadi tidak ada gerbang tambahan di atas `npm test` dan typecheck, dan fungsi keputusan eskalasi diuji di seam murni yang bisa diuji, bukan menambah lapisan review baru.
- Jangan pernah memanggil alat yang menunjukkan pertanyaan kepada manusia: pilihan auth `/metrics` (token, bukan local default, bukan tanpa auth) diambil sendiri karena scraper bukan klien browser, didokumentasikan alasannya di kode dan laporan ini, dan bisa dibalik dengan satu perubahan opsi bila parent tidak setuju. Hal yang sama untuk keputusan `ballast_monitor_up` mengikuti `lastOk` dan status keseluruhan `degraded` untuk pending/paused.
- Tahan atau blok hanya untuk run yang gagal: error typecheck transien di file worker frontend yang berjalan paralel dilaporkan apa adanya dan diverifikasi ulang, tidak menjadikan seluruh slice berhenti dan tidak diperbaiki dengan menyentuh file di luar penugasan.
