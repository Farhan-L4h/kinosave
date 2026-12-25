#!/usr/bin/env bash
# KinoSave daily cleanup: hapus temp/download lama, potong log besar, kirim laporan pemakaian ke Telegram.
# Dijalankan otomatis tiap 24 jam oleh watchdog kinosave-ctl (atau manual: kinosave-ctl cleanup).
set -u
KEEP_DOWNLOAD_MIN=60
KEEP_TMP_MIN=120
MAX_LOG_BYTES=2097152
LOG=/var/log/kinosave/cleanup.log
ENV_FILE=/opt/kinosave/kinosave.env
if [ -z "${TELEGRAM_BOT_TOKEN:-}" ] && [ -f "$ENV_FILE" ]; then set -a; . "$ENV_FILE"; set +a; fi
mkdir -p /var/log/kinosave /opt/kinosave/downloads /var/tmp/kinosave-bot /opt/kinosave/tmp

removed_downloads=$(find /opt/kinosave/downloads -type f -mmin +"$KEEP_DOWNLOAD_MIN" -print -delete 2>/dev/null | wc -l)
find /opt/kinosave/downloads -mindepth 1 -type d -empty -delete 2>/dev/null || true

find /var/tmp/kinosave-bot -mindepth 1 -maxdepth 1 -mmin +"$KEEP_TMP_MIN" -exec rm -rf {} + 2>/dev/null || true
# yt-dlp (PyInstaller) mengekstrak ke TMPDIR=/opt/kinosave/tmp; hapus sisa ekstraksi lama.
find /opt/kinosave/tmp -mindepth 1 -maxdepth 1 -mmin +"$KEEP_TMP_MIN" -exec rm -rf {} + 2>/dev/null || true
find /tmp -mindepth 1 -maxdepth 1 -type d -name '_MEI*' -mmin +"$KEEP_TMP_MIN" -exec rm -rf {} + 2>/dev/null || true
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

# Batas kuota KinoSave: bila data di atas 70% batas, hapus file tertua (LRU)
# sampai kembali aman. File baru dari job aktif di temp bot tidak disentuh.
storage_limit_gb=${STORAGE_LIMIT_GB:-8}
limit_bytes=$((storage_limit_gb * 1073741824))
target_bytes=$((limit_bytes * 70 / 100))
data_bytes_now() {
  local a b c
  a=$(dir_bytes /opt/kinosave/downloads)
  b=$(dir_bytes /var/tmp/kinosave-bot)
  c=$(dir_bytes /var/log/kinosave)
  echo $((a + b + c))
}
lru_removed=0
data_now=$(data_bytes_now)
if [ "$data_now" -gt "$target_bytes" ]; then
  while IFS= read -r oldfile; do
    [ -f "$oldfile" ] || continue
    rm -f -- "$oldfile" 2>/dev/null && lru_removed=$((lru_removed + 1))
    data_now=$(data_bytes_now)
    [ "$data_now" -le "$target_bytes" ] && break
  done < <(find /opt/kinosave/downloads -type f -printf '%T@ %p\n' 2>/dev/null | sort -n | cut -d' ' -f2-)
fi
if [ "$data_now" -gt "$target_bytes" ]; then
  while IFS= read -r oldfile; do
    [ -f "$oldfile" ] || continue
    rm -f -- "$oldfile" 2>/dev/null && lru_removed=$((lru_removed + 1))
    data_now=$(data_bytes_now)
    [ "$data_now" -le "$target_bytes" ] && break
  done < <(find /var/tmp/kinosave-bot -type f -mmin +10 -printf '%T@ %p\n' 2>/dev/null | sort -n | cut -d' ' -f2-)
fi
find /opt/kinosave/downloads -mindepth 1 -type d -empty -delete 2>/dev/null || true

dir_bytes() { du -sb "$1" 2>/dev/null | awk '{print $1+0}'; }
human_bytes() {
  awk -v b="${1:-0}" 'BEGIN {
    if (b >= 1073741824) printf "%.2f GB", b / 1073741824;
    else if (b >= 1048576) printf "%.1f MB", b / 1048576;
    else printf "%.0f KB", b / 1024;
  }'
}

download_bytes=$(dir_bytes /opt/kinosave/downloads)
download_files=$(find /opt/kinosave/downloads -type f 2>/dev/null | wc -l)
bot_tmp_bytes=$(dir_bytes /var/tmp/kinosave-bot)
log_bytes=$(dir_bytes /var/log/kinosave)
opt_bytes=$(dir_bytes /opt/kinosave)
storage_limit_gb=${STORAGE_LIMIT_GB:-8}
data_bytes=$((download_bytes + bot_tmp_bytes + log_bytes))

report_sent=0
if [ -n "${TELEGRAM_BOT_TOKEN:-}" ] && [ -n "${ALERT_CHAT_ID:-}" ]; then
  report=$(printf '📊 KinoSave laporan harian\n\nDownloads: %s (%s file)\nTemp bot: %s\nLog: %s\nTotal /opt/kinosave: %s\nData KinoSave: %s / %s GB\nCleanup: %s file dihapus, %s log dipotong, %s file LRU dihapus' \
    "$(human_bytes "$download_bytes")" "$download_files" \
    "$(human_bytes "$bot_tmp_bytes")" \
    "$(human_bytes "$log_bytes")" \
    "$(human_bytes "$opt_bytes")" \
    "$(human_bytes "$data_bytes")" "$storage_limit_gb" \
    "$removed_downloads" "$truncated" "$lru_removed")
  if curl -fsS -m 15 -X POST "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage" \
    --data-urlencode "chat_id=${ALERT_CHAT_ID}" \
    --data-urlencode "text=${report}" \
    --data-urlencode 'disable_web_page_preview=true' >/dev/null 2>&1; then
    report_sent=1
  fi
fi

echo "$(date -u +%FT%TZ) cleanup ok: downloads_dihapus=$removed_downloads lru_dihapus=$lru_removed log_dipotong=$truncated data=$(human_bytes "$data_bytes") report_sent=$report_sent" >> "$LOG"
