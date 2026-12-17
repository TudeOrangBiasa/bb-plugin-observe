# Ballast Observability Phase 2: laporan

Tujuan: menutup celah metrics di atas 48 jam pada Phase 1 dengan menggabungkan segmen rollup dan ekor raw mentah dalam satu seri query, menambah monitor layanan ala Uptime-Kuma-lite (target HTTP(S) buatan pengguna yang diprobe guard lokal secara berkala, dengan riwayat probe persisten, persentase uptime, strip 60 bucket, dan transisi down/up yang tercatat di Activity log), dan meredesain visual panel menjadi bahasa kartu/metrik/chart ala GenUI yang hanya memakai primitif shadcn/ui yang sudah ada di plugin, sehingga membuka panel Ballast langsung menampilkan UI observability berbasis kartu yang poles.

## Part A: desain backend

### 1. Penggabungan metricsHistory untuk range di atas 48 jam

`Store.metricsHistory` di `lib/store.ts` sekarang punya tiga jalur:

- Range sampai 48 jam: persis jalur Phase 1 (bucket epoch-aligned pada `metric_samples`, semantik agregat sama). Perilaku default 6h tidak berubah sama sekali.
- Range di atas 48 jam: sumbernya `"merged"` (nilai baru pada enum `source` di `metricsHistoryOutputSchema`). Titik-titiknya adalah segmen rollup untuk `[start, rawCutoff)` ditambah segmen raw untuk `[rawCutoff, now]`, dengan `rawCutoff = now - 48h` (`METRIC_RAW_RETENTION_MS`).
- Pembagian anggaran poin proporsional terhadap pangsa range: `rollupTarget = round(target * rollupLen / range)` (minimum 1), `rawTarget = target - rollupTarget` (bila sisa kurang dari 1, raw tetap 1 dan rollup dikurangi). Lebar bucket per segmen: rollup `ceil(rollupLen / rollupTarget)` dijangkar di awal range, raw `ceil(rawLen / rawTarget)` dijangkar di `rawCutoff`. Jangkar per segmen ini yang menjamin seam rapi: bucket rollup selalu mulai sebelum `rawCutoff`, bucket raw selalu mulai pada atau sesudahnya, sehingga hasil gabungan urut naik ketat, tanpa `atMs` ganda dan tanpa tumpang tindih di sambungan. Karena lebarnya `ceil(len/targetSegmen)`, jumlah bucket tiap segmen paling banyak target segmennya, jadi total tidak pernah melewati `targetPoints`.
- Aturan field per segmen sama seperti Phase 1: poin rollup memakai `headroom_min`, rata-rata cpu/mem, puncak temp/busy, dan `load1`/`compressed` bernilai null; poin raw membawa `load1` dan `compressed` asli. `resolutionMs` pada hasil merged adalah lebar segmen rollup (yang lebih kasar); ekor raw lebih halus.
- Query rollup dibatasi `bucket_start_ms < rawCutoff` dan query raw dibatasi `at_ms >= rawCutoff`, jadi partisi waktu kedua tabel tidak pernah dobel terhitung.

Test seam mode fabricate: baris mentah per jam selama 7 hari penuh, lalu `sweepMetrics(now)` dijalankan sehingga 5 hari pertama menjadi rollup dan 48 jam terakhir tetap raw, persis bentuk produksi. Hasil 7d/target 100 diasertikan: sumber `merged`, total tidak melewati cap, urut naik ketat, nol `atMs` ganda, semua poin rollup (load1 null) sebelum cutoff, semua poin raw sesudahnya, poin raw pertama tepat di `rawCutoff`, dan seri mencapai ekor raw (menutup celah Phase 1 yang membuat chart 7d berhenti 48 jam sebelum sekarang).

### 2. Persistensi monitor

Dua tabel ditambahkan di akhir `MIGRATIONS` pada `lib/store.ts` (append-only, `CREATE IF NOT EXISTS`, mengikuti pola Phase 1):

