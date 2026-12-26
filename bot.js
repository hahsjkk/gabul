import makeWASocket, {
  useMultiFileAuthState, DisconnectReason, downloadMediaMessage, normalizeMessageContent,
  generateWAMessageContent, generateMessageIDV2, jidNormalizedUser, Browsers
} from 'baileys'
import pino from 'pino'
import qrcode from 'qrcode-terminal'
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import { db, save, DATA } from './store.js'
import fitur from './fitur.js'
import { banner } from './brat.js'

const PREFIX = '$'
const IS_MAIN = process.env.SUB !== '1'
const clean = n => (n || '').replace(/\D/g, '').replace(/^0/, '62')
const OWNER = clean(process.env.OWNER_NUMBER)
const PHONE = clean(process.env.PHONE_NUMBER)
const logger = pino({ level: 'silent' })
const startedAt = Math.floor(Date.now() / 1000)
const seen = new Set()
const sent = new Map()
let sock, online = false, job = null
const confirmKick = new Map()

const sleep = ms => new Promise(r => setTimeout(r, ms))
const num = jid => (jid || '').split('@')[0].split(':')[0]
const norm = jid => jid ? jidNormalizedUser(jid) : ''

async function connect() {
  const { state, saveCreds } = await useMultiFileAuthState(path.join(DATA, 'auth'))
  let asked = false
  sock = makeWASocket({
    auth: state, logger, browser: Browsers.ubuntu('Chrome'),
    markOnlineOnConnect: false,
    getMessage: async key => sent.get(key.id)
  })
  const current = sock
  current.ev.on('creds.update', saveCreds)

  current.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    if (qr && !current.authState.creds.registered) {
      if (!PHONE) qrcode.generate(qr, { small: true })
      else if (!asked) {
        asked = true
        try {
          const code = await current.requestPairingCode(PHONE)
          console.log('KODE PAIRING', PHONE + ':', code)
          process.send?.({ type: 'code', code })
        }
        catch (e) { asked = false; console.error('Gagal pairing:', e.message) }
      }
    }
    if (connection === 'open') { online = true; console.log('Bot tersambung', PHONE); process.send?.({ type: 'open' }) }
    if (connection === 'close') {
      online = false
      const code = lastDisconnect?.error?.output?.statusCode
      console.log('Koneksi putus, kode', code)
      if (code === DisconnectReason.loggedOut) {
        fs.rmSync(path.join(DATA, 'auth'), { recursive: true, force: true })
        process.exit(2)
      }
      setTimeout(() => connect().catch(fatal), code === 440 ? 30000 : 3000)
    }
  })

  current.ev.on('messages.upsert', async ({ messages }) => {
    for (const m of messages) {
      try { await handle(m) } catch (e) {
        console.error(e)
        await reply(m, '❌ Error: ' + e.message).catch(() => {})
      }
    }
  })
}

function fatal(e) { console.error(e); process.exit(1) }

async function send(jid, content, options) {
  const r = await sock.sendMessage(jid, content, options)
  if (r?.message) {
    sent.set(r.key.id, r.message)
    if (sent.size > 500) sent.delete(sent.keys().next().value)
  }
  return r
}
const reply = (m, text, extra = {}) => send(m.key.remoteJid, { text, ...extra }, { quoted: m })

// Semua bentuk ID (nomor & LID) dari satu orang
async function idsOf(...jids) {
  const out = new Set(jids.filter(Boolean).map(norm))
  for (const j of [...out]) {
    const map = sock.signalRepository?.lidMapping
    try {
      const other = j.endsWith('@lid') ? await map?.getPNForLID(j) : await map?.getLIDForPN(j)
      if (other) out.add(norm(other))
    } catch {}
  }
  return [...out]
}
const isMe = ids => ids.some(j => [sock.user.id, sock.user.lid].filter(Boolean).map(num).includes(num(j)))
const isAdminIn = (meta, ids) => meta.participants.some(p =>
  p.admin && [p.id, p.lid, p.phoneNumber].filter(Boolean).some(x => ids.map(num).includes(num(x))))

