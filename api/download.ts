import type { VercelRequest, VercelResponse } from '@vercel/node'

const ALLOWED_HOSTS = new Set([
  'youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be',
  'instagram.com', 'www.instagram.com', 'm.instagram.com', 'instagr.am',
  'tiktok.com', 'www.tiktok.com', 'm.tiktok.com', 'vm.tiktok.com', 'vt.tiktok.com',
])
const MAX_URL_LENGTH = 2048
const PROVIDER_TIMEOUT_MS = 500_000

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
}

interface ProviderResponse {
  status?: string
  url?: string
  filename?: string
  jobId?: string
  error?: { code?: string }
  picker?: Array<{ type?: string; url?: string }>
}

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

function providerErrorMessage(code?: string) {
  if (!code) return 'Provider gagal memproses link.'
  const normalizedCode = code.toLowerCase()
  if (normalizedCode.includes('rate') || normalizedCode.includes('limit')) return 'Provider sedang membatasi permintaan. Coba lagi nanti.'
  if (normalizedCode.includes('url') || normalizedCode.includes('invalid')) return 'Link media tidak dapat diproses oleh provider.'
  if (normalizedCode.includes('auth')) return 'Konfigurasi autentikasi provider belum benar.'
  if (normalizedCode.includes('login') || normalizedCode.includes('bot')) return 'YouTube meminta verifikasi tambahan. Coba lagi atau gunakan server dengan konfigurasi cookies yang sesuai.'
  if (normalizedCode.includes('format')) return 'Resolusi atau format yang dipilih tidak tersedia untuk video ini.'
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

    if (body.format !== undefined && body.format !== 'video' && body.format !== 'audio') {
    return json(response, { error: 'Format harus berupa video atau audio.' }, 400)
  }
  if (body.quality !== undefined && (typeof body.quality !== 'string' || !ALLOWED_QUALITIES.includes(body.quality as DownloadQuality))) {
    return json(response, { error: 'Resolusi tidak didukung. Pilih resolusi antara 144p dan 2160p.' }, 400)
  }
  if (body.fps !== undefined && (typeof body.fps !== 'number' || !ALLOWED_FPS.includes(body.fps as DownloadFps))) {
    return json(response, { error: 'FPS tidak didukung. Pilih FPS yang tersedia.' }, 400)
  }

    log(`Parameter: format=${format}, quality=${quality}, fps=${fps}`)

    if (!url || url.length > MAX_URL_LENGTH || !isAllowedSource(url)) {
    log('Validasi URL gagal: URL kosong, terlalu panjang, atau platform tidak didukung.')
    return json(response, { error: 'URL HTTPS YouTube, TikTok, atau Instagram yang valid wajib diisi.' }, 400)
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
    const providerData = await providerResponse.json() as ProviderResponse

        log(`Response provider: status=${providerResponse.status}, status=${providerData.status}`)

        if (!providerResponse.ok || providerData.status === 'error') {
      return json(response, { error: providerErrorMessage(providerData.error?.code) }, 502)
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
