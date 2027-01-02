import { appendFileSync, copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync, readdir, readdirSync, rename, stat, statSync, unlink, unlinkSync } from 'node:fs'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href
const versionFile = process.env.VERSION_FILE?.trim() || '/opt/kinosave/VERSION'

const port = Number(process.env.PORT || 9001)
const host = process.env.HOST || '127.0.0.1'
const publicBaseUrl = process.env.PUBLIC_BASE_URL?.trim().replace(/\/+$/, '')
const downloadDir = join(process.cwd(), 'downloads')
const apiKey = process.env.LOCAL_DOWNLOAD_API_KEY?.trim()
const apiKeyHashes = new Set((process.env.LOCAL_DOWNLOAD_API_KEY_HASHES || '')
  .split(',')
  .map((value) => value.trim().toLowerCase())
  .filter(Boolean))
const logFile = process.env.LOG_FILE?.trim()
const cookiesFile = process.env.COOKIES_FILE?.trim() || '/root/.kinosave/cookies.txt'
// YouTube memakai PO token (plugin bgutil), bukan cookies, agar tidak perlu ganti cookies.
// Cookies YouTube hanya dipakai jika YOUTUBE_COOKIES_FILE diisi eksplisit.
const youtubeCookiesFile = process.env.YOUTUBE_COOKIES_FILE?.trim() || null
// Egress cadangan: bila IP VPS kena bot-check, yt-dlp YouTube dicoba lewat proksi
// publik yang sudah divalidasi (daftar diperbarui oleh youtube-proxy-refresh.sh).
const youtubeProxyFile = process.env.YOUTUBE_PROXY_FILE?.trim() || '/opt/kinosave/youtube-proxies.txt'
const youtubeProxySingle = process.env.YOUTUBE_PROXY?.trim() || ''
// Egress stabil (proxy ISP/residensial berbayar): selalu dicoba lebih dulu dan
// tidak pernah ditimpa refresh proksi publik. Kredensial disamarkan di log.
const youtubeStableProxy = process.env.YOUTUBE_STABLE_PROXY?.trim() || ''
const youtubeStableProxyFile = process.env.YOUTUBE_STABLE_PROXY_FILE?.trim() || '/opt/kinosave/youtube-stable-proxy.txt'
const maxConcurrent = Number(process.env.MAX_CONCURRENT || 2)
const maxPerIp = Number(process.env.MAX_ACTIVE_PER_IP || 2)
const maxDurationSec = Number(process.env.MAX_DURATION || 1800)
const maxFileBytes = Number(process.env.MAX_FILE_BYTES || 300 * 1024 * 1024)
const storageLimitBytes = Number(process.env.STORAGE_LIMIT_GB || 8) * 1024 * 1024 * 1024
const storageGuardPct = Number(process.env.STORAGE_GUARD_PCT || 90)
const storageDirs = [downloadDir, process.env.BOT_TMP_DIR || '/var/tmp/kinosave-bot', process.env.LOG_DIR || '/var/log/kinosave']
const rateLimitMax = Number(process.env.RATE_LIMIT_MAX || 12)
const rateWindowMs = Number(process.env.RATE_LIMIT_WINDOW_MS || 10 * 60 * 1000)
const infoRateLimitMax = Number(process.env.INFO_RATE_LIMIT_MAX || 40)
const activeJobs = new Set()
const activeByIp = new Map()
const jobs = new Map()
const fileTokens = new Map()
const JOB_TTL_MS = 60 * 60 * 1000
const FILE_TTL_MS = 60 * 60 * 1000
const youtubeHosts = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be'])
const instagramHosts = new Set(['instagram.com', 'www.instagram.com', 'm.instagram.com', 'instagr.am'])
const tiktokHosts = new Set(['tiktok.com', 'www.tiktok.com', 'm.tiktok.com', 'vm.tiktok.com', 'vt.tiktok.com'])
const facebookHosts = new Set(['facebook.com', 'www.facebook.com', 'm.facebook.com', 'web.facebook.com', 'mbasic.facebook.com', 'fb.watch'])
const allowedHosts = new Set([...youtubeHosts, ...instagramHosts, ...tiktokHosts, ...facebookHosts])
const qualities = new Set(['360', '480', '720', '1080', '1440', '2160'])

if (isMain) mkdirSync(downloadDir, { recursive: true })
setInterval(() => {
  readdir(downloadDir, (readError, files) => {
    if (readError) return
    for (const file of files) {
      const filePath = join(downloadDir, file)
      stat(filePath, (statError, details) => {
        if (!statError && Date.now() - details.mtimeMs > FILE_TTL_MS) unlink(filePath, () => {})
      })
    }
  })
}, 60 * 60 * 1000).unref()

setInterval(() => {
  for (const [id, job] of jobs) {
    if (Date.now() - job.createdAt > JOB_TTL_MS) jobs.delete(id)
  }
  for (const [token, entry] of fileTokens) {
    if (Date.now() - entry.createdAt > FILE_TTL_MS) fileTokens.delete(token)
  }
}, 10 * 60 * 1000).unref()

setInterval(() => {
  const now = Date.now()
  for (const [url, entry] of infoInFlight) {
    if (entry && now - entry.startedAt > YOUTUBE_INFO_LATE_RESULT_TTL_MS) infoInFlight.delete(url)
  }
}, 60 * 1000).unref()

function keyHash(value) {
  return createHash('sha256').update(value).digest('hex')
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

function storageBlocked() {
  if (!(storageLimitBytes > 0)) return false
  const used = storageDirs.reduce((sum, path) => sum + dirBytes(path), 0)
  return used >= storageLimitBytes * (storageGuardPct / 100)
}

function maskProxy(value) {
  return String(value || '').replace(/([a-z0-9]+:\/\/)[^\s/@]+@/gi, '$1***@')
}

function appVersion() {
  try { return readFileSync(versionFile, 'utf8').trim() || 'unknown' } catch { return 'unknown' }
}

function logLine(message, isError = false) {
  const safe = maskProxy(message)
  const line = `${new Date().toISOString()} ${safe}`
  if (isError) console.error(safe)
  else console.log(safe)
  if (!logFile) return
  try {
    if (existsSync(logFile) && statSync(logFile).size > 1_000_000) unlinkSync(logFile)
    appendFileSync(logFile, `${line}\n`)
  } catch {}
}

function isAuthorized(request) {
  if (!apiKey && !apiKeyHashes.size) return true
  const header = request.headers.authorization || ''
  if (!header.startsWith('Api-Key ')) return false
  const value = header.slice('Api-Key '.length).trim()
  if (apiKey && value === apiKey) return true
  return apiKeyHashes.size > 0 && apiKeyHashes.has(keyHash(value))
}

function send(response, status, body) {
  logLine(`${response.req?.method || '?'} ${response.req?.url || '?'} -> ${status}`)
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  response.end(JSON.stringify(body))
}

function sendError(response, status, code, error) {
  return send(response, status, { error, code })
}

function isAllowedUrl(value) {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && allowedHosts.has(url.hostname.toLowerCase())
  } catch {
    return false
  }
}

function isYouTubeUrl(value) {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && youtubeHosts.has(url.hostname.toLowerCase())
  } catch {
    return false
  }
}

function platformOf(value) {
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:') return null
    const hostname = url.hostname.toLowerCase()
    if (youtubeHosts.has(hostname)) return 'youtube'
    if (instagramHosts.has(hostname)) return 'instagram'
    if (tiktokHosts.has(hostname)) return 'tiktok'
    if (facebookHosts.has(hostname)) return 'facebook'
    return null
  } catch {
    return null
  }
}

function cookieFileFor(platform) {
  if (platform === 'youtube') {
    return youtubeCookiesFile && existsSync(youtubeCookiesFile) ? youtubeCookiesFile : null
  }
  const specific = platform === 'instagram'
    ? process.env.INSTAGRAM_COOKIES_FILE?.trim()
    : platform === 'tiktok'
      ? process.env.TIKTOK_COOKIES_FILE?.trim()
      : platform === 'facebook'
        ? process.env.FACEBOOK_COOKIES_FILE?.trim()
        : process.env.COOKIES_FILE?.trim()
  const chosen = specific || cookiesFile
  return chosen && existsSync(chosen) ? chosen : null
}

// --- Probe FPS format non-YouTube yang metadata-nya tidak memuat fps ---
// Ambil hanya beberapa ratus KB pertama (HTTP Range) lalu baca atom moov/moof MP4.
const FPS_ALLOWED_VALUES = [15, 24, 25, 30, 48, 50, 60]

