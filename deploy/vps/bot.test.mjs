// Tes unit jalur kritis bot KinoSave (tanpa jaringan, tanpa Telegram).
// Jalankan: node --test deploy/vps/bot.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync, existsSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const work = mkdtempSync(join(tmpdir(), 'kinosave-bot-test-'))
const runDir = join(work, 'run')
const tmpRoot = join(work, 'tmp')
const logDir = join(work, 'log')
mkdirSync(runDir, { recursive: true })
mkdirSync(tmpRoot, { recursive: true })
mkdirSync(logDir, { recursive: true })
const proxyFile = join(work, 'youtube-proxies.txt')
writeFileSync(proxyFile, '# tes\nhttp://10.0.0.1:8080\nhttp://10.0.0.2:8080\nhttp://10.0.0.3:8080\n')
const stableProxyFile = join(work, 'youtube-stable-proxy.txt')
const refreshFile = join(work, 'last-proxy-refresh')
const nowSec = Math.floor(Date.now() / 1000)
writeFileSync(refreshFile, String(nowSec - 600))

process.env.RUN_DIR = runDir
process.env.BOT_TMP_DIR = tmpRoot
process.env.LOG_DIR = logDir
process.env.YOUTUBE_PROXY_FILE = proxyFile
process.env.YOUTUBE_STABLE_PROXY_FILE = stableProxyFile
process.env.LAST_PROXY_REFRESH_FILE = refreshFile
process.env.PROXY_REFRESH_INTERVAL = '3600'
const fbCookies = join(work, 'fb-cookies.txt')
writeFileSync(fbCookies, '#HttpOnly_.facebook.com\tTRUE\t/\tTRUE\t0\tc_user\t123\n.facebook.com\tTRUE\t/\tTRUE\t0\txs\tabc\n')
process.env.FACEBOOK_COOKIES_FILE = fbCookies
process.env.TELEGRAM_BOT_TOKEN = '123:test'
process.env.TELEGRAM_ALLOWED_CHATS = '1'

const bot = await import('./bot.mjs')

test.after(() => rmSync(work, { recursive: true, force: true }))

test('detectPlatform mengenali YouTube, TikTok, Instagram, Facebook dan menolak host lain', () => {
  assert.equal(bot.detectPlatform('https://youtu.be/abc')?.platform, 'YouTube')
  assert.equal(bot.detectPlatform('https://www.youtube.com/watch?v=abc')?.platform, 'YouTube')
  assert.equal(bot.detectPlatform('https://vt.tiktok.com/xyz/')?.platform, 'TikTok')
  assert.equal(bot.detectPlatform('https://www.instagram.com/reel/abc/')?.platform, 'Instagram')
  assert.equal(bot.detectPlatform('https://www.facebook.com/watch/?v=123')?.platform, 'Facebook')
  assert.equal(bot.detectPlatform('https://fb.watch/abc/')?.platform, 'Facebook')
  assert.equal(bot.detectPlatform('https://m.facebook.com/reel/123')?.platform, 'Facebook')
  assert.equal(bot.detectPlatform('https://example.com/video'), null)
  assert.equal(bot.detectPlatform('http://youtu.be/abc')?.platform, 'YouTube')
})

test('extractLink mengambil link dari teks', () => {
  const link = bot.extractLink('cek ini https://www.youtube.com/watch?v=Ws_R9j2wfig.')
  assert.equal(link?.platform, 'YouTube')
  assert.equal(bot.extractLink('tidak ada link'), null)
})

test('friendlyError memetakan error penting ke pesan ramah', () => {
  assert.match(bot.friendlyError('ERROR: Sign in to confirm you are not a bot'), /memblokir server ini/)
  assert.match(bot.friendlyError('ENOSPC: no space left on device'), /Ruang disk server sedang penuh/)
  assert.match(bot.friendlyError('TIMEOUT: proses terlalu lama'), /terlalu lama/)
  assert.match(bot.friendlyError('DISK_FULL'), /hampir penuh/)
  assert.match(bot.friendlyError('Requested format is not available'), /Format tidak tersedia/)
  assert.match(bot.friendlyError('something odd'), /Download gagal/)
})

