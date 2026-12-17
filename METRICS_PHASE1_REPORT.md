# Ballast Metrics Phase 1: laporan

Tujuan: memberi Ballast fondasi metrik persisten multi-range (lapisan mirip Prometheus/Grafana versi ringan) di dalam plugin yang sudah ada: seri sampel full-fidelity yang disimpan di SQLite dengan retensi bertingkat, RPC query range, dan pilihan range pada chart yang sudah ada. Murah sumber daya secara desain: hanya tulis pada cadence guard, payload terbatasi, tanpa proses always-on baru, tanpa dependensi native baru.

## Skema dan retensi

Dua tabel baru ditambahkan di akhir `MIGRATIONS` pada `lib/store.ts` (append-only, `CREATE TABLE IF NOT EXISTS`, database lama terupgrade tanpa tersentuh):

- `metric_samples(machine_key, at_ms, cpu_used_percent, load1, mem_used_percent, headroom_bytes, swap_used_bytes, compressed_bytes, cpu_celsius, gpu_celsius, gpu_busy_percent, vcn_busy_percent)`, primary key `(machine_key, at_ms)`.
- `metric_rollups(machine_key, bucket_start_ms, cpu_avg, cpu_peak, mem_avg, headroom_min, headroom_avg, swap_used_max, cpu_temp_max, gpu_temp_max, gpu_busy_peak, vcn_busy_peak, n)`, primary key `(machine_key, bucket_start_ms)`.
- Index `(machine_key, at_ms DESC)` dan `(machine_key, bucket_start_ms DESC)`.

Retensi (konstanta di `lib/store.ts`, tanpa setting baru di Phase 1):

- Raw disimpan 48 jam. Setelah itu baris dirollup ke bucket 1 menit, lalu dihapus.
- Rollup disimpan 90 hari, lalu dihapus.
- Sweep berjalan pada pola prune 10 menit yang sudah ada (fungsi yang sama, dipanggil dari `recordSample` dan dari `recordMetricSample`). Rollup bersifat idempotent: bucket dihitung ulang dari baris raw yang masih ada dengan `INSERT OR REPLACE`, dan raw dihapus hanya setelah bucket tertulis, dalam satu statement `DELETE`. Hanya bucket yang sepenuhnya sebelum cutoff yang dirollup, sehingga bucket yang terpotong cutoff tidak pernah setengah tertulis dan setengah terhapus. Penghapusan rollup lama juga satu statement.

Keputusan semantik poin rollup (didokumentasikan juga di `Store.metricsHistory`):

- CPU dan memori memakai rata-rata bucket.
- Temperatur dan busy memakai puncak bucket (yang terburuk selama satu menit).
- Headroom memakai `headroom_min`, bukan rata-rata. Chart headroom adalah garis keamanan, sehingga seri yang jujur adalah headroom terendah dalam bucket. Pilihan ini disengaja dan diuji.
- `load1` dan `compressed` hanya disimpan pada raw, sehingga `null` pada poin rollup.

Query `metricsHistory(machineKey, rangeMs, targetPoints, nowMs)`: range sampai 48 jam memakai raw, di atas itu memakai rollup. Keduanya didownsample ke paling banyak `targetPoints` bucket dengan lebar `ceil(range/target)`. Batas keras: `rangeMs` 60.000 sampai 2.592.000.000 (30 hari), `targetPoints` clamp 50 sampai 1000, `machineKey` maksimal 128 karakter. Validasi utama ada di boundary RPC lewat zod (`metricsHistoryInputSchema`); store meng-clamp lagi secara defensif lewat `clampMetricsRangeMs` dan `clampMetricsTargetPoints`.

Konsekuensi Phase 1 yang disengaja: query di atas 48 jam hanya membaca rollup, jadi 48 jam terakhir tidak digabung ke hasil 7d. Chart 7d karena itu berakhir sekitar 48 jam yang lalu sampai jendela rollup terisi. Ini sesuai spesifikasi Phase 1, dan bisa menjadi perbaikan Phase 2 bila diinginkan.

## Pencatatan sampel

