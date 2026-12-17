# Laporan Heatmap Node dan Renderer Ballast

Tujuan: menambah node kind `heatmap` ke spesifikasi generative UI Ballast dan renderer-nya (grid aktivitas/uptime gaya kalender), sesuai bentuk yang disepakati parent, plus test schema. Perubahan builder tidak termasuk dalam irisan ini.

## Bentuk node yang diimplementasikan

Persis seperti kesepakatan parent:

```ts
{ kind: "heatmap", label: string, weeks: Array<Array<0 | 1 | 2 | null>>, ariaLabel?: string }
```

- `weeks` adalah array kolom minggu. Setiap minggu berisi tepat 7 sel (Senin sampai Minggu).
- Encoding sel: `0` atau `null` berarti tidak ada data, `1` berarti ok, `2` berarti failed.
- Di `lib/ui-spec.ts`, tipe ini ditambah ke union `UiNode` sebagai leaf, sejajar dengan node `strip`.
- Konstanta baru `SPEC_MAX_HEATMAP_WEEKS = 53` diekspor dari `lib/ui-spec.ts` agar builder dan test memakai satu sumber batas yang sama.

## Batas schema

Schema `heatmapNodeSchema` di `lib/ui-spec.ts`, memakai `.strict()` seperti node tetangganya:

- `kind`: literal `"heatmap"`.
- `label`: `shortText` (string maks 200 karakter), mengikuti node lain.
- `weeks`: array maks 53 (`SPEC_MAX_HEATMAP_WEEKS`) dari array yang panjangnya tepat 7 (`.length(7)`), dengan sel berupa union `literal 0 | literal 1 | literal 2 | null`.
- `ariaLabel`: string opsional maks 500 karakter (mengikuti batas `ariaLabel` di node `strip`).
- Field tak dikenal ditolak karena `.strict()` (terkunci lewat test).
- Schema bersifat aditif murni: satu anggota baru di `z.discriminatedUnion("kind", ...)`, node lama tidak berubah.
- `countNodes`, `specDepth`, dan `validateSpecDepth` tidak perlu diubah: `childNodes` hanya merekursi `card`/`row`/`stack`, jadi heatmap sebagai leaf otomatis terhitung sebagai satu node. Ini dibuktikan lewat test, bukan diasumsikan.

## Perilaku renderer

Di `components/genui-renderer.tsx`:

- `HeatmapView` menerjemahkan node menjadi grid CSS: `grid grid-flow-col` dengan `gridTemplateColumns: repeat(${Math.max(1, weeks.length)}, minmax(0, 1fr))` dan `gridTemplateRows: repeat(7, minmax(0, 1fr))` lewat inline style, sehingga sel mengisi kolom demi kolom per minggu. Gap `gap-0.5` (2px). Setiap sel memakai `aspect-square w-full rounded-[2px]`.
- Warna sel lewat satu helper `heatmapCellClass`, memakai kelas tema yang sudah ada: `1` memakai `toneFill.good` (`bg-success`), `2` memakai `toneFill.critical` (`bg-destructive`), dan `0`/`null` memakai `toneTrack.neutral` (`bg-muted-foreground/15`). Tidak ada warna hex baru.
- Atribut `title` per sel memakai nama hari dari posisi sel plus indeks minggu dan kata status, misalnya `Mon wk 3: ok`, `Tue wk 1: no data`, `Wed wk 2: failed`.
- Label node ditampilkan sebagai teks kecil uppercase di atas grid, mengikuti gaya label `sparkline` dan `gauge` yang sudah ada.
- Aksesibilitas container: `role="img"` dengan `aria-label` dari `node.ariaLabel` bila tersedia, atau ringkasan hasil hitung di view bila tidak: formatnya `<label>: <n> ok days, <n> failed days, <n> no-data days`. Hitungan ok/failed/no-data dihitung dari seluruh sel di view.
- Legenda selalu dirender di bawah grid sebagai row HTML kecil berisi tiga item "No data", "Ok", "Failed" dengan swatch `size-2 rounded-[2px]` yang memakai helper warna yang sama dengan sel, jadi legenda dan grid tidak bisa berbeda makna.
- `heatmap` ditambahkan ke `GROW_KINDS` (di dalam row, heatmap ikut melebar) dan ke switch `renderNode` sebagai `case "heatmap"`.
- Semua string dirender sebagai teks React biasa. Tidak ada `dangerouslySetInnerHTML` dan tidak ada dependensi baru.

## File yang diubah

Hanya tiga file milik irisan ini, sesuai instruksi parent:

