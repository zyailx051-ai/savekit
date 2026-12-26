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
async function musicaldown(url) {
  const { Downloader } = require('@tobyg74/tiktok-api-dl');
  const j = await Promise.race([Downloader(url, { version: 'v3' }), new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 20000).unref())]);
  const d = j?.result;
  if (j?.status !== 'success' || !d) throw new Error(j?.message || 'gagal');
  const items = [], id = Date.now();
  const add = (label, x, ext, extra) => typeof x === 'string' && x.startsWith('http') && items.push({ label, href: link(x, `tiktok-${id}-${items.length}.${ext}`), ...extra });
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
  const add = (label, x, ext, extra) => x && items.push({ label, href: link(abs(x), `tiktok-${d.id}-${items.length}.${ext}`), ...extra });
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
const owner = k => (process.env.HD_KEY || '').split(',').map(x => x.trim()).filter(Boolean).includes(k);
const allowed = async (k, d) => owner(k) || (validKey(k) && claim(k, d, Date.now() < parseInt(k.split('-')[0], 36)));
// Kuis bot: soal aktif dan poin disimpan di Redis. [poin, soal, jawaban yang diterima]
const kb = rows => ({ keyboard: rows.map(r => r.map(text => ({ text }))), resize_keyboard: true, is_persistent: true });
const MENU = [['/kuis', '/poin'], ['/key']];
const CAPS = 'Malaysia=Kuala Lumpur,Thailand=Bangkok,Vietnam=Hanoi,Filipina=Manila,Kamboja=Phnom Penh,Laos=Vientiane,Myanmar=Naypyidaw,Brunei=Bandar Seri Begawan,Timor Leste=Dili,Jepang=Tokyo,Korea Selatan=Seoul,Korea Utara=Pyongyang,Tiongkok=Beijing,Mongolia=Ulan Bator|Ulaanbaatar,India=New Delhi,Pakistan=Islamabad,Bangladesh=Dhaka,Nepal=Kathmandu,Bhutan=Thimphu,Maladewa=Male,Afganistan=Kabul,Iran=Teheran|Tehran,Irak=Baghdad,Suriah=Damaskus,Lebanon=Beirut,Yordania=Amman,Arab Saudi=Riyadh,Yaman=Sanaa,Oman=Muscat|Muskat,Uni Emirat Arab=Abu Dhabi,Qatar=Doha,Bahrain=Manama,Turki=Ankara,Uzbekistan=Tashkent,Azerbaijan=Baku,Georgia=Tbilisi,Armenia=Yerevan,Mesir=Kairo|Cairo,Libya=Tripoli,Tunisia=Tunis,Aljazair=Algiers|Aljir,Maroko=Rabat,Sudan=Khartoum,Etiopia=Addis Ababa,Kenya=Nairobi,Uganda=Kampala,Rwanda=Kigali,Somalia=Mogadishu,Senegal=Dakar,Mali=Bamako,Ghana=Accra,Nigeria=Abuja,Kamerun=Yaounde,Angola=Luanda,Zambia=Lusaka,Zimbabwe=Harare,Mozambik=Maputo,Madagaskar=Antananarivo,Namibia=Windhoek,Botswana=Gaborone,Inggris=London,Irlandia=Dublin,Prancis=Paris,Jerman=Berlin,Italia=Roma|Rome,Spanyol=Madrid,Portugal=Lisbon|Lisabon,Belgia=Brussel|Brussels,Austria=Wina|Vienna,Polandia=Warsawa,Ceko=Praha,Slovakia=Bratislava,Hungaria=Budapest,Rumania=Bukares|Bucharest,Bulgaria=Sofia,Serbia=Beograd|Belgrade,Kroasia=Zagreb,Slovenia=Ljubljana,Albania=Tirana,Yunani=Athena,Denmark=Kopenhagen|Copenhagen,Norwegia=Oslo,Swedia=Stockholm,Finlandia=Helsinki,Islandia=Reykjavik,Estonia=Tallinn,Latvia=Riga,Lituania=Vilnius,Belarus=Minsk,Ukraina=Kyiv|Kiev,Rusia=Moskow|Moscow,Kanada=Ottawa,Meksiko=Mexico City,Kuba=Havana,Peru=Lima,Cile=Santiago,Argentina=Buenos Aires,Brasil=Brasilia,Kolombia=Bogota,Ekuador=Quito'.split(',').map(x => x.split('='));
const PAIRS = []; for (let i = 3; i <= 30; i++) for (let j = i; j <= 30; j++) PAIRS.push([i, j]);
const TOTAL = 1500;
// 200 soal ibu kota + 1300 soal hitungan; nomor soal selalu menghasilkan soal yang sama
function soal(n) {
  if (n < 200) {
    const [country, cap] = CAPS[n % 100];
    return n < 100 ? [20, 'Apa ibu kota ' + country + '?', cap.toLowerCase().split('|')] : [30, cap.split('|')[0] + ' adalah ibu kota negara apa?', [country.toLowerCase()]];
  }
  const m = n - 200, q = m >> 2, type = m % 4;
  const make = (point, text, ans) => [point, 'Berapa ' + text + '?', [String(ans)], true];
  if (type === 0) { const a = 12 + q, b = 7 + q * 7 % 50; return make(10, a + ' + ' + b, a + b); }
  if (type === 1) { const a = 60 + q, b = 3 + q * 5 % 47; return make(10, a + ' - ' + b, a - b); }
  if (type === 2) { const [a, b] = PAIRS[q]; return make(20, a + ' x ' + b, a * b); }
  const d = 3 + q % 17, r = 4 + Math.floor(q / 17); return make(30, d * r + ' : ' + d, r);
}
async function game(t, id) {
  const msg = text => ({ method: 'sendMessage', text, reply_markup: kb(MENU) });
  const cmd = t.split(/[ @]/)[0], qk = 'quiz:' + id, sk = 'score:' + id;
  if (cmd === '/poin') return msg('Total poin kamu: ' + (await redis('GET', sk) || 0));
  if (cmd === '/kuis') {
    // Tiap chat melewati semua 1500 soal dulu sebelum ada yang terulang
    const n = await redis('INCR', 'n:' + id), i = (Math.abs(id) + n * 1009) % TOTAL, [point, text] = soal(i);
    await redis('SET', qk, i + ':' + Date.now(), 'EX', 3600);
    return msg('KUIS ' + ((n - 1) % TOTAL + 1) + '/' + TOTAL + ' (' + point + ' poin)\n\n' + text + '\n\nWaktu 60 detik. Ketik jawabanmu!');
  }
  if (t.startsWith('/')) return null;
  const cur = await redis('GET', qk);
  if (!cur) return null;
  const [i, start] = cur.split(':').map(Number), [point, , keys, numeric] = soal(i);
  if (Date.now() - start > 60000) { await redis('DEL', qk); return msg('Waktu habis! Jawabannya: ' + keys[0] + '.\n\nKetik /kuis buat main lagi.'); }
  const words = t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const nums = words.match(/\d+/g) || [];
  if (words.split(' ').length > 6 || !(numeric ? nums.length === 1 && nums[0] === keys[0] : keys.some(k => (' ' + words + ' ').includes(' ' + k + ' ')))) return msg('Belum tepat, coba lagi! Sisa ' + Math.ceil((60000 - (Date.now() - start)) / 1000) + ' detik.');
  if (await redis('DEL', qk) !== 1) return msg('Soal ini sudah terjawab. Ketik /kuis.');
  return msg('Benar! +' + point + ' poin. Total: ' + await redis('INCRBY', sk, point) + '\n\nKetik /kuis buat soal berikutnya.');
}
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
      const m = up.message;
      if (!m?.text || m.chat.type !== 'private') return send(res, 200, {});
      const g = await game(m.text, m.chat.id);
      if (g) return send(res, 200, { chat_id: m.chat.id, ...g });
      const reply = { chat_id: m.chat.id, parse_mode: 'HTML', reply_markup: kb(MENU) };
      if (m.text.startsWith('/key')) return send(res, 200, { method: 'sendMessage', ...reply, text: 'Key Bypass HD kamu (permanen untuk 1 HP, aktifkan dalam 24 jam). Tap untuk menyalin:\n\n<code>' + newKey() + '</code>' });
      const web = 'https://' + req.headers.host;
      return send(res, 200, { method: 'sendPhoto', ...reply, photo: web + '/bot.jpg', caption: `<b>Halo, selamat datang di SaveKit!</b>

Kotak alat buat kamu yang suka bikin konten:

📥 <b>Downloader</b>: simpan video TikTok tanpa watermark, foto slideshow, dan MP3.
🔗 <b>Bypass Link</b>: cek tujuan asli shortlink.
🎮 <b>Nick FF</b>: tulis nick di mentahan, atur posisi, ukuran, dan warna.
🎬 <b>Bypass HD</b>: siapkan video 60 FPS langsung di HP, tanpa diunggah.

🧠 <b>Kuis</b>: ketik /kuis, jawab dalam 60 detik, kumpulin poin.

Tekan /key buat ambil key Bypass HD (permanen, 3x proses per hari).

Web: ${web}` });
    }
    const ip = (TRUST_PROXY && req.headers['x-forwarded-for']?.split(',').pop().trim()) || req.socket.remoteAddress;
    const file = path === '/api/file', key = ip + file, n = (hits.get(key) || 0) + 1; hits.set(key, n);
    if (n > (file ? 120 : 20)) return send(res, 429, { error: 'Terlalu banyak permintaan. Coba lagi 1 menit.' });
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
      if (c === null) { const t = Date.now().toString(36); return send(res, 200, { link: CLAIM_CODE ? SHORT_LINK : '', start: t + '.' + mac('start' + t) }); }
      const start = u.searchParams.get('t') || '', [t, sig] = start.split('.'), age = Date.now() - parseInt(t, 36);
      if (!CLAIM_CODE || c !== CLAIM_CODE || sig !== mac('start' + t) || !(age > 20000 && age < 18e5)) return send(res, 403, { error: 'Ambil key lewat tombol "Lewati link" di web, lalu selesaikan linknya.' });
      if (!await claim('s' + start, (u.searchParams.get('d') || '').slice(0, 64))) return send(res, 403, { error: 'Link ini sudah dipakai. Ulangi dari tombol.' });
      return send(res, 200, { key: newKey() });
    }
    // Kuota Bypass HD: 3 per perangkat per hari (WIB), dengan batas tambahan per IP
    if (path === '/api/use') {
      const k = (u.searchParams.get('k') || '').trim(), d = (u.searchParams.get('d') || '').slice(0, 64);
      if (!await allowed(k, d)) return send(res, 403, { error: 'Key tidak berlaku. Ambil key baru.' });
      if (owner(k)) return send(res, 200, { left: 99 });
      const day = new Date(Date.now() + 7 * 36e5).toISOString().slice(0, 10), dk = 'use:' + d + ':' + day, ik = 'ip:' + ip + ':' + day;
      if (u.searchParams.has('peek')) return send(res, 200, { left: Math.max(0, 3 - Number(await redis('GET', dk) || 0)) });
      const n = await redis('INCR', dk); await redis('EXPIRE', dk, 172800);
      if (n > 3) return send(res, 429, { error: 'Jatah 3x hari ini sudah habis. Reset jam 00.00 WIB.' });
      const m = await redis('INCR', ik); await redis('EXPIRE', ik, 172800);
      if (m > 9) return send(res, 429, { error: 'Jatah jaringan ini sudah habis. Coba lagi besok.' });
      return send(res, 200, { left: 3 - n });
    }
    if (path === '/api/bypass') return send(res, 200, await bypass(u.searchParams.get('url')));
    if (file) {
      const d = u.searchParams.get('d') || '';
      if (mac(d) !== u.searchParams.get('s')) return send(res, 403, { error: 'Link tidak sah' });
      const [src, name, exp] = JSON.parse(Buffer.from(d, 'base64url'));
      if (Date.now() > exp) return send(res, 410, { error: 'Link kedaluwarsa, cek ulang' });
      const r = await get(src, req.headers.range ? { Range: req.headers.range } : {});
      if (r.statusCode >= 300) { r.resume(); return send(res, 502, { error: 'Sumber menolak: HTTP ' + r.statusCode }); }
      const h = { 'Content-Disposition': `attachment; filename="${name}"` };
      for (const k of ['content-type', 'content-length', 'content-range', 'accept-ranges']) if (r.headers[k]) h[k] = r.headers[k];
      res.writeHead(r.statusCode, h); res.on('close', () => r.destroy()); r.on('error', () => res.destroy()); return r.pipe(res);
    }
    send(res, 404, { error: 'Tidak ditemukan' });
  } catch (e) { send(res, 400, { error: e.message }); }
};