- Lokal: `store.recordMetricSample("local", pressure.sample)` dipanggil tepat di samping `store.recordSample(...)` pada guard loop di `server.ts`.
- Remote: situs pencatatan remote yang sudah ada adalah `readPressureRemote` (di samping `dashboardHistory.append(hostId, ...)`), sehingga di sana ditambahkan `store.recordMetricSample(hostId, pressure.sample)`. Jadi sampel remote ikut persisten per `hostId` tanpa jalur baru.
- Throttle: paling banyak satu baris per mesin per 10 detik, dinilai dari `sample.atMs` (bukan wall clock) lewat map in-memory per mesin di `Store`. Cadence guard adalah pemanggil normal; throttle hanya backstop.
- RPC `metricsHistory` bersifat read-only dan tidak memicu sampel baru, sehingga polling chart tidak bisa menggeser kursor rate.

## Estimasi penyimpanan

Per mesin, dengan cadence 10 detik:

- Raw: 8.640 baris/hari, jendela 48 jam berarti sekitar 17.280 baris. Dengan 12 kolom dan index, kira-kira 110 sampai 160 byte per baris termasuk overhead index, jadi sekitar 2 sampai 3 MB.
- Rollup: 1.440 baris/hari, jendela 90 hari berarti 129.600 baris. Dengan 13 kolom, kira-kira 10 sampai 17 MB.
- Jadi satu mesin berkisar 12 sampai 20 MB untuk seluruh riwayat 90 hari. Beberapa mesin enrolled menggandakan angka ini secara linear.
- Payload query dibatasi 400 poin secara default (maksimum 1000), masing-masing sekitar 120 sampai 180 byte JSON, jadi sekitar 50 sampai 70 KB pada default dan paling buruk sekitar 180 KB. Tidak ada jalur yang bisa mengirim seluruh tabel.

## File yang diubah

- `lib/store.ts`: migrasi dua tabel plus index, konstanta retensi, `recordMetricSample`, `sweepMetrics` (terintegrasi ke prune 10 menit yang ada), `metricsHistory`, helper clamp. Satu perubahan kecil terkait pengujian: parameter property pada konstruktor `Store` ditulis sebagai field eksplisit agar file bisa dimuat test harness strip-types; perilaku tidak berubah.
- `lib/contract.ts`: `metricPointSchema`, `metricsHistoryInputSchema`, `metricsHistoryOutputSchema`, entri RPC `metricsHistory` pada `rpcShape`. RPC `history` lama dan `overview.history` tidak disentuh.
- `lib/dashboard-history.ts`: fungsi murni `dashboardPointFromMetricPoint` untuk memetakan poin metrik ke bentuk `DashboardPoint`.
- `server.ts`: pencatatan lokal di guard loop, pencatatan remote di `readPressureRemote`, handler RPC `metricsHistory` (resolve target mesin, lalu query store).
- `components/meter.tsx`: `HistoryChart` menerima `machineId` opsional (default `"local"`), tombol range 1h/6h/24h/7d di header, state range internal. Tampilan 6h tetap persis memakai `overview.history` seperti sebelumnya; range lain memuat poin metrik dan hanya memakai `headroomBytes`. Catatan resolusi ditampilkan untuk range non-default (misalnya "25m rollups").
- `components/dashboard.tsx`: baris tombol range yang sama dengan state independen. Pada range default 6h perilaku lama dipertahankan (poll RPC `history` in-memory); range lain memuat `metricsHistory` dan memetakannya lewat `dashboardPointFromMetricPoint`. Komponen sparkline tidak berubah.
- `app.tsx`: meneruskan `machineId={selectedMachineId}` ke `HistoryChart`.
- `test/metrics.test.mjs`: 7 test baru (lihat bawah).

Tidak ada perubahan pada `go/`, threshold guard, kebijakan relief, atau semantik setting. Working tree sudah berisi perubahan uncommitted dari slice sebelumnya (`go/`, `host.ts`, `lib/memory.ts`, `test/attribution-dashboard.test.mjs`, `GPU_UI_REPORT.md`); slice ini tidak menyentuh file-file itu.

## Test dan build (output nyata)

Test baru mencakup: migrasi idempotent dengan data lama utuh; throttle 10 detik berbasis `atMs` (sampel 3 detik terbuang, 11 detik masuk, mesin lain slot sendiri); kebenaran rollup persis (avg CPU/mem/headroom, min headroom, max swap/temp/busy, jumlah n, raw lama hilang, raw baru dipertahankan, sweep kedua tidak menggandakan); query raw terbatasi dan urut naik; query rollup memakai `headroom_min` dan peak; clamp range/target dan penolakan zod di boundary; mapping poin metrik ke `DashboardPoint`.

Perintah dan hasil:

