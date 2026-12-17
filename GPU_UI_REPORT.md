# Laporan GPU UI Ballast

Tujuan: menampilkan suhu GPU dan persentase busy GPU/iGPU (VCN) di UI plugin Ballast yang sudah ada, dengan memakai sampel `gpuCelsius` yang selama ini tidak pernah ditampilkan dan menambahkan `gpuBusyPercent`/`vcnBusyPercent` dari sysfs DRM Linux yang sebelumnya tidak ada di mana pun.

## Berkas yang diubah

1. `lib/contract.ts`: `tempSampleSchema` menerima `gpuBusyPercent` dan `vcnBusyPercent` opsional nullable; `dashboardPointSchema` menerima `gpuTempCelsius`, `gpuBusyPercent`, dan `vcnBusyPercent` opsional nullable. Semua penambahan bersifat aditif, payload lama tetap valid.
2. `go/ballast-core/temp.go`: field `GpuBusyPercent` dan `VcnBusyPercent` pada `TempSample` dengan `json:"gpuBusyPercent,omitempty"` dan `json:"vcnBusyPercent,omitempty"`; pembaca `readDrmBusyPercent`/`readDrmBusy`/`withDrmBusy` untuk `<drmRoot>/card*/device/gpu_busy_percent` dan `vcn_busy_percent` dengan root bawaan `/sys/class/drm` yang bisa diarahkan ke fixture oleh tes.
3. `go/ballast-core/main.go`: flag `--drm-root` untuk perintah `sample`; jalur Linux memakai `withDrmBusy(readHwmonTemp(...), drmRoot)` sehingga busy terisi walau sensor hwmon absen, sedangkan jalur darwin tidak pernah menyentuhnya.
4. `lib/memory.ts`: fallback TS mengisi `gpuBusyPercent: null` dan `vcnBusyPercent: null` secara eksplisit pada `NO_TEMP`, `parseHwmonSensors`, dan `parsePmsetTherm`.
5. `lib/dashboard-history.ts`: `dashboardPointFromSample` memetakan `gpuTempCelsius` dari `sample.temp.gpuCelsius`, serta `gpuBusyPercent` dan `vcnBusyPercent` dari `sample.temp`, masing-masing dengan cadangan null.
6. `components/meter.tsx`: `PressureBand` menambah tile kondisional "CPU temp" dan "GPU temp" setelah "Paging in", dengan format satu desimal derajat Celsius, hint sumber untuk CPU dan hint VCN atau GPU busy untuk GPU, serta nada warn pada 65 derajat dan critical pada 80 derajat. Grid tile disesuaikan menjadi `grid-cols-2 sm:grid-cols-3 lg:grid-cols-6`.
7. `components/dashboard.tsx`: baris kedua sparkline "GPU temperature" (min/maks otomatis seperti CPU) dan "iGPU video (VCN)" tetap 0 sampai 100, atau "iGPU busy" dari `gpuBusyPercent` bila tidak ada data VCN, hanya rendered bila ada data GPU yang ter historisasi.
8. `host.ts`: perubahan tambahan di luar daftar awal, karena `mapGoTemp` menyaring objek temp dari binary Go dan akan membuang field busy baru pada jalur host remote. Fungsi itu sekarang meneruskan `gpuBusyPercent` dan `vcnBusyPercent` dengan validasi 0 sampai 100 di batas tersebut.
9. `go/ballast-core/temp_test.go`: tes fixture DRM `card1` dengan GPU 37 dan VCN 12, kasus berkas hilang menghasilkan null, kasus isi sampah dan nilai di luar rentang menghasilkan null tanpa error, kartu valid berikutnya menang dari kartu sampah sebelumnya, dan busy tetap terisi walau hwmon kosong. Tes pmset juga menegaskan busy darwin tetap null.
10. `test/attribution-dashboard.test.mjs`: ekspektasi objek temp lama diperbarui dengan null busy eksplisit, mapping dashboard dipastikan membawa `gpuTempCelsius`/`gpuBusyPercent`/`vcnBusyPercent` dan default null untuk payload lama, serta skema kontrak dipastikan menerima payload lama tanpa field baru dan payload baru dengan field baru untuk sample maupun dashboard point.
11. `GPU_UI_REPORT.md`: berkas ini.

