const http = require('http'), https = require('https'), dns = require('dns'), net = require('net'), crypto = require('crypto');
const { COBALT_API_URL = '', COBALT_API_KEY = '', TRUST_PROXY } = process.env;
const SECRET = process.env.SIGN_SECRET;
const cobalt = COBALT_API_URL ? new URL(COBALT_API_URL).origin : '';

const block = new net.BlockList();
for (const [a, p] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],['192.0.0.0',24],['192.168.0.0',16],['198.18.0.0',15],['224.0.0.0',3]]) block.addSubnet(a, p);
const isPublic = ip => net.isIPv4(ip) ? !block.check(ip) : /^[23]/.test(ip);
const safeLookup = (h, o, cb) => dns.lookup(h, o, (e, a, f) => {
  if (!e && !(Array.isArray(a) ? a.map(x => x.address) : [a]).every(isPublic)) e = new Error('Alamat internal ditolak');
  cb(e, a, f);
});
function checkUrl(s) {
  const u = new URL(s), h = u.hostname.replace(/^\[|\]$/g, '');
  if (!/^https?:$/.test(u.protocol) || u.username || (net.isIP(h) && !isPublic(h)) || /(^localhost$|\.local$|\.internal$)/i.test(h) || (!net.isIP(h) && !h.includes('.'))) throw new Error('Link tidak diizinkan');
  return u;
}
// Ambil URL dengan pengecekan di setiap redirect. Server cobalt sendiri dipercaya.
function get(s, headers = {}, hops = 0) {
  return new Promise((ok, no) => {
    const u = new URL(s), own = u.origin === cobalt;
    if (!own) checkUrl(s);
    const req = (u.protocol === 'https:' ? https : http).get(u, { headers, lookup: own ? undefined : safeLookup }, r => {
      if ([301,302,303,307,308].includes(r.statusCode) && r.headers.location && hops < 5) { r.resume(); get(new URL(r.headers.location, u).href, headers, hops + 1).then(ok, no); }
      else ok(r);
    });
    req.setTimeout(30000, () => req.destroy(new Error('Sumber terlalu lama merespons'))); req.on('error', no);
  });
}
const mac = s => crypto.createHmac('sha256', SECRET).update(s).digest('base64url');
function link(url, name) {
  const d = Buffer.from(JSON.stringify([url, name.replace(/[^\w.\- ]/g, '_').slice(-100), Date.now() + 36e5])).toString('base64url');
  return `/api/file?d=${d}&s=${mac(d)}`;
}
// Nama file tidak boleh berisi ":" atau "/", jadi alamat web ditulis tanpa https://
const fileName = (user, ext, n) => (ext === 'mp3' ? 'original sound ' : '') + (String(user || 'tiktok').replace(/[^\w.]/g, '_').slice(0, 30)) + ' - savekit-eight.vercel.app' + (n ? ' ' + n : '') + '.' + ext;
async function musicaldown(url) {
  const { Downloader } = require('@tobyg74/tiktok-api-dl');
  const j = await Promise.race([Downloader(url, { version: 'v3' }), new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 20000).unref())]);
  const d = j?.result;
  if (j?.status !== 'success' || !d) throw new Error(j?.message || 'gagal');
  const items = [], who = d.author?.unique_id || d.author?.username || (url.match(/@([\w.]+)/) || [])[1] || d.author?.nickname;
  const add = (label, x, ext, extra) => typeof x === 'string' && x.startsWith('http') && items.push({ label, href: link(x, fileName(who, ext, ext === 'jpg' ? items.length + 1 : 0)), ...extra });
  if (d.images?.length) d.images.forEach((x, i) => add('Foto ' + (i + 1), x, 'jpg', { photo: true }));
  else {
    add('Video Tanpa Watermark', d.videoSD || d.videoHD, 'mp4');
    if (d.videoSD && d.videoHD !== d.videoSD) add('Video HD', d.videoHD, 'mp4', { hd: true });
    add('Video Dengan Watermark', d.videoWatermark, 'mp4');
  }
  if (!items.length) throw new Error('tidak ada media');
  add('Download MP3', d.music?.playUrl?.[0] || d.music, 'mp3');
  return { title: d.desc, author: d.author?.nickname, source: 'MusicalDown', items };
}
async function tiktok(url) {
  try { return await musicaldown(url); } catch (e) { console.error('MusicalDown:', e.message); }
  const r = await fetch('https://www.tikwm.com/api/?hd=1&url=' + encodeURIComponent(url), { signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error('TikWM menolak permintaan (HTTP ' + r.status + ')');
  const j = await r.json();
  if (j.code !== 0 || !j.data) throw new Error('TikWM: ' + (j.msg || 'video tidak ditemukan'));
  const d = j.data, items = [], abs = x => new URL(x, 'https://www.tikwm.com').href;
  const add = (label, x, ext, extra) => x && items.push({ label, href: link(abs(x), fileName(d.author?.unique_id || d.author?.nickname, ext, ext === 'jpg' ? items.length + 1 : 0)), ...extra });
  if (d.images?.length) d.images.forEach((x, i) => add('Foto ' + (i + 1), x, 'jpg', { photo: true }));
  else {
    add('Video Tanpa Watermark', d.play, 'mp4');
    if (d.hdplay && d.hd_size > d.size) add('Video HD', d.hdplay, 'mp4', { hd: true });
    add('Video Dengan Watermark', d.wmplay, 'mp4');
  }
  add('Download MP3', d.music, 'mp3');
  return { source: 'TikWM', title: d.title, author: d.author?.nickname, thumb: d.cover && link(abs(d.cover), 'cover.jpg'), items };
}
async function ask(url, mode) {
  const r = await fetch(COBALT_API_URL, { method: 'POST', signal: AbortSignal.timeout(30000),
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...(COBALT_API_KEY && { Authorization: 'Api-Key ' + COBALT_API_KEY }) },
    body: JSON.stringify({ url, downloadMode: mode, videoQuality: 'max', audioFormat: 'mp3' }) });
  const j = await r.json();
  if (j.status === 'error') throw new Error('cobalt: ' + j.error?.code);
  return j;
}
async function other(url) {
  if (!cobalt) throw new Error('Server cobalt belum diatur (COBALT_API_URL)');
  const j = await ask(url, 'auto'), items = [];
  if (j.status === 'picker') {
    j.picker.forEach((p, i) => items.push({ label: (p.type === 'photo' ? 'Foto ' : 'Video ') + (i + 1), href: link(p.url, `media-${i + 1}.${{ photo: 'jpg', gif: 'gif' }[p.type] || 'mp4'}`) }));
    if (j.audio) items.push({ label: 'Audio', href: link(j.audio, j.audioFilename || 'audio.mp3') });
  } else if (['tunnel', 'redirect'].includes(j.status)) {
    items.push({ label: 'Unduh Media', href: link(j.url, j.filename || 'media.mp4') });
    const a = await ask(url, 'audio').catch(() => null);
    if (a?.url) items.push({ label: 'MP3', href: link(a.url, a.filename || 'audio.mp3') });
  } else throw new Error('Jenis respons cobalt belum didukung: ' + j.status);
  return { title: j.filename, items };
}
const SHORT = ['bit.ly','tinyurl.com','is.gd','v.gd','t.co','rb.gy'];
const GATE = ['sfl.gl','bicolink.com'];
async function bypass(s) {
  let u = checkUrl(s);
  const host = () => u.hostname.replace(/^www\./, '');
  if (GATE.includes(host())) {
    const api = process.env.BYPASS_API_URL;
    if (!api) throw new Error('Mesin sfl.gl belum dipasang (BYPASS_API_URL kosong)');
    const r = await fetch(api + '?url=' + encodeURIComponent(u.href), { signal: AbortSignal.timeout(90000) });
    const j = await r.json().catch(() => ({}));
    const found = j.data?.bypassed_url || j.destination || j.url;
    if (j.status === false || j.success === false || !found) throw new Error('Gagal: ' + (j.error || 'mesin membalas HTTP ' + r.status));
    const out = checkUrl(found);
    if (GATE.includes(out.hostname.replace(/^www\./, ''))) throw new Error('Mesin tidak menemukan link tujuan');
    return { result: out.href };
  }
  if (!SHORT.includes(host())) throw new Error('Domain ini belum didukung');
  for (let i = 0; i < 5 && SHORT.includes(host()); i++) {
    const r = await get(u.href); r.resume();
    if (r.statusCode < 300 || r.statusCode > 399 || !r.headers.location) throw new Error('Shortlink tidak memberi tujuan (HTTP ' + r.statusCode + ')');
    u = checkUrl(new URL(r.headers.location, u).href);
  }
  if (SHORT.includes(host())) throw new Error('Terlalu banyak pengalihan');
  return { result: u.href };
}
const newKey = () => { const d = (Date.now() + 864e5).toString(36) + '-' + crypto.randomBytes(5).toString('hex'); return d + '-' + mac('key' + d).replace(/[-_]/g, 'x').slice(0, 12); };
function validKey(k) {
  const [exp, rnd, sig] = k.split('-');
  return !!sig && sig === mac('key' + exp + '-' + rnd).replace(/[-_]/g, 'x').slice(0, 12);
}
// Semua status key dan kuota disimpan di Upstash Redis. Tanpa database, akses ditolak.
async function redis(...cmd) {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  if (!url) throw new Error('Database belum dipasang (Upstash)');
  const r = await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer ' + (process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN) }, body: JSON.stringify(cmd), signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error('Database bermasalah, coba lagi');
  return (await r.json()).result;
}
// Terikat permanen ke perangkat pertama; key baru hanya bisa diaktifkan dalam 24 jam
async function claim(key, device, canBind = true) {
  if (!device) return false;
  if (canBind && await redis('SET', 'key:' + key, device, 'NX') === 'OK') return true;
  return await redis('GET', 'key:' + key) === device;
}
const adminKey = w => { const k = process.env['ADMIN' + w + '_KEY'] || ''; return k.length >= 12 ? k : ''; };
const owner = k => !!k && [...(process.env.HD_KEY || '').split(',').map(x => x.trim()), adminKey(1), adminKey(2)].includes(k);
// Statistik harian (WIB). Kegagalan database tidak boleh mengganggu fitur
const dayKey = (back = 0) => new Date(Date.now() + 7 * 36e5 - back * 864e5).toISOString().slice(0, 10);
const stat = k => redis('HINCRBY', 'st:' + dayKey(), k, 1).then(() => redis('EXPIRE', 'st:' + dayKey(), 2592000)).catch(() => {});
const note = m => redis('LPUSH', 'errs', new Date(Date.now() + 7 * 36e5).toISOString().slice(5, 16).replace('T', ' ') + ' ' + String(m).slice(0, 160)).then(() => redis('LTRIM', 'errs', 0, 29)).catch(() => {});
const same = (a, b) => crypto.timingSafeEqual(Buffer.from(mac(a)), Buffer.from(mac(b)));
const allowed = async (k, d) => owner(k) || (validKey(k) && claim(k, d, Date.now() < parseInt(k.split('-')[0], 36)));
const hits = new Map(); setInterval(() => hits.clear(), 60000).unref();
const send = (res, code, o) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };

