# Ballast Panel Rework: Generative UI Spec Renderer

Tujuan: permukaan observability panel Ballast (Overview, Threads, Activity, kartu monitor Services) dirender dari spec UI deklaratif yang dibangun server (pohon node terbatas), ditafsirkan renderer generik di frontend dengan bahasa kartu/metrik/chart yang sama seperti blok GenUI chat, sementara aksi kritis keselamatan (eksekusi relief apply/dry-run dan penyimpanan settings) tetap handwritten React.

## Mengapa spec dan renderer sendiri, bukan embed GenUI fence

GenUI di ekosistem BB adalah renderer fence chat: plugin genui mendaftarkan `experimental_codeFenceRenderer` untuk bahasa `ui`/`app` di permukaan chat. Tidak ada jalur SDK untuk menanam renderer itu di dalam `navPanel` plugin lain.

Bukti dari SDK yang terpasang di repo ini (bundled types `@get-bb/plugin-sdk` 0.6.37):

- Pencarian `codeFence` dan `experimental_codeFenceRenderer` di `node_modules/@get-bb/plugin-sdk/bundled-types/*.d.ts` tidak menghasilkan apa pun. Tidak ada permukaan fence renderer yang bisa diimpor komponen plugin lain.
- `navPanel(registration)` hanya menerima registration biasa: `title`, `icon`, `path`, `component`, `headerContent`. Komponen itulah yang Ballast pakai selama ini, dan komponen tersebut tidak punya akses ke renderer fence milik plugin genui.

Karena itu Ballast mendapat bahasa komponen sendiri yang meniru bahasa GenUI: spec zod `lib/ui-spec.ts` di server/builder, renderer generik `components/genui-renderer.tsx` di frontend. Kode internal plugin genui tidak diimpor sama sekali.

## Katalog spec

Backend mengirim pohon `UiNode` (union diskriminat per `kind`, semua string adalah data, renderer tidak pernah memakai HTML mentah):

| Node | Isi | Batas |
|---|---|---|
| `card` | `title?`, `children[]` | anak maks 60 |
| `row` | `children[]` horizontal wrap | anak maks 60 |
| `stack` | `children[]` vertikal | anak maks 60 |
| `metric` | `label`, `value`, `note?`, `tone?` | teks pendek terbatas |
| `pill` | `text`, `tone?` | teks maks 200 |
| `text` | `body`, `tone?`, `size?` (`sm`/`base`) | body maks 1000 |
| `divider` | kosong | |
| `chart` | `chartKind` (`area`/`line`/`bar`), `labels[]`, `series[]` (`name`, `values`), `unit?`, `source?`, `tone?` opsional aditif | label dan values maks 400, wajib sejajar via refine zod |
| `sparkline` | `label`, `latest?`, `values[]`, `min?`, `max?`, `tone?` | values maks 400 |
| `gauge` | `label`, `valuePercent` 0 sampai 100, `note?` | |
| `segmented` | `segments[]` (`label`, `percent` 0 sampai 100, `tone?`) | 1 sampai 12 segmen |
| `strip` | `label`, `values[]` boolean/null, `ariaLabel` | maks 90 nilai |
| `rows` | `title?`, `hint?`, `rows[]` (`label`, `valueText?`, `barPercent?` 0 sampai 100, `tone?`, `sub?`) | maks 60 baris |
| `button` | `label`, `action`, `variant?`, `ariaLabel?` | |

Field `tone?` opsional pada `chart` adalah tambahan aditif di luar katalog awal, dipilih agar warna grafik headroom tetap mengikuti `levelTone(pressure.level)` seperti chart handwritten lama. Tanpa field itu warna area akan selalu biru `info` dan berubah makna saat level warn/critical.

Action adalah union diskriminat tertutup, hanya ini yang boleh muncul di spec:

- `{type:"range", rangeMs}` batas 1 menit sampai 30 hari
- `{type:"tab", tab}` enum enam tab panel
- `{type:"refresh"}`
- `{type:"monitor-toggle", monitorId, enabled}` monitorId wajib positif
- `{type:"monitor-edit", monitorId}` monitorId wajib positif
- `{type:"plan-refresh"}`

Tidak ada action relief, delete, save, atau kill di union. Delete monitor sengaja tidak masuk spec: konfirmasi dua langkah tetap handwritten di shell Services.

## Peta render per tab

