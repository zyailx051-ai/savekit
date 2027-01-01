const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto'), { spawn } = require('child_process');
// Isi file .env (NAMA=nilai) kalau panel tidak punya menu variabel
try { for (const l of fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split('\n')) { const m = l.match(/^(\w+)=(.*)$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim(); } } catch {}
const { RENDER_SECRET = '', SITE = 'https://savekit-eight.vercel.app' } = process.env;
if (RENDER_SECRET.length < 24) throw new Error('RENDER_SECRET minimal 24 karakter');
const DIR = path.join(__dirname, 'tmp'); fs.rmSync(DIR, { recursive: true, force: true }); fs.mkdirSync(DIR);
const jobs = new Map(), used = new Set(), queue = []; let busy = false;
const file = (id, x) => path.join(DIR, id + x);
function drop(id) { const j = jobs.get(id); if (!j) return; j.proc?.kill('SIGKILL'); jobs.delete(id); for (const x of ['.in', '.mp4', '.png', '.up']) fs.rm(file(id, x), () => {}); }
setInterval(() => { for (const [id, j] of jobs) if (Date.now() - j.at > 30 * 60000) drop(id); }, 60000);
function next() {
  if (busy) return; const id = queue.shift(); if (!id) return; const j = jobs.get(id); if (!j) return next();
  busy = true; j.state = 'proses';
  const nick = j.nick, limit = nick ? 1800 : 600;
  const video = nick ? ['-crf', '22'] : j.tiktok
    ? ['-vf', "fps=30,scale='if(gt(iw,ih),-2,720)':'if(gt(iw,ih),720,-2)':flags=lanczos,unsharp=5:5:0.5", '-b:v', '8785k', '-maxrate', '17570k', '-bufsize', '17570k']
    : ['-vf', "scale='if(gt(iw,ih),-2,max(1080,iw))':'if(gt(iw,ih),max(1080,ih),-2)':flags=lanczos,unsharp=5:5:0.5", '-fpsmax', '30', '-crf', '18'];
  const p = j.proc = spawn('ffmpeg', ['-y', '-protocol_whitelist', 'file,pipe', '-i', file(id, '.in'), ...(nick ? ['-protocol_whitelist', 'file,pipe', '-f', 'png_pipe', '-i', file(id, '.png'), '-filter_complex', `[0:v]fps=30,${nick.cut ? `select='${nick.cut}',setpts=N/30/TB,` : ''}scale=${nick.w}:${nick.h},setsar=1[v];[v][1:v]overlay=0:0,format=yuv420p[o]`, '-map', '[o]', '-map', '0:a:0?', ...(nick.cut ? ['-af', `aselect='${nick.cut}',asetpts=N/SR/TB`] : [])] : []), '-t', String(limit), ...video, '-c:v', 'libx264', '-preset', 'veryfast', '-profile:v', 'main', '-bf', '2', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-movflags', '+faststart', '-threads', '4', '-progress', 'pipe:1', '-nostats', file(id, '.mp4')]);
  let total = 0, done = false;
  p.stderr.on('data', d => { const m = String(d).match(/Duration: (\d+):(\d+):([\d.]+)/); if (m) total = Math.min(limit, m[1] * 3600 + m[2] * 60 + +m[3]); });
  p.stdout.on('data', d => { const m = String(d).match(/out_time_us=(\d+)/); if (m) j.at = Date.now(); if (m && total) j.progress = Math.min(.99, m[1] / 1e6 / total); });
  const end = code => { if (done) return; done = true; j.state = code === 0 ? 'selesai' : 'gagal'; j.progress = 1; fs.rm(file(id, '.in'), () => {}); fs.rm(file(id, '.png'), () => {}); j.at = Date.now(); busy = false; next(); };
  p.on('close', end); p.on('error', () => end(1));
}
function ticketOk(t = '') {
  const [exp, nonce, sig] = t.split('.'), good = crypto.createHmac('sha256', RENDER_SECRET).update(exp + '.' + nonce).digest('base64url');
  return !!sig && sig.length === good.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good)) && Date.now() < exp && !used.has(nonce) && !!used.add(nonce);
}
http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', SITE); res.setHeader('Access-Control-Allow-Headers', 'content-type'); res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE');
  const send = (c, o) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (req.method === 'OPTIONS') return send(204, {});
  const u = new URL(req.url, 'http://x'), [, route, id] = u.pathname.split('/');
  if (route === 'upload' && req.method === 'POST') {
    if (jobs.size >= 6) return send(503, { error: 'Server sedang penuh, coba beberapa menit lagi' });
    if (!ticketOk(u.searchParams.get('t'))) return send(403, { error: 'Tiket tidak berlaku' });
    const mode = u.searchParams.get('mode'), w = +u.searchParams.get('w'), h = +u.searchParams.get('h');
    const even = n => Number.isInteger(n) && n >= 2 && n <= 1920 && n % 2 === 0;
    if (mode === '3' && !(even(w) && even(h))) return send(400, { error: 'Ukuran tidak didukung' });
    const parts = (u.searchParams.get('cut') || '').split(',').filter(Boolean);
    if (parts.length > 50 || !parts.every(p => /^\d{1,5}\.\d{3}-\d{1,5}\.\d{3}$/.test(p))) return send(400, { error: 'Potongan tidak valid' });
    const cut = parts.map(p => `between(t,${p.replace('-', ',')})`).join('+');
    const jid = crypto.randomBytes(16).toString('hex'), raw = file(jid, mode === '3' ? '.up' : '.in'), out = fs.createWriteStream(raw);
    jobs.set(jid, { state: 'upload', progress: 0, at: Date.now(), tiktok: mode === '2', nick: mode === '3' ? { w, h, cut } : null });
    let size = 0; req.on('data', d => { const j = jobs.get(jid); if (j) j.at = Date.now(); if ((size += d.length) > 200 * 1048576) req.destroy(); });
    req.on('aborted', () => { out.destroy(); drop(jid); });
    const bytes = (f, pos, n) => { const b = Buffer.alloc(n), fd = fs.openSync(f, 'r'); fs.readSync(fd, b, 0, n, pos); fs.closeSync(fd); return b; };
    const bad = msg => { drop(jid); send(400, { error: msg }); };
    const ready = () => {
      // Hanya MP4/MOV/WebM, supaya berkas playlist tidak bisa dipakai membaca berkas server
      const x = bytes(file(jid, '.in'), 0, 12);
      if (x.toString('latin1', 4, 8) !== 'ftyp' && x.readUInt32BE(0) !== 0x1a45dfa3) return bad('Format video tidak didukung');
      jobs.get(jid).state = 'antre'; queue.push(jid); send(200, { id: jid, cut: !!cut }); next();
    };
    req.pipe(out).on('finish', () => {
      if (!jobs.has(jid)) return;
      if (mode !== '3') return ready();
      const n = bytes(raw, 0, 4).readUInt32BE(0);
      if (n < 8 || n > 8 * 1048576 || n + 16 > size || bytes(raw, 4, 4).readUInt32BE(0) !== 0x89504e47) return bad('Data teks tidak valid');
      fs.writeFileSync(file(jid, '.png'), bytes(raw, 4, n));
      fs.createReadStream(raw, { start: 4 + n }).pipe(fs.createWriteStream(file(jid, '.in'))).on('finish', () => { fs.rm(raw, () => {}); if (jobs.has(jid)) ready(); });
    });
    return;
  }
  const j = jobs.get(id);
  if (!j) return send(404, { error: 'Tidak ditemukan' });
  if (req.method === 'DELETE') { drop(id); return send(200, {}); }
  if (route === 'status') return send(200, { state: j.state, progress: j.progress });
  if (route === 'file' && j.state === 'selesai') { res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': fs.statSync(file(id, '.mp4')).size }); return fs.createReadStream(file(id, '.mp4')).pipe(res); }
  send(404, { error: 'Belum siap' });
}).listen(process.env.SERVER_PORT || process.env.PORT || 3000, '0.0.0.0', () => console.log('SaveKit render server jalan'));
