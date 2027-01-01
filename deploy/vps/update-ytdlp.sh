#!/usr/bin/env bash
# Pembaruan yt-dlp mingguan: unduh rilis resmi -> ganti atomik -> uji nyata lewat API lokal -> rollback bila gagal.
# Dijalankan watchdog (7 hari sekali), atau manual: kinosave-ctl update-ytdlp
set -u
export PATH=/opt/kinosave/node/bin:/usr/local/bin:/usr/bin:/bin
ENV_FILE=/opt/kinosave/kinosave.env
LOG=/var/log/kinosave/ytdlp-update.log
STAMP=/dev/shm/kinosave-last-ytdlp-update
LOCK=/dev/shm/kinosave-ytdlp-update.lock
BACKUP_DIR=/opt/kinosave/backups
BACKUP="$BACKUP_DIR/yt-dlp.prev"
INTERVAL=${YTDLP_UPDATE_INTERVAL:-604800}
# Uji pakai TikTok: tidak bergantung pada status blokir YouTube di IP VPS.
TEST_URL=${YTDLP_TEST_URL:-https://www.tiktok.com/@tiktok/video/7106594312292453675}
RELEASE_URL=https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux

log() { echo "$(date -u +%FT%TZ) $*" >> "$LOG" 2>/dev/null || true; }
mkdir -p "$BACKUP_DIR" "$(dirname "$LOG")" 2>/dev/null || true
if [ -f "$LOG" ] && [ "$(stat -c %s "$LOG" 2>/dev/null || echo 0)" -gt 262144 ]; then : > "$LOG" 2>/dev/null || true; fi

# Satu instance saja: cegah beberapa update berjalan bersamaan dan merusak biner.
exec 9>>"$LOCK" 2>/dev/null || exit 0
flock -n 9 2>/dev/null || exit 0

now=$(date +%s)
last=0
[ -f "$STAMP" ] && last=$(cat "$STAMP" 2>/dev/null || echo 0)
case "$last" in ''|*[!0-9]*) last=0;; esac
if [ "${1:-}" != "force" ] && [ $((now - last)) -lt "$INTERVAL" ]; then exit 0; fi
# Tandai langsung agar watchdog tidak meluncurkan instance baru selama proses berjalan.
date +%s > "$STAMP" 2>/dev/null || true

if [ -f "$ENV_FILE" ]; then set -a; . "$ENV_FILE"; set +a; fi
BIN=$(command -v yt-dlp 2>/dev/null || true)
if [ -z "$BIN" ] || [ ! -x "$BIN" ]; then log "yt-dlp tidak ditemukan"; exit 1; fi
before=$("$BIN" --version 2>/dev/null || true)
if [ -z "$before" ]; then
  log "yt-dlp yang terpasang tidak bisa dijalankan; update dibatalkan"
  exit 1
fi

health_check() {
  curl -fsS -m 150 -X POST "http://127.0.0.1:${PORT:-9001}/api/info" \
    -H "Content-Type: application/json" \
    -H "Authorization: Api-Key ${LOCAL_DOWNLOAD_API_KEY:-}" \
    -d "{\"url\":\"$TEST_URL\"}" 2>/dev/null | grep -q '"resolutions":\["'
}

TMP="$BACKUP_DIR/yt-dlp.new.$$"
if ! curl -fsSL -m 240 -o "$TMP" "$RELEASE_URL" 2>/dev/null; then
  rm -f "$TMP" 2>/dev/null || true
  log "gagal mengunduh yt-dlp rilis terbaru; versi ${before} tetap dipakai"
  exit 0
fi
chmod 755 "$TMP" 2>/dev/null || true
newver=$("$TMP" --version 2>/dev/null || true)
if [ -z "$newver" ]; then
  rm -f "$TMP" 2>/dev/null || true
  log "biner yt-dlp baru tidak valid; versi ${before} tetap dipakai"
  exit 0
fi
if [ "$newver" = "$before" ]; then
  rm -f "$TMP" 2>/dev/null || true
  log "yt-dlp sudah versi terbaru (${before}); tidak ada perubahan"
  exit 0
fi

if ! cp -p "$BIN" "$BACKUP" 2>/dev/null; then
  rm -f "$TMP" 2>/dev/null || true
  log "gagal membuat backup $BIN; update dibatalkan"
  exit 1
fi
if ! mv -f "$TMP" "$BIN.new" 2>/dev/null || ! mv -f "$BIN.new" "$BIN" 2>/dev/null; then
  rm -f "$TMP" "$BIN.new" 2>/dev/null || true
  log "gagal memasang yt-dlp ${newver}; versi ${before} tetap dipakai"
  exit 0
fi
chmod 755 "$BIN" 2>/dev/null || true
sleep 1
if health_check; then
  log "yt-dlp ${before} -> ${newver}: update ok, uji ${TEST_URL} PASS"
else
  if cp -p "$BACKUP" "$BIN" 2>/dev/null; then
    if health_check; then
      log "yt-dlp ${before} -> ${newver}: uji GAGAL, rollback ke ${before} (OK)"
    else
      log "yt-dlp ${before} -> ${newver}: uji GAGAL, rollback terpasang tetapi uji masih gagal (cek manual)"
    fi
  else
    log "yt-dlp ${before} -> ${newver}: uji GAGAL dan rollback gagal (cek manual)"
  fi
fi