function cookieHeaderFor(format, platform, host) {
  const cookieFile = cookieFileFor(platform)
  if (cookieFile) {
    try {
      const pairs = []
      for (const rawLine of readFileSync(cookieFile, 'utf8').split(/\r?\n/)) {
        let line = rawLine
        if (!line) continue
        if (line.startsWith('#HttpOnly_')) line = line.slice('#HttpOnly_'.length)
        else if (line.startsWith('#')) continue
        const parts = line.split('\t')
        if (parts.length < 7) continue
        const domain = parts[0].replace(/^\./, '').toLowerCase()
        if (domain && (host === domain || host.endsWith(`.${domain}`))) pairs.push(`${parts[5]}=${parts[6]}`)
      }
      if (pairs.length) return pairs.join('; ')
    } catch {}
  }
  return typeof format.cookies === 'string' ? format.cookies : ''
}

function readMp4Boxes(buf, start, end) {
  const boxes = []
  let off = start
  while (off + 8 <= end) {
    let size = buf.readUInt32BE(off)
    const type = buf.toString('latin1', off + 4, off + 8)
    let header = 8
    if (size === 1) {
      if (off + 16 > end) break
      size = Number(buf.readBigUInt64BE(off + 8))
      header = 16
    } else if (size === 0) {
      size = end - off
    }
    if (size < header || off + size > end) break
    boxes.push({ type, start: off, end: off + size, bodyStart: off + header, bodyEnd: off + size })
    off += size
  }
  return boxes
}
function mp4Child(buf, box, type) {
  return readMp4Boxes(buf, box.bodyStart, box.bodyEnd).find((item) => item.type === type) || null
}
function mp4Children(buf, box, type) {
  return readMp4Boxes(buf, box.bodyStart, box.bodyEnd).filter((item) => item.type === type)
}

function parseMp4Fps(buf) {
  try {
    const top = readMp4Boxes(buf, 0, buf.length)
    const moov = top.find((box) => box.type === 'moov')
    if (!moov) return null
    const tracks = []
    for (const trak of mp4Children(buf, moov, 'trak')) {
      const tkhd = mp4Child(buf, trak, 'tkhd')
      const mdia = mp4Child(buf, trak, 'mdia')
      if (!tkhd || !mdia) continue
      const hdlr = mp4Child(buf, mdia, 'hdlr')
      const mdhd = mp4Child(buf, mdia, 'mdhd')
      if (!hdlr || !mdhd || mdhd.bodyStart + 4 > mdhd.bodyEnd) continue
      const handler = buf.toString('latin1', hdlr.bodyStart + 8, Math.min(hdlr.bodyEnd, hdlr.bodyStart + 12))
      const tv = buf[tkhd.bodyStart]
      const trackId = tv === 1 ? buf.readUInt32BE(tkhd.bodyStart + 20) : buf.readUInt32BE(tkhd.bodyStart + 12)
      const mv = buf[mdhd.bodyStart]
      const timescale = mv === 1 ? buf.readUInt32BE(mdhd.bodyStart + 20) : buf.readUInt32BE(mdhd.bodyStart + 12)
      let samples = 0
      let duration = 0
      const minf = mp4Child(buf, mdia, 'minf')
      const stbl = minf ? mp4Child(buf, minf, 'stbl') : null
      const stts = stbl ? mp4Child(buf, stbl, 'stts') : null
      if (stts) {
        const entries = buf.readUInt32BE(stts.bodyStart + 4)
        for (let i = 0; i < entries; i++) {
          const count = buf.readUInt32BE(stts.bodyStart + 8 + i * 8)
          const delta = buf.readUInt32BE(stts.bodyStart + 12 + i * 8)
          samples += count
          duration += count * delta
        }
      }
      tracks.push({ handler, trackId, timescale, samples, duration })
    }
    const video = tracks.find((item) => item.handler === 'vide')
    if (!video || !video.timescale) return null
    if (video.samples > 0 && video.duration > 0) return (video.samples * video.timescale) / video.duration
    const mvex = mp4Child(buf, moov, 'mvex')
    let trexDuration = 0
    if (mvex) {
      const trex = mp4Children(buf, mvex, 'trex').find((box) => buf.readUInt32BE(box.bodyStart + 4) === video.trackId)
      if (trex) trexDuration = buf.readUInt32BE(trex.bodyStart + 12)
    }
    for (const moof of top.filter((box) => box.type === 'moof')) {
      for (const traf of mp4Children(buf, moof, 'traf')) {
        const tfhd = mp4Child(buf, traf, 'tfhd')
        if (!tfhd || buf.readUInt32BE(tfhd.bodyStart + 4) !== video.trackId) continue
        const tfFlags = buf.readUIntBE(tfhd.bodyStart + 1, 3)
        let p = tfhd.bodyStart + 8
        if (tfFlags & 0x1) p += 8
        if (tfFlags & 0x2) p += 4
        let defaultDuration = 0
        if (tfFlags & 0x8) defaultDuration = buf.readUInt32BE(p)
        if (!defaultDuration) defaultDuration = trexDuration
        for (const trun of mp4Children(buf, traf, 'trun')) {
          const trFlags = buf.readUIntBE(trun.bodyStart + 1, 3)
          const count = buf.readUInt32BE(trun.bodyStart + 4)
          let q = trun.bodyStart + 8
          if (trFlags & 0x1) q += 4
          if (trFlags & 0x4) q += 4
          if (trFlags & 0x100) {
            let total = 0
            for (let i = 0; i < count; i++) {
              total += buf.readUInt32BE(q)
              q += 4
              if (trFlags & 0x200) q += 4
              if (trFlags & 0x400) q += 4
              if (trFlags & 0x800) q += 4
            }
            if (total > 0) return (count * video.timescale) / total
          } else if (defaultDuration > 0) {
            return video.timescale / defaultDuration
          }
        }
      }
    }
    return null
  } catch {
    return null
  }
}

function readEbmlId(buf, off, end) {
  if (off < 0 || off >= end) return null
  const first = buf[off]
  if (!first) return null
  let len = 1
  let mask = 0x80
  while (mask && !(first & mask)) { len += 1; mask >>= 1 }
  if (len > 4 || off + len > end) return null
  let id = 0
  for (let i = 0; i < len; i++) id = id * 256 + buf[off + i]
  return { id, len }
}

function readEbmlSize(buf, off, end) {
  if (off < 0 || off >= end) return null
  const first = buf[off]
  if (!first) return null
  let len = 1
  let mask = 0x80
  while (mask && !(first & mask)) { len += 1; mask >>= 1 }
  if (len > 8 || off + len > end) return null
  let value = first & (mask - 1)
  let allOnes = (first & (mask - 1)) === (mask - 1)
  for (let i = 1; i < len; i++) {
    const byte = buf[off + i]
    if (byte !== 0xff) allOnes = false
    value = value * 256 + byte
  }
  return { size: allOnes ? null : value, len }
}

function readEbmlUInt(buf, start, end) {
  const stop = Math.min(end, start + 8)
  let value = 0
  for (let i = start; i < stop; i++) value = value * 256 + buf[i]
  return value
}

function parseWebmFps(buf) {
  try {
    if (!Buffer.isBuffer(buf) || buf.length < 4) return null
    if (!(buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3)) return null
    let result = null
    const parseTrack = (start, end) => {
      let trackType = 0
      let defaultDuration = 0
      let off = start
      while (off + 2 <= end) {
        const idInfo = readEbmlId(buf, off, end)
        if (!idInfo) break
        const sizeInfo = readEbmlSize(buf, off + idInfo.len, end)
        if (!sizeInfo) break
        const bodyStart = off + idInfo.len + sizeInfo.len
        if (bodyStart > end) break
        const bodyEnd = sizeInfo.size == null ? end : Math.min(end, bodyStart + sizeInfo.size)
        if (idInfo.id === 0x83) trackType = readEbmlUInt(buf, bodyStart, bodyEnd)
        else if (idInfo.id === 0x23e383) defaultDuration = readEbmlUInt(buf, bodyStart, bodyEnd)
        if (sizeInfo.size == null) break
        off = bodyEnd
      }
      if (trackType === 1 && defaultDuration > 0) {
        const fps = 1e9 / defaultDuration
        if (Number.isFinite(fps) && fps >= 1 && fps <= 240) result = fps
      }
    }
    const scan = (start, end, depth) => {
      if (depth > 6 || result) return
      let off = start
      while (off + 2 <= end && !result) {
        const idInfo = readEbmlId(buf, off, end)
        if (!idInfo) break
        const sizeInfo = readEbmlSize(buf, off + idInfo.len, end)
        if (!sizeInfo) break
        const bodyStart = off + idInfo.len + sizeInfo.len
        if (bodyStart > end) break
        const bodyEnd = sizeInfo.size == null ? end : Math.min(end, bodyStart + sizeInfo.size)
        if (idInfo.id === 0xae) parseTrack(bodyStart, bodyEnd)
        else if (idInfo.id === 0x18538067 || idInfo.id === 0x1654ae6b) scan(bodyStart, bodyEnd, depth + 1)
        else if (idInfo.id === 0x1f43b675) break
        if (sizeInfo.size == null) break
        off = bodyEnd
      }
    }
    scan(0, buf.length, 0)
    return result
  } catch {
    return null
  }
}