1. `lib/ui-spec.ts`: tipe union `UiNode`, konstanta `SPEC_MAX_HEATMAP_WEEKS`, dan `heatmapNodeSchema` yang didaftarkan di union schema.
2. `components/genui-renderer.tsx`: import `toneTrack`, `HeatmapView` plus helper `heatmapCellClass`, pendaftaran di `GROW_KINDS`, dan `case "heatmap"` di `renderNode`.
3. `test/ui-heatmap-schema.test.mjs` (baru): 7 test schema dan akuntansi pohon.

Catatan untuk integrator: saat laporan ini ditulis, `git status` juga menunjukkan perubahan pada `lib/ui-builder.ts` dan `test/ui-spec.test.mjs`. Itu pekerjaan worker paralel, bukan dari irisan ini, dan tidak disentuh sama sekali di sini.

## Output test dan typecheck sebenarnya

`npm test` dijalankan di `/home/todayz/dev/bb-plugin-ballast`. Ringkasan akhir:

```text
ℹ tests 145
ℹ suites 0
ℹ pass 145
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 895.679419
```

Ketujuh test heatmap baru muncul lolos satu per satu dalam output:

```text
✔ heatmap: a valid node with null and 0 cells parses and round-trips
✔ heatmap: weeks longer or shorter than 7 cells are rejected
✔ heatmap: more than 53 weeks are rejected, exactly 53 are accepted
✔ heatmap: cell values outside 0|1|2|null are rejected
✔ heatmap: unknown fields are rejected (strict node)
✔ heatmap: countNodes counts a heatmap leaf as one node
✔ heatmap: validateSpecDepth accepts a card>heatmap tree
```

Total 145 mencakup test yang sudah ada pada saat run berjalan (termasuk perubahan worker paralel yang sudah masuk ke working tree) ditambah 7 test baru irisan ini. Tidak ada test lama yang merah.

`npm run typecheck` dijalankan dua kali: sekali lewat pipe untuk melihat output, lalu sekali tanpa pipe agar exit code terbaca apa adanya. Hasil run tanpa pipe:

```text
> bb-plugin-ballast@0.1.4 typecheck
> tsc --noEmit -p tsconfig.json

EXIT:0
```

`bb plugin build` tidak dijalankan, sesuai instruksi (parent yang build dan reload). Tidak ada commit yang dibuat.

## Batasan yang disengaja

- Label bulan di atas grid tidak dibuat. Ini penyempurnaan tahap lanjut; untuk sekarang atribut `title` per sel cukup memberi konteks posisi.
- Tooltip per sel tidak memakai tanggal kalender, hanya hari dalam minggu dan indeks minggu dari posisi sel. Alasannya bentuk spec yang disepakati memang tidak membawa tanggal, jadi tanggal tidak bisa direkonstruksi dengan jujur dari posisi saja.
- `weeks` kosong lolos schema (tidak ada minimum), dan renderer tetap aman: `gridTemplateColumns` dijaga dengan `Math.max(1, weeks.length)` sehingga tidak menghasilkan `repeat(0, ...)` yang tidak valid, lalu legenda tetap tampil.
- Perubahan builder (cara server membangun node ini dari data monitor) berada di luar irisan ini dan sedang dikerjakan worker paralel dengan bentuk node yang sama persis.

## Prinsip yang dibaca dan mengubah pilihan konkret

- `worker.md` di `/home/todayz/.agents/skills/poteto-mode/`: bar di kickoff adalah seluruh bar. Pilihan konkretnya: lingkup dikunci ke tiga file yang disebut parent, tanpa label bulan, tanpa perubahan builder, tanpa gerbang tambahan di atas yang diminta.
- `worker.md` yang sama: buat pilihan yang bisa dibalik, lalu katakan apa yang dipilih dan mengapa. Pilihan konkretnya: batas `ariaLabel` 500 karakter mengikuti node `strip`, legenda selalu dirender (tiga item kecil, bukan kondisional), dan fallback aria memakai ringkasan hitungan. Ketiganya dicatat di laporan ini.
- Prinsip Laziness Protocol (`principle-laziness-protocol`): perubahan terkecil yang menyelesaikan masalah dan satu sumber kebenaran per keputusan. Pilihan konkretnya: `countNodes`/`childNodes` tidak disentuh karena sudah generik untuk leaf, dan keputusan warna sel dikonsolidasikan di satu helper `heatmapCellClass` yang dipakai grid dan legenda sekaligus.
- Prinsip Prove It Works (`principle-prove-it-works`): verifikasi pada artefak nyata dan baca exit code asli, bukan proxy. Pilihan konkretnya: typecheck dijalankan ulang tanpa pipe setelah run pertama yang lewat `tail`, dan diff akhir diperiksa lewat `git diff` untuk memastikan hanya file irisan ini yang berubah dari sisi saya.