test('rememberJob mempertahankan errorMsgId, setErrorMsg mengisi dan mengosongkan', () => {
  for (const key of Object.keys(bot.lastJobs)) delete bot.lastJobs[key]
  bot.rememberJob('42', { url: 'https://youtu.be/a', platform: 'YouTube', kind: 'video', quality: '720', fps: 60, title: 'A' })
  bot.setErrorMsg('42', 252)
  assert.equal(bot.lastJobs['42'].errorMsgId, 252)
  // Job diulang: errorMsgId lama tidak boleh hilang.
  bot.rememberJob('42', { url: 'https://youtu.be/a', platform: 'YouTube', kind: 'video', quality: '720', fps: 60, title: 'A' })
  assert.equal(bot.lastJobs['42'].errorMsgId, 252)
  bot.setErrorMsg('42', null)
  assert.equal(bot.lastJobs['42'].errorMsgId, null)
  const saved = JSON.parse(readFileSync(join(runDir, 'bot-last-jobs.json'), 'utf8'))
  assert.equal(saved['42'].errorMsgId, null)
})

test('pruneLastJobs menghapus job lebih tua dari 7 hari', () => {
  for (const key of Object.keys(bot.lastJobs)) delete bot.lastJobs[key]
  const now = Date.now()
  bot.lastJobs['1'] = { url: 'https://youtu.be/a', at: now - 8 * 24 * 3600 * 1000 }
  bot.lastJobs['2'] = { url: 'https://youtu.be/b', at: now - 1000 }
  assert.equal(bot.pruneLastJobs(now), true)
  assert.equal(bot.lastJobs['1'], undefined)
  assert.ok(bot.lastJobs['2'])
})

test('pickYtProxies memilih proksi aktif dan markYtProxy mengatur cooldown/urutan', () => {
  bot.resetYtProxyCooldown()
  assert.deepEqual(bot.loadYtProxies(), ['http://10.0.0.1:8080', 'http://10.0.0.2:8080', 'http://10.0.0.3:8080'])
  const picked = bot.pickYtProxies()
  assert.equal(picked.length, 3)
  bot.markYtProxy('http://10.0.0.2:8080', true)
  assert.equal(bot.loadYtProxies()[0], 'http://10.0.0.2:8080')
  bot.markYtProxy('http://10.0.0.1:8080', false)
  const afterCooldown = bot.pickYtProxies()
  assert.ok(!afterCooldown.includes('http://10.0.0.1:8080'))
  bot.markYtProxy('http://10.0.0.1:8080', true)
  assert.equal(bot.loadYtProxies()[0], 'http://10.0.0.1:8080')
})

test('pruneBotTemp hanya menghapus folder lama dan mempertahankan folder baru', () => {
  const oldDir = join(tmpRoot, 'old')
  const newDir = join(tmpRoot, 'new')
  mkdirSync(oldDir, { recursive: true })
  mkdirSync(newDir, { recursive: true })
  writeFileSync(join(oldDir, 'f.txt'), 'x')
  writeFileSync(join(newDir, 'f.txt'), 'x')
  const oldTime = new Date(Date.now() - 5 * 3600 * 1000)
  utimesSync(oldDir, oldTime, oldTime)
  const removed = bot.pruneBotTemp()
  assert.equal(removed, 1)
  assert.equal(existsSync(oldDir), false)
  assert.equal(existsSync(newDir), true)
})

test('maskProxy menyamarkan kredensial proxy', () => {
  assert.equal(bot.maskProxy('http://user:secret@1.2.3.4:8080'), 'http://***@1.2.3.4:8080')
  assert.equal(bot.maskProxy('socks5://a:b@host:1080'), 'socks5://***@host:1080')
  assert.equal(bot.maskProxy('tanpa-url'), 'tanpa-url')
})

test('proksi stabil diprioritaskan dan tidak menampilkan kredensial di status', async () => {
  writeFileSync(stableProxyFile, '# stabil\nhttp://user:rahasia@10.9.9.9:8080\n')
  const now = new Date(Date.now() + 5000)
  utimesSync(stableProxyFile, now, now)
  await new Promise((resolve) => setTimeout(resolve, 20))
  bot.resetYtProxyCooldown()
  const all = bot.loadYtProxies()
  assert.equal(all[0], 'http://user:rahasia@10.9.9.9:8080')
  assert.equal(all.length, 4)
  assert.ok(bot.pickYtProxies().includes('http://user:rahasia@10.9.9.9:8080'))
  const lines = bot.youtubeProxyStatus().join('\n')
  assert.match(lines, /Proksi stabil: terpasang \(10\.9\.9\.9:8080\)/)
  assert.doesNotMatch(lines, /rahasia|user:/)
})

