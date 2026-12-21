// KinoSave Monitor - kirim log error + notifikasi service mati/restart ke Telegram
// Zero dependencies, Node 22+
import { existsSync, readFileSync, statSync, statfsSync } from 'node:fs'
import { join } from 'node:path'

const TOKEN = (process.env.TELEGRAM_BOT_TOKEN || '').trim()
if (!TOKEN) { console.error('TELEGRAM_BOT_TOKEN belum diisi'); process.exit(1) }
const API = `https://api.telegram.org/bot${TOKEN}`
const CHAT = (process.env.ALERT_CHAT_ID || process.env.TELEGRAM_ALLOWED_CHATS || '').split(',').map((v) => v.trim()).filter(Boolean)[0]
if (!CHAT) { console.error('ALERT_CHAT_ID / TELEGRAM_ALLOWED_CHATS belum diisi'); process.exit(1) }
const LOG_DIR = process.env.LOG_DIR || '/var/log/kinosave'
const RUN_DIR = process.env.RUN_DIR || '/run/kinosave'
const MIN_FREE_BYTES = 3.5 * 1024 * 1024 * 1024
const TAIL_FILES = ['api.log', 'bot.log', 'tunnel.log', 'alerts.log']
const SERVICES = ['api', 'bot', 'tunnel']
const ERROR_RE = /(error|fatal|panic|exception|traceback|unhandled|econnrefused|etimedout|eai_again|out of memory|oom|killed|segfault|gagal|crash|failed|status 5\d\d|-> 5\d\d|\bERR\b)/i
const IGNORE_RE = /(polling conflict|409|getUpdates: Conflict|polling error:.*(fetch failed|timeout|abort|econn|etimedout|eai_again|socket)|polling jaringan terganggu)/i
const DEDUPE_WINDOW_MS = 30 * 60 * 1000
const LOCAL_API = process.env.LOCAL_API || `http://127.0.0.1:${process.env.PORT || 9001}`
const LOCAL_API_KEY = (process.env.LOCAL_DOWNLOAD_API_KEY || process.env.MEDIA_PROVIDER_API_KEY || '').trim()
const COOKIES_FILE = (process.env.COOKIES_FILE || '/root/.kinosave/cookies.txt').trim()
const COOKIE_MAX_AGE_DAYS = Number(process.env.COOKIE_MAX_AGE_DAYS || 21)
const HEALTH_TARGETS = [
  { key: 'youtube', name: 'YouTube', url: 'https://www.youtube.com/watch?v=Ws_R9j2wfig' },
  { key: 'tiktok', name: 'TikTok', url: 'https://www.tiktok.com/@tiktok/video/7106594312292453675' },
  { key: 'instagram', name: 'Instagram', url: 'https://www.instagram.com/reel/Dfjx7zNBeyD/' },
]

function log(...args) { console.log(new Date().toISOString(), ...args) }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)) }
function mb(bytes) { return (bytes / (1024 * 1024)).toFixed(0) }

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
      const dedupeKey = `${name}:${text.replace(/^\d{4}-\d\d-\d\dT[^\s]+\s*/, '')}`
      const lastSeen = recentAlerts.get(dedupeKey)
      if (lastSeen && Date.now() - lastSeen < DEDUPE_WINDOW_MS) continue
      recentAlerts.set(dedupeKey, Date.now())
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
        await send(`⚠️ KinoSave: layanan ${name} berhenti lalu dinyalakan ulang (PID ${prev} → ${cur}).`)
        log(`service ${name} restart ${prev} -> ${cur}`)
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

// ---------- Resource watch ----------
let lastDiskAlert = 0
let lastMemAlert = 0

async function checkResources() {
  const now = Date.now()
  try {
    const st = statfsSync('/opt/kinosave')
    const free = Number(st.bavail) * Number(st.bsize)
    if (free < MIN_FREE_BYTES && now - lastDiskAlert > 6 * 3600 * 1000) {
      lastDiskAlert = now
      await send(`💾 KinoSave: ruang disk server menipis (sisa ${mb(free)} MB).`)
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
const healthState = new Map()
const healthAlertAt = new Map()
let lastCookieAlertAt = 0
let cookieProblem = null

async function checkPlatforms() {
  for (const target of HEALTH_TARGETS) {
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
    const prev = healthState.get(target.key)
    healthState.set(target.key, ok)
    if (!ok) {
      const last = healthAlertAt.get(target.key) || 0
      if (Date.now() - last > DEDUPE_WINDOW_MS) {
        healthAlertAt.set(target.key, Date.now())
        await send(`🚨 KinoSave: cek ${target.name} gagal. ${sanitize(detail).slice(0, 200)}`)
        log(`health ${target.key} gagal: ${detail}`)
      }
    } else if (prev === false) {
      healthAlertAt.delete(target.key)
      await send(`✅ KinoSave: ${target.name} kembali normal.`)
      log(`health ${target.key} normal`)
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
    if (cookieProblem) {
      await send('✅ KinoSave: cookies YouTube valid kembali.')
      log('cookies YouTube valid')
    }
    cookieProblem = null
    return
  }
  if (cookieProblem !== issue && Date.now() - lastCookieAlertAt > DEDUPE_WINDOW_MS) {
    lastCookieAlertAt = Date.now()
    cookieProblem = issue
    await send(`🍪 KinoSave: ${issue}. Ekspor ulang cookies login lengkap (SID, __Secure-1PSID, LOGIN_INFO) ke ${COOKIES_FILE}.`)
    log(`cookie issue: ${issue}`)
  }
}

// ---------- Main ----------
async function main() {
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
    if (tick === 13 || tick % 360 === 0) await checkPlatforms().catch((error) => log('checkPlatforms error:', error?.message || error))
    if (tick === 14 || tick % 720 === 0) await checkCookieHealth().catch((error) => log('checkCookieHealth error:', error?.message || error))
    await sleep(5000)
  }
}

process.on('unhandledRejection', (error) => log('unhandledRejection:', error?.stack || error))
main().catch((error) => { log('fatal:', error?.stack || error); process.exit(1) })