async function handle(m) {
  if (!m.message || m.key.remoteJid === 'status@broadcast') return
  if (Number(m.messageTimestamp) < startedAt - 10 || seen.has(m.key.id)) return
  const content = normalizeMessageContent(m.message)
  const body = (content?.conversation || content?.extendedTextMessage?.text ||
    content?.imageMessage?.caption || content?.videoMessage?.caption || '').trim()
  if (!body.startsWith(PREFIX)) return autoReply(m, content)
  seen.add(m.key.id)
  if (seen.size > 2000) seen.delete(seen.values().next().value)

  const chat = m.key.remoteJid
  const isGroup = chat.endsWith('@g.us')
  const ids = m.key.fromMe
    ? await idsOf(sock.user.id, sock.user.lid)
    : await idsOf(isGroup ? m.key.participant : chat, isGroup ? m.key.participantAlt : m.key.remoteJidAlt)
  const isOwner = m.key.fromMe || ids.some(j => num(j) === OWNER)
  if (!isOwner && !ids.some(j => db.access.includes(j))) return

  const [, cmd = '', arg = ''] = body.slice(1).match(/^(\S+)\s*([\s\S]*)$/) || []
  const ctx = content.extendedTextMessage?.contextInfo || content.imageMessage?.contextInfo ||
    content.videoMessage?.contextInfo
  const quoted = ctx?.quotedMessage ? normalizeMessageContent(ctx.quotedMessage) : null
  const quotedText = quoted?.conversation || quoted?.extendedTextMessage?.text ||
    quoted?.imageMessage?.caption || quoted?.videoMessage?.caption || ''

  switch (cmd.toLowerCase()) {
    case 'menu': case 'help': return sendMenu(m)

    case 'ping': return reply(m, `Pong! ${Math.max(0, Date.now() - Number(m.messageTimestamp) * 1000)} ms`)
    case 'id': return reply(m, `Chat: ${chat}\nKamu: ${ids.join(', ')}`)
    case 'info': return reply(m, `Aktif: ${Math.floor(process.uptime() / 60)} menit\nJeda: ${db.delay} detik\nProses: ${job ? `${job.done}/${job.total}` : 'tidak ada'}`)

    case 'add': case 'del': {
      if (!isOwner) return reply(m, '⛔ Khusus owner.')
      const digits = arg.replace(/\D/g, '').replace(/^0/, '62')
      const target = ctx?.mentionedJid?.[0] || (digits ? digits + '@s.whatsapp.net'
        : ctx?.participant || (!isGroup ? chat : null))
      if (!target) return reply(m, 'Reply pesan orangnya atau tulis nomornya.')
      const targets = await idsOf(target, target === chat ? m.key.remoteJidAlt : null)
      if (isMe(targets)) return reply(m, 'Itu nomor bot / kamu sendiri, sudah punya akses.')
      db.access = db.access.filter(j => !targets.includes(j))
      if (cmd.toLowerCase() === 'add') db.access.push(...targets)
      save()
      return reply(m, `✅ Akses ${num(target)} ${cmd.toLowerCase() === 'add' ? 'ditambahkan' : 'dihapus'}.`)
    }
    case 'addbot': case 'delbot': case 'listbot': {
      if (!IS_MAIN || !isOwner) return reply(m, '⛔ Khusus owner bot utama.')
      if (!process.send) return reply(m, 'Jalankan lewat index.js')
      const [first = '', second = ''] = arg.trim().split(/\s+/)
      const number = first.replace(/\D/g, '').replace(/^0/, '62')
      const days = Number(second) > 0 ? Math.floor(Number(second)) : 0
      process.send({ type: cmd.toLowerCase(), number, days, chat })
      return
    }

    case 'listakses':
      if (!isOwner) return reply(m, '⛔ Khusus owner.')
      return reply(m, db.access.length ? db.access.map(j => '• ' + j).join('\n') : 'Belum ada.')

    case 'setafk': {
      if (!isOwner) return reply(m, '⛔ Khusus owner.')
      const text = arg || quotedText
      if (!text || text.startsWith(PREFIX)) return reply(m, 'Contoh: $setafk Lagi AFK, nanti dibalas ya')
      db.afkText = text; save()
      return reply(m, '✅ Teks AFK disimpan.')
    }
    case 'afk': {
      if (!isOwner) return reply(m, '⛔ Khusus owner.')
      const mode = arg.trim().toLowerCase()
      if (mode !== 'on' && mode !== 'off') return reply(m, 'Pakai: $afk on atau $afk off')
      db.afk = mode === 'on'
      db.afkSent = []
      save()
      return reply(m, db.afk ? '✅ AFK aktif.' : '✅ AFK mati.')
    }
    case 'cekafk':
      if (!isOwner) return reply(m, '⛔ Khusus owner.')
      return reply(m, `AFK: ${db.afk ? 'ON' : 'OFF'}\nTeks: ${db.afkText}`)

    case 'settext': {
      const text = arg || quotedText
      if (!text || text.startsWith(PREFIX)) return reply(m, 'Contoh: $settext Halo semua\n(teks tidak boleh diawali $)')
      db.text = text; save()
      return reply(m, '✅ Teks broadcast disimpan.')
    }
    case 'cektext': return reply(m, db.text || 'Belum ada teks.')
    case 'setjeda': {
      const n = Number(arg)
      if (!Number.isInteger(n) || n < 5 || n > 300) return reply(m, 'Isi 5 - 300 detik.')
      db.delay = n; save()
      return reply(m, `✅ Jeda ${n} detik.`)
    }
    case 'listgrup': {
      const groups = await getGroups()
      return reply(m, `*${groups.length} grup*\n` + groups.map((g, i) => `${i + 1}. ${g.subject}`).join('\n'))
    }
    case 'kirim': {
      if (!db.text) return reply(m, 'Atur dulu: $settext teksnya')
      const text = db.text
      return startJob(m, 'Broadcast', g => send(g.id, { text }))
    }
    case 'stop':
      if (!job) return reply(m, 'Tidak ada proses.')
      job.stop = true
      return reply(m, '⏹️ Dihentikan setelah grup yang sedang diproses.')

    case 'setsg': {
      const own = content.imageMessage || content.videoMessage
      const source = own ? m : quoted && {
        key: { remoteJid: chat, id: ctx.stanzaId, participant: ctx.participant }, message: quoted }
      const node = own ? content : quoted
      const type = node?.imageMessage ? 'image' : node?.videoMessage ? 'video' : 'text'
      if (type === 'text') {
        const text = arg || quotedText
        if (!text) return reply(m, 'Kirim/reply foto atau video dengan $setsg caption, atau $setsg teks')
        db.sg = { type, text }
      } else {
        if (Number(node[type + 'Message'].fileLength) > 30 * 1024 * 1024) return reply(m, 'Maksimal 30 MB.')
        const buffer = await downloadMediaMessage(source, 'buffer', {}, { logger, reuploadRequest: sock.updateMediaMessage })
        fs.writeFileSync(path.join(DATA, 'sg-media'), buffer)
        db.sg = { type, text: arg || (own ? '' : quotedText) }
      }
      save()
      return reply(m, `✅ Status grup (${type}) disimpan. Coba dulu dengan $tessg di satu grup.`)
    }
    case 'ceksg': {
      if (!db.sg) return reply(m, 'Belum ada status.')
      return send(chat, sgContent(), { quoted: m })
    }
    case 'delsg':
      db.sg = null; save()
      fs.rmSync(path.join(DATA, 'sg-media'), { force: true })
      return reply(m, '✅ Dihapus.')
    case 'tessg': case 'upsg': {
      if (!db.sg) return reply(m, 'Atur dulu dengan $setsg')
      if (cmd.toLowerCase() === 'tessg' && !isGroup) return reply(m, 'Pakai di dalam grup.')
      const prepared = await generateWAMessageContent(sgContent(), { upload: sock.waUploadToServer })
      if (cmd.toLowerCase() === 'upsg') return startJob(m, 'Status grup', g => postStatus(g.id, prepared))
      await postStatus(chat, prepared)
      return reply(m, '✅ Status terkirim ke grup ini. Cek apakah muncul.')
    }

    case 'kickall': {
      if (!isGroup) return reply(m, 'Khusus di grup.')
      if (!isOwner) return reply(m, '⛔ Khusus owner.')
      const meta = await sock.groupMetadata(chat)
      const me = await idsOf(sock.user.id, sock.user.lid)
      if (!isAdminIn(meta, me)) return reply(m, 'Jadikan bot admin dulu.')
      if (!m.key.fromMe && !isAdminIn(meta, ids)) return reply(m, '⛔ Kamu harus admin grup ini.')

      const targets = []
      for (const p of meta.participants) {
        if (p.admin) continue // admin & pembuat grup tidak dikeluarkan
        const all = await idsOf(p.id, p.lid, p.phoneNumber)
        if (!isMe(all) && !all.some(j => num(j) === OWNER)) targets.push(p.id)
      }
      if (!targets.length) return reply(m, 'Tidak ada member yang bisa dikeluarkan.')
      if (job) return reply(m, 'Masih ada proses berjalan. Tunggu atau $stop.')

      if (arg.trim().toLowerCase() !== 'ya' || !(Date.now() - confirmKick.get(chat) < 30000)) {
        confirmKick.set(chat, Date.now())
        return reply(m, `⚠️ ${targets.length} member akan dikeluarkan dari *${meta.subject}*.\nKetik *$kickall ya* dalam 30 detik untuk lanjut.`)
      }
      confirmKick.delete(chat)
      job = { done: 0, total: targets.length, stop: false }
      kickAll(m, chat, targets).catch(e => {
        console.error(e)
        return reply(m, '❌ Kickall berhenti: ' + e.message)
      }).finally(() => { job = null })
      return
    }

    case 'tagall': case 'hidetag': case 'linkgc': case 'open': case 'close':
    case 'kick': case 'promote': case 'demote': {
      if (!isGroup) return reply(m, 'Khusus di grup.')
      const c = cmd.toLowerCase()
      const meta = await sock.groupMetadata(chat)
      if (!isOwner && !isAdminIn(meta, ids)) return reply(m, '⛔ Kamu bukan admin grup ini.')
      const all = meta.participants.map(p => p.id)
      if (c === 'hidetag') return send(chat, { text: arg || quotedText || '📢', mentions: all })
      if (c === 'tagall') return send(chat, { text: `${arg}\n\n${all.map(j => '@' + num(j)).join('\n')}`, mentions: all })
      if (!isAdminIn(meta, await idsOf(sock.user.id, sock.user.lid))) return reply(m, 'Jadikan bot admin dulu.')
      if (c === 'linkgc') return reply(m, 'https://chat.whatsapp.com/' + await sock.groupInviteCode(chat))
      if (c === 'open' || c === 'close') {
        await sock.groupSettingUpdate(chat, c === 'open' ? 'not_announcement' : 'announcement')
        return reply(m, '✅ Berhasil.')
      }
      const target = ctx?.mentionedJid?.[0] || ctx?.participant
      if (!target) return reply(m, 'Reply atau tag orangnya.')
      if (isMe(await idsOf(target))) return reply(m, 'Tidak bisa ke bot sendiri.')
      const [res] = await sock.groupParticipantsUpdate(chat, [target], c === 'kick' ? 'remove' : c)
      return reply(m, res?.status === '200' ? '✅ Berhasil.' : '❌ Gagal, kode ' + res?.status)
    }
    default: {
      // dijalankan di latar belakang supaya command lain tidak menunggu
      fitur({ cmd: cmd.toLowerCase(), arg, m, chat, content, quoted, ctx, reply, send, sock })
        ?.catch(e => { console.error(e); return reply(m, '❌ Error: ' + e.message).catch(() => {}) })
    }
  }
}