- `monitors(id, name, url, interval_sec, expected_min, expected_max, timeout_sec, enabled, created_at_ms, last_status_code, last_latency_ms, last_ok, consecutive_failures, down_since_ms)` persis seperti spesifikasi.
- `probe_results(id, monitor_id, at_ms, ok, status_code, latency_ms, error)`.
- Index `probe_results_monitor_at` pada `(monitor_id, at_ms DESC)` untuk strip, uptime, dan hasil terbaru.

Retensi: satu `DELETE FROM probe_results WHERE at_ms < now - 90 hari` dijalankan di dalam `sweepMetrics`, yaitu sweep yang sama dengan prune 10 menit yang sudah ada (tidak ada timer baru).

### 3. Metode store

Di `Store`: `listMonitors`, `upsertMonitor`, `deleteMonitor`, `setMonitorEnabled`, `recordProbeResult`, `monitorUptime`, `recentProbeResults`, dan komposisi `monitorsWithUptime(nowMs)` untuk RPC list.

- `upsertMonitor`: insert bila tanpa id, update bila ada id (id tak dikenal melempar error yang jelas), flag enabled dipertahankan saat update. Clamp defensif di store: interval 30..3600 detik, timeout 2..60 detik, expected range 100..599 dengan min<=max (ditukar bila terbalik), nama di-trim dan dibatasi 80 karakter, URL divalidasi ulang dengan validator yang sama di semua lapisan. Maksimum 50 monitor ditegakkan dengan menghitung baris; insert ke-51 melempar `Maximum of 50 monitors reached...`.
- `deleteMonitor`: satu transaksi menghapus `probe_results` milik monitor lalu baris monitornya, mengembalikan boolean apakah baris benar benar hilang.
- `recordProbeResult`: satu transaksi better-sqlite3 yang meng-insert hasil probe (error dipotong 200 karakter) dan sekaligus memperbarui `last_status_code`, `last_latency_ms`, `last_ok`, `consecutive_failures`, `down_since_ms` pada baris monitor. Mengembalikan `{ok, transitionedDown, transitionedUp, consecutiveFailures}`.
- Aturan transisi (pilihan yang diambil dan diuji): kegagalan pertama langsung terlihat di strip dan di `lastOk`, tetapi transisi ke down baru terjadi pada kegagalan ke-2 berturut-turut (`MONITOR_DOWN_THRESHOLD = 2`), dan transisi pulih pada kesuksesan pertama setelah down. `downSinceMs` mulai pada kegagalan pertama dalam streak dan bersih (null) saat sukses. State turunan `monitorStateOf`: `paused` bila disabled, `pending` bila belum pernah diprobe atau baru satu kali gagal, `down` bila consecutive failures >= 2, `up` bila probe terakhir sukses.
- `monitorUptime(monitorId, windowMs, nowMs)`: persentase ok dari semua probe dalam window (satu desimal, null bila tidak ada probe) plus tepat 60 bucket yang membagi window sama rata berakhir di `nowMs`. Bucket bernilai false bila ada kegagalan di dalamnya, true bila ada probe dan tidak ada kegagalan, null bila tidak ada probe.
- `recentProbeResults`: urut `at_ms DESC`, limit di-clamp 1..200.

### 4. Contract dan RPC

Di `lib/contract.ts`: `monitorSchema`, `probeResultSchema`, `monitorStateSchema`, `monitorStripPointSchema`, `monitorWithUptimeSchema`, schema input/output keempat RPC monitor, dan penambahan `"merged"` pada enum source metrics serta `"monitor-down"`/`"monitor-up"` pada enum action `guardEventSchema`. RPC baru pada `rpcShape`:

- `monitorsList {} -> {monitors: MonitorWithUptime[]}`: tiap monitor membawa state turunan, `uptime24h` dan `uptime7d` (persen, null bila belum ada data), `strip60` 24 jam, `lastLatencyMs`, `lastCheckedAtMs`.
- `monitorsUpsert {id?, name, url, intervalSec?, expectedMin?, expectedMax?, timeoutSec?} -> {monitor}`.
- `monitorsDelete {id} -> {deleted}`.
- `monitorsToggle {id, enabled} -> {monitor}`.

