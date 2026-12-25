import type { VercelRequest, VercelResponse } from '@vercel/node'

const ALLOWED_HOSTS = new Set([
  'youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be',
  'instagram.com', 'www.instagram.com', 'm.instagram.com', 'instagr.am',
  'tiktok.com', 'www.tiktok.com', 'm.tiktok.com', 'vm.tiktok.com', 'vt.tiktok.com',
  'facebook.com', 'www.facebook.com', 'm.facebook.com', 'web.facebook.com', 'mbasic.facebook.com', 'fb.watch',
])
const MAX_URL_LENGTH = 2048
const PROVIDER_TIMEOUT_MS = 500_000
const RATE_LIMIT_MAX = Number(process.env.RATE_LIMIT_MAX || 12)
const RATE_WINDOW_MS = Number(process.env.RATE_LIMIT_WINDOW_MS || 10 * 60 * 1000)

type DownloadFormat = 'video' | 'audio'
type DownloadQuality = '144' | '240' | '360' | '480' | '720' | '1080' | '1440' | '2160' | 'max'
type DownloadFps = 24 | 25 | 30 | 48 | 50 | 60
const ALLOWED_FPS: DownloadFps[] = [24, 25, 30, 48, 50, 60]
const ALLOWED_QUALITIES: DownloadQuality[] = ['144', '240', '360', '480', '720', '1080', '1440', '2160', 'max']

interface DownloadRequest {
  url?: unknown
  quality?: unknown
  fps?: unknown
  format?: unknown
  turnstileToken?: unknown
}

interface ProviderResponse {
  status?: string
  url?: string
  filename?: string
  jobId?: string
  error?: string | { code?: string }
  code?: string
  picker?: Array<{ type?: string; url?: string }>
}

const rateBuckets = new Map<string, number[]>()

function json(response: VercelResponse, body: Record<string, unknown>, status = 200) {
  return response.status(status).setHeader('Cache-Control', 'no-store').json(body)
}

function isAllowedSource(value: string) {
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'https:' && ALLOWED_HOSTS.has(parsed.hostname.toLowerCase())
  } catch {
    return false
  }
}

function providerEndpoint() {
  const base = process.env.MEDIA_PROVIDER_URL?.trim()
  if (!base) return null
  try {
    return new URL(base).toString()
  } catch {
    return null
  }
}

function clientIp(request: VercelRequest) {
  const forwarded = request.headers['x-forwarded-for']
  const value = Array.isArray(forwarded) ? forwarded[0] : forwarded
  return String(value || '').split(',')[0].trim() || request.socket?.remoteAddress || 'unknown'
}

function allowRate(ip: string) {
  const now = Date.now()
  const key = `download:${ip}`
  const list = (rateBuckets.get(key) || []).filter((at) => now - at < RATE_WINDOW_MS)
  if (list.length >= RATE_LIMIT_MAX) {
    rateBuckets.set(key, list)
    return false
  }
  list.push(now)
  rateBuckets.set(key, list)
  if (rateBuckets.size > 5000) {
    for (const [bucketKey, stamps] of rateBuckets) {
      if (!stamps.some((at) => now - at < RATE_WINDOW_MS)) rateBuckets.delete(bucketKey)
    }
  }
  return true
}

async function verifyTurnstile(request: VercelRequest, token: string) {
  const secret = process.env.TURNSTILE_SECRET_KEY?.trim()
  if (!secret) return true
  if (!token) return false
  try {
    const form = new URLSearchParams({ secret, response: token, remoteip: clientIp(request) })
    const result = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form,
      signal: AbortSignal.timeout(8000),
    })
    const data = await result.json() as { success?: boolean }
    return data.success === true
  } catch {
    return false
  }
}

