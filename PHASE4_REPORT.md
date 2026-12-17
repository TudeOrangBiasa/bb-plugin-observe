# Ballast Observability Phase 4: laporan penutup celah telemetri

Tujuan: menutup empat celah observability yang ditemukan audit, yaitu CPU per konsumen yang hanya lifetime average dan tidak pernah ditampilkan, flag orphan/port/umur yang ada di data tetapi tak terlihat di UI, grup containerd-shim yang anonim, serta metrik host disk usage, IO wait, frekuensi CPU rata-rata, dan RPM kipas yang belum disampling sama sekali, dengan mengimplementasikan telemetri yang hilang secara end to end (Go core Linux, contract aditif, agregasi, persistensi, dan UI spec) tanpa mematahkan bentuk payload lama.

## Inventaris celah sebelum perubahan (dengan bukti file)

1. CPU per proses hanya lifetime average. Di `go/ballast-core/procs.go`, `readOneProc` menghitung `cpuPercent` sebagai `(utime+stime)/umur*100` (field 14/15 dari `/proc/<pid>/stat` dibagi umur proses), yaitu persis besaran yang dilaporkan `ps pcpu`. Tidak ada pembacaan kedua untuk delta sesaat. Pembaca fallback `ps` di file yang sama dan `readProcesses` di `lib/procs.ts` juga hanya membawa `pcpu` lifetime. Di `lib/contract.ts`, `consumerSchema` menanggung `cpuPercent` lifetime hasil penjumlahan anggota, tetapi `lib/ui-builder.ts` fungsi `consumerRow` tidak pernah menampilkannya: sub line hanya berisi caption, jumlah proses, dan umur.
2. Flag orphan, port, dan umur tersembunyi. `consumerSchema` sudah membawa `parentPid`, `port`, dan `ageSeconds`, dan `lib/procs.ts` `groupConsumers` mengisinya dengan benar (port dari root atau anggota pertama). `consumerRow` lama tetap hanya menampilkan sebagian kecilnya, sehingga proses yatim berumur hari dan dev server berport tidak terbaca dari panel.
3. Grup containerd-shim anonim. `describe` di `lib/procs.ts` dan `describeConsumer` di `go/ballast-core/group.go` hanya mengeluarkan nama biner plus sufiks jumlah proses. Untuk shim runc, nama itu identik untuk semua kontainer, sehingga puluhan grup shim tidak bisa dibedakan meski `/proc/<pid>/cgroup` menyimpan container id dan `/proc/<pid>/exe` menandai biner yang sudah dihapus.
4. Metrik host tidak disampling. `go/ballast-core/cpu.go` membaca delapan counter `/proc/stat` termasuk iowait, tetapi hanya mengekspor used/user/system/idle; tidak ada `ioWaitPercent` dan tidak ada pembacaan frekuensi sama sekali. `go/ballast-core/temp.go` membaca `temp*_input` hwmon tetapi tidak pernah `fan*_input`. Tidak ada pemanggilan `statfs` di mana pun, sehingga disk usage tidak ada di `memorySampleSchema` maupun di sampel Go. `lib/store.ts` menyimpan hanya kolom `metric_samples` lama, jadi telemetri baru tidak akan bertahan antar muat ulang tanpa tabel baru.

## Implementasi per butir

### A. CPU sesaat per proses (Go core Linux)