Validasi boundary zod: URL harus parse sebagai http/https tanpa kredensial tertanam (validator `validateMonitorUrl` di `lib/probes.ts`, dipakai bersama oleh schema refine, store, dan prober), nama 1..80 karakter setelah trim, interval int 30..3600, timeout int 2..60, expected range int 100..599 dengan min<=max, url maksimal 2048 karakter. Keputusan eksplisit: interval di bawah minimum ditolak di boundary (bukan di-clamp diam-diam) agar UI bisa menampilkan pesan; clamp di store hanya backstop untuk pemanggil internal.

Monitor adalah probe khusus host lokal: keempat RPC tidak menerima parameter machine sama sekali dan selalu membaca/menulis store lokal. Di UI, pemilihan mesin remote menonaktifkan tab Services menjadi pemberitahuan read-only (pola yang sama dengan tab Relief).

### 5. Prober di guard loop

Modul baru `lib/probes.ts` mengekspor `probeOne(target)` yang murni-ish: satu GET dengan `AbortController` ber-timeout `timeout_sec`, redirect mengikuti perilaku default fetch, latensi diukur dengan `performance.now()`, body dibatalkan setelah header tiba (yang dinilai hanya status dan latensi), `ok` tepat bila status berada dalam `[expected_min, expected_max]`. Error jaringan/timeout menghasilkan `ok=false, statusCode=null`, teks error dipotong 200 karakter. `probeOne` tidak pernah throw.

Di `server.ts`, `tickProbes(pressure)` dipanggil fire-and-forget (`void tickProbes(...).catch(...)`) tepat setelah `recordMetricSample` pada loop guard, sehingga probe yang lambat tidak pernah menunda sampling tekanan. Isinya:

- Peta `nextProbeDueMs` diinisialisasi malas dari store pada tick pertama (probe terakhir + interval per monitor), lalu direkonsiliasi terhadap daftar monitor enabled setiap tick, sehingga upsert/toggle/delete lewat RPC berlaku pada iterasi guard berikutnya tanpa state bersama selain peta itu (handler RPC juga menghapus entri monitor yang ditulis agar segera due).
- Set `probesInFlight` mencegah probe ganda untuk monitor yang sama.
- Semua probe yang due berjalan bersamaan dengan `Promise.allSettled`; kegagalan satu target tidak membatalkan target lain, dan kegagalan pencatatan hanya menjadi log warn.
- Pada transisi down/up, event ditulis lewat `store.recordGuardEvent` langsung (bukan helper `record()`, karena `record()` menurunkan level dari tekanan memori sedangkan event monitor membawa level state layanan: `"warn"` untuk down, `"ok"` untuk up), dengan headroom dan usedFraction dari sampel tekanan tick tersebut (fallback ke `lastPressure`, lalu 0), action `monitor-down`/`monitor-up`, detail berisi nama, URL, status/error, jumlah kegagalan beruntun atau latensi, `bytesFreed` 0. Setelah itu `bb.realtime.publish` pada channel `pressure` yang sudah ada agar panel terbuka ikut refresh.
- Cadence nyata: tick berjalan pada setiap wake loop guard, jadi interval efektif adalah maksimum dari interval monitor dan cadence wake guard (default sehat: sampleSeconds 10 dikali 6 = 60 detik; di bawah tekanan: 10 detik). Tidak ada timer atau proses always-on baru.

### 6. Test backend

File baru `test/monitors.test.mjs` (11 test) mengikuti harness yang ada (DB better-sqlite3 in-memory temp, import `.ts`):