- `npm test` : exit 0, `tests 77, pass 77, fail 0` (70 existing tetap hijau, ditambah 7 baru).
- `npm run typecheck` : exit 0, tanpa output error.
- `bb plugin build` : exit 0, menghasilkan `dist/server.js`, `dist/app.js`, `dist/host.js` beserta meta dan css. Satu catatan build: pin SDK plugin 0.6.37 lebih lama dari SDK bb 0.6.255; itu catatan lama, bukan error, dan tidak diubah oleh slice ini.

Catatan kejujuran proses: run pertama test gagal pada 4 hal nyata yang kemudian diperbaiki bukti-driven, bukan diabaikan. Pertama `store.ts` tidak bisa dimuat strip-types karena parameter property konstruktor (perbaikan field eksplisit di atas). Kedua pembagian bucket SQLite menghasilkan nilai real karena parameter terikat, sehingga satu menit pecah menjadi banyak bucket (perbaikan `CAST(... AS INTEGER)`). Ketiga fixture migrasi memakai timestamp epoch yang benar-benar diprune oleh retensi 6 jam lama (fixture diperbaiki memakai waktu sekarang). Keempat ekspektasi test rollup salah soal alignment bucket downsample 7d (test diperbaiki menghitung grid yang benar).

## Anggaran sumber daya

- Tambahan tulis: satu `INSERT` per sampel guard yang diterima throttle, maksimal satu baris per mesin per 10 detik. Tanpa transaksi per sampel di luar insert tunggal itu.
- Biaya sweep: bounded oleh satu `INSERT ... SELECT ... GROUP BY` atas baris yang sudah kedaluwarsa pada jendela 48 jam dan satu `DELETE` per tabel per sweep. Sweep hanya berjalan pada cadence prune 10 menit yang sudah ada, bukan timer atau proses baru.
- Payload: terbatasi server pada 50 sampai 1000 poin per query (default 400); range 60 detik sampai 30 hari. Tidak ada jalur untuk mengekspor seluruh tabel.

## Batas yang disengaja (kandidat Phase 2 dan 3)

- Penggabungan raw dan rollup untuk query di atas 48 jam belum dilakukan (lihat catatan di atas).
- Belum ada aturan alert berbasis seri historis.
- Belum ada ekspor `/metrics`.
- Belum ada setting retensi. Tempat alaminya nanti: field baru pada `configSchema` di `lib/contract.ts`, dibaca `server.ts` seperti `sampleSeconds`, lalu diteruskan ke konstanta retensi di `lib/store.ts`. Phase 1 sengaja tidak menambah setting.

## Prinsip poteto-mode yang dibaca dan mengubah pilihan konkret

File daun yang benar-benar dibaca sesi ini:

- `/home/todayz/.agents/skills/poteto-mode/worker.md`
- `/home/todayz/.agents/skills/poteto-mode/SKILL.md`
- `/home/todayz/.agents/skills/principle-laziness-protocol/SKILL.md`
- `/home/todayz/.agents/skills/principle-boundary-discipline/SKILL.md`
- `/home/todayz/.agents/skills/principle-make-operations-idempotent/SKILL.md`
- `/home/todayz/.agents/skills/principle-prove-it-works/SKILL.md`

Pilihan konkret yang berubah karenanya:

- Laziness Protocol: sweep metrik diperpanjang ke dalam prune 10 menit yang sudah ada dan pencatatan menempel pada dua situs yang sudah ada (guard loop dan `readPressureRemote`), bukan menambah service, timer, atau jalur sampel baru. Hal yang sama: tampilan default 6h pada kedua chart tetap memakai jalur lama apa adanya.
- Boundary Discipline: seluruh validasi range, target, dan panjang machine key dipusatkan di schema zod boundary RPC; logika dalam store hanya clamp defensif. Mapping metrik ke `DashboardPoint` diekstrak sebagai fungsi murni yang bisa ditest tanpa UI.
- Make Operations Idempotent: rollup ditulis ulang dari raw yang masih ada dengan `INSERT OR REPLACE` sebelum satu `DELETE` raw, dan hanya bucket lengkap yang dirollup. Test menjalankan sweep dua kali dan membuktikan `n` tidak mengganda.
- Prove It Works: verifikasi akhir bukan "terkompilasi", melainkan `npm test` 77/77, `npm run typecheck` exit 0, dan `bb plugin build` exit 0 dengan nilai rollup persis (avg 20, peak CPU 30, headroom_min 100, temp max 70) yang diasertikan angka per angka.
