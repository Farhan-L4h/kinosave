#!/usr/bin/env bash
# Pantau /api/info YouTube selama 24 jam (default tiap 15 menit).
# Log: /var/log/kinosave/youtube-watch.log; ringkasan dikirim ke Telegram di akhir.
# Override untuk uji singkat: YOUTUBE_WATCH_DURATION=10 YOUTUBE_WATCH_INTERVAL=2
set -u
export PATH=/opt/kinosave/node/bin:/usr/local/bin:/usr/bin:/bin
APP_DIR=/opt/kinosave
ENV_FILE=/opt/kinosave/kinosave.env
LOG=/var/log/kinosave/youtube-watch.log
LOCK=/dev/shm/kinosave-youtube-watch.lock
DURATION=${YOUTUBE_WATCH_DURATION:-86400}
INTERVAL=${YOUTUBE_WATCH_INTERVAL:-900}
URL=${YOUTUBE_WATCH_URL:-https://www.youtube.com/watch?v=Ws_R9j2wfig}
if [ -f "$ENV_FILE" ]; then set -a; . "$ENV_FILE"; set +a; fi
mkdir -p "$(dirname "$LOG")"
exec 9>>"$LOCK" || exit 1
flock -n 9 || { echo "$(date -u +%FT%TZ) watch sudah berjalan" >> "$LOG"; exit 0; }
PORT_NUM="${PORT:-9001}"
API_KEY="${LOCAL_DOWNLOAD_API_KEY:-${MEDIA_PROVIDER_API_KEY:-}}"
TMP_JSON="/tmp/kinosave-ywatch-$$.json"
END=$(( $(date +%s) + DURATION ))
TOTAL=0
OK=0
FAIL=0
SUM_MS=0
LAST_OK=""
echo "$(date -u +%FT%TZ) mulai pantau YouTube ${DURATION}s tiap ${INTERVAL}s url=$URL" >> "$LOG"
while :; do
  TOTAL=$((TOTAL + 1))
  if [ -n "$API_KEY" ]; then
    RES=$(curl -sS -m 40 -o "$TMP_JSON" -w '%{http_code} %{time_total}' \
      -X POST "http://127.0.0.1:${PORT_NUM}/api/info" \
      -H "Content-Type: application/json" \
      -H "Authorization: Api-Key $API_KEY" \
      --data "$(printf '{"url":"%s"}' "$URL")" 2>/dev/null)
  else
    RES=$(curl -sS -m 40 -o "$TMP_JSON" -w '%{http_code} %{time_total}' \
      -X POST "http://127.0.0.1:${PORT_NUM}/api/info" \
      -H "Content-Type: application/json" \
      --data "$(printf '{"url":"%s"}' "$URL")" 2>/dev/null)
  fi
  CODE=${RES%% *}
  SECS=${RES##* }
  MS=$(awk -v s="$SECS" 'BEGIN { printf "%d", s * 1000 }')
  if [ "$CODE" = "200" ] && grep -q '"resolutions"' "$TMP_JSON" 2>/dev/null; then
    OK=$((OK + 1))
    SUM_MS=$((SUM_MS + MS))
    LAST_OK="$(date -u +%FT%TZ)"
    echo "$(date -u +%FT%TZ) ok http=$CODE ms=$MS" >> "$LOG"
  else
    FAIL=$((FAIL + 1))
    DETAIL=$(tr '\n' ' ' < "$TMP_JSON" 2>/dev/null | sed -E 's/"(token|key|authorization)"[^,}]*/"\1":"***"/g' | cut -c1-200)
    echo "$(date -u +%FT%TZ) fail http=$CODE ms=$MS detail=$DETAIL" >> "$LOG"
  fi
  rm -f "$TMP_JSON"
  NOW=$(date +%s)
  [ "$NOW" -ge "$END" ] && break
  SLEEP=$INTERVAL
  [ $((NOW + SLEEP)) -gt "$END" ] && SLEEP=$((END - NOW))
  sleep "$SLEEP"
done
PCT=0
[ "$TOTAL" -gt 0 ] && PCT=$((OK * 100 / TOTAL))
AVG=0
[ "$OK" -gt 0 ] && AVG=$((SUM_MS / OK))
SUMMARY="📊 KinoSave: pantau YouTube 24 jam selesai. OK ${OK}/${TOTAL} (${PCT}%), gagal ${FAIL}, rata-rata ${AVG} ms. Terakhir OK: ${LAST_OK:-belum ada}."
echo "$(date -u +%FT%TZ) selesai OK=${OK}/${TOTAL} fail=${FAIL} avg=${AVG}ms" >> "$LOG"
if [ -n "${TELEGRAM_BOT_TOKEN:-}" ] && [ -n "${ALERT_CHAT_ID:-}" ]; then
  curl -fsS -m 15 -X POST "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage" \
    -H "Content-Type: application/json" \
    --data "$(printf '{"chat_id":"%s","text":"%s","disable_web_page_preview":true}' "$ALERT_CHAT_ID" "$SUMMARY")" >/dev/null 2>&1 || true
fi