// Balasan AFK: hanya chat pribadi, 1x per orang selama AFK aktif
async function autoReply(m, content) {
  const chat = m.key.remoteJid
  if (!db.afk || m.key.fromMe || !/@(s\.whatsapp\.net|lid)$/.test(chat)) return
  if (!content || content.protocolMessage || content.reactionMessage) return
  const ids = await idsOf(chat, m.key.remoteJidAlt)
  if (isMe(ids) || ids.some(j => num(j) === OWNER || db.afkSent.includes(j))) return
  db.afkSent.push(...ids) // ditandai dulu agar tidak terkirim dobel
  save()
  try {
    await send(chat, { text: db.afkText }, { quoted: m })
  } catch (e) {
    db.afkSent = db.afkSent.filter(j => !ids.includes(j))
    save()
    console.error('Gagal balas AFK:', e.message)
  }
}

async function kickAll(m, chat, targets) {
  await reply(m, `🚀 Mengeluarkan ${targets.length} member. Ketik $stop untuk berhenti.`)
  let ok = 0
  for (let i = 0; i < targets.length && !job.stop; i += 5) {
    const batch = targets.slice(i, i + 5)
    const res = await sock.groupParticipantsUpdate(chat, batch, 'remove')
    ok += res.filter(r => r.status === '200').length
    job.done += batch.length
    if (job.done < job.total) await sleep(5000 + Math.random() * 3000)
  }
  await reply(m, `${job.stop ? '⏹️ Dihentikan' : '✅ Selesai'}\nDikeluarkan: ${ok}\nGagal: ${job.done - ok}\nBelum diproses: ${job.total - job.done}`)
}