test('label pilihan resolusi/audio dan status proksi', () => {
  assert.equal(bot.videoChoiceLabel('720', { '720': 1.34 }), '720p · ±1.3 MB')
  assert.equal(bot.videoChoiceLabel('720', null), '720p')
  assert.equal(bot.audioChoiceLabel('128', 60), '128 kbps · ±0.92 MB')
  assert.equal(bot.sizesEst({ sizes: { '720': 1.34 } }, '720'), '\nPerkiraan ukuran: ±1.3 MB')
  const lines = bot.youtubeProxyStatus().join('\n')
  assert.match(lines, /Proksi YouTube: \d+ aktif, 0 cooldown/)
  assert.match(lines, /refresh berikutnya: ± 50 menit lagi/)
  assert.doesNotMatch(lines, /Tidak ada proksi/)
})

test('extractLinks mengambil beberapa link unik dan membatasi maksimal', () => {
  const text = 'https://youtu.be/a https://www.facebook.com/watch/?v=1 https://youtu.be/a lagi https://vt.tiktok.com/z/'
  const links = bot.extractLinks(text)
  assert.equal(links.length, 3)
  assert.deepEqual(links.map((item) => item.platform), ['YouTube', 'Facebook', 'TikTok'])
  const many = Array.from({ length: 8 }, (_, i) => `https://youtu.be/video${i}`).join(' ')
  assert.equal(bot.extractLinks(many).length, 5)
  assert.equal(bot.extractLinks('tanpa link').length, 0)
})

test('allowChatDownload membatasi unduhan per jam per chat', () => {
  assert.match(bot.friendlyError('RATE_LIMIT_CHAT'), /Batas unduhan per jam/)
  for (let i = 0; i < 10; i += 1) assert.equal(bot.allowChatDownload('rate-chat', 1_000_000 + i), true)
  assert.equal(bot.allowChatDownload('rate-chat', 1_000_020), false)
  assert.equal(bot.allowChatDownload('chat-lain', 1_000_020), true)
  assert.equal(bot.allowChatDownload('rate-chat', 1_000_000 + 3600 * 1000 + 1), true)
})

test('status Facebook cookies dan riwayat cek kesehatan terbaca', () => {
  assert.match(bot.facebookCookieStatus(), /terpasang/)
  const now = 10_000_000
  writeFileSync(join(runDir, 'health-history.json'), JSON.stringify([
    { at: now - 3600 * 1000, key: 'facebook', ok: true, ms: 1500 },
    { at: now - 60000, key: 'facebook', ok: false, ms: 900 },
    { at: now - 30000, key: 'youtube', ok: true, ms: 4200 },
  ]))
  const lines = bot.healthStatusLines(now).join('\n')
  assert.ok(lines.includes('❌ Facebook: gagal 1 mnt lalu (0.9 dtk) · 24 jam: 50% (1/2)'), lines)
  assert.ok(lines.includes('✅ YouTube: OK 1 mnt lalu (4.2 dtk)'), lines)
})

test('friendlyError menjelaskan YouTube yang memblokir server', () => {
  assert.match(bot.friendlyError('ERROR: Sign in to confirm you are not a bot'), /memblokir server ini/)
  assert.match(bot.friendlyError('Sign in to confirm you\u2019re not a bot'), /memblokir server ini/)
})

test('antrean yang dibatalkan hanya dikenali sekali', () => {
  bot.cancelQueuedMessage(9001)
  assert.equal(bot.takeCancelledMessage(9001), true)
  assert.equal(bot.takeCancelledMessage(9001), false)
})

