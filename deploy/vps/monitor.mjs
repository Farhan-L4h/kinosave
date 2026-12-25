// KinoSave Monitor - kirim log error + notifikasi service mati/restart ke Telegram
// Zero dependencies, Node 22+
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, statSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'

const TOKEN = (process.env.TELEGRAM_BOT_TOKEN || '').trim()
if (!TOKEN) { console.error('TELEGRAM_BOT_TOKEN belum diisi'); process.exit(1) }
const API = `https://api.telegram.org/bot${TOKEN}`
const CHAT = (process.env.ALERT_CHAT_ID || process.env.TELEGRAM_ALLOWED_CHATS || '').split(',').map((v) => v.trim()).filter(Boolean)[0]
if (!CHAT) { console.error('ALERT_CHAT_ID / TELEGRAM_ALLOWED_CHATS belum diisi'); process.exit(1) }
const LOG_DIR = process.env.LOG_DIR || '/var/log/kinosave'
const RUN_DIR = process.env.RUN_DIR || '/run/kinosave'
// VPS memakai overlay host bersama: statfs/df menampilkan sisa disk host,
// bukan kuota VPS (15 GB). Jadi batasi pemakaian data KinoSave sendiri.
const STORAGE_LIMIT_BYTES = Number(process.env.STORAGE_LIMIT_GB || 8) * 1024 * 1024 * 1024
const TMP_ROOT = process.env.BOT_TMP_DIR || '/var/tmp/kinosave-bot'
const DATA_DIRS = ['/opt/kinosave/downloads', TMP_ROOT, LOG_DIR]
const TAIL_FILES = ['api.log', 'bot.log', 'tunnel.log', 'alerts.log']
const SERVICES = ['api', 'bot', 'tunnel']
const ERROR_RE = /(error|fatal|panic|exception|traceback|unhandled|econnrefused|etimedout|eai_again|out of memory|oom|killed|segfault|gagal|crash|failed|status 5\d\d|-> 5\d\d|\bERR\b)/i
const IGNORE_RE = /(polling conflict|409|getUpdates: Conflict|polling error:.*(fetch failed|timeout|abort|econn|etimedout|eai_again|socket)|polling jaringan terganggu|update error:.*(fetch failed|timeout|abort|econn|etimedout|eai_again|socket|other side closed|UND_ERR)|info gagal:|failed to sufficiently increase receive buffer size|UDP Connectivity|QUIC connection failed|local yt-dlp (?:info|download) failed:|yt-dlp YouTube ditolak|POST \/api\/\S+ -> [45]\d\d|Sign in to confirm you.re not a bot|IP address is blocked|Post ini tidak berisi video|Video terlalu panjang)/i
const DEDUPE_WINDOW_MS = 30 * 60 * 1000
const HEALTH_DEDUPE_MS = 12 * 3600 * 1000
const COOKIE_DEDUPE_MS = 24 * 3600 * 1000
const STATE_FILE = join(process.env.RUN_DIR || '/run/kinosave', 'monitor-state.json')
let alertState = {}
try { alertState = JSON.parse(readFileSync(STATE_FILE, 'utf8')) || {} } catch {}
function recent(key, windowMs) {
  const at = Number(alertState[key] || 0)
  return at > 0 && Date.now() - at < windowMs
}
function mark(key) {
  alertState[key] = Date.now()
  for (const k of Object.keys(alertState)) {
    if (Date.now() - Number(alertState[k] || 0) > 7 * 24 * 3600 * 1000) delete alertState[k]
  }
  try { writeFileSync(STATE_FILE, JSON.stringify(alertState)) } catch {}
}
const LOCAL_API = process.env.LOCAL_API || `http://127.0.0.1:${process.env.PORT || 9001}`
const LOCAL_API_KEY = (process.env.LOCAL_DOWNLOAD_API_KEY || process.env.MEDIA_PROVIDER_API_KEY || '').trim()
const COOKIES_FILE = (process.env.COOKIES_FILE || '/root/.kinosave/cookies.txt').trim()
const FACEBOOK_COOKIES_FILE = (process.env.FACEBOOK_COOKIES_FILE || '').trim()
const COOKIE_MAX_AGE_DAYS = Number(process.env.COOKIE_MAX_AGE_DAYS || 21)
const HEALTH_FILE = join(process.env.RUN_DIR || '/run/kinosave', 'health-history.json')
let healthHistory = []
try {
  const loaded = JSON.parse(readFileSync(HEALTH_FILE, 'utf8'))
  if (Array.isArray(loaded)) healthHistory = loaded
} catch {}
const HEALTH_TARGETS = [
  { key: 'youtube', name: 'YouTube', url: 'https://www.youtube.com/watch?v=Ws_R9j2wfig' },
  { key: 'tiktok', name: 'TikTok', url: 'https://www.tiktok.com/@tiktok/video/7106594312292453675' },
  { key: 'instagram', name: 'Instagram', url: 'https://www.instagram.com/reel/Dfjx7zNBeyD/' },
  { key: 'facebook', name: 'Facebook', url: 'https://www.facebook.com/NASAes/videos/orion/1478111223521759' },
]

