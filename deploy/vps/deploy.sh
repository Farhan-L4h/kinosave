#!/usr/bin/env bash
# Pasang kode KinoSave dari repo ke /opt/kinosave dengan backup + rollback otomatis.
# Pemakaian: deploy.sh [dir-repo] [versi]
# Tidak menyentuh kinosave.env, cookies, daftar proksi, atau data pengguna.
set -u
export PATH=/opt/kinosave/node/bin:/usr/local/bin:/usr/bin:/bin
REPO="${1:-$(cd "$(dirname "$0")/../.." && pwd)}"
VERSION="${2:-$(git -C "$REPO" rev-parse --short HEAD 2>/dev/null || echo manual-$(date -u +%Y%m%d%H%M%S))}"
APP=/opt/kinosave
STAMP=$(date -u +%Y%m%d-%H%M%S)
BACKUP="$APP/backups/deploy-$STAMP"
ENV_FILE="$APP/kinosave.env"
mkdir -p "$BACKUP" "$APP/bin" "$APP/bot" "$APP/deploy/ytdlp" || { echo "GAGAL: folder $APP tidak bisa dibuat"; exit 1; }

# sumber|tujuan|mode
FILES=(
  "deploy/ytdlp/server.mjs|$APP/deploy/ytdlp/server.mjs|644"
  "deploy/vps/bot.mjs|$APP/bot/bot.mjs|644"
  "deploy/vps/monitor.mjs|$APP/bot/monitor.mjs|644"
  "deploy/vps/cleanup.sh|$APP/bin/cleanup.sh|755"
  "deploy/vps/update-ytdlp.sh|$APP/bin/update-ytdlp.sh|755"
  "deploy/vps/youtube-proxy-refresh.sh|$APP/bin/youtube-proxy-refresh.sh|755"
  "deploy/vps/check-stable-proxy.sh|$APP/bin/check-stable-proxy.sh|755"
  "deploy/vps/backup-config.sh|$APP/bin/backup-config.sh|755"
  "deploy/vps/kinosave-term|$APP/bin/kinosave-term|755"
  "deploy/vps/smoke-test.sh|$APP/bin/smoke-test.sh|755"
  "deploy/vps/youtube-watch.sh|$APP/bin/youtube-watch.sh|755"
  "deploy/vps/kinosave-ctl|$APP/bin/kinosave-ctl|755"
  "deploy/vps/kinosave-ctl|/usr/local/bin/kinosave-ctl|755"
)

echo "== KinoSave deploy $VERSION ($STAMP)"
echo "== cek sintaks"
for entry in "${FILES[@]}"; do
  IFS='|' read -r src dst mode <<< "$entry"
  if [ ! -f "$REPO/$src" ]; then echo "GAGAL: file $REPO/$src tidak ada"; exit 1; fi
  case "$src" in
    *.mjs) node --check "$REPO/$src" || { echo "GAGAL: sintaks $src"; exit 1; } ;;
    *.sh|*/kinosave-ctl|*/kinosave-term) bash -n "$REPO/$src" || { echo "GAGAL: sintaks $src"; exit 1; } ;;
  esac
done

echo "== backup ke $BACKUP"
i=0
for entry in "${FILES[@]}"; do
  IFS='|' read -r src dst mode <<< "$entry"
  i=$((i + 1))
  if [ -f "$dst" ]; then cp -p "$dst" "$BACKUP/$i-$(basename "$dst")" 2>/dev/null || true; fi
done
if [ -f "$APP/VERSION" ]; then cp -p "$APP/VERSION" "$BACKUP/VERSION" 2>/dev/null || true; fi

echo "== pasang file"
for entry in "${FILES[@]}"; do
  IFS='|' read -r src dst mode <<< "$entry"
  install -m "$mode" "$REPO/$src" "$dst" || { echo "GAGAL: memasang $dst"; exit 1; }
  # Repo di Windows bisa ber-CRLF; skrip shell Linux wajib LF.
  case "$dst" in *.sh|*/kinosave-ctl|*/kinosave-term) sed -i 's/\r$//' "$dst" 2>/dev/null || true ;; esac
done
printf '%s\n' "$VERSION" > "$APP/VERSION"

rollback() {
  echo "== rollback ke versi sebelumnya"
  local j=0 entry
  for entry in "${FILES[@]}"; do
    IFS='|' read -r src dst mode <<< "$entry"
    j=$((j + 1))
    local bak="$BACKUP/$j-$(basename "$dst")"
    if [ -f "$bak" ]; then cp -p "$bak" "$dst" 2>/dev/null || true; fi
  done
  if [ -f "$BACKUP/VERSION" ]; then cp -p "$BACKUP/VERSION" "$APP/VERSION" 2>/dev/null || true; fi
  kinosave-ctl restart >/dev/null 2>&1 || true
}

echo "== restart layanan"
kinosave-ctl restart >/dev/null 2>&1 || true
if [ -f "$ENV_FILE" ]; then set -a; . "$ENV_FILE"; set +a; fi
HEALTH_OK=0
for _ in $(seq 1 30); do
  state=$(kinosave-ctl status 2>/dev/null || true)
  if printf '%s\n' "$state" | grep -q '^watchdog: RUN' \
    && printf '%s\n' "$state" | grep -q '^api: RUN' \
    && printf '%s\n' "$state" | grep -q '^bot: RUN' \
    && printf '%s\n' "$state" | grep -q '^monitor: RUN'; then
    body=$(curl -fsS -m 5 "http://127.0.0.1:${PORT:-9001}/api/health" -H "Authorization: Api-Key ${LOCAL_DOWNLOAD_API_KEY:-}" 2>/dev/null || true)
    if printf '%s' "$body" | grep -q '"ok":true'; then HEALTH_OK=1; break; fi
  fi
  sleep 1
done
if [ "$HEALTH_OK" -ne 1 ]; then
  echo "GAGAL: layanan tidak sehat setelah restart"
  rollback
  exit 1
fi
echo "== selesai: versi $(cat "$APP/VERSION" 2>/dev/null), health OK"
kinosave-ctl status 2>/dev/null || true