function providerErrorMessage(code?: string) {
  if (!code) return 'Provider gagal memproses link.'
  const normalizedCode = code.toUpperCase()
  if (normalizedCode === 'RATE_LIMITED') return 'Terlalu banyak permintaan. Coba lagi beberapa menit lagi.'
  if (normalizedCode === 'BUSY') return 'Server sedang sibuk. Coba lagi sebentar.'
  if (normalizedCode === 'IP_BLOCKED') return 'Platform memblokir server ini untuk post tersebut. Coba pakai link lain.'
  if (normalizedCode === 'BOT_CHECK') return 'YouTube meminta verifikasi tambahan. Coba lagi beberapa saat.'
  if (normalizedCode === 'NO_VIDEO') return 'Post ini tidak berisi video yang bisa diunduh.'
  if (normalizedCode === 'TOO_LONG') return 'Video terlalu panjang untuk diunduh.'
  if (normalizedCode === 'FILE_TOO_LARGE') return 'File terlalu besar untuk diunduh di server ini.'
  if (normalizedCode === 'STORAGE_FULL') return 'Penyimpanan server KinoSave hampir penuh. Coba lagi nanti.'
  if (normalizedCode === 'UNAVAILABLE') return 'Konten privat atau tidak tersedia.'
  if (normalizedCode === 'UNSUPPORTED_URL') return 'Link media tidak dapat diproses oleh provider.'
  if (normalizedCode.includes('RATE') || normalizedCode.includes('LIMIT')) return 'Provider sedang membatasi permintaan. Coba lagi nanti.'
  if (normalizedCode.includes('URL') || normalizedCode.includes('INVALID')) return 'Link media tidak dapat diproses oleh provider.'
  if (normalizedCode.includes('AUTH')) return 'Konfigurasi autentikasi provider belum benar.'
  if (normalizedCode.includes('LOGIN') || normalizedCode.includes('BOT')) return 'Platform meminta verifikasi tambahan. Coba lagi beberapa saat.'
  if (normalizedCode.includes('FORMAT')) return 'Resolusi atau format yang dipilih tidak tersedia untuk video ini.'
  return 'Media tidak tersedia atau provider gagal memprosesnya.'
}

