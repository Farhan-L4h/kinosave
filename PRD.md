# PRD — KinoSave

> Product Requirements Document untuk KinoSave: unduh video (MP4) dan audio (MP3)
> dari YouTube lewat website gratis, dengan downloader yang jalan di komputer
> sendiri dan tidak butuh server berbayar.

| Field | Nilai |
| --- | --- |
| Versi dokumen | 1.7.1 |
| Tanggal | 2026-12-25 |
| Catatan | v1.7.1: metadata YouTube cepat (race paralel proksi/langsung, cache, batas waktu ketat, error 503 lolos Cloudflare, PO token langsung, refresh proksi lebih agresif). v1.7.0: hardening operasional (cookie Facebook, guard kuota, antrean/batas chat, riwayat health check, skor proksi, PWA share target, batch link, update yt-dlp otomatis + rollback, backup terenkripsi). |
| Owner | Farhan (kinosave.han06.web.id) |
| Status | Dipakai (v0.1.0 ter-install di Windows) |
| Repo | `github.com/Farhan-L4h/kinosave` |
| Stack | React 19 + TypeScript + Vite 7 (Vercel) · Node (provider) · Electron 45 (launcher) |

---

## 1. Latar belakang & masalah

Website downloader gratis umumnya punya dua mode: website yang seluruhnya di-host
(backend berbayar, kuota, bisa diblokir) atau website yang butuh downloader lokal
(user harus bikin folder, install `yt-dlp`, buka PowerShell, copy URL tunnel, ngerti
service Windows). Dua-duanya bad UX buat orang awam.

KinoSave sekarang: app web gratis, tapi begitu diklik-Jalankan, semua backend
menyala otomatis. Tidak ada biaya bulanan, tidak ada akun, tidak ada setup
manual per pengguna.

### Keputusan arsitektur (Model A)

> Downloader lokal + Cloudflare Named Tunnel, **dijalankan hanya selama aplikasi
> desktop terbuka**.

Alternatif yang ditolak: memindahkan provider ke VPS gratis (butuh kartu
kredit untuk verifikasi, kuota IP, dan tetap ada biaya tersembunyi) atau
membayar worker berbayar.

---

## 2. Target pengguna & use case

| Persona | Kebutuhan | Pain point yang diselesaikan |
| --- | --- | --- |
| User casual | Tempel link YouTube, unduh MP4/MP3 | Tidak mau install `yt-dlp`/ffmpeg/terminal |
| User power | Pilih resolusi/fps spesifik, judul file rapi | Download YT sering gagal di web, filename berantakan |
| Developer/owner | Deploy gratis, tanpa biaya bulanan | Backend downloader mahal, kuota free tier habis |

Use case utama: **unduh satu video YouTube** (video atau audio) dalam < 5 menit
tanpa akun dan tanpa instalasi.

---

## 3. Lingkup

### 3.1 Termasuk (v1)

- Website React di Vercel: input URL, pilih format (video/audio), resolusi,
  fps, progress, riwayat download lokal, debug log.
- API adapter Vercel (`/api/info`, `/api/download`, `/api/status`) yang
  memvalidasi request lalu meneruskan ke provider.
- Provider lokal Node: `yt-dlp` + `ffmpeg`, menerima host YouTube, TikTok, Instagram (info metadata tetap YouTube), key API
  wajib, batas concurrency, auto-purge file.
- Cloudflare Named Tunnel sebagai exposure provider tanpa port publik.
- Launcher desktop Electron (NSIS installer): start/stop provider + tunnel,
  status, log, tombol Mulai/Jeda, tautan website.
- Async job pattern (202 + polling) untuk download yang lebih dari 100 detik.

### 3.2 Tidak Termasuk (v1)

- Batch/playlist download.
- Codec di luar H.264/AAC MP4 dan MP3.
- Akun pengguna, login, riwayat tersinkron antar device.
- Dukungan platform selain Windows untuk launcher (provider bisa Linux/macOS,
  tapi installer hanya Windows).
- Monetisasi, iklan, analytics pihak ketiga.

---

## 4. Persyaratan fungsional

| ID | Persyaratan | Status |
| --- | --- | --- |
| FR-01 | User menempelkan URL YouTube, TikTok, atau Instagram; sistem memvalidasi host (YouTube, `tiktok.com`/subdomain, `instagram.com`/subdomain) | Selesai |
| FR-02 | Setelah URL valid, sistem mengambil metadata (judul, daftar resolusi, daftar fps) sebelum user memilih | Selesai |
| FR-03 | User memilih format `video` atau `audio` | Selesai |
| FR-04 | User memilih resolusi 360/480/720/1080/1440/2160 (hanya yang tersedia untuk video itu) | Selesai |
| FR-05 | User memilih fps dari fps yang tersedia (15/30/60) | Selesai |
| FR-06 | Audio menghasilkan MP3, video menghasilkan MP4 H.264/AAC kompatibel | Selesai |
| FR-07 | Nama file = judul YouTube, dibersihkan dari karakter ilegal Windows, duplikat dapat sufiks `(2)` | Selesai |
| FR-08 | Download berjalan sebagai job async: server membalas `202 {jobId}`, UI polling status | Selesai |
| FR-09 | Progress UI menampilkan tahap (metadata → unduh → convert → siap) | Selesai |
| FR-10 | User bisa membatalkan request yang sedang berjalan | Selesai |
| FR-11 | Download yang gagal menampilkan pesan akurat (termasuk penyebab throttle YouTube) | Selesai |
| FR-12 | Tombol "Tes koneksi" memverifikasi rantai website ↔ provider | Selesai |
| FR-13 | Launcher Electron menyalakan provider + tunnel otomatis saat dibuka, dan mematikan keduanya saat ditutup | Selesai |
| FR-14 | Launcher menampilkan status server/tunnel, log runtime, dan tautan website | Selesai |
| FR-15 | Hanya satu instance launcher boleh jalan; klik kedua memunculkan jendela yang ada | Selesai |
| FR-16 | Histori 10 download terakhir disimpan di `localStorage` | Selesai |

## 5. Persyaratan non-fungsional

| ID | Persyaratan | Target |
| --- | --- | --- |
| NFR-01 | Biaya hosting | 0 rupiah/bulan (Vercel Hobby + Cloudflare Free + Named Tunnel) |
| NFR-02 | Waktu balas metadata | < 15 detik |
| NFR-03 | Request download | < 2 detik (balasan `202`, bukan menunggu file) |
| NFR-04 | File download | Tidak terkena limit 100 detik Cloudflare (di-serve dari `/files/*`) |
| NFR-05 | Keamanan API | Provider menolak request tanpa `Authorization: Api-Key <key>` |
| NFR-06 | Isolasi resource | Maksimal 2 job download berjalan bersamaan |
| NFR-07 | Retensi file | File di `downloads/` dihapus otomatis setelah 1 jam |
| NFR-08 | Batas durasi | Video > 30 menit ditolak (`--match-filter duration <= 1800`) |
| NFR-09 | Log | Provider menulis request log ke `server.log`; stderr provider ditampilkan di UI launcher |
| NFR-10 | Secrets | API key tidak pernah masuk repo atau installer; hanya SHA-256 hash yang boleh di config |
| NFR-11 | UX offline | Jika app ditutup, website menampilkan error jelas, bukan diam |

---

## 6. Arsitektur

```text
┌──────────────────────────┐
│ Browser (user)           │
│ kinosave.han06.web.id    │  ← React 19 + Vite (Vercel, static)
└───────────┬──────────────┘
            │ /api/info · /api/download · /api/status
┌───────────▼──────────────┐
│ Vercel Functions (adapter)│  validasi URL/format/quality/fps, tebak env
└───────────┬──────────────┘
            │ Authorization: Api-Key <key>
┌───────────▼──────────────┐
│ Cloudflare Named Tunnel  │  api-kinosave.han06.web.id
└───────────┬──────────────┘
┌───────────▼──────────────┐
│ Provider lokal (Node)    │  127.0.0.1:9001
│  deploy/ytdlp/server.mjs │  yt-dlp + ffmpeg, 2 job max, purge 1 jam
└───────────┬──────────────┘
            │
┌───────────▼──────────────┐
│ YouTube                  │
└──────────────────────────┘

Launcher Electron (desktop/)
  ├─ child process: provider  (ELECTRON_RUN_AS_NODE=1)
  └─ child process: cloudflared tunnel
```

