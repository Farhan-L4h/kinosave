// KinoSave Telegram Bot - zero dependencies, Node 22+
// Menu bubble + resolusi/FPS/audio choices + auto-detect platform
import { randomBytes } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, openAsBlob, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const TOKEN = (process.env.TELEGRAM_BOT_TOKEN || '').trim()
const API = `https://api.telegram.org/bot${TOKEN}`
const ALLOWED_CHATS = new Set((process.env.TELEGRAM_ALLOWED_CHATS || '').split(',').map((v) => v.trim()).filter(Boolean))
const TMP_ROOT = process.env.BOT_TMP_DIR || '/var/tmp/kinosave-bot'
const YTDLP_BIN = process.env.YTDLP_BIN || 'yt-dlp'
const COOKIES_FILE = (process.env.COOKIES_FILE || '').trim()
const FACEBOOK_COOKIES_FILE = (process.env.FACEBOOK_COOKIES_FILE || '').trim()
const MAX_UPLOAD_BYTES = 48 * 1024 * 1024
const MAX_UPLOAD_MB = MAX_UPLOAD_BYTES / (1024 * 1024)
const LOG_DIR = process.env.LOG_DIR || '/var/log/kinosave'
// VPS memakai overlay host bersama: statfs/df menampilkan sisa disk host,
// bukan kuota VPS (15 GB). Jadi batasi pemakaian data KinoSave sendiri.
const STORAGE_LIMIT_BYTES = Number(process.env.STORAGE_LIMIT_GB || 8) * 1024 * 1024 * 1024
const STORAGE_GUARD_PCT = Number(process.env.STORAGE_GUARD_PCT || 90)
const BOT_HOURLY_LIMIT = Number(process.env.BOT_HOURLY_LIMIT || 10)
const HEALTH_FILE = join(process.env.RUN_DIR || '/run/kinosave', 'health-history.json')
const DATA_DIRS = ['/opt/kinosave/downloads', TMP_ROOT, LOG_DIR]
const MAX_DURATION_SEC = Number(process.env.MAX_DURATION || 1800)
const JOB_TIMEOUT_MS = 15 * 60 * 1000
const PENDING_TTL_MS = 2 * 60 * 60 * 1000
const CB_PREFIX = 'kdl'
const RUN_DIR = process.env.RUN_DIR || '/run/kinosave'
const BOT_FLAG = process.env.BOT_FLAG || '/opt/kinosave/bot/enabled'
const LOCAL_API = process.env.LOCAL_API || `http://127.0.0.1:${process.env.PORT || 9001}`
const LOCAL_API_KEY = (process.env.LOCAL_DOWNLOAD_API_KEY || process.env.MEDIA_PROVIDER_API_KEY || '').trim()
const LAST_JOB_FILE = join(RUN_DIR, 'bot-last-jobs.json')
const VERSION_FILE = process.env.VERSION_FILE || '/opt/kinosave/VERSION'
const LAST_PROXY_REFRESH_FILE = process.env.LAST_PROXY_REFRESH_FILE || '/dev/shm/kinosave-last-proxy-refresh'
const PROXY_REFRESH_INTERVAL_SEC = Number(process.env.PROXY_REFRESH_INTERVAL || 3600)
const LAST_JOB_TTL_MS = 7 * 24 * 3600 * 1000
const TEMP_JOB_TTL_MS = 2 * 3600 * 1000
const activeJobDirs = new Set()
// Proksi egress YouTube (diisi youtube-proxy-refresh.sh). Dipakai bila IP VPS
// kena bot-check; cookies YouTube tidak dipakai lagi.
const YOUTUBE_PROXY_FILE = (process.env.YOUTUBE_PROXY_FILE || '/opt/kinosave/youtube-proxies.txt').trim()
const YOUTUBE_PROXY_SINGLE = (process.env.YOUTUBE_PROXY || '').trim()
// Egress stabil (mis. proxy ISP/residensial berbayar): selalu dicoba lebih dulu,
// tidak pernah ditimpa refresh proksi publik. Rahasia tidak pernah dicetak.
const YOUTUBE_STABLE_PROXY = (process.env.YOUTUBE_STABLE_PROXY || '').trim()
const YOUTUBE_STABLE_PROXY_FILE = (process.env.YOUTUBE_STABLE_PROXY_FILE || '/opt/kinosave/youtube-stable-proxy.txt').trim()
const YT_PROXY_RE = /^(https?|socks5h?):\/\/[^\s]+$/i
const YT_PROXY_COOLDOWN_MS = 5 * 60 * 1000
const YT_CLIENT_SETS = [
  'web_safari,visionos,mweb,web_embedded',
  'visionos,web_safari,mweb,web_embedded',
  'web_safari,tv_simply,web_embedded,mweb',
  'web,mweb,web_safari,visionos',
]
let ytProxyList = []
let ytProxyMtime = -1
let ytStableList = []
let ytStableMtime = -1
let ytProxyCursor = 0
const ytProxyCooldown = new Map()

function maskProxy(value) {
  return String(value || '').replace(/([a-z0-9]+:\/\/)[^\s/@]+@/gi, '$1***@')
}

function proxyHost(value) {
  try { return new URL(value).host } catch { return 'host tidak valid' }
}

function loadStableYtProxies() {
  try {
    const mtime = statSync(YOUTUBE_STABLE_PROXY_FILE).mtimeMs
    if (mtime !== ytStableMtime) {
      ytStableMtime = mtime
      const seen = new Set()
      const list = []
      for (const line of readFileSync(YOUTUBE_STABLE_PROXY_FILE, 'utf8').split(/\r?\n/)) {
        const value = line.trim()
        if (!value || value.startsWith('#') || !YT_PROXY_RE.test(value) || seen.has(value)) continue
        seen.add(value)
        list.push(value)
      }
      ytStableList = list
    }
  } catch {}
  const list = []
  if (YOUTUBE_STABLE_PROXY && YT_PROXY_RE.test(YOUTUBE_STABLE_PROXY)) list.push(YOUTUBE_STABLE_PROXY)
  for (const value of ytStableList) if (!list.includes(value)) list.push(value)
  return list
}

function loadYtProxies() {
  try {
    const mtime = statSync(YOUTUBE_PROXY_FILE).mtimeMs
    if (mtime !== ytProxyMtime) {
      ytProxyMtime = mtime
      const seen = new Set()
      const list = []
      for (const line of readFileSync(YOUTUBE_PROXY_FILE, 'utf8').split(/\r?\n/)) {
        const value = line.trim()
        if (!value || value.startsWith('#') || !YT_PROXY_RE.test(value) || seen.has(value)) continue
        seen.add(value)
        list.push(value)
      }
      ytProxyList = list
    }
  } catch {}
  const list = [...loadStableYtProxies()]
  if (YOUTUBE_PROXY_SINGLE && YT_PROXY_RE.test(YOUTUBE_PROXY_SINGLE) && !list.includes(YOUTUBE_PROXY_SINGLE)) list.push(YOUTUBE_PROXY_SINGLE)
  for (const value of ytProxyList) if (!list.includes(value)) list.push(value)
  return list
}

const ytProxyStats = new Map()

function ytProxyScore(proxy) {
  const st = ytProxyStats.get(proxy) || { ok: 0, fail: 0, ms: 0 }
  const attempts = st.ok + st.fail
  const rate = (st.ok + 1) / (attempts + 2)
  const avgMs = attempts ? st.ms / attempts : 15000
  return rate - (Math.min(avgMs, 30000) / 30000) * 0.3 + (st.ok ? 0.2 : 0)
}

function pickYtProxies(limit = 4) {
  const all = loadYtProxies()
  if (!all.length) return []
  const now = Date.now()
  const stable = loadStableYtProxies()
  // Proksi stabil selalu di depan; sisanya urut skor (tingkat sukses + kecepatan).
  const ranked = [...all].sort((a, b) => {
    const aStable = stable.includes(a) ? 1 : 0
    const bStable = stable.includes(b) ? 1 : 0
    if (aStable !== bStable) return bStable - aStable
    return ytProxyScore(b) - ytProxyScore(a)
  })
  const usable = ranked.filter((proxy) => (ytProxyCooldown.get(proxy) || 0) <= now)
  const picked = usable.length
    ? usable
    : [...ranked].sort((a, b) => (ytProxyCooldown.get(a) || 0) - (ytProxyCooldown.get(b) || 0))
  return picked.slice(0, Math.min(limit, picked.length))
}

function markYtProxy(proxy, ok, ms = 0) {
  const st = ytProxyStats.get(proxy) || { ok: 0, fail: 0, ms: 0 }
  if (!ok) {
    st.fail += 1
    ytProxyStats.set(proxy, st)
    ytProxyCooldown.set(proxy, Date.now() + YT_PROXY_COOLDOWN_MS)
    return
  }
  st.ok += 1
  st.ms += ms
  ytProxyStats.set(proxy, st)
  ytProxyCooldown.delete(proxy)
  if (ytProxyList.includes(proxy) && ytProxyList[0] !== proxy) {
    ytProxyList = [proxy, ...ytProxyList.filter((item) => item !== proxy)]
  }
}

