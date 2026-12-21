#!/usr/bin/env bash
# KinoSave daily cleanup: hapus temp/download lama dan potong log besar.
# Dijalankan otomatis tiap 24 jam oleh watchdog kinosave-ctl (atau manual: kinosave-ctl cleanup).
set -u
KEEP_DOWNLOAD_MIN=60
KEEP_TMP_MIN=120
MAX_LOG_BYTES=2097152
LOG=/var/log/kinosave/cleanup.log
mkdir -p /var/log/kinosave /opt/kinosave/downloads /var/tmp/kinosave-bot

removed_downloads=$(find /opt/kinosave/downloads -type f -mmin +"$KEEP_DOWNLOAD_MIN" -print -delete 2>/dev/null | wc -l)
find /opt/kinosave/downloads -mindepth 1 -type d -empty -delete 2>/dev/null || true

find /var/tmp/kinosave-bot -mindepth 1 -maxdepth 1 -mmin +"$KEEP_TMP_MIN" -exec rm -rf {} + 2>/dev/null || true
find /tmp /var/tmp -maxdepth 1 -type f \( -name 'kinosave-*' -o -name 'yt-dlp*' \) -mmin +"$KEEP_TMP_MIN" -delete 2>/dev/null || true
find /tmp /var/tmp -maxdepth 1 -type d \( -name 'kinosave-*' -o -name 'yt-dlp*' \) -mmin +"$KEEP_TMP_MIN" -exec rm -rf {} + 2>/dev/null || true
rm -rf /root/.cache/yt-dlp /root/.cache/pip 2>/dev/null || true

truncated=0
for f in /var/log/kinosave/*.log; do
  [ -f "$f" ] || continue
  [ "$f" = "$LOG" ] && continue
  size=$(stat -c %s "$f" 2>/dev/null || echo 0)
  if [ "$size" -gt "$MAX_LOG_BYTES" ]; then
    : > "$f" 2>/dev/null && truncated=$((truncated + 1))
  fi
done

if [ -f "$LOG" ] && [ "$(stat -c %s "$LOG" 2>/dev/null || echo 0)" -gt 524288 ]; then
  : > "$LOG"
fi

echo "$(date -u +%FT%TZ) cleanup ok: downloads_dihapus=$removed_downloads log_dipotong=$truncated disk_free=$(df -h / | awk 'NR==2{print $4}')" >> "$LOG"