function log(...args) { console.log(new Date().toISOString(), ...args) }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)) }
function mb(bytes) { return (bytes / (1024 * 1024)).toFixed(0) }

function dirBytes(path) {
  let total = 0
  let entries
  try { entries = readdirSync(path, { withFileTypes: true }) } catch { return 0 }
  for (const entry of entries) {
    const full = join(path, entry.name)
    try {
      if (entry.isDirectory()) total += dirBytes(full)
      else if (entry.isFile()) total += statSync(full).size
    } catch {}
  }
  return total
}

function sanitize(text) {
  return String(text)
    .replace(/bot\d+:[A-Za-z0-9_-]{20,}/g, 'bot<token>')
    .replace(/[0-9a-f]{40,}/gi, '<key>')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ')
}

async function send(text) {
  const body = sanitize(text).slice(0, 3900)
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetch(`${API}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: CHAT, text: body, disable_web_page_preview: true }),
        signal: AbortSignal.timeout(15000),
      })
      const data = await res.json().catch(() => ({}))
      if (data.ok) return true
      log('sendMessage gagal:', data.description || res.status)
    } catch (error) {
      log('sendMessage error:', error?.message || error)
    }
    await sleep(2000)
  }
  return false
}

// ---------- Tail log error ----------
const tailState = new Map()
for (const name of TAIL_FILES) {
  const path = join(LOG_DIR, name)
  try { tailState.set(name, { path, offset: statSync(path).size, partial: '' }) }
  catch { tailState.set(name, { path, offset: 0, partial: '' }) }
}

const pendingLines = []
const recentAlerts = new Map()
let lastAlertAt = 0

function scanLogs() {
  for (const [name, st] of tailState) {
    let size = 0
    try { size = statSync(st.path).size } catch { continue }
    if (size < st.offset) { st.offset = 0; st.partial = '' } // file dirotasi/dipotong
    if (size === st.offset) continue
    let chunk = ''
    try {
      const fd = readFileSync(st.path)
      chunk = fd.subarray(st.offset).toString('utf8')
    } catch { continue }
    st.offset = size
    const lines = (st.partial + chunk).split(/\r?\n/)
    st.partial = lines.pop() || ''
    for (const line of lines) {
      const text = line.trim()
      if (!text) continue
      if (!ERROR_RE.test(text) || IGNORE_RE.test(text)) continue
      if (/^auth gagal/i.test(text)) continue
      const dedupeKey = `log:${name}:${text.replace(/^\d{4}-\d\d-\d\dT[^\s]+\s*/, '')}`
      const lastSeen = recentAlerts.get(dedupeKey)
      if ((lastSeen && Date.now() - lastSeen < DEDUPE_WINDOW_MS) || recent(dedupeKey, DEDUPE_WINDOW_MS)) continue
      recentAlerts.set(dedupeKey, Date.now())
      mark(dedupeKey)
      if (recentAlerts.size > 200) {
        for (const [key, at] of recentAlerts) if (Date.now() - at > DEDUPE_WINDOW_MS) recentAlerts.delete(key)
      }
      pendingLines.push(`[${name}] ${text.slice(0, 300)}`)
      if (pendingLines.length > 60) pendingLines.shift()
    }
  }
}

async function flushLogs() {
  if (!pendingLines.length) return
  const now = Date.now()
  if (now - lastAlertAt < 30000) return
  lastAlertAt = now
  const lines = pendingLines.splice(0, 15)
  const more = pendingLines.length ? `\n... dan ${pendingLines.length} baris lain` : ''
  await send(`🛠️ KinoSave: log error terdeteksi\n\n${lines.join('\n')}${more}`)
}

// ---------- Service watch ----------
const servicePids = new Map()
const serviceDownSince = new Map()
for (const name of SERVICES) {
  try { servicePids.set(name, readFileSync(join(RUN_DIR, `${name}.pid`), 'utf8').trim()) }
  catch { servicePids.set(name, null) }
}

function pidAlive(pid) {
  if (!pid) return false
  try { process.kill(Number(pid), 0); return true } catch { return false }
}

function readPid(name) {
  try { return readFileSync(join(RUN_DIR, `${name}.pid`), 'utf8').trim() || null } catch { return null }
}

async function checkServices() {
  for (const name of SERVICES) {
    const prev = servicePids.get(name)
    const cur = readPid(name)
    const alive = pidAlive(cur)
    if (cur && alive) {
      if (prev && cur !== prev) {
        let manual = false
        try { manual = Date.now() / 1000 - Number(readFileSync(join(RUN_DIR, 'manual-restart'), 'utf8').trim()) < 180 } catch {}
        if (!manual) await send(`⚠️ KinoSave: layanan ${name} berhenti lalu dinyalakan ulang (PID ${prev} → ${cur}).`)
        log(`service ${name} restart ${prev} -> ${cur}${manual ? ' (manual)' : ''}`)
      }
      servicePids.set(name, cur)
      serviceDownSince.delete(name)
    } else {
      if (prev && !serviceDownSince.has(name)) serviceDownSince.set(name, Date.now())
      if (prev && Date.now() - (serviceDownSince.get(name) || Date.now()) > 45000) {
        await send(`🚨 KinoSave: layanan ${name} MATI dan belum hidup kembali. Cek server / kinosave-ctl status.`)
        log(`service ${name} down`)
        serviceDownSince.set(name, Date.now() + 10 * 60 * 1000)
      }
      if (!prev && !serviceDownSince.has(name)) serviceDownSince.set(name, Date.now())
      servicePids.set(name, null)
    }
  }
}

// Lock lewat abstract socket Linux: tetap bekerja saat disk penuh (tidak butuh tulis file).
function acquireLock(name) {
  return new Promise((resolve) => {
    const server = createServer()
    server.once('error', (error) => {
      if (error?.code === 'EADDRINUSE') {
        log(`${name} sudah berjalan; instance ini keluar`)
        resolve(null)
      } else {
        log(`lock ${name} error:`, error?.message || error)
        resolve(server)
      }
    })
    server.listen(`\0kinosave-${name}`, () => resolve(server))
  })
}

// ---------- Resource watch ----------
let lastMemAlert = 0

async function checkResources() {
  const now = Date.now()
  try {
    const used = DATA_DIRS.reduce((sum, path) => sum + dirBytes(path), 0)
    const pct = STORAGE_LIMIT_BYTES > 0 ? used / STORAGE_LIMIT_BYTES : 0
    const limitGb = (STORAGE_LIMIT_BYTES / (1024 * 1024 * 1024)).toFixed(1)
    if (pct >= 0.9 && !recent('res:disk:90', 6 * 3600 * 1000)) {
      mark('res:disk:90')
      await send(`💾 KinoSave: data ${mb(used)} MB dari batas ${limitGb} GB (${Math.round(pct * 100)}%). Unduhan baru ditahan sampai ruang lega. Jalankan kinosave-ctl cleanup.`)
    } else if (pct >= 0.75 && !recent('res:disk:75', 12 * 3600 * 1000)) {
      mark('res:disk:75')
      await send(`💾 KinoSave: data ${mb(used)} MB dari batas ${limitGb} GB (${Math.round(pct * 100)}%). Pembersihan otomatis akan mulai menghapus file lama.`)
    }
  } catch {}
  try {
    const max = Number(readFileSync('/sys/fs/cgroup/memory.max', 'utf8').trim())
    const cur = Number(readFileSync('/sys/fs/cgroup/memory.current', 'utf8').trim())
    if (Number.isFinite(max) && max > 0 && cur / max > 0.9 && now - lastMemAlert > 3600 * 1000) {
      lastMemAlert = now
      await send(`🧠 KinoSave: pemakaian memori server tinggi (${mb(cur)} MB / ${mb(max)} MB).`)
    }
  } catch {}
}

// ---------- Platform + cookies health ----------
const healthDown = new Map()
const healthFailStreak = new Map()
const healthOkStreak = new Map()
let cookieProblem = null

function recordHealth(key, ok, ms) {
  healthHistory.push({ at: Date.now(), key, ok, ms })
  const cutoff = Date.now() - 24 * 3600 * 1000
  healthHistory = healthHistory.filter((item) => item.at >= cutoff).slice(-2000)
  try { writeFileSync(HEALTH_FILE, JSON.stringify(healthHistory)) } catch {}
}

async function checkPlatforms() {
  for (const target of HEALTH_TARGETS) {
    const startedAt = Date.now()
    let ok = false
    let detail = ''
    try {
      const headers = { 'Content-Type': 'application/json' }
      if (LOCAL_API_KEY) headers.Authorization = `Api-Key ${LOCAL_API_KEY}`
      const res = await fetch(`${LOCAL_API}/api/info`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ url: target.url }),
        signal: AbortSignal.timeout(35000),
      })
      const data = await res.json().catch(() => ({}))
      ok = res.ok && Array.isArray(data.resolutions) && data.resolutions.length > 0
      if (!ok) detail = data.error || `HTTP ${res.status}`
    } catch (error) {
      detail = error?.message || 'fetch gagal'
    }
    recordHealth(target.key, ok, Date.now() - startedAt)
    const alertKey = `health:${target.key}`
    if (!ok) {
      healthOkStreak.set(target.key, 0)
      const streak = (healthFailStreak.get(target.key) || 0) + 1
      healthFailStreak.set(target.key, streak)
      log(`health ${target.key} gagal (${streak}x): ${detail}`)
      if (streak >= 2 && !recent(alertKey, HEALTH_DEDUPE_MS)) {
        mark(alertKey)
        healthDown.set(target.key, true)
        await send(`🚨 KinoSave: cek ${target.name} gagal. ${sanitize(detail).slice(0, 200)}`)
      }
    } else {
      healthFailStreak.set(target.key, 0)
      const okStreak = (healthOkStreak.get(target.key) || 0) + 1
      healthOkStreak.set(target.key, okStreak)
      if (healthDown.get(target.key) && okStreak >= 2) {
        healthDown.delete(target.key)
        delete alertState[alertKey]
        try { writeFileSync(STATE_FILE, JSON.stringify(alertState)) } catch {}
        await send(`✅ KinoSave: ${target.name} kembali normal.`)
        log(`health ${target.key} normal`)
      }
    }
  }
}

async function checkCookieHealth() {
  let issue = null
  try {
    const content = readFileSync(COOKIES_FILE, 'utf8')
    const names = new Set()
    for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.startsWith('#HttpOnly_') ? rawLine.slice('#HttpOnly_'.length) : rawLine
      if (!line || line.startsWith('#')) continue
      const parts = line.split('\t')
      names.add(parts.length >= 7 ? parts[5] : parts[0])
    }
    const missing = ['SID', '__Secure-1PSID', 'LOGIN_INFO'].filter((name) => !names.has(name))
    if (missing.length) {
      issue = `cookies YouTube tidak lengkap (kurang ${missing.join(', ')})`
    } else {
      const ageDays = (Date.now() - statSync(COOKIES_FILE).mtimeMs) / 86400000
      if (ageDays > COOKIE_MAX_AGE_DAYS) {
        issue = `cookies YouTube sudah berumur ${Math.round(ageDays)} hari; sebaiknya ekspor ulang`
      }
    }
  } catch {
    issue = 'file cookies YouTube tidak ditemukan'
  }
  if (!issue) {
    const hadAlert = Object.keys(alertState).some((k) => k.startsWith('cookie:'))
    if (cookieProblem || hadAlert) {
      for (const k of Object.keys(alertState)) if (k.startsWith('cookie:')) delete alertState[k]
      try { writeFileSync(STATE_FILE, JSON.stringify(alertState)) } catch {}
      await send('✅ KinoSave: cookies YouTube valid kembali.')
      log('cookies YouTube valid')
    }
    cookieProblem = null
    return
  }
  cookieProblem = issue
  const cookieKey = `cookie:${issue}`
  if (!recent(cookieKey, COOKIE_DEDUPE_MS)) {
    mark(cookieKey)
    await send(`🍪 KinoSave: ${issue}. Ekspor ulang cookies login lengkap (SID, __Secure-1PSID, LOGIN_INFO) ke ${COOKIES_FILE}.`)
    log(`cookie issue: ${issue}`)
  }
}

function readCookieNames(path) {
  const names = new Set()
  const content = readFileSync(path, 'utf8')
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.startsWith('#HttpOnly_') ? rawLine.slice('#HttpOnly_'.length) : rawLine
    if (!line || line.startsWith('#')) continue
    const parts = line.split('	')
    names.add(parts.length >= 7 ? parts[5] : parts[0])
  }
  return names
}

let facebookCookieProblem = null

async function checkFacebookCookies() {
  if (!FACEBOOK_COOKIES_FILE) return
  let issue = null
  try {
    if (!existsSync(FACEBOOK_COOKIES_FILE)) {
      issue = 'file cookies Facebook tidak ditemukan'
    } else {
      const names = readCookieNames(FACEBOOK_COOKIES_FILE)
      const missing = ['c_user', 'xs'].filter((name) => !names.has(name))
      if (missing.length) {
        issue = `cookies Facebook tidak lengkap (kurang ${missing.join(', ')})`
      } else {
        const ageDays = (Date.now() - statSync(FACEBOOK_COOKIES_FILE).mtimeMs) / 86400000
        if (ageDays > COOKIE_MAX_AGE_DAYS) {
          issue = `cookies Facebook sudah berumur ${Math.round(ageDays)} hari; sebaiknya ekspor ulang`
        }
      }
    }
  } catch {
    issue = 'file cookies Facebook tidak bisa dibaca'
  }
  if (!issue) {
    const hadAlert = facebookCookieProblem || Object.keys(alertState).some((k) => k.startsWith('fbcookie:'))
    if (hadAlert) {
      for (const k of Object.keys(alertState)) if (k.startsWith('fbcookie:')) delete alertState[k]
      try { writeFileSync(STATE_FILE, JSON.stringify(alertState)) } catch {}
      await send('✅ KinoSave: cookies Facebook valid kembali.')
      log('cookies Facebook valid')
    }
    facebookCookieProblem = null
    return
  }
  facebookCookieProblem = issue
  const key = `fbcookie:${issue}`
  if (!recent(key, COOKIE_DEDUPE_MS)) {
    mark(key)
    await send(`🍪 KinoSave: ${issue}. Ekspor cookies Facebook (c_user, xs) ke ${FACEBOOK_COOKIES_FILE}.`)
    log(`facebook cookie issue: ${issue}`)
  }
}

// ---------- Main ----------
async function main() {
  try { mkdirSync(RUN_DIR, { recursive: true }) } catch {}
  if (!(await acquireLock('monitor'))) process.exit(0)
  try {
    const up = Number(readFileSync('/proc/uptime', 'utf8').split(' ')[0])
    log(`monitor mulai; uptime server ${Math.round(up)}s`)
    if (up < 600) {
      await send(`🔔 KinoSave: server baru hidup kembali (restart / mati terdeteksi, uptime ${Math.round(up)} detik). Cek layanan dengan kinosave-ctl status.`)
    }
  } catch {}
  let tick = 0
  for (;;) {
    tick++
    try { scanLogs() } catch (error) { log('scan error:', error?.message || error) }
    await flushLogs()
    if (tick % 2 === 0) await checkServices().catch((error) => log('checkServices error:', error?.message || error))
    if (tick % 12 === 0) await checkResources().catch((error) => log('checkResources error:', error?.message || error))
    if (tick === 13 || tick % 720 === 0) await checkPlatforms().catch((error) => log('checkPlatforms error:', error?.message || error))
    if (tick === 14 || tick % 720 === 0) await checkCookieHealth().catch((error) => log('checkCookieHealth error:', error?.message || error))
    if (tick === 15 || tick % 720 === 0) await checkFacebookCookies().catch((error) => log('checkFacebookCookies error:', error?.message || error))
    await sleep(5000)
  }
}

process.on('unhandledRejection', (error) => log('unhandledRejection:', error?.stack || error))
main().catch((error) => { log('fatal:', error?.stack || error); process.exit(1) })
