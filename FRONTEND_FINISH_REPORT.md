# Ballast: penyelesaian visual GenUI (Frontend Finish)

Tujuan: menuntaskan redesain visual ala GenUI pada permukaan panel Ballast yang tersisa (Relief, Settings, Threads, Activity) dan menyelesaikan tab Services (edit monitor dengan range status ekspektasi dan strip 90 hari), hanya memakai primitif shadcn/ui yang sudah ada di plugin, tanpa perubahan perilaku pada guard, eksekusi relief, semantik settings, atau pengambilan data.

## Perubahan visual per permukaan

### Relief (`components/relief-panel.tsx`)

- Kartu ringkasan plan baru (`PlanSummary`) di paling atas: dua metrik besar bergaya StatTile Overview (label mikro uppercase, nilai `text-2xl` tabular) untuk `plan.safeBytes` ("Safe to free") dan `plan.disruptiveBytes` ("Disruptive"). Kedua nilai memang ada di tipe `Plan` contract.
- Tiap grup risiko (Safe, Disruptive, Refused) sekarang memakai primitif `Card` (sebelumnya `section` dengan kelas manual `rounded-lg border bg-card`), tetap dengan aksen border per risiko dan header grup yang sama. Padding header dan baris kandidat diseragamkan ke `px-4` mengikuti kartu lain.
- Panel hasil relief (dry run maupun applied) sekarang di dalam `Card` p-4; isi dan alur tombol tidak berubah sama sekali. Satu-satunya teks yang berubah: pemisah detail per item dari tanda pisah lama menjadi titik tengah, sejalan dengan aturan tanpa em dash.
- Tombol Free, Dry run, dan Rebuild plan tetap persis: varian, ukuran, disabled state, dan handlernya tidak disentuh. Baris kandidat tetap memakai `Checkbox` shadcn yang sama.

### Settings (`components/settings-panel.tsx`)

- Komponen `Section` lokal sekarang memakai primitif `Card` (sebelumnya `section` manual), dengan header kartu `px-4 py-3` dan badan `px-4 py-3`. Pengelompokan yang sudah ada dipertahankan apa adanya: "When memory is a problem" (thresholds dan sampling), "What may be stopped" (idle, protected ports/processes), dan "How far the guard may go" (tangga eskalasi). Tidak ada penambahan, pemindahan, atau perubahan kontrol.
- Pilihan auto-relieve (Never / Safe only / Aggressive) yang sebelumnya tombol manual polos kini memakai shadcn `Button` size sm (varian `secondary` untuk pilihan aktif, `ghost` untuk tidak aktif, pola yang sama dengan grup range di HistoryChart), dibungkus `role="group"`, dengan `aria-pressed` pada pilihan aktif dan `aria-label` berisi label plus hint. Handler `patch({ autoRelieve })` identik. Catatan: atribut `title` tidak dipakai karena `ButtonProps` shadcn di plugin ini sengaja mengecualikan `title`; hint pilihan aktif sudah tampil sebagai teks di bawah grup, sama seperti sebelumnya.
- Semua `Input`, `Checkbox`, dan `select` proyek eskalasi tetap persis seperti semula; semantik penyimpanan settings tidak berubah.

### Threads dan Activity (`components/consumers.tsx`, `app.tsx`)

- `ConsumerList` sekarang membungkus isi daftarnya di dalam `Card` p-4 dengan header kartu (judul dan hint), di dalam wrapper section `px-4 pt-3 md:px-5` yang sama seperti kartu Overview. Karena komponen ini dipakai bersama, tab Overview ikut mendapat kartu yang sama, konsisten dengan HistoryChart dan Dashboard di atasnya. Baris konsumen, SizeBar, dan angka tabularnya tidak berubah.
- ActivityLog dibungkus kartu: wrapper `px-4 pt-3 md:px-5` plus `Card` p-4, dengan header kartu "Activity" dan hitungan event tabular di kanan. Baris event kehilangan padding horizontal lamanya karena padding kartu kini yang menyediakan ruang. Keadaan kosong Activity juga dibungkus kartu yang sama.
- Keadaan kosong tab Threads (tidak ada thread memegang memori) dibungkus kartu di titik rendernya di `app.tsx`, mengikuti pola empty state Services yang sudah memakai Card sejak Phase 2.
- Pemberitahuan relief read-only untuk mesin remote di `app.tsx` ikut dibungkus `Card`, menyamakan bahasa visualnya dengan pemberitahuan read-only Services. Switcher mesin, tab bar, badge, dan pining PressureBand tidak disentuh.