const PLATFORMS = [
  { name: 'YouTube', hosts: new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be']) },
  { name: 'Instagram', hosts: new Set(['instagram.com', 'www.instagram.com', 'm.instagram.com']) },
  { name: 'TikTok', hosts: new Set(['tiktok.com', 'www.tiktok.com', 'm.tiktok.com', 'vm.tiktok.com', 'vt.tiktok.com']) },
  { name: 'Facebook', hosts: new Set(['facebook.com', 'www.facebook.com', 'm.facebook.com', 'web.facebook.com', 'mbasic.facebook.com', 'fb.watch']) },
]

const YT_FALLBACK_RES = [2160, 1440, 1080, 720, 480, 360]
const IG_TT_RES = [1080, 720, 480, 360]
const FPS_ALLOWED = [15, 24, 25, 30, 48, 50, 60]
const FPS_DEFAULT = [30]
// Saat info gagal dimuat, jangan paksa 30fps: tampilkan pilihan 60/30 agar
// video 60fps tidak diam-diam terunduh 30fps.
const FPS_FALLBACK = [60, 30]
const INFO_RETRY_DELAYS_MS = [6000, 6000, 4000]

// FPS yang tersedia untuk resolusi terpilih. Jika hanya satu (biasanya 30),
// bot memakai FPS itu tanpa menampilkan pilihan.
function pickFpsList(item, height) {
  const byRes = item?.fpsByRes && typeof item.fpsByRes === 'object' ? item.fpsByRes : null
  const key = height != null ? String(height) : ''
  let raw = byRes && key && Array.isArray(byRes[key]) && byRes[key].length ? byRes[key] : null
  if (!raw && Array.isArray(item?.fpsList) && item.fpsList.length) raw = item.fpsList
  const list = [...new Set((raw || []).map((v) => Number(v)).filter((v) => FPS_ALLOWED.includes(v)))].sort((a, b) => b - a)
  return list.length ? list : [FPS_DEFAULT[0]]
}
const AUDIO_BITRATES = [320, 192, 128]

function appVersion() {
  try { return readFileSync(VERSION_FILE, 'utf8').trim() || 'unknown' } catch { return 'unknown' }
}

function log(...args) { console.log(new Date().toISOString(), ...args.map((arg) => (typeof arg === 'string' ? maskProxy(arg) : arg))) }
function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)) }
function mb(bytes) { return (bytes / (1024 * 1024)).toFixed(1) }

async function tg(method, payload, timeoutMs = 30000) {
  const isForm = payload instanceof FormData
  const attempts = isForm ? 1 : 3
  let lastError
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const response = await fetch(`${API}/${method}`, {
        method: 'POST',
        headers: isForm ? undefined : { 'Content-Type': 'application/json' },
        body: isForm ? payload : JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      })
      const data = await response.json().catch(() => ({}))
      if (!data.ok) throw new Error(`Telegram ${method}: ${data.description || response.status}`)
      return data.result
    } catch (error) {
      lastError = error
      const detail = `${error?.name || ''} ${error?.message || error} ${error?.cause?.code || ''}`
      const transient = /fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|EPIPE|socket|network|timeout|abort|other side closed|UND_ERR/i.test(detail)
      if (attempt >= attempts || !transient) throw error
      await sleep(1000 * attempt)
    }
  }
  throw lastError
}

function detectPlatform(rawUrl) {
  let url
  try { url = new URL(rawUrl) } catch { return null }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  const host = url.hostname.toLowerCase()
  const platform = PLATFORMS.find((item) => item.hosts.has(host))
  return platform ? { url: url.toString(), platform: platform.name } : null
}

function extractLink(text) {
  const match = text.match(/https?:\/\/[^\s<>"'`]+/i)
  if (!match) return null
  return detectPlatform(match[0].replace(/[),.;!?]+$/, ''))
}

// Ambil sampai `max` link unik yang didukung dari satu pesan (untuk batch).
function extractLinks(text, max = 5) {
  const matches = String(text || '').match(/https?:\/\/[^\s<>"'`]+/gi) || []
  const links = []
  const seen = new Set()
  for (const raw of matches) {
    const found = detectPlatform(raw.replace(/[),.;!?]+$/, ''))
    if (!found || seen.has(found.url)) continue
    seen.add(found.url)
    links.push(found)
    if (links.length >= max) break
  }
  return links
}

const pending = new Map()
const chatState = new Map()

function loadLastJobs() {
  try {
    const data = JSON.parse(readFileSync(LAST_JOB_FILE, 'utf8'))
    if (data && typeof data === 'object') return data
  } catch {}
  return {}
}
const lastJobs = loadLastJobs()

function saveLastJobs() {
  try {
    mkdirSync(RUN_DIR, { recursive: true })
    writeFileSync(LAST_JOB_FILE, JSON.stringify(lastJobs))
  } catch {}
}

function pruneLastJobs(now = Date.now()) {
  let changed = false
  for (const [key, item] of Object.entries(lastJobs)) {
    if (!item || now - Number(item.at || 0) > LAST_JOB_TTL_MS) {
      delete lastJobs[key]
      changed = true
    }
  }
  return changed
}

// Hapus folder job lama yang tertinggal (mis. bot mati saat job berjalan).
function pruneBotTemp(maxAgeMs = TEMP_JOB_TTL_MS, now = Date.now()) {
  let removed = 0
  let entries = []
  try { entries = readdirSync(TMP_ROOT, { withFileTypes: true }) } catch { return removed }
  for (const entry of entries) {
    const full = join(TMP_ROOT, entry.name)
    if (activeJobDirs.has(full)) continue
    try {
      if (now - statSync(full).mtimeMs > maxAgeMs) {
        rmSync(full, { recursive: true, force: true })
        removed += 1
      }
    } catch {}
  }
  return removed
}

function rememberJob(chatId, job) {
  const now = Date.now()
  const prev = lastJobs[String(chatId)]
  lastJobs[String(chatId)] = { ...job, title: safeTitle(job.title), at: now, errorMsgId: prev?.errorMsgId ?? null }
  pruneLastJobs(now)
  saveLastJobs()
}

function setErrorMsg(chatId, messageId) {
  const key = String(chatId)
  if (!lastJobs[key]) return
  lastJobs[key].errorMsgId = messageId || null
  saveLastJobs()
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

function createToken() { return randomBytes(6).toString('hex') }

setInterval(() => {
  const now = Date.now()
  for (const [token, item] of pending) if (now - item.createdAt > PENDING_TTL_MS) pending.delete(token)
  for (const [chatId, state] of chatState) if (state.createdAt && now - state.createdAt > PENDING_TTL_MS) chatState.delete(chatId)
}, 10 * 60 * 1000).unref()

function safeTitle(value) {
  return String(value || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'kinosave'
}

function run(command, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; try { child.kill('SIGKILL') } catch {} }, timeoutMs)
    child.stdout.on('data', (chunk) => { stdout = (stdout + chunk.toString()).slice(-200000) })
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk.toString()).slice(-40000) })
    child.on('error', (error) => { clearTimeout(timer); reject(error) })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve({ stdout, stderr })
      else reject(new Error(timedOut ? 'TIMEOUT: proses terlalu lama' : (stderr.trim().slice(-1200) || `${command} keluar dengan kode ${code}`)))
    })
  })
}

async function assertHasAudio(file, kind) {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'json', file], 30000)
  let streams = []
  try { streams = JSON.parse(stdout).streams || [] } catch {}
  const hasAudio = streams.some((item) => item.codec_type === 'audio')
  const hasVideo = streams.some((item) => item.codec_type === 'video')
  if (!hasAudio || (kind !== 'audio' && !hasVideo)) {
    throw new Error('AUDIO_MISSING: file hasil download tidak berisi audio atau video lengkap')
  }
}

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

function storageUsedBytes() {
  return DATA_DIRS.reduce((sum, path) => sum + dirBytes(path), 0)
}

function storageFull() {
  return storageUsedBytes() >= STORAGE_LIMIT_BYTES * (STORAGE_GUARD_PCT / 100)
}