- Migrasi monitor idempotent dengan data lama utuh, termasuk index probe.
- Penolakan boundary dan store: scheme ftp, kredensial tertanam, nama kosong, nama 81 karakter, interval 10 ditolak zod, expected range terbalik ditolak zod.
- Clamp store: interval 10 menjadi 30, timeout 999 menjadi 60, expected 500/200 menjadi 200/500, default insert 60/10/200-399, update mempertahankan id dan enabled.
- Cap 50 monitor: 50 insert lolos, ke-51 melempar pesan yang jelas, update pada cap tetap lolos.
- Transisi `recordProbeResult`: sukses, gagal ke-1 tanpa transisi (state pending, downSince mulai), gagal ke-2 transitionedDown, gagal ke-3 tanpa transisi ulang (downSince tidak bergerak), sukses transitionedUp dan state up kembali; monitor tak dikenal throw.
- Bucket uptime/strip: window 1 jam dengan bucket ok, gagal, campuran, kosong menghasilkan urut `true/false/false/null`, tepat 60 poin, persen 50.
- `monitorsWithUptime`: state down, uptime24h dan 7d 33.3, strip60, lastLatencyMs, lastCheckedAtMs, lalu paused setelah toggle off.
- `deleteMonitor` cascade ke probe_results dan boolean hasilnya; `recentProbeResults` urutan dan clamp limit.
- Sweep menghapus probe_results lebih tua dari 90 hari dan mempertahankan yang baru.
- Probe live tanpa jaringan eksternal: server HTTP lokal di 127.0.0.1 port ephemeral mengembalikan 200, 500, redirect 302 ke 200, dan respons lambat 400ms. `probeOne` diasertikan untuk keempatnya (ok/status/latensi, timeout ber-error timeout), lalu hasil 200 dicatat lewat `recordProbeResult` dan field last-* monitor diverifikasi.

`test/metrics.test.mjs` diperbarui: test rollup lama kini mengasertikan semantik merged (sumber merged, lebar per segmen, nilai headroom_min yang sama), dan satu test seam baru untuk penggabungan rollup + ekor raw.

## Part B: redesain visual GenUI-like

Basis tetap shadcn/ui: hanya primitif yang sudah ada di `components/ui` yang dipakai (`Card`, `Button`, `Input`, `Icon`), plus penyesuaian className tipis. Tidak ada clone tombol/input/select buatan tangan baru; select mesin native yang lama tetap seperti semula. Kontrak layout `app.tsx` tidak berubah (outermost `h-full flex col`, band terpin di luar area scroll, scroll internal). Tab, machine switcher, alur keamanan relief, dan perilaku settings tidak berubah.

Penggunaan shadcn per komponen:

- `components/meter.tsx`:
  - `PressureBand` menjadi hero kartu: dibungkus `Card` dengan padding p-4 di dalam wrapper luar `px-4 pt-3 md:px-5` dan `shrink-0` agar tetap terpin. Angka used membesar ke text-4xl di kiri bersama label "in use" dan `LevelPill` (tetap). Blok kanan adalah baris metric tile: `StatTile` yang sudah ada kini dengan nilai text-xl tabular (label mikro uppercase, nilai besar, hint muted) untuk Headroom, Compressed, Swap, Paging in, CPU temp, dan GPU temp bila ada. `CompositionBar` dan baris signals/reason tetap di dalam kartu, logika data tidak berubah.
  - `HistoryChart`: kedua keadaan (kosong "Collecting history" dan chart terisi) dibungkus `Card` p-4 dengan baris header (judul kiri, kontrol kanan: catatan resolusi, grup tombol range, ringkasan peak). Tombol range lama (button polos) menjadi grup `Button` size sm: varian `secondary` untuk range aktif, `ghost` untuk tidak aktif, dengan `aria-pressed`. Catatan resolusi kini menangani sumber `merged` ("Xm rollups + raw tail").
  - `StatTile` diekspor tetap untuk `app.tsx`.
