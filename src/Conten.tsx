import { useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'

const HISTORY_KEY = 'kinosave_history'
const MAX_HISTORY = 20
const TURNSTILE_SITE_KEY = ((import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_TURNSTILE_SITE_KEY || '').trim()

type Platform = 'youtube' | 'tiktok' | 'instagram' | 'facebook'
type Format = 'video' | 'audio'
type Quality = '360' | '480' | '720' | '1080' | '1440' | '2160'
type Fps = 24 | 25 | 30 | 48 | 50 | 60

interface HistoryEntry {
  id: string
  url: string
  title?: string
  platform: Platform
  format: Format
  createdAt: string
  status: 'completed' | 'pending'
}

interface DownloadResult {
  downloadUrl: string
  filename: string
  platform: Platform
  logs?: string[]
}

interface DebugLog {
  id: string
  time: string
  message: string
}

const DEFAULT_SOCIAL_QUALITIES: Quality[] = ['1080', '720', '480', '360']
const DEFAULT_SOCIAL_FPS: Fps[] = [60, 30]
const ALLOWED_FPS: Fps[] = [24, 25, 30, 48, 50, 60]

type FpsMap = Record<string, Fps[]>

// Urutkan FPS dari besar ke kecil; hanya FPS yang didukung.
function parseFpsList(value: unknown): Fps[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.filter((item): item is Fps => typeof item === 'number' && ALLOWED_FPS.includes(item as Fps)))].sort((a, b) => b - a)
}

// Pilih FPS yang tersedia untuk resolusi; jika FPS sekarang tidak ada, pakai yang tertinggi.
function pickFpsFor(current: Fps, options: Fps[]): Fps {
  if (!options.length) return current
  return options.includes(current) ? current : options[0]
}

const PLATFORM_LABELS: Record<Platform, string> = {
  youtube: 'YouTube',
  tiktok: 'TikTok',
  instagram: 'Instagram',
  facebook: 'Facebook',
}

function detectPlatform(value: string): Platform | null {
  try {
    const parsed = new URL(value)
    const hostname = parsed.hostname.toLowerCase().replace(/^www\./, '')
    if (hostname === 'youtube.com' || hostname.endsWith('.youtube.com')) {
      const isWatchUrl = parsed.pathname === '/watch' && parsed.searchParams.get('v')
      const isShortsUrl = parsed.pathname.startsWith('/shorts/') && parsed.pathname.slice('/shorts/'.length).split('/')[0].length >= 6
      return isWatchUrl || isShortsUrl ? 'youtube' : null
    }
    if (hostname === 'youtu.be') {
      return parsed.pathname.length > 1 && parsed.pathname.slice(1).length >= 6 ? 'youtube' : null
    }
    if (hostname === 'tiktok.com' || hostname.endsWith('.tiktok.com')) return 'tiktok'
    if (hostname === 'instagram.com' || hostname.endsWith('.instagram.com')) return 'instagram'
    if (hostname === 'facebook.com' || hostname.endsWith('.facebook.com') || hostname === 'fb.watch' || hostname === 'fb.com' || hostname.endsWith('.fb.com')) return 'facebook'
  } catch {
    return null
  }
  return null
}