function menu(name) {
  const box = (title, cmds) => `┏━━〔 ${title} 〕━⬣\n${cmds.map(c => '┃ ➤ ' + c).join('\n')}\n┗━━━━━━━━⬣`
  const up = Math.floor(process.uptime() / 60)
  return [
    `✦ ━━━━━━━━━━━━ ✦\n   *FX LARAVEL BOT*\n   _Script by FX LARAVEL_\n✦ ━━━━━━━━━━━━ ✦`,
    box('👤 *INFO*', [`User : ${name || 'kak'}`, `Runtime : ${Math.floor(up / 60)}j ${up % 60}m`, `AFK : ${db.afk ? 'ON' : 'OFF'}`, `Prefix : ${PREFIX}`]),
    box('🖼️ *STIKER*', ['$s (foto/video)', '$brat teks', '$bratvideo teks', '$toimg', '$ptv (video bersuara)']),
    box('📥 *DOWNLOADER*', ['$tiktok link', '$ig link', '$ytmp4 link', '$ytmp3 link']),
    box('🎮 *GAME*', ['$tebakangka', '$tebakkata', '$math', '$jawab / $nyerah', '$suit batu', '$truth / $dare', '$dadu / $koin']),
    box('📢 *BROADCAST*', ['$settext teks', '$cektext', '$kirim', '$stop', '$setjeda detik', '$listgrup']),
    box('📸 *STATUS GRUP*', ['$setsg', '$ceksg', '$tessg', '$upsg', '$delsg']),
    box('👥 *GRUP*', ['$tagall teks', '$hidetag teks', '$linkgc', '$open / $close', '$kick', '$promote', '$demote', '$kickall']),
    box('👑 *OWNER*', ['$add', '$del', '$listakses', '$setafk teks', '$afk on/off', '$cekafk']),
    ...(IS_MAIN ? [box('🤖 *MULTI BOT*', ['$addbot nomor hari', '$delbot nomor', '$listbot'])] : []),
    box('⚙️ *LAINNYA*', ['$menu', '$ping', '$info', '$id']),
    '© *Script by FX LARAVEL*'
  ].join('\n\n')
}