### 6.1 Peran tiap komponen

| Komponen | Tanggung jawab | Tidak boleh |
| --- | --- | --- |
| React (Vercel) | UI, state, polling, unduh file ke browser | Menjalankan `yt-dlp`, menyimpan file media |
| Vercel Function | Validasi input, auth ke provider, penerjemahan error | Menyimpan media > 100 detik, menyimpan rahasia di kode |
| Provider lokal | Download, convert, sajikan file, auth key | Menerima URL non-YouTube, menjalankan > 2 job |
| Tunnel | Exposure HTTP publik ke `127.0.0.1` | Menyimpan data |
| Launcher | Start/stop provider + tunnel, status, log | Menjalankan download sendiri |

---

## 7. Kontrak API

### 7.1 `POST /api/info` (tanpa auth)

```json
// request
{ "url": "https://www.youtube.com/watch?v=aqz-KE-bpKQ" }

// response 200
{ "title": "Big Buck Bunny ...", "resolutions": ["360","480","720"], "fps": [15,30,60] }
```

Error: `400` (URL bukan YouTube), `502` (metadata gagal diambil).

### 7.2 `POST /api/download`

```json
// request
{ "url": "...", "quality": "360", "fps": 30, "format": "video" }

// response 202
{ "status": "processing", "jobId": "0a846196-...", "logs": ["[backend] ..."] }
```

`fps` harus **number**. Error: `400` (validasi), `502` (provider tidak merespons / gagal mulai job).

### 7.3 `GET /api/status?job=<jobId>`

```json
{ "status": "processing" }
{ "status": "done", "url": "https://api-kinosave.han06.web.id/files/nama-file.mp4", "filename": "nama-file.mp4" }
{ "status": "error", "error": "Download gagal di server. ..." }
```

### 7.4 `GET /files/<nama-file>`

Stream file media (tidak butuh auth; URL-nya sendiri sudah acak + TTL 1 jam).

---

## 8. Model keamanan

1. **Auth provider**: header `Authorization: Api-Key <key>` (bukan `Api-Key:`).
   Key dibandingkan dengan plaintext env atau SHA-256 hash yang ada di
   `apiKeyHashes`.
2. **Rotasi key**: tambah hash key lama ke `apiKeyHashes` → deploy key baru ke
   Vercel → hapus hash lama. Tidak ada plaintext lama yang perlu disimpan.
3. **URL allowlist**: host YouTube, TikTok, dan Instagram; URL lain ditolak di adapter dan provider. `/api/info` hanya untuk YouTube; TikTok/Instagram memakai pilihan kualitas default (1080/720/480/360, FPS 60/30).
4. **Batas beban**: max 2 job aktif, durasi max 30 menit, file dihapus setelah 1 jam.
5. **Secret handling**: `.env*` dan `desktop/dist` tidak masuk Git; installer tidak
   memuat API key (dibaca runtime dari file yang didaftarkan di `apiKeyEnvFiles`).
6. **Launcher**: `contextIsolation: true`, `nodeIntegration: false`, preload
   narrowed ke 5 channel IPC.

---

## 9. Operasional & deployment

### 9.1 Deployment

- **Frontend + API**: Vercel, auto-deploy saat `git push` ke `main`.
- **Provider + tunnel**: dijalankan oleh launcher desktop di Windows.
- **Registrasi tunnel**: Named Tunnel `kinosave-api` dengan kredensial di
  `~/.cloudflared/<tunnelId>.json`.

### 9.2 Env Vercel

```env
MEDIA_PROVIDER_URL=https://api-kinosave.han06.web.id/api/download
MEDIA_PROVIDER_API_KEY=<key yang sama dengan LOCAL_DOWNLOAD_API_KEY>
```

### 9.3 Konfigurasi lokal (`kinosave.config.json`)

```json
{
  "tunnelId": "5d0a4b75-4de9-4ec0-9335-bd66557fcb27",
  "tunnelName": "kinosave-api",
  "hostname": "api-kinosave.han06.web.id",
  "servicePort": 9001,
  "websiteUrl": "https://kinosave.han06.web.id",
  "manageTunnel": true,
  "apiKeyHashes": [],
  "apiKeyEnvFiles": ["D:\\Documents\\Project\\kinosave\\.env.production.local"]
}
```

### 9.4 Prasyarat mesin

`yt-dlp`, `ffmpeg`, `cloudflared` harus ada di PATH (machine PATH Windows
sudah cukup), kredensial tunnel ada, dan port 9001 bebas.

### 9.5 Runbook

| Gejala | Diagnosis | Tindakan |
| --- | --- | --- |
| Website balas 502/530 | App desktop tidak terbuka / provider mati | Buka `KinoSave` dari Start menu, cek status di jendela |
| `401 API key tidak valid` | Key Vercel ≠ key provider | Samakan via `apiKeyHashes` atau dashboard Vercel |
| `HTTP Error 403` dari YouTube | IP kena throttle | Otomatis retry dengan `player_client=tv_embedded`; tunggu bila tetap gagal |
| `524` saat download | Request origin > 100 detik | Seharusnya tidak terjadi — flow async sudah memisahkannya; kalau muncul, cek apakah `api/status.ts` ter-deploy |
| Port 9001 sudah dipakai | Launcher lama masih jalan | Tutup jendela KinoSave sebelumnya (single-instance lock akan mencegah duplikat) |

---

## 10. Metrik keberhasilan

| Metrik | Target |
| --- | --- |
| Success rate download (job `done`) | > 95% dari job yang lolos validasi |
| Metadata success | > 90% dari link valid |
| Error 524 per hari | 0 |
| Biaya bulanan | Rp 0 |
| Waktu setup pengguna baru | < 1 menit (install + klik shortcut) |
| Durasi rata-rata download 360p | < 3 menit |

---

## 11. Risiko & mitigasi

| Risiko | Dampak | Mitigasi |
| --- | --- | --- |
| YouTube memblokir IP | Download gagal massal | Retry `tv_embedded`, backoff, pesan error jujur, ganti jaringan |
| Batas 100 detik Cloudflare | Download besar gagal | Async job + polling (FR-08) |
| Free tier Vercel berakhir | Website mati | Hobby plan sudah cukup; kandidat pindah ke domain statis + worker |
| Komputer mati/offline | Website tidak bisa download | nature of Model A: tetap jalan saat app terbuka; roadmap: hosted worker |
| Key bocor di Git |-API bisa disalahgunakan | `.env*` di-ignore, hash-based rotation, checklist pre-commit |
| Dua instance launcher bentrok port | Provider mati diam-diam | Single-instance lock + deteksi port + error message jelas |

---

## 12. Roadmap

| Prioritas | Item |
| --- | --- |
| P0 | Autostart launcher saat Windows boot (Startup folder / Task Scheduler) |
| P0 | Ikon & signing installer (peringatan "Unknown publisher" saat install) |
| P1 | Auto-update launcher (electron-updater) |
| P1 | Resume/retry otomatis saat job gagal karena throttle |
| P2 | Dukungan MP3 320 kbps + bitrate pilihan |
| P2 | Provider hosted (VPS gratis) sebagai fallback saat PC offline |
| P3 | Batch playlist, subtitle, thumbnail |

---

## 13. Appendix — perintah penting

```powershell
# Development
npm install
npm run dev:all          # Vite + downloader lokal

# Build installer launcher
cd desktop
npm run dist             # output: desktop/dist/KinoSave Setup 0.1.0.exe

# Verifikasi rantai produksi
curl -X POST https://kinosave.han06.web.id/api/info `
  -H "Content-Type: application/json" `
  -d '{"url":"https://www.youtube.com/watch?v=aqz-KE-bpKQ"}'
```

