// Tes unit parser FPS MP4 dan probe HTTP Range server KinoSave (tanpa jaringan luar).
// Jalankan: node --test deploy/ytdlp/server.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const work = mkdtempSync(join(tmpdir(), 'kinosave-server-test-'))
const cookieFile = join(work, 'cookies.txt')
writeFileSync(cookieFile, [
  '# Netscape HTTP Cookie File',
  '#HttpOnly_.tiktok.com\tTRUE\t/\tTRUE\t0\tsessionid\tabc123',
  '.tiktok.com\tTRUE\t/\tTRUE\t0\tmsToken\txyz',
  '.instagram.com\tTRUE\t/\tTRUE\t0\tsessionid\tig456',
  '.other.com\tTRUE\t/\tTRUE\t0\tsessionid\tother',
  '',
].join('\n'))
process.env.COOKIES_FILE = cookieFile
delete process.env.INSTAGRAM_COOKIES_FILE
delete process.env.TIKTOK_COOKIES_FILE
delete process.env.FACEBOOK_COOKIES_FILE
delete process.env.YOUTUBE_COOKIES_FILE
process.env.LOG_FILE = ''

const srv = await import('./server.mjs')

test.after(() => rmSync(work, { recursive: true, force: true }))

// --- Pembuat box MP4 sintetis ---
const u32 = (value) => {
  const b = Buffer.alloc(4)
  b.writeUInt32BE(value >>> 0)
  return b
}
const box = (type, ...parts) => {
  const body = Buffer.concat(parts)
  return Buffer.concat([u32(body.length + 8), Buffer.from(type, 'latin1'), body])
}
const fullBox = (type, version, flags, ...parts) => box(type, Buffer.from([version, (flags >> 16) & 0xff, (flags >> 8) & 0xff, flags & 0xff]), ...parts)

function videoTrack({ trackId = 1, timescale = 30000, handler = 'vide', stts = null } = {}) {
  const tkhd = fullBox('tkhd', 0, 3, u32(0), u32(0), u32(trackId), u32(0), u32(0), Buffer.alloc(8))
  const mdhd = fullBox('mdhd', 0, 0, u32(0), u32(0), u32(timescale), u32(0), Buffer.alloc(4))
  const hdlr = fullBox('hdlr', 0, 0, u32(0), Buffer.from(handler, 'latin1'), Buffer.alloc(12))
  const mdiaParts = [mdhd, hdlr]
  if (stts) {
    const entries = Buffer.concat(stts.map(([count, delta]) => Buffer.concat([u32(count), u32(delta)])))
    const sttsBox = fullBox('stts', 0, 0, u32(stts.length), entries)
    mdiaParts.push(box('minf', box('stbl', sttsBox)))
  }
  return box('trak', tkhd, box('mdia', ...mdiaParts))
}

function buildMp4({ tracks, fragmented = false, trexDuration = 0 } = {}) {
  const ftyp = box('ftyp', Buffer.from('isom', 'latin1'), u32(512), Buffer.from('isomiso2', 'latin1'))
  const moovParts = tracks
  if (fragmented) {
    moovParts.push(box('mvex', fullBox('trex', 0, 0, u32(1), u32(1), u32(trexDuration), u32(0), u32(0))))
  }
  return Buffer.concat([ftyp, box('moov', ...moovParts)])
}

function buildMoof({ trackId = 1, durations = [], defaultDuration = 0, timescale = 0 } = {}) {
  const tfFlags = 0x2 | (durations.length ? 0 : 0x8)
  const tfhd = fullBox('tfhd', 0, tfFlags, u32(trackId), u32(1), ...(durations.length ? [] : [u32(defaultDuration)]))
  let trun
  if (durations.length) {
    const samples = Buffer.concat(durations.map((d) => u32(d)))
    trun = fullBox('trun', 0, 0x100, u32(durations.length), samples)
  } else {
    trun = fullBox('trun', 0, 0, u32(4))
  }
  void timescale
  return box('moof', box('traf', tfhd, trun))
}

// --- Parser FPS MP4 ---

test('parseMp4Fps membaca fps dari stts MP4 biasa', () => {
  // 15 sampel @ 1000 tick, timescale 30000 -> 30 fps.
  const file = buildMp4({ tracks: [videoTrack({ timescale: 30000, stts: [[15, 1000]] })] })
  assert.equal(Math.round(srv.parseMp4Fps(file)), 30)
})

test('parseMp4Fps membaca fps 15 seperti reel Instagram', () => {
  // 30 sampel @ 2000 tick, timescale 30000 -> 15 fps.
  const file = buildMp4({ tracks: [videoTrack({ timescale: 30000, stts: [[30, 2000]] })] })
  assert.equal(Math.round(srv.parseMp4Fps(file)), 15)
})

