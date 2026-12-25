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
  return !!sig && sig === mac('key' + exp + '-' + rnd).replace(/[-_]/g, 'x').slice(0, 12) && Date.now() < parseInt(exp, 36);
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
      const text = m.text.startsWith('/key')
        ? 'Key Bypass HD kamu (berlaku 24 jam). Tap untuk menyalin:\n\n<code>' + newKey() + '</code>'
        : 'Halo! Ini bot resmi SaveKit.\n\nBot ini membagikan key untuk fitur Bypass HD. Tiap key berbeda dan berlaku 24 jam.\n\nTekan tombol /key di bawah, salin key-nya, lalu tempel di web SaveKit.';
      return send(res, 200, { method: 'sendMessage', chat_id: m.chat.id, text, parse_mode: 'HTML', reply_markup: { keyboard: [[{ text: '/key' }]], resize_keyboard: true, is_persistent: true } });
    }
    const ip = (TRUST_PROXY && req.headers['x-forwarded-for']?.split(',').pop().trim()) || req.socket.remoteAddress;
    const file = path === '/api/file', key = ip + file, n = (hits.get(key) || 0) + 1; hits.set(key, n);
    if (n > (file ? 120 : 20)) return send(res, 429, { error: 'Terlalu banyak permintaan. Coba lagi 1 menit.' });
    if (path === '/api/info') {
      const t = checkUrl(u.searchParams.get('url'));
      return send(res, 200, await (/(^|\.)tiktok\.com$/.test(t.hostname) ? tiktok : other)(t.href));
    }
    if (path === '/api/key') {
      const keys = (process.env.HD_KEY || '').split(',').map(x => x.trim()).filter(Boolean);
      return send(res, 200, { ok: (!keys.length && !process.env.TG_SECRET) || keys.includes((u.searchParams.get('k') || '').trim()) || validKey((u.searchParams.get('k') || '').trim()), link: process.env.TG_LINK ? process.env.TG_LINK.split('?')[0] + '?start=web' : '' });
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