Dokumen terkait: [README.md](./README.md) · [BACKEND_GUIDE.md](./BACKEND_GUIDE.md) ·
[PROJECT_ANALYSIS.md](./PROJECT_ANALYSIS.md)

---

## 14. Deployment VPS (Altare) — pengganti Model A untuk web publik

Provider lokal di Windows digantikan oleh VPS Altare (`root@sg-sgp06.altare.global`,
port SSH 26389) agar website publik bisa download tanpa user membuka app
desktop. Cloudflare Named Tunnel `kinosave-api` tetap mengekspos
`127.0.0.1:9001` ke `https://api-kinosave.han06.web.id`.

Komponen di VPS (`/opt/kinosave`):
- `deploy/ytdlp/server.mjs` — provider Node (port 9001), yt-dlp 2026.12.12,
  ffmpeg/ffprobe 7.0.2, cookies di `/root/.kinosave/cookies.txt`.
- `bot/bot.mjs` — bot Telegram terpisah (token khusus KinoSave).
- `bot/monitor.mjs` — pemantau log + alert ke chat id 7035692786.
- `/usr/local/bin/kinosave-ctl` — kontrol service + watchdog (flock, loop 10 s).
- `bin/youtube-proxy-refresh.sh` — pengisi `/opt/kinosave/youtube-proxies.txt` (proksi egress YouTube tervalidasi; dijalankan watchdog tiap 1 jam di latar belakang).
- Cloudflare tunnel `kinosave-api` (protocol http2).

Kontrol: `kinosave-ctl start|stop|restart|status|ensure`. Autostart via hook
`/root/.profile`. Bot + monitor hanya jalan jika `/opt/kinosave/bot/enabled`
ada.

### 14.1 Perbaikan web (v1.1)

- Bug: setelah job async selesai, `handleSubmit` di `src/Conten.tsx` memakai
  `data.downloadUrl` (undefined) alih-alih `downloadUrl` hasil polling, sehingga
  anchor DOWNLOAD tidak punya href. Diperbaiki: `setResult({ downloadUrl, filename, platform })`.
- `/files/` di provider: GET/HEAD, strip query string, `Content-Length`,
  `Content-Disposition` dengan nama ASCII + `filename*=UTF-8''...` (RFC 5987)
  agar judul non-Latin1 tidak crash (`ERR_INVALID_CHAR`), plus header CORS
  `Access-Control-Allow-Origin: *` dan `Cache-Control: no-store`.
- Deploy web ke Vercel production dilakukan setelah `npm run build` (tsc + vite).

### 14.2 Perbaikan yt-dlp bot-check & format (v1.2)

- YouTube "Sign in to confirm you're not a bot": provider kini memakai cookies dari
  `COOKIES_FILE` (default `/root/.kinosave/cookies.txt`) via flag `--cookies`.
  Jika cookies tidak ada, error yang jelas dikembalikan. Jika bot-check tetap
  muncul, retry dengan `player_client=mweb,web_embedded,tv_simply,android_vr`
  (`tv_embedded` sudah tidak didukung yt-dlp 2026.12+). Cookies harus hasil ekspor
  sesi YouTube yang sudah login (wajib ada `SID`/`__Secure-1PSID`/`LOGIN_INFO`);
  cookies tanpa itu tidak cukup. Salin cookies YouTube (Netscape format) ke
  `/root/.kinosave/cookies.txt` lalu restart provider.
- Sejak v1.4.1: provider menyalin cookies ke file sementara per request sebelum
  memanggil yt-dlp (yt-dlp menulis ulang file `--cookies` saat selesai). File
  utama `/root/.kinosave/cookies.txt` tidak berubah atau terpotong (mis. `SID`,
  `__Secure-1PSID`, `LOGIN_INFO` hilang) dan aman untuk job bersamaan.
- Sejak v1.4.2: untuk unduhan video, provider memprioritaskan format H.264/AAC
  (`--format-sort res,fps,vcodec:h264,acodec:m4a,proto`). Di `runDownload`,
  ffprobe memeriksa file hasil merge yt-dlp; jika video `h264`, audio `aac`, dan
  fps sumber sama dengan fps yang diminta, file di-remux dengan
  `ffmpeg -c copy -movflags +faststart` tanpa transcode ulang. Selain kondisi
  itu (codec lain, mis. VP9/AV1/Opus, atau fps berbeda), provider tetap memakai
  transcode lama (`libx264 -preset veryfast -crf 23`, AAC 128k, `-r fps`).
  Hasil uji VPS: unduhan 1080p 25fps (3:33) selesai 35 dtk total (sebelumnya
  ±10 menit) dan output tetap h264/aac 1920x1080 25fps.
- Sejak v1.4.3: bot Telegram juga menyalin cookies ke file sementara di folder
  job per percobaan yt-dlp lalu menghapusnya. Sebelumnya bot memberi
  `--cookies /root/.kinosave/cookies.txt` langsung sehingga yt-dlp menulis
  ulang file utama dan menghapus cookie login (`SID`, `__Secure-1PSID`,
  `LOGIN_INFO`); akibatnya `/api/info` dan unduhan YouTube kena bot-check.
  Setelah restore cookies lengkap + perbaikan ini, `/api/info` video
  `ErKahzSC-ck` sempat normal (resolusi 360-2160, fps 30/60), tetapi yt-dlp
  kemudian melaporkan `The provided YouTube account cookies are no longer
  valid` (sesi cookies sudah dirotasi YouTube). Perlu ekspor ulang cookies
  dari jendela privat baru agar unduhan YouTube stabil (aturan 13).
- Format selector diperluas dengan fallback `.../best[height<=...]/best` agar
  TikTok/IG yang tidak punya format terpisah tetap bisa diunduh.
- Monitor: `polling error: fetch failed` adalah error jaringan sementara; bot
  harus retry dengan backoff dan monitor tidak perlu alert untuk error ini.
- Anti-spam alert (v1.2): bot melakukan retry backoff eksponensial (2 s s/d
  30 s) untuk error jaringan polling dan hanya mencatat log ringkas berkala
  tanpa kata kunci error; monitor mengabaikan baris polling sementara dan
  melakukan dedupe alert yang sama selama 30 menit. Sumber bot/monitor/ctl
  ada di `deploy/vps/`.
- Format bot juga memakai fallback `.../best[height<=...]/best` dan pesan
  ramah untuk `Requested format is not available`.
- Cleanup harian (v1.2): `deploy/vps/cleanup.sh` dijalankan otomatis tiap 24 jam
  oleh watchdog `kinosave-ctl` (stamp `/run/kinosave/last-cleanup`, bisa manual
  `kinosave-ctl cleanup`). Menghapus file `downloads/` > 1 jam, temp bot > 2 jam,
  temp `/tmp`/`/var/tmp` milik kinosave/yt-dlp > 2 jam, cache yt-dlp/pip, dan
  memotong log `/var/log/kinosave/*.log` > 2 MB. Log hasil di
  `/var/log/kinosave/cleanup.log`. Hanya menyentuh path KinoSave, tidak menyentuh
  sistem/Hermes lain.

- Bug: setelah job async selesai, `handleSubmit` di `src/Conten.tsx` memakai
  `data.downloadUrl` (undefined) alih-alih `downloadUrl` hasil polling, sehingga
  anchor DOWNLOAD tidak punya href. Diperbaiki: `setResult({ downloadUrl, filename, platform })`.
- `/files/` di provider: GET/HEAD, strip query string, `Content-Length`,
  `Content-Disposition` dengan nama ASCII + `filename*=UTF-8''...` (RFC 5987)
  agar judul non-Latin1 tidak crash (`ERR_INVALID_CHAR`), plus header CORS
  `Access-Control-Allow-Origin: *` dan `Cache-Control: no-store`.
- Deploy web ke Vercel production dilakukan setelah `npm run build` (tsc + vite).

---

## 15. Bot Telegram (VPS)

Bot terpisah dengan token `9019795487:...` (`@KinosaveDownload_bot`) agar tidak
konflik getUpdates dengan bot lain. Hanya chat id yang ada di
`TELEGRAM_ALLOWED_CHATS` (7035692786) yang dilayani.

