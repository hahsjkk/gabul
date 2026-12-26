// Stiker brat & banner menu — Script by FX LARAVEL
import { execFile } from 'child_process'
import { promisify } from 'util'
import fs from 'fs'
import os from 'os'
import path from 'path'

const exec = promisify(execFile)
const font = bold => {
  const dir = '/usr/share/fonts/truetype/'
  const list = bold ? ['liberation/LiberationSans-Bold.ttf', 'liberation2/LiberationSans-Bold.ttf', 'dejavu/DejaVuSans-Bold.ttf']
    : ['liberation/LiberationSansNarrow-Regular.ttf', 'liberation2/LiberationSans-Regular.ttf', 'dejavu/DejaVuSans.ttf']
  const found = list.map(f => dir + f).find(f => fs.existsSync(f))
  if (!found) throw new Error('Font tidak ditemukan')
  return found
}

// Cari ukuran huruf terbesar yang muat di kanvas 512x512
function layout(text) {
  for (let size = 150; size >= 24; size -= 4) {
    const max = Math.floor(470 / (size * 0.5))
    const lines = []
    let fits = true
    for (const word of text.split(' ')) {
      if (word.length > max) { fits = false; break }
      const last = lines.at(-1)
      if (last !== undefined && (last + ' ' + word).length <= max) lines[lines.length - 1] = last + ' ' + word
      else lines.push(word)
    }
    if (fits && lines.length * size * 1.1 <= 470) return { size, lines }
  }
  throw new Error('Teks terlalu panjang')
}

async function frame(dir, out, words, { size }) {
  // teks ditulis ke file supaya karakter apa pun aman
  const lines = words.length ? layoutAt(words, size) : []
  const draw = lines.map((line, i) => {
    const file = path.join(dir, `t${i}.txt`)
    fs.writeFileSync(file, line)
    return `drawtext=fontfile=${font()}:textfile=${file}:expansion=none:fontsize=${size}:fontcolor=black:x=24:y=${24 + Math.round(size * 0.8 + i * size * 1.1)}-ascent`
  })
  await exec('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=white:s=512x512', '-vf', [...draw, 'boxblur=1:1'].join(','), '-frames:v', '1', out], { timeout: 30000 })
}

function layoutAt(words, size) {
  const max = Math.floor(470 / (size * 0.5))
  return words.reduce((lines, w) => {
    const last = lines.at(-1)
    if (last !== undefined && (last + ' ' + w).length <= max) lines[lines.length - 1] = last + ' ' + w
    else lines.push(w)
    return lines
  }, [])
}

export async function brat(raw, animated) {
  const text = raw.toLowerCase().replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, '').replace(/\s+/g, ' ').trim()
  if (!text) throw new Error('Teks kosong (emoji tidak didukung)')
  if (text.length > 150) throw new Error('Maksimal 150 karakter')
  const words = text.split(' ')
  if (animated && words.length > 20) throw new Error('Brat video maksimal 20 kata')
  const plan = layout(text)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brat-'))
  const out = path.join(dir, 'out.webp')
  try {
    if (!animated) {
      await frame(dir, path.join(dir, 'a.png'), words, plan)
      await exec('ffmpeg', ['-y', '-i', path.join(dir, 'a.png'), '-c:v', 'libwebp', '-q:v', '70', out])
    } else {
      for (let i = 1; i <= words.length + 2; i++)
        await frame(dir, path.join(dir, `f${i}.png`), words.slice(0, i), plan)
      await exec('ffmpeg', ['-y', '-framerate', '2', '-i', path.join(dir, 'f%d.png'), '-c:v', 'libwebp', '-q:v', '50', '-loop', '0', out], { timeout: 60000 })
    }
    return fs.readFileSync(out)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
}

export async function banner() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'menu-'))
  const out = path.join(dir, 'banner.png')
  const t = (text, size, color, y) => `drawtext=fontfile=${font(true)}:text='${text}':fontsize=${size}:fontcolor=${color}:x=(w-text_w)/2:y=${y}`
  try {
    await exec('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=0x0b0f1a:s=1024x420', '-vf',
      ['drawbox=x=24:y=24:w=976:h=372:color=0x22d3ee:t=4', t('FX LARAVEL', 130, '0x22d3ee', 110), t('WHATSAPP BOT MULTI DEVICE', 38, 'white', 280)].join(','),
      '-frames:v', '1', out], { timeout: 30000 })
    return fs.readFileSync(out)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
}
