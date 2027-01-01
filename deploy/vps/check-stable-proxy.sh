#!/usr/bin/env bash
# Validasi calon proksi stabil KinoSave TANPA mengubah layanan/daftar proksi.
# Alur: cek format -> cek koneksi YouTube (generate_204) -> validasi yt-dlp
# (web_safari + PO token, tanpa cookies) pada video uji Ws_R9j2wfig.
# Pakai:
#   check-stable-proxy.sh                       # baca env / file stabil
#   check-stable-proxy.sh 'http://user:pass@host:port'
#   check-stable-proxy.sh /path/ke/file.txt     # satu proksi per baris
# Kredensial disamarkan di semua keluaran. Exit 0 = lolos, 1 = gagal.
set -u
export PATH=/opt/kinosave/node/bin:/usr/local/bin:/usr/bin:/bin
TEST_URL="${PROXY_TEST_URL:-https://www.youtube.com/watch?v=Ws_R9j2wfig}"
TEST_TIMEOUT="${PROXY_TEST_TIMEOUT:-45}"
TMP_ROOT="${TMPDIR:-/opt/kinosave/tmp}"
WORK="$(mktemp -d "$TMP_ROOT/check-proxy.XXXXXX" 2>/dev/null || mktemp -d)"
cleanup() { rm -rf "$WORK" 2>/dev/null || true; }
trap cleanup EXIT

mask() {
  printf '%s' "$1" | sed -E 's#([a-zA-Z0-9]+://)[^[:space:]/@]+@#\1***@#g'
}
host_of() {
  printf '%s' "$1" | sed -E 's#^[a-zA-Z0-9]+://##; s#^[^@]*@##; s#/.*$##'
}

SOURCE=""
if [ $# -ge 1 ] && [ -n "${1:-}" ]; then
  if [ -f "$1" ]; then
    SOURCE="file $1"
    ARG=$(grep -E '^(https?|socks5h?)://[^[:space:]]+$' "$1" 2>/dev/null | grep -v '^#' | head -n 1 || true)
  else
    SOURCE="argumen"
    ARG="$1"
  fi
else
  if [ -n "${YOUTUBE_STABLE_PROXY:-}" ]; then
    SOURCE="env YOUTUBE_STABLE_PROXY"
    ARG="$YOUTUBE_STABLE_PROXY"
  else
    STABLE_FILE="${YOUTUBE_STABLE_PROXY_FILE:-/opt/kinosave/youtube-stable-proxy.txt}"
    SOURCE="file $STABLE_FILE"
    ARG=$(grep -E '^(https?|socks5h?)://[^[:space:]]+$' "$STABLE_FILE" 2>/dev/null | grep -v '^#' | head -n 1 || true)
  fi
fi

if [ -z "$ARG" ]; then
  echo "FAIL: tidak ada proksi stabil (sumber: ${SOURCE:-tidak ada})."
  echo "Pakai: check-stable-proxy.sh 'http://user:pass@host:port'"
  exit 1
fi
if ! printf '%s' "$ARG" | grep -Eq '^(https?|socks5h?)://[^[:space:]]+$'; then
  echo "FAIL: format proksi tidak valid (sumber: $SOURCE)."
  echo "Contoh: http://user:pass@host:port atau socks5://user:pass@host:port"
  exit 1
fi

SAFE="$(mask "$ARG")"
HOST="$(host_of "$ARG")"
echo "Proksi   : $SAFE"
echo "Host     : $HOST"

# 1) Cek koneksi ke YouTube lewat proksi.
code=$(curl -x "$ARG" -s -m 10 -o /dev/null -w '%{http_code}' "https://www.youtube.com/generate_204" 2>/dev/null || true)
if [ "$code" != "204" ]; then
  echo "Koneksi  : GAGAL (HTTP ${code:-000} ke youtube.com/generate_204)"
  echo "HASIL    : FAIL — proksi tidak bisa menjangkau YouTube; jangan dipasang."
  exit 1
fi
echo "Koneksi  : OK (HTTP 204 ke youtube.com/generate_204)"

# 2) Validasi yt-dlp pada video uji.
if [ ! -x /usr/local/bin/yt-dlp ]; then
  echo "yt-dlp    : GAGAL (binary /usr/local/bin/yt-dlp tidak ditemukan)"
  echo "HASIL    : FAIL"
  exit 1
fi
mkdir -p "$WORK/yt-tmp"
out=$(TMPDIR="$WORK/yt-tmp" timeout "$TEST_TIMEOUT" /usr/local/bin/yt-dlp --proxy "$ARG" \
  --js-runtimes node --no-playlist --simulate --socket-timeout 12 --retries 0 --extractor-retries 0 \
  --print "PASS %(height)s|%(format_id)s" \
  --extractor-args "youtube:player_client=web_safari,visionos;fetch_pot=always" \
  --extractor-args "youtubepot-bgutilscript:server_home=/nonexistent" \
  -f "bestvideo[height<=720]+bestaudio/best[height<=720]/best" "$TEST_URL" 2>"$WORK/yt.err" || true)
if printf '%s\n' "$out" | grep -q '^PASS '; then
  info=$(printf '%s\n' "$out" | grep '^PASS ' | head -n 1)
  echo "yt-dlp    : OK ($info) pada $TEST_URL"
  echo "HASIL    : PASS — proksi siap dipakai."
  exit 0
fi
err=$(tail -n 1 "$WORK/yt.err" 2>/dev/null | cut -c1-200)
echo "yt-dlp    : GAGAL pada $TEST_URL${err:+ ($(mask "$err"))}"
echo "HASIL    : FAIL — jangan dipasang dulu."
exit 1