Alur bubble (inline keyboard):
1. `/start` / `/help` / `/menu` / `/download` tanpa arg → bubble menu:
   `⬇️ Download Video`, `🎵 Download Audio`, `📊 Cek Status Server`.
2. Klik `Download Video`/`Download Audio` → bot meminta link; state `awaiting link`.
3. Link terkirim → auto-detect platform (YouTube/Instagram/TikTok) → bubble baru
   berisi platform + judul + tombol resolusi.
   - YouTube: resolusi dari `/api/info` (fallback 2160/1440/1080/720/480/360).
   - Instagram/TikTok: 1080/720/480/360.
4. Pilih resolusi → bubble lama ditandai pilihan, bubble baru berisi tombol FPS.
   - YouTube: FPS dari `/api/info`; lainnya `[60, 30]`.
5. Pilih FPS → job antrean dimulai, bubble progress baru; file dikirim ke chat
   (batas 48 MB, temp dihapus setelah kirim).
6. Audio: tombol 320/192/128 kbps.

Callback data: `kdl|mode|video|audio`, `kdl|res|<token>|<height>`,
`kdl|fps|<token>|<fps>`, `kdl|audio|<token>|<bitrate>`, `kdl|cancel`,
`kdl|status`. Token pending TTL 2 jam.

Perintah: `/download <link>` (alias `/dl`) juga langsung menampilkan bubble
resolusi (mode video default), `/retry` (ulangi unduhan terakhir chat itu
dengan platform, mode, resolusi, dan fps/bitrate yang sama; tersimpan di
`/run/kinosave/bot-last-jobs.json`), `/status`, `/id`. Link kosong tanpa mode → menu.

Sejak v1.4.9, `/start`, `/menu`, dan `/help` mengirim keyboard menu cepat
persisten (`reply_markup.keyboard`, `resize_keyboard`, `is_persistent`,
placeholder `Pilih menu cepat...`) berisi tombol `⬇️ Download Video`,
`🎵 Download Audio`, `📊 Status Server`, `🔁 Ulangi Terakhir`. Teks tombol
ditangani di `handleMessage`: pilih mode → minta link; status → `buildStatus()`;
ulangi → `retryLast()` (sama dengan `/retry`).

### 15.1 Monitoring

`monitor.mjs` tail log `api/bot/tunnel/alerts`, alert ke `ALERT_CHAT_ID` bila
error/crash/data KinoSave > batas `STORAGE_LIMIT_GB` (default 8 GB)/cgroup
mem > 90%, throttled. Alert disk di-dedupe 6 jam di
`monitor-state.json`. Monitor dan bot memakai lock file (`monitor.lock`,
`bot.lock`) agar tidak ada dua instance yang mengirim alert ganda. "Server mati" notice
dikirim saat boot (uptime < 600 s). Tidak ada dead-man's switch eksternal.
Error jaringan polling bot (`fetch failed`, timeout, ECONNRESET, dll.) diabaikan
monitor; alert identik di-dedupe 30 menit (state tersimpan di
`/run/kinosave/monitor-state.json` agar restart monitor tidak mengulang alert).
Sejak v1.4: log `tunnel.log` QUIC/UDP precheck dan kegagalan yt-dlp per request
(tidak berisi video, bot-check, blokir IP, respons HTTP 4xx/5xx) tidak dikirim
ke Telegram. Uji platform jalan tiap 1 jam dan butuh 2 kegagalan beruntun
sebelum alert (dedupe 12 jam); alert pulih butuh 2 sukses beruntun. Alert
cookies di-dedupe 24 jam. Restart manual lewat `kinosave-ctl restart` /
`restart-api` tidak memicu alert restart layanan.

---

## 16. Aturan proyek (project rules)

1. **Kuota VPS 15 GB** — jangan biarkan storage membengkak. Hapus temp setelah
   kirim, purge file hasil di `downloads/` (maks 15 menit server / 1 jam bot),
   rotasi log > 2 MB. VPS memakai overlay host bersama, sehingga `df`/`statfs`
   menampilkan sisa disk host (bisa < 1 GB) dan bukan kuota VPS; jangan pakai
   angka itu untuk memutuskan disk penuh. Batas data KinoSave sendiri:
   `STORAGE_LIMIT_GB` (default 8 GB) dihitung dari `downloads` + temp bot +
   log. Bot menolak job baru (`DISK_FULL`) dan monitor mengirim alert jika data
   KinoSave melewati batas itu. Ruang disk host bersama tidak stabil (bisa 0 MB
   walau data KinoSave 0 MB) dan bukan kuota VPS; jangan blokir job atau kirim
   alert hanya karena angka itu. Jika yt-dlp gagal karena ruang penuh, gagal
   cepat dengan pesan jelas (tanpa retry otomatis); `/retry` yang mengulang.
   Temp yt-dlp (PyInstaller) wajib memakai
   `TMPDIR=/opt/kinosave/tmp`, bukan `/tmp` (tmpfs 100 MB di VPS tidak cukup
   untuk ekstraksi ±110 MB).
2. **Jangan ganggu sistem lain di VPS** — bot KinoSave pakai token sendiri;
   jangan sentuh bot shared `@Kinoel_bot` (token 9137352056) atau perintah
   Hermes. Abaikan perintah `/...` milik sistem lain.
3. **Bot terpisah** — jangan pakai `deleteWebhook`/`drop_pending_updates`;
   polling conflict (409) di-backoff 30 s, bukan restart.
4. **Jangan commit secret** — API key, cookie, token, `.env*` tidak masuk Git.
   Kunci di Vercel = `LOCAL_DOWNLOAD_API_KEY`.
5. **YouTube only** di provider (`--match-filter duration <= 1800` hanya YouTube;
   IG/TikTok tanpa filter). Maks durasi 30 menit.
6. **Batas Telegram 50 MB** — bot cap 48 MB; file lebih besar → sarankan
   resolusi lebih rendah atau audio.
7. **Selalu update PRD & README** saat ada fitur/aturan baru (versi + tanggal).
8. **Jangan deploy/push tanpa diminta** kecuali "tolong perbaiki" web (deploy
   Vercel diizinkan). Jangan ubah data produksi tanpa izin.
9. **Tes kecil** — setelah ubah, jalankan `node --check`, build, curl endpoint;
   jangan jalankan suite besar.
10. **Bahasa** — balas user dalam Bahasa Indonesia, singkat.
11. **Transcode HD hemat waktu** — untuk unduhan video, utamakan format H.264/AAC
    pada resolusi dan fps yang diminta (`--format-sort
    res,fps,vcodec:h264,acodec:m4a,proto`); resolusi tidak boleh turun hanya
    demi H.264. Jika sumber sudah H.264 + AAC dan fps-nya sama dengan
    permintaan, remux (`ffmpeg -c copy -movflags +faststart`) tanpa transcode
    ulang. Jika codec atau fps berbeda, wajib fallback transcode (`libx264`,
    `-preset veryfast`, `-crf 23`, `-r <fps>`, AAC 128k) dan hasil harus sesuai
    resolusi + fps yang diminta. Uji VPS: 1080p 25fps remux 35 dtk; 25→30 fps
    fallback 413 dtk (hasil 1080p 30fps).
12. **Antrean & batas job** — provider memproses maksimal 2 job bersamaan
    (`MAX_CONCURRENT=2`) dan maksimal 2 job aktif per IP (`MAX_ACTIVE_PER_IP=2`);
    kelebihan dijawab `429 BUSY`/`RATE_LIMITED`, tidak diantrekan tanpa batas.
    Rate limit default 12 download/10 menit per IP (metadata 40/10 menit). Bot
    Telegram memproses job antrean satu per satu secara berurutan (`enqueue`).
