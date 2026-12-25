# KinoSave

> **Fast, simple media downloads for YouTube, TikTok, Instagram, and Facebook.**
>
> Convert a YouTube, TikTok, Instagram, or Facebook link into a compatible MP4 video or MP3 audio file,
> with the original YouTube title preserved as the filename.

![KinoSave](https://img.shields.io/badge/KinoSave-YouTube%20Downloader-c1ff24?style=for-the-badge)
![React](https://img.shields.io/badge/React-19-61dafb?style=flat-square)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178c6?style=flat-square)
![Vite](https://img.shields.io/badge/Vite-7-646cff?style=flat-square)

Website: **https://kinosave.han06.web.id** — gratis, tanpa akun, tanpa biaya bulanan.

Bot Telegram: **@KinosaveDownload_bot** (VPS) — menu bubble, pilih resolusi lalu FPS, auto-detect platform (YouTube/Instagram/TikTok/Facebook).

Dokumen terkait: [PRD.md](./PRD.md) (requirement & runbook) ·
[BACKEND_GUIDE.md](./BACKEND_GUIDE.md) (detail backend) ·
[PROJECT_ANALYSIS.md](./PROJECT_ANALYSIS.md) (analisis awal)

## Features

- MP4 video downloads with selectable resolutions: 360p, 480p, 720p, 1080p, 1440p, and 2160p when available.
- MP3 audio extraction.
- H.264/AAC MP4 output for broad desktop compatibility.
- Original YouTube title used for the downloaded filename.
- Automatic filename sanitization for Windows.
- Resolution and FPS discovery before downloading.
- Async download jobs: the request returns a job id immediately and the UI polls for status, so long videos are not cut off.
- Loading progress, clear errors, and an optional debug log.
- URL validation for YouTube, TikTok, Instagram, and Facebook plus protected downloader API.
- Web UI accepts YouTube, TikTok, Instagram, and Facebook links (including `fb.watch`); `/api/info` gives real metadata when available, with default quality options as fallback.
- Windows desktop launcher that starts the downloader and tunnel automatically while the app is open.

## Architecture

```text
Browser
  -> Vercel React app + thin API adapter
  -> Cloudflare Tunnel
  -> Windows downloader (yt-dlp + ffmpeg)
  -> YouTube

desktop/ (Electron launcher)
  -> spawns the Windows downloader on 127.0.0.1:9001
  -> spawns the Cloudflare Tunnel
  -> stops both when the window closes
```

Vercel handles the UI and request validation. The Windows service performs the
actual media download and conversion because Vercel Functions are not suitable
for running `yt-dlp` and `ffmpeg` or storing large media files.

## Cara menjalankan (ringkas)

Cara utama untuk pengguna akhir — install sekali, lalu klik shortcut:

1. Jalankan `desktop/dist/KinoSave Setup 0.1.0.exe` (atau build sendiri dengan `cd desktop; npm run dist`).
2. Buka **KinoSave** dari Windows Search / Start menu.
3. Jendela terbuka → provider (port 9001) dan Cloudflare Tunnel start otomatis.
4. Tutup jendela → keduanya ikut mati (website akan balas 502/530 saat app tertutup).

Provider hanya boleh punya satu pemilik. Launcher memakai single-instance lock,
sehingga klik kedua pada shortcut hanya memunculkan jendela yang sudah ada.
Service Windows `Cloudflared` harus dibiarkan **Stopped/Manual**.

Untuk development:

```powershell
npm install
npm run dev:all          # Vite + downloader lokal
```

## Requirements

- Node.js 20+ (untuk development)
- `yt-dlp`
- `ffmpeg`
- `cloudflared`
- A configured Cloudflare Named Tunnel pointing to `http://127.0.0.1:9001`

On Windows, the media tools can be installed with Chocolatey:

```powershell
choco install yt-dlp ffmpeg -y
```

## One-command server startup

After the Cloudflare Named Tunnel and local key have been configured, run this
from the project root:

```powershell
npm run start:server
```

To make the launcher available from any folder on Windows, run this once from
the project root:

```powershell
npm link
```

After that, start the downloader and tunnel from anywhere with:

```powershell
kinosave start
```

The global command only launches the local downloader and tunnel. The project
folder, API key, tunnel credentials, `yt-dlp`, and `ffmpeg` must still exist on
the same computer.

This opens two PowerShell windows:

1. the `yt-dlp + ffmpeg` downloader on port 9001;
2. the Cloudflare Named Tunnel for `api-kinosave.han06.web.id`.

The script expects these local files, which are intentionally outside Git:

```text
%TEMP%\kinosave-provider-key.txt
%TEMP%\kinosave-tunnel.yml
```

To start only the Vite frontend during development:

```powershell
npm run dev
```

To start Vite and the local downloader together:

```powershell
npm run dev:all
```

## Aplikasi desktop (Electron)

Launcher desktop yang menjalankan downloader lokal dan Cloudflare Tunnel hanya
selama aplikasi terbuka. Tutup aplikasi, server ikut mati.

Hanya satu instance yang boleh jalan: klik kedua kali shortcut hanya
meminculkan jendela yang sudah ada, bukan membuka instance baru yang bentrok
di port 9001.

```powershell
cd desktop
npm install
npm start
```

Isi aplikasi:

- Server downloader (`deploy/ytdlp/server.mjs`) dijalankan sebagai child process.
- Cloudflare Tunnel dijalankan sebagai child process.
- Status server dan tunnel, log, tombol Mulai/Jeda, dan tautan website.
- Deteksi port 9001 yang sudah dipakai, dengan pesan error yang jelas.

Konfigurasi bersama ada di `kinosave.config.json` (dipakai juga oleh
`scripts/start-server.ps1`): id tunnel, hostname, port service, dan URL website.

Kebutuhan lokal: `yt-dlp`, `ffmpeg`, dan `cloudflared` harus ada di PATH, dan
kredensial tunnel harus ada di `~/.cloudflared/<tunnelId>.json`.

API key dibaca berurutan dari `KINOSAVE_API_KEY`, file
`%APPDATA%\KinoSave\provider-key.txt`, `%TEMP%\kinosave-provider-key.txt`, lalu
`MEDIA_PROVIDER_API_KEY` di file yang terdaftar di `apiKeyEnvFiles` pada
`kinosave.config.json` (default: `.env.production.local` dan `.env.local` di
folder proyek).

Rotasi kunci: `kinosave.config.json` punya `apiKeyHashes`, daftar SHA-256 kunci
yang tetap diterima, supaya kunci lama di Vercel tidak perlu langsung diganti.
Log provider ditulis ke `logs/server.log` (mode dev) atau
`%APPDATA%\KinoSave\logs\server.log` (mode installed). File hasil download
disimpan di `%APPDATA%\KinoSave\downloads`.

Untuk membuat installer Windows:

```powershell
cd desktop
npm run dist
```

Hasil installer ada di `desktop/dist`. Installer (`KinoSave Setup 0.1.0.exe`)
membuat shortcut Start menu dan Desktop, jadi aplikasi bisa dibuka dari
Windows Search. Bawaan mode installed:

- `kinosave.config.json` dan `deploy/ytdlp/server.mjs` dibundel ke
  `resources/app` di dalam app.
- Folder kerja (logs, downloads) dipindah ke `%APPDATA%\KinoSave`.
- Tidak ada API key di dalam installer; kunci dibaca dari file proyek yang
  terdaftar di `apiKeyEnvFiles`.


## Alur download

Provider membalas `202` dengan `jobId` lalu memproses download di background.
Frontend polling `GET /api/status?job=<id>` sampai `done`, baru menampilkan
tautan file. Ini wajib karena Cloudflare memutus request origin yang lebih
dari 100 detik (HTTP 524).

Kontrak API singkat:

| Endpoint | Keterangan |
| --- | --- |
| `POST /api/info` | Metadata video (YouTube/TikTok/Instagram): judul, daftar resolusi, daftar fps |
| `POST /api/download` | Mulai job download, balas `202 { status, jobId, logs }` |
| `GET /api/status?job=<id>` | Status job: `processing` / `done` / `error` |
| `GET /files/<token>/<nama-file>` | Stream file media hasil download; token acak berlaku 1 jam |

## Production environment

Configure these Vercel environment variables:

```env
MEDIA_PROVIDER_URL=https://api-kinosave.han06.web.id/api/download
MEDIA_PROVIDER_API_KEY=<same key as LOCAL_DOWNLOAD_API_KEY>
# opsional:
# RATE_LIMIT_MAX=12
# RATE_LIMIT_WINDOW_MS=600000
# TURNSTILE_SECRET_KEY=<Cloudflare Turnstile secret>
# VITE_TURNSTILE_SITE_KEY=<Cloudflare Turnstile site key>
```

The downloader uses:

```env
PUBLIC_BASE_URL=https://api-kinosave.han06.web.id
LOCAL_DOWNLOAD_API_KEY=<secret key>
# opsional:
# MAX_CONCURRENT=2
# MAX_ACTIVE_PER_IP=2
# MAX_DURATION=1800
# MAX_FILE_BYTES=314572800
# RATE_LIMIT_MAX=12
# INFO_RATE_LIMIT_MAX=40
# INSTAGRAM_COOKIES_FILE=/root/.kinosave/instagram-cookies.txt
# TIKTOK_COOKIES_FILE=/root/.kinosave/tiktok-cookies.txt
# FACEBOOK_COOKIES_FILE=/root/.kinosave/facebook-cookies.txt
# STORAGE_GUARD_PCT=90
# STORAGE_LIMIT_GB=8
# BOT_HOURLY_LIMIT=10
```

Never commit API keys, cookies, or local environment files.

Deploy ke production = push ke branch `main` (Vercel auto-deploy dari repo
GitHub). Rotasi env var Vercel dilakukan manual lewat dashboard.

## Development commands

```powershell
npm install
npm run build
npm run lint
npm run preview
```

## File naming

The downloader obtains the title from `yt-dlp`, removes characters that are
invalid in Windows filenames, and returns names such as:

```text
My YouTube Video.mp4
My YouTube Video.mp3
```

Duplicate names receive a safe suffix such as `(2)`.

## Security and operations

- Keep the downloader API key private.
- Keep the Named Tunnel and downloader running for downloads to work.
- The provider accepts YouTube, TikTok, and Instagram URLs and requires `Authorization: Api-Key <key>`. `/api/info` only supports YouTube.
- Limit the service to content you are allowed to save.
- Downloaded files are temporary and are cleaned automatically after one hour.
- The downloader limits concurrent jobs and rejects URLs outside YouTube, TikTok, and Instagram.
- Never run two KinoSave instances on one machine: the second one would collide on port 9001.

See [BACKEND_GUIDE.md](./BACKEND_GUIDE.md) for backend deployment details and
troubleshooting.

## VPS & Bot Telegram (Altare)

Provider kini juga berjalan di VPS Altare agar website publik bisa download
tanpa app desktop. Kontrol service: `kinosave-ctl start|stop|restart|status`.

- Provider: `/opt/kinosave/deploy/ytdlp/server.mjs` (port 9001) via Cloudflare
  tunnel `kinosave-api` → `https://api-kinosave.han06.web.id`.
- Bot: `/opt/kinosave/bot/bot.mjs` (token khusus), monitor:
  `/opt/kinosave/bot/monitor.mjs`. Sumber ketiga file VPS ada di `deploy/vps/`.
- Anti-spam alert: error jaringan polling bot di-retry dengan backoff dan
diabaikan monitor; alert identik di-dedupe 30 menit. Sejak v1.4 monitor juga
mengabaikan noise `tunnel.log` (QUIC/UDP precheck) dan kegagalan yt-dlp per
request, menyimpan dedupe di `/run/kinosave/monitor-state.json`, dan alert
platform hanya setelah 2 kegagalan beruntun (dedupe 12 jam; cookies 24 jam).
- Cleanup harian otomatis tiap 24 jam lewat watchdog (`kinosave-ctl cleanup`
  untuk manual): hapus file `downloads/` > 1 jam, temp bot > 2 jam, temp
  kinosave/yt-dlp di `/tmp` dan `/var/tmp` > 2 jam, cache yt-dlp/pip, potong
  log > 2 MB. Log: `/var/log/kinosave/cleanup.log`. Sumber: `deploy/vps/cleanup.sh`.
- Aturan: jangan biarkan storage membengkak (kuota 15 GB), jangan ganggu
  bot shared `@Kinoel_bot`/Hermes, selalu update PRD & README. Temp yt-dlp
  wajib di `TMPDIR=/opt/kinosave/tmp` (bukan `/tmp` tmpfs 100 MB). Jangan
  blokir job/alert hanya dari sisa disk host bersama (bukan kuota VPS). Lock
  bot/monitor memakai abstract socket Linux, bukan file lock. Layanan VPS
  wajib satu instance per nama; `stop` wajib mematikan seluruh process group.

### Hardening v1.7.0 (monitor, kuota, antrean, PWA, batch, backup)

- **Cookies Facebook**: monitor memeriksa `FACEBOOK_COOKIES_FILE` tiap jam
  (ada `c_user` dan `xs`, umur file <= `COOKIE_MAX_AGE_DAYS`). Alert hanya
  bila env diisi dan file hilang/tidak lengkap/kedaluwarsa; dedupe 24 jam.
  File: `/root/.kinosave/facebook-cookies.txt` (`chmod 600`), tambah
  `FACEBOOK_COOKIES_FILE=...` di `kinosave.env`, lalu `kinosave-ctl restart`.
- **Pengaman kuota 8 GB**: `cleanup.sh` menghapus file tertua (LRU) bila data
  di atas 70% batas, monitor memberi alert di 75% dan 90% (dedupe 12 jam/6 jam),
  dan bot/provider menolak unduhan baru di atas `STORAGE_GUARD_PCT` (default 90%).
- **Antrean & batas per chat**: bot membatasi `BOT_HOURLY_LIMIT` (default 10)
  unduhan per jam per chat, menampilkan posisi antrean, dan tetap memproses
  satu job dalam satu waktu.
- **Status cek platform**: monitor menyimpan riwayat 24 jam di
  `/run/kinosave/health-history.json`; `/status` bot menampilkan status
  terakhir, waktu respons, dan persentase sukses 24 jam tiap platform.
- **Skor proksi**: proksi stabil selalu di depan; proksi publik diurutkan
  berdasarkan tingkat sukses dan waktu respons (in-memory) di bot dan provider.
- **PWA + share target**: `public/manifest.webmanifest`, `public/sw.js`, ikon
  192/512. Setelah dipasang di HP, link bisa dibagikan langsung ke KinoSave;
  parameter `?url=`/`text=` otomatis mengisi kolom input.
- **Batch link**: web dan bot menerima sampai 5 link sekaligus (dipisah spasi
  atau baris baru). Web memakai format/kualitas terpilih satu per satu; bot
  memakai video 720p 30fps atau audio 128 kbps dan mengirim tiap file terpisah.
- **Update yt-dlp mingguan**: `kinosave-ctl update-ytdlp` (otomatis 7 hari)
  mengunduh rilis resmi `yt-dlp_linux`, mengganti biner secara atomik, menguji
  `Ws_R9j2wfig` lewat `/api/info`, dan rollback otomatis bila uji gagal.
  Log: `/var/log/kinosave/ytdlp-update.log`; cadangan: `/opt/kinosave/backups/yt-dlp.prev`.
  Ada lock (`/dev/shm/kinosave-ytdlp-update.lock`) agar tidak ada dua update bersamaan.
- **Backup konfigurasi terenkripsi**: `kinosave-ctl backup` (otomatis 7 hari)
  menulis `kinosave-YYYYmmdd-HHMMSS.tar.gz.enc` (AES-256, PBKDF2) ke
  `/root/kinosave-backups/`, rotasi 7 file. Isi: `kinosave.env`, cookies,
  daftar proksi, skrip layanan, `server.mjs`, `bot.mjs`, `monitor.mjs`.
  Kunci: `/root/.kinosave/backup.key` (`chmod 600`) — **salin kunci ini ke
  tempat aman di luar VPS**; tanpa kunci backup tidak bisa dibuka.
  Restore: `openssl enc -d -aes-256-cbc -pbkdf2 -pass file:/root/.kinosave/backup.key -in /root/kinosave-backups/<file>.enc | tar xzf - -C /`
  lalu `kinosave-ctl restart`. Log: `/var/log/kinosave/backup.log`.
- **Tes**: 13 tes unit bot lulus (deteksi Facebook, extractLinks/batch,
  batas unduhan per chat, status cookies Facebook, riwayat cek kesehatan,
  proksi). `npm run build` lulus.

### Cookies YouTube (v1.2)

Jika provider mendapat error "Sign in to confirm you're not a bot":
1. Ekspor cookies YouTube (Netscape format) dari browser yang sudah login akun
   YouTube (file harus memuat `SID`, `__Secure-1PSID`, dan `LOGIN_INFO`; cookies
   tanpa itu tidak cukup).
2. Salin ke `/root/.kinosave/cookies.txt` di VPS.
3. Set env `COOKIES_FILE=/root/.kinosave/cookies.txt` (opsional, default sudah benar).
4. Restart provider: `kinosave-ctl restart`.

Catatan: provider dan bot menyalin file cookies ke file sementara untuk tiap
request/job ke yt-dlp. Jadi yt-dlp tidak menimpa atau memotong
`/root/.kinosave/cookies.txt` (misalnya menghapus `SID`/`__Secure-1PSID`/
`LOGIN_INFO`), beberapa unduhan bisa berjalan bersamaan, dan file utama tidak
boleh diberikan langsung ke yt-dlp (sejak v1.4.3 bot ikut menyalin).

### Unduhan HD tanpa transcode ulang (v1.4.2)

Provider memprioritaskan format H.264/AAC (mp4) pada resolusi dan fps yang
diminta (`--format-sort res,fps,vcodec:h264,acodec:m4a,proto`). Jika file sumber
dari yt-dlp sudah H.264 + AAC dan fps-nya sama dengan permintaan, provider hanya
me-remux (`ffmpeg -c copy -movflags +faststart`) tanpa transcode ulang, sehingga
unduhan HD selesai cepat tanpa menurunkan kualitas. Jika sumber bukan H.264/AAC
atau fps berbeda, provider tetap men-transcode dengan setelan lama (`libx264
veryfast`, CRF 23, AAC 128k). Uji di VPS: video 1080p 25fps 3:33 selesai 35 dtk
(sebelumnya ~10 menit).

### Bot aman cookies & filter alert (v1.4.3)

Insiden 2026-12-23: bot gagal `info` untuk `https://youtu.be/ErKahzSC-ck` dengan
"YouTube meminta verifikasi bot", lalu muncul alert monitor berisi `info gagal`
dan `update error: TypeError: fetch failed`. Penyebab: `bot.mjs` memberi
`--cookies /root/.kinosave/cookies.txt` langsung ke yt-dlp, sehingga yt-dlp
menulis ulang file utama dan cookie login (`SID`, `__Secure-1PSID`,
`LOGIN_INFO`) hilang. Perbaikan: bot menyalin cookies ke file sementara di folder
job per percobaan lalu menghapusnya; cookies lengkap di VPS dipulihkan; `tg()`
retry jaringan sementara (3 kali, jeda 1 s/2 s) untuk panggilan JSON; monitor
mengabaikan `info gagal` (bot-check/error jaringan) dan `update error ... fetch
failed`. Hasil uji: setelah restore cookies lengkap, `/api/info` `ErKahzSC-ck`
sempat normal (360-2160p, 30/60 fps), lalu yt-dlp melaporkan `The provided
YouTube account cookies are no longer valid` (sesi cookies sudah dirotasi).
Ekspor ulang cookies dari jendela privat baru (lihat aturan Cookies YouTube)
agar unduhan YouTube stabil.

### Dukungan Facebook (v1.6.2)

- Link Facebook didukung di web (Vercel), bot Telegram, dan provider VPS:
  `facebook.com` (termasuk `www`, `m`, `web`, `mbasic`) dan `fb.watch`.
- Facebook memakai cookies biasa (`COOKIES_FILE`, atau `FACEBOOK_COOKIES_FILE`
  bila diisi) seperti Instagram/TikTok; tidak lewat proksi egress YouTube.
  Sebagian video publik bisa diunduh tanpa login; video yang butuh login
  memerlukan cookies Facebook yang valid.
- `/api/info` dan bot menampilkan resolusi/ukuran asli bila yt-dlp bisa membaca
  metadata; bila gagal, bot memakai pilihan default 1080/720/480/360.
- Tes unit bot ditambah untuk deteksi link Facebook (`fb.watch`, `m.facebook.com`).

### Egress stabil / proksi ISP-residensial (v1.6.0)

Proksi publik gratis tetap tidak stabil. Dukungan egress tetap sudah dipasang:

- `YOUTUBE_STABLE_PROXY` (URL proxy tunggal, boleh `http://user:pass@host:port`)
  atau file `YOUTUBE_STABLE_PROXY_FILE` (default
  `/opt/kinosave/youtube-stable-proxy.txt`, satu per baris, `chmod 600`).
- `server.mjs` dan `bot.mjs` mencoba proksi stabil lebih dulu, lalu proksi
  publik sebagai cadangan, lalu koneksi langsung. Proksi yang berhasil dipindah
  ke depan.
- `youtube-proxy-refresh.sh` melewati refresh proksi publik saat proksi stabil
  terpasang.
- Kredensial disamarkan di log (`user:pass@` → `***@`); `/status` hanya
  menampilkan host proksi stabil.
- Validasi sebelum dipasang: `kinosave-ctl check-proxy 'http://user:pass@host:port'`
  (atau langsung `/opt/kinosave/bin/check-stable-proxy.sh ...`). Skrip ini hanya
  mengecek: format URL, koneksi ke `youtube.com/generate_204` lewat proksi, lalu
  validasi yt-dlp (`web_safari` + PO token) pada `Ws_R9j2wfig`. Tidak mengubah
  layanan atau daftar proksi. Exit 0 = `PASS`, exit 1 = `FAIL`; kredensial
  disamarkan di keluaran. Tanpa argumen, skrip membaca env `YOUTUBE_STABLE_PROXY`
  atau file stabil.
- Cara pasang: beli proxy ISP/residensial statis (mis. IPRoyal), validasi dengan
  `kinosave-ctl check-proxy <url>`, lalu isi env `YOUTUBE_STABLE_PROXY` di
  `/opt/kinosave/kinosave.env` atau tulis URL ke
  `/opt/kinosave/youtube-stable-proxy.txt`, lalu `kinosave-ctl restart`. Cek
  `/status` menampilkan `🔒 Proksi stabil: terpasang (host:port)`.

### Fallback berlapis, cleanup, status proksi, info ukuran, tes (v1.5.3)

- **Fallback YouTube berlapis di bot**: setiap proksi dicoba dengan dua set
  client (`web_safari,visionos` lalu `visionos,web_safari`); proksi hanya
  di-cooldown bila kedua varian gagal. Bila semua proksi gagal, bot mencoba
  koneksi langsung dengan set client lain. Setiap percobaan ditulis di
  `bot.log`.
- **Cleanup otomatis**: tiap 30 menit bot menghapus folder job di
  `/var/tmp/kinosave-bot` yang lebih tua dari 2 jam (folder job aktif tidak
  disentuh) dan membuang entri `bot-last-jobs.json` yang lebih tua dari 7 hari,
  juga saat start.
- **`/status`**: kini menampilkan jumlah proksi YouTube aktif/cooldown, waktu
  daftar diperbarui, perkiraan refresh berikutnya, dan peringatan bila daftar
  proksi kosong (YouTube akan memakai koneksi langsung yang rawan bot-check).
- **Info format & ukuran**: `/api/info` mengembalikan `sizes` (perkiraan MB per
  resolusi) dan `duration`. Bot menampilkan durasi, `Format: MP4 (H.264/AAC)`,
  label tombol `720p · ±4.6 MB`, `128 kbps · ±0.9 MB`, dan perkiraan ukuran di
  layar FPS. Label kembali polos bila metadata gagal.
- **Tes unit**: `deploy/vps/bot.test.mjs` (`npm run test:bot`, 8 tes) mencakup
  deteksi platform/link, `friendlyError`, `rememberJob`/`errorMsgId`, prune
  job & temp, pemilihan proksi/cooldown, label ukuran, dan status proksi.
- **Uji bot nyata**: `Ws_R9j2wfig` menampilkan tombol berukuran, 720p/60fps
  sukses 11:39Z (1.3 MB, 131 s, proksi percobaan 1), temp bot kosong.

### `/retry` menghapus pesan error lama (v1.5.2)

Saat job gagal, ID pesan error disimpan di `/run/kinosave/bot-last-jobs.json`
(`errorMsgId`) untuk chat itu. Saat job berikutnya (termasuk `/retry`) berhasil,
bot menghapus pesan error lama itu otomatis sebelum mencatat selesai. ID pesan
error dipertahankan saat job diulang sehingga tidak hilang sebelum sukses. Uji:
proksi dikosongkan sementara → `Ws_R9j2wfig` 720p/60fps gagal (error tampil) →
proksi dipulihkan → `/retry` sukses (video 1.3 MB terkirim) → pesan error lama
hilang dari chat tanpa hapus manual.

### Metadata YouTube cepat (v1.7.1)

- **Penyebab**: `/api/info` YouTube di provider mencoba proksi publik satu per satu
  tanpa batas waktu per percobaan, lalu 4 percobaan langsung dengan PO token.
  Bila semua gagal, total waktu bisa >60 dtk sehingga adapter Vercel memutus
  koneksi dengan pesan "Provider terlalu lama merespons.". Cloudflare juga
  mengganti respons 502/504 dari origin dengan halaman error-nya sendiri, jadi
  pesan JSON hilang.
- **Perbaikan provider (`server.mjs`)**: metadata YouTube diambil dengan
  percobaan paralel (3 proksi publik teratas + 2 percobaan langsung): proksi
  `web_safari,visionos`, langsung `web_safari,visionos` dan `tv_embedded`,
  semuanya `fetch_pot=always` dengan `--socket-timeout 10 --retries 0
  --extractor-retries 0`. Hasil tercepat dipakai; proses lain dimatikan
  (SIGTERM lalu SIGKILL). Timeout: proksi 25 dtk (`YOUTUBE_INFO_ATTEMPT_TIMEOUT_MS`),
  langsung 10 dtk (`YOUTUBE_INFO_DIRECT_TIMEOUT_MS`), batas total 30 dtk
  (`YOUTUBE_INFO_DEADLINE_MS`). Metadata yang berhasil di-cache 10 menit
  (`INFO_CACHE_TTL_MS`, maks 200 URL); permintaan bersamaan untuk URL sama
  digabung. Cooldown proksi gagal 5 → 2 menit.
- **Error JSON lolos Cloudflare**: provider memakai HTTP 503 (bukan 502/504)
  untuk error umum di `/api/info` dan `/api/download`, karena Cloudflare
  mengganti body 502/504 dengan halaman error.
- **PO token lewat koneksi langsung (patch manual plugin bgutil)**: file
  `/root/.config/yt-dlp/plugins/bgutil-ytdlp-pot-provider/yt_dlp_plugins/extractor/getpot_bgutil_http.py`
  diubah di VPS (tidak ada di repo): baris `'proxy': request.request_proxy,`
  menjadi `'proxy': None,  # KinoSave: PO token via koneksi langsung VPS`.
  Cadangan file asli: `getpot_bgutil_http.py.bak` di folder yang sama. Efek:
  BotGuard/GenerateIT dibuat dari IP VPS langsung, proksi hanya dipakai untuk
  request yt-dlp (BotGuard via proksi publik sering gagal/timeout). Terapkan
  ulang setelah pasang/update plugin:
  `sed -i "s/'proxy': request.request_proxy,/'proxy': None,  # KinoSave: PO token via koneksi langsung VPS/" /root/.config/yt-dlp/plugins/bgutil-ytdlp-pot-provider/yt_dlp_plugins/extractor/getpot_bgutil_http.py`,
  lalu pastikan `yt-dlp --verbose` menampilkan `PO Token Providers: bgutil:http-2.0.2`.
- **Refresh proksi lebih agresif**: `youtube-proxy-refresh.sh` menguji 3000
  kandidat (`PROXY_MAX_CANDIDATES`), cek koneksi paralel 100, validasi paralel 8
  dengan timeout 40 dtk per proksi, batas 900 dtk, dan berhenti lebih awal bila
  sudah 6 proksi valid (`PROXY_TARGET_VALID`). Watchdog mempercepat refresh ke
  20 menit (`PROXY_REFRESH_LOW_INTERVAL`) bila daftar valid < 4 proksi
  (`PROXY_REFRESH_LOW_COUNT`).
- **Hasil uji 2026-12-25**: `/api/info` YouTube tidak lagi menggantung 60 dtk;
  error kini JSON 503 (`BOT_CHECK`/`PROVIDER_TIMEOUT`/`DOWNLOAD_FAILED`) dalam
  ~23-30 dtk; Facebook tetap 200 (~1-5 dtk). YouTube 200 belum bisa diverifikasi:
  IP VPS tetap kena bot-check langsung, dan tiga refresh proksi publik hari itu
  hanya meloloskan 0-1 proksi dari ~140 kandidat hidup (proksi publik cepat mati
  atau kena 429). Pemulihan penuh butuh cookies YouTube baru atau proksi stabil.

### YouTube tanpa cookies — proksi egress (v1.5.1)

IP VPS Altare (`172.241.7.163`) masih sering kena bot-check YouTube walau PO
Token aktif. Solusi tanpa ganti cookies: egress YouTube lewat proksi publik yang
sudah divalidasi.

- Daftar proksi: `/opt/kinosave/youtube-proxies.txt` (satu proksi per baris;
  env `YOUTUBE_PROXY_FILE` atau `YOUTUBE_PROXY` bisa menimpa).
- `server.mjs` dan `bot.mjs`: untuk YouTube, yt-dlp dipanggil dengan
  `--proxy <proksi> --extractor-args "youtube:player_client=web_safari,visionos;fetch_pot=always"`
  (HLS, tanpa cookies). Proksi dicoba berurutan (yang terakhir berhasil dipindah
  ke depan; yang gagal di-cooldown 5 menit), lalu fallback ke koneksi langsung
  dengan urutan client lain. TikTok/Instagram tidak lewat proksi.
- Refresh otomatis: `/opt/kinosave/bin/youtube-proxy-refresh.sh` (sumber
  `deploy/vps/youtube-proxy-refresh.sh`) mengumpulkan proksi publik, cek
  `generate_204`, validasi yt-dlp pada `Ws_R9j2wfig`, lalu menulis daftar
  atomik. Watchdog `kinosave-ctl` menjalankannya tiap 1 jam di latar belakang
  (`PROXY_REFRESH_INTERVAL`), lock `/dev/shm/kinosave-proxy-refresh.lock`, log
  `/var/log/kinosave/proxy-refresh.log`, folder kerja dihapus setelah selesai.
- Timeout metadata `/api/info` di bot dan adapter Vercel (`api/info.ts`) dinaikkan ke 60 s (lewat proksi 15-25 s).
- Uji: `Ws_R9j2wfig` terunduh 720p lewat proksi tanpa cookies (h264/aac) lewat API lokal, website publik, dan fungsi unduh bot.

### YouTube tanpa cookies — PO Token (v1.5.0)

Bot-check YouTube diatasi tanpa ganti cookies: `bgutil-ytdlp-pot-provider` v2.0.2
terpasang di `/opt/kinosave/bgutil` (plugin di
`/root/.config/yt-dlp/plugins/bgutil-ytdlp-pot-provider`, layanan `pot` di
`kinosave-ctl`, 127.0.0.1:4416). Provider tidak memberi `--cookies` untuk
YouTube (kecuali `YOUTUBE_COOKIES_FILE` diisi); yt-dlp memakai
`--js-runtimes node --extractor-args "youtube:player_client=visionos,web_safari,tv,web_embedded;fetch_pot=always"`.
Jika tetap bot-check/403, provider retry 3 kali (jeda 2 s) dengan PO token baru
dan urutan client lain. Uji: unduhan 1080p `dQw4w9WgXcQ` tanpa cookies sukses
(h264/aac 1920x1080 25fps, 84 MB). Catatan: IP VPS Altare masih sering kena
bot-check YouTube (pembatasan IP); WARP sudah dicoba tetapi UDP diblokir di VPS.

### Keyboard menu cepat bot (v1.4.9)

`/start`, `/menu`, `/help` mengirim keyboard menu cepat persisten di bawah kolom
pesan (placeholder `Pilih menu cepat...`): `⬇️ Download Video`,
`🎵 Download Audio`, `📊 Status Server`, `🔁 Ulangi Terakhir`. Tombol langsung
diproses di `handleMessage`; `🔁 Ulangi Terakhir` memakai logika `/retry`.

### Hardening lock & anti-proses yatim (v1.4.8)

`kinosave-ctl` memvalidasi PID di file terhadap cmdline `/proc/<pid>/cmdline`
(regex anchored) sebelum percaya; PID basi/daur ulang diabaikan dan fallback
`pgrep` anchored dipakai, jadi `stop` tidak membunuh proses lain. Layanan
dijalankan dengan `setsid`; `stop_one` mematikan seluruh process group dan
menunggu sampai bersih (uji restart saat unduhan aktif: tidak ada yt-dlp/ffmpeg
yatim). Perintah `start|stop|restart|restart-api|ensure|autostart` diserialkan
dengan `flock` di `/dev/shm`; lock watchdog juga di `/dev/shm`. Uji: restart
berurutan/bersamaan, `autostart` ganda, PID file hilang/kosong, `kill -9` bot →
hasil akhir 1 watchdog, 1 api, 1 bot, 1 monitor, 1 tunnel.

### Gagal cepat saat disk penuh (v1.4.7)

Retry otomatis ENOSPC di provider dan bot dihapus. Saat ruang disk penuh,
yt-dlp langsung gagal dan bot menampilkan pesan `Ruang disk server sedang
penuh. Coba lagi beberapa saat.` (provider: `SERVER_STORAGE`). User memakai
`/retry` untuk mengulang. Retry bot-check YouTube tetap berjalan.
`kinosave-ctl start` tidak lagi memanggil `ensure_all` ganda, jadi hanya ada
satu `cloudflared` setelah restart.

### Ruang disk host tidak memblokir job (v1.4.6)

Lanjutan insiden 2026-12-23: ruang disk host bersama sempat 0 MB sehingga bot
mengirim alert `data 0 MB / batas 8.0 GB, ruang host 0 MB`, menolak job dengan
`DISK_FULL`, dan yt-dlp gagal `Could not create temporary directory!`. Gate dan
alert berbasis ruang host dihapus; bot/monitor hanya memeriksa data KinoSave
terhadap `STORAGE_LIMIT_GB`. Saat ruang penuh, error menjadi `SERVER_STORAGE` dengan
pesan `Ruang disk server sedang penuh. Coba lagi beberapa saat.` (retry
otomatis dihapus di v1.4.7). Baris
`info gagal:` di `bot.log` diabaikan monitor. `/retry` menyimpan pilihan job
sebelum cek penyimpanan, jadi percobaan gagal tetap bisa diulang. Saat disk 0
byte, `kinosave-ctl` tidak bisa menulis file PID sehingga watchdog menyalakan
layanan berulang. Perbaikan: bot/monitor pakai lock abstract socket Linux
(tidak butuh disk), `kinosave-ctl` fallback `pgrep` bila file PID kosong, dan
penanda cleanup pindah ke `/dev/shm/kinosave-last-cleanup`. Uji: hanya 1
watchdog/api/bot/monitor/tunnel, unduhan TikTok 1080p 30fps sukses (7,2 MB).

### `/tmp` penuh, monitor ganda, dan `/retry` (v1.4.5)

Insiden 2026-12-23 ±08:15 UTC: `api.log` berisi `OSError: [Errno 28] No
space left on device`, `Failed to extract entry`, dan `Could not create
temporary directory`. Penyebab: `/tmp` VPS adalah tmpfs 100 MB, sedangkan
yt-dlp (PyInstaller) mengekstrak ±110 MB per run ke `/tmp`; sisa `_MEI*` dari
run gagal membuat `/tmp` penuh 112 MB. Perbaikan: `TMPDIR=/opt/kinosave/tmp`
di `kinosave.env` (overlay kuota VPS), sisa `_MEI*` dihapus, `cleanup.sh`
membersihkan `/opt/kinosave/tmp` dan `/tmp/_MEI*` > 2 jam. Batas ruang host
minimum turun ke 64 MB. Bot dan monitor kini memakai lock file agar tidak ada
dua instance (penyebab alert ganda); alert disk di-dedupe 6 jam di state file.
Bot punya perintah `/retry` untuk mengulang unduhan terakhir chat itu (URL,
mode, resolusi, fps/bitrate sama; disimpan di `/run/kinosave/bot-last-jobs.json`
selama 7 hari). Pesan gagal juga menyarankan `Ketik /retry untuk coba lagi.`

### Cek penyimpanan anti `DISK_FULL` palsu (v1.4.4)

Insiden 2026-12-23 08:08 UTC: bot menolak job (`Error: DISK_FULL`) padahal
panel VPS menunjukkan 3.51 GiB dari 15 GiB terpakai. Penyebab: VPS memakai
overlay host bersama, jadi `df`/`statfs` di dalam VPS menampilkan sisa disk host
(3.5 TB, sisa ±2.1 GB), bukan kuota VPS 15 GB. Bot dan monitor membandingkan
angka itu dengan batas 3 / 3.5 GB. Perbaikan: batas kini memakai pemakaian data
KinoSave sendiri (`downloads` + temp bot + log) terhadap `STORAGE_LIMIT_GB`
(default 8 GB); job ditolak atau monitor alert hanya jika data melewati batas
atau ruang host < 256 MB. `/status` bot menampilkan `Penyimpanan KinoSave: X MB
dari batas 8.0 GB`, dan laporan cleanup menampilkan `Data KinoSave: X / 8 GB`.

### Aturan proyek (v1.4.3)

- **Transcode HD**: utamakan H.264/AAC pada resolusi/fps yang diminta; jika
  sumber H.264 + AAC dan fps sama → remux (`-c copy -movflags +faststart`);
  selain itu fallback transcode (`libx264 veryfast`, CRF 23, AAC 128k). Jangan
  turunkan resolusi hanya demi menghindari transcode.
- **Antrean job**: provider maks 2 job bersamaan dan 2 job per IP (kelebihan
  dijawab `429 BUSY`/`RATE_LIMITED`); rate limit default 12 download/10 menit
  per IP; bot Telegram memproses job satu per satu.
- **Bot `/retry`**: perintah `/retry` mengulang job terakhir chat itu dengan
  pilihan yang sama (tersimpan 7 hari di `/run/kinosave/bot-last-jobs.json`).
- **Cookies YouTube**: simpan hanya di `/root/.kinosave/cookies.txt` (chmod
  600, jangan commit). Ekspor ulang dari jendela privat → login → buka
  `https://www.youtube.com/robots.txt` → ekspor cookie `youtube.com` (wajib
  `SID`, `__Secure-1PSID`, `LOGIN_INFO`) → tutup jendela dan jangan dibuka lagi.
  Provider dan bot wajib memakai salinan sementara cookies; jangan pernah
  memberi file utama ke yt-dlp.

### Deploy ulang provider

```bash
# Di VPS (SSH port 26389):
scp -P 26389 deploy/ytdlp/server.mjs root@sg-sgp06.altare.global:/opt/kinosave/deploy/ytdlp/server.mjs
scp -P 26389 deploy/ytdlp/cookies.txt root@sg-sgp06.altare.global:/root/.kinosave/cookies.txt
scp -P 26389 deploy/vps/bot.mjs deploy/vps/monitor.mjs root@sg-sgp06.altare.global:/opt/kinosave/bot/
scp -P 26389 deploy/vps/cleanup.sh deploy/vps/youtube-proxy-refresh.sh deploy/vps/check-stable-proxy.sh root@sg-sgp06.altare.global:/opt/kinosave/bin/
scp -P 26389 deploy/vps/kinosave-ctl root@sg-sgp06.altare.global:/usr/local/bin/kinosave-ctl
ssh -p 26389 root@sg-sgp06.altare.global 'chmod +x /usr/local/bin/kinosave-ctl /opt/kinosave/bin/cleanup.sh /opt/kinosave/bin/youtube-proxy-refresh.sh /opt/kinosave/bin/check-stable-proxy.sh; kinosave-ctl restart'
```


Provider kini juga berjalan di VPS Altare agar website publik bisa download
tanpa app desktop. Kontrol service: `kinosave-ctl start|stop|restart|status`.

- Provider: `/opt/kinosave/deploy/ytdlp/server.mjs` (port 9001) via Cloudflare
  tunnel `kinosave-api` → `https://api-kinosave.han06.web.id`.
- Bot: `/opt/kinosave/bot/bot.mjs` (token khusus), monitor:
  `/opt/kinosave/bot/monitor.mjs`. Sumber ketiga file VPS ada di `deploy/vps/`.
- Anti-spam alert: error jaringan polling bot di-retry dengan backoff dan
diabaikan monitor; alert identik di-dedupe 30 menit.
- Aturan: jangan biarkan storage membengkak (kuota 15 GB), jangan ganggu
  bot shared `@Kinoel_bot`/Hermes, selalu update PRD & README. Temp yt-dlp
  wajib di `TMPDIR=/opt/kinosave/tmp` (bukan `/tmp` tmpfs 100 MB). Jangan
  blokir job/alert hanya dari sisa disk host bersama (bukan kuota VPS). Lock
  bot/monitor memakai abstract socket Linux, bukan file lock. Layanan VPS
  wajib satu instance per nama; `stop` wajib mematikan seluruh process group.

## Alur bot (bubble)

`/start` → menu (`⬇️ Download Video`, `🎵 Download Audio`, `📊 Cek Status Server`)
→ klik Download Video/Audio → bot minta link → kirim link → auto-detect platform
→ bubble resolusi (YT dari `/api/info`, fallback 2160/1440/1080/720/480/360;
IG/TikTok 1080/720/480/360) → pilih resolusi → bubble FPS (YT dari info,
lainnya 60/30) → pilih FPS → job antrean → file dikirim (≤ 48 MB).
Audio: 320/192/128 kbps.

## Update keamanan & operasional (v1.3)

- Rate limit per IP di adapter Vercel dan provider (default 12 download / 10 menit, 40 metadata / 10 menit), plus batas job aktif per IP (2).
- Batas durasi YouTube 30 menit (`MAX_DURATION`) dan batas ukuran hasil `MAX_FILE_BYTES` (default 300 MB).
- Verifikasi Cloudflare Turnstile opsional: isi `TURNSTILE_SECRET_KEY` di Vercel dan `VITE_TURNSTILE_SITE_KEY` saat build.
- URL file memakai token acak (`/files/<token>/<nama>`) dan berlaku 1 jam; file job gagal dihapus.
- `/api/info` kini mendukung YouTube, TikTok, dan Instagram. Web menampilkan judul/resolusi asli; bila metadata sosial gagal, web memakai pilihan default.
- Progress download nyata dari yt-dlp terbaca di status job (`progress` 0-100) dan tampil di web; tombol **COBA LAGI** muncul saat gagal.
- Error per platform dibedakan (blokir IP, bot-check, butuh login, tanpa video, terlalu panjang, terlalu besar, format tidak tersedia).
- Monitor VPS mengecek cookies YouTube (SID, `__Secure-1PSID`, `LOGIN_INFO`, umur > 21 hari) dan uji metadata YouTube/TikTok/Instagram/Facebook tiap 1 jam, dengan alert Telegram.
- Cleanup harian mengirim laporan pemakaian ke Telegram (downloads, temp bot, log, total `/opt/kinosave`, data KinoSave / batas).
- Autostart VPS dipasang di `/etc/profile.d/kinosave-autostart.sh` sebagai cadangan selain `/root/.profile` (VPS memakai tini, tanpa systemd). `kinosave-ctl restart-api` untuk restart provider saja.
- Terminal persisten: jalankan `kinosave-term` (tmux session `kinosave`) agar pekerjaan panjang tetap hidup walau SSH putus.