- Metode: di `readLiveProc` (`go/ballast-core/procs.go`), satu spawn `classify` kini mengambil snapshot tick `utime+stime` semua pid (hanya membaca file `stat`), tidur 250 ms di dalam spawn yang sama, mengambil snapshot kedua, lalu membaca tabel lengkap seperti sebelumnya dan menempelkan hasil delta per pid. Helper murni `instantCpuPercentFromTicks` dan `computeInstantCpuPids` menghitung `100 * deltaTicks / (elapsedSeconds * ticksPerSec)`. Elapsed diukur midpoint ke midpoint kedua scan agar durasi scan pertama tidak menggelembungkan jendela.
- Tick rate: kode lama meng-hardcode 100 di dua tempat dengan komentar USER_HZ linux/amd64, dan stdlib Go tidak mengekspos `sysconf(_SC_CLK_TCK)`. Perubahan ini mengangkat nilai yang sama menjadi satu konstanta bernama `procTicksPerSec = 100.0` yang dipakai bersama oleh perhitungan lifetime lama dan perhitungan sesaat baru, bukan nilai baru yang ditebak.
- Fallback yang jujur: field baru `InstantCPUPercent *float64` (`json:"instantCpuPercent"`) bernilai null bila pid hilang di salah satu pass, bila tick mundur (pid dipakai ulang), atau bila pass kedua gagal. Ia tidak pernah diisi diam-diam dengan nilai lifetime.
- Latency tambahan terukur: binary lama di `bin/ballast-core` sebelum perubahan menjalankan `classify --top 0` dalam real 0.115s (user 0.069s, sys 0.055s, satu kali jalan). Binary baru yang dibangun ke direktori temp khusus pengukuran (bukan `scripts/build-go.sh`, bukan `bb plugin build`, dan tidak menimpa `bin/`) menjalankan perintah yang sama dalam real 0.453s, dan jalur `--group` dalam 0.443s. Selisihnya sekitar 338 ms pada satu kali jalan di mesin ini: 250 ms adalah jendela tidur yang disengaja, sisanya scan stat kedua plus dua pembacaan tambahan per proses pada butir D. Angka ini satu sampel pada mesin yang sedang berjalan, jadi dibaca sebagai estimasi orde besar, bukan pengukuran laboratorium.
- Pembaca `ps` (darwin dan fallback) menyetel `instantCpuPercent` null, karena `pcpu` ps di sana juga lifetime.
- Agregasi: `Consumer` di Go dan TypeScript kini membawa `instantCpuPercent` yang merupakan jumlah nilai sesaat anggota yang hadir, dibulatkan dua desimal, atau null bila tidak ada anggota yang punya data sesaat. Agregasi lifetime `cpuPercent` tidak berubah. Paritas dipertahankan di `group.go`/`livegroup.go` (jalur host) dan `lib/procs.ts` `groupConsumers`/`groupByThread` (jalur TS), termasuk `groupByThread` yang menjumlahkan instant antar konsumen satu thread dengan aturan null yang sama.

### B. Contract aditif (`lib/contract.ts`)

Semua field baru bersifat opsional dan nullable sehingga payload lama tetap valid, yang dibuktikan test kompatibilitas di `test/phase4.test.mjs`:

- `consumerSchema`: `instantCpuPercent` (number nullable optional) dan `deletedExe` (boolean optional, butir F).
- `processSchema`: `instantCpuPercent`, `deletedExe`, dan `containerIdShort` (semuanya optional), agar baris Go yang dipetakan shim tetap membawa data correlation ini.
- `cpuSampleSchema`: `ioWaitPercent` dan `avgFreqMHz` (number nullable optional).
- `tempSampleSchema`: `fanRpm` (number nullable optional).
- `memorySampleSchema`: `disks`, yaitu array `diskSampleSchema` baru berisi `path`, `usePercent` (nullable), `totalBytes`, dan `freeBytes`. Nama `disks` dipilih karena satu sampel dapat membawa lebih dari satu filesystem, dan nama ini dipakai konsisten di Go (`Disks`), shim (`goSampleToMemorySample`), dan store.
- `metricPointSchema`: `ioWaitPercent`, `avgFreqMHz`, `fanRpm`, `diskRootUsePercent`, dan `diskStorageUsePercent` (semua number nullable optional).

Sampler fallback TS (`lib/memory.ts`) mengisi field baru dengan null secara eksplisit: `ioWaitPercent` dihitung dari delta counter yang memang sudah dibaca jalur Linux TS (dan null di jalur darwin `top`), sedangkan `avgFreqMHz`, `fanRpm`, dan `disks` null karena TS fallback tidak membaca cpufreq, fan hwmon, atau statfs. Go Linux adalah jalur utama untuk ketiganya.