function buildFormatArgs(kind, quality, fps, muted = false, platform = '') {
  if (kind === 'audio') {
    const bitrate = Number(quality) || 128
    return ['-f', 'bestaudio/best[acodec!=none]', '-x', '--audio-format', 'mp3', '--audio-quality', `${bitrate}K`]
  }
  const height = quality === 'best' ? 1080 : Number(quality) || 720
  const f = Number(fps) || 30
  // TikTok/Instagram/Facebook sering vertikal dan metadata fps-nya kosong.
  // Pakai target resolusi (res) agar filter tetap kena untuk video portrait,
  // dan jangan syaratkan fps yang belum tentu ada di metadata.
  if (platform && platform !== 'YouTube') {
    const sort = `res:${height},fps:${f},vcodec:h264,acodec:m4a,proto`
    if (muted) {
      return [
        '-f', 'bestvideo/best',
        '--merge-output-format', 'mp4',
        '-S', `res:${height},vcodec:h264,proto`,
        '--postprocessor-args', `VideoConvertor:-r ${f}`,
      ]
    }
    return [
      '-f', 'bestvideo[acodec=none]+bestaudio/best[acodec!=none]/bestvideo+bestaudio/best',
      '--merge-output-format', 'mp4',
      '-S', sort,
      '--postprocessor-args', `VideoConvertor:-r ${f}`,
    ]
  }
  if (muted) {
    // Video yang dimute Instagram tidak punya stream audio: unduh video saja, lagu ditambahkan terpisah.
    return [
      '-f', `bestvideo[height<=${height}][fps<=${f}]/best[height<=${height}][fps<=${f}]/best[height<=${height}]/bestvideo/best`,
      '--merge-output-format', 'mp4',
      '--postprocessor-args', `VideoConvertor:-r ${f}`,
    ]
  }
  // Jangan pernah jatuh ke format tanpa audio: semua fallback wajib punya acodec.
  return [
    '-f', `bestvideo[height<=${height}][fps<=${f}]+bestaudio/best[height<=${height}][fps<=${f}][acodec!=none]/bestvideo[height<=${height}]+bestaudio/best[height<=${height}][acodec!=none]`,
    '--merge-output-format', 'mp4',
    '--format-sort', 'res,fps,vcodec:h264,acodec:m4a,proto',
    '--postprocessor-args', `VideoConvertor:-r ${f}`,
  ]
}