function parseHlsFps(text) {
  const source = typeof text === 'string' ? text : ''
  if (!source.includes('#EXTM3U')) return null
  let best = null
  for (const line of source.split(/\r?\n/)) {
    if (!/^#EXT-X-(?:I-FRAME-)?STREAM-INF:/i.test(line)) continue
    const match = /(?:^|,)FRAME-RATE=([0-9]+(?:\.[0-9]+)?)/i.exec(line.slice(line.indexOf(':') + 1))
    if (!match) continue
    const fps = Number(match[1])
    if (!Number.isFinite(fps) || fps < 1 || fps > 240) continue
    if (best == null || fps > best) best = fps
  }
  return best
}

function parseFpsValue(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : null
  const text = String(value ?? '').trim()
  if (!text) return null
  const fraction = /^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/.exec(text)
  if (fraction) {
    const numerator = Number(fraction[1])
    const denominator = Number(fraction[2])
    return denominator > 0 && Number.isFinite(numerator) ? numerator / denominator : null
  }
  const numeric = Number(text)
  return Number.isFinite(numeric) && numeric > 0 ? numeric : null
}

function isHlsFormat(format, url) {
  return /^m3u8(?:_native)?$/i.test(String(format?.protocol || '')) || /\.m3u8(?:\?|$)/i.test(String(url || ''))
}

function isProbeableProtocol(protocol) {
  const value = String(protocol || '').toLowerCase()
  return !value || value === 'https' || value === 'http' || value === 'm3u8' || value === 'm3u8_native'
}

async function fetchMp4Range(url, headers, start, end, timeoutMs = 5000) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(url, { headers: { ...headers, Range: `bytes=${start}-${end}` }, signal: controller.signal })
    if (res.status !== 206) {
      try { await res.body?.cancel() } catch {}
      return null
    }
    const buf = Buffer.from(await res.arrayBuffer())
    const total = Number(res.headers.get('content-range')?.split('/')[1] || 0) || null
    return { buf, total }
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

async function fetchTextLimited(url, headers, maxBytes = 512 * 1024, timeoutMs = 5000) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(url, { headers, signal: controller.signal })
    if (!res.ok) {
      try { await res.body?.cancel() } catch {}
      return null
    }
    const buf = Buffer.from(await res.arrayBuffer())
    return buf.subarray(0, maxBytes).toString('utf8')
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

const FPS_PROBE_CACHE_TTL_MS = Number(process.env.FPS_PROBE_CACHE_TTL_MS || 6 * 3600 * 1000)
const fpsProbeCache = new Map()
function fpsProbeCacheKey(format, platform) {
  try {
    const url = new URL(String(format.url || ''))
    return `${platform}|${format.protocol || ''}|${format.format_id || ''}|${url.hostname}|${url.pathname}`
  } catch {
    return null
  }
}
function clearFpsProbeCache() { fpsProbeCache.clear() }

async function probeFormatFpsRaw(format, platform) {
  const url = typeof format.url === 'string' ? format.url : ''
  if (!/^https?:\/\//i.test(url)) return null
  if (!isProbeableProtocol(format.protocol)) return null
  let host = ''
  try { host = new URL(url).hostname.toLowerCase() } catch { return null }
  const headers = { ...(format.http_headers || {}) }
  const cookie = cookieHeaderFor(format, platform, host)
  if (cookie) headers.Cookie = cookie
  if (isHlsFormat(format, url)) {
    const playlist = await fetchTextLimited(url, headers)
    return playlist ? parseHlsFps(playlist) : null
  }
  const head = await fetchMp4Range(url, headers, 0, 262143)
  if (head?.buf?.length) {
    const fromHead = parseMp4Fps(head.buf) ?? parseWebmFps(head.buf)
    if (fromHead != null) return fromHead
    const total = head.total
    if (total) {
      let off = 0
      for (let i = 0; i < 64 && off + 8 <= total; i++) {
        let headerBuf
        if (off + 16 <= head.buf.length) headerBuf = head.buf.subarray(off, off + 16)
        else {
          const part = await fetchMp4Range(url, headers, off, Math.min(total - 1, off + 15), 5000)
          if (!part?.buf?.length || part.buf.length < 8) return null
          headerBuf = part.buf
        }
        let size = headerBuf.readUInt32BE(0)
        const type = headerBuf.toString('latin1', 4, 8)
        let headerLen = 8
        if (size === 1) {
          if (headerBuf.length < 16) return null
          size = Number(headerBuf.readBigUInt64BE(8))
          headerLen = 16
        } else if (size === 0) {
          size = total - off
        }
        if (size < headerLen || off + size > total) return null
        if (type === 'moov') {
          if (size > 4 * 1024 * 1024) return null
          const rangeEnd = Math.min(total - 1, off + size - 1 + 131071)
          const moovRange = await fetchMp4Range(url, headers, off, rangeEnd, 5000)
          return moovRange?.buf?.length ? (parseMp4Fps(moovRange.buf) ?? parseWebmFps(moovRange.buf)) : null
        }
        off += size
      }
    }
  }
  return null
}

// Hasil probe FPS di-cache per format (tanpa query token yang berubah-ubah)
// agar /api/info berikutnya tidak perlu HTTP Range berulang.
async function probeFormatFps(format, platform) {
  const url = typeof format.url === 'string' ? format.url : ''
  if (!/^https?:\/\//i.test(url)) return null
  if (!isProbeableProtocol(format.protocol)) return null
  const key = fpsProbeCacheKey(format, platform)
  if (key) {
    const hit = fpsProbeCache.get(key)
    if (hit && hit.expiresAt > Date.now()) return hit.value
    if (hit) fpsProbeCache.delete(key)
  }
  const value = await probeFormatFpsRaw(format, platform)
  if (key && Number.isFinite(value)) {
    fpsProbeCache.set(key, { value, expiresAt: Date.now() + FPS_PROBE_CACHE_TTL_MS })
    if (fpsProbeCache.size > 500) {
      const oldest = fpsProbeCache.keys().next().value
      if (oldest !== undefined) fpsProbeCache.delete(oldest)
    }
  }
  return value
}

// Client web_safari memberi format HLS (m3u8) sampai 1080p dengan PO token;
// tv dipakai sebagai cadangan. fetch_pot=always memaksa token diambil dari provider.
const youtubeClientSets = [
  'visionos,web_safari,tv,web_embedded',
  'web_safari,visionos,tv,mweb,web_embedded',
  'tv,visionos,web_safari,web_embedded',
  'web,mweb,web_safari,visionos,tv',
]
const youtubeExtractorArgs = (clients, { duplicate = false } = {}) =>
  `youtube:player_client=${clients};fetch_pot=always${duplicate ? ';formats=duplicate' : ''}`
// Matikan provider PO token berbasis skrip (lambat, bisa timeout 15 dtk saat cek versi).
// Provider HTTP bgutil di 127.0.0.1:4416 tetap dipakai dan jauh lebih cepat.
const POT_SCRIPT_DISABLED_ARGS = ['--extractor-args', 'youtubepot-bgutilscript:server_home=/nonexistent']

const YOUTUBE_PROXY_RE = /^(https?|socks5h?):\/\/[^\s]+$/i
const YOUTUBE_PROXY_MAX_ATTEMPTS = 4
const YOUTUBE_PROXY_COOLDOWN_MS = 2 * 60 * 1000
let youtubeProxyList = []
let youtubeProxyMtime = -1
let youtubeStableList = []
let youtubeStableMtime = -1
let youtubeProxyCursor = 0
const youtubeProxyCooldown = new Map()

function loadStableYoutubeProxies() {
  try {
    const mtime = statSync(youtubeStableProxyFile).mtimeMs
    if (mtime !== youtubeStableMtime) {
      youtubeStableMtime = mtime
      const seen = new Set()
      const list = []
      for (const line of readFileSync(youtubeStableProxyFile, 'utf8').split(/\r?\n/)) {
        const value = line.trim()
        if (!value || value.startsWith('#') || !YOUTUBE_PROXY_RE.test(value) || seen.has(value)) continue
        seen.add(value)
        list.push(value)
      }
      youtubeStableList = list
    }
  } catch {}
  const list = []
  if (youtubeStableProxy && YOUTUBE_PROXY_RE.test(youtubeStableProxy)) list.push(youtubeStableProxy)
  for (const value of youtubeStableList) if (!list.includes(value)) list.push(value)
  return list
}

function loadYoutubeProxies() {
  try {
    const mtime = statSync(youtubeProxyFile).mtimeMs
    if (mtime !== youtubeProxyMtime) {
      youtubeProxyMtime = mtime
      const seen = new Set()
      const list = []
      for (const line of readFileSync(youtubeProxyFile, 'utf8').split(/\r?\n/)) {
        const value = line.trim()
        if (!value || value.startsWith('#') || !YOUTUBE_PROXY_RE.test(value) || seen.has(value)) continue
        seen.add(value)
        list.push(value)
      }
      youtubeProxyList = list
    }
  } catch {}
  const list = [...loadStableYoutubeProxies()]
  if (youtubeProxySingle && YOUTUBE_PROXY_RE.test(youtubeProxySingle) && !list.includes(youtubeProxySingle)) list.push(youtubeProxySingle)
  for (const value of youtubeProxyList) if (!list.includes(value)) list.push(value)
  return list
}

const youtubeProxyStats = new Map()

function youtubeProxyScore(proxy) {
  const st = youtubeProxyStats.get(proxy) || { ok: 0, fail: 0, ms: 0 }
  const attempts = st.ok + st.fail
  const rate = (st.ok + 1) / (attempts + 2)
  const avgMs = attempts ? st.ms / attempts : 15000
  return rate - (Math.min(avgMs, 30000) / 30000) * 0.3 + (st.ok ? 0.2 : 0)
}

function pickYoutubeProxies() {
  const all = loadYoutubeProxies()
  if (!all.length) return []
  const now = Date.now()
  const stable = loadStableYoutubeProxies()
  // Proksi stabil selalu di depan; sisanya urut skor (tingkat sukses + kecepatan).
  const ranked = [...all].sort((a, b) => {
    const aStable = stable.includes(a) ? 1 : 0
    const bStable = stable.includes(b) ? 1 : 0
    if (aStable !== bStable) return bStable - aStable
    return youtubeProxyScore(b) - youtubeProxyScore(a)
  })
  const usable = ranked.filter((proxy) => (youtubeProxyCooldown.get(proxy) || 0) <= now)
  const picked = usable.length
    ? usable
    : [...ranked].sort((a, b) => (youtubeProxyCooldown.get(a) || 0) - (youtubeProxyCooldown.get(b) || 0))
  return picked.slice(0, Math.min(YOUTUBE_PROXY_MAX_ATTEMPTS, picked.length))
}

function markYoutubeProxy(proxy, ok, ms = 0) {
  const st = youtubeProxyStats.get(proxy) || { ok: 0, fail: 0, ms: 0 }
  if (!ok) {
    st.fail += 1
    youtubeProxyStats.set(proxy, st)
    youtubeProxyCooldown.set(proxy, Date.now() + YOUTUBE_PROXY_COOLDOWN_MS)
    return
  }
  st.ok += 1
  st.ms += ms
  youtubeProxyStats.set(proxy, st)
  youtubeProxyCooldown.delete(proxy)
  // Proksi yang berhasil dipindah ke depan agar unduhan berikutnya cepat.
  if (youtubeProxyList.includes(proxy) && youtubeProxyList[0] !== proxy) {
    youtubeProxyList = [proxy, ...youtubeProxyList.filter((item) => item !== proxy)]
  }
}

// Metadata YouTube: beberapa percobaan berjalan paralel (proksi publik terbaik +
// koneksi langsung) dan hasil tercepat yang dipakai, sehingga /api/info tetap
// cepat walau proksi publik lambat atau IP VPS kena bot-check.
// Respons ke klien dibatasi di bawah 15 dtk. Proses yt-dlp yang belum selesai
// tetap berjalan di latar; bila proksi yang sehat akhirnya berhasil, hasilnya
// disimpan dan dipakai permintaan berikutnya tanpa mengulang yt-dlp.
const YOUTUBE_INFO_RESPONSE_TIMEOUT_MS = Number(process.env.YOUTUBE_INFO_RESPONSE_TIMEOUT_MS || 12_000)
const YOUTUBE_INFO_ATTEMPT_TIMEOUT_MS = Number(process.env.YOUTUBE_INFO_ATTEMPT_TIMEOUT_MS || 25_000)
// Koneksi langsung ke YouTube gagal bot-check lebih cepat; jangan tahan respons lama.
const YOUTUBE_INFO_DIRECT_TIMEOUT_MS = Number(process.env.YOUTUBE_INFO_DIRECT_TIMEOUT_MS || 10_000)
const YOUTUBE_INFO_LATE_RESULT_TTL_MS = Number(process.env.YOUTUBE_INFO_LATE_RESULT_TTL_MS || 5 * 60 * 1000)
const INFO_CACHE_TTL_MS = Number(process.env.INFO_CACHE_TTL_MS || 10 * 60 * 1000)
const INFO_CACHE_MAX = 200
const infoCache = new Map()
const infoInFlight = new Map()

function startYoutubeInfoEntry(url) {
  const entry = { task: null, raw: null, startedAt: Date.now() }
  const task = runYoutubeInfoFast(url)
  entry.task = task.then((output) => { entry.raw = output; return output })
  entry.task.catch(() => {
    if (infoInFlight.get(url) === entry) infoInFlight.delete(url)
  })
  infoInFlight.set(url, entry)
  return entry
}
const YOUTUBE_BLOCK_TTL_MS = Number(process.env.YOUTUBE_BLOCK_TTL_MS || 120_000)
let youtubeBlockedUntil = 0

function readInfoCache(url) {
  const entry = infoCache.get(url)
  if (!entry) return null
  if (entry.expiresAt <= Date.now()) {
    infoCache.delete(url)
    return null
  }
  return entry.data
}

function writeInfoCache(url, data) {
  if (infoCache.has(url)) infoCache.delete(url)
  infoCache.set(url, { data, expiresAt: Date.now() + INFO_CACHE_TTL_MS })
  while (infoCache.size > INFO_CACHE_MAX) {
    const oldest = infoCache.keys().next().value
    if (oldest === undefined) break
    infoCache.delete(oldest)
  }
}

async function runYoutubeInfoFast(url) {
  const baseArgs = [
    '--js-runtimes', 'node',
    '--dump-single-json', '--skip-download', '--no-playlist',
    '--socket-timeout', '10', '--retries', '0', '--extractor-retries', '0',
    ...POT_SCRIPT_DISABLED_ARGS,
  ]
  const plans = []
  for (const proxy of pickYoutubeProxies().slice(0, 3)) {
    plans.push({
      label: 'proksi publik',
      proxy,
      args: ['--proxy', proxy, '--extractor-args', youtubeExtractorArgs('web_safari,visionos')],
    })
  }
  plans.push({ label: 'langsung web_safari', args: ['--extractor-args', youtubeExtractorArgs('web_safari,visionos')] })
  plans.push({ label: 'langsung tv_embedded', args: ['--extractor-args', youtubeExtractorArgs('tv_embedded')] })
  return await new Promise((resolve, reject) => {
    let done = false
    let pending = plans.length
    let lastError = null
    const kills = []
    function finish(fn, value) {
      if (done) return
      done = true
      for (const kill of kills) kill()
      fn(value)
    }
    for (const plan of plans) {
      const startedAt = Date.now()
      logLine(`yt-dlp YouTube info: mulai ${plan.label}${plan.proxy ? ` (${maskProxy(plan.proxy)})` : ''}.`)
      runCommand('yt-dlp', [...baseArgs, ...plan.args, url], {
        timeoutMs: plan.proxy ? YOUTUBE_INFO_ATTEMPT_TIMEOUT_MS : YOUTUBE_INFO_DIRECT_TIMEOUT_MS,
        register: (kill) => kills.push(kill),
      }).then((output) => {
        let parsed
        try { parsed = JSON.parse(output) } catch { throw new Error('Output metadata YouTube tidak valid.') }
        if (!parsed || typeof parsed !== 'object') throw new Error('Output metadata YouTube kosong.')
        if (plan.proxy) markYoutubeProxy(plan.proxy, true, Date.now() - startedAt)
        logLine(`yt-dlp YouTube info: berhasil via ${plan.label} dalam ${Date.now() - startedAt} ms.`)
        finish(resolve, output)
      }).catch((error) => {
        if (done) return
        if (plan.proxy) markYoutubeProxy(plan.proxy, false, Date.now() - startedAt)
        lastError = error
        pending -= 1
        if (pending <= 0) finish(reject, error)
      })
    }
  })
}

const SPACE_ERROR_RE = /no space left on device|enospc|errno 28|could not create temporary directory|failed to extract/i

function classifyError(raw) {
  const message = String(raw || '')
  if (/YOUTUBE_BLOCKED/i.test(message)) {
    return { code: 'YOUTUBE_BLOCKED', error: 'YouTube sedang memblokir server ini. Coba lagi beberapa saat atau pakai link lain.' }
  }
  if (SPACE_ERROR_RE.test(message)) {
    return { code: 'SERVER_STORAGE', error: 'Ruang disk server sedang penuh. Coba lagi beberapa saat.' }
  }
  if (/timed out after \d|terlalu lama dimuat/i.test(message)) {
    return { code: 'PROVIDER_TIMEOUT', error: 'Platform terlalu lama merespons. Coba lagi beberapa saat.' }
  }
  if (/ip address is blocked|blocked from accessing this (?:post|video)/i.test(message)) {
    return { code: 'IP_BLOCKED', error: 'Platform memblokir server ini untuk post tersebut. Coba pakai link lain.' }
  }
  if (/sign in to confirm|not a bot|confirm you.re not a bot/i.test(message)) {
    return { code: 'BOT_CHECK', error: 'YouTube meminta verifikasi bot. Coba lagi beberapa saat atau pakai link lain.' }
  }
  if (/AUDIO_MISSING/i.test(message)) {
    return { code: 'AUDIO_MISSING', error: 'File hasil tidak berisi audio. Coba lagi beberapa saat atau pilih resolusi lain.' }
  }
  if (/file terlalu besar/i.test(message)) {
    return { code: 'FILE_TOO_LARGE', error: 'File terlalu besar untuk diunduh di server ini.' }
  }
  if (/requested format is not available|format is not available/i.test(message)) {
    return { code: 'FORMAT_UNAVAILABLE', error: 'Resolusi atau format yang dipilih tidak tersedia untuk video ini.' }
  }
  if (/match filter|duration/i.test(message)) {
    return { code: 'TOO_LONG', error: `Video terlalu panjang (maksimal ${Math.round(maxDurationSec / 60)} menit).` }
  }
  if (/no video (?:in|found)|does not contain video|no media found/i.test(message)) {
    return { code: 'NO_VIDEO', error: 'Post ini tidak berisi video yang bisa diunduh.' }
  }
  if (/login required|login_required|rate.?limit|too many requests|\b429\b|checkpoint/i.test(message)) {
    return { code: 'LOGIN_REQUIRED', error: 'Konten butuh login atau platform membatasi permintaan. Coba lagi beberapa saat.' }
  }
  if (/private|not available|no video|empty media|does not exist|unavailable/i.test(message)) {
    return { code: 'UNAVAILABLE', error: 'Konten privat atau tidak tersedia.' }
  }
  if (/unsupported url/i.test(message)) {
    return { code: 'UNSUPPORTED_URL', error: 'Link tidak didukung.' }
  }
  return { code: 'DOWNLOAD_FAILED', error: 'Download gagal di server. Coba lagi beberapa saat atau pakai link lain.' }
}

function clientIp(request) {
  const header = request.headers['x-client-ip']
  const forwarded = Array.isArray(header) ? header[0] : header
  const value = String(forwarded || '').split(',')[0].trim()
  return value || request.socket.remoteAddress || 'unknown'
}

const rateBuckets = new Map()
function allowRate(ip, limit) {
  const now = Date.now()
  const key = ip
  const list = (rateBuckets.get(key) || []).filter((at) => now - at < rateWindowMs)
  if (list.length >= limit) {
    rateBuckets.set(key, list)
    return false
  }
  list.push(now)
  rateBuckets.set(key, list)
  if (rateBuckets.size > 5000) {
    for (const [bucketKey, stamps] of rateBuckets) {
      if (!stamps.some((at) => now - at < rateWindowMs)) rateBuckets.delete(bucketKey)
    }
  }
  return true
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    let raw = ''
    request.on('data', (chunk) => {
      raw += chunk
      if (raw.length > 16_384) reject(new Error('Request terlalu besar.'))
    })
    request.on('end', () => {
      try {
        resolve(JSON.parse(raw || '{}'))
      } catch {
        reject(new Error('Body JSON tidak valid.'))
      }
    })
    request.on('error', reject)
  })
}

function runCommand(command, args, { onStdout, timeoutMs, register } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    let error = ''
    let settled = false
    let timedOut = false
    let timer = null
    const settle = (fn, value) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      fn(value)
    }
    // SIGTERM dulu agar yt-dlp (PyInstaller) sempat membersihkan folder temp,
    // lalu SIGKILL bila masih hidup.
    const kill = () => {
      if (settled) return
      try { child.kill('SIGTERM') } catch {}
      const force = setTimeout(() => {
        if (settled) return
        try { child.kill('SIGKILL') } catch {}
      }, 1500)
      if (force.unref) force.unref()
    }
    if (register) register(kill)
    if (timeoutMs && timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true
        kill()
      }, timeoutMs)
    }
    child.stdout.on('data', (chunk) => {
      const text = chunk.toString()
      output += text
      if (onStdout) {
        try { onStdout(text) } catch {}
      }
    })
    child.stderr.on('data', (chunk) => { error += chunk.toString() })
    child.on('error', (spawnError) => settle(reject, spawnError))
    child.on('close', (code) => {
      if (timedOut) return settle(reject, new Error(`${command} timed out after ${timeoutMs} ms`))
      if (code === 0) return settle(resolve, output)
      settle(reject, new Error(error.slice(-1000) || `${command} exited with ${code}`))
    })
  })
}