test('parseMp4Fps melewati track audio dan memakai track video', () => {
  const audio = videoTrack({ trackId: 1, timescale: 44100, handler: 'soun', stts: [[100, 1024]] })
  const video = videoTrack({ trackId: 2, timescale: 30000, stts: [[60, 500]] })
  const file = buildMp4({ tracks: [audio, video] })
  assert.equal(Math.round(srv.parseMp4Fps(file)), 60)
})

test('parseMp4Fps membaca fps dari trun fragmented/DASH', () => {
  const init = buildMp4({ tracks: [videoTrack({ trackId: 1, timescale: 15000 })], fragmented: true })
  const moof = buildMoof({ trackId: 1, durations: [1000, 1000, 1000, 1000] })
  const file = Buffer.concat([init, moof])
  assert.equal(Math.round(srv.parseMp4Fps(file)), 15)
})

test('parseMp4Fps membaca fps dari default sample duration tfhd/trex', () => {
  const track = videoTrack({ trackId: 1, timescale: 30000 })
  const init = buildMp4({ tracks: [track], fragmented: true })
  // tfhd default duration 1000 -> 30 fps.
  assert.equal(Math.round(srv.parseMp4Fps(Buffer.concat([init, buildMoof({ trackId: 1, defaultDuration: 1000 })]))), 30)
  // Tanpa default duration di tfhd: pakai trex default duration (1500) -> 20 fps.
  const initTrex = buildMp4({ tracks: [videoTrack({ trackId: 1, timescale: 30000 })], fragmented: true, trexDuration: 1500 })
  assert.equal(Math.round(srv.parseMp4Fps(Buffer.concat([initTrex, buildMoof({ trackId: 1 })]))), 20)
})

test('parseMp4Fps mengembalikan null untuk data rusak atau tanpa moov', () => {
  assert.equal(srv.parseMp4Fps(Buffer.alloc(0)), null)
  assert.equal(srv.parseMp4Fps(Buffer.from('bukan mp4 sama sekali')), null)
  const noMoov = box('ftyp', Buffer.from('isom', 'latin1'), u32(512))
  assert.equal(srv.parseMp4Fps(noMoov), null)
  const onlyAudio = buildMp4({ tracks: [videoTrack({ handler: 'soun', timescale: 44100, stts: [[10, 1024]] })] })
  assert.equal(srv.parseMp4Fps(onlyAudio), null)
  // Box dengan ukuran melebihi buffer harus berhenti aman.
  const broken = Buffer.concat([u32(999999), Buffer.from('moov', 'latin1'), Buffer.alloc(10)])
  assert.equal(srv.parseMp4Fps(broken), null)
})

test('readMp4Boxes, mp4Child, mp4Children membaca struktur box', () => {
  const inner = box('mdia', box('hdlr', Buffer.alloc(12)))
  const moov = box('moov', inner, box('trak', Buffer.alloc(4)))
  const file = Buffer.concat([box('ftyp'), moov])
  const top = srv.readMp4Boxes(file, 0, file.length)
  assert.deepEqual(top.map((b) => b.type), ['ftyp', 'moov'])
  assert.equal(srv.mp4Child(file, top[1], 'mdia')?.type, 'mdia')
  assert.equal(srv.mp4Children(file, top[1], 'trak').length, 1)
})

// --- Parser FPS WebM, HLS, dan nilai FPS ---

const ebmlSize = (n) => {
  const b = Buffer.alloc(4)
  b[0] = 0x10 | ((n >>> 24) & 0x0f)
  b.writeUIntBE(n, 1, 3)
  return b
}
const ebmlEl = (idBytes, ...parts) => {
  const body = Buffer.concat(parts)
  return Buffer.concat([Buffer.from(idBytes), ebmlSize(body.length), body])
}
const ebmlUint = (value) => {
  const bytes = []
  let v = value
  do { bytes.unshift(v % 256); v = Math.floor(v / 256) } while (v > 0)
  return Buffer.from(bytes)
}
function buildWebmFps(fps = 30) {
  const durationNs = Math.round(1e9 / fps)
  const trackEntry = ebmlEl([0xae], ebmlEl([0x83], ebmlUint(1)), ebmlEl([0x23, 0xe3, 0x83], ebmlUint(durationNs)))
  const tracks = ebmlEl([0x16, 0x54, 0xae, 0x6b], trackEntry)
  const segment = ebmlEl([0x18, 0x53, 0x80, 0x67], tracks)
  const header = ebmlEl([0x1a, 0x45, 0xdf, 0xa3])
  return Buffer.concat([header, segment])
}

test('parseWebmFps membaca DefaultDuration track video', () => {
  assert.equal(Math.round(srv.parseWebmFps(buildWebmFps(30))), 30)
  assert.equal(Math.round(srv.parseWebmFps(buildWebmFps(50))), 50)
})