// Ambil sampai `max` link unik yang didukung dari teks (satu atau beberapa baris).
function extractLinks(value: string, max = 5): string[] {
  const matches = value.match(/https?:\/\/[^\s<>"'`]+/gi) || []
  const links: string[] = []
  for (const raw of matches) {
    const clean = raw.replace(/[),.;!?]+$/, '')
    if (detectPlatform(clean) && !links.includes(clean)) links.push(clean)
    if (links.length >= max) break
  }
  return links
}

function readHistory(): HistoryEntry[] {
  try {
    const saved = localStorage.getItem(HISTORY_KEY)
    return saved ? JSON.parse(saved) : []
  } catch {
    return []
  }
}

function saveHistory(entries: HistoryEntry[]) {
  localStorage.setItem(HISTORY_KEY, JSON.stringify(entries.slice(0, MAX_HISTORY)))
}

function formatDate(date: string) {
  return new Intl.DateTimeFormat('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(date))
}

function platformMark(platform: Platform) {
  return platform === 'youtube' ? 'YT' : platform === 'tiktok' ? 'TK' : platform === 'facebook' ? 'FB' : 'IG'
}

export default function KinoSave() {
  const [url, setUrl] = useState('')
  const [format, setFormat] = useState<Format>('video')
  const [quality, setQuality] = useState<Quality>('1080')
  const [fps, setFps] = useState<Fps>(30)
  const [availableQualities, setAvailableQualities] = useState<Quality[]>([])
  const [availableFps, setAvailableFps] = useState<Fps[]>([])
  const [fpsByRes, setFpsByRes] = useState<FpsMap>({})
  const [isInfoLoading, setIsInfoLoading] = useState(false)
  const [infoProgress, setInfoProgress] = useState(12)
  const [videoTitle, setVideoTitle] = useState('')
  const [history, setHistory] = useState<HistoryEntry[]>([])
  const [isModalOpen, setIsModalOpen] = useState(false)
  const [isLoading, setIsLoading] = useState(false)
  const [cancelController, setCancelController] = useState<AbortController | null>(null)
  const [error, setError] = useState('')
  const [results, setResults] = useState<DownloadResult[]>([])
  const [notice, setNotice] = useState('')
  const [debugLogs, setDebugLogs] = useState<DebugLog[]>([])
  const [isLogOpen, setIsLogOpen] = useState(false)
    const [backendLogs, setBackendLogs] = useState<string[]>([])
  const [progress, setProgress] = useState(0)
  const [progressLabel, setProgressLabel] = useState('')

  useEffect(() => {
    setHistory(readHistory())
  }, [])

  // Share target PWA / ?url=...: ambil link dari parameter URL lalu isi kolom input.
  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search)
      const shared = [params.get('url'), params.get('text'), params.get('title')].filter(Boolean).join(' ')
      if (!shared) return
      const found = extractLinks(shared)
      if (!found.length) return
      setUrl(found.join('\n'))
      window.history.replaceState({}, '', window.location.pathname)
    } catch {}
  }, [])

  useEffect(() => {
    if (!TURNSTILE_SITE_KEY) return
    if (document.querySelector('script[data-kinosave-turnstile]')) return
    const script = document.createElement('script')
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js'
    script.async = true
    script.defer = true
    script.dataset.kinosaveTurnstile = 'true'
    document.head.appendChild(script)
  }, [])

  useEffect(() => {
    const raw = url.trim()
    const value = extractLinks(raw)[0] || ''
    if (!raw) {
      setIsInfoLoading(false)
      setInfoProgress(0)
      setAvailableQualities([])
      setAvailableFps([])
      setFpsByRes({})
      return
    }
    const platform = value ? detectPlatform(value) : null
    if (!platform) {
      setIsInfoLoading(false)
      setAvailableQualities([])
      setAvailableFps([])
      setFpsByRes({})
      setInfoProgress(0)
      setError('Link tidak valid. Gunakan link HTTPS dari YouTube, TikTok, Instagram, atau Facebook.')
      return
    }
    setError('')
    setFpsByRes({})
    if (platform !== 'youtube') {
      setAvailableQualities(DEFAULT_SOCIAL_QUALITIES)
      setAvailableFps(DEFAULT_SOCIAL_FPS)
      setInfoProgress(20)
    }
    const timer = window.setTimeout(() => { void loadAvailableQualities(value, platform) }, 450)
    return () => window.clearTimeout(timer)
  // Metadata lookup runs after URL changes, with debounce to avoid duplicate requests.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url])

  const detectedPlatform = useMemo(() => {
    const first = extractLinks(url.trim())[0]
    return first ? detectPlatform(first) : null
  }, [url])

  // Opsi FPS mengikuti resolusi terpilih; fallback ke daftar FPS umum.
  const fpsOptions = useMemo<Fps[]>(() => {
    const perRes = fpsByRes[quality]
    if (perRes && perRes.length) return perRes
    return availableFps
  }, [fpsByRes, availableFps, quality])
  const selectedFps = fpsOptions.length ? pickFpsFor(fps, fpsOptions) : fps

  async function loadAvailableQualities(value: string, platform: Platform) {
    setIsInfoLoading(true)
    setInfoProgress(18)
    const fallbackSocial = () => {
      setAvailableQualities(DEFAULT_SOCIAL_QUALITIES)
      setAvailableFps(DEFAULT_SOCIAL_FPS)
      setFpsByRes({})
      setInfoProgress(100)
    }
    try {
      const response = await fetch('/api/info', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: value }),
      })
      const data = await response.json().catch(() => ({})) as {
        title?: unknown
        resolutions?: unknown
        fps?: unknown
        fpsByRes?: unknown
        error?: unknown
        code?: unknown
      }
      if (!response.ok) {
        const message = typeof data.error === 'string' ? data.error : 'Metadata media gagal dimuat.'
        const fatal = platform !== 'youtube' && ['NO_VIDEO', 'UNAVAILABLE', 'UNSUPPORTED_URL'].includes(String(data.code || ''))
        if (platform === 'youtube' || fatal) {
          setAvailableQualities([])
          setAvailableFps([])
          setFpsByRes({})
          setError(message)
          addDebugLog(`Metadata gagal: ${message}`)
        } else {
          fallbackSocial()
          setError('')
          addDebugLog(`Metadata ${PLATFORM_LABELS[platform]} tidak tersedia; memakai pilihan default.`)
        }
        return
      }
      if (typeof data.title === 'string') setVideoTitle(data.title)
      const next = Array.isArray(data.resolutions)
        ? data.resolutions
          .filter((item): item is string => typeof item === 'string')
          .filter((item): item is Quality => ['360', '480', '720', '1080', '1440', '2160'].includes(item as Quality))
        : []
      const parsedFps = parseFpsList(data.fps)
      const nextFps = parsedFps.length ? parsedFps : (platform !== 'youtube' ? DEFAULT_SOCIAL_FPS : [])
      const nextFpsByRes: FpsMap = {}
      if (platform === 'youtube' && data.fpsByRes && typeof data.fpsByRes === 'object') {
        for (const [key, value] of Object.entries(data.fpsByRes as Record<string, unknown>)) {
          const list = parseFpsList(value)
          if (list.length) nextFpsByRes[key] = list
        }
      }
      if (next.length > 0) {
        const nextQuality = next.includes(quality) ? quality : next[next.length - 1]
        const nextOptions = nextFpsByRes[nextQuality] || nextFps
        setAvailableQualities(next)
        setAvailableFps(nextFps)
        setFpsByRes(nextFpsByRes)
        setQuality(nextQuality)
        setFps((current) => pickFpsFor(current, nextOptions))
        setInfoProgress(100)
        addDebugLog(`Metadata berhasil: judul="${typeof data.title === 'string' ? data.title : 'tanpa judul'}"; resolusi=${next.map((item) => `${item}p`).join(', ')}.`)
      } else if (platform !== 'youtube') {
        fallbackSocial()
      }
    } catch {
      if (platform === 'youtube') {
        setAvailableQualities([])
        setAvailableFps([])
        setFpsByRes({})
        setError('Metadata media gagal dimuat. Coba lagi.')
      } else {
        fallbackSocial()
        setError('')
      }
      setInfoProgress(platform === 'youtube' ? 0 : 100)
      addDebugLog('Metadata gagal: resolusi media belum tersedia.')
    } finally {
      setIsInfoLoading(false)
    }
  }

  function resetFeedback() {
    setError('')
    setResults([])
    setNotice('')
    setProgress(0)
    setProgressLabel('')
  }

  function addDebugLog(message: string) {
    setDebugLogs((current) => [...current.slice(-19), {
      id: crypto.randomUUID(),
      time: new Date().toLocaleTimeString('id-ID'),
      message,
    }])
  }

    function addBackendLog(message: string) {
      setBackendLogs((current) => [...current.slice(-19), message])
    }

  function addHistory(value: string, platform: Platform, selectedFormat: Format, status: HistoryEntry['status'], title?: string) {
    const next: HistoryEntry = {
      id: crypto.randomUUID(),
      url: value,
      title,
      platform,
      format: selectedFormat,
      createdAt: new Date().toISOString(),
      status,
    }
    const updated = [next, ...history.filter((entry) => entry.url !== value || entry.format !== selectedFormat)]
    setHistory(updated.slice(0, MAX_HISTORY))
    saveHistory(updated)
  }

  async function waitForJob(jobId: string, signal: AbortSignal, platform: Platform) {
    const deadline = Date.now() + 15 * 60 * 1000
    while (Date.now() < deadline) {
      if (signal.aborted) throw new DOMException('Download dibatalkan.', 'AbortError')
      await new Promise((resolve) => window.setTimeout(resolve, 2500))
      const statusResponse = await fetch(`/api/status?job=${encodeURIComponent(jobId)}`, { signal })
      const statusData = await statusResponse.json().catch(() => ({}))
      if (statusResponse.status === 404) throw new Error('Job download tidak ditemukan di server. Coba lagi.')
      if (!statusResponse.ok) throw new Error(typeof statusData.error === 'string' ? statusData.error : 'Status download sedang tidak tersedia.')
      if (statusData.status === 'error') throw new Error(typeof statusData.error === 'string' ? statusData.error : 'Download gagal di server.')
      if (typeof statusData.progress === 'number' && Number.isFinite(statusData.progress)) {
        const reported = Math.max(0, Math.min(100, Math.round(statusData.progress)))
        setProgress((current) => Math.max(current, Math.min(95, Math.round(10 + reported * 0.82))))
        if (reported > 0) setProgressLabel(`Mengunduh ${PLATFORM_LABELS[platform]}... ${reported}%`)
      }
      if (statusData.status === 'done' && typeof statusData.url === 'string') {
        return { url: statusData.url, filename: typeof statusData.filename === 'string' ? statusData.filename : undefined }
      }
    }
    throw new Error('Waktu proses download habis. Coba lagi.')
  }

  async function handleSubmit(event?: FormEvent) {
    event?.preventDefault()
    resetFeedback()
    const rawInput = url.trim()
    const links = extractLinks(rawInput)
    if (!rawInput) {
      setError('Tempelkan link terlebih dahulu.')
      addDebugLog('Validasi gagal: URL kosong.')
      return
    }
    if (!links.length) {
      setError('Link harus berasal dari YouTube, TikTok, Instagram, atau Facebook.')
      addDebugLog('Validasi gagal: platform link tidak dikenali.')
      return
    }
    const firstPlatform = detectPlatform(links[0]) as Platform
    if (firstPlatform === 'youtube' && (isInfoLoading || availableQualities.length === 0)) {
      setError('Tunggu kualitas media selesai dimuat sebelum memproses link.')
      addDebugLog('Validasi gagal: resolusi belum tersedia.')
      return
    }
    const total = links.length
    const prefix = (index: number) => (total > 1 ? `[${index + 1}/${total}] ` : '')
    setIsLoading(true)
    setProgress(8)
    setProgressLabel('Menghubungi server downloader...')
    addDebugLog(`Memulai request: format=${format.toUpperCase()}, kualitas=${quality}p, jumlah link=${total}`)
    addDebugLog(`Validasi lolos: platform ${PLATFORM_LABELS[firstPlatform]} dan kualitas media tersedia.`)
    if (total > 1) addDebugLog(`Mode batch: ${total} link diproses satu per satu.`)

    const collected: DownloadResult[] = []
    const controller = new AbortController()
    setCancelController(controller)
    let currentTimer: number | undefined
    const clearTimer = () => {
      if (currentTimer !== undefined) {
        window.clearInterval(currentTimer)
        currentTimer = undefined
      }
    }
    try {
      for (let index = 0; index < total; index += 1) {
        if (controller.signal.aborted) throw new DOMException('Download dibatalkan.', 'AbortError')
        const normalizedUrl = links[index]
        const platform = detectPlatform(normalizedUrl) as Platform
        let polling = false
        const setStageLabel = (text: string) => setProgressLabel(`${prefix(index)}${text}`)
        setProgress(index === 0 ? 8 : 12)
        setStageLabel('Menghubungi server downloader...')
        addDebugLog(`${prefix(index)}Memulai: ${normalizedUrl}`)
        addHistory(normalizedUrl, platform, format, 'pending', index === 0 ? (videoTitle || undefined) : undefined)

        currentTimer = window.setInterval(() => {
          setProgress((current) => {
            if (current >= 88) return current
            if (polling) return Math.min(current + 1, 40)
            if (current < 35) setStageLabel(`Mengambil metadata ${PLATFORM_LABELS[platform]}...`)
            else if (current < 70) setStageLabel(format === 'video' ? 'Mengunduh dan menggabungkan media...' : 'Mengunduh dan menyiapkan MP3...')
            else setStageLabel(format === 'video' ? 'Mengonversi ke MP4 kompatibel...' : 'Menyiapkan file audio...')
            return Math.min(current + 4, 88)
          })
        }, 900)
        addDebugLog(`${prefix(index)}Mengirim request POST /api/download ke backend.`)
        const turnstileToken = TURNSTILE_SITE_KEY
          ? (document.querySelector('[name="cf-turnstile-response"]') as HTMLInputElement | null)?.value || ''
          : ''
        const response = await fetch('/api/download', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: normalizedUrl, quality, fps: selectedFps, format, ...(turnstileToken ? { turnstileToken } : {}) }),
          signal: controller.signal,
        })
        const data = await response.json().catch(() => ({}))
        const responseMessage = typeof data.error === 'string' ? data.error : `HTTP ${response.status}`
        addDebugLog(`${prefix(index)}Response backend: HTTP ${response.status}; status=${response.ok ? 'OK' : 'GAGAL'}${data.error ? `; pesan="${responseMessage}"` : '; payload diterima'}`)
        if (Array.isArray(data.logs)) data.logs.forEach((entry: unknown) => { if (typeof entry === 'string') addBackendLog(entry) })
        if (!response.ok) throw new Error(data.error || 'Layanan download belum tersedia.')

        let downloadUrl = typeof data.downloadUrl === 'string' ? data.downloadUrl : ''
        let providerFilename = typeof data.filename === 'string' ? data.filename : ''
        if (!downloadUrl && data.status === 'processing' && typeof data.jobId === 'string') {
          polling = true
          addDebugLog(`${prefix(index)}Job ${data.jobId} berjalan di server; mulai polling status.`)
          const job = await waitForJob(data.jobId, controller.signal, platform)
          downloadUrl = job.url
          providerFilename = job.filename || ''
        }
        if (!downloadUrl) {
          addDebugLog(`${prefix(index)}Response gagal: downloadUrl tidak ada; keys=${Object.keys(data).join(', ') || 'kosong'}.`)
          throw new Error('Server tidak mengembalikan link download.')
        }

        const extension = format === 'audio' ? 'mp3' : 'mp4'
        const filename = providerFilename.trim()
          ? providerFilename
          : `${(index === 0 ? videoTitle : '') || 'kinosave-download'}.${extension}`
        collected.push({ downloadUrl, filename, platform })
        setResults([...collected])
        setProgress(total > 1 ? Math.round(((index + 1) / total) * 100) : 100)
        setProgressLabel(total > 1 ? `${index + 1} dari ${total} file siap diunduh.` : 'Selesai. File siap diunduh.')
        addDebugLog(`${prefix(index)}Download siap: ${filename}.`)
        addHistory(normalizedUrl, platform, format, 'completed', index === 0 ? (videoTitle || undefined) : undefined)
        clearTimer()
      }
    } catch (requestError) {
      const message = requestError instanceof DOMException && requestError.name === 'AbortError'
        ? 'Download dibatalkan.'
        : requestError instanceof Error ? requestError.message : 'Terjadi kesalahan. Coba lagi.'
      addDebugLog(`Request gagal: ${message}`)
      setError(total > 1 && collected.length ? `${collected.length} dari ${total} file selesai. ${message}` : message)
      if (TURNSTILE_SITE_KEY) (window as unknown as { turnstile?: { reset?: () => void } }).turnstile?.reset?.()
    } finally {
      clearTimer()
      setCancelController(null)
      setIsLoading(false)
    }
  }

  async function pasteFromClipboard() {
    try {
      setUrl(await navigator.clipboard.readText())
      setNotice('Link berhasil ditempel.')
      setError('')
    } catch {
      setNotice('Clipboard tidak tersedia. Tempel link secara manual.')
    }
  }

  function handleHistoryClick(entry: HistoryEntry) {
    setUrl(entry.url)
    setFormat(entry.format)
    setIsModalOpen(true)
    resetFeedback()
  }

  function clearHistory() {
    setHistory([])
    saveHistory([])
    setNotice('Riwayat telah dibersihkan.')
  }

  const totalLinks = extractLinks(url).length

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href="/" aria-label="KinoSave home">
          <span className="brand-mark">KS</span>
          <span>KINOSAVE</span>
        </a>
        <span className="topbar-note">FARHAN-L4h</span>
      </header>

      <main className="page-content">
        <section className="hero-section">
          <div className="hero-copy">
            <p className="eyebrow">MEDIA LINK TOOL</p>
            <h1>Buat Download Vidio/Music Ya Cuy.</h1>
            <p className="hero-description">Malas untuk Ribet.</p>
            <button className="primary-button hero-button" onClick={() => setIsModalOpen(true)}>PASTE LINK <span aria-hidden="true">↗</span></button>
          </div>
          <div className="hero-stamp" aria-hidden="true">
            <span>FAST</span>
            <strong>KS</strong>
            <span>01</span>
          </div>
        </section>

        <section className="workspace-grid">
          <div className="download-panel">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">NEW DOWNLOAD</p>
                <h2>Drop your link.</h2>
              </div>
              <span className="counter">01</span>
            </div>
            <form onSubmit={handleSubmit}>
              <label htmlFor="media-url">Media URL</label>
              <div className="url-input-wrap">
                <textarea
                  id="media-url"
                  rows={totalLinks > 1 ? Math.min(5, totalLinks) : 2}
                  value={url}
                  onChange={(event) => { setUrl(event.target.value); resetFeedback() }}
                  placeholder="https://... (bisa tempel sampai 5 link)"
                  autoComplete="off"
                />
                {url && <button type="button" className="paste-button" onClick={() => { setUrl(''); resetFeedback() }}>CLEAR</button>}
                {!url && <button type="button" className="paste-button" onClick={pasteFromClipboard}>PASTE</button>}
              </div>
              <div className="form-row">
                <div className="format-control">
                  <label htmlFor="format">Format</label>
                  <select id="format" value={format} onChange={(event) => { setFormat(event.target.value as Format); resetFeedback() }}>
                    <option value="video">VIDEO / MP4</option>
                    <option value="audio">AUDIO / MP3</option>
                  </select>
                </div>
                <div className="format-control">
                  <label htmlFor="quality">Quality</label>
                  <select id="quality" value={quality} onChange={(event) => {
                    const nextQuality = event.target.value as Quality
                    const nextOptions = fpsByRes[nextQuality] || availableFps
                    setQuality(nextQuality)
                    setFps((current) => pickFpsFor(current, nextOptions))
                    resetFeedback()
                  }} disabled={format === 'audio' || isInfoLoading || availableQualities.length === 0}>
                    {availableQualities.length === 0 && <option value="">{isInfoLoading ? 'LOADING...' : 'ENTER MEDIA URL'}</option>}
                    {availableQualities.map((item) => <option key={item} value={item}>{item}P</option>)}
                  </select>
                </div>
                <div className="format-control">
                  <label htmlFor="fps">FPS</label>
                  <select id="fps" value={fpsOptions.length ? selectedFps : ''} onChange={(event) => { setFps(Number(event.target.value) as Fps); resetFeedback() }} disabled={format === 'audio' || isInfoLoading || fpsOptions.length <= 1}>
                    {fpsOptions.length === 0 && <option value="">{isInfoLoading ? 'LOADING...' : 'ENTER MEDIA URL'}</option>}
                    {fpsOptions.map((item) => <option key={item} value={item}>{item} FPS</option>)}
                  </select>
                </div>
                <div className="platform-detected">
                  <span>Platform</span>
                  <strong>{detectedPlatform ? PLATFORM_LABELS[detectedPlatform] : 'WAITING...'}</strong>
                </div>
              </div>
              {TURNSTILE_SITE_KEY && !isLoading && (
                <div className="turnstile-wrap">
                  <div className="cf-turnstile" data-sitekey={TURNSTILE_SITE_KEY} data-theme="dark" />
                </div>
              )}
              <button className="primary-button submit-button" type={isLoading ? 'button' : 'submit'} onClick={isLoading ? () => cancelController?.abort() : undefined} disabled={isInfoLoading || (!isLoading && Boolean(url.trim()) && detectedPlatform === 'youtube' && availableQualities.length === 0)}>
                {isLoading ? 'CANCEL DOWNLOAD' : isInfoLoading ? <><span className="button-loader" aria-hidden="true" /> LOADING MEDIA...</> : 'PROCESS LINK'} {!isLoading && <span aria-hidden="true">↗</span>}
              </button>
              {isInfoLoading && (
                <div className="progress-area" role="status" aria-live="polite">
                  <div className="progress-meta"><span>Mengambil metadata {detectedPlatform ? PLATFORM_LABELS[detectedPlatform] : 'media'}...</span><strong>{infoProgress}%</strong></div>
                  <div className="progress-track"><div className="progress-fill" style={{ width: `${infoProgress}%` }} /></div>
                  <small>Menyiapkan pilihan format dan resolusi.</small>
                </div>
              )}
              {isLoading && (
                <div className="progress-area" role="status" aria-live="polite">
                  <div className="progress-meta"><span>{progressLabel}</span><strong>{progress}%</strong></div>
                  <div className="progress-track"><div className="progress-fill" style={{ width: `${progress}%` }} /></div>
                  <small>Jangan tutup halaman sampai proses selesai.</small>
                </div>
              )}
              {notice && <p className="notice" role="status">{notice}</p>}
              {error && (
                <div className="error-actions">
                  <p className="error-message" role="alert">{error}</p>
                  {!isLoading && detectedPlatform && !(detectedPlatform === 'youtube' && availableQualities.length === 0) && (
                    <button className="secondary-button retry-button" type="button" onClick={() => { void handleSubmit() }}>COBA LAGI</button>
                  )}
                </div>
              )}
              {results.map((item, index) => (
                <div className="result-box" key={`${item.downloadUrl}-${index}`}>
                  <div>
                    <span className="result-label">{results.length > 1 ? `READY TO SAVE ${index + 1}/${results.length}` : 'READY TO SAVE'}</span>
                    <strong>{item.filename}</strong>
                  </div>
                  <a className="secondary-button" href={item.downloadUrl} target="_blank" rel="noreferrer">DOWNLOAD</a>
                </div>
              ))}
            </form>
            <section className="debug-log">
              <button className="debug-log-toggle" type="button" onClick={() => setIsLogOpen((open) => !open)} aria-expanded={isLogOpen}>
                {isLogOpen ? 'HIDE DEBUG LOG' : 'SHOW DEBUG LOG'} <span>{debugLogs.length ? `(${debugLogs.length})` : ''}</span>
              </button>
              {isLogOpen && (
                <div className="debug-log-box" role="log" aria-live="polite">
                              {debugLogs.length === 0 && backendLogs.length === 0 ? (
                    <p>Belum ada aktivitas.</p>
                  ) : (
                                <>
                                  <div className="debug-log-section">
                                    <h4>Frontend Logs</h4>
                                    {debugLogs.length === 0 ? <p className="empty-log">Tidak ada log.</p> : debugLogs.map((entry) => <p key={entry.id}><time>{entry.time}</time> {entry.message}</p>)}
                                    {debugLogs.length > 0 && <button className="debug-log-clear" type="button" onClick={() => setDebugLogs([])}>CLEAR FRONTEND LOGS</button>}
                                  </div>
                                  {backendLogs.length > 0 && (
                                    <div className="debug-log-section">
                                      <h4>Backend Logs</h4>
                                      {backendLogs.map((entry, index) => <p key={index} className="backend-log">{entry}</p>)}
                                      <button className="debug-log-clear" type="button" onClick={() => setBackendLogs([])}>CLEAR BACKEND LOGS</button>
                                    </div>
                                  )}
                                </>
                              )}
                            </div>
                          )}
                        </section>
            <p className="legal-note">Gunakan hanya untuk konten yang kamu miliki atau diizinkan untuk disimpan.</p>
          </div>

          <aside className="history-panel">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">YOUR LINKS</p>
                <h2>History.</h2>
              </div>
              <span className="counter">{String(history.length).padStart(2, '0')}</span>
            </div>
            {history.length === 0 ? (
              <div className="empty-history">
                <span className="empty-icon">+</span>
                <p>Belum ada link di sini.</p>
                <small>Link yang diproses akan muncul otomatis.</small>
              </div>
            ) : (
              <>
                <div className="history-list">
                  {history.map((entry) => (
                    <button className="history-item" key={entry.id} onClick={() => handleHistoryClick(entry)}>
                      <span className={`platform-mark ${entry.platform}`}>{platformMark(entry.platform)}</span>
                      <span className="history-info">
                        <strong>{PLATFORM_LABELS[entry.platform]} / {entry.format.toUpperCase()}</strong>
                        <small>{entry.title || entry.url}</small>
                      </span>
                      <span className="history-date">{formatDate(entry.createdAt)}</span>
                    </button>
                  ))}
                </div>
                <button className="clear-button" onClick={clearHistory}>CLEAR HISTORY</button>
              </>
            )}
          </aside>
        </section>

        <footer className="footer-bar">
          <span>SUPPORTED: YOUTUBE · TIKTOK · INSTAGRAM · FACEBOOK</span>
          <span>YOUR DATA STAYS IN THIS BROWSER</span>
        </footer>
      </main>

      {isModalOpen && (
        <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setIsModalOpen(false) }}>
          <section className="link-modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
            <button className="close-button" onClick={() => setIsModalOpen(false)} aria-label="Tutup modal">×</button>
            <p className="eyebrow">QUICK START</p>
            <h2 id="modal-title">Paste. Process. Save.</h2>
            <p>Masukkan link media kamu untuk memulai.</p>
            <form onSubmit={(event) => { void handleSubmit(event); setIsModalOpen(false) }}>
              <label htmlFor="modal-url">Media URL</label>
              <input id="modal-url" value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://..." autoFocus />
              <button className="primary-button submit-button" type="submit">PROCESS LINK <span aria-hidden="true">↗</span></button>
            </form>
          </section>
        </div>
      )}
    </div>
  )
}