### C. Metrik host Go

- IO wait: helper murni baru `linuxIoWaitPercent` di `go/ballast-core/cpu.go` memakai jendela delta counter yang sama persis dengan `linuxCpuPercents` (counter saat ini dari `/proc/stat` terhadap `--prev-cpu` dari shim, guard yang sama: tanpa prev, elapsed nol, counter mundur, atau total nol menghasilkan null). Tidak ada penundaan tambahan di jalur sampel. Di `lib/memory.ts`, rumus kembarnya ditambahkan ke `cpuPercentsFromCounters`.
- Frekuensi rata-rata: `readAvgFreqMHz` membaca `scaling_cur_freq` (kHz dikonversi ke MHz) dari setiap direktori `cpu*` di bawah `--sys-cpu-root` (default `/sys/devices/system/cpu`), meratakannya dengan helper murni `averageFreqMHz` (pembulatan satu desimal lewat `floatPtr` yang sudah ada). Bila tidak ada bacaan cpufreq yang valid, fallback membaca nilai `cpu MHz` dari `--cpuinfo` (default `/proc/cpuinfo`) lewat parser murni `parseCpuinfoMHzMHz`. Bila keduanya kosong, nil.
- Kipas: `readHwmonTemp` kini juga membaca `fan1_input` sampai `fan16_input` per perangkat hwmon, dan seleksi murni `selectFanRpm` mengambil fan pertama dari perangkat pertama yang melaporkan fan. `TempSample.FanRpm` memakai `json:"fanRpm,omitempty"` seperti field busy, sehingga host tanpa sensor kipas mempertahankan bentuk JSON lama persis.
- Disk: file baru `disk.go` memuat aritmetika murni `diskUsePercent` (100 kali satu kurang free/total, total nol atau negatif menghasilkan null, free di atas total dijepit ke total) dan loop `readDisksWith` dengan fungsi statfs yang dapat diinjeksi untuk tes, yang melewatkan path yang gagal secara diam-diam. `disk_linux.go` mengimplementasikannya dengan `syscall.Statfs` dari stdlib (total adalah Blocks kali Bsize, free adalah Bfree kali Bsize untuk free tanpa hak istimewa) untuk path `/` dan `/mnt/storage`. `disk_other.go` adalah stub non-Linux agar cross-compile darwin tetap utuh; jalur darwin sama sekali tidak disampling disk. Di `main.go`, jalur Linux menyetel `sample.Cpu.AvgFreqMHz` dan `sample.Disks` bersebelahan dengan temp/cpu yang ada; jalur darwin tidak disentuh.

### D. Korelasi kontainer dan deleted-exe (Go Linux, grouping keduanya)

- Parser murni `parseContainerIDShort` di `procs.go` memindai isi `/proc/<pid>/cgroup` baris per baris, mencoba bentuk systemd scope `docker-<64 hex>.scope` lalu bentuk `docker[/-]<64 hex>`, dan mengembalikan 12 digit hex pertama dari kecocokan pertama. Ia dipasangkan ke `ContainerIDShort` pada baris proses hanya di jalur live Linux.
- Bendera deleted-exe: helper murni `isDeletedExeTarget` memeriksa sufiks ` (deleted)` pada target `os.Readlink` dari `/proc/<pid>/exe`, dan hasilnya menjadi `DeletedExe` pada baris proses.
- Pelabelan grup: helper `dominantContainerIDShort` (Go) dan `dominantContainerIdShort` (TS) memutuskan id yang layak ditampilkan: id milik root bila root adalah `containerd-shim-runc-v2`, selain itu satu-satunya id berbeda di grup, selain itu id mayoritas ketat, selain itu null (seri tanpa mayoritas tidak ditebak). Detail grup (`groupDetailText` di Go, `groupDetail` di TS) adalah command root apa adanya, ditambah sufiks ` · <containerIdShort>` bila id terpilih, ditambah sufiks ` (deleted exe)` bila root yang deleted-exe. Detail dipilih daripada label karena label dibatasi aturan pendek `describe` yang sudah ada dan dipakai di banyak tempat (termasuk detail thread), sedangkan detail adalah command panjang yang memang memang tempat atribusi. Label tidak berubah sama sekali untuk grup tanpa correlation, sehingga fixture paritas lama tetap hijau.