test('parseWebmFps mengembalikan null untuk data bukan WebM atau tanpa track video', () => {
  assert.equal(srv.parseWebmFps(Buffer.alloc(0)), null)
  assert.equal(srv.parseWebmFps(Buffer.from('bukan webm')), null)
  const audioTrack = ebmlEl([0xae], ebmlEl([0x83], ebmlUint(2)), ebmlEl([0x23, 0xe3, 0x83], ebmlUint(33333333)))
  const file = Buffer.concat([ebmlEl([0x1a, 0x45, 0xdf, 0xa3]), ebmlEl([0x18, 0x53, 0x80, 0x67], ebmlEl([0x16, 0x54, 0xae, 0x6b], audioTrack))])
  assert.equal(srv.parseWebmFps(file), null)
})

test('parseHlsFps membaca FRAME-RATE pada STREAM-INF', () => {
  const master = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,FRAME-RATE=30.000',
    '360/index.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1280x720,FRAME-RATE=60.000',
    '720/index.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=500000,RESOLUTION=426x240',
    '240/index.m3u8',
  ].join('\n')
  assert.equal(srv.parseHlsFps(master), 60)
  assert.equal(srv.parseHlsFps('#EXTM3U\n#EXTINF:10,\nseg.ts'), null)
  assert.equal(srv.parseHlsFps('bukan m3u8'), null)
})

test('parseFpsValue membaca angka, string, dan pecahan', () => {
  assert.equal(srv.parseFpsValue(30), 30)
  assert.equal(srv.parseFpsValue('60'), 60)
  assert.ok(Math.abs(srv.parseFpsValue('30000/1001') - 29.97) < 0.01)
  assert.equal(Math.round(srv.parseFpsValue('30000/1001')), 30)
  assert.equal(srv.parseFpsValue('0'), null)
  assert.equal(srv.parseFpsValue('abc'), null)
  assert.equal(srv.parseFpsValue(null), null)
})

// --- Header cookie ---

test('cookieHeaderFor memilih cookie sesuai domain dan mendukung #HttpOnly_', () => {
  const format = { cookies: 'fallback=1' }
  assert.equal(srv.cookieHeaderFor(format, 'tiktok', 'v16-webapp.tiktok.com'), 'sessionid=abc123; msToken=xyz')
  assert.equal(srv.cookieHeaderFor(format, 'instagram', 'www.instagram.com'), 'sessionid=ig456')
  assert.equal(srv.cookieHeaderFor({}, 'tiktok', 'unknown.example.com'), '')
  assert.equal(srv.cookieHeaderFor({}, 'instagram', 'notinstagram.com'), '')
})

// --- HTTP Range ---

