#!/usr/bin/env bash
# Uji asap KinoSave: panggil /api/info untuk video uji tetap, tulis log, dan
# kirim ringkasan ke Telegram hanya bila ada yang gagal.
# Dijalankan watchdog tiap 24 jam (kinosave-ctl smoke) atau manual.
set -u
export PATH=/opt/kinosave/node/bin:/usr/local/bin:/usr/bin:/bin
ENV_FILE=/opt/kinosave/kinosave.env
LOG=/var/log/kinosave/smoke-test.log
if [ -f "$ENV_FILE" ]; then set -a; . "$ENV_FILE"; set +a; fi
API="http://127.0.0.1:${PORT:-9001}"
mkdir -p "$(dirname "$LOG")" 2>/dev/null || true
if [ -f "$LOG" ] && [ "$(stat -c %s "$LOG" 2>/dev/null || echo 0)" -gt 262144 ]; then : > "$LOG"; fi

# Tunggu API siap (mis. tepat setelah restart) sebelum menguji.
for _ in $(seq 1 20); do
  if curl -fsS -m 3 "$API/api/health" -H "Authorization: Api-Key ${LOCAL_DOWNLOAD_API_KEY:-}" >/dev/null 2>&1; then break; fi
  sleep 1
done

TESTS=(
  "youtube|https://www.youtube.com/watch?v=Ws_R9j2wfig"
  "youtube-30fps|https://www.youtube.com/watch?v=ysz5S6PUM-U"
  "tiktok|https://www.tiktok.com/@tiktok/video/7106594312292453675"
  "instagram|https://www.instagram.com/reel/Dfjx7zNBeyD/"
)

failed=0
lines=""
for entry in "${TESTS[@]}"; do
  name="${entry%%|*}"
  url="${entry#*|}"
  body=$(curl -sS -m 90 -X POST "$API/api/info" \
    -H "Content-Type: application/json" \
    -H "Authorization: Api-Key ${LOCAL_DOWNLOAD_API_KEY:-}" \
    -d "{\"url\":\"$url\"}" 2>/dev/null || true)
  check=$(printf '%s' "$body" | node -e '
let raw = ""
process.stdin.on("data", (d) => { raw += d }).on("end", () => {
  try {
    const j = JSON.parse(raw)
    if (j.error) { console.log("FAIL " + (j.code || "ERROR") + " " + String(j.error).slice(0, 80)); return }
    const res = Array.isArray(j.resolutions) ? j.resolutions.length : 0
    const fps = Object.values(j.fpsByRes || {}).flat().length
    if (!res) { console.log("FAIL NO_RES"); return }
    const needFps = !/^youtube/.test(process.argv[1])
    if (needFps && !fps) { console.log("FAIL NO_FPS res=" + res); return }
    console.log("PASS res=" + res + " fps=" + fps)
  } catch {
    console.log("FAIL BAD_JSON " + raw.slice(0, 60))
  }
})' "$name")
  echo "$(date -u +%FT%TZ) $name $check" >> "$LOG"
  lines="$lines$name: $check"$'\n'
  case "$check" in
    PASS*) ;;
    *) failed=$((failed + 1)) ;;
  esac
done

if [ "$failed" -gt 0 ] && [ -n "${TELEGRAM_BOT_TOKEN:-}" ] && [ -n "${ALERT_CHAT_ID:-}" ]; then
  msg=$(printf '🧪 KinoSave uji asap: %s dari %s gagal\n\n%b' "$failed" "${#TESTS[@]}" "$lines")
  curl -fsS -m 15 -X POST "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage" \
    --data-urlencode "chat_id=${ALERT_CHAT_ID}" \
    --data-urlencode "text=${msg}" \
    --data-urlencode 'disable_web_page_preview=true' >/dev/null 2>&1 || true
fi

echo "$(date -u +%FT%TZ) selesai: gagal=$failed dari ${#TESTS[@]}" >> "$LOG"
if [ "$failed" -eq 0 ]; then echo "smoke ok (${#TESTS[@]}/${#TESTS[@]})"; else echo "smoke gagal: $failed dari ${#TESTS[@]}"; fi
exit 0