### E. Persistensi extras (`lib/store.ts`)

- Migrasi append-only terakhir menambahkan tabel `metric_extras(machine_key, at_ms, io_wait_percent, avg_freq_mhz, fan_rpm, disk_root_use_percent, disk_storage_use_percent, PRIMARY KEY(machine_key, at_ms))` dengan `CREATE TABLE IF NOT EXISTS`, mengikuti pola semua migrasi sebelumnya, sehingga database lama terupgrade tanpa menyentuh data.
- `recordMetricSample` menulis satu baris extras untuk setiap sampel metrik yang diterima, di bawah throttle 10 detik yang sama (sampel yang ter-throttle tidak menulis keduanya). Disk root dan storage diambil dari `sample.disks` berdasarkan path persis `/` dan `/mnt/storage`; nilai non-numerik atau tak hingga menjadi null, bukan karangan.
- Sweep: `sweepMetrics` menghapus extras yang lebih tua dari retensi raw 48 jam (`METRIC_RAW_RETENTION_MS`) dalam sweep yang sama dengan prune 10 menit, tanpa rollup untuk extras pada irisan ini.
- `metricsHistory`: jalur raw (termasuk ekor raw pada jalur merged) melakukan LEFT JOIN ke `metric_extras` berdasarkan `(machine_key, at_ms)` terhadap baris `metric_samples` individual lalu merata-ratakan extras per bucket bersama agregat lain, sehingga join tidak bergantung pada keselarasan lebar bucket. Poin rollup menyetel kelima field extras ke null secara eksplisit. Konsekuensinya, poin yang lebih tua dari 48 jam membaca extras null; ini disengaja dan didokumentasikan di komentar store.

### F. UI spec (`lib/ui-builder.ts`)

- `consumerRow`: sub line tetap satu baris dengan pemisah ` · `, dengan urutan caption, lalu CPU, lalu port, lalu orphan, lalu jumlah proses dan umur. CPU menampilkan instant satu desimal (`CPU 12.3%`) bila ada, selain itu lifetime bila lebih besar dari nol (`CPU 3.3% avg`), selain itu tidak ada token CPU. Port tampil sebagai `port 5173` bila non-null. Orphan tampil bila `parentPid <= 1` dan `rootPid > 1`, mengikuti definisi contract yang sudah ada. Helper murni `joinConsumerSub` membatasi panjang ke `CONSUMER_SUB_MAX_CHARS = 90`: caption dibuang dulu bila gabungan melewati batas, lalu dipotong keras dengan elipsis bila tetap melewati batas.
- Kartu perhatian: `buildOverviewSpec` menyisipkan kartu rows berjudul persis `Needs attention` sebelum kartu `Largest consumers`, hanya bila ada konsumen yang cocok dengan salah satu aturan yang dikonstanta bernama di `lib/ui-builder.ts`: instantCpuPercent minimal `ATTENTION_INSTANT_CPU_PERCENT = 50`, atau yatim berumur lebih dari `ATTENTION_ORPHAN_AGE_SECONDS = 3600`, atau `deletedExe` di level konsumen. Flag `deletedExe` di level konsumen adalah agregasi any-member di grouping Go dan TS, sesuai butir D. Baris kartu memakai `consumerRow` yang sama, dan bila tidak ada yang cocok kartunya hilang sama sekali.
- Metrik host di overview: baris metrik kartu headroom yang sudah ada (Used, Headroom, Compressed) diperpanjang secara kondisional dengan `IO wait` (persen satu desimal dari `sample.cpu.ioWaitPercent`), `Disk /` (usePercent disk root), dan `CPU freq` (MHz dibulatkan dari `sample.cpu.avgFreqMHz`), masing-masing hanya bila sampel membawanya. Fixture lama tanpa field ini menghasilkan baris yang identik seperti sebelumnya.
- Tab Services, Threads, dan Activity tidak diubah strukturnya; tab Threads ikut merasakan sub line baru secara otomatis karena memakai `consumerRow` yang sama. `components/genui-renderer.tsx` tidak perlu diubah karena node baru hanya memakai node `rows` dan `metric` yang sudah ada.

