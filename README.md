# Creative Ops Trilogy

Aplikasi web untuk workflow tim creative: ticket, board 8 tahap, upload file, SLA otomatis, notifikasi, Weekly AD, dan Monthly CD. Dibuat dengan Next.js dan berjalan di Cloudflare Workers: database di D1, file di R2.

## Yang sudah dipasang

| Aturan | Isi |
|---|---|
| Tahap 1 (Request) | Dipegang CD dan requester divisi ticket itu (Brand, Sales, Digital Marketing). Mereka yang meneruskan ticket ke Alignment. |
| Tahap 2 (Alignment) | Dipegang CD dan Brand. |
| Tahap 3 (Creative Brief) | Dipegang CD dan AD. Bisa diteruskan ke Production Setup atau dibalikkan ke Alignment. |
| Mengembalikan ke requester | Dari tahap 1–3, oleh pemegang tahap itu selain requester. Permintaan urgent tetap diputuskan CD. |
| Tahap 4 (Production Setup) | Teritori AD. AD memilih PIC, production type, dan jumlah. |
| Tahap 5 (Production) | PIC hanya melihat ticket miliknya. Upload preview, lalu submit ke QC. |
| Tahap 6 (QC & Revision) | Dipegang AD + CD. Salah satunya memutuskan lolos atau revisi. Empat jenis revisi: Brand issue, Creative issue, Brand alignment issue, Technical issue. |
| Tahap 7 (Final Approval) | CD dan Brand dua-duanya harus approve, urutan bebas. Ticket lanjut otomatis setelah file FA di-upload. |
| Tahap 8 (Output & Publish) | Brand mengisi jadwal publish dan menandai selesai. |
| Yang boleh bikin ticket | Requester Brand, Sales, Digital Marketing, dan CD. |
| Batas request | Kamis 15.00. Setelah itu masuk siklus minggu depan, atau diajukan urgent dan diputuskan CD. |
| SLA | Alignment Jumat 11.00, Creative Brief Jumat 16.00, Production Setup Jumat 17.00, QC 2 jam kerja, Final Approval 1 hari kerja. Produksi dihitung dari estimasi production type ditambah antrean PIC. |
| Jam kerja | Senin–Jumat 10.00–19.00, zona waktu Asia/Jakarta. |
| Ideal jam | 8 jam × 90% per orang per hari kerja. |
| Dashboard dan report | Hanya untuk Admin, CD, AD, dan Viewer. |
| Drag & drop di Board | Kartu bisa diseret ke tahap berikutnya atau ke lajur PIC. Aturannya sama dengan tombol di halaman ticket: tahap tidak bisa dilompati, dan tiap tahap hanya bisa dipindah pemegangnya. Mengembalikan ke requester, revisi, dan approval tetap lewat halaman ticket karena butuh isian. |
| Chat di ticket | Tiap ticket punya chat sendiri. Pesan baru muncul otomatis tanpa reload (dicek tiap 8 detik). Notifikasi dikirim ke pemegang tahap, requester, PIC, dan siapa pun yang pernah ikut chat, maksimal satu notifikasi belum dibaca per ticket supaya tidak banjir. Pesan bisa dibalas (reply) dengan kutipan pesan aslinya. BOD (Viewer) bisa ikut chat saat ticket di tahap Request, Alignment, QC & Revision, dan Final Approval; di tahap lain hanya membaca. |
| Histori | 257 ticket dari TRACKER_CREATIVE_2026 diimpor otomatis saat pertama kali jalan. |

Semua angka aturan di atas ada di `src/lib/config.ts`. Ubah di sana, lalu build ulang.

## Menjalankan di komputer sendiri

Butuh Node.js 22 atau lebih baru.

```bash
npm install
npm run preview
```

Perintah itu membangun aplikasi lalu menjalankannya di emulator Cloudflare lokal (D1 dan R2 versi lokal, tersimpan di folder `.wrangler`). Alamatnya tampil di terminal. Untuk mode pengembangan pakai `npm run dev`.

## Deploy ke Cloudflare

Alamat produksi: https://creative-ops.dashboard-b2b.workers.dev

Semua resource bernama `creative-ops`, terpisah dari project lain di akun yang sama.

1. Di dashboard Cloudflare buat database D1 bernama `creative-ops`, lalu salin Database ID-nya ke `database_id` di `wrangler.jsonc`.
2. Buat bucket R2 bernama `creative-ops-files`.
3. Workers & Pages → Create → Import a repository, pilih repo ini. Build command: `npx opennextjs-cloudflare build`. Deploy command: `npx wrangler deploy`.
4. Di Settings → Variables and Secrets isi `APP_URL`, lalu kalau perlu `LOGIN_REQUIRED=true`, `INITIAL_PASSWORD`, dan `VAPID_SUBJECT`.