- `components/dashboard.tsx`: seluruh blok sparkline dibungkus `Card` p-4 (wrapper luar `px-4 pt-3 md:px-5`), header kartu berisi judul "History" di kiri dan grup `Button` range (secondary/ghost, sm, aria-pressed) plus catatan resolusi di kanan. Sparklines CPU/Memory/Temperature dan baris GPU tetap di dalam kartu dengan logika data Phase 1 apa adanya; catatan resolusi mengenal sumber `merged`.
- `components/services-panel.tsx` (baru):
  - Form "Add monitor" di atas dalam `Card`: `Input` untuk nama, URL, dan interval detik (default 60), masing-masing dengan `<label htmlFor>` mengikuti pola settings-panel, tombol submit `Button`. Error dari RPC ditampilkan sebagai teks pesan apa adanya. Setelah sukses form dibersihkan nama/URL-nya dan daftar direfresh. Expected range tidak punya field UI di Phase 2 (fixed default 200-399; API menerimanya).
  - Daftar monitor: tiap monitor adalah `Card` p-4 berisi nama + pill status (Up memakai tone good `CircleCheck`, Down tone critical `AlertTriangle`, Paused/Pending tone neutral `Info`; dari pemetaan tone yang sudah ada di `lib/ui.ts`), URL terpotong dengan title penuh, strip 60 bar tipis flex (hijau `bg-success` untuk ok, `bg-destructive` untuk gagal, muted transparan untuk kosong, title per bucket berisi waktu dan status), baris meta tabular (latensi terakhir, terakhir diprobe dengan `formatAgo`, uptime 24h dan 7d, interval), dan aksi Pause/Resume (`Button` outline sm) dan Delete (`Button` ghost sm). Delete memakai konfirmasi dua langkah inline (tombol Confirm delete destructive + Cancel muncul menggantikan tombol Delete) karena codebase ini tidak punya pola `window.confirm` di mana pun (terverifikasi dengan grep). Panel me-refresh lewat poll 30 detik saat tab terlihat dan lewat `useRealtime` channel pressure seperti permukaan lain.
  - Mesin remote terpilih: pemberitahuan read-only dalam `Card` yang mengikuti pola tab Relief ("Service monitors are probes that run on this machine...").
  - Keadaan kosong: `Card` berisi `EmptyState` (diexport dari `components/consumers.tsx`, icon Globe) dengan panduan menambah monitor pertama dan interval minimum 30 detik.
- `app.tsx`:
  - `TABS` menyisipkan `{id: "services", label: "Services", icon: "Globe"}` antara Threads dan Relief. Nama icon "Globe" terverifikasi ada di registry (daftar `EXTENDED_ICON_NAMES` dan peta `EXTENDED_ICON_MAP` ke InternetIcon). Kandidat yang disarankan kickoff, Activity/HeartPulse/Server, tidak ada di registry plugin ini, jadi Globe yang dipakai.
  - Badge merah pada tab Services berisi jumlah monitor down (hook `useMonitorDownCount`: poll 30 detik saat terlihat plus realtime pressure), mengikuti pola badge relief.
  - Tab services merender `ServicesPanel` dengan `isRemote` dan `machineName` dari overview.
  - Widget `HomepageMemory` kini memakai primitif `Card` sebagai permukaan luarnya; data dan logika tidak berubah.
- `components/consumers.tsx`: tidak diubah. Baris konsumen ternyata sudah menampilkan ukuran tabular rata kanan (`formatBytes` dalam kolom text-right), jadi item opsional butir 5 sudah terpenuhi apa adanya dan tidak perlu disentuh.

Aksesibilitas: setiap tombol ikon-atau-aksi membawa `aria-label` yang menyebut monitornya (Pause/Resume/Delete/Add monitor), grup tombol range memakai `role="group"` dengan label dan `aria-pressed`, strip memakai `role="img"` dengan ringkasan aria-label (nama, state, uptime 24h, terakhir diprobe), dan setiap input form punya label terasosiasi `htmlFor`.

## Estimasi penyimpanan dan sumber daya