### Wiring shim/host yang menyertai

- `lib/gocore.ts`: `GoProcessRow` dan `GoSampleOutput` membawa field baru, `goRowsToProcessRows` memetakan instant (null bila bukan numerik), deletedExe, dan containerIdShort secara defensif, dan `goSampleToMemorySample` meneruskan `disks`.
- `host.ts`: mapping Go row yang sama, `mapGoCpu` meneruskan ioWaitPercent dan avgFreqMHz, `mapGoTemp` meneruskan fanRpm, dan jalur TS host membuang `disks` dari sampel karena schema output host tidak mengenalinya (host darwin memang tidak statfs).
- `lib/host-contract.ts` dan `server.ts` tidak perlu perubahan bentuk selain ikut memakai schema contract baru yang sudah diperbarui.

## File yang berubah

Baru:

- `go/ballast-core/disk.go`: aritmetika disk murni, `DiskSample`, konstanta path default, loop sampling dengan statfs terinjeksi.
- `go/ballast-core/disk_linux.go`: implementasi `syscall.Statfs` stdlib.
- `go/ballast-core/disk_other.go`: stub non-Linux.
- `go/ballast-core/phase4_test.go`: 13 test Go baru.
- `test/phase4.test.mjs`: 9 test TS baru.
- `PHASE4_REPORT.md`: laporan ini.

Berubah:

- `lib/contract.ts`: field aditif pada cpuSample, tempSample, memorySample (disks plus `diskSampleSchema` baru), processSchema, consumerSchema, dan metricPointSchema.
- `lib/procs.ts`: field ps null, helper shim/container/instant/detail, agregasi grouping dan groupByThread.
- `lib/memory.ts`: ioWaitPercent pada delta Linux dan null darwin, avgFreqMHz dan disks null pada fallback TS, fanRpm null pada semua jalur temp TS.
- `lib/store.ts`: tabel dan statement `metric_extras`, tulisan per sampel diterima, sweep 48 jam, join extras di dua jalur raw `metricsHistory` dan di `latestMetricSample`, nulls eksplisit pada poin rollup.
- `lib/ui-builder.ts`: konstanta perhatian dan batas sub, `joinConsumerSub`, `consumerNeedsAttention`, sub line baru, kartu Needs attention, metrik IO wait/Disk/CPU freq kondisional.
- `lib/gocore.ts` dan `host.ts`: pemetaan field baru.
- `go/ballast-core/procs.go`: konstanta tick bersama, snapshot dua pass dan matematika instant, parser cgroup, helper deleted-exe, pembacaan cgroup/exe per proses live.
- `go/ballast-core/group.go`: field Consumer baru, helper shim/container/instant/detail, agregasi konsumen dan thread.
- `go/ballast-core/cpu.go`: field IoWaitPercent dan AvgFreqMHz, `linuxIoWaitPercent`, parser cpufreq dan cpuinfo, `readAvgFreqMHz`.
- `go/ballast-core/temp.go`: `FanRpm`, pembacaan `fan*_input`, seleksi fan murni.
- `go/ballast-core/memory.go`: field `Disks` omitempty pada `MemorySample`.
- `go/ballast-core/main.go`: flag `--sys-cpu-root` dan `--cpuinfo`, wiring Linux untuk avgFreq dan disks.
- `go/ballast-core/livegroup_test.go`: ekspektasi fixture diperbarui secara eksplisit karena tree palsu kini menghasilkan instant nyata 0 (delta tick nol di kedua snapshot), bukan ralat senyap.
- `test/memory.test.mjs` dan `test/attribution-dashboard.test.mjs`: ekspektasi deepEqual diperbarui dengan sadar untuk field baru pada hasil parser (`ioWaitPercent` dari delta fixture adalah 5.0, jalur null adalah null; `fanRpm` null pada fallback TS).

