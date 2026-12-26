// Downloader, stiker & game — Script by FX LARAVEL
import { downloadMediaMessage } from 'baileys'
import webpmux from 'node-webpmux'
import { brat } from './brat.js'
import { execFile } from 'child_process'
import { promisify } from 'util'
import fs from 'fs'
import os from 'os'
import path from 'path'

const exec = promisify(execFile)
const logger = (await import('pino')).default({ level: 'silent' })
const games = new Map()
let downloads = 0

const rand = a => a[Math.floor(Math.random() * a.length)]
const int = (a, b) => a + Math.floor(Math.random() * (b - a + 1))
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'fx-'))
const clear = dir => fs.rmSync(dir, { recursive: true, force: true })

const SITES = {
  tiktok: ['tiktok.com'], tt: ['tiktok.com'], ig: ['instagram.com'],
  ytmp4: ['youtube.com', 'youtu.be'], ytmp3: ['youtube.com', 'youtu.be']
}

async function download({ cmd, arg, m, reply, send }) {
  let url
  try { url = new URL(arg.trim()) } catch {}
  const valid = url?.protocol === 'https:' && SITES[cmd].some(d => url.hostname === d || url.hostname.endsWith('.' + d))
  if (!valid) return reply(m, `Contoh: $${cmd} https://${SITES[cmd][0]}/...`)
  if (downloads >= 2) return reply(m, 'Antrean penuh, coba sebentar lagi.')
  downloads++
  const dir = tmp()
  try {
    await reply(m, '⏳ Mengunduh...')
    const args = ['--no-playlist', '--max-filesize', '60M', '--js-runtimes', 'node', '-o', path.join(dir, 'media.%(ext)s')]
    if (cmd === 'ytmp3') args.push('-x', '--audio-format', 'mp3')
    else args.push('-S', 'vcodec:h264,res:480,acodec:aac', '--merge-output-format', 'mp4', '--remux-video', 'mp4')
    const cookies = path.join(process.env.DATA_DIR || './data', 'cookies.txt')
    if (fs.existsSync(cookies)) {
      fs.copyFileSync(cookies, path.join(dir, 'c.txt'))
      args.push('--cookies', path.join(dir, 'c.txt'))
    }
    await exec('yt-dlp', [...args, '--', url.href], { timeout: 180000, maxBuffer: 10 * 1024 * 1024 })
    const name = fs.readdirSync(dir).find(f => f === (cmd === 'ytmp3' ? 'media.mp3' : 'media.mp4'))
    if (!name) throw new Error('File tidak ada (mungkin foto, atau lebih dari 60 MB)')
    const file = { url: path.join(dir, name) }
    await send(m.key.remoteJid, cmd === 'ytmp3'
      ? { audio: file, mimetype: 'audio/mpeg' }
      : { video: file, caption: '✅ Script by FX LARAVEL' }, { quoted: m })
  } catch (e) {
    console.error(e.stderr || e.message)
    const why = (e.stderr || e.message).split('\n').filter(Boolean).pop().slice(0, 200)
    await reply(m, '❌ Gagal mengunduh: ' + why)
  } finally { downloads--; clear(dir) }
}

// Ambil media dari pesan sendiri atau pesan yang di-reply
function mediaOf({ m, content, quoted, ctx }) {
  for (const type of ['imageMessage', 'videoMessage', 'stickerMessage']) {
    if (content[type]) return { type, node: content[type], msg: m }
    if (quoted?.[type]) return { type, node: quoted[type], msg: {
      key: { remoteJid: m.key.remoteJid, id: ctx.stanzaId, participant: ctx.participant }, message: quoted } }
  }
}

async function sticker(c) {
  const { cmd, m, reply, send, sock } = c
  const media = mediaOf(c)
  const wantImage = cmd === 'toimg'
  if (!media || (media.type === 'stickerMessage') !== wantImage)
    return reply(m, wantImage ? 'Reply stiker dengan $toimg' : 'Kirim/reply foto atau video dengan $s')
  if (Number(media.node.fileLength) > 15 * 1024 * 1024) return reply(m, 'Maksimal 15 MB.')
  if (wantImage && media.node.isAnimated) return reply(m, 'Stiker bergerak belum didukung.')
  const dir = tmp()
  try {
    const input = path.join(dir, 'in')
    const output = path.join(dir, wantImage ? 'out.png' : 'out.webp')
    fs.writeFileSync(input, await downloadMediaMessage(media.msg, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage }))
    const video = media.type === 'videoMessage'
    const fit = 'scale=512:512:force_original_aspect_ratio=decrease,format=rgba,pad=512:512:-1:-1:color=0x00000000'
    const args = wantImage ? ['-frames:v', '1'] : video
      ? ['-t', '6', '-vf', 'fps=10,' + fit, '-c:v', 'libwebp', '-q:v', '35', '-loop', '0', '-an']
      : ['-vf', fit, '-c:v', 'libwebp', '-q:v', '70', '-frames:v', '1']
    await exec('ffmpeg', ['-y', '-i', input, ...args, output], { timeout: 60000 })
    // stiker bergerak yang terlalu besar sering gagal tampil, jadi diperkecil bertahap
    for (const [fps, q] of [[8, 25], [7, 15], [5, 8]]) {
      if (!video || fs.statSync(output).size <= 1000000) break
      await exec('ffmpeg', ['-y', '-i', input, '-t', '6', '-vf', `fps=${fps},` + fit, '-c:v', 'libwebp', '-q:v', String(q), '-loop', '0', '-an', output], { timeout: 60000 })
    }
    if (wantImage) return await send(m.key.remoteJid, { image: fs.readFileSync(output) }, { quoted: m })

    await sendSticker(c, fs.readFileSync(output))
  } finally { clear(dir) }
}