- Probe per monitor pada cadence 60 detik: 1.440 hasil/hari. Satu baris `probe_results` berkisar 50-100 byte payload (id, monitor_id, at_ms, ok, status, latensi, teks error terpotong), ditambah overhead index `(monitor_id, at_ms DESC)`. Retensi 90 hari berarti sekitar 129.600 baris per monitor, kira-kira 6,5-13 MB payload per monitor pada beban maks; jumlah monitor lazim (satu sampai belasan) berada di kisaran belasan sampai puluhan MB total, sebanding dengan satu mesin rollup metrics Phase 1. Batas keras 50 monitor berarti langit-langit absolut 72.000 hasil/hari jika semua monitor berinterval 60 detik.
- Payload RPC list terbatasi secara struktur: maksimal 50 monitor, strip tetap 60 poin, tanpa daftar hasil mentah. Respons khas beberapa KB sampai belasan KB.
- Biaya CPU idle tambahan: tidak ada timer, proses, atau loop baru. Yang ditambahkan adalah pemeriksaan daftar monitor (maksimal 50 baris) pada wake loop guard yang sudah ada, dan satu GET HTTP per monitor per intervalnya, berjalan konkuren dan terbatas timeout 2-60 detik. Pada cadence sehat default (wake 60 detik) dan monitor default 60 detik, ini berarti sekitar satu request HTTP kecil per monitor per menit, jauh di bawah biaya sampling tekanan itu sendiri.
- Biaya tulis: satu INSERT hasil probe plus satu UPDATE baris monitor per probe, dalam satu transaksi, pada cadence interval monitor. Sweep probe adalah satu statement DELETE per sweep 10 menit.

## Test dan build (output nyata)

Baseline sebelum perubahan slice ini: `npm test` hijau 77/77.

Sesudah perubahan:

Perintah `npm test` (tail output nyata):

```
tests 89
pass 89
fail 0
```

Rinciannya: 70 test lama di luar metrics tetap hijau, suite metrics naik dari 7 menjadi 8 (satu test rollup diperbarui ke semantik merged, satu test seam baru), dan `test/monitors.test.mjs` menambah 11 test, total 77 baseline menjadi 89.

Perintah `npm run typecheck`: exit 0, tanpa output error.

Perintah `bb plugin build`: exit 0, menghasilkan `dist/server.js`, `dist/app.js`, `dist/host.js` beserta meta dan css. Catatan build yang sama seperti Phase 1 tetap ada dan bukan error: pin SDK plugin 0.6.37 lebih lama dari SDK bb 0.6.255.

Verifikasi bundle hasil build: `grep -o "Services" dist/app.js` menghasilkan 1 kemunculan (label tab), `grep -o "Add monitor" dist/app.js` menghasilkan 3 kemunculan (judul form dan tombol submit), `grep -o "monitor-down" dist/server.js` menghasilkan 3 kemunculan.

Tidak ada perubahan Go pada slice ini: `git diff --stat -- go/` menampilkan tiga file (`go/ballast-core/main.go`, `temp.go`, `temp_test.go`) yang sudah modified sebelum slice ini dimulai, dengan set file yang sama persis seperti status awal sesi. Slice ini tidak menyentuh direktori `go/` sama sekali.

File yang diubah slice ini: `lib/store.ts`, `lib/contract.ts`, `server.ts`, `components/meter.tsx`, `components/dashboard.tsx`, `app.tsx`, `test/metrics.test.mjs`; file baru: `lib/probes.ts`, `components/services-panel.tsx`, `test/monitors.test.mjs`, dan laporan ini. Artefak `dist/` terbuild ulang oleh `bb plugin build` sebagai bagian verifikasi. Tidak ada commit, tidak ada plugin reload, sesuai aturan slice.

## Batas yang disengaja