Artefak build `bin/ballast-core` dan `dist/` diregenerasi lewat perintah di bawah. Tidak ada commit, tidak ada reload plugin, dan tidak ada perubahan perilaku guard atau pengaturan server.

## Perintah tes dan build dengan ringkasan keluaran nyata

- `go test ./...` di `go/ballast-core`: lulus dengan keluaran `ok ballastcore 0.063s`.
- `go test -v -run 'TestReadHwmon|TestReadDrmBusy|TestParsePmset' ./...`: 6 tes lulus, termasuk `TestReadDrmBusyParsesFixtureCard`, `TestReadDrmBusyMissingFilesYieldNulls`, dan `TestReadDrmBusyGarbageAndOutOfRangeYieldNulls`.
- `npm test`: 70 tes lulus, 0 gagal. Tes baru yang relevan antara lain "dashboard point carries gpu temp and gpu/vcn busy through, defaulting nulls" dan asersi skema temp/dashboard lama dan baru.
- `npm run typecheck`: `tsc --noEmit -p tsconfig.json` selesai tanpa kesalahan.
- `sh scripts/build-go.sh`: selesai dengan keluaran `built: /home/todayz/dev/bb-plugin-ballast/bin/ballast-core` dan ukuran 3485856 byte. Stempel waktu binary berubah menjadi 2026-12-17 08:21:20 UTC.
- `npm run build`: `bb plugin build` selesai dengan exit 0 dan `dist/` diregenerasi pada 08:21 UTC, berisi `server.js`, `app.js`, `host.js`, chunk, dan css. Build juga mencetak pemberitahuan pin SDK lama 0.6.37 terhadap SDK bb 0.6.255, tetapi pemberitahuan itu tidak menggagalkan build. Pemeriksaan isi dist menemukan string `gpuBusyPercent` di `app.js`, `server.js`, dan `host.js`, serta label "iGPU video" dan "GPU temperature" di `app.js`.

## Smoke binary yang sudah dibangun ulang

Perintah `./bin/ballast-core sample` dijalankan persis seperti pemakaian normal lalu objek `temp` dicetak:

```json
{
  "cpuCelsius": 80.625,
  "gpuCelsius": 57,
  "source": "k10temp Tctl",
  "gpuBusyPercent": 0,
  "vcnBusyPercent": 0
}
```

Nilai busy 0 dan 0 sesuai keadaan idle pada mesin ini. Berkas sysfs yang terbaca adalah `/sys/class/drm/card1/device/gpu_busy_percent` dan `/sys/class/drm/card1/device/vcn_busy_percent`. Pada mesin tanpa berkas tersebut, pembaca mengembalikan null untuk field itu dan field busy dihilangkan dari JSON karena omitempty, yang tetap valid menurut kontrak opsional.

## Hal yang sengaja tidak dilakukan

- Fallback TS di `lib/memory.ts` tidak membaca sysfs DRM. Ia hanya mengisi null eksplisit agar bentuk objek seragam; pembacaan busy hanya ada di Go core Linux.
- Busy pada darwin tidak diimplementasikan. Jalur `parsePmsetTherm` tetap menghasilkan busy null dan jalur darwin di `main.go` tidak memanggil pembaca DRM, sehingga field busy absen pada darwin.
- Tidak ada agregasi multi-GPU, tidak ada busy per mesin render, dan tidak ada ambang alarm baru untuk busy. Sparkline busy memakai skala tetap 0 sampai 100 dan tile GPU temp memakai ambang suhu yang sama dengan dashboard CPU yang sudah ada.
- Tidak ada reload plugin, tidak ada restart layanan, tidak ada commit git, dan tidak ada perubahan pada guard atau pengaturan server. Reload dan verifikasi live diserahkan kepada parent thread.

## Risiko dan batasan