### Services (`components/services-panel.tsx`)

Penyelesaian tab Services, dirinci di bagian khusus di bawah. Permukaan yang sudah jadi di Phase 2 (form tambah dalam Card, kartu monitor, pill status, strip 24j, konfirmasi hapus dua langkah) dipertahankan; yang berubah adalah tambahan edit, range status, dan strip 90d, plus pelabelan mikro "24h"/"90d" pada kedua strip agar sejajar.

## Penggunaan shadcn per primitif

- `Card`: ringkasan plan dan grup risiko dan hasil di Relief; semua section Settings; daftar ConsumerList; ActivityLog dan empty state Threads dan notice relief remote di `app.tsx`; (sudah ada sejak Phase 2) form tambah, kartu monitor, empty state, dan notice remote di Services; HomepageMemory tidak diubah.
- `Button`: tombol relief tidak berubah; grup auto-relieve di Settings kini memakai `Button` (secondary/ghost, sm, aria-pressed); di Services tombol Edit baru memakai `Button` outline sm, dan tombol Save/Cancel pada form edit memakai `Button` default/ghost sm. Pause/Resume, Delete, Confirm delete, Cancel delete, dan Add monitor memakai varian Phase 2 apa adanya.
- `Input`: field expected min/max baru di form tambah dan di form edit; field timeout di form edit; semua field lama tetap.
- `Checkbox`: tidak berubah (baris kandidat relief dan toggle settings).
- `Icon`: tidak ada ikon baru; ikon status monitor memakai pemetaan Phase 2.

## Catatan implementasi Services

### Edit monitor

- Tiap kartu monitor mendapat tombol Edit (`Button` outline sm, `aria-label` "Edit <nama monitor>", `aria-pressed` mengikuti keadaan edit). Saat form edit terbuka, tombol Pause dan Delete pada kartu itu disembunyikan agar tidak ada dua alur aksi yang terbuka bersamaan; tombol Edit tetap tampil sebagai toggle penutup.
- Form edit tampil inline di dalam kartu, di bawah baris meta, dibatasi garis atas. Field: nama, URL, interval detik, expected min, expected max, dan timeout detik. Field timeout disertakan karena memang ada di tipe `Monitor` contract (`timeoutSec`); nilai awalnya diambil dari monitor yang sedang diedit.
- Komponen form edit (`MonitorEditForm`) hanya ter-render saat mode edit aktif, sehingga state draftnya selalu terpasang segar dari nilai monitor setiap kali form dibuka. Tidak perlu effect sinkronisasi, dan kegagalan simpan tidak menghapus draft karena komponen yang sama tetap terpasang.
- Save memanggil RPC `monitorsUpsert` yang sudah ada dengan `id` monitor dan semua field, lalu me-refresh daftar dan keluar dari mode edit. Cancel keluar tanpa perubahan apa pun. Error validasi dari RPC (misalnya range terbalik yang ditolak zod, atau URL tidak valid) ditampilkan sebagai teks error dalam form edit, mengikuti pola form tambah. Angka tidak valid (NaN) ditangkap di form sebelum RPC dan ditampilkan dengan pesan yang sama gayanya.
- Menghapus monitor yang sedang diedit membersihkan keadaan editnya. Membuka edit pada monitor lain otomatis menutup edit sebelumnya (satu `editingId` untuk semua kartu).

### Range status ekspektasi di form tambah