Tidak ada perubahan pada `server.ts`, `lib/host-contract.ts`, `components/genui-renderer.tsx`, `app.tsx`, atau komponen handwritten lain, dan tidak ada dependensi npm baru.

## Test dan typecheck (output nyata)

Baseline sebelum perubahan pada sesi ini: `npm test` hijau 115 test, `go test ./...` di `go/ballast-core` hijau (cached ok), dan satu run `classify` lama 0.115s seperti dicatat di atas.

Sesudah perubahan:

Perintah `go test ./...` (di `go/ballast-core`): exit 0, output `ok ballastcore`. Jumlah fungsi test yang terdaftar lewat `go test -v` yang dihitung sesi ini adalah 73 baris `=== RUN`, termasuk 13 test Phase 4 baru yang mencakup matematika instant (termasuk guard elapsed nol, pid hilang di pass kedua, pid baru hanya di pass kedua, delta mundur), parser cgroup untuk bentuk scope systemd, bentuk path docker, bentuk v1, kecocokan pertama, dan kasus tanpa id/id pendek/non-hex, helper sufiks deleted-exe, aritmetika disk (termasuk total nol dan free di atas total), skip mount hilang, seleksi fan pertama, pembacaan fan dari tree hwmon fixture, parser cpufreq dan cpuinfo serta rata-ratanya, fallback cpuinfo ketika cpufreq kosong, ioWaitPercent dari delta 1000 tick fixture (50 tick menjadi 5.0) beserta guardnya, dan agregasi grouping untuk instant campuran hadir/tidak hadir, deletedExe any-member, sufiks container shim, id tunggal non-shim, dan seri dua id tanpa mayoritas.

Perintah `GOOS=darwin GOARCH=arm64 CGO_ENABLED=0 go build` ke direktori temp khusus pengukuran: berhasil sesudah pemindahan konstanta path disk ke file tanpa tag build. Ini adalah pemeriksaan kompilasi saja, bukan `scripts/build-go.sh`, bukan `bb plugin build`, dan binary hasilnya dibuang ke temp, tidak menimpa `bin/` maupun artefak plugin. Ini sengaja dilakukan karena `disk_linux.go` bertag build linux; tanpa pemeriksaan ini kesalahan undefined pada cross-compile darwin tidak akan terlihat di mesin linux ini.

Perintah `npm test`: exit 0. Ringkasan output nyata ekor terakhir:

```
ℹ tests 124
ℹ pass 124
ℹ fail 0
```

Rinciannya: 115 test baseline tetap hijau sesudah pembaruan ekspektasi sadar di dua file parser di atas, ditambah 9 test baru di `test/phase4.test.mjs` yang mencakup agregasi instant grouping (jumlah nilai hadir, null bila tidak ada, lifetime tidak berubah), agregasi thread termasuk deletedExe, sufiks container dan deleted pada detail dan ketiadaannya pada grup polos dan seri id, isi sub line kondisional untuk instant, lifetime avg, port, orphan, dan instant nol yang tetap ditampilkan, helper truncasi sub yang membuang caption dulu, kemunculan dan absensi kartu Needs attention beserta ambang batas persisnya dan posisinya sebelum Largest consumers, kemunculan kondisional metrik IO wait, Disk /, dan CPU freq di overview, persistensi extras per sampel diterima dengan throttle yang sama (sampel ter-throttle tidak menulis extras), join history raw yang membawa kelima extras, hilangnya extras sesudah sweep 48 jam dengan poin rollup null, dan validasi contract untuk payload lama tanpa field baru maupun payload baru dengannya.