async function withFileServer(file, { ignoreRange = false } = {}, fn) {
  const requests = []
  const server = createServer((req, res) => {
    const range = req.headers.range
    requests.push({ url: req.url, range, cookie: req.headers.cookie })
    if (ignoreRange || !range) {
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': file.length })
      res.end(file)
      return
    }
    const match = /^bytes=(\d+)-(\d*)$/.exec(range)
    if (!match) {
      res.writeHead(416)
      res.end()
      return
    }
    const start = Number(match[1])
    const end = match[2] === '' ? file.length - 1 : Math.min(Number(match[2]), file.length - 1)
    if (start > end || start >= file.length) {
      res.writeHead(416, { 'Content-Range': `bytes */${file.length}` })
      res.end()
      return
    }
    const chunk = file.subarray(start, end + 1)
    res.writeHead(206, {
      'Content-Type': 'video/mp4',
      'Content-Length': chunk.length,
      'Content-Range': `bytes ${start}-${end}/${file.length}`,
    })
    res.end(chunk)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    return await fn({ base: `http://127.0.0.1:${port}`, requests })
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

test('fetchMp4Range mengambil sebagian file dan membaca total dari Content-Range', async () => {
  const file = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256))
  await withFileServer(file, {}, async ({ base, requests }) => {
    const result = await srv.fetchMp4Range(`${base}/v.mp4`, {}, 10, 19)
    assert.equal(result.total, 1000)
    assert.deepEqual([...result.buf], [...file.subarray(10, 20)])
    assert.equal(requests[0].range, 'bytes=10-19')
    assert.equal(await srv.fetchMp4Range(`${base}/v.mp4`, {}, 2000, 3000), null)
  })
})

test('fetchMp4Range mengembalikan null bila server mengabaikan Range', async () => {
  const file = Buffer.alloc(500)
  await withFileServer(file, { ignoreRange: true }, async ({ base }) => {
    assert.equal(await srv.fetchMp4Range(`${base}/v.mp4`, {}, 0, 99), null)
  })
})

test('probeFormatFps membaca fps dari moov di 256 KB pertama', async () => {
  const head = buildMp4({ tracks: [videoTrack({ timescale: 30000, stts: [[15, 1000]] })] })
  const file = Buffer.concat([head, box('mdat', Buffer.alloc(300000))])
  await withFileServer(file, {}, async ({ base }) => {
    const fps = await srv.probeFormatFps({ url: `${base}/video.mp4`, protocol: 'https' }, 'tiktok')
    assert.equal(Math.round(fps), 30)
  })
})

test('probeFormatFps mencari moov di belakang mdat besar lewat Range', async () => {
  const ftyp = box('ftyp', Buffer.from('isom', 'latin1'), u32(512))
  const mdat = box('mdat', Buffer.alloc(300000))
  const moov = box('moov', videoTrack({ timescale: 30000, stts: [[30, 2000]] }))
  const file = Buffer.concat([ftyp, mdat, moov])
  await withFileServer(file, {}, async ({ base, requests }) => {
    const fps = await srv.probeFormatFps({ url: `${base}/video.mp4` }, 'instagram')
    assert.equal(Math.round(fps), 15)
    // Permintaan pertama harus dibatasi 256 KB pertama.
    assert.equal(requests[0].range, 'bytes=0-262143')
    assert.ok(requests.length >= 2)
  })
})

test('probeFormatFps menolak URL non-http, bukan MP4, dan server tanpa Range', async () => {
  srv.clearFpsProbeCache()
  assert.equal(await srv.probeFormatFps({ url: 'file:///etc/passwd' }, 'tiktok'), null)
  assert.equal(await srv.probeFormatFps({ url: 'https://example.com/v.mp4', protocol: 'rtmp' }, 'tiktok'), null)
  const junk = Buffer.from('x'.repeat(1000))
  await withFileServer(junk, {}, async ({ base }) => {
    assert.equal(await srv.probeFormatFps({ url: `${base}/video.mp4` }, 'tiktok'), null)
  })
  const file = buildMp4({ tracks: [videoTrack({ stts: [[15, 1000]] })] })
  await withFileServer(file, { ignoreRange: true }, async ({ base }) => {
    assert.equal(await srv.probeFormatFps({ url: `${base}/video.mp4` }, 'tiktok'), null)
  })
})

test('probeFormatFps membaca fps WebM lewat HTTP Range', async () => {
  srv.clearFpsProbeCache()
  const webm = Buffer.concat([buildWebmFps(30), Buffer.alloc(300000)])
  await withFileServer(webm, {}, async ({ base }) => {
    const fps = await srv.probeFormatFps({ url: `${base}/video.webm`, protocol: 'https', format_id: 'webm' }, 'tiktok')
    assert.equal(Math.round(fps), 30)
  })
})

test('probeFormatFps membaca fps HLS dari master playlist', async () => {
  srv.clearFpsProbeCache()
  const master = Buffer.from('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000,FRAME-RATE=30.000\nlow.m3u8\n')
  await withFileServer(master, {}, async ({ base }) => {
    const fps = await srv.probeFormatFps({ url: `${base}/master.m3u8`, protocol: 'm3u8_native', format_id: 'hls' }, 'instagram')
    assert.equal(Math.round(fps), 30)
  })
})

test('FPS_ALLOWED_VALUES memuat 15 dan 30 serta 60', () => {
  assert.ok(srv.FPS_ALLOWED_VALUES.includes(15))
  assert.ok(srv.FPS_ALLOWED_VALUES.includes(30))
  assert.ok(srv.FPS_ALLOWED_VALUES.includes(60))
})

test('classifyError memetakan YOUTUBE_BLOCKED ke pesan jelas', () => {
  const blocked = srv.classifyError('YOUTUBE_BLOCKED')
  assert.equal(blocked.code, 'YOUTUBE_BLOCKED')
  assert.match(blocked.error, /memblokir server ini/)
})

test('probeFormatFps memakai cache sehingga HTTP Range tidak diulang', async () => {
  srv.clearFpsProbeCache()
  const head = buildMp4({ tracks: [videoTrack({ timescale: 30000, stts: [[15, 1000]] })] })
  const file = Buffer.concat([head, box('mdat', Buffer.alloc(300000))])
  await withFileServer(file, {}, async ({ base, requests }) => {
    const format = { url: `${base}/video.mp4?token=a`, format_id: 'v1', protocol: 'https' }
    assert.equal(Math.round(await srv.probeFormatFps(format, 'tiktok')), 30)
    const afterFirst = requests.length
    assert.equal(Math.round(await srv.probeFormatFps({ ...format, url: `${base}/video.mp4?token=b` }, 'tiktok')), 30)
    assert.equal(requests.length, afterFirst)
  })
})