Tabel dan data awal dibuat otomatis saat aplikasi pertama kali dibuka. Setelah itu tiap push ke branch yang dihubungkan akan deploy otomatis.

Batasan Cloudflare yang perlu diketahui:

- Upload maksimal 95 MB per file (batas body request Cloudflare 100 MB). File yang lebih besar ditaruh sebagai link.
- Free plan: 100.000 request per hari dan CPU 10 ms per request. Kalau terlewati, Cloudflare menolak request sampai hari berganti, atau perlu Workers Paid.
- Reminder terjadwal dijalankan Cron Trigger tiap 5 menit, jadi bisa telat sampai 5 menit.

## Mode tanpa login (sementara)

Saat ini login dimatikan. Saat pertama membuka aplikasi, pilih akun dulu (tanpa password). Pindah ke akun lain lewat tombol **Ganti akun**. Untuk menyalakan login lagi, isi variabel `LOGIN_REQUIRED=true` di Cloudflare lalu deploy ulang. Selama login mati, siapa pun yang punya alamatnya bisa masuk sebagai akun mana saja.

## Akun awal

Dibuat otomatis saat database masih kosong. Password awal semuanya `trilogy-2026`, kecuali variabel `INITIAL_PASSWORD` diisi sebelum aplikasi pertama kali dibuka. Tiap akun wajib ganti password saat login pertama.

| Username | Peran |
|---|---|
| `admin` | Admin |
| `dewa` | Creative Director |
| `david` | Art Director (juga bisa jadi PIC) |
| `ilham`, `ryan`, `riziq` | Tim Produksi |
| `brand`, `sales`, `digital` | Requester per divisi (contoh, ganti dengan nama asli) |
| `bod` | Viewer, hanya lihat |

Tambah, ubah, nonaktifkan akun, dan reset password dari menu Admin. Requester dari divisi Brand otomatis menjadi pemberi approval Brand di tahap 7.

## Tempat data disimpan

- **D1 `creative-ops`**: semua ticket, akun, chat, notifikasi, dan pengaturan.
- **R2 `creative-ops-files`**: file ticket, dengan susunan `2026/00258-judul-ticket/1-referensi/`, `2-preview/`, dan `3-final-artwork/`. Jangan mengganti nama atau memindahkan file di bucket, karena database menyimpan jalurnya.

## Push notif

Tiap orang menyalakannya sendiri di menu Akun & push notif, di tiap perangkat yang dipakai.

- Android dan laptop: buka web-nya, lalu klik tombol nyalakan.
- iPhone: buka di Safari, pilih Share lalu Add to Home Screen, buka dari ikonnya, baru nyalakan. Butuh iOS 16.4 atau lebih baru.

Notifikasi yang sama selalu masuk ke menu Notifikasi di dalam aplikasi, jadi tetap terbaca walau push tidak dinyalakan.

## Backup

D1 punya Time Travel: database bisa dikembalikan ke titik waktu mana pun dalam 7 hari terakhir (30 hari di paket berbayar) dengan `npx wrangler d1 time-travel restore creative-ops --timestamp=<waktu>`. File di R2 tidak ikut; hapus file dari aplikasi bersifat permanen.

## Yang belum dites

Dites lewat browser otomatis di emulator Cloudflare lokal: seluruh alur ticket dari request sampai published dengan semua peran, upload dan unduh file, chat, reminder terjadwal, dan report. Yang belum:

- Deploy ke akun Cloudflare sungguhan, termasuk apakah muat di batas free plan.
- Pengiriman push notif ke perangkat nyata.
- Login dengan password (`LOGIN_REQUIRED=true`) di Cloudflare; pengecekan password cukup berat untuk batas CPU free plan.
- Upload file mendekati 95 MB.

## Struktur kode

| Lokasi | Isi |
|---|---|
| `src/lib/config.ts` | Semua aturan: tahap, SLA, jam kerja, jenis revisi, peran |
| `src/lib/tickets.ts` | Hak akses dan perpindahan tahap |
| `src/lib/scheduler.ts` | Reminder terjadwal (dipanggil Cron Trigger lewat `worker.ts` dan `/api/cron`) |
| `src/lib/reports.ts` | Hitungan Dashboard, Weekly AD, Monthly CD |
| `src/lib/db.ts` | Akses D1 dan R2, skema database, dan data awal |
| `wrangler.jsonc` | Konfigurasi Cloudflare: nama worker, D1, R2, cron |
| `src/app/(app)/` | Halaman-halaman aplikasi |
| `src/app/api/` | Upload dan unduh file, notifikasi, push |
| `seed/tracker-2026.json` | Histori dari tracker lama |