| Tab | Spec dari RPC `uiSpec` | Handwritten yang tetap |
|---|---|---|
| Overview | Kartu headroom (metrik Used/Headroom/Compressed, tombol range, chart area), kartu History (sparkline CPU/Memory/Temperature dan baris GPU bila ada), rows byKind, rows Largest consumers, teks atribusi | `PressureBand` tetap handwritten dan pinned di atas area scroll untuk semua tab (header keselamatan/status). Spec hanya me-render isi yang scroll di bawahnya, sehingga kontrak layout `app.tsx` (band pinned, scroll internal saja) tidak berubah |
| Threads | Rows `Memory by BB thread` plus teks atribusi, atau kartu kosong bila tidak ada thread | Tidak ada. Keadaan kosong sekarang kartu spec berisi teks yang sama, tanpa ikon EmptyState |
| Activity (log) | Rows `Activity` dengan hint jumlah event, atau kartu kosong bila log kosong | Tidak ada |
| Services | Kartu per monitor dari spec: pill status, URL, strip 24h dan 90d, metrik latency/uptime/interval/status, tombol Edit dan Pause/Resume | Form tambah monitor, form edit inline, tombol Delete dan konfirmasi dua langkah, header daftar dan hitungan down. Shell meng-zip kartu spec dengan daftar `monitorsList`, membuang tombol Pause saat editing dan tombol Edit/Pause saat konfirmasi delete, lalu meletakkan form edit dan baris konfirmasi di bawah kartu monitor terkait |
| Relief | Tidak ada `uiSpec` sama sekali | Seluruh tab handwritten seperti sebelumnya: pemilihan kandidat, tombol Free dan Dry run, rebuild plan. Eksekusi relief tidak pernah spec-driven |
| Settings | Tidak ada `uiSpec` sama sekali | Seluruh tab handwritten seperti sebelumnya. Penyimpanan settings tidak pernah spec-driven |

RPC baru bersifat aditif dan read-only: `uiSpec {tab, machine?, rangeMs?}` mengembalikan `{spec, generatedAtMs}`. Handler di `server.ts` memakai ulang jalur baca yang ada persis:

- Overview: pressure/consumers/threads/byKind dari snapshot lokal atau remote, history dari `store.history()` untuk range default 6h (remote tetap kosong seperti overview lama), seri metrik dari `store.metricsHistory(machineKey, rangeMs, 400)` untuk range lain, poin dashboard dari ring buffer atau hasil mapping metrik. Handler tidak memanggil `makePlan`, sehingga tidak ada publish plan ekstra dan tidak ada sampling baru di luar snapshot yang sudah ada.
- Threads: `snap.threads.slice(0, 20)`. Log: `store.events(40)` lokal, kosong untuk remote.
- Services: `store.monitorsWithUptime()` lokal. Untuk mesin remote, `uiSpec` services mengembalikan spec text node berisi penjelasan local-only yang sama dengan notice lama; panel frontend untuk cabang remote tetap memakai kartu notice handwritten yang sudah ada.
- Tidak ada bentuk RPC lama yang berubah. `package.json` tidak disentuh dan tidak ada dependensi baru (zod sudah menjadi dependensi plugin).

Frontend: `BallastPage` memiliki state `rangeMs` tunggal (default 6 jam = 21.600.000 ms, sama dengan default chart lama). Hook `useUiSpec` mengikuti irama `useOverview`: poll 30 detik saat tab terlihat, refetch realtime `pressure`, spec dibersihkan saat ganti mesin/tab/range, refetch latar mempertahankan spec terakhir agar tidak berkedip. Tombol range, tab, refresh, dan plan-refresh dari spec ditangani di `BallastPage`; aksi monitor ditangani di `ServicesPanel`. Renderer tidak pernah memanggil RPC sendiri.

Perubahan perilaku yang disengaja dan didokumentasikan: dulu `HistoryChart` dan `Dashboard` punya kontrol range independen. Sekarang satu state range di `BallastPage` menggerakkan chart headroom dan sparkline dashboard sekaligus, sesuai desain rework. Baris metrik Used/Headroom/Compressed di kartu headroom adalah konteks chart dari pressure yang sama; nilainya memang juga tampil di tile `PressureBand` handwritten. Baris byKind sekarang menjadi rows node di dalam Card (dulu grid tanpa kartu) agar bahasanya konsisten. Tombol Delete pindah ke baris handwritten di bawah kartu monitor (dulu di header kartu) karena kartu spec adalah snapshot tanpa status shell. Title per sel strip (tanggal dan status probe) hilang karena node `strip` hanya membawa boolean/null; ringkasan aria strip dipertahankan persis.

## Batas dan guard