function progressParser(onProgress) {
  let buffer = ''
  return (chunk) => {
    buffer += chunk
    const lines = buffer.split(/\r?\n/)
    buffer = lines.pop() || ''
    for (const line of lines) {
      const match = line.match(/^download:\s*([\d.]+)%/)
      if (!match) continue
      const percent = Number(match[1])
      if (Number.isFinite(percent)) onProgress(Math.max(1, Math.min(85, Math.round(percent * 0.85))))
    }
  }
}

async function runYtDlp(args, { platform = '', onStdout } = {}) {
  const cookieFile = cookieFileFor(platform)
  // yt-dlp menulis ulang file --cookies setelah selesai. Pakai salinan sementara
  // agar file cookies utama tidak berubah atau terpotong (mis. SID hilang).
  let tempCookieFile = null
  let cookieArgs = []
  if (cookieFile && !args.includes('--cookies')) {
    try {
      tempCookieFile = join(tmpdir(), `kinosave-cookies-${randomUUID()}.txt`)
      copyFileSync(cookieFile, tempCookieFile)
      cookieArgs = ['--cookies', tempCookieFile]
    } catch {
      tempCookieFile = null
      cookieArgs = ['--cookies', cookieFile]
    }
  }
  const fullArgs = [...cookieArgs, ...args]
  const isSpaceError = (message) => SPACE_ERROR_RE.test(String(message || ''))
  const isGateError = (message) => /sign in to confirm|not a bot|confirm you.re not a bot|403|requested format|drm protected|only images/i.test(String(message || ''))
  try {
    if (platform !== 'youtube') return await runCommand('yt-dlp', fullArgs, { onStdout })
    const url = fullArgs[fullArgs.length - 1]
    const baseArgs = []
    for (let i = 0; i < fullArgs.length - 1; i += 1) {
      if (fullArgs[i] === '--extractor-args' || fullArgs[i] === '--proxy') { i += 1; continue }
      baseArgs.push(fullArgs[i])
    }
    let lastError = null
    let gateError = null
    const remember = (error) => {
      lastError = error
      const text = error instanceof Error ? error.message : String(error || '')
      if (isSpaceError(text)) throw error
      if (isGateError(text)) gateError = error
    }
    // 1) Proksi egress terverifikasi (tanpa ganti cookies).
    const proxies = pickYoutubeProxies()
    for (let index = 0; index < proxies.length; index += 1) {
      const proxy = proxies[index]
      logLine(`yt-dlp YouTube: mencoba lewat proksi egress (${index + 1}/${proxies.length}) + PO token baru.`)
      if (index > 0) await new Promise((resolve) => setTimeout(resolve, 1000))
      const startedAt = Date.now()
      try {
        const proxiedArgs = [...baseArgs, '--proxy', proxy, '--extractor-args', youtubeExtractorArgs('web_safari,visionos', { duplicate: index > 0 }), ...POT_SCRIPT_DISABLED_ARGS, url]
        const output = await runCommand('yt-dlp', proxiedArgs, { onStdout })
        markYoutubeProxy(proxy, true, Date.now() - startedAt)
        logLine('yt-dlp YouTube: berhasil lewat proksi egress.')
        return output
      } catch (error) {
        markYoutubeProxy(proxy, false, Date.now() - startedAt)
        remember(error)
      }
    }
    // 2) Tanpa proksi (atau semua proksi gagal): coba langsung dengan PO token
    // baru dan urutan player client lain.
    for (let attempt = 0; attempt < youtubeClientSets.length; attempt += 1) {
      const clients = youtubeClientSets[attempt]
      const note = attempt === 0 ? 'mencoba ulang' : `percobaan ulang ${attempt + 1}`
      logLine(`yt-dlp YouTube ditolak; ${note} dengan player client ${clients} + PO token baru.`)
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 2000))
      try {
        const retryArgs = [...baseArgs, '--extractor-args', youtubeExtractorArgs(clients, { duplicate: attempt > 0 }), ...POT_SCRIPT_DISABLED_ARGS, url]
        return await runCommand('yt-dlp', retryArgs, { onStdout })
      } catch (error) {
        remember(error)
      }
    }
    throw gateError || lastError || new Error('yt-dlp gagal')
  } finally {
    if (tempCookieFile) unlink(tempCookieFile, () => {})
  }
}