13. **Cookies YouTube** — (v1.5.1) provider dan bot tidak memakai cookies untuk YouTube; bot-check diatasi dengan PO Token provider (`/opt/kinosave/bgutil`, layanan `pot` di `kinosave-ctl`), client `web_safari`/`visionos`, dan fallback proksi egress dari `/opt/kinosave/youtube-proxies.txt` (env `YOUTUBE_PROXY` / `YOUTUBE_PROXY_FILE`). Proksi divalidasi dengan yt-dlp pada video uji dan diperbarui `youtube-proxy-refresh.sh` lewat watchdog tiap 1 jam. `YOUTUBE_COOKIES_FILE` opsional; cookies tetap dipakai untuk Instagram/TikTok. Aturan lama tetap berlaku bila cookies dipakai: simpan hanya di VPS (`/root/.kinosave/cookies.txt`,
    chmod 600, jangan pernah masuk Git). Ekspor ulang lewat jendela
    privat/incognito satu tab → login YouTube → buka
    `https://www.youtube.com/robots.txt` → ekspor cookie `youtube.com` (wajib
    ada `SID`, `__Secure-1PSID`, `LOGIN_INFO`) → tutup jendela privat dan jangan
    buka lagi. Provider dan bot wajib memakai salinan sementara per
    request/job dan menghapusnya; jangan pernah memberi file utama ke yt-dlp.
    File utama tidak boleh berubah/terpotong. Jika yt-dlp
    melaporkan cookies "rotated/no longer valid", minta ekspor baru; jangan
    pakai file cookies besar berisi domain campur.

### Update v1.3 — keamanan, observability, dan operasional

- **Anti-abuse**: rate limit per IP di adapter Vercel (`RATE_LIMIT_MAX`, default 12/10 menit) dan provider (download + metadata), batas job aktif per IP 2, batas ukuran file `MAX_FILE_BYTES` (default 300 MB), filter durasi YouTube `MAX_DURATION` (default 1800 detik). Turnstile opsional lewat `TURNSTILE_SECRET_KEY` + `VITE_TURNSTILE_SITE_KEY`.
- **File aman**: URL hasil memakai token acak 48 hex (`/files/<token>/<nama>`), kedaluwarsa 1 jam; file job gagal dihapus.
- **Metadata & error**: `/api/info` melayani YouTube, TikTok, Instagram. Error diklasifikasikan (`IP_BLOCKED`, `BOT_CHECK`, `LOGIN_REQUIRED`, `NO_VIDEO`, `TOO_LONG`, `FILE_TOO_LARGE`, `FORMAT_UNAVAILABLE`, `UNAVAILABLE`, `UNSUPPORTED_URL`, `RATE_LIMITED`, `BUSY`).
- **Web**: progress unduhan nyata dari status job, tombol COBA LAGI, metadata sosial dengan fallback kualitas default.
- **Monitor VPS**: cek cookies YouTube tiap 1 jam (kelengkapan + umur) dan uji metadata 4 platform (YouTube/TikTok/Instagram/Facebook) tiap 1 jam; alert Telegram dengan dedupe 30 menit.

### Update v1.4 — kurangi spam alert monitor

- Monitor mengabaikan noise `tunnel.log` (buffer QUIC, UDP connectivity precheck) dan kegagalan yt-dlp per request (bot-check, blokir IP, post tanpa video, HTTP 4xx/5xx di `api.log`).
- Dedupe alert disimpan ke `/run/kinosave/monitor-state.json` sehingga restart monitor tidak mengirim ulang alert yang sama.
- Health check 3 platform: butuh 2 kegagalan beruntun sebelum alert, dedupe 12 jam, dan butuh 2 sukses beruntun untuk alert pulih.
- Alert cookies YouTube di-dedupe 24 jam. Restart lewat `kinosave-ctl restart`/`restart-api` ditandai manual sehingga tidak memicu alert restart layanan.
- **Cleanup**: laporan harian ke Telegram berisi ukuran downloads, temp bot, log, total `/opt/kinosave`, dan disk bebas.
- **Autostart & terminal**: hook `/etc/profile.d/kinosave-autostart.sh` + `/etc/bash.bashrc` (VPS tanpa systemd), `kinosave-term` (tmux) untuk sesi persisten, dan `kinosave-ctl restart-api`.

### Update v1.7.1 — metadata YouTube cepat

- **Masalah**: `/api/info` YouTube lewat Vercel selalu gagal "Provider terlalu lama merespons." setelah 60 dtk. Penyebab: provider mencoba proksi publik berurutan tanpa timeout per percobaan lalu 4 percobaan langsung (masing-masing dengan PO token), total >60 dtk; Cloudflare juga mengganti respons 502/504 origin dengan halaman error sehingga JSON hilang.
- **Race paralel provider (`server.mjs`)**: `/api/info` YouTube menjalankan 3 proksi publik teratas + 2 percobaan langsung (`web_safari,visionos` dan `tv_embedded`, semua `fetch_pot=always`) secara paralel dengan `--socket-timeout 10 --retries 0 --extractor-retries 0`. Yang tercepat berhasil dipakai; proses lain dimatikan (SIGTERM, lalu SIGKILL setelah 1,5 dtk). Timeout proksi 25 dtk, langsung 10 dtk, batas total 30 dtk. Cache metadata 10 menit (maks 200 URL) dan penggabungan permintaan bersamaan untuk URL yang sama. Cooldown proksi gagal 5 → 2 menit.
- **Cloudflare**: status error umum provider di `/api/info` dan `/api/download` diubah dari 502 ke 503 agar body JSON tidak diganti halaman error Cloudflare (4xx dan 503 lolos).
- **PO token**: plugin bgutil HTTP provider diubah mengirim `'proxy': None`, sehingga BotGuard/GenerateIT dibuat lewat koneksi langsung VPS, bukan lewat proksi publik yang sering timeout.
- **Refresh proksi**: `deploy/vps/youtube-proxy-refresh.sh` kini 3000 kandidat, cek koneksi paralel 100, validasi paralel 8 (timeout 40 dtk), batas 900 dtk, berhenti lebih awal saat 6 valid (`PROXY_TARGET_VALID`); watchdog refresh tiap 20 menit saat daftar valid < 4 (`PROXY_REFRESH_LOW_INTERVAL`, `PROXY_REFRESH_LOW_COUNT`).
- **Uji 2026-12-25**: `/api/info` YouTube mengembalikan JSON 503 (BOT_CHECK/PROVIDER_TIMEOUT/DOWNLOAD_FAILED) dalam ~23-30 dtk (bukan 60 dtk); Facebook tetap 200 (~1-5 dtk). YouTube 200 belum terverifikasi: IP VPS kena bot-check langsung dan refresh proksi publik hanya meloloskan 0-1 proksi dari ~140 kandidat hidup (proksi publik cepat mati/kena 429). Perlu cookies YouTube baru atau proksi stabil untuk pemulihan penuh.

### Update v1.7.0 — hardening operasional