- Skema zod membatasi setiap node: anak maks 60 per container, label/values chart dan sparkline maks 400, strip maks 90, segmen segmented maks 12, panjang teks dibatasi per field, persen selalu 0 sampai 100. Chart yang panjang series-nya tidak sejajar dengan labels ditolak refine zod.
- `countNodes(spec)` dan `validateSpecDepth(spec, maxDepth = 6)` adalah fungsi murni di `lib/ui-spec.ts`. Renderer memakai keduanya: pohon yang melebihi kedalaman 6 atau 600 node dirender sebagai placeholder teks muted, dan node tidak dikenal juga menjadi placeholder yang sama, bukan crash.
- Renderer hanya memanggil `onAction(action)` untuk tombol. Semua string spec dirender sebagai teks React. Tidak ada `dangerouslySetInnerHTML` di kode baru (sudah diperiksa dengan grep).

## File yang berubah

Baru:

- `lib/ui-spec.ts`: skema zod, tipe `UiNode`/`UiAction`, konstanta batas, `countNodes`, `specDepth`, `validateSpecDepth`.
- `lib/ui-builder.ts`: builder murni `buildOverviewSpec`, `buildThreadsSpec`, `buildActivitySpec`, `buildServicesSpec`. Memakai helper format yang sama (`formatBytes`, `formatPercent`, `formatAgo`, `formatDuration`) dan pemetaan tone yang sama (`levelTone`, `barPercent`, `kindLabel`) seperti panel lama.
- `components/genui-renderer.tsx`: renderer generik berbasis primitif shadcn (`Card`, `Button`, `StatTile` dari `meter.tsx`), termasuk lukisan area/line/bar dan sparkline yang diekstrak dari `HistoryChart` dan `Dashboard` lama dengan perilaku identik (garis putus di nilai null, segmen tunggal menjadi titik, placeholder collecting).
- `test/ui-spec.test.mjs`: 18 test baru.
- `GENUI_REWORK_REPORT.md`: laporan ini.

Berubah:

- `lib/contract.ts`: satu entri aditif `uiSpec` di `rpcShape`.
- `server.ts`: handler `uiSpec` dan fungsi `buildUiSpec`, memakai snapshot/history/metrics/monitors yang ada.
- `app.tsx`: hook `useUiSpec`, state `rangeMs`, dispatch action, render spec untuk Overview/Threads/Activity. `ActivityLog` handwritten dihapus karena digantikan spec. `PressureBand`, machine switcher, tab bar, homepage widget, dan rail badge tidak berubah.
- `components/services-panel.tsx`: kartu monitor handwritten dihapus, diganti kartu spec plus shell handwritten (form tambah, form edit, delete dua langkah).
- `components/meter.tsx`: `HistoryChart` dihapus (digantikan renderer). `PressureBand`, `StatTile`, `SizeBar`, `LevelPill` tetap.
- `components/consumers.tsx`: `KindBand`, `ConsumerList`, `AttributionNote` dihapus (digantikan rows/text node). `EmptyState` tetap untuk permukaan handwritten.
- `components/dashboard.tsx`: dihapus seluruhnya (digantikan sparkline di renderer).

Tidak ada perubahan pada threshold guard, semantik eksekusi relief, semantik settings, perilaku probe, atau bentuk RPC lama selain tambahan aditif `uiSpec`.

## Hasil test dan typecheck (output nyata)

Baseline sebelum perubahan dijalankan dulu di head yang sama: 96 test lulus, typecheck bersih.

Setelah perubahan, perintah yang sama menghasilkan:

```text
$ npm test
ℹ tests 114
ℹ pass 114
ℹ fail 0

$ npm run typecheck
> tsc --noEmit -p tsconfig.json
(tanpa output error)
```

114 test berarti 96 test lama tetap hijau ditambah 18 test baru di `test/ui-spec.test.mjs` yang mencakup: spec valid lolos parse; node kind tidak dikenal ditolak; pohon terlalu dalam ditolak `validateSpecDepth`; `countNodes` eksak pada fixture; union action menolak tipe tidak dikenal dan `monitor-toggle`/`monitor-edit` tanpa id; keselarasan chart dan cap strip 90; metrik overview sama dengan nilai pressure fixture (Used `60.0%`, Headroom formatBytes, tone `warn`); series chart sejajar labels; tepat satu tombol range aktif dari empat range (default dan range 24h); sparkline membawa latest dan range suhu terpad; rows byKind/consumers mempertahankan nilai; services memetakan pill, metrik, strip 60 dan 90 termasuk nilai null, serta tombol edit/toggle yang benar; activity membawa action/detail/statistik; dan scan whitelist atas semua output builder (semua output juga lolos parse skema dan batas kedalaman).