async function sendSticker({ m, send }, buffer) {
    const img = new webpmux.Image()
    await img.load(buffer)
    const json = Buffer.from(JSON.stringify({ 'sticker-pack-id': 'fx-laravel', 'sticker-pack-name': 'FX LARAVEL', 'sticker-pack-publisher': 'Script by FX LARAVEL' }))
    const head = Buffer.from([0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 1, 0, 0x41, 0x57, 7, 0, 0, 0, 0, 0, 0x16, 0, 0, 0])
    head.writeUInt32LE(json.length, 14)
    img.exif = Buffer.concat([head, json])
    await send(m.key.remoteJid, { sticker: await img.save(null) }, { quoted: m })
}

// Video bulat bersuara (stiker WhatsApp tidak bisa bersuara)
async function ptv(c) {
  const { m, reply, send, sock } = c
  const media = mediaOf(c)
  if (media?.type !== 'videoMessage') return reply(m, 'Kirim/reply video dengan $ptv')
  if (Number(media.node.fileLength) > 30 * 1024 * 1024) return reply(m, 'Maksimal 30 MB.')
  const dir = tmp()
  try {
    const input = path.join(dir, 'in'), output = path.join(dir, 'out.mp4')
    fs.writeFileSync(input, await downloadMediaMessage(media.msg, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage }))
    await exec('ffmpeg', ['-y', '-i', input, '-t', '60', '-vf', 'crop=min(iw\\,ih):min(iw\\,ih),scale=480:480,format=yuv420p',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', '-c:a', 'aac', '-movflags', '+faststart', output], { timeout: 120000 })
    await send(m.key.remoteJid, { video: fs.readFileSync(output), ptv: true }, { quoted: m })
  } finally { clear(dir) }
}

const WORDS = [['komputer', 'Alat untuk mengetik dan mengolah data'], ['pelangi', 'Muncul setelah hujan'],
  ['jerapah', 'Hewan berleher panjang'], ['sepeda', 'Kendaraan roda dua tanpa mesin'], ['durian', 'Buah berduri'],
  ['perpustakaan', 'Tempat meminjam buku'], ['kulkas', 'Membuat makanan tetap dingin'], ['gunung', 'Tinggi dan sering didaki']]
const TRUTH = ['Apa hal paling memalukan yang pernah kamu alami?', 'Siapa yang terakhir kamu stalk?', 'Kebohongan kecil apa yang sering kamu ucapkan?', 'Apa ketakutan terbesarmu?']
const DARE = ['Kirim voice note nyanyi 10 detik.', 'Puji orang di atasmu.', 'Ganti bio WA jadi "Aku fans FX LARAVEL" 10 menit.', 'Kirim emoji favoritmu 5x.']

function game({ cmd, arg, m, reply }) {
  const chat = m.key.remoteJid
  const start = (answer, question) => {
    games.set(chat, { answer: String(answer), until: Date.now() + 120000 })
    return reply(m, `${question}\n\nJawab: *$jawab jawabanmu* (2 menit)`)
  }
  switch (cmd) {
    case 'tebakangka': return start(int(1, 20), '🔢 Tebak angka 1 - 20')
    case 'math': { const a = int(2, 50), b = int(2, 12); return start(a * b, `🧮 Berapa ${a} × ${b}?`) }
    case 'tebakkata': {
      const [word, hint] = rand(WORDS)
      return start(word, `🧩 ${hint}\nHuruf awal *${word[0].toUpperCase()}*, ${word.length} huruf`)
    }
    case 'jawab': case 'nyerah': {
      const g = games.get(chat)
      if (!g || Date.now() > g.until) { games.delete(chat); return reply(m, 'Tidak ada game aktif.') }
      if (cmd === 'jawab' && arg.trim().toLowerCase() !== g.answer) return reply(m, '❌ Salah, coba lagi.')
      games.delete(chat)
      return reply(m, cmd === 'jawab' ? '🎉 Benar!' : `Jawabannya: *${g.answer}*`)
    }
    case 'suit': {
      const list = ['batu', 'gunting', 'kertas']
      const you = list.indexOf(arg.trim().toLowerCase())
      if (you < 0) return reply(m, 'Contoh: $suit batu')
      const bot = int(0, 2)
      return reply(m, `Kamu: ${list[you]}\nBot: ${list[bot]}\n\n${['🤝 Seri', '🎉 Kamu menang', '😎 Bot menang'][(you - bot + 3) % 3 === 0 ? 0 : (bot - you + 3) % 3 === 1 ? 1 : 2]}`)
    }
    case 'dadu': return reply(m, '🎲 ' + int(1, 6))
    case 'koin': return reply(m, '🪙 ' + rand(['Angka', 'Gambar']))
    case 'truth': return reply(m, '🗣️ ' + rand(TRUTH))
    case 'dare': return reply(m, '🔥 ' + rand(DARE))
  }
}

export default function fitur(c) {
  if (c.cmd in SITES) return download(c)
  if (['s', 'sticker', 'stiker', 'toimg'].includes(c.cmd)) return sticker(c)
  if (c.cmd === 'brat' || c.cmd === 'bratvideo') {
    const text = c.arg || c.quoted?.conversation || c.quoted?.extendedTextMessage?.text
    if (!text) return c.reply(c.m, `Contoh: $${c.cmd} halo semuanya`)
    return brat(text, c.cmd === 'bratvideo').then(b => sendSticker(c, b))
  }
  if (c.cmd === 'ptv') return ptv(c)
  return game(c)
}
