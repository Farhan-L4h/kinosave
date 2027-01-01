#!/usr/bin/env bash
# Refresh daftar proksi egress YouTube KinoSave.
# Dijalankan otomatis oleh watchdog kinosave-ctl (1 jam sekali) atau manual.
# Alur: kumpulkan proksi publik -> cek cepat ke YouTube -> validasi yt-dlp
# (web_safari + PO token, tanpa cookies) pada video uji -> tulis atomik.
set -u
export PATH=/opt/kinosave/node/bin:/usr/local/bin:/usr/bin:/bin
OUT="${YOUTUBE_PROXY_FILE:-/opt/kinosave/youtube-proxies.txt}"
TMP_ROOT="${TMPDIR:-/opt/kinosave/tmp}"
WORK="$TMP_ROOT/yt-proxy-refresh"
LOG="${PROXY_REFRESH_LOG:-/var/log/kinosave/proxy-refresh.log}"
TEST_URL="${PROXY_TEST_URL:-https://www.youtube.com/watch?v=Ws_R9j2wfig}"
MAX_CANDIDATES="${PROXY_MAX_CANDIDATES:-3000}"
PARALLEL_CHECK="${PARALLEL_CHECK:-100}"
PARALLEL_VALIDATE="${PARALLEL_VALIDATE:-8}"
VALIDATE_TIMEOUT="${VALIDATE_TIMEOUT:-40}"
VALIDATE_DEADLINE="${VALIDATE_DEADLINE:-900}"
# Berhenti lebih awal bila sudah cukup proksi valid terkumpul.
TARGET_VALID="${PROXY_TARGET_VALID:-6}"
LOCK=/dev/shm/kinosave-proxy-refresh.lock

exec 9>>"$LOCK" 2>/dev/null || exit 0
flock -n 9 2>/dev/null || exit 0
mkdir -p "$WORK" "$(dirname "$OUT")" "$(dirname "$LOG")" "$TMP_ROOT" 2>/dev/null || true
log() { echo "$(date -u +%FT%TZ) $*" >> "$LOG" 2>/dev/null || true; }
if [ -f "$LOG" ] && [ "$(stat -c %s "$LOG" 2>/dev/null || echo 0)" -gt 262144 ]; then : > "$LOG" 2>/dev/null || true; fi
cleanup() { rm -rf "$WORK" 2>/dev/null || true; }
trap cleanup EXIT

log "mulai refresh proksi YouTube"

# Bila egress stabil sudah terpasang (env YOUTUBE_STABLE_PROXY atau file
# youtube-stable-proxy.txt berisi proksi valid), refresh proksi publik
# dilewati: bot/provider memakai proksi stabil lebih dulu.
STABLE="${YOUTUBE_STABLE_PROXY:-}"
STABLE_FILE="${YOUTUBE_STABLE_PROXY_FILE:-/opt/kinosave/youtube-stable-proxy.txt}"
if [ -z "$STABLE" ] && [ -f "$STABLE_FILE" ]; then
  STABLE=$(grep -E '^(https?|socks5h?)://[^[:space:]]+$' "$STABLE_FILE" 2>/dev/null | grep -v '^#' | head -n 1 || true)
fi
if [ -n "$STABLE" ]; then
  log "proksi stabil terpasang; refresh proksi publik dilewati"
  exit 0
fi

# Proksi yang sudah terbukti diprioritaskan untuk divalidasi ulang.
: > "$WORK/prior.txt"
if [ -f "$OUT" ]; then
  grep -E '^(https?|socks5h?)://[^[:space:]]+$' "$OUT" 2>/dev/null | sort -u > "$WORK/prior.txt" || true
fi

fetch_text() { curl -sL -m 25 "$1" 2>/dev/null | tr -d '\r' || true; }

{
  # prioritas: daftar lama
  cat "$WORK/prior.txt"
  # proxyscrape v4 (http+socks5, timeout koneksi 10 s)
  fetch_text "https://api.proxyscrape.com/v4/free-proxy-list/get?request=display_proxies&protocol=http,socks5&proxy_format=protocolipport&format=text&timeout=10000"
  # proxifly (sudah protocol://ip:port)
  fetch_text "https://raw.githubusercontent.com/proxifly/free-proxy-list/main/proxies/all/data.txt"
  # TheSpeedX
  fetch_text "https://raw.githubusercontent.com/TheSpeedX/PROXY-List/master/http.txt" | sed 's#^#http://#'
  fetch_text "https://raw.githubusercontent.com/TheSpeedX/PROXY-List/master/socks5.txt" | sed 's#^#socks5://#'
  # monosans
  fetch_text "https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/http.txt" | sed 's#^#http://#'
  fetch_text "https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/socks5.txt" | sed 's#^#socks5://#'
} | grep -E '^(https?|socks5h?)://[0-9][^[:space:]]*$' | grep -v '^#' | sort -u > "$WORK/all.txt" 2>/dev/null || true