test('pickFpsList otomatis 30fps atau satu FPS, dan menampilkan pilihan bila ada beberapa FPS', () => {
  assert.deepEqual(bot.pickFpsList({ fpsByRes: { 360: [30] } }, '360'), [30])
  assert.deepEqual(bot.pickFpsList({ fpsByRes: { 1080: [60] } }, '1080'), [60])
  assert.deepEqual(bot.pickFpsList({ fpsByRes: { 1080: [30, 60] } }, '1080'), [60, 30])
  // Resolusi tanpa entri memakai daftar FPS umum, bukan default 30.
  assert.deepEqual(bot.pickFpsList({ fpsByRes: { 360: [30] }, fpsList: [30, 60] }, '1080'), [60, 30])
  // Info gagal: fallback menawarkan 60/30 agar 60fps tidak terpaksa jadi 30fps.
  assert.deepEqual(bot.pickFpsList({ fpsByRes: null, fpsList: [60, 30] }, '1080'), [60, 30])
  assert.deepEqual(bot.pickFpsList({}, '720'), [30])
})

test('fetchMediaInfo mengulang setelah PROVIDER_TIMEOUT dan memakai fpsByRes hasil latar', async () => {
  const originalFetch = globalThis.fetch
  let calls = 0
  globalThis.fetch = async () => {
    calls += 1
    if (calls === 1) {
      return new Response(JSON.stringify({ code: 'PROVIDER_TIMEOUT', error: 'Platform terlalu lama merespons.' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    return new Response(JSON.stringify({
      resolutions: ['360', '720', '1080'],
      fps: [30, 60],
      fpsByRes: { 360: [30], 720: [60], 1080: [60] },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
  try {
    const info = await bot.fetchMediaInfo('https://youtu.be/sv4MbfCpSNk', { retryDelaysMs: [0] })
    assert.equal(calls, 2)
    assert.deepEqual(info.fpsByRes['1080'], [60])
    assert.deepEqual(bot.pickFpsList(info, '1080'), [60])
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('peringatan ukuran >48 MB sebelum unduh dan tawaran resolusi yang muat', () => {
  const item = {
    resolutions: ['360', '480', '720', '1080'],
    sizes: { '360': 13.3, '480': 21.9, '720': 56.9, '1080': 95.3 },
    sizesByFps: { '360': { '30': 13.3 }, '480': { '30': 21.9 }, '720': { '60': 56.9 }, '1080': { '60': 95.3 } },
  }
  assert.equal(bot.estimateSizeMb(item, '720', 60), 56.9)
  assert.equal(bot.fitsTelegram(56.9), false)
  assert.equal(bot.fitsTelegram(21.9), true)
  assert.equal(bot.resolutionFits(item, '720'), false)
  assert.equal(bot.resolutionFits(item, '480'), true)
  assert.equal(bot.resolutionChoiceLabel(item, '720'), '720p · ±56.9 MB ⚠️')
  assert.equal(bot.resolutionChoiceLabel(item, '480'), '480p · ±21.9 MB')
  const payload = bot.overLimitPayload(item, 'tok', '720', 60)
  assert.match(payload.text, /melebihi batas unggah bot \(48 MB\)/)
  const data = payload.reply_markup.inline_keyboard.flat().map((b) => b.callback_data)
  assert.ok(data.includes('kdl|res|tok|360'))
  assert.ok(data.includes('kdl|res|tok|480'))
  assert.ok(!data.includes('kdl|res|tok|720'))
  // Resolusi campuran: 30fps muat, 60fps tidak.
  const mixed = { resolutions: ['720'], sizes: { '720': 56.9 }, sizesByFps: { '720': { '30': 28.4, '60': 56.9 } } }
  assert.equal(bot.resolutionFits(mixed, '720'), true)
  assert.equal(bot.resolutionChoiceLabel(mixed, '720'), '720p · ±28.4 MB')
  assert.match(bot.sizesEst(mixed, '720', 60), /melebihi batas/)
  assert.equal(bot.sizesEst(mixed, '720', 30), '\nPerkiraan ukuran: ±28.4 MB')
  // Tidak ada resolusi muat: tawarkan Audio MP3.
  const none = { resolutions: ['1080'], sizes: { '1080': 95.3 } }
  const noFit = bot.overLimitPayload(none, 'tok', '1080', 60)
  assert.match(noFit.text, /Tidak ada resolusi video yang muat/)
  assert.deepEqual(noFit.reply_markup.inline_keyboard[0][0], { text: '🎵 Pilih Audio MP3', callback_data: 'kdl|audio|tok|128' })
})