- Variasi jalur sysfs antar GPU: nama berkas `gpu_busy_percent` dan `vcn_busy_percent` adalah konvensi driver amdgpu. Driver Intel, NVIDIA, atau driver lain dapat memakai nama atau lokasi berbeda, memerlukan izin khusus, atau tidak menyediakan busy sama sekali. Dalam semua kasus itu hasil degrade menjadi null atau field absen, bukan error pada sampel.
- Pemilihan kartu pertama: pembaca mengambil kartu `cardN` terurut pertama yang berkasnya ada dan valid untuk setiap jenis busy secara terpisah. Pada host multi-GPU, nilai GPU busy dan VCN busy dapat berasal dari kartu yang berbeda, dan kartu terurut pertama belum tentu GPU yang sedang aktif. Batasan ini diterima untuk iterasi pertama karena mesin target adalah iGPU tunggal.
- Semantik busy berbeda antar driver: sebagian driver melaporkan nilai sesaat dan sebagian melaporkan rata-rata jendela singkat. UI menampilkannya sebagai telemetri apa adanya tanpa grading tekanan, jadi perubahan cepat bukan sinyal pengganti headroom memori.
- Kontaminasi lingkungan: nama selain `card<angka>` seperti konektor `card1-eDP-1` dan `renderD128` dikecualikan oleh pola `^card\d+$` agar tidak terbaca sebagai kartu.
- Nilai tidak tepercaya dari sysfs atau stdout subprocess divalidasi 0 sampai 100 di Go dan sekali lagi di `host.ts` sebelum mencapai kontrak. Nilai di luar rentang atau tidak terparse menjadi null, bukan dijepit secara diam diam.

## Prinsip yang dibaca dan mengubah pilihan konkret

Berkas daun yang benar benar dibaca pada sesi ini:

- `/home/todayz/.agents/skills/poteto-mode/worker.md`
- `/home/todayz/.agents/skills/poteto-mode/SKILL.md`
- `/home/todayz/.agents/skills/poteto-mode/playbooks/feature.md`
- `/home/todayz/.agents/skills/principle-boundary-discipline/SKILL.md`, daun prinsip yang dirujuk oleh `SKILL.md` poteto-mode
- `/home/todayz/.agents/skills/principle-prove-it-works/SKILL.md`, daun prinsip yang dirujuk oleh `SKILL.md` poteto-mode

Pilihan konkret yang berubah karenanya:

- Boundary Discipline mengubah validasi busy menjadi gerbang di batas sistem. `readDrmBusyPercent` memvalidasi hasil parse sysfs ke rentang 0 sampai 100 dan mengembalikan null untuk sampah, fungsi murni `withDrmBusy` melapisi nilai itu pada sampel, dan `busyNum` di `host.ts` membuang nilai stdout subprocess di luar rentang. UI kemudian memercayai tipe kontrak dan tidak memvalidasi ulang.
- Prove It Works mengubah verifikasi akhir dari sekadar tes unit menjadi menjalankan binary hasil build ulang dalam mode `sample`, membaca nilai nyata `gpuBusyPercent` 0 dan `vcnBusyPercent` 0 pada mesin ini, serta memeriksa stempel waktu `bin/ballast-core`, regenerasi `dist/`, dan keberadaan string baru di bundle. Playbook feature pada verifikasi di permukaan yang cocok juga mendukung smoke live ini, bukan hanya keluaran tes.

## Verifikasi parent dan reload (2026-12-17)

- Parent menjalankan ulang: `go test -count=1 ./...` di `go/ballast-core` lulus, `go vet` bersih, `npm test` 70/70 lulus, `npm run typecheck` lulus.
- Smoke binary yang dibangun ulang oleh parent: `./bin/ballast-core sample` mengembalikan `gpuBusyPercent: 0` dan `vcnBusyPercent: 0` pada keadaan idle, bersama `gpuCelsius` dari sensor amdgpu.
- `bb plugin reload ballast` dijalankan parent. Status sesudah reload: plugin `ballast@0.1.4` running dengan service guard running, CLI `bb ballast` dan tool agent `ballast_status` sama-sama membalas dengan baris Temp CPU/GPU yang benar, dan bundle `dist/` terverifikasi memuat label baru ("CPU temp", "GPU temp", "GPU temperature", "iGPU video (VCN)") serta field `gpuBusyPercent` di app, server, dan host bundle. Tidak ada commit; perubahan masih di working tree repo plugin untuk diputuskan user.