function safeFileTitle(value) {
  const cleaned = value
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '')
  return cleaned.slice(0, 160) || 'kinosave-download'
}

function availableFilePath(title, extension) {
  const base = `${title}.${extension}`
  let candidate = base
  let index = 2
  while (existsSync(join(downloadDir, candidate))) {
    candidate = `${title} (${index}).${extension}`
    index += 1
  }
  return { fileName: candidate, filePath: join(downloadDir, candidate) }
}

function removeJobFiles(id) {
  try {
    for (const file of readdirSync(downloadDir)) {
      if (file.startsWith(`${id}.`)) unlink(join(downloadDir, file), () => {})
    }
  } catch {}
}

async function runDownload({ url, platform, quality, fps, format, outputTemplate, outputPath, id, onProgress }) {
  const args = [
    '--no-playlist',
    '--js-runtimes', 'node',
    '--output', outputTemplate,
    '--newline',
    '--progress',
    '--progress-template', 'download:%(progress._percent_str)s',
    '--print', 'after_move:%(title)s',
  ]
  if (platform === 'youtube') {
    args.push('--match-filter', `duration <= ${maxDurationSec}`)
    args.push('--extractor-args', youtubeExtractorArgs(youtubeClientSets[0]))
    args.push(...POT_SCRIPT_DISABLED_ARGS)
  }
  if (format === 'audio') {
    args.push('--format', 'bestaudio/best[acodec!=none]')
    args.push('--extract-audio', '--audio-format', 'mp3', '--audio-quality', '128K')
  } else {
    // Jangan pernah jatuh ke format tanpa audio: semua fallback wajib punya acodec.
    args.push('--format', `bestvideo[height<=${quality}][fps<=${fps}]+bestaudio/best[height<=${quality}][fps<=${fps}][acodec!=none]/bestvideo[height<=${quality}]+bestaudio/best[height<=${quality}][acodec!=none]`, '--merge-output-format', 'mp4')
    // Pilih H.264/AAC (mp4) lebih dulu agar sumber dengan fps yang cocok
    // bisa di-remux tanpa transcode; resolusi dan fps tetap prioritas utama.
    args.push('--format-sort', 'res,fps,vcodec:h264,acodec:m4a,proto')
    args.push('--postprocessor-args', `VideoConvertor:-r ${fps}`)
  }
  args.push(url)
  const commandOutput = await runYtDlp(args, { platform, onStdout: progressParser(onProgress) })
  const title = safeFileTitle(commandOutput.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).pop() || '')
  const sourceName = readdirSync(downloadDir).find((file) => file.startsWith(`${id}.source.`))
  if (!sourceName) throw new Error('File video dari yt-dlp tidak ditemukan.')
  const sourcePath = join(downloadDir, sourceName)
  if (statSync(sourcePath).size > maxFileBytes) {
    unlink(sourcePath, () => {})
    throw new Error('File terlalu besar untuk diunduh di server ini.')
  }
  const ensureAudio = async (path) => {
    const probeRaw = await runCommand('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'json', path])
    let probe = {}
    try { probe = JSON.parse(probeRaw) } catch {}
    const streams = Array.isArray(probe.streams) ? probe.streams : []
    const hasAudio = streams.some((item) => item.codec_type === 'audio')
    const hasVideo = streams.some((item) => item.codec_type === 'video')
    if (!hasAudio || (format !== 'audio' && !hasVideo)) {
      unlink(path, () => {})
      throw new Error('AUDIO_MISSING: file hasil download tidak berisi audio atau video lengkap')
    }
  }
  await ensureAudio(sourcePath)
  if (format === 'audio') {
    await new Promise((resolve, reject) => rename(sourcePath, outputPath, (error) => error ? reject(error) : resolve()))
    await ensureAudio(outputPath)
    onProgress(98)
    return { title, fps: null }
  }
  onProgress(88)
  // Remux cepat hanya jika sumber sudah H.264/AAC dan fps-nya sama dengan
  // yang diminta; selain itu tetap transcode seperti sebelumnya.
  let needsTranscode = true
  try {
    const probeRaw = await runCommand('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,avg_frame_rate,r_frame_rate', '-of', 'json', sourcePath])
    const probe = JSON.parse(probeRaw)
    const streams = Array.isArray(probe.streams) ? probe.streams : []
    const videoStream = streams.find((item) => item.codec_type === 'video')
    const audioStream = streams.find((item) => item.codec_type === 'audio')
    const parseRate = (value) => {
      const [num, den] = String(value || '').split('/')
      const rate = Number(num) / Number(den || 1)
      return Number.isFinite(rate) ? rate : 0
    }
    const sourceFps = parseRate(videoStream?.avg_frame_rate) || parseRate(videoStream?.r_frame_rate)
    const sourceIsH264 = videoStream?.codec_name === 'h264'
    const sourceIsAac = audioStream?.codec_name === 'aac'
    if (sourceIsH264 && sourceIsAac && Math.round(sourceFps) === fps) {
      logLine(`download ${id}: sumber sudah H.264/AAC ${fps}fps; remux tanpa transcode.`)
      await runCommand('ffmpeg', ['-y', '-i', sourcePath, '-c', 'copy', '-movflags', '+faststart', outputPath])
      needsTranscode = false
    }
  } catch {}
  if (needsTranscode) {
    await runCommand('ffmpeg', [
      '-y',
      '-i', sourcePath,
      '-c:v', 'libx264',
      '-r', String(fps),
      '-preset', 'veryfast',
      '-crf', '23',
      '-c:a', 'aac',
      '-b:a', '128k',
      '-movflags', '+faststart',
      outputPath,
    ])
  }
  unlink(sourcePath, () => {})
  await ensureAudio(outputPath)
  if (statSync(outputPath).size > maxFileBytes) {
    unlink(outputPath, () => {})
    throw new Error('File terlalu besar untuk diunduh di server ini.')
  }
  const fpsOutput = await runCommand('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=r_frame_rate', '-of', 'default=noprint_wrappers=1:nokey=1', outputPath])
  const fpsValue = Number(fpsOutput.trim().split('/')[0]) / Number(fpsOutput.trim().split('/')[1] || 1)
  onProgress(96)
  return { title, fps: Number.isFinite(fpsValue) ? Math.round(fpsValue) : fps }
}