Perintah `npm run typecheck`: exit 0, tanpa output error.

Verifikasi live sesudah perubahan, memakai binary Go yang dibangun ke temp dan shim TS yang menunjukkannya lewat variabel lingkungan bin khusus proses pengukuran itu: sampel Go langsung melaporkan `disks` untuk `/` dan `/mnt/storage` dengan usePercent terhitung, `avgFreqMHz` terisi dari cpufreq, `fanRpm` absen karena mesin ini memang tidak mengekspos satu pun file `fan*_input` di `/sys/class/hwmon`, dan `ioWaitPercent` null pada panggilan pertama tanpa prev lalu 0.1 pada panggilan berikutnya yang diberi counter sebelumnya lewat flag prev-cpu. Classify live atas 515 proses melaporkan instant non-null untuk semuanya, 2 proses deletedExe, dan lebih dari seratus proses dengan containerIdShort; konsumen shim containerd menampilkan sufiks ` · <12 hex>` di akhir detailnya. Spec overview yang dibangun dari data live itu memuat metrik Disk / dan CPU freq, kartu Needs attention karena ada proses yatim berumur panjang, dan sub line contoh seperti `CPU 0.0% · orphan · 4 procs · 1h 15m`. Semua angka ini adalah potret mesin sesi ini pada saat pengukuran, bukan janji untuk mesin lain.

Sesuai aturan irisan, `bb plugin build` dan `scripts/build-go.sh` SENGAJA tidak dijalankan di sesi ini, tidak ada commit, dan tidak ada reload plugin. Parent membangun plugin dan binary Go sekali setelah review.

## Batas yang disengaja

- Darwin: instant CPU per proses null (jalur ps), disk tidak disampling, fanRpm absen. Frekuensi rata-rata juga null di jalur darwin karena tidak ada sumber cpufreq yang dibaca. Ini bukan kekurangan parsial yang menunggu diam-diam; contract sengaja nullable/optional untuk menandainya secara eksplisit.
- TS fallback: avgFreqMHz, fanRpm, dan disks selalu null, sementara ioWaitPercent pada jalur Linux TS dihitung sungguhan dari counter yang sudah dibaca. Go Linux adalah jalur yang memiliki telemetri baru secara penuh.
- Extras tidak di-rollup: sesudah 48 jam, poin history membaca extras null bahkan bila sampel aslinya punya nilai. Ini konsekuensi langsung dari retensi 48 jam tanpa tabel agregat extras.
- Ambang kartu Needs attention adalah konstanta bernama di `lib/ui-builder.ts`: `ATTENTION_INSTANT_CPU_PERCENT = 50` dan `ATTENTION_ORPHAN_AGE_SECONDS = 3600`, bukan angka sihir inline. Mengubahnya berarti mengubah dua konstanta itu dan testnya, bukan menyebar logika baru.
- Resolusi instant dibatasi granularitas tick: dengan jendela 250 ms dan 100 tick per detik, satu tick bernilai sekitar 4% dari satu inti, sehingga nilai sesaat per proses terkuantisasi kasar untuk proses yang nyaris idle. Jumlah grup tetap berguna untuk menemukan proses panas, bukan untuk pengukuran presisi laboratorium.
- Memori GPU per proses tetap di luar cakupan. Pembaca Ballast yang ada tidak punya sumber lintas vendor yang dapat diandalkan untuk itu: hwmon dan DRM sysfs memberi suhu dan busy per perangkat, bukan memori per proses, dan sumber sekelas fdinfo amdgpu bersifat spesifik driver. Menambahkannya berarti kontrak sumber baru per vendor, di luar irisan telemetri host ini.
- Aturan mayoritas container: grup dengan dua id kontainer tanpa mayoritas ketat tidak diberi sufiks, karena memilih salah satu secara arbitrer akan salah label. Shim root selalu menang untuk grupnya sendiri.

## Risiko