async function fetchMediaInfo(url, { retryDelaysMs = INFO_RETRY_DELAYS_MS } = {}) {
  let lastError = null
  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
    const response = await fetch(`${LOCAL_API}/api/info`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Api-Key ${LOCAL_API_KEY}` },
      body: JSON.stringify({ url }),
      signal: AbortSignal.timeout(60000),
    })
    const data = await response.json().catch(() => ({}))
    if (response.ok) return data
    const error = new Error(data.error || `HTTP ${response.status}`)
    error.code = data.code
    error.status = response.status
    lastError = error
    const retryable = data.code === 'PROVIDER_TIMEOUT' || response.status === 503 || response.status === 504
    if (!retryable || attempt >= retryDelaysMs.length) throw error
    // Server tetap memproses yt-dlp di latar; permintaan berikutnya memakai
    // hasil yang sudah selesai tanpa mengulang yt-dlp.
    log('info timeout; mencoba lagi memakai hasil latar')
    await sleep(Number(retryDelaysMs[attempt]) || 0)
  }
  throw lastError || new Error('Metadata tidak dapat diambil.')
}

async function downloadMedia({ dir, url, kind, quality, platform, fps, song }) {
  const isYouTube = platform === 'YouTube'
  const common = [
    '--no-playlist', '--no-progress', '--no-warnings', '--newline',
    '--socket-timeout', '20', '--retries', '3',
    '--js-runtimes', 'node',
    '-o', join(dir, 'media.%(ext)s'),
    '--print', 'after_move:%(title)s',
    '--print', 'after_move:%(filepath)s',
  ]
  const formatArgs = buildFormatArgs(kind, quality, fps, Boolean(song), platform)
  const commonArgs = [...common]
  if (isYouTube) commonArgs.push('--match-filter', `duration <= ${MAX_DURATION_SEC}`)
  // Provider PO token HTTP lebih cepat; matikan provider skrip yang bisa timeout 15 dtk.
  if (isYouTube) commonArgs.push('--extractor-args', 'youtubepot-bgutilscript:server_home=/nonexistent')
  // Cookies hanya untuk Instagram/TikTok/Facebook. YouTube memakai PO token (tanpa cookies)
  // dan proksi egress bila IP VPS kena bot-check.
  const cookieSource = platform === 'Facebook' ? (FACEBOOK_COOKIES_FILE || COOKIES_FILE) : COOKIES_FILE
  const runOnce = async (extra = [], useCookies = !isYouTube) => {
    const args = [...commonArgs, ...formatArgs, ...extra, url]
    if (!useCookies || !cookieSource || !existsSync(cookieSource)) return run(YTDLP_BIN, args, JOB_TIMEOUT_MS)
    const tempCookies = join(dir, `cookies-${randomBytes(4).toString('hex')}.txt`)
    copyFileSync(cookieSource, tempCookies)
    try {
      return await run(YTDLP_BIN, [...args, '--cookies', tempCookies], JOB_TIMEOUT_MS)
    } finally {
      rmSync(tempCookies, { force: true })
    }
  }
  const isSpaceMessage = (message) => /no space left on device|enospc|errno 28|could not create temporary directory|failed to extract/i.test(String(message || ''))
  const isGateMessage = (message) => /sign in to confirm|not a bot|403|requested format|drm protected|only images/i.test(String(message || ''))
  let result = null
  if (!isYouTube) {
    result = await runOnce()
  } else {
    let lastError = null
    let gateError = null
    const remember = (error) => {
      const text = String(error?.message || error || '')
      if (isSpaceMessage(text)) throw error
      lastError = error
      if (isGateMessage(text)) gateError = error
    }
    // Fallback berlapis: tiap proksi dicoba dengan dua set client, lalu
    // koneksi langsung dengan set client lain. Berhenti di percobaan pertama
    // yang berhasil; error ruang disk langsung menghentikan semua percobaan.
    const proxies = pickYtProxies()
    const clientVariants = ['web_safari,visionos', 'visionos,web_safari']
    let proxyAttempts = 0
    for (let index = 0; index < proxies.length && !result; index += 1) {
      const proxy = proxies[index]
      let proxyOk = false
      for (let variant = 0; variant < clientVariants.length && !result; variant += 1) {
        if (proxyAttempts > 0) await sleep(1000)
        proxyAttempts += 1
        const dup = variant > 0 ? ';formats=duplicate' : ''
        const startedAt = Date.now()
        try {
          result = await runOnce(['--proxy', proxy, '--extractor-args', `youtube:player_client=${clientVariants[variant]};fetch_pot=always${dup}`])
          markYtProxy(proxy, true, Date.now() - startedAt)
          proxyOk = true
          log(`YouTube lewat proksi egress berhasil (percobaan ${proxyAttempts})`)
        } catch (error) {
          markYtProxy(proxy, false, Date.now() - startedAt)
          remember(error)
          log(`YouTube proksi percobaan ${proxyAttempts} gagal: ${String(error?.message || error).split('\n')[0].slice(0, 180)}`)
        }
      }
      if (!proxyOk) markYtProxy(proxy, false)
    }
    for (let attempt = 0; attempt < YT_CLIENT_SETS.length && !result; attempt += 1) {
      if (attempt > 0) await sleep(1500)
      try {
        result = await runOnce(['--extractor-args', `youtube:player_client=${YT_CLIENT_SETS[attempt]};fetch_pot=always${attempt > 0 ? ';formats=duplicate' : ''}`])
        if (attempt > 0) log(`YouTube lewat koneksi langsung berhasil (client set ${attempt + 1})`)
      } catch (error) {
        remember(error)
      }
    }
    if (!result) throw gateError || lastError || new Error('yt-dlp gagal')
  }
  const lines = result.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  let file = lines[lines.length - 1]
  const title = lines[lines.length - 2] || 'kinosave'
  if (!file || !existsSync(file)) {
    const candidates = readdirSync(dir).filter((name) => !name.endsWith('.part') && !name.endsWith('.ytdl'))
    if (!candidates.length) throw new Error('File hasil download tidak ditemukan.')
    candidates.sort((a, b) => statSync(join(dir, b)).size - statSync(join(dir, a)).size)
    file = join(dir, candidates[0])
  }
  if (song) {
    const songDir = join(dir, 'song')
    mkdirSync(songDir, { recursive: true })
    await run(YTDLP_BIN, ['--no-playlist', '--no-progress', '--no-warnings', '--socket-timeout', '20', '--retries', '3', '-f', 'bestaudio/best', '-o', join(songDir, 'song.%(ext)s'), `scsearch1:${song}`], JOB_TIMEOUT_MS)
    const songName = readdirSync(songDir).find((name) => !name.endsWith('.part') && !name.endsWith('.ytdl'))
    if (!songName) throw new Error(`Lagu "${song}" tidak ditemukan di SoundCloud.`)
    const merged = join(dir, 'video-with-song.mp4')
    await run('ffmpeg', ['-y', '-loglevel', 'error', '-i', file, '-i', join(songDir, songName), '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-shortest', '-movflags', '+faststart', merged], JOB_TIMEOUT_MS)
    file = merged
  }
  await assertHasAudio(file, kind)
  return { file, title: safeTitle(title) }
}

function friendlyError(message, platform) {
  if (/sign in to confirm|not a bot|confirm you.re not a bot/i.test(message)) return 'YouTube sedang memblokir server ini. Coba lagi beberapa saat atau pakai link lain.'
  if (/RATE_LIMIT_CHAT/i.test(message)) return `Batas unduhan per jam tercapai (maksimal ${BOT_HOURLY_LIMIT}/jam). Coba lagi nanti.`
  if (/DISK_FULL/i.test(message)) return 'Penyimpanan server KinoSave hampir penuh. Coba lagi nanti.'
  if (/ruang disk server|penyimpanan server penuh|ENOSPC|No space left on device|Could not create temporary directory|Failed to extract/i.test(message)) return 'Ruang disk server sedang penuh. Coba lagi beberapa saat.'
  if (/ip address is blocked|blocked from accessing/i.test(message)) return 'Platform memblokir server ini untuk post tersebut. Coba pakai link lain.'
  if (/no video|tidak berisi video/i.test(message)) return 'Post ini tidak berisi video yang bisa diunduh.'
  if (/TIMEOUT/i.test(message)) return 'Download terlalu lama dan dihentikan.'
  if (/AUDIO_MISSING/i.test(message)) {
    if (/instagram/i.test(String(platform || ''))) return 'Instagram mematikan audio video ini karena lisensi musik atau audio aslinya tidak tersedia. Video beraudio tidak bisa diunduh dari link ini.'
    return 'File hasil tidak berisi audio. Coba lagi beberapa saat atau pilih resolusi lain.'
  }
  if (/Requested format is not available/i.test(message)) {
    if (/instagram/i.test(String(platform || ''))) return 'Instagram mematikan audio video ini karena lisensi musik atau audio aslinya tidak tersedia. Video beraudio tidak bisa diunduh dari link ini.'
    return 'Format tidak tersedia di server. Coba resolusi lain atau pilih Audio MP3.'
  }
  if (/sign in to confirm|not a bot|403/i.test(message)) return 'YouTube menolak permintaan dari server ini (verifikasi bot). Coba lagi beberapa saat atau pakai link lain.'
  if (/match filter|duration/i.test(message)) return `Video terlalu panjang (maksimal ${Math.round(MAX_DURATION_SEC / 60)} menit).`
  if (/Unsupported URL/i.test(message)) return 'Link tidak didukung.'
  if (/Private|login required|empty media|No video|not available/i.test(message)) return 'Konten privat atau tidak tersedia.'
  return 'Download gagal. Coba lagi beberapa saat.'
}

function sizeLabel(mbValue) {
  const value = Number(mbValue)
  if (!Number.isFinite(value) || value <= 0) return ''
  if (value < 1) return `±${Math.round(value * 100) / 100} MB`
  return `±${Math.round(value * 10) / 10} MB`
}

function estimateSizeMb(item, height, fps = null) {
  const key = String(height)
  const byFps = item?.sizesByFps && typeof item.sizesByFps === 'object' ? item.sizesByFps[key] : null
  if (fps != null && byFps && Number(byFps[String(fps)]) > 0) return Number(byFps[String(fps)])
  const plain = Number(item?.sizes?.[key])
  return Number.isFinite(plain) && plain > 0 ? plain : 0
}

function fitsTelegram(mbValue) {
  const value = Number(mbValue)
  return !(value > 0) || value <= MAX_UPLOAD_MB
}

// Resolusi dianggap muat bila setidaknya satu FPS yang tersedia muat di Telegram.
function resolutionFits(item, height) {
  const key = String(height)
  const byFps = item?.sizesByFps && typeof item.sizesByFps === 'object' ? item.sizesByFps[key] : null
  if (byFps && typeof byFps === 'object') {
    const values = Object.values(byFps).map((v) => Number(v)).filter((v) => v > 0)
    if (values.length) return values.some((v) => v <= MAX_UPLOAD_MB)
  }
  return fitsTelegram(estimateSizeMb(item, height))
}

function sizesEst(item, height, fps = null) {
  const est = estimateSizeMb(item, height, fps)
  const label = sizeLabel(est)
  if (!label) return ''
  return `\nPerkiraan ukuran: ${label}${fitsTelegram(est) ? '' : ` ⚠️ melebihi batas unggah bot (${MAX_UPLOAD_MB} MB)`}`
}

function videoChoiceLabel(height, sizes) {
  const est = sizes && sizes[String(height)]
  const label = sizeLabel(est)
  return label ? `${height}p · ${label}` : `${height}p`
}

function resolutionChoiceLabel(item, height) {
  const key = String(height)
  const byFps = item?.sizesByFps && typeof item.sizesByFps === 'object' ? item.sizesByFps[key] : null
  const values = byFps && typeof byFps === 'object' ? Object.values(byFps).map((v) => Number(v)).filter((v) => v > 0) : []
  let est = Number(item?.sizes?.[key]) || 0
  // Bila hanya sebagian FPS yang muat, tampilkan ukuran terkecil yang muat.
  if (values.length && fitsTelegram(Math.min(...values))) est = Math.min(...values)
  const label = sizeLabel(est)
  if (!label) return `${height}p`
  return fitsTelegram(est) ? `${height}p · ${label}` : `${height}p · ${label} ⚠️`
}

function overLimitPayload(item, token, height, fps = null) {
  const est = estimateSizeMb(item, height, fps)
  const all = Array.isArray(item?.resolutions) && item.resolutions.length
    ? item.resolutions.map((v) => Number(v)).filter(Boolean)
    : Object.keys(item?.sizes || {}).map((v) => Number(v)).filter(Boolean)
  const fits = all.filter((h) => resolutionFits(item, h))
  const buttons = chunkButtons(fits.map((h) => ({
    text: resolutionChoiceLabel(item, h),
    callback_data: `kdl|res|${token}|${h}`,
  })), 3)
  if (!buttons.length) buttons.push([{ text: '🎵 Pilih Audio MP3', callback_data: `kdl|audio|${token}|128` }])
  buttons.push([{ text: '❌ Batal', callback_data: 'kdl|cancel' }])
  const fpsText = fps ? ` ${fps}fps` : ''
  const sizeText = sizeLabel(est)
  const text = fits.length
    ? `⚠️ ${height}p${fpsText}${sizeText ? ` ${sizeText}` : ''} melebihi batas unggah bot (${MAX_UPLOAD_MB} MB).\n\nPilih resolusi yang muat di Telegram:`
    : `⚠️ ${height}p${fpsText}${sizeText ? ` ${sizeText}` : ''} melebihi batas unggah bot (${MAX_UPLOAD_MB} MB).\n\nTidak ada resolusi video yang muat di Telegram. Coba Audio MP3.`
  return { text, reply_markup: { inline_keyboard: buttons } }
}

function audioChoiceLabel(bitrate, durationSec) {
  const duration = Number(durationSec)
  const kbps = Number(bitrate)
  if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(kbps)) return `${bitrate} kbps`
  return `${bitrate} kbps · ${sizeLabel((kbps * 1000 / 8) * duration / (1024 * 1024))}`
}

let queue = Promise.resolve()
let pendingCount = 0
function enqueue(task) {
  pendingCount += 1
  queue = queue
    .then(task)
    .catch((error) => log('job gagal:', error?.stack || error))
    .finally(() => { pendingCount = Math.max(0, pendingCount - 1) })
  return queue
}
function queuePosition() { return pendingCount + 1 }

const cancelledQueued = new Set()
function cancelQueuedMessage(messageId) { cancelledQueued.add(String(messageId)) }
function takeCancelledMessage(messageId) {
  const key = String(messageId)
  const had = cancelledQueued.has(key)
  cancelledQueued.delete(key)
  return had
}

const chatDownloadTimes = new Map()
function allowChatDownload(chatId, now = Date.now()) {
  const key = String(chatId)
  const list = (chatDownloadTimes.get(key) || []).filter((at) => now - at < 3600 * 1000)
  if (list.length >= BOT_HOURLY_LIMIT) {
    chatDownloadTimes.set(key, list)
    return false
  }
  list.push(now)
  chatDownloadTimes.set(key, list)
  return true
}

async function processJob({ chatId, messageId, url, platform, kind, quality, fps, title, song }) {
  const edit = (text) => tg('editMessageText', { chat_id: chatId, message_id: messageId, text, disable_web_page_preview: true }).catch(() => {})
  if (takeCancelledMessage(messageId)) {
    await edit('❌ Dibatalkan dari antrean.')
    return
  }
  const dir = join(TMP_ROOT, randomBytes(6).toString('hex'))
  activeJobDirs.add(dir)
  try {
    if (!allowChatDownload(chatId)) throw new Error('RATE_LIMIT_CHAT')
    rememberJob(chatId, { url, platform, kind, quality, fps, title })
    if (storageFull()) throw new Error('DISK_FULL')
    mkdirSync(dir, { recursive: true })
    await edit('⏳ Mengunduh...')
    const startedAt = Date.now()
    const media = await downloadMedia({ dir, url, kind, quality, platform, fps, song })
    const size = statSync(media.file).size
    if (size > MAX_UPLOAD_BYTES) {
      await edit(`⚠️ File ${mb(size)} MB melebihi batas unggah bot (${MAX_UPLOAD_MB} MB). Coba resolusi lebih rendah atau pilih Audio MP3.`)
      return
    }
    await edit(`📤 Mengunggah ke Telegram... (${mb(size)} MB)`)
    const form = new FormData()
    form.set('chat_id', String(chatId))
    if (kind === 'audio') {
      form.set('title', media.title.slice(0, 60))
      form.set('caption', `${mb(size)} MB`)
      form.set('audio', await openAsBlob(media.file, { type: 'audio/mpeg' }), 'audio.mp3')
      await tg('sendAudio', form, 600000)
    } else {
      form.set('supports_streaming', 'true')
      form.set('caption', `${media.title} (${mb(size)} MB)`.slice(0, 1000))
      form.set('video', await openAsBlob(media.file, { type: 'video/mp4' }), 'video.mp4')
      await tg('sendVideo', form, 600000)
    }
    await tg('deleteMessage', { chat_id: chatId, message_id: messageId }).catch(() => {})
    const oldErrorId = lastJobs[String(chatId)]?.errorMsgId
    if (oldErrorId && oldErrorId !== messageId) {
      await tg('deleteMessage', { chat_id: chatId, message_id: oldErrorId }).catch(() => {})
    }
    setErrorMsg(chatId, null)
    log(`selesai ${platform} ${kind}/${quality} ${mb(size)}MB dalam ${Math.round((Date.now() - startedAt) / 1000)}s`)
  } catch (error) {
    log('job error:', error?.stack || error)
    setErrorMsg(chatId, messageId)
    await edit(`❌ ${friendlyError(String(error?.message || error), platform)}\n\nKetik /retry untuk coba lagi.`)
  } finally {
    activeJobDirs.delete(dir)
    rmSync(dir, { recursive: true, force: true })
  }
}

const HELP_TEXT = [
  'KinoSave - download video dari YouTube, Instagram, TikTok, atau Facebook.',
  '',
  'Cara pakai:',
  '/menu  - tampilkan menu tombol',
  '/download <link>  - contoh: /download https://youtu.be/xxxx',
  '/retry  - ulangi unduhan terakhir dengan pilihan yang sama',
  '/status  - cek kesehatan layanan server',
  '/help  - tampilkan bantuan ini',
  '',
  'Atau kirim link langsung; bot akan minta pilih resolusi lalu FPS.',
  '',
  'Batasan:',
  `- Durasi video maksimal ${Math.round(MAX_DURATION_SEC / 60)} menit`,
  '- Ukuran file ke Telegram maksimal 50 MB',
  '- File dihapus otomatis setelah dikirim',
  `- Maksimal ${BOT_HOURLY_LIMIT} unduhan per jam per chat`,
  '- Bisa kirim beberapa link sekaligus (maksimal 5, kualitas default 720p 30fps)',
].join('\n')

function readPid(name) {
  try { return readFileSync(join(RUN_DIR, `${name}.pid`), 'utf8').trim() || null } catch { return null }
}
function pidAlive(pid) {
  if (!pid) return false
  try { process.kill(Number(pid), 0); return true } catch { return false }
}
function serviceState(name) {
  const pid = readPid(name)
  if (pid && pidAlive(pid)) return `✅ ${name}: RUN (pid ${pid})`
  return `❌ ${name}: STOP`
}
function youtubeProxyStatus(now = Date.now()) {
  const lines = []
  const stable = loadStableYtProxies()
  const all = loadYtProxies()
  const cooling = all.filter((proxy) => (ytProxyCooldown.get(proxy) || 0) > now).length
  lines.push(stable.length
    ? `🔒 Proksi stabil: terpasang (${stable.map(proxyHost).join(', ')})`
    : '🔒 Proksi stabil: belum diatur (memakai proksi publik)')
  lines.push(`🔀 Proksi YouTube: ${all.length} aktif, ${cooling} cooldown`)
  try {
    const mtime = statSync(YOUTUBE_PROXY_FILE).mtimeMs
    lines.push(`   daftar diperbarui: ${new Date(mtime).toISOString().replace('T', ' ').slice(0, 16)} UTC`)
  } catch { lines.push('   daftar proksi belum ada') }
  try {
    const lastSec = Number(readFileSync(LAST_PROXY_REFRESH_FILE, 'utf8').trim())
    if (Number.isFinite(lastSec) && lastSec > 0) {
      const elapsed = Math.max(0, Math.floor(now / 1000) - lastSec)
      const nextMin = Math.max(0, Math.ceil((PROXY_REFRESH_INTERVAL_SEC - elapsed) / 60))
      lines.push(`   refresh berikutnya: ± ${nextMin} menit lagi`)
    } else lines.push('   refresh berikutnya: belum tercatat')
  } catch { lines.push('   refresh berikutnya: belum tercatat') }
  if (!all.length) lines.push('   ⚠️ Tidak ada proksi; YouTube pakai koneksi langsung (rawan bot-check).')
  return lines
}

function healthStatusLines(now = Date.now()) {
  const labels = { youtube: 'YouTube', tiktok: 'TikTok', instagram: 'Instagram', facebook: 'Facebook' }
  let history = []
  try {
    const loaded = JSON.parse(readFileSync(HEALTH_FILE, 'utf8'))
    if (Array.isArray(loaded)) history = loaded
  } catch { return [] }
  if (!history.length) return []
  const lines = ['', '🩺 Cek platform (monitor):']
  for (const key of Object.keys(labels)) {
    const entries = history.filter((item) => item && item.key === key && typeof item.at === 'number')
    if (!entries.length) continue
    const last = entries[entries.length - 1]
    const day = entries.filter((item) => now - item.at <= 24 * 3600 * 1000)
    const okCount = day.filter((item) => item.ok).length
    const ageMin = Math.max(0, Math.round((now - last.at) / 60000))
    const pct = day.length ? Math.round((okCount / day.length) * 100) : 0
    const ms = Number.isFinite(Number(last.ms)) ? `${(Number(last.ms) / 1000).toFixed(1)} dtk` : '-'
    lines.push(`   ${last.ok ? '✅' : '❌'} ${labels[key]}: ${last.ok ? 'OK' : 'gagal'} ${ageMin} mnt lalu (${ms}) · 24 jam: ${pct}% (${okCount}/${day.length})`)
  }
  return lines.length > 2 ? lines : []
}

function facebookCookieStatus() {
  if (!FACEBOOK_COOKIES_FILE) return '🍪 Cookies Facebook: belum diatur (video publik tetap bisa)'
  if (!existsSync(FACEBOOK_COOKIES_FILE)) return '🍪 Cookies Facebook: ⚠️ file tidak ditemukan'
  try {
    const content = readFileSync(FACEBOOK_COOKIES_FILE, 'utf8')
    const names = new Set()
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.startsWith('#HttpOnly_') ? rawLine.slice('#HttpOnly_'.length) : rawLine
      if (!line || line.startsWith('#')) continue
      const parts = line.split('\t')
      names.add(parts.length >= 7 ? parts[5] : parts[0])
    }
    const missing = ['c_user', 'xs'].filter((name) => !names.has(name))
    if (missing.length) return `🍪 Cookies Facebook: ⚠️ tidak lengkap (kurang ${missing.join(', ')})`
    const ageDays = Math.round((Date.now() - statSync(FACEBOOK_COOKIES_FILE).mtimeMs) / 86400000)
    return `🍪 Cookies Facebook: ✅ terpasang (umur ${ageDays} hari)`
  } catch {
    return '🍪 Cookies Facebook: ⚠️ file tidak bisa dibaca'
  }
}

function buildStatus() {
  const now = new Date()
  const lines = [`📊 Status KinoSave — ${now.toISOString().replace('T', ' ').slice(0, 19)} UTC`, '']
  const names = ['api', 'bot', 'monitor', 'tunnel', 'watchdog']
  for (const name of names) lines.push(serviceState(name))
  lines.push(`🏷️ Versi: ${appVersion()}`)
  if (!existsSync(BOT_FLAG)) lines.push('ℹ️ bot: NONAKTIF (file enabled tidak ada)')

  const apiPid = readPid('api')
  lines.push(apiPid && pidAlive(apiPid) ? '   api lokal: port 9001 aktif' : '   api lokal: tidak berjalan')

  try {
    const used = storageUsedBytes()
    lines.push('', `💾 Penyimpanan KinoSave: ${mb(used)} MB dari batas ${(STORAGE_LIMIT_BYTES / (1024 * 1024 * 1024)).toFixed(1)} GB`)
    lines.push(used >= STORAGE_LIMIT_BYTES ? '   ⚠️ Penyimpanan KinoSave menipis!' : '   ✅ Penyimpanan KinoSave aman')
  } catch { lines.push('', '💾 Penyimpanan KinoSave: gagal dibaca') }

  lines.push('', facebookCookieStatus())
  lines.push('', ...youtubeProxyStatus(now.getTime()))
  lines.push(...healthStatusLines(now.getTime()))

  try {
    const up = Math.floor(Number(readFileSync('/proc/uptime', 'utf8').split(' ')[0]))
    const h = Math.floor(up / 3600), m = Math.floor((up % 3600) / 60)
    lines.push('', `⏱️ Server hidup: ${h} jam ${m} menit`)
  } catch {}

  lines.push('', 'Cek manual: ketik /status lagi kapan saja.')
  return lines.join('\n')
}

function parseDownloadCommand(text) {
  const match = text.match(/^\/(?:download|dl)(?:@\w+)?(?:\s+([\s\S]+))?$/i)
  if (!match) return null
  return { arg: (match[1] || '').trim() }
}

function chunkButtons(items, perRow = 3) {
  const rows = []
  let row = []
  for (const item of items) {
    row.push(item)
    if (row.length >= perRow) { rows.push(row); row = [] }
  }
  if (row.length) rows.push(row)
  return rows
}

const QUICK_MENU = {
  video: '⬇️ Download Video',
  audio: '🎵 Download Audio',
  status: '📊 Status Server',
  retry: '🔁 Ulangi Terakhir',
}

async function sendMenu(chatId) {
  await tg('sendMessage', {
    chat_id: chatId,
    text: 'KinoSave — pilih menu cepat di bawah ini.\nAtau kirim link YouTube/Instagram/TikTok/Facebook langsung.',
    reply_markup: {
      keyboard: [
        [{ text: QUICK_MENU.video }, { text: QUICK_MENU.audio }],
        [{ text: QUICK_MENU.status }, { text: QUICK_MENU.retry }],
      ],
      resize_keyboard: true,
      is_persistent: true,
      input_field_placeholder: 'Pilih menu cepat...',
    },
  })
}

async function retryLast(chatId) {
  const last = lastJobs[String(chatId)]
  if (!last?.url) {
    await tg('sendMessage', { chat_id: chatId, text: 'Belum ada unduhan untuk diulang. Kirim link dulu.' })
    return
  }
  const kind = last.kind === 'audio' ? 'audio' : 'video'
  const label = kind === 'audio' ? `audio ${last.quality} kbps` : `${last.quality}p ${last.fps || 30}fps`
  const sent = await tg('sendMessage', {
    chat_id: chatId,
    text: `🔁 Mengulang unduhan terakhir: ${safeTitle(last.title)}\n${last.platform} — ${label}\n🕒 Antrean posisi ${queuePosition()}`,
    disable_web_page_preview: true,
  })
  await tg('editMessageReplyMarkup', { chat_id: chatId, message_id: sent.message_id, reply_markup: { inline_keyboard: [[{ text: '⏹ Batalkan antrean', callback_data: `kdl|stop|${sent.message_id}` }]] } }).catch(() => {})
  enqueue(() => processJob({
    chatId, messageId: sent.message_id, url: last.url, platform: last.platform,
    kind, quality: last.quality, fps: last.fps, title: last.title,
  }))
}

async function chooseMode(chatId, mode) {
  chatState.set(String(chatId), { mode, awaitingLink: true, createdAt: Date.now() })
  await tg('sendMessage', {
    chat_id: chatId,
    text: mode === 'audio'
      ? '🎵 Mode audio dipilih. Silakan kirim link YouTube/Instagram/TikTok/Facebook.'
      : '⬇️ Mode video dipilih. Silakan kirim link YouTube/Instagram/TikTok/Facebook.',
  })
}

async function handleLink(chatId, link, mode) {
  let title = link.platform
  let resolutions = mode === 'audio' ? AUDIO_BITRATES : (link.platform === 'YouTube' ? YT_FALLBACK_RES : IG_TT_RES)
  let fpsList = FPS_FALLBACK
  let fpsByRes = null
  let sizes = null
  let sizesByFps = null
  let duration = null
  let hasAudio = true
  let song = ''
  try {
    const info = await fetchMediaInfo(link.url)
    if (info.hasAudio === false) hasAudio = false
    if (typeof info.song === 'string') song = info.song.trim()
    if (info.title) title = info.title
    if (Array.isArray(info.resolutions) && info.resolutions.length) resolutions = info.resolutions.map((v) => Number(v)).filter(Boolean)
    if (Array.isArray(info.fps) && info.fps.length) {
      const detected = info.fps.map((v) => Number(v)).filter((v) => FPS_ALLOWED.includes(v))
      if (detected.length) fpsList = detected
    }
    if (info.fpsByRes && typeof info.fpsByRes === 'object') fpsByRes = info.fpsByRes
    if (info.sizes && typeof info.sizes === 'object') sizes = info.sizes
    if (info.sizesByFps && typeof info.sizesByFps === 'object') sizesByFps = info.sizesByFps
    const d = Number(info.duration)
    if (Number.isFinite(d) && d > 0) duration = d
  } catch (error) {
    log('info gagal:', error?.message || error)
  }
  if (!hasAudio) {
    if (!song) {
      await tg('sendMessage', {
        chat_id: chatId,
        text: `❌ Audio tidak tersedia untuk video ${link.platform} ini.\n\n${link.platform} mematikan audio video ini karena lisensi musik atau audio aslinya tidak tersedia, jadi tidak ada file beraudio yang bisa diunduh.\n\nCoba link lain, atau kirim ulang link ini nanti bila audionya sudah aktif kembali.`,
        disable_web_page_preview: true,
      })
      return
    }
    const fixToken = createToken()
    const fixRes = Array.isArray(resolutions) && resolutions.length ? Math.max(...resolutions) : 720
    pending.set(fixToken, {
      url: link.url,
      platform: link.platform,
      chatId: String(chatId),
      kind: 'video',
      title: safeTitle(title),
      resolutions,
      fpsList,
      fpsByRes,
      sizes,
      sizesByFps,
      duration,
      song,
      quality: String(fixRes),
      fps: pickFpsList({ fpsByRes, fpsList }, fixRes)[0],
      createdAt: Date.now(),
    })
    await tg('sendMessage', {
      chat_id: chatId,
      text: `⚠ Audio video ${link.platform} ini dimatikan oleh ${link.platform} karena lisensi musik, jadi file aslinya tidak punya suara.\n\n🎵 Lagu di caption: ${song}\n\nBot bisa ambil lagu itu dari SoundCloud lalu menggabungkannya ke video. Posisi lagu bisa berbeda dari video aslinya.`,
      disable_web_page_preview: true,
      reply_markup: {
        inline_keyboard: [
          [{ text: '🎵 Tambahkan lagu dari caption', callback_data: `kdl|fix|${fixToken}` }],
          [{ text: '❌ Batal', callback_data: 'kdl|cancel' }],
        ],
      },
    })
    return
  }
  const token = createToken()
  pending.set(token, {
    url: link.url,
    platform: link.platform,
    chatId: String(chatId),
    kind: mode === 'audio' ? 'audio' : 'video',
    title: safeTitle(title),
    resolutions,
    fpsList,
    fpsByRes,
    sizes,
    sizesByFps,
    duration,
    createdAt: Date.now(),
  })

  const durationLine = duration ? `⏱️ Durasi: ${Math.floor(duration / 60)}:${String(Math.round(duration % 60)).padStart(2, '0')}\n` : ''
  if (mode === 'audio') {
    const buttons = chunkButtons(AUDIO_BITRATES.map((b) => ({ text: audioChoiceLabel(b, duration), callback_data: `kdl|audio|${token}|${b}` })), 3)
    buttons.push([{ text: '❌ Batal', callback_data: 'kdl|cancel' }])
    await tg('sendMessage', {
      chat_id: chatId,
      text: `🎵 ${link.platform}\n${safeTitle(title)}\n${durationLine}Format: MP3\n\nPilih kualitas audio:`,
      disable_web_page_preview: true,
      reply_markup: { inline_keyboard: buttons },
    })
    return
  }

  const sizeInfo = { resolutions, sizes, sizesByFps }
  const fittingRes = resolutions.filter((h) => resolutionFits(sizeInfo, h))
  const overRes = resolutions.filter((h) => !fittingRes.includes(h))
  const resButtons = chunkButtons(resolutions.map((h) => ({ text: resolutionChoiceLabel(sizeInfo, h), callback_data: `kdl|res|${token}|${h}` })), 3)
  resButtons.push([{ text: '❌ Batal', callback_data: 'kdl|cancel' }])
  const estimateNote = sizes && Object.keys(sizes).length ? '\nPerkiraan ukuran di tombol.' : ''
  const limitNote = overRes.length
    ? `\n⚠️ Batas unggah bot ${MAX_UPLOAD_MB} MB. ${fittingRes.length ? `Resolusi muat: ${fittingRes.map((h) => `${h}p`).join(', ')}.` : 'Tidak ada resolusi video yang muat; pilih Audio MP3.'}`
    : ''
  await tg('sendMessage', {
    chat_id: chatId,
    text: `🎞️ ${link.platform}\n${safeTitle(title)}\n${durationLine}Format: MP4 (H.264/AAC)${estimateNote}${limitNote}\n\nPilih resolusi:`,
    disable_web_page_preview: true,
    reply_markup: { inline_keyboard: resButtons },
  })
}

async function handleBatch(chatId, links, mode) {
  const list = links.slice(0, 5)
  const suffix = links.length > 5 ? ' (sisanya diabaikan; maksimal 5 link)' : ''
  await tg('sendMessage', {
    chat_id: chatId,
    text: `📦 ${list.length} link terdeteksi${suffix}. Diproses satu per satu dengan ${mode === 'audio' ? 'audio 128 kbps' : 'video 720p 30fps'}.`,
    disable_web_page_preview: true,
  })
  for (let index = 0; index < list.length; index += 1) {
    const link = list[index]
    enqueue(async () => {
      const sent = await tg('sendMessage', {
        chat_id: chatId,
        text: `⏳ Link ${index + 1}/${list.length}: ${link.platform} — posisi antrean ${queuePosition()}`,
        disable_web_page_preview: true,
      })
      await tg('editMessageReplyMarkup', { chat_id: chatId, message_id: sent.message_id, reply_markup: { inline_keyboard: [[{ text: '⏹ Batalkan antrean', callback_data: `kdl|stop|${sent.message_id}` }]] } }).catch(() => {})
      await processJob({
        chatId, messageId: sent.message_id, url: link.url, platform: link.platform,
        kind: mode === 'audio' ? 'audio' : 'video',
        quality: mode === 'audio' ? '128' : '720',
        fps: mode === 'audio' ? null : 30,
        title: link.platform,
      })
    })
  }
}

async function handleMessage(message) {
  const chatId = message.chat?.id
  if (!chatId || !ALLOWED_CHATS.has(String(chatId))) { log('abaikan chat tidak diizinkan:', chatId); return }
  const text = (message.text || '').trim()
  if (!text) return

  if (text === QUICK_MENU.video || text === QUICK_MENU.audio) {
    await chooseMode(chatId, text === QUICK_MENU.audio ? 'audio' : 'video')
    return
  }
  if (text === QUICK_MENU.status) {
    await tg('sendMessage', { chat_id: chatId, text: buildStatus(), disable_web_page_preview: true })
    return
  }
  if (text === QUICK_MENU.retry) {
    await retryLast(chatId)
    return
  }

  if (text === '/start' || text === '/help' || text === '/menu' || /^\/(start|help|menu)(@\w+)?$/i.test(text)) {
    await sendMenu(chatId)
    return
  }
  if (text === '/id' || /^\/id(@\w+)?$/i.test(text)) {
    await tg('sendMessage', { chat_id: chatId, text: `Chat ID: ${chatId}` })
    return
  }
  if (text === '/status' || /^\/status(@\w+)?$/i.test(text)) {
    await tg('sendMessage', { chat_id: chatId, text: buildStatus(), disable_web_page_preview: true })
    return
  }
  if (text === '/retry' || /^\/retry(@\w+)?$/i.test(text)) {
    await retryLast(chatId)
    return
  }

  const cmd = parseDownloadCommand(text)
  if (cmd) {
    if (!cmd.arg) {
      await sendMenu(chatId)
      return
    }
    const links = extractLinks(cmd.arg, 6)
    if (!links.length) {
      await tg('sendMessage', { chat_id: chatId, text: 'Link belum didukung. Kirim link YouTube, Instagram, TikTok, atau Facebook.' })
      return
    }
    const state = chatState.get(String(chatId))
    const mode = state?.mode || 'video'
    chatState.delete(String(chatId))
    if (links.length > 1) await handleBatch(chatId, links, mode)
    else await handleLink(chatId, links[0], mode)
    return
  }

  if (/^\/\w+/.test(text)) return

  const links = extractLinks(text, 6)
  if (links.length) {
    const state = chatState.get(String(chatId))
    const mode = state?.mode || 'video'
    chatState.delete(String(chatId))
    if (links.length > 1) await handleBatch(chatId, links, mode)
    else await handleLink(chatId, links[0], mode)
    return
  }

  // awaiting link but no link sent
  const state = chatState.get(String(chatId))
  if (state?.awaitingLink) {
    await tg('sendMessage', { chat_id: chatId, text: 'Kirim link YouTube/Instagram/TikTok/Facebook untuk melanjutkan.' })
  }
}

async function handleCallback(query) {
  const message = query.message
  const chatId = message?.chat?.id
  const messageId = message?.message_id
  const parts = String(query.data || '').split('|')
  if (parts[0] !== CB_PREFIX) return
  await tg('answerCallbackQuery', { callback_query_id: query.id }).catch(() => {})
  if (!chatId || !ALLOWED_CHATS.has(String(chatId))) return

  const action = parts[1]

  if (action === 'mode') {
    const mode = parts[2] === 'audio' ? 'audio' : 'video'
    chatState.set(String(chatId), { mode, awaitingLink: true, createdAt: Date.now() })
    await tg('sendMessage', {
      chat_id: chatId,
      text: mode === 'audio'
        ? '🎵 Mode audio dipilih. Silakan kirim link YouTube/Instagram/TikTok/Facebook.'
        : '⬇️ Mode video dipilih. Silakan kirim link YouTube/Instagram/TikTok/Facebook.',
    })
    return
  }

  if (action === 'status') {
    await tg('sendMessage', { chat_id: chatId, text: buildStatus(), disable_web_page_preview: true })
    return
  }

  if (action === 'cancel') {
    await tg('editMessageText', { chat_id: chatId, message_id: messageId, text: '❌ Dibatalkan.' }).catch(() => {})
    return
  }

  if (action === 'res') {
    if (parts.length < 4) return
    const token = parts[2]
    const height = parts[3]
    const item = pending.get(token)
    if (!item) {
      await tg('editMessageText', { chat_id: chatId, message_id: messageId, text: '⌛ Sesi sudah kedaluwarsa. Kirim ulang link.' }).catch(() => {})
      return
    }
    item.quality = height
    const fpsList = pickFpsList(item, height)
    if (fpsList.length <= 1) {
      const autoFps = fpsList[0]
      if (!fitsTelegram(estimateSizeMb(item, height, autoFps))) {
        const payload = overLimitPayload(item, token, height, autoFps)
        await tg('editMessageText', { chat_id: chatId, message_id: messageId, ...payload }).catch(() => {})
        return
      }
      pending.delete(token)
      await tg('editMessageText', {
        chat_id: chatId,
        message_id: messageId,
        text: `🕒 Masuk antrean posisi ${queuePosition()}... (${height}p ${autoFps}fps)`,
      }).catch(() => {})
      enqueue(() => processJob({ chatId, messageId, url: item.url, platform: item.platform, kind: 'video', quality: item.quality, fps: autoFps, title: item.title }))
      return
    }
    await tg('editMessageText', {
      chat_id: chatId,
      message_id: messageId,
      text: `🎞️ ${item.platform}\n${item.title}\n\n✅ Resolusi: ${height}p`,
      disable_web_page_preview: true,
    }).catch(() => {})
    const buttons = chunkButtons(fpsList.map((f) => {
      const est = estimateSizeMb(item, height, f)
      const sizeText = sizeLabel(est)
      const over = !fitsTelegram(est)
      return { text: `${f} fps${sizeText ? ` · ${sizeText}` : ''}${over ? ' ⚠️' : ''}`, callback_data: `kdl|fps|${token}|${f}` }
    }), 2)
    buttons.push([{ text: '❌ Batal', callback_data: 'kdl|cancel' }])
    const perFpsSizes = [...new Set(fpsList.map((f) => estimateSizeMb(item, height, f)).filter((v) => v > 0))]
    const estLine = perFpsSizes.length === 1 ? sizesEst(item, height, fpsList[0]) : ''
    await tg('sendMessage', {
      chat_id: chatId,
      text: `🎞️ ${item.platform} — ${item.title}\nFormat: MP4 (H.264/AAC)${estLine}\n\nPilih FPS:`,
      disable_web_page_preview: true,
      reply_markup: { inline_keyboard: buttons },
    })
    return
  }

  if (action === 'stop') {
    const target = parts[2]
    if (!target || !/^\d+$/.test(target)) return
    cancelQueuedMessage(target)
    await tg('editMessageText', { chat_id: chatId, message_id: messageId, text: '❌ Dibatalkan dari antrean.' }).catch(() => {})
    await tg('editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } }).catch(() => {})
    return
  }

  if (action === 'fps') {
    if (parts.length < 4) return
    const token = parts[2]
    const fps = parts[3]
    const item = pending.get(token)
    if (!item) {
      await tg('editMessageText', { chat_id: chatId, message_id: messageId, text: '⌛ Sesi sudah kedaluwarsa. Kirim ulang link.' }).catch(() => {})
      return
    }
    const chosenFps = Number(fps)
    if (!fitsTelegram(estimateSizeMb(item, item.quality, chosenFps))) {
      item.fps = chosenFps
      const payload = overLimitPayload(item, token, item.quality, chosenFps)
      await tg('editMessageText', { chat_id: chatId, message_id: messageId, ...payload }).catch(() => {})
      return
    }
    item.fps = chosenFps
    pending.delete(token)
    await tg('editMessageText', { chat_id: chatId, message_id: messageId, text: `🕒 Masuk antrean posisi ${queuePosition()}... (${item.quality}p ${fps}fps)`, reply_markup: { inline_keyboard: [[{ text: '⏹ Batalkan antrean', callback_data: `kdl|stop|${messageId}` }]] } }).catch(() => {})
    enqueue(() => processJob({ chatId, messageId, url: item.url, platform: item.platform, kind: 'video', quality: item.quality, fps: item.fps, title: item.title }))
    return
  }

  if (action === 'fix') {
    if (parts.length < 3) return
    const token = parts[2]
    const item = pending.get(token)
    if (!item) {
      await tg('editMessageText', { chat_id: chatId, message_id: messageId, text: '⌛ Sesi sudah kedaluwarsa. Kirim ulang link.' }).catch(() => {})
      return
    }
    pending.delete(token)
    await tg('editMessageText', { chat_id: chatId, message_id: messageId, text: `🕒 Masuk antrean posisi ${queuePosition()}... (${item.quality}p + lagu caption)`, reply_markup: { inline_keyboard: [[{ text: '⏹ Batalkan antrean', callback_data: `kdl|stop|${messageId}` }]] } }).catch(() => {})
    enqueue(() => processJob({ chatId, messageId, url: item.url, platform: item.platform, kind: 'video', quality: item.quality, fps: item.fps || pickFpsList(item, item.quality)[0], title: item.title, song: item.song }))
    return
  }

  if (action === 'audio') {
    if (parts.length < 4) return
    const token = parts[2]
    const bitrate = parts[3]
    const item = pending.get(token)
    if (!item) {
      await tg('editMessageText', { chat_id: chatId, message_id: messageId, text: '⌛ Sesi sudah kedaluwarsa. Kirim ulang link.' }).catch(() => {})
      return
    }
    pending.delete(token)
    await tg('editMessageText', { chat_id: chatId, message_id: messageId, text: `🕒 Masuk antrean posisi ${queuePosition()}... (audio ${bitrate}kbps)`, reply_markup: { inline_keyboard: [[{ text: '⏹ Batalkan antrean', callback_data: `kdl|stop|${messageId}` }]] } }).catch(() => {})
    enqueue(() => processJob({ chatId, messageId, url: item.url, platform: item.platform, kind: 'audio', quality: bitrate, fps: null, title: item.title }))
    return
  }
}

async function handleUpdate(update) {
  if (update.message) await handleMessage(update.message)
  else if (update.callback_query) await handleCallback(update.callback_query)
}

async function main() {
  if (!TOKEN) { console.error('TELEGRAM_BOT_TOKEN belum diisi'); process.exit(1) }
  mkdirSync(RUN_DIR, { recursive: true })
  if (!(await acquireLock('bot'))) process.exit(0)
  mkdirSync(TMP_ROOT, { recursive: true })
  for (const name of readdirSync(TMP_ROOT)) rmSync(join(TMP_ROOT, name), { recursive: true, force: true })
  if (pruneLastJobs()) saveLastJobs()
  setInterval(() => {
    const removed = pruneBotTemp()
    if (removed > 0) log(`bersih-bersih temp bot: ${removed} folder lama dihapus`)
    if (pruneLastJobs()) saveLastJobs()
  }, 30 * 60 * 1000).unref()
  const me = await tg('getMe').catch(() => null)
  log(`bot mulai @${me?.username || '?'}; chat diizinkan: ${[...ALLOWED_CHATS].join(', ') || '(kosong!)'}; data ${mb(storageUsedBytes())} MB / ${(STORAGE_LIMIT_BYTES / (1024 * 1024 * 1024)).toFixed(1)} GB`)
  let offset = 0
  let pollFailures = 0
  for (;;) {
    let updates = []
    try {
      updates = await tg('getUpdates', { offset, timeout: 25, allowed_updates: ['message', 'callback_query'] }, 45000)
      if (pollFailures > 0) {
        log(`polling normal kembali setelah ${pollFailures} kali gangguan jaringan`)
        pollFailures = 0
      }
    } catch (error) {
      const detail = `${error?.name || ''} ${error?.message || error}`
      const isConflict = /409|conflict/i.test(detail)
      const isTransient = /fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|EPIPE|socket|network|timeout|abort|other side closed/i.test(detail)
      if (isConflict) {
        log('polling conflict: ada program lain yang memakai token bot ini:', error.message)
        await sleep(30000)
      } else if (isTransient) {
        pollFailures += 1
        const delay = Math.min(30000, 2000 * 2 ** Math.min(pollFailures - 1, 4))
        if (pollFailures === 1 || pollFailures % 20 === 0) {
          log(`polling jaringan terganggu (${pollFailures}x); lanjut coba lagi dalam ${Math.round(delay / 1000)}s`)
        }
        await sleep(delay)
      } else {
        log('polling error:', error.message)
        await sleep(3000)
      }
      continue
    }
    for (const update of updates) {
      offset = update.update_id + 1
      handleUpdate(update).catch((error) => log('update error:', error?.stack || error))
    }
  }
}

export {
  detectPlatform, extractLink, extractLinks, friendlyError, safeTitle, parseDownloadCommand,
  allowChatDownload, queuePosition, healthStatusLines, facebookCookieStatus,
  loadStableYtProxies, maskProxy, proxyHost,
  loadYtProxies, pickYtProxies, markYtProxy, resetYtProxyCooldown,
  rememberJob, setErrorMsg, lastJobs, saveLastJobs, pruneLastJobs, pruneBotTemp,
  sizeLabel, videoChoiceLabel, resolutionChoiceLabel, audioChoiceLabel, sizesEst, youtubeProxyStatus, buildStatus,
  estimateSizeMb, fitsTelegram, resolutionFits, overLimitPayload,
  appVersion, cancelQueuedMessage, takeCancelledMessage,
  pickFpsList, fetchMediaInfo,
}

function resetYtProxyCooldown() { ytProxyCooldown.clear() }

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) {
  if (process.argv[2] === '--status') { console.log(buildStatus()); process.exit(0) }
  else if (process.argv[2] === '--selftest') {
    const samples = ['https://youtu.be/dQw4w9WgXcQ', 'https://www.tiktok.com/@x/video/123', 'https://www.instagram.com/reel/abc/', 'https://www.facebook.com/watch/?v=123', 'https://fb.watch/abc/']
    for (const s of samples) console.log(s, '->', JSON.stringify(detectPlatform(s)))
    process.exit(0)
  } else if (process.argv[2] === '--test-download') {
    const link = extractLink(process.argv[3] || '')
    const chatId = process.argv[4] || [...ALLOWED_CHATS][0]
    if (!link) { console.error('link tidak didukung'); process.exit(2) }
    if (!chatId || !ALLOWED_CHATS.has(String(chatId))) { console.error('chat tidak diizinkan'); process.exit(2) }
    const kind = process.argv[5] === 'audio' ? 'audio' : 'video'
    ;(async () => {
      mkdirSync(TMP_ROOT, { recursive: true })
      mkdirSync(RUN_DIR, { recursive: true })
      const sent = await tg('sendMessage', {
        chat_id: chatId,
        text: `🧪 Uji unduhan lewat Telegram: ${link.platform}\n${link.url}`,
        disable_web_page_preview: true,
      })
      if (!sent?.message_id) throw new Error('sendMessage gagal')
      await processJob({
        chatId, messageId: sent.message_id, url: link.url, platform: link.platform,
        kind, quality: kind === 'audio' ? '128' : '720', fps: kind === 'audio' ? null : 30,
        title: link.platform,
      })
    })().then(() => process.exit(0)).catch((error) => { console.error('test-download gagal:', error?.stack || error); process.exit(1) })
  } else {
    process.on('unhandledRejection', (error) => log('unhandledRejection:', error?.stack || error))
    main().catch((error) => { log('fatal:', error?.stack || error); process.exit(1) })
  }
}