- **Cookie Facebook**: monitor memeriksa `FACEBOOK_COOKIES_FILE` (`c_user`, `xs`, umur file <= `COOKIE_MAX_AGE_DAYS`), alert 24 jam bila env diisi tetapi file hilang/tidak lengkap/kedaluwarsa. Bot `/status` menampilkan status cookie Facebook.
- **Kuota**: `cleanup.sh` menghapus file tertua (LRU) sampai data <= 70% `STORAGE_LIMIT_GB`; monitor alert di 75% (dedupe 12 jam) dan 90% (dedupe 6 jam); bot (`storageFull`) dan provider (`storageBlocked` → `STORAGE_FULL`, HTTP 503) menolak unduhan baru di atas `STORAGE_GUARD_PCT` (default 90%). `api/download.ts` memetakan `STORAGE_FULL` ke pesan ramah.
- **Antrean & batas chat**: `BOT_HOURLY_LIMIT` (default 10) unduhan per jam per chat; pesan posisi antrean; job tetap serial.
- **Riwayat health check**: monitor menulis `/run/kinosave/health-history.json` (24 jam, maks 2000 entri: key, ok, ms, at); bot `/status` menampilkan status terakhir, waktu respons, dan persentase 24 jam per platform.
- **Skor proksi**: `server.mjs` dan `bot.mjs` menyimpan statistik sukses/gagal/waktu per proksi; pemilihan: proksi stabil di depan, sisanya urut skor (success rate + latensi), cooldown tetap berlaku.
- **PWA**: `public/manifest.webmanifest` (share_target GET `title/text/url`), `public/sw.js` (tanpa cache), ikon 192/512, link manifest di `index.html`. `Conten.tsx` membaca parameter share/`?url=` saat mount.
- **Batch link**: web (`Conten.tsx`: textarea, `extractLinks`, hasil berupa daftar `results`) dan bot (`extractLinks`, `handleBatch`) menerima maksimal 5 link per pesan. Web memproses berurutan dengan format/kualitas terpilih; bot memakai video 720p 30fps atau audio 128 kbps.
- **Update yt-dlp**: `deploy/vps/update-ytdlp.sh`, subperintah `kinosave-ctl update-ytdlp`, dijadwalkan mingguan oleh watchdog (interval `YTDLP_UPDATE_INTERVAL`). Mengunduh `yt-dlp_linux` rilis terbaru, cek versi, ganti atomik, uji `Ws_R9j2wfig` via `/api/info` (curl 150 dtk), rollback bila gagal; lock `/dev/shm/kinosave-ytdlp-update.lock`; stamp diset di awal agar watchdog tidak meluncurkan instance ganda. Insiden 2026-12-25: beberapa instance `yt-dlp -U` bersamaan merusak biner; biner dipulihkan dari rilis resmi dan skrip diperbaiki memakai lock + ganti atomik.
- **Backup**: `deploy/vps/backup-config.sh`, subperintah `kinosave-ctl backup`, dijadwalkan mingguan (`BACKUP_INTERVAL`), lock `/dev/shm/kinosave-backup.lock`. Menulis arsip `.tar.gz.enc` AES-256-CBC PBKDF2 ke `/root/kinosave-backups/`, rotasi 7, kunci `/root/.kinosave/backup.key` (`chmod 600`). Kunci wajib disalin ke luar VPS. Dokumen restore ada di README.
- **Deploy VPS**: `bot.mjs`, `monitor.mjs`, `server.mjs`, skrip `bin/` (termasuk `kinosave-ctl` di `/usr/local/bin`) sudah dipasang dan layanan restart. Uji: health check 4 platform OK (YouTube 34 dtk, TikTok 3.9 dtk, Instagram 4.6 dtk, Facebook 4.4 dtk), backup & update-ytdlp berjalan, 13 tes unit lulus, `npm run build` lulus.

### Update v1.6.2 — dukungan Facebook

- **Platform**: tambah Facebook (`facebook.com`, `www.`, `m.`, `web.`, `mbasic.facebook.com`, `fb.watch`) di web (`api/download.ts`, `api/info.ts`, `src/Conten.tsx`), bot (`bot.mjs`), dan provider (`server.mjs`).
- **Unduhan**: Facebook diperlakukan seperti Instagram/TikTok: cookies biasa (`COOKIES_FILE`) atau `FACEBOOK_COOKIES_FILE` bila diisi, tanpa proksi egress YouTube. Bila metadata gagal, bot memakai pilihan default 1080/720/480/360 dan web memakai default sosial.
- **UI**: label platform `Facebook`, penanda riwayat `FB` (warna biru), pesan bantuan/validasi menyebut Facebook.
- **Tes**: `bot.test.mjs` menguji deteksi `www.facebook.com/watch`, `fb.watch`, `m.facebook.com`.
- **Monitor**: health check Facebook ditambahkan dengan video publik NASA en español (`facebook.com/NASAes/videos/orion/1478111223521759`, 11 dtk, 720/1080/1440p); alert hanya setelah 2 kali gagal beruntun dan dedupe 12 jam, plus log info gagal diabaikan agar tidak memicu alert palsu.

### Update v1.6.0 — egress stabil (proksi ISP/residensial) sebagai prioritas

- **Proksi stabil**: provider (`server.mjs`) dan bot (`bot.mjs`) membaca `YOUTUBE_STABLE_PROXY` (satu URL proxy, boleh berisi `user:pass@`) atau file `YOUTUBE_STABLE_PROXY_FILE` (default `/opt/kinosave/youtube-stable-proxy.txt`, satu proksi per baris, disarankan `chmod 600`). Proksi stabil selalu dicoba lebih dulu, lalu proksi publik sebagai cadangan, lalu koneksi langsung.
- **Refresh publik**: `youtube-proxy-refresh.sh` melewati refresh proksi publik bila proksi stabil terpasang (log `proksi stabil terpasang; refresh proksi publik dilewati`). Daftar publik lama tetap menjadi cadangan sampai dihapus.
- **Keamanan**: kredensial proxy disamarkan (`user:pass@` → `***@`) di log bot dan provider. `/status` hanya menampilkan host proksi stabil, bukan URL/kata sandi.
- **Rekomendasi layanan**: proxy ISP/residensial statis (mis. IPRoyal) memberi satu IP egress tetap yang jarang kena bot-check YouTube. Setelah pengguna mendapat URL proxy, isi `YOUTUBE_STABLE_PROXY` di `/opt/kinosave/kinosave.env` (atau tulis ke file stabil) lalu `kinosave-ctl restart`; cek `/status` menampilkan `🔒 Proksi stabil: terpasang (host:port)`.
- **Uji**: 10 tes unit lulus (termasuk urutan proksi stabil dan penyamaran kredensial). Di VPS belum ada kredensial proksi stabil; `/status` menampilkan `belum diatur`.
- **Validasi calon proksi stabil**: `deploy/vps/check-stable-proxy.sh` (dipasang di `/opt/kinosave/bin/`, perintah `kinosave-ctl check-proxy [url]`) mengecek format URL, koneksi ke `youtube.com/generate_204` lewat proksi, lalu validasi yt-dlp (`web_safari,visionos` + PO token, tanpa cookies) pada `Ws_R9j2wfig`. Hanya membaca, tidak mengubah layanan/daftar proksi. Exit 0 = `PASS`, exit 1 = `FAIL`; kredensial disamarkan. Tanpa argumen membaca env `YOUTUBE_STABLE_PROXY` atau file stabil.

### Update v1.5.3 — fallback berlapis, cleanup, status proksi, info ukuran, tes

- **Fallback berlapis YouTube di bot**: tiap proksi dicoba dengan dua set client (`web_safari,visionos` lalu `visionos,web_safari`); proksi di-cooldown 5 menit hanya bila semua varian gagal. Setelah proksi habis, bot mencoba koneksi langsung dengan set client lain. Tiap percobaan dicatat di `bot.log`.
- **Bersih-bersih otomatis**: tiap 30 menit bot menghapus folder job di `/var/tmp/kinosave-bot` yang lebih tua dari 2 jam (folder job aktif dilewati) dan membuang entri `bot-last-jobs.json` yang lebih tua dari 7 hari, termasuk saat start.
- **`/status` proksi**: menampilkan jumlah proksi aktif dan yang cooldown, waktu daftar diperbarui, perkiraan refresh berikutnya (dari `/dev/shm/kinosave-last-proxy-refresh` dan `PROXY_REFRESH_INTERVAL`), serta peringatan bila proksi kosong.
- **Info format dan perkiraan ukuran**: `/api/info` (`server.mjs`) kini mengembalikan `sizes` (perkiraan MB per resolusi dari filesize/bitrate format video + audio) dan `duration`. Bot menampilkan durasi, `Format: MP4 (H.264/AAC)`, label tombol seperti `720p · ±4.6 MB`, label audio `128 kbps · ±0.9 MB`, dan mengulang perkiraan ukuran di layar FPS. Bila metadata gagal, label kembali polos.
- **Tes unit** (`deploy/vps/bot.test.mjs`, `npm run test:bot`): platform/link, `friendlyError`, `rememberJob`/`errorMsgId`, prune job & temp, pemilihan proksi/cooldown, label ukuran, status proksi. 8 tes lulus.
- **Uji bot nyata** `Ws_R9j2wfig`: tombol `360p · ±1.1 MB`, `480p · ±1.8 MB`, `720p · ±4.6 MB`, `1080p · ±8.1 MB`; pilih 720p/60fps → sukses 11:39Z (1.3 MB, 131 s, proksi percobaan 1); `/var/tmp/kinosave-bot` kosong.