`bb plugin build` sengaja tidak dijalankan di slice ini (parent yang build sekali untuk menghindari race), sesuai instruksi kickoff. Tidak ada commit dan tidak ada reload yang dilakukan worker.

## Risiko: ukuran payload spec

Snapshot spec dibuat per fetch dengan builder dari input berbentuk live (skrip pengukuran sementara, dihapus setelah dijalankan; angka dari `JSON.stringify(spec).length` dan `countNodes`):

| Spec | Node | Ukuran JSON |
|---|---|---|
| Overview, 240 poin history, 120 poin dashboard, 40 consumers, 11 kinds | 25 | 17.545 byte |
| Services, 10 monitor masing-masing strip 60 dan 90 | 151 | 18.756 byte |
| Threads, 20 baris | 3 | 2.405 byte |
| Activity, 40 event | 1 | 5.374 byte |

Payload didominasi array angka chart/sparkline dan boolean strip, bukan jumlah node. Overview hanya 25 node karena kedalaman dibatasi 6 dan tabel diringkas sebagai satu rows node. Semua fixture nyaman di bawah budget renderer 600 node. Risiko utama bukan ukuran, melainkan kesegaran: design di bawah ini.

## Batas yang disengaja

- Spec adalah snapshot per fetch. Kesegaran datang dari poll 30 detik dan realtime pressure yang sudah ada, bukan dari mekanisme live update baru. Di antara fetch, tampilan bisa tertinggal sampai satu siklus poll, sama seperti panel lama.
- Tidak ada layout yang bisa diedit pengguna di slice ini. Spec sepenuhnya dibangun server dari data; frontend hanya menafsirkannya.
- Relief dan Settings handwritten permanen untuk slice ini: tombol Free/Dry run, pemilihan kandidat, dan semua form settings tidak pernah melewati spec. Ini batas keselamatan yang eksplisit, bukan kekurangan yang menunggu migrasi.
- Node katalog yang lengkap di renderer tetapi belum dipakai builder mana pun: `gauge`, `segmented`, `divider`, `chartKind` line/bar, action `tab` dan `plan-refresh` (keduanya ditangani `BallastPage` bila muncul). Builder hanya mengirim node yang dibutuhkan permukaan saat ini.
- Cabang remote Services di panel tetap kartu notice handwritten; spec text node remote tersedia di RPC `uiSpec` untuk klien lain, tetapi panel tidak memakainya agar teks notice tidak berubah.
- Judul per sel strip hilang (lihat peta render). Ringkasan aria dipertahankan persis, tooltip tanggal per bucket tidak tersedia dalam spec strip.

## Prinsip dari worker.md yang mengubah pilihan konkret

File `/home/todayz/.agents/skills/poteto-mode/worker.md` dibaca sebelum pekerjaan lain. Aturan yang mengubah keputusan nyata di slice ini:

- "Never call a tool that shows a person a question. Make any choice you can undo, then say what you chose and why." Pilihan yang bisa dibalik diputuskan sendiri dan didokumentasikan, bukan ditanyakan: `PressureBand` tetap handwritten pinned (keputusan di atas), satu state range tunggal menggantikan dua kontrol lama, field `tone?` aditif pada chart, dan posisi tombol Delete di shell Services. Semua tercatat di laporan ini sebagai keputusan final slice, bukan pertanyaan terbuka.
- "The change must be no worse than its base and pass its own tests." Baseline 96 test dan typecheck bersih dijalankan sebelum sentuhan (hasil di atas), dan angka yang sama menjadi pagar: 114 test hijau dan typecheck bersih sesudahnya. Perilaku lama dipertahankan dengan memetakan nilai, format, dan tone yang sama dari komponen lama, bukan menafsirkan ulang.
- "Put evidence logs, run histories and long tables in a file." Laporan ini adalah file buktinya: angka node/byte dari pengukuran nyata, output test/typecheck verbatim, dan bukti SDK dicantumkan di sini, bukan hanya di ringkasan chat.
- Bar di kickoff adalah bar keseluruhan; tidak ada gate tambahan. Karena itu tidak ada ronde review atau build tambahan yang ditambahkan worker: build dan reload diserahkan ke parent sesuai instruksi, dan batas berhenti hanya pada kegagalan test/typecheck atau bug yang akan menimpa pengguna.