- Form "Add monitor" mendapat dua `Input` kecil baru: expected min (default 200) dan expected max (default 399), masing-masing dengan label terasosiasi `htmlFor`, mengikuti pola label form yang sudah ada. Nilainya di-parse sebagai angka dan diteruskan ke `monitorsUpsert` sebagai `expectedMin`/`expectedMax`. Teks bantuan di bawah form diperbarui dari klaim tetap "200 to 399" menjadi mengikuti range yang diisi pengguna.
- Baris meta tiap kartu monitor kini juga menampilkan range status monitor itu ("status 200-399") dalam angka tabular, supaya range yang berlaku terlihat tanpa membuka form edit.

### Strip 90 hari dan penanganan defensif `strip90`

- Di bawah strip 24j yang lama ada strip kedua yang lebih tipis (tinggi `h-2` lawan `h-4` pada strip 24j), berlabel mikro "90d", dengan segmen flex berwarna yang sama persis (hijau `bg-success` untuk ok, `bg-destructive` untuk gagal, muted transparan untuk kosong), `role="img"` dengan aria-label ringkasan (jumlah hari ok, gagal, dan tanpa probe), dan `title` per segmen berisi tanggal plus keadaan hari itu. Strip 24j mendapat label "24h" dengan lebar label yang sama agar kedua strip sejajar.
- Penanganan payload bersifat defensif seperti diminta kickoff: panel memakai tipe lokal `MonitorView = MonitorWithUptime & { strip90?: MonitorStripPoint[] }` di dalam `services-panel.tsx`, dan strip 90d hanya ter-render bila `strip90` ada dan panjangnya lebih dari nol (`view.strip90 !== undefined && view.strip90.length > 0`, akses opsional). Dengan begitu kode ini typecheck dan berjalan terhadap payload lama (tanpa strip90: strip tidak tampil) maupun payload baru, tanpa menyentuh `lib/contract.ts` dari slice ini.
- Catatan waktu pengerjaan: saat slice ini dimulai, contract belum memuat `strip90`. Pada saat verifikasi, backend worker paralel sudah mendaratkan field itu sebagai opsional di contract (`strip90: z.array(monitorStripPointSchema).optional()`), dan typecheck tetap hijau dengan tipe lokal di atas, karena interseksi opsional dengan field yang kini sudah ada tetap kompatibel. Tipe lokal dipertahankan sebagai lapis defensif terhadap payload lama.

### Yang dipertahankan persis di Services

- Perilaku pause/resume dan hapus dua langkah (Confirm delete destructive plus Cancel menggantikan tombol Delete) tidak berubah; selama konfirmasi hapus tampil, tombol Edit dan Pause disembunyikan agar baris aksi tidak penuh, dan tombol Cancel pada konfirmasi tetap membatalkan seperti semula.
- Polling 30 detik saat tab terlihat dan refresh lewat realtime channel `pressure` tidak berubah. Keadaan read-only untuk mesin remote tidak berubah.

## Verifikasi (output nyata)

### Typecheck

Perintah `npm run typecheck`: exit 0, tanpa output error. (Satu kegagalan awal selama pengerjaan: atribut `title` pada `Button` tidak diizinkan tipe shadcn plugin ini, diperbaiki dengan memakai `aria-label` berisi hint; sesudah perbaikan typecheck hijau.)

### Test

Perintah `npm test`: hijau penuh.

```
tests 96
pass 96
fail 0
```

Rincian jujur: baseline yang diminta kickoff adalah 89 test existing. Pada saat verifikasi, totalnya 96 karena test milik backend worker paralel (termasuk test strip90 dan suite phase3) sudah mendarat di checkout yang sama selama slice ini berjalan. Slice frontend ini tidak menambah maupun mengubah test mana pun, dan tidak ada test yang gagal.

### Grep elemen native