total=$(wc -l < "$WORK/all.txt" 2>/dev/null || echo 0)
if [ "$total" -eq 0 ]; then
  log "tidak ada kandidat proksi (sumber gagal diunduh); daftar lama dipertahankan"
  exit 0
fi

# Ambil prioritas + sampel acak kandidat baru agar waktu validasi terbatas.
prior_count=$(wc -l < "$WORK/prior.txt" 2>/dev/null || echo 0)
grep -Fxv -f "$WORK/prior.txt" "$WORK/all.txt" > "$WORK/new.txt" 2>/dev/null || cp "$WORK/all.txt" "$WORK/new.txt"
if command -v shuf >/dev/null 2>&1; then
  budget=$(( MAX_CANDIDATES - prior_count )); [ "$budget" -lt 100 ] && budget=100
  shuf -n "$budget" "$WORK/new.txt" 2>/dev/null > "$WORK/sample.txt" || head -n "$budget" "$WORK/new.txt" > "$WORK/sample.txt"
else
  head -n "$MAX_CANDIDATES" "$WORK/new.txt" > "$WORK/sample.txt"
fi
cat "$WORK/prior.txt" "$WORK/sample.txt" 2>/dev/null | sort -u > "$WORK/candidates.txt"
log "kandidat: $(wc -l < "$WORK/all.txt" 2>/dev/null || echo 0) total, $(wc -l < "$WORK/candidates.txt" 2>/dev/null || echo 0) diuji"

cat > "$WORK/quick.sh" <<'SH'
#!/bin/bash
p="$1"
code=$(curl -x "$p" -s -m 6 -o /dev/null -w '%{http_code}' "https://www.youtube.com/generate_204" 2>/dev/null || true)
[ "$code" = "204" ] && echo "$p"
SH
chmod +x "$WORK/quick.sh"
mkdir -p "$WORK/yt-tmp"
timeout 360 xargs -P "$PARALLEL_CHECK" -n 1 "$WORK/quick.sh" < "$WORK/candidates.txt" > "$WORK/alive.txt" 2>/dev/null || true
alive=$(wc -l < "$WORK/alive.txt" 2>/dev/null || echo 0)
log "lolos cek koneksi: $alive proksi"

if [ "$alive" -eq 0 ]; then
  log "tidak ada proksi menjangkau YouTube; daftar lama dipertahankan"
  exit 0
fi

cat > "$WORK/validate.sh" <<SH
#!/bin/bash
p="\$1"
# Hentikan lebih awal bila target proksi valid sudah tercapai.
count=\$(wc -l < "$WORK/working.txt" 2>/dev/null || echo 0)
[ "\${count:-0}" -ge "$TARGET_VALID" ] && exit 0
out=\$(TMPDIR="$WORK/yt-tmp" timeout $VALIDATE_TIMEOUT /usr/local/bin/yt-dlp --proxy "\$p" --js-runtimes node --no-playlist --simulate --socket-timeout 10 --retries 0 --extractor-retries 0 --print "PASS %(height)s|%(format_id)s" --extractor-args "youtube:player_client=web_safari,visionos;fetch_pot=always" --extractor-args "youtubepot-bgutilscript:server_home=/nonexistent" -f "bestvideo[height<=720]+bestaudio/best[height<=720]/best" "$TEST_URL" 2>/dev/null)
if echo "\$out" | grep -q '^PASS '; then
  ( flock 8; echo "\$p" >> "$WORK/working.txt" ) 8>>"$WORK/working.lock"
fi
SH
chmod +x "$WORK/validate.sh"
timeout "$VALIDATE_DEADLINE" xargs -P "$PARALLEL_VALIDATE" -n 1 "$WORK/validate.sh" < "$WORK/alive.txt" > /dev/null 2>&1 || true
sort -u "$WORK/working.txt" -o "$WORK/working.txt" 2>/dev/null || true
valid=$(wc -l < "$WORK/working.txt" 2>/dev/null || echo 0)
log "lolos validasi yt-dlp: $valid proksi"

if [ "$valid" -gt 0 ]; then
  {
    echo "# Proksi egress YouTube KinoSave — diperbarui $(date -u +%FT%TZ)"
    cat "$WORK/working.txt"
  } > "$OUT.tmp.$$" && chmod 644 "$OUT.tmp.$$" && mv -f "$OUT.tmp.$$" "$OUT"
  log "daftar proksi diperbarui ($valid proksi)"
else
  log "tidak ada proksi valid; daftar lama dipertahankan"
fi