async function processDownload({ id, ip, url, platform, quality, fps, format, extension, outputTemplate, outputPath }) {
  const job = jobs.get(id) || { status: 'processing', createdAt: Date.now(), url: null, filename: null, error: null, code: null, progress: 0 }
  job.status = 'processing'
  job.progress = 0
  jobs.set(id, job)
  try {
    const result = await runDownload({
      url, platform, quality, fps, format, outputTemplate, outputPath, id,
      onProgress: (value) => {
        const next = Math.max(1, Math.min(99, Math.round(value)))
        if (next > (job.progress || 0)) job.progress = next
      },
    })
    const title = `${result.title} - ${quality}p${result.fps ? ` ${result.fps}fps` : ''}`
    if (!existsSync(outputPath)) throw new Error('File hasil download tidak ditemukan.')
    const finalFile = availableFilePath(title, extension)
    await new Promise((resolve, reject) => rename(outputPath, finalFile.filePath, (error) => error ? reject(error) : resolve()))
    const token = randomBytes(24).toString('hex')
    fileTokens.set(token, { fileName: finalFile.fileName, createdAt: Date.now() })
    job.status = 'done'
    job.progress = 100
    job.url = `${publicBaseUrl || `http://${host}:${port}`}/files/${token}/${encodeURIComponent(finalFile.fileName)}`
    job.filename = finalFile.fileName
    jobs.set(id, job)
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error)
    const friendly = classifyError(raw)
    logLine(`local yt-dlp download failed: ${raw.slice(-600)}`, true)
    removeJobFiles(id)
    job.status = 'error'
    job.code = friendly.code
    job.error = friendly.error
    jobs.set(id, job)
  } finally {
    activeJobs.delete(id)
    const count = (activeByIp.get(ip) || 1) - 1
    if (count <= 0) activeByIp.delete(ip)
    else activeByIp.set(ip, count)
  }
}

