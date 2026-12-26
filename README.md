# Bot WA MD - Deploy Railway

1. Upload isi folder ini ke repo GitHub **private**.
2. Railway: New Project > Deploy from GitHub repo.
3. Tambah **Volume** pada service, mount path `/data` (wajib, supaya sesi tidak hilang).
4. Tab Variables:
   - `OWNER_NUMBER` = nomor kamu (628...)
   - `PHONE_NUMBER` = nomor yang dijadikan bot (628...)
   - `DATA_DIR` = `/data`
5. Deploy, buka Logs, salin KODE PAIRING.
6. Di HP bot: WhatsApp > Perangkat tertaut > Tautkan perangkat > Tautkan dengan nomor telepon.
7. Kirim `$menu`.

Catatan:
- Jalankan 1 replica saja.
- Broadcast massal berisiko membuat nomor diblokir. Pakai nomor cadangan, jeda jangan terlalu kecil.
- "Terkirim" artinya diterima server WhatsApp, bukan sudah dibaca.
- Status grup tidak didukung resmi oleh Baileys. Tes dulu dengan `$tessg`.

## Downloader
Jika YouTube/Instagram menolak (minta login), taruh file `cookies.txt` (format Netscape) di Volume `/data`. Pakai akun cadangan dan jangan pernah dibagikan. Redeploy tanpa cache untuk memperbarui yt-dlp.

Script by FX LARAVEL

## Multi bot
- Bot utama: dari `PHONE_NUMBER`. Tambah bot: `$addbot 628xxx 30` (30 = hari, kosongkan = tanpa batas), `$listbot`, `$delbot 628xxx`.
- `MAX_BOTS` (default 3, termasuk bot utama). Tiap bot memakai RAM sendiri.
- Tiap bot punya akses, teks, dan setting sendiri. Ownernya adalah nomor bot itu sendiri.