async function sendMenu(m) {
  const caption = menu(m.pushName)
  try { await send(m.key.remoteJid, { image: await banner(), caption }, { quoted: m }) }
  catch (e) { console.error('Banner gagal:', e.message); await reply(m, caption) }
}

function sgContent() {
  const { type, text } = db.sg
  if (type === 'text') return { text }
  return { [type]: fs.readFileSync(path.join(DATA, 'sg-media')), caption: text }
}

// Status grup (tidak resmi didukung Baileys, bisa berubah sewaktu-waktu)
async function postStatus(jid, prepared) {
  const messageContextInfo = { messageSecret: crypto.randomBytes(32) }
  await sock.relayMessage(jid, {
    messageContextInfo,
    groupStatusMessageV2: { message: { ...prepared, messageContextInfo } }
  }, {
    messageId: generateMessageIDV2(sock.user.id),
    additionalNodes: [{ tag: 'meta', attrs: { is_group_status: 'true' } }]
  })
}

async function getGroups() {
  const all = await sock.groupFetchAllParticipating()
  return Object.values(all).filter(g => !g.isCommunity)
}

async function startJob(m, name, action) {
  if (job) return reply(m, 'Masih ada proses berjalan. Tunggu atau $stop.')
  job = { done: 0, total: 0, stop: false }
  let groups
  try {
    groups = await getGroups()
    job.total = groups.length
    await reply(m, `🚀 ${name} dimulai ke ${groups.length} grup, jeda ±${db.delay} detik.`)
  } catch (e) { job = null; throw e }

  // jalan di latar belakang agar $stop tetap bisa dipakai
  run(m, name, action, groups).catch(e => {
    console.error(e)
    return reply(m, `❌ ${name} berhenti: ${e.message}`).catch(() => {})
  }).finally(() => { job = null })
}