export default async function handler(request: VercelRequest, response: VercelResponse) {
  const backendLogs: string[] = []
  const log = (message: string) => {
    backendLogs.push(`[backend] ${message}`)
    console.info(`[download] ${message}`)
  }
  if (request.method !== 'POST') {
    return json(response, { error: 'Method tidak didukung.' }, 405)
  }
  const contentLength = Number(request.headers['content-length'] || 0)
  if (contentLength > 16_384) {
    return json(response, { error: 'Request terlalu besar.' }, 413)
  }

  const body = (typeof request.body === 'object' && request.body !== null ? request.body : {}) as DownloadRequest

  const url = typeof body.url === 'string' ? body.url.trim() : ''
  const format: DownloadFormat = body.format === 'audio' ? 'audio' : 'video'
  const quality: DownloadQuality = typeof body.quality === 'string' ? body.quality as DownloadQuality : '720'
  const fps: DownloadFps = typeof body.fps === 'number' && ALLOWED_FPS.includes(body.fps as DownloadFps) ? body.fps as DownloadFps : 30
  const ip = clientIp(request)

  if (body.format !== undefined && body.format !== 'video' && body.format !== 'audio') {
    return json(response, { error: 'Format harus berupa video atau audio.' }, 400)
  }
  if (body.quality !== undefined && (typeof body.quality !== 'string' || !ALLOWED_QUALITIES.includes(body.quality as DownloadQuality))) {
    return json(response, { error: 'Resolusi tidak didukung. Pilih resolusi antara 144p dan 2160p.' }, 400)
  }
  if (body.fps !== undefined && (typeof body.fps !== 'number' || !ALLOWED_FPS.includes(body.fps as DownloadFps))) {
    return json(response, { error: 'FPS tidak didukung. Pilih FPS yang tersedia.' }, 400)
  }

  if (!allowRate(ip)) {
    log(`Rate limit tercapai untuk ${ip}.`)
    return json(response, { error: 'Terlalu banyak permintaan download. Coba lagi beberapa menit lagi.' }, 429)
  }

  const turnstileToken = typeof body.turnstileToken === 'string' ? body.turnstileToken : ''
  if (!(await verifyTurnstile(request, turnstileToken))) {
    log('Verifikasi Turnstile gagal.')
    return json(response, { error: 'Verifikasi keamanan gagal. Muat ulang halaman lalu coba lagi.' }, 403)
  }

  log(`Parameter: format=${format}, quality=${quality}, fps=${fps}`)

  if (!url || url.length > MAX_URL_LENGTH || !isAllowedSource(url)) {
    log('Validasi URL gagal: URL kosong, terlalu panjang, atau platform tidak didukung.')
    return json(response, { error: 'URL HTTPS YouTube, TikTok, Instagram, atau Facebook yang valid wajib diisi.' }, 400)
  }

  log('Validasi URL berhasil.')

  const endpoint = providerEndpoint()
  if (!endpoint) {
    log('Provider endpoint tidak dikonfigurasi.')
    return json(response, { error: 'Downloader belum dikonfigurasi. Tambahkan MEDIA_PROVIDER_URL di environment Vercel.' }, 503)
  }

  log(`Provider endpoint: ${endpoint}`)

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS)

  try {
    log('Mengirim request ke provider...')
    const providerHeaders: Record<string, string> = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'x-client-ip': ip,
    }
    const apiKey = process.env.MEDIA_PROVIDER_API_KEY?.trim()
    if (apiKey) providerHeaders.Authorization = `Api-Key ${apiKey}`

    const providerResponse = await fetch(endpoint, {
      method: 'POST',
      headers: providerHeaders,
      body: JSON.stringify({
        url,
        videoQuality: quality,
        fps,
        downloadMode: format === 'audio' ? 'audio' : 'auto',
        audioFormat: 'mp3',
        filenameStyle: 'basic',
        youtubeVideoCodec: 'h264',
      }),
      signal: controller.signal,
    })
    const providerData = await providerResponse.json().catch(() => ({})) as ProviderResponse

    log(`Response provider: status=${providerResponse.status}, status=${providerData.status}`)

    const providerErrorText = typeof providerData.error === 'string' ? providerData.error : undefined
    const providerErrorCode = typeof providerData.error === 'object' && providerData.error !== null
      ? providerData.error.code
      : providerData.code
    if (!providerResponse.ok || providerData.status === 'error') {
      const status = providerResponse.status >= 400 ? providerResponse.status : 502
      return json(response, {
        error: providerErrorText || providerErrorMessage(providerErrorCode),
        code: providerErrorCode,
      }, status)
    }
    if (providerData.status === 'picker') {
      log('Provider mengembalikan picker. Mengambil item pertama.')
      const firstItem = providerData.picker?.find((item) => item.url)
      if (!firstItem?.url) {
        log('Picker kosong: tidak ada item yang dapat diunduh.')
        return json(response, { error: 'Provider tidak mengembalikan media yang dapat diunduh.' }, 502)
      }
      log(`Picker item: type=${firstItem.type}, url=${firstItem.url?.substring(0, 50)}...`)
      return json(response, {
        downloadUrl: firstItem.url,
        filename: `kinosave.${firstItem.type === 'audio' ? 'mp3' : 'mp4'}`,
        logs: backendLogs,
      })
    }
    if (providerData.status === 'processing') {
      const jobId = typeof providerData.jobId === 'string' ? providerData.jobId : ''
      if (!jobId) {
        log('Provider mengembalikan status processing tanpa jobId.')
        return json(response, { error: 'Provider gagal memulai proses download.' }, 502)
      }
      log(`Provider memulai job ${jobId}.`)
      return json(response, { status: 'processing', jobId, logs: backendLogs }, 202)
    }
    if (providerData.status === 'local-processing') {
      log('Provider meminta pemrosesan lokal.')
      return json(response, { error: 'Provider meminta pemrosesan lokal yang belum didukung oleh KinoSave.', logs: backendLogs }, 502)
    }
    if (providerData.status !== 'redirect' && providerData.status !== 'tunnel') {
      log(`Status provider tidak didukung: ${providerData.status}`)
      return json(response, { error: 'Provider mengembalikan status yang belum didukung.', logs: backendLogs }, 502)
    }
    log(`Status provider: ${providerData.status}`)
    if (!providerData.url) {
      log('Provider tidak mengembalikan URL download.')
      return json(response, { error: 'Provider tidak mengembalikan URL download.', logs: backendLogs }, 502)
    }

    log(`Download URL: ${providerData.url?.substring(0, 50)}...`)
    return json(response, {
      downloadUrl: providerData.url,
      filename: providerData.filename || `kinosave.${format === 'audio' ? 'mp3' : 'mp4'}`,
      logs: backendLogs,
    })
  } catch (error) {
    log(`Request gagal: ${error instanceof Error ? error.message : 'Unknown error'}`)
    if (error instanceof Error && error.name === 'AbortError') {
      return json(response, { error: 'Provider terlalu lama merespons. Coba lagi.' }, 504)
    }
    const reason = error instanceof Error ? error.message : ''
    console.error('media provider request failed', error)
    return json(response, {
      error: reason.includes('ECONNREFUSED') || reason.includes('fetch failed')
        ? 'Server downloader lokal tidak dapat dihubungi. Jalankan Cobalt atau service yt-dlp, lalu periksa MEDIA_PROVIDER_URL.'
        : 'Layanan download sedang tidak tersedia.',
    }, 502)
  } finally {
    clearTimeout(timeout)
  }
}