### Update v1.5.2 — `/retry` hapus pesan error lama otomatis

- **Masalah**: setelah `/retry` berhasil, pesan error lama tetap ada di chat dan harus dihapus manual.
- **Solusi**: bot menyimpan `errorMsgId` pesan error per chat di `/run/kinosave/bot-last-jobs.json` (dipertahankan saat job diulang). Saat job berhasil, bot memanggil `deleteMessage` untuk pesan error lama itu (bila berbeda dari pesan status), lalu mengosongkan `errorMsgId`.
- **Uji**: proksi dikosongkan sementara → `Ws_R9j2wfig` 720p/60fps gagal bot-check (error tersimpan, `errorMsgId: 252`) → proksi dipulihkan → `/retry` sukses 11:09Z (video 0:18, 1.3 MB terkirim) → pesan error 18:04 hilang otomatis dari chat; `/var/tmp/kinosave-bot` kosong.

### Update v1.5.1 — proksi egress YouTube (tanpa ganti cookies)

- **Masalah**: IP VPS Altare (`172.241.7.163`) sering kena bot-check YouTube; PO token saja belum cukup untuk video uji `Ws_R9j2wfig`. User minta cara yang benar-benar bisa mengunduh tanpa ganti cookies.
- **Egress proksi**: provider (`server.mjs`) dan bot (`bot.mjs`) kini membaca `/opt/kinosave/youtube-proxies.txt` (atau env `YOUTUBE_PROXY_FILE` / `YOUTUBE_PROXY`). Bila ada proksi, unduhan/metadata YouTube langsung memakai `yt-dlp --proxy <proksi>` dengan `player_client=web_safari,visionos;fetch_pot=always` (tanpa cookies, HLS); bila proksi gagal, proksi berikutnya dicoba lalu fallback ke koneksi langsung dengan urutan client lain. Proksi yang berhasil dipindah ke depan; proksi gagal di-cooldown 5 menit. TikTok/Instagram tetap langsung + cookies biasa.
- **Refresh proksi**: `deploy/vps/youtube-proxy-refresh.sh` → `/opt/kinosave/bin/youtube-proxy-refresh.sh` mengumpulkan proksi publik, cek koneksi YouTube (`generate_204`), lalu validasi dengan yt-dlp `web_safari` + PO token pada `Ws_R9j2wfig`; daftar valid ditulis atomik. Watchdog `kinosave-ctl` menjalankannya di latar belakang tiap 1 jam (lock `/dev/shm/kinosave-proxy-refresh.lock`, log `/var/log/kinosave/proxy-refresh.log`, temp dibersihkan otomatis).
- **Bot & web**: `downloadMedia` bot untuk YouTube tidak lagi memakai `--cookies`; memakai PO token + proksi yang sama dengan provider. Timeout `/api/info` bot dan adapter Vercel (`api/info.ts`) dinaikkan ke 60 s karena metadata lewat proksi bisa 15-25 s.
- **Uji**: tanpa cookies, `Ws_R9j2wfig` berhasil diunduh 720p (format HLS 300) lewat proksi; `/api/info` dan `/api/download` (web/API) serta jalur bot diuji ulang.

### Update v1.5.0 — YouTube tanpa ganti cookies (PO Token)

- **Masalah**: cookies YouTube di VPS terus dilaporkan `no longer valid` (dirotasi YouTube) sehingga bot-check muncul lagi. User minta solusi tanpa ganti-ganti cookies.
- **PO Token provider**: `bgutil-ytdlp-pot-provider` v2.0.2 dipasang di `/opt/kinosave/bgutil` (Node 22, build `server/build/main.js`) dan plugin-nya di `/root/.config/yt-dlp/plugins/bgutil-ytdlp-pot-provider`. Layanan baru `pot` (port lokal 127.0.0.1:4416) dijalankan watchdog `kinosave-ctl`; harus RUN agar token bisa dibuat.
- **Provider**: untuk YouTube, `--cookies` tidak lagi dipakai (kecuali env `YOUTUBE_COOKIES_FILE` diisi) — cookies tetap untuk Instagram/TikTok. yt-dlp dipanggil dengan `--js-runtimes node --extractor-args "youtube:player_client=visionos,web_safari,tv,web_embedded;fetch_pot=always"`. Client `visionos`/`web_safari` memberi format HLS/HTTPS langsung (sampai 1080p) dengan PO token; `tv` cadangan.
- **Retry bot-check**: bila YouTube tetap membalas `Sign in to confirm you're not a bot`/403, provider mengulang otomatis (3 percobaan tambahan, jeda 2 s) dengan PO token baru dan urutan client berbeda (`visionos`, `web_safari`, `tv`, `mweb`, `web`). Pesan akhir tetap `BOT_CHECK`.
- **Uji**: tanpa cookies, unduhan `dQw4w9WgXcQ` 1080p sukses (h264/aac 1920x1080 25fps, 84 MB) dan `/api/info` lolos untuk sebagian video. Namun IP VPS Altare masih sering kena bot-check YouTube (video uji `Ws_R9j2wfig`, `kJQP7kiw5Fk` gagal walau sudah retry) — ini pembatasan IP, bukan cookies. Proxy WARP (`warp-plus` 1.2.6) sudah dicoba tetapi koneksi UDP diblokir di VPS. Jika tetap gagal, perlu egress IP lain (proxy) atau tunggu blokir IP mereda.
- **Storage**: `/opt/kinosave/bgutil` setelah `npm prune --omit=dev` ±97 MB; total `/opt/kinosave` ±207 MB (masih jauh di bawah kuota 15 GB).

### Update v1.4.9 — keyboard menu cepat di bot

- `/start`, `/menu`, `/help` sekarang mengirim keyboard menu cepat persisten di bawah kolom pesan (placeholder `Pilih menu cepat...`) dengan tombol `⬇️ Download Video`, `🎵 Download Audio`, `📊 Status Server`, `🔁 Ulangi Terakhir`.
- Tombol langsung bekerja tanpa mengetik perintah: mode video/audio → bot minta link; Status Server → laporan `buildStatus()`; Ulangi Terakhir → `retryLast()` (logika `/retry`, termasuk simpan pilihan terakhir 7 hari). Pesan inline lama tetap kompatibel lewat `handleCallback`.

### Update v1.4.8 — hardening lock & anti-proses yatim

- **Tinjauan lock abstract socket & fallback `pgrep`**: lock bot/monitor tidak butuh disk. `kinosave-ctl` kini memvalidasi PID di file terhadap cmdline asli di `/proc/<pid>/cmdline` (regex anchored, hanya cocok proses layanan itu) sebelum percaya; PID basi/daur ulang diabaikan dan fallback `pgrep` anchored dipakai. Ini juga mencegah `stop` membunuh proses lain yang kebetulan memakai PID sama (diuji: proses `sleep` yang PID-nya ditulis ke `bot.pid` tetap hidup).
- **Anti-proses yatim**: layanan dijalankan dalam sesi/process group sendiri (`setsid`), dan `stop_one` mengirim sinyal ke seluruh group, menunggu sampai tidak ada proses hidup di group, lalu `KILL` sisa group sebelum lanjut. Diuji saat unduhan TikTok aktif: setelah restart tidak ada `yt-dlp`/`ffmpeg` yang tertinggal. `stop_watchdog` memakai regex watchdog anchored dan hanya membunuh process group sendiri.
- **Anti-balapan**: `start|stop|restart|restart-api|ensure|autostart` diserialkan dengan `flock` di `/dev/shm/kinosave-ctl.lock`; lock watchdog dipindah ke `/dev/shm/kinosave-watchdog.lock`. Uji: restart berurutan (4x), dua restart bersamaan, dua `autostart` bersamaan, PID file dihapus/dikosongkan (simulasi disk penuh), `kill -9` bot — hasil akhir selalu 1 watchdog, 1 api, 1 bot, 1 monitor, 1 tunnel; `stop` menyisakan 0 proses; `start` kembali 1 tiap layanan.

