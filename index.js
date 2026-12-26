// Pengelola multi session — Script by FX LARAVEL
// Tiap nomor berjalan di proses sendiri: satu error tidak mematikan bot lain
import { fork } from 'child_process'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const DATA = path.resolve(process.env.DATA_DIR || './data')
const MAX = Number(process.env.MAX_BOTS) || 3
const script = fileURLToPath(new URL('./bot.js', import.meta.url))
const file = path.join(DATA, 'bots.json')
const dirOf = number => path.join(DATA, 'bots', number)
fs.mkdirSync(DATA, { recursive: true })

let bots = {} // nomor -> { expires, paired }
try { bots = JSON.parse(fs.readFileSync(file, 'utf8')) }
catch (e) { if (e.code !== 'ENOENT') console.error('bots.json rusak:', e.message) }
const save = () => {
  fs.writeFileSync(file + '.tmp', JSON.stringify(bots, null, 2))
  fs.renameSync(file + '.tmp', file)
}
const running = new Map()
let main

const notify = (chat, text) => chat && main?.connected && main.send({ type: 'notify', chat, text })

function startMain() {
  main = fork(script, [], { env: { ...process.env, DATA_DIR: DATA, SUB: '' } })
  main.on('message', onMain)
  main.on('exit', code => { console.log('Bot utama berhenti', code); setTimeout(startMain, 5000) })
}

function startSub(number, chat) {
  const child = fork(script, [], { env: { ...process.env, SUB: '1', DATA_DIR: dirOf(number), PHONE_NUMBER: number, OWNER_NUMBER: '' } })
  running.set(number, child)
  let codeSent = false
  // bot baru yang tidak memasukkan kode dalam 3 menit dibatalkan
  const timer = bots[number].paired ? null : setTimeout(() => {
    remove(number)
    notify(chat, `⌛ Pairing ${number} kedaluwarsa. Ulangi $addbot.`)
  }, 180000)
  child.on('message', msg => {
    if (msg.type === 'code' && !codeSent) {
      codeSent = true
      notify(chat, `🔑 Kode pairing untuk ${number}:\n\n*${msg.code}*\n\nDi HP nomor itu: Perangkat tertaut > Tautkan perangkat > Tautkan dengan nomor telepon.`)
    }
    if (msg.type === 'open' && bots[number]) {
      clearTimeout(timer)
      if (!bots[number].paired) notify(chat, `✅ Bot ${number} tersambung.`)
      bots[number].paired = true
      save()
    }
  })
  child.on('exit', code => {
    clearTimeout(timer)
    if (running.get(number) !== child) return // sengaja dihentikan
    running.delete(number)
    if (code === 2) { remove(number); return console.log(number, 'logout, dihapus') }
    setTimeout(() => bots[number] && !running.has(number) && startSub(number), 10000)
  })
}

function remove(number) {
  const child = running.get(number)
  running.delete(number)
  delete bots[number]
  save()
  const clean = () => fs.rmSync(dirOf(number), { recursive: true, force: true })
  if (child && child.exitCode === null) { child.once('exit', clean); child.kill() } else clean()
}

function onMain({ type, number, days, chat }) {
  if (type === 'listbot') {
    const list = Object.entries(bots).map(([n, b]) =>
      `• ${n} - ${b.paired ? 'tertaut' : 'menunggu pairing'} - ${b.expires ? 'sampai ' + new Date(b.expires).toLocaleDateString('id-ID') : 'tanpa batas'}`)
    return notify(chat, `*Bot tambahan ${list.length}/${MAX - 1}*\n${list.join('\n') || 'Belum ada.'}`)
  }
  if (type === 'delbot') {
    if (!bots[number]) return notify(chat, 'Nomor itu tidak terdaftar.')
    remove(number)
    return notify(chat, `✅ Bot ${number} dihapus. Keluarkan juga dari Perangkat tertaut di HP-nya.`)
  }
  if (type === 'addbot') {
    if (!/^\d{9,15}$/.test(number) || number === (process.env.PHONE_NUMBER || '').replace(/\D/g, '').replace(/^0/, '62'))
      return notify(chat, 'Nomor tidak valid. Contoh: $addbot 628123456789 30')
    if (bots[number]) { // sudah ada: perpanjang masa aktif
      bots[number].expires = days ? Date.now() + days * 86400000 : null
      save()
      return notify(chat, `✅ Masa aktif ${number} diperbarui.`)
    }
    if (Object.keys(bots).length >= MAX - 1) return notify(chat, `Slot penuh (maksimal ${MAX} bot). Ubah MAX_BOTS di Railway.`)
    bots[number] = { expires: days ? Date.now() + days * 86400000 : null, paired: false }
    save()
    fs.rmSync(dirOf(number), { recursive: true, force: true })
    startSub(number, chat)
    return notify(chat, '⏳ Menyiapkan kode pairing...')
  }
}

function checkExpired() {
  for (const [n, b] of Object.entries(bots)) if (b.expires && Date.now() > b.expires) remove(n)
}

checkExpired()
startMain()
Object.keys(bots).forEach(n => bots[n].paired ? startSub(n) : remove(n))
setInterval(checkExpired, 60000)