- Tidak ada monitor heartbeat (push dari target); semua monitor adalah probe pull HTTP dari host lokal.
- Tidak ada URL status page publik, tidak ada halaman status yang dibagikan.
- Tidak ada kanal notifikasi baru di luar event guard di Activity log (dan eskalasi agen yang sudah ada bila tekanan ikut kritis). Transisi monitor menerbitkan realtime pressure agar panel refresh, tetapi tidak memulai thread agen tersendiri.
- Expected range belum bisa diubah dari UI (default API 200-399 ditampilkan sebagai teks bantuan); API `monitorsUpsert` sudah menerima `expectedMin`/`expectedMax` untuk pemanggil berikutnya.
- Mesin remote read-only untuk monitor: RPC monitor tidak punya parameter machine, panel remote hanya menampilkan pemberitahuan. Badge jumlah down tetap menghitung monitor lokal karena badge itu memang tentang host lokal ini.
- Interval efektif sebuah monitor adalah maksimum dari intervalnya dan cadence wake loop guard, karena tick menempel pada loop yang sudah ada tanpa timer baru.
- Tidak ada UI edit monitor di Phase 2 (upsert dengan id didukung API dan store, tetapi panel hanya menambah, pause/resume, dan menghapus).

## Risiko

- SSRF-ish adalah desainnya: URL probe adalah target homelab yang diberikan pengguna sendiri, dan alamat privat/loopback sengaja diizinkan karena memonitor layanan LAN adalah tujuan fitur ini. Konsekuensinya jujur dicatat: tidak ada allowlist host, jadi pengguna yang bisa menambak monitor (yaitu pemilik mesin ini sendiri, lewat panel lokal) bisa membuat guard melakukan GET ke alamat internal mana pun. Batas yang diterapkan adalah yang diminta di boundary: hanya http/https, kredensial tertanam ditolak, URL dibatasi panjangnya.
- Perilaku redirect: fetch mengikuti redirect secara default dan target redirect tidak divalidasi ulang, jadi URL publik yang redirect ke alamat internal akan diprobe ke alamat akhirnya. Status yang dinilai adalah status akhir.
- Ketahanan terbatas pada timeout per probe: target yang menggantung tidak pernah menahan loop guard lebih dari timeout monitornya (maksimal 60 detik), dan probe yang masih terbang saat tick berikutnya dilewati lewat `probesInFlight`.
- Tidak ada padanan kartu pertama (first-card equivalent): papan ini tidak punya konsep kartu bawaan; kartu pertama yang dilihat pengguna adalah PressureBand, yang memang selalu tampil.
- Error RPC dari store (misalnya cap 50 atau monitor tak ditemukan) tersebar sebagai pesan error ke klien SDK; panel menampilkan `message` apa adanya di form error.

## Prinsip poteto-mode yang dibaca dan mengubah pilihan konkret

File daun yang benar benar dibaca sesi ini:

- `/home/todayz/.agents/skills/poteto-mode/worker.md`
- `/home/todayz/.agents/skills/principle-laziness-protocol/SKILL.md`
- `/home/todayz/.agents/skills/principle-boundary-discipline/SKILL.md`
- `/home/todayz/.agents/skills/principle-prove-it-works/SKILL.md`

Pilihan konkret yang berubah karenanya:

- Laziness Protocol: probe tick menempel pada loop guard yang sudah ada, retensi probe menempel pada sweep prune 10 menit yang sudah ada, dan refresh panel memakai channel realtime pressure yang sudah ada. Tidak ada service, timer, atau proses baru. Jalur 6h default dan baris konsumen yang sudah tabular dipertahankan apa adanya, termasuk tidak menyentuh `consumers.tsx` sama sekali.
- Boundary Discipline: seluruh penolakan (scheme, kredensial, interval di bawah minimum, nama kosong) dipusatkan di schema zod RPC lewat satu validator `validateMonitorUrl` yang dipakai ulang oleh store dan prober; logika dalam store hanya clamp defensif. `probeOne` diekstrak sebagai fungsi yang bisa diuji langsung melawan server HTTP lokal asli tanpa host plugin.
- Prove It Works: verifikasi akhir menjalankan baseline 77 sebelum menyentuh kode, lalu sesudahnya `npm test` 89/89, `npm run typecheck` exit 0, `bb plugin build` exit 0, dan grep pada bundle `dist/` untuk membuktikan label tab dan form benar benar terkirim, bukan hanya terkompilasi. Test probe live memakai server HTTP nyata di loopback (200, 500, redirect, timeout) alih-alih mock fetch.