### Update v1.4.7 — gagal cepat saat disk penuh

- Retry otomatis ENOSPC di provider (`server.mjs`) dan bot (`bot.mjs`) dihapus. Saat yt-dlp gagal karena ruang penuh (`ENOSPC`, `Could not create temporary directory`, `Failed to extract`), job langsung gagal dengan pesan `Ruang disk server sedang penuh. Coba lagi beberapa saat.` (provider: `SERVER_STORAGE`). Pengulangan diserahkan ke user lewat `/retry`. Retry khusus bot-check YouTube tetap ada.
- `start_watchdog` tidak lagi memanggil `ensure_all` (watchdog loop yang menjalankan), sehingga `cloudflared` tidak start dua kali saat restart. Uji setelah restart: 1 watchdog, 1 api, 1 bot, 1 monitor, 1 tunnel; `/api/info` TikTok 200; unduhan bot TikTok 1080p sukses (1,9 MB, 9 dtk).

### Update v1.4.6 — ruang disk host tidak lagi memblokir job

- **Masalah lanjutan 2026-12-23 ±08:27 UTC**: alert `penyimpanan hampir penuh (data 0 MB / batas 8.0 GB, ruang host 0 MB)` lalu bot menolak job TikTok (`DISK_FULL`) dan `info gagal: Download gagal di server` (`Could not create temporary directory!`). Penyebab: overlay disk host bersama diisi container lain sampai sisa 0–180 MB dan naik-turun cepat; kuota VPS tetap 3.51/15 GiB. Gate ruang host di bot dan alert monitor berbasis ruang host hanya menimbulkan pesan palsu karena data KinoSave 0 MB.
- **Perbaikan**: bot dan monitor hanya memeriksa data KinoSave terhadap `STORAGE_LIMIT_GB`; cek/alert ruang host dihapus. Saat yt-dlp gagal karena ruang penuh (`ENOSPC`, `Could not create temporary directory`, `Failed to extract entry`), provider mencoba ulang 3 kali (jeda 2 s, 4 s) dan bot 3 kali (jeda 3 s, 6 s), lalu error diklasifikasikan `SERVER_STORAGE` dengan pesan `Ruang disk server sedang penuh. Coba lagi beberapa saat.`. `info gagal:` di `bot.log` tidak lagi memicu alert log monitor.
- **`/retry`**: pilihan job disimpan sebelum cek penyimpanan, jadi percobaan yang gagal karena disk penuh tetap bisa diulang dengan `/retry`.
- **Tahan disk penuh**: saat disk 0 byte, `kinosave-ctl` gagal menulis file PID/log sehingga watchdog menyalakan bot/monitor/api berulang (sempat ada 6 bot + 6 monitor + 6 tunnel) dan cleanup berulang tiap 10 s. Perbaikan: lock bot/monitor memakai abstract socket Linux (`\0kinosave-bot`, `\0kinosave-monitor`) yang tidak butuh disk; `kinosave-ctl` memeriksa proses lewat `pgrep` bila file PID kosong/gagal ditulis, dan penanda cleanup pindah ke `/dev/shm/kinosave-last-cleanup`. Uji setelah perbaikan: 1 watchdog, 1 api, 1 bot, 1 monitor, 1 tunnel; instance kedua langsung keluar; `/api/info` dan unduhan TikTok `https://vt.tiktok.com/ZSGT2KuJa/` 1080p 30fps sukses (7,2 MB). Sisa ruang host tetap berfluktuasi 0–1,9 GB karena dipakai container lain; bila 0 byte, job bisa gagal dengan pesan `Ruang disk server sedang penuh.`

### Update v1.4.5 — `/tmp` penuh & `/retry`

- **Insiden 2026-12-23 ±08:15 UTC**: yt-dlp gagal dengan `OSError: [Errno 28] No space left on device`, `Failed to extract entry` dan `Could not create temporary directory`. Penyebab: `/tmp` di VPS adalah tmpfs 100 MB, sedangkan yt-dlp (binary PyInstaller 41 MB) mengekstrak ±110 MB per run ke `/tmp`; sisa folder `_MEI*` dari run yang gagal/terbunuh membuat `/tmp` penuh (112 MB).
- **Perbaikan**: `TMPDIR=/opt/kinosave/tmp` di `kinosave.env` (folder di overlay dengan kuota VPS), sisa `_MEI*` dihapus, dan `cleanup.sh` membersihkan `/opt/kinosave/tmp` serta `/tmp/_MEI*` yang lebih dari 2 jam. Batas ruang host minimum diturunkan ke 64 MB agar ruang host bersama yang berfluktuasi tidak memblokir job.
- **Monitor ganda**: dua proses `monitor.mjs` sempat jalan bersamaan (race watchdog/restart) sehingga alert terkirim dua kali. Bot dan monitor kini memakai lock file (`/run/kinosave/bot.lock`, `/run/kinosave/monitor.lock`); alert disk di-dedupe 6 jam di state file.
- **Bot `/retry`**: perintah `/retry` mengulang unduhan terakhir chat itu dengan URL, platform, mode, resolusi, dan fps/bitrate yang sama. Pilihan terakhir disimpan di `/run/kinosave/bot-last-jobs.json` (berlaku 7 hari) sehingga tetap ada setelah bot restart. Pesan gagal juga menampilkan saran `Ketik /retry untuk coba lagi.`

### Update v1.4.4 — cek penyimpanan tidak salah `DISK_FULL`

- **Penyebab insiden 2026-12-23 08:08 UTC**: bot menolak job (`Error: DISK_FULL`) padahal panel VPS menunjukkan 3.51 GiB dari 15 GiB terpakai. Di dalam VPS, `df`/`statfsSync` membaca overlay host bersama (3.5 TB, sisa ±2.1 GB), bukan kuota VPS. Bot membandingkan sisa host itu dengan batas 3 GB sehingga mengira disk penuh.
- **Perbaikan**: bot, monitor, dan laporan cleanup tidak lagi memakai sisa disk host sebagai ukuran utama. Batas baru = pemakaian data KinoSave (`/opt/kinosave/downloads` + `/var/tmp/kinosave-bot` + `/var/log/kinosave`) terhadap `STORAGE_LIMIT_GB` (default 8 GB). Job ditolak hanya jika data melewati batas atau ruang host < 256 MB. `/status` bot menampilkan `Penyimpanan KinoSave: X MB dari batas 8.0 GB`; monitor memakai aturan yang sama; laporan cleanup mengganti `Disk bebas` dengan `Data KinoSave: X / 8 GB`.

### Update v1.4.3 — cookies bot aman & alert lebih tenang

- **Bot tidak lagi merusak cookies**: `bot.mjs` menyalin `COOKIES_FILE` ke file sementara per percobaan yt-dlp (di folder job) dan menghapusnya; file utama `/root/.kinosave/cookies.txt` tidak berubah. Penyebab insiden 2026-12-23: file cookies di VPS tinggal 17 cookie (tanpa `SID`, `__Secure-1PSID`, `LOGIN_INFO`) sehingga YouTube bot-check; cookies lengkap (24 cookie) sudah direstore ke VPS. `/api/info` `ErKahzSC-ck` sempat normal setelah restore, lalu yt-dlp mendeteksi sesi cookies sudah dirotasi (`The provided YouTube account cookies are no longer valid`), jadi masih perlu ekspor ulang cookies dari jendela privat baru.
- **Retry jaringan Telegram**: `tg()` di bot mengulang hingga 3 kali (jeda 1 s, 2 s) untuk error jaringan sementara pada panggilan JSON (`fetch failed`, timeout, ECONNRESET, dll.); upload file (FormData) tidak diulang.
- **Filter monitor**: baris `info gagal: ...` (bot-check/error jaringan) dan `update error: ... fetch failed` di `bot.log` diabaikan monitor; alert layanan tetap berjalan.