function rejectUnauthorized(request, response) {
  const header = request.headers.authorization || ''
  const received = header.startsWith('Api-Key ') ? header.slice('Api-Key '.length).trim() : ''
  logLine(`auth gagal; sha256 kunci diterima: ${received ? keyHash(received) : '(header tidak ada)'}`)
  return send(response, 401, { error: 'API key lokal tidak valid.' })
}

const server = createServer(async (request, response) => {
  if (request.method === 'GET' && request.url.startsWith('/files/')) {
    let parts
    try {
      parts = new URL(request.url, 'http://localhost').pathname.split('/').filter(Boolean)
    } catch {
      return send(response, 400, { error: 'Nama file tidak valid.' })
    }
    if (parts.length !== 3 || parts[0] !== 'files') return send(response, 404, { error: 'File tidak ditemukan atau sudah kedaluwarsa.' })
    const token = parts[1]
    let fileName
    try {
      fileName = basename(decodeURIComponent(parts[2]))
    } catch {
      return send(response, 400, { error: 'Nama file tidak valid.' })
    }
    const entry = fileTokens.get(token)
    if (!entry || entry.fileName !== fileName || Date.now() - entry.createdAt > FILE_TTL_MS) {
      return send(response, 404, { error: 'File tidak ditemukan atau sudah kedaluwarsa.' })
    }
    const filePath = join(downloadDir, fileName)
    if (!existsSync(filePath)) return send(response, 404, { error: 'File tidak ditemukan atau sudah kedaluwarsa.' })
    const contentType = fileName.endsWith('.mp3') ? 'audio/mpeg' : 'video/mp4'
    const asciiName = fileName.replace(/[^A-Za-z0-9 .()_-]+/g, '_')
    response.writeHead(200, {
      'Content-Type': contentType,
      'Content-Disposition': `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      'Cache-Control': 'no-store',
    })
    return createReadStream(filePath).pipe(response)
  }
  if (request.method === 'POST' && request.url === '/api/info') {
    try {
      if (!allowRate(`info:${clientIp(request)}`, infoRateLimitMax)) {
        return sendError(response, 429, 'RATE_LIMITED', 'Terlalu banyak permintaan metadata. Coba lagi beberapa saat.')
      }
      const body = await readBody(request)
      const url = typeof body.url === 'string' ? body.url.trim() : ''
      const platform = platformOf(url)
      if (!platform) return sendError(response, 400, 'UNSUPPORTED_URL', 'URL HTTPS YouTube, TikTok, Instagram, atau Facebook yang valid wajib diisi.')
      const cachedInfo = readInfoCache(url)
      if (cachedInfo) return send(response, 200, cachedInfo)
      let raw
      if (platform === 'youtube') {
        // Bila YouTube baru saja memblokir IP server ini, gagal cepat dengan pesan jelas.
        if (youtubeBlockedUntil > Date.now()) throw new Error('YOUTUBE_BLOCKED')
        // Gabungkan permintaan bersamaan untuk URL yang sama.
        if (!infoInFlight.has(url)) startYoutubeInfoEntry(url)
        const entry = infoInFlight.get(url)
        try {
          if (entry?.raw) {
            raw = entry.raw
            if (infoInFlight.get(url) === entry) infoInFlight.delete(url)
          } else {
            let timer = null
            try {
              raw = await Promise.race([
                entry.task,
                new Promise((_, rejectEntry) => {
                  timer = setTimeout(() => rejectEntry(new Error(`yt-dlp timed out after ${YOUTUBE_INFO_RESPONSE_TIMEOUT_MS} ms (lanjut di latar)`)), YOUTUBE_INFO_RESPONSE_TIMEOUT_MS)
                  timer.unref?.()
                }),
              ])
            } finally {
              if (timer) clearTimeout(timer)
            }
            if (infoInFlight.get(url) === entry && entry.raw) infoInFlight.delete(url)
          }
          youtubeBlockedUntil = 0
        } catch (error) {
          if (/sign in to confirm|not a bot/i.test(String(error?.message || error))) youtubeBlockedUntil = Date.now() + YOUTUBE_BLOCK_TTL_MS
          throw error
        }
      } else {
        const infoArgs = ['--js-runtimes', 'node', '--dump-single-json', '--skip-download', '--no-playlist', url]
        raw = await runYtDlp(infoArgs, { platform })
      }
      const info = JSON.parse(raw)
      const formats = Array.isArray(info.formats) ? info.formats : []
      const qualityList = [...qualities].map(Number).sort((a, b) => a - b)
      const snapQuality = (value) => {
        const numeric = Number(value)
        if (!Number.isFinite(numeric) || numeric <= 0) return null
        return qualityList.filter((q) => q <= numeric).pop() || null
      }
      const heights = formats
        .filter((item) => item.vcodec && item.vcodec !== 'none' && (item.height || item.width))
        .map((item) => {
          const width = Number(item.width) || 0
          const height = Number(item.height) || 0
          return width && height ? Math.min(width, height) : (height || width)
        })
      if (!heights.length && (info.height || info.width)) {
        const width = Number(info.width) || 0
        const height = Number(info.height) || 0
        heights.push(width && height ? Math.min(width, height) : (height || width))
      }
      const resolutions = [...new Set(heights.map(snapQuality).filter(Boolean).map(String))]
        .sort((a, b) => Number(a) - Number(b))
      if (!resolutions.length) {
        return sendError(response, 422, 'NO_VIDEO', 'Post ini tidak berisi video yang bisa diunduh.')
      }
      // Perkiraan ukuran per resolusi (byte dihitung dari filesize/bitrate).
      const durationSec = Number(info.duration) || 0
      const estimateBytes = (item) => {
        const direct = Number(item.filesize) || Number(item.filesize_approx)
        if (direct > 0) return direct
        const tbr = Number(item.tbr) || Number(item.abr) || 0
        return tbr > 0 && durationSec > 0 ? (tbr * 1000 / 8) * durationSec : 0
      }
      const snappedHeight = (item) => {
        const w = Number(item.width) || 0
        const h = Number(item.height) || 0
        const raw = w && h ? Math.min(w, h) : (h || w)
        return snapQuality(raw)
      }
      // FPS yang benar-benar tersedia per resolusi (di-snap seperti resolusi).
      const FPS_ALLOWED = FPS_ALLOWED_VALUES
      const fpsMap
 = {}
      for (const item of formats) {
        if (!item.vcodec || item.vcodec === 'none') continue
        const parsedFps = parseFpsValue(item.fps)
        if (parsedFps == null) continue
        const q = snappedHeight(item)
        const rounded = Math.round(parsedFps)
        if (!q || !FPS_ALLOWED.includes(rounded)) continue
        const key = String(q)
        if (!fpsMap[key]) fpsMap[key] = new Set()
        fpsMap[key].add(rounded)
      }
      if (!Object.keys(fpsMap).length && info.fps) {
        const parsedInfoFps = parseFpsValue(info.fps)
        const rounded = parsedInfoFps == null ? NaN : Math.round(parsedInfoFps)
        if (FPS_ALLOWED.includes(rounded)) {
          for (const res of resolutions) fpsMap[res] = new Set([rounded])
        }
      }
      // TikTok/Instagram tidak mengisi fps di metadata yt-dlp; probe MP4 via HTTP Range.
      if (platform !== 'youtube') {
        const missingRes = resolutions.filter((res) => !fpsMap[res] || !fpsMap[res].size)
        if (missingRes.length) {
          const probed = await Promise.all(missingRes.map(async (res) => {
            const candidates = formats
              .filter((item) => item.vcodec && item.vcodec !== 'none' && item.url && snappedHeight(item) === Number(res))
              .filter((item) => isProbeableProtocol(item.protocol))
              .sort((a, b) => (Number(b.tbr) || Number(b.vbr) || 0) - (Number(a.tbr) || Number(a.vbr) || 0))
            for (const item of candidates.slice(0, 2)) {
              const value = await probeFormatFps(item, platform)
              if (!Number.isFinite(value) || value <= 0) continue
              const rounded = Math.round(value)
              if (FPS_ALLOWED.includes(rounded)) return [res, rounded]
            }
            return null
          }))
          for (const entry of probed) {
            if (!entry) continue
            const [res, rounded] = entry
            if (!fpsMap[res]) fpsMap[res] = new Set()
            fpsMap[res].add(rounded)
          }
        }
      }
      const fpsByRes = {}
      for (const res of resolutions) {
        const values = fpsMap[res] ? [...fpsMap[res]].sort((a, b) => a - b) : []
        if (values.length) fpsByRes[res] = values
      }
      const fps = [...new Set(Object.values(fpsByRes).flat())].sort((a, b) => a - b)
      const audioBytes = formats
        .filter((item) => item.acodec && item.acodec !== 'none' && (!item.vcodec || item.vcodec === 'none'))
        .map(estimateBytes)
        .filter((value) => value > 0)
        .sort((a, b) => b - a)[0] || 0
      const videoBytesByRes = new Map()
      const videoBytesByResFps = new Map()
      for (const item of formats) {
        if (!item.vcodec || item.vcodec === 'none') continue
        const q = snappedHeight(item)
        if (!q) continue
        const bytes = estimateBytes(item)
        if (!(bytes > 0)) continue
        const key = String(q)
        videoBytesByRes.set(key, Math.max(videoBytesByRes.get(key) || 0, bytes))
        const parsedFps = parseFpsValue(item.fps)
        const roundedFps = parsedFps == null ? NaN : Math.round(parsedFps)
        if (FPS_ALLOWED.includes(roundedFps)) {
          const fkey = `${key}|${roundedFps}`
          videoBytesByResFps.set(fkey, Math.max(videoBytesByResFps.get(fkey) || 0, bytes))
        }
      }
      const sizes = {}
      for (const res of resolutions) {
        const videoBytes = videoBytesByRes.get(res) || 0
        if (videoBytes > 0) sizes[res] = Math.round(((videoBytes + audioBytes) / (1024 * 1024)) * 10) / 10
      }
      // Perkiraan ukuran per resolusi dan FPS (60fps biasanya jauh lebih besar).
      const sizesByFps = {}
      for (const res of resolutions) {
        const values = fpsByRes[res] || []
        if (!values.length) continue
        const perFps = {}
        for (const f of values) {
          const videoBytes = videoBytesByResFps.get(`${res}|${f}`) || videoBytesByRes.get(res) || 0
          if (videoBytes > 0) perFps[String(f)] = Math.round(((videoBytes + audioBytes) / (1024 * 1024)) * 10) / 10
        }
        if (Object.keys(perFps).length) sizesByFps[res] = perFps
      }
      const duration = durationSec > 0 ? Math.round(durationSec) : undefined
      const hasAudio = formats.some((item) => item.acodec && item.acodec !== 'none') || Boolean(info.acodec && info.acodec !== 'none')
      const extractSong = (text) => {
        const src = String(text || '')
        const m = src.match(/(?:^|\n)\s*(?:song|music|audio|lagu)\s*[:=-]\s*([^\n]+)/i)
        if (!m) return ''
        return m[1].trim().replace(/^["']|["']$/g, '').slice(0, 120)
      }
      const payload = { title: safeFileTitle(info.title || ''), resolutions, fps, fpsByRes, platform, sizes, sizesByFps, duration, hasAudio, song: extractSong(info.description || '') }
      writeInfoCache(url, payload)
      return send(response, 200, payload)
    } catch (error) {
      const raw = error instanceof Error ? error.message : String(error)
      const friendly = classifyError(raw)
      logLine(`local yt-dlp info failed: ${raw.slice(-600)}`, true)
      // Pakai 503 (bukan 502): Cloudflare mengganti body respons 502/504 dari origin
      // dengan halaman error-nya sendiri, sehingga pesan JSON hilang.
      const status = friendly.code === 'NO_VIDEO' ? 422 : friendly.code === 'UNSUPPORTED_URL' ? 400 : 503
      return sendError(response, status, friendly.code, friendly.error)
    }
  }
  if (request.method === 'GET' && request.url === '/api/health') {
    if (!isAuthorized(request)) return rejectUnauthorized(request, response)
    return send(response, 200, {
      ok: true,
      version: appVersion(),
      uptimeSec: Math.round(process.uptime()),
      youtubeBlocked: youtubeBlockedUntil > Date.now(),
      activeJobs: activeJobs.size,
    })
  }
  if (request.method === 'GET' && request.url.startsWith('/api/status')) {
    if (!isAuthorized(request)) return rejectUnauthorized(request, response)
    const jobId = new URL(request.url, 'http://localhost').searchParams.get('job') || ''
    const job = jobs.get(jobId)
    if (!job) return send(response, 404, { error: 'Job tidak ditemukan atau sudah kedaluwarsa.' })
    return send(response, 200, {
      status: job.status,
      progress: job.progress ?? 0,
      url: job.url || undefined,
      filename: job.filename || undefined,
      error: job.error || undefined,
      code: job.code || undefined,
    })
  }
  if (request.method !== 'POST' || request.url !== '/api/download') return send(response, 404, { error: 'Route tidak ditemukan.' })
  if (!isAuthorized(request)) return rejectUnauthorized(request, response)
  try {
    const ip = clientIp(request)
    const body = await readBody(request)
    const url = typeof body.url === 'string' ? body.url.trim() : ''
    const format = body.format === 'audio' || body.downloadMode === 'audio' ? 'audio' : 'video'
    const requestedQuality = body.quality ?? body.videoQuality
    const quality = typeof requestedQuality === 'string' && qualities.has(requestedQuality) ? requestedQuality : '720'
    const requestedFps = Number(body.fps)
    const fps = [24, 25, 30, 48, 50, 60].includes(requestedFps) ? requestedFps : 30
    const platform = platformOf(url)
    if (!platform) return sendError(response, 400, 'UNSUPPORTED_URL', 'URL HTTPS YouTube, TikTok, Instagram, atau Facebook yang valid wajib diisi.')
    if (!allowRate(ip, rateLimitMax)) {
      return sendError(response, 429, 'RATE_LIMITED', 'Terlalu banyak permintaan download. Coba lagi beberapa menit lagi.')
    }
    if (storageBlocked()) return sendError(response, 503, 'STORAGE_FULL', 'Penyimpanan server KinoSave hampir penuh. Coba lagi nanti.')
    if (activeJobs.size >= maxConcurrent) return sendError(response, 429, 'BUSY', 'Server lokal sedang sibuk. Coba lagi.')
    if ((activeByIp.get(ip) || 0) >= maxPerIp) return sendError(response, 429, 'BUSY', 'Terlalu banyak unduhan berjalan dari jaringan ini. Tunggu sebentar.')
    const id = randomUUID()
    const extension = format === 'audio' ? 'mp3' : 'mp4'
    const outputTemplate = join(downloadDir, `${id}.source.%(ext)s`)
    const outputPath = join(downloadDir, `${id}.${extension}`)
    activeJobs.add(id)
    activeByIp.set(ip, (activeByIp.get(ip) || 0) + 1)
    jobs.set(id, { status: 'processing', createdAt: Date.now(), url: null, filename: null, error: null, code: null, progress: 0 })
    void processDownload({ id, ip, url, platform, quality, fps, format, extension, outputTemplate, outputPath })
    return send(response, 202, { status: 'processing', jobId: id })
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error)
    logLine(`local yt-dlp download failed: ${raw.slice(-600)}`, true)
    const friendly = classifyError(raw)
    return sendError(response, 503, friendly.code, friendly.error)
  }
})

if (isMain) server.listen(port, host, () => logLine(`Local yt-dlp server listening on http://${host}:${port}`))

export {
  FPS_ALLOWED_VALUES,
  cookieHeaderFor,
  readMp4Boxes,
  mp4Child,
  mp4Children,
  parseMp4Fps,
  parseWebmFps,
  parseHlsFps,
  parseFpsValue,
  fetchMp4Range,
  probeFormatFps,
  classifyError,
  appVersion,
  clearFpsProbeCache,
}