Perintah grep atas file yang diubah (`<(button|input|select|textarea)`) menghasilkan hanya elemen native yang sudah ada sebelum slice ini dan memang dipertahankan: `textarea` multiline pada TextField settings, `select` proyek eskalasi di settings, `select` machine switcher dan tombol tab serta tombol tautan GuardBanner di `app.tsx`. File relief-panel.tsx, consumers.tsx, dan services-panel.tsx bebas elemen native tersebut. Tidak ada tombol, input, atau select buatan tangan baru; jumlahnya justru berkurang karena tombol pilihan auto-relieve di Settings kini memakai shadcn `Button`.

### Yang tidak dijalankan

Sesuai aturan slice: tidak ada `bb plugin build` (parent yang membangun sekali setelah kedua worker selesai), tidak ada build Go, tidak ada commit, tidak ada plugin reload. `components/meter.tsx` dan `components/dashboard.tsx` tidak disentuh karena penyesuaian visual di sana tidak diperlukan untuk konsistensi permukaan yang tersisa.

## Batas yang disengaja

- Strip 90d hanya muncul bila payload membawa `strip90` (backend worker). Terhadap payload lama panel tetap berfungsi penuh tanpa strip itu; tidak ada pengambilan data tambahan dari frontend.
- Validasi range status (batas 100 sampai 599, min tidak melebihi max) tetap milik boundary zod di RPC dan store. Frontend hanya menangkap angka yang tidak ter-parse sebagai angka, lalu menampilkan pesan error RPC apa adanya, mengikuti pola form Phase 2.
- Elemen native yang tersisa (select mesin, select proyek, textarea settings, tombol tab dan GuardBanner) adalah elemen lama yang dipertahankan sesuai aturan slice; tidak ada yang baru selain itu.
- Tanda em dash yang sudah ada sebelumnya di komentar dan string lama beberapa file tidak disapu dalam slice ini karena di luar cakupan visual; tidak ada em dash baru yang diperkenalkan, dan satu em dash pada teks hasil relief diganti titik tengah.
- HomepageMemory, PressureBand, HistoryChart, dan Dashboard tidak diubah; kartu ConsumerList kini juga tampil di tab Overview sebagai efek samping memakai komponen bersama, yang konsisten dengan bahasa kartu Overview.

## Prinsip poteto-mode yang dibaca dan mengubah pilihan konkret

File daun yang benar benar dibaca sesi ini:

- `/home/todayz/.agents/skills/poteto-mode/worker.md`
- `/home/todayz/.agents/skills/poteto-mode/SKILL.md`
- `/home/todayz/.agents/skills/principle-laziness-protocol/SKILL.md`
- `/home/todayz/.agents/skills/principle-minimize-reader-load/SKILL.md`
- `/home/todayz/.agents/skills/principle-prove-it-works/SKILL.md`

Pilihan konkret yang berubah karenanya:

- Laziness Protocol: Section Settings, grup risiko Relief, dan panel hasil relief tidak dibuat ulang; ketiganya cukup diganti permukaan manualnya dengan primitif `Card` yang sudah ada. Strip 90d tidak menambah pengambilan data baru, hanya membaca field aditif pada payload yang sudah diminta panel. Meter dan Dashboard tidak disentuh sama sekali karena tidak ada kebutuhan visual yang menuntutnya.
- Minimize Reader Load: form edit diekstrak sebagai komponen yang hanya terpasang saat mode edit aktif, sehingga aturan "draft selalu mulai dari nilai monitor" terbaca dari siklus hidup komponennya, tanpa effect sinkronisasi dan tanpa state tersembunyi di kartu. Tipe `MonitorView` lokal menamai satu-satunya ketidakpastian bentuk payload di satu tempat di batas panel, bukan berserakan sebagai pemeriksaan opsional di banyak titik.
- Prove It Works: verifikasi akhir menjalankan typecheck sampai exit 0 (bukan hanya "terkompilasi" dari satu percobaan), menjalankan seluruh suite test dan mencatat angka nyatanya termasuk menjelaskan selisih 89 menjadi 96, dan menjalankan grep native pada file yang diubah untuk membuktikan klaim "tanpa elemen buatan tangan baru" dari isi file, bukan dari ingatan.
