import fs from 'fs'
import path from 'path'

export const DATA = process.env.DATA_DIR || './data'
fs.mkdirSync(DATA, { recursive: true })
const file = path.join(DATA, 'db.json')
const defaults = { access: [], text: '', sg: null, delay: 8, afk: false, afkText: 'Lagi AFK, nanti saya balas ya.', afkSent: [] }

let saved = {}
if (fs.existsSync(file)) {
  try { saved = JSON.parse(fs.readFileSync(file, 'utf8')) }
  catch { fs.copyFileSync(file, file + '.rusak'); console.error('db.json rusak, dicadangkan ke db.json.rusak') }
}
export const db = { ...defaults, ...saved }

export function save() {
  fs.writeFileSync(file + '.tmp', JSON.stringify(db, null, 2))
  fs.renameSync(file + '.tmp', file)
}