module.exports = async (req, res) => {
  try {
    if (!SECRET) throw new Error('SIGN_SECRET belum diisi di Vercel');
    const u = new URL(req.url, 'http://x');
    const path = u.searchParams.has('route') ? '/api/' + u.searchParams.get('route') : u.pathname;
    // Webhook bot Telegram: balasan dikirim langsung di respons, token bot tidak disimpan di sini
    if (path === '/api/tg') {
      const want = process.env.TG_SECRET;
      if (!want || req.headers['x-telegram-bot-api-secret-token'] !== want) return send(res, 403, {});
      let up = req.body;
      if (!up) { let raw = ''; for await (const c of req) { raw += c; if (raw.length > 1e5) break; } up = JSON.parse(raw); }
      // Tombol bahasa ditekan: pesan pilihan diganti langsung dengan key
      const cq = up.callback_query;
      if (cq?.message?.chat.type === 'private' && /^lang:(id|en)$/.test(cq.data)) {
        // Satu key per akun Telegram per hari: ambil ulang mengembalikan key yang sama,
        // supaya jatah tidak bisa direset dengan minta key baru terus-menerus.
        const tgk = 'tgk:' + (cq.from?.id || cq.message.chat.id) + ':' + dayKey();
        let mine = await redis('GET', tgk);
        if (!mine) { mine = newKey(); if (await redis('SET', tgk, mine, 'NX') !== 'OK') mine = await redis('GET', tgk); await redis('EXPIRE', tgk, 172800); }
        const key = '<code>' + mine + '</code>';
        const text = cq.data === 'lang:en'
          ? 'Your Bypass HD key (tap to copy):\n\n' + key + '\n\nActivate within 24 hours. It works on one phone only, 3 videos per day.\nPaste it on https://' + req.headers.host
          : 'Key Bypass HD kamu (tap untuk menyalin):\n\n' + key + '\n\nAktifkan dalam 24 jam. Cuma berlaku di 1 HP, 3 video per hari.\nTempel di https://' + req.headers.host;
        return send(res, 200, { method: 'editMessageCaption', chat_id: cq.message.chat.id, message_id: cq.message.message_id, caption: text, parse_mode: 'HTML' });
      }
      const m = up.message;
      const photo = 'https://' + req.headers.host + '/welcome.jpg';
      if (!m?.text || m.chat.type !== 'private') return send(res, 200, {});
      if (/^\/(start|key)\b/.test(m.text)) return send(res, 200, { method: 'sendPhoto', photo, chat_id: m.chat.id, caption: 'Pilih bahasa / Choose your language:',
        reply_markup: { inline_keyboard: [[{ text: 'Bahasa Indonesia', callback_data: 'lang:id' }, { text: 'English', callback_data: 'lang:en' }]] } });
      return send(res, 200, { method: 'sendPhoto', photo, chat_id: m.chat.id, caption: 'Ketik /start untuk ambil key.\nType /start to get a key.', reply_markup: { remove_keyboard: true } });
    }
    const ip = (TRUST_PROXY && req.headers['x-forwarded-for']?.split(',').pop().trim()) || req.socket.remoteAddress;
    const file = path === '/api/file' || path === '/api/preset', key = ip + file, n = (hits.get(key) || 0) + 1; hits.set(key, n);
    if (n === (file ? 121 : 21)) await stat('kena_limit');
    if (n > (file ? 120 : 20)) return send(res, 429, { error: 'Terlalu banyak permintaan. Coba lagi 1 menit.' });
    if (path === '/api/visit') {
      await stat('kunjungan');
      // Catatan pengunjung: tanpa nama dan tanpa alamat IP
      const ua = String(req.headers['user-agent'] || ''), pick = list => (list.find(([r]) => r.test(ua)) || [0, 'Lainnya'])[1];
      let kota = '', dari = '';
      try { kota = [decodeURIComponent(req.headers['x-vercel-ip-city'] || ''), req.headers['x-vercel-ip-country']].filter(Boolean).join(', '); } catch {}
      try { const h = new URL(u.searchParams.get('r')).hostname; if (h !== req.headers.host) dari = h.slice(0, 60); } catch {}
      const v = { t: new Date(Date.now() + 7 * 36e5).toISOString().slice(5, 16).replace('T', ' '), hp: pick([[/iPhone|iPad/, 'iPhone/iPad'], [/Android/, 'Android'], [/Windows/, 'Windows'], [/Mac OS/, 'Mac'], [/Linux/, 'Linux']]), br: pick([[/TikTok|musical_ly|BytedanceWebview/i, 'TikTok'], [/Instagram/, 'Instagram'], [/SamsungBrowser/, 'Samsung Internet'], [/Edg/, 'Edge'], [/OPR|Opera/, 'Opera'], [/Firefox|FxiOS/, 'Firefox'], [/Chrome|CriOS/, 'Chrome'], [/Safari/, 'Safari']]), kota, dari };
      await redis('LPUSH', 'visits', JSON.stringify(v)).then(() => redis('LTRIM', 'visits', 0, 49)).then(() => redis('EXPIRE', 'visits', 2592000)).catch(() => {});
      await redis('PFADD', 'uv:' + dayKey(), mac(ip).slice(0, 16)).then(() => redis('EXPIRE', 'uv:' + dayKey(), 2592000)).catch(() => {});
      return send(res, 200, {});
    }
    if (path === '/api/bug') { await stat('bug_browser'); await note('browser: ' + (u.searchParams.get('m') || '')); return send(res, 200, {}); }
    if (path === '/api/login') {
      const w = u.searchParams.get('who') === '2' ? 2 : 1, key = String(req.headers['x-admin-key'] || ''), bad = 'bad:' + ip + ':' + dayKey();
      if (Number(await redis('GET', bad) || 0) >= 10) return send(res, 429, { error: 'Terlalu banyak percobaan. Dikunci sampai besok.' });
      if (!adminKey(w) || !same(key, adminKey(w))) {
        await redis('INCR', bad); await redis('EXPIRE', bad, 86400); await stat('login_gagal');
        return send(res, 403, { error: 'Key admin salah atau belum diatur (minimal 12 karakter).' });
      }
      const d = w + '.' + (Date.now() + 432e5);
      return send(res, 200, { token: d + '.' + mac('adm' + d + adminKey(w)) });
    }
    if (path === '/api/admin') {
      const [w, exp, sig] = String(req.headers['x-admin-token'] || '').split('.');
      if (!adminKey(w) || !(Date.now() < exp) || sig !== mac('adm' + w + '.' + exp + adminKey(w))) return send(res, 401, { error: 'Sesi habis, login lagi.' });
      const days = [];
      for (let i = 0; i < 7; i++) {
        const flat = await redis('HGETALL', 'st:' + dayKey(i)) || [], o = { tanggal: dayKey(i).slice(5), unik: await redis('PFCOUNT', 'uv:' + dayKey(i)) };
        for (let j = 0; j < flat.length; j += 2) o[flat[j]] = Number(flat[j + 1]);
        days.push(o);
      }
      const tikwm = await fetch('https://www.tikwm.com/', { signal: AbortSignal.timeout(6000) }).then(r => r.status < 500, () => false);
      const checks = { 'Database': true, 'TikWM bisa dihubungi': tikwm, 'SIGN_SECRET 32+ karakter': String(SECRET).length >= 32, 'Webhook bot diamankan': !!process.env.TG_SECRET, 'Link iklan diatur': !!(process.env.SHORT_LINK && process.env.CLAIM_CODE) };
      const visitors = (await redis('LRANGE', 'visits', 0, 49) || []).map(x => JSON.parse(x));
      return send(res, 200, { days, checks, visitors, errors: await redis('LRANGE', 'errs', 0, 29) });
    }
    if (path === '/api/info') {
      const t = checkUrl(u.searchParams.get('url'));
      return send(res, 200, await (/(^|\.)tiktok\.com$/.test(t.hostname) ? tiktok : other)(t.href));
    }
    if (path === '/api/key') {
      const k = (u.searchParams.get('k') || '').trim(), d = (u.searchParams.get('d') || '').slice(0, 64);
      const ok = await allowed(k, d);
      return send(res, 200, { ok, link: process.env.TG_LINK ? process.env.TG_LINK.split('?')[0] + '?start=web' : '' });
    }
    // Ambil key lewat shortlink: harus mulai dari tombol di web, tunggu 20 detik, lalu kembali membawa CLAIM_CODE
    if (path === '/api/short') {
      const { SHORT_LINK = '', CLAIM_CODE } = process.env, c = u.searchParams.get('c');
      if (c === null) { const t = Date.now().toString(36); return send(res, 200, { link: CLAIM_CODE ? SHORT_LINK : '', donate: process.env.DONATE_LINK || '', render: !!process.env.RENDER_URL, admin: process.env.ADMIN_LINK || '', wa: (process.env.WA_NUMBER || '').replace(/\D/g, '').replace(/^0/, '62'), price: process.env.AM_PRICE || '', start: t + '.' + mac('start' + t) }); }
      const start = u.searchParams.get('t') || '', [t, sig] = start.split('.'), age = Date.now() - parseInt(t, 36);
      if (!CLAIM_CODE || c !== CLAIM_CODE || sig !== mac('start' + t) || !(age > 20000 && age < 18e5)) return send(res, 403, { error: 'Ambil key lewat tombol "Lewati link" di web, lalu selesaikan linknya.' });
      const devId = (u.searchParams.get('d') || '').slice(0, 64);
      if (!await claim('s' + start, devId)) return send(res, 403, { error: 'Link ini sudah dipakai. Ulangi dari tombol.' });
      // Satu key per perangkat per hari lewat shortlink; klaim ulang mengembalikan key yang sama.
      const sdk = 'sdev:' + devId + ':' + dayKey();
      let skey = devId && await redis('GET', sdk);
      if (!skey) { skey = newKey(); if (devId && await redis('SET', sdk, skey, 'NX') !== 'OK') skey = await redis('GET', sdk); if (devId) await redis('EXPIRE', sdk, 172800); }
      return send(res, 200, { key: skey });
    }
    // Kuota Bypass HD: 3 per perangkat per hari (WIB), dengan batas tambahan per IP
    if (path === '/api/bg') { // tiket Hapus BG di server panel, tanpa key, dibatasi per jaringan
      const { RENDER_URL = '', RENDER_SECRET = '' } = process.env;
      if (!RENDER_URL || RENDER_SECRET.length < 24) return send(res, 200, { url: '' });
      const url = RENDER_URL.replace(/\/$/, '');
      if (u.searchParams.has('peek')) return send(res, 200, { url });
      if (!await allowed((u.searchParams.get('k') || '').trim(), (u.searchParams.get('d') || '').slice(0, 64))) return send(res, 403, { error: 'Key tidak berlaku. Ambil key baru.' });
      const bk = 'bg:' + ip + ':' + dayKey(), n = await redis('INCR', bk); await redis('EXPIRE', bk, 172800);
      if (n > 30) return send(res, 429, { error: 'Batas AI server hari ini sudah habis.' });
      const t = (Date.now() + 3e5) + '.' + crypto.randomBytes(8).toString('hex');
      return send(res, 200, { url, ticket: t + '.' + crypto.createHmac('sha256', RENDER_SECRET).update('bg:' + t).digest('base64url') });
    }
    if (path === '/api/ticket') {
      const { RENDER_URL = '', RENDER_SECRET = '' } = process.env;
      if (!RENDER_URL || RENDER_SECRET.length < 24) return send(res, 200, { url: '' });
      const k = (u.searchParams.get('k') || '').trim(), d = (u.searchParams.get('d') || '').slice(0, 64);
      if (!await allowed(k, d)) return send(res, 403, { error: 'Key tidak berlaku. Ambil key baru.' });
      if (!owner(k)) { // Tiket render dibatasi 3x per perangkat per hari, sama dengan jatah fitur.
        // (Sebelumnya 9x: jatah habis pun masih bisa render 9 video lewat server.)
        // Batas tambahan per IP supaya ganti perangkat/key tidak langsung mereset jatah.
        const tk = 'tk:' + d + ':' + dayKey(), n = await redis('INCR', tk); await redis('EXPIRE', tk, 172800);
        if (n > 3) return send(res, 429, { error: 'Jatah proses server 3x hari ini sudah habis. Reset jam 00.00 WIB.' });
        const tki = 'tkip:' + ip + ':' + dayKey(), m = await redis('INCR', tki); await redis('EXPIRE', tki, 172800);
        if (m > 6) return send(res, 429, { error: 'Jatah proses server jaringan ini sudah habis. Coba lagi besok.' });
      }
      const t = (Date.now() + 6e5) + '.' + crypto.randomBytes(8).toString('hex');
      return send(res, 200, { url: RENDER_URL.replace(/\/$/, ''), ticket: t + '.' + crypto.createHmac('sha256', RENDER_SECRET).update(t).digest('base64url') });
    }
    if (path === '/api/use') {
      const k = (u.searchParams.get('k') || '').trim(), d = (u.searchParams.get('d') || '').slice(0, 64);
      if (!await allowed(k, d)) return send(res, 403, { error: 'Key tidak berlaku. Ambil key baru.' });
      if (owner(k)) return send(res, 200, { left: 99 });
      const day = new Date(Date.now() + 7 * 36e5).toISOString().slice(0, 10), ft = ['foto', 'bg'].includes(u.searchParams.get('f')) ? u.searchParams.get('f') + ':' : '', dk = 'use:' + ft + d + ':' + day, ik = 'ip:' + ft + ip + ':' + day;
      if (u.searchParams.has('peek')) return send(res, 200, { left: Math.max(0, 3 - Number(await redis('GET', dk) || 0)) });
      const n = await redis('INCR', dk); await redis('EXPIRE', dk, 172800);
      if (n > 3) return send(res, 429, { error: 'Jatah 3x hari ini sudah habis. Reset jam 00.00 WIB.' });
      const m = await redis('INCR', ik); await redis('EXPIRE', ik, 172800);
      if (m > 6) return send(res, 429, { error: 'Jatah jaringan ini sudah habis. Coba lagi besok.' });
      return send(res, 200, { left: 3 - n });
    }
    // Cari preset: hanya link yang benar-benar tertulis di deskripsi atau komentar
    if (path === '/api/preset') {
      const t = checkUrl(u.searchParams.get('url'));
      if (!/(^|\.)tiktok\.com$/.test(t.hostname)) throw new Error('Masukkan link TikTok');
      const tik = async p => (await fetch('https://www.tikwm.com/api/' + p, { signal: AbortSignal.timeout(20000) })).json();
      // Tanpa cursor: deskripsi. Dengan cursor: satu halaman komentar (dipanggil bergantian oleh browser)
      const found = new Map(), author = u.searchParams.get('author'), scan = (from, text, mine = true) => {
        for (const line of String(text || '').split('\n')) {
          for (const m of line.matchAll(/https?:\/\/[^\s"'<>]+|(?:alightcreative\.com|alight\.link|drive\.google\.com|mediafire\.com|sfile\.mobi|sfl\.gl)\/[^\s"'<>]+/gi)) {
            const link = (/^http/i.test(m[0]) ? m[0] : 'https://' + m[0]).replace(/[),.\]]+$/, '');
            if (/tiktok\.com/i.test(link)) continue;
            const am = /alight(creative\.com|\.link)/i.test(link);
            const type = /whatsapp\.com\/channel/i.test(link) ? 'wa' : /xml/i.test(line) ? 'xml' : am ? 'am' : /drive\.google|mediafire|sfile/i.test(link) ? 'file' : 'link';
            const kind = { wa: 'Saluran WhatsApp', xml: 'Preset XML', am: /5\s?(mb|embe)/i.test(line) ? 'Preset 5 MB' : 'Preset Alight Motion', file: 'File preset', link: 'Link lain (cek isinya)' }[type];
            if (type === 'wa' && !mine) continue; // saluran hanya dari pembuat video
            found.set(link, { kind, type, url: link, from });
          }
        }
      };
      const cursor = u.searchParams.get('cursor'), reply = u.searchParams.get('reply'), user = u.searchParams.get('user');
      if (user) {
        const j = await tik('user/info?unique_id=' + encodeURIComponent(user.slice(0, 40)));
        const bio = j.data?.user || {};
        scan('bio pembuat', (bio.signature || '') + '\n' + (bio.bioLink?.link || ''));
        return send(res, 200, { links: [...found.values()] });
      }
      if (reply) {
        const j = await tik('comment/reply?count=30&video_id=' + encodeURIComponent(u.searchParams.get('vid')) + '&comment_id=' + encodeURIComponent(reply));
        for (const x of j.data?.comments || []) scan('balasan komentar', x.text, !!author && x.user?.unique_id === author);
        return send(res, 200, { links: [...found.values()] });
      }
      if (cursor === null) {
        const j = await tik('?url=' + encodeURIComponent(t.href));
        if (j.code !== 0 || !j.data) throw new Error('TikWM: ' + (j.msg || 'video tidak ditemukan'));
        scan('deskripsi', j.data.title);
        return send(res, 200, { desc: j.data.title || '', vid: j.data.id, user: j.data.author?.unique_id || '', links: [...found.values()] });
      }
      const c = await tik('comment/list?count=50&cursor=' + (Number(cursor) || 0) + '&url=' + encodeURIComponent(t.href));
      const list = c.data?.comments;
      if (!list) throw new Error('Komentar tidak bisa dibaca: ' + (c.msg || 'TikWM tidak memberi data'));
      for (const x of list) scan('komentar', x.text, !!author && x.user?.unique_id === author);
      const word = /preset|xml|5\s?(mb|embe)|alight|disini|saluran/i;
      const threads = list.filter(x => (x.reply_total ?? x.reply_count) > 0).map(x => ({ id: x.id ?? x.comment_id, score: (x.user?.unique_id === author ? 2 : 0) + (word.test(x.text) ? 1 : 0) })).filter(x => x.id);
      return send(res, 200, { threads, links: [...found.values()], count: list.length, next: c.data.cursor, more: !!(c.data.hasMore ?? c.data.has_more),
        mentions: list.map(x => String(x.text || '')).filter(x => /preset|xml|5\s?(mb|embe)|alight/i.test(x)).slice(0, 5) });
    }
    if (path === '/api/bypass') return send(res, 200, await bypass(u.searchParams.get('url')));
    if (file) {
      const d = u.searchParams.get('d') || '';
      if (mac(d) !== u.searchParams.get('s') && (await stat('link_palsu'), true)) return send(res, 403, { error: 'Link tidak sah' });
      const [src, name, exp] = JSON.parse(Buffer.from(d, 'base64url'));
      if (Date.now() > exp) return send(res, 410, { error: 'Link kedaluwarsa, cek ulang' });
      const r = await get(src, req.headers.range ? { Range: req.headers.range } : {});
      if (r.statusCode >= 300) { r.resume(); return send(res, 502, { error: 'Sumber menolak: HTTP ' + r.statusCode }); }
      const h = { 'Content-Disposition': `attachment; filename="${name}"` };
      for (const k of ['content-type', 'content-length', 'content-range', 'accept-ranges']) if (r.headers[k]) h[k] = r.headers[k];
      res.writeHead(r.statusCode, h); res.on('close', () => r.destroy()); r.on('error', () => res.destroy()); return r.pipe(res);
    }
    send(res, 404, { error: 'Tidak ditemukan' });
  } catch (e) {
    if (/tidak diizinkan|ditolak/.test(e.message)) await stat('akses_internal_ditolak');
    else { await stat('error'); await note(String(req.url).split('?')[0] + ' ' + (new URL(req.url, 'http://x').searchParams.get('route') || '') + ': ' + e.message); }
    send(res, 400, { error: e.message });
  }
};