async function run(m, name, action, groups) {
  const me = await idsOf(sock.user.id, sock.user.lid)
  let ok = 0
  const failed = []
  job.total = groups.length
  for (const g of groups) {
    if (job.stop) break
    for (let i = 0; !online && i < 60; i++) await sleep(2000)
    try {
      if (!online) throw new Error('bot offline')
      if (g.announce && !isAdminIn(g, me)) throw new Error('hanya admin yang boleh kirim')
      await action(g)
      ok++
    } catch (e) { failed.push(`• ${g.subject}: ${e.message}`) }
    job.done++
    if (job.done < job.total) {
      if (job.done % 10 === 0) await reply(m, `⏳ ${job.done}/${job.total}`).catch(() => {})
      await sleep((db.delay + Math.random() * 4) * 1000)
    }
  }
  const report = `${job.stop ? '⏹️' : '✅'} *${name} ${job.stop ? 'dihentikan' : 'selesai'}*
Total grup: ${job.total}
Terkirim: ${ok}
Gagal: ${failed.length}
Belum diproses: ${job.total - job.done}${failed.length ? '\n\n' + failed.join('\n') : ''}`
  for (let i = 0; !online && i < 60; i++) await sleep(2000)
  await reply(m, report)
}

process.on('message', msg => {
  if (msg.type === 'notify') send(msg.chat, { text: msg.text }).catch(e => console.error(e.message))
})
process.on('disconnect', () => process.exit(0))
process.on('unhandledRejection', e => console.error(e))
if (!OWNER) console.warn('OWNER_NUMBER kosong: hanya nomor bot yang jadi owner.')
connect().catch(fatal)
