#!/usr/bin/env bash
# Backup konfigurasi KinoSave (env, cookies, proksi, skrip layanan) terenkripsi AES-256.
# Dijalankan watchdog (7 hari sekali), atau manual: kinosave-ctl backup [force]
# Kunci ada di $KEY_FILE (chmod 600). Simpan salinan kunci di tempat aman terpisah;
# tanpa kunci, file backup tidak bisa dibuka.
set -u
BACKUP_DIR=${BACKUP_DIR:-/root/kinosave-backups}
KEY_FILE=${BACKUP_KEY_FILE:-/root/.kinosave/backup.key}
KEEP=${BACKUP_KEEP:-7}
STAMP=/dev/shm/kinosave-last-backup
INTERVAL=${BACKUP_INTERVAL:-604800}
LOG=/var/log/kinosave/backup.log

log() { echo "$(date -u +%FT%TZ) $*" >> "$LOG" 2>/dev/null || true; }
mkdir -p "$BACKUP_DIR" "$(dirname "$LOG")" 2>/dev/null || true
chmod 700 "$BACKUP_DIR" 2>/dev/null || true
if [ -f "$LOG" ] && [ "$(stat -c %s "$LOG" 2>/dev/null || echo 0)" -gt 262144 ]; then : > "$LOG" 2>/dev/null || true; fi

# Satu instance saja: cegah dua backup identik saat watchdog dan perintah manual bersamaan.
exec 9>>/dev/shm/kinosave-backup.lock 2>/dev/null || exit 0
flock -n 9 2>/dev/null || exit 0
now=$(date +%s)
last=0
[ -f "$STAMP" ] && last=$(cat "$STAMP" 2>/dev/null || echo 0)
case "$last" in ''|*[!0-9]*) last=0;; esac
if [ "${1:-}" != "force" ] && [ $((now - last)) -lt "$INTERVAL" ]; then exit 0; fi
# Tandai langsung agar watchdog tidak meluncurkan instance baru selama proses berjalan.
date +%s > "$STAMP" 2>/dev/null || true

if [ ! -s "$KEY_FILE" ]; then
  mkdir -p "$(dirname "$KEY_FILE")" 2>/dev/null || true
  if ! openssl rand -base64 32 > "$KEY_FILE" 2>/dev/null; then
    log "gagal membuat kunci backup di $KEY_FILE"
    exit 1
  fi
  chmod 600 "$KEY_FILE" 2>/dev/null || true
fi

FILES=""
add_file() { [ -e "$1" ] && FILES="$FILES ${1#/}"; }
add_file /opt/kinosave/kinosave.env
add_file /opt/kinosave/youtube-proxies.txt
add_file /opt/kinosave/youtube-stable-proxy.txt
add_file /opt/kinosave/deploy/ytdlp/server.mjs
add_file /opt/kinosave/bot/bot.mjs
add_file /opt/kinosave/bot/monitor.mjs
add_file /opt/kinosave/bin/cleanup.sh
add_file /opt/kinosave/bin/update-ytdlp.sh
add_file /opt/kinosave/bin/backup-config.sh
add_file /opt/kinosave/bin/youtube-proxy-refresh.sh
add_file /opt/kinosave/bin/check-stable-proxy.sh
for f in /root/.kinosave/*.txt; do add_file "$f"; done
if [ -z "${FILES// /}" ]; then
  log "tidak ada file untuk dibackup"
  exit 1
fi

out="$BACKUP_DIR/kinosave-$(date -u +%Y%m%d-%H%M%S).tar.gz.enc"
if ! tar -czf - -C / $FILES 2>/dev/null | openssl enc -aes-256-cbc -pbkdf2 -salt -pass file:"$KEY_FILE" -out "$out" 2>/dev/null; then
  rm -f "$out" 2>/dev/null || true
  log "backup gagal"
  exit 1
fi
chmod 600 "$out" 2>/dev/null || true
ls -1t "$BACKUP_DIR"/kinosave-*.tar.gz.enc 2>/dev/null | tail -n +$((KEEP + 1)) | while IFS= read -r old; do rm -f -- "$old" 2>/dev/null || true; done
date +%s > "$STAMP" 2>/dev/null || true
log "backup ok: $(basename "$out") ($(stat -c %s "$out" 2>/dev/null || echo 0) bytes, $(printf '%s\n' $FILES | wc -l) item)"