- Latency dua pass pada tabel proses raksasa: setiap spawn classify live membayar 250 ms tetap plus scan stat kedua yang sebanding dengan jumlah pid, ditambah dua pembacaan per proses di jalur live (cgroup dan readlink exe). Pada mesin sesi ini totalnya sekitar 338 ms tambahan untuk 515 proses. Pada tabel belasan ribu proses biayanya naik linear dalam jumlah file yang dibuka, bukan dalam isi yang di-parse. Timeout classify di shim adalah 15 detik, jauh di atas biaya ini, tetapi pola pemanggilannya harus tetap dibatasi pada cadence yang sudah ada.
- Biaya baca /proc: snapshot tick hanya membaca `stat`, tetapi pembacaan lengkap per proses kini juga membaca `cgroup` dan melakukan readlink `exe`. Keduanya adalah operasi metadata murah, namun pada sistem dengan audit ketat ia tetap adalah permukaan baca baru. Kegagalan apa pun di dalamnya degradasi senyap ke null/false per proses, tidak pernah menggagalkan sampel.
- Mount hilang: statfs pada `/mnt/storage` yang tidak terpasang dilewati diam-diam, persis seperti path lain yang gagal. Konsekuensinya daftar disks bisa berisi satu entri saja, dan store mencatat storage null untuk sampel seperti itu.
- Pid yang dipakai ulang di antara dua snapshot menghasilkan delta tick mundur atau mustahil, yang oleh helper matematika diubah menjadi null untuk pid itu, bukan angka negatif atau lonjakan palsu. Grupnya lalu membaca instant dari anggota lain yang tersisa, atau null bila tidak ada yang tersisa.
- Frekuensi: host tanpa cpufreq dan tanpa `cpu MHz` yang terbaca menghasilkan null, bukan nol. Pembacaan sysfs pada host container tertentu dapat gagal sebagian per cpu, dan rata-rata diambil hanya dari cpu yang berhasil.

## Prinsip poteto-mode yang dibaca dan mengubah pilihan konkret

File daun yang benar benar dibaca sesi ini adalah `/home/todayz/.agents/skills/poteto-mode/worker.md`, dibaca sebelum pekerjaan lain sesuai kepala penugasan.

Pilihan konkret yang berubah karenanya:

- Jangan pernah memanggil alat yang menunjukkan pertanyaan kepada manusia, buat pilihan yang bisa dibalik lalu katakan apa yang dipilih dan mengapa: sufiks kontainer ditaruh di detail bukan label karena aturan label pendek yang ada, nama field disk adalah `disks` (jamak sejak awal karena isinya array), ambang perhatian menjadi konstanta bernama, dan fixture fake-proc yang kini memproduksi instant 0 diperbarui dengan penanda eksplisit di test alih-alih menyembunyikan perbedaan itu. Semua keputusan ini dicatat di laporan sebagai keputusan final irisan, bukan pertanyaan terbuka.
- Perubahan harus tidak lebih buruk dari basisnya dan lulus testnya sendiri: baseline 115 test TS dan go test hijau dijalankan sebelum kode disentuh, dan angka yang sama menjadi pagarnya, berakhir di 124 test TS hijau, go test hijau dengan 13 test baru, typecheck bersih, dan pemeriksaan cross-compile darwin yang menangkap satu kesalahan tag build yang tidak terlihat di linux.
- Tahan atau blok hanya untuk run yang gagal pada head ini atau bug yang akan menimpa pengguna, dan laporkan masalah basis dalam satu baris: satu-satunya kegagalan nyata selama pengerjaan adalah cross-compile darwin yang undefined untuk konstanta disk, yang diperbaiki di akarnya dengan memindahkannya ke file tanpa tag, bukan dengan melewatkan verifikasi.
- Taruh log bukti dan tabel panjang di file: pengukuran latency sebelum dan sesudah, potret output live, dan kedua output test verbatim berada di laporan ini sebagai satu-satunya bukti, bukan hanya di ringkasan chat.
