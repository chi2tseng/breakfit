// Self-hosted BreakFit (NAS / Docker): serves web-dist/ and keeps the training record on this
// machine, so every device that opens the site shares it. Zero dependencies, Node 18+.
//   node server.mjs
//   PORT (8790)  HOST (0.0.0.0)  BREAKFIT_DATA (./data)  BREAKFIT_WEB (./web-dist)
//   GOOGLE_CLIENT_ID  Google OAuth client id (Web application). Set → Google sign-in, one record per
//                     account (data/users/<id>/data.json). Unset → no sign-in, one shared data/data.json.
//   BREAKFIT_ALLOW    comma-separated e-mails allowed to sign in (empty = any Google account)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(process.env.BREAKFIT_WEB || path.join(path.dirname(fileURLToPath(import.meta.url)), 'web-dist'));
const DATA_DIR = path.resolve(process.env.BREAKFIT_DATA || 'data');
const PORT = Number(process.env.PORT) || 8790;
const GCID = process.env.GOOGLE_CLIENT_ID || '';
const ALLOW = (process.env.BREAKFIT_ALLOW || '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.mp4': 'video/mp4', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
};

fs.mkdirSync(DATA_DIR, { recursive: true });

// ---------- sessions: a signed { u: google sub, x: expiry } ----------
let secret;
function getSecret() {
  if (secret) return secret;
  const f = path.join(DATA_DIR, '.secret');
  if (!fs.existsSync(f)) fs.writeFileSync(f, randomBytes(32).toString('hex'), { mode: 0o600 });
  return (secret = fs.readFileSync(f, 'utf8'));
}
const sign = (s) => createHmac('sha256', getSecret()).update(s).digest('base64url');
function makeSession(u) {
  const b = Buffer.from(JSON.stringify({ u, x: Date.now() + 180 * 864e5 })).toString('base64url');
  return `${b}.${sign(b)}`;
}
function checkSession(auth) {
  const [b, s] = String(auth || '').replace(/^Bearer /, '').split('.');
  if (!b || !s) return null;
  const a = Buffer.from(s);
  const c = Buffer.from(sign(b));
  if (a.length !== c.length || !timingSafeEqual(a, c)) return null;
  try { const o = JSON.parse(Buffer.from(b, 'base64url')); return o.x > Date.now() && /^[\w-]{1,64}$/.test(o.u) ? o.u : null; } catch (_) { return null; }
}

async function verifyGoogle(credential) {
  // GOOGLE_CLIENT_ID=test: local test mode only ('test:<email>'); real Google sign-in cannot work with it
  if (GCID === 'test') { const m = /^test:([\w.@+-]+)$/.exec(credential); return m ? { sub: `t${Buffer.from(m[1]).toString('hex').slice(0, 40)}`, email: m[1], name: m[1] } : null; }
  const r = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`);
  const t = r.ok ? await r.json() : {};
  if (t.aud !== GCID || String(t.email_verified) !== 'true' || !t.sub || !t.email) return null;
  return { sub: String(t.sub), email: String(t.email).toLowerCase(), name: t.name || t.email, picture: t.picture };
}

function readBody(req, max) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => { size += c.length; if (size > max) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function api(req, res, p) {
  const send = (status, body, type) => {
    res.writeHead(status, { 'X-BreakFit': '1', 'Cache-Control': 'no-store', ...(type ? { 'Content-Type': type } : {}) });
    res.end(body);
  };
  const json = (status, o) => send(status, JSON.stringify(o), 'application/json');

  if (p === '/api/config') return json(200, { google: GCID || null });
  if (p === '/api/login' && req.method === 'POST') {
    if (!GCID) return json(503, { error: 'no sign-in on this server' });
    let cred;
    try { cred = JSON.parse(await readBody(req, 1e5)).credential; } catch (_) { return json(400, { error: 'bad request' }); }
    const g = await verifyGoogle(String(cred || '')).catch(() => null);
    if (!g) return json(401, { error: 'sign-in failed' });
    if (ALLOW.length && !ALLOW.includes(g.email)) return json(403, { error: 'not allowed' });
    return json(200, { session: makeSession(g.sub), email: g.email, name: g.name, picture: g.picture || null });
  }
  if (p !== '/api/data') return json(404, { error: 'not found' });

  let dir = DATA_DIR;
  if (GCID) {
    const uid = checkSession(req.headers.authorization);
    if (!uid) return json(401, { error: 'unauthorized' });
    dir = path.join(DATA_DIR, 'users', uid);
  }
  const file = path.join(dir, 'data.json');
  if (req.method === 'GET') return fs.existsSync(file) ? send(200, fs.readFileSync(file), 'application/json') : send(204);
  if (req.method !== 'PUT') return send(405);
  let text;
  try {
    text = await readBody(req, 20e6);
    const d = JSON.parse(text);
    if (!d || typeof d !== 'object' || !d.days || typeof d.days !== 'object') throw new Error('not a BreakFit data file');
  } catch (e) { return send(400, String(e.message)); }
  fs.mkdirSync(dir, { recursive: true });
  // one copy per day, so a bad write from any device can be undone by hand
  const bak = path.join(dir, `data-${new Date().toISOString().slice(0, 10)}.bak.json`);
  if (fs.existsSync(file) && !fs.existsSync(bak)) fs.copyFileSync(file, bak);
  fs.writeFileSync(`${file}.tmp`, text);
  fs.renameSync(`${file}.tmp`, file);
  return send(204);
}

function file(req, res, url) {
  let p = path.normalize(path.join(ROOT, decodeURIComponent(url.pathname)));
  if (p !== ROOT && !p.startsWith(ROOT + path.sep)) { res.writeHead(403); res.end(); return; }
  if (fs.existsSync(p) && fs.statSync(p).isDirectory()) p = path.join(p, 'index.html');
  if (!fs.existsSync(p)) { res.writeHead(404); res.end('Not found'); return; }
  const { size } = fs.statSync(p);
  const ext = path.extname(p);
  const head = {
    'Content-Type': TYPES[ext] || 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'X-Content-Type-Options': 'nosniff',
    // clips and fonts never change under the same name; pages and scripts follow the container's last pull
    'Cache-Control': /\.(mp4|woff2?|ttf)$/.test(ext) ? 'public, max-age=604800' : 'no-cache',
  };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m && (m[1] || m[2])) {
    const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start > end || start >= size) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); res.end(); return; }
    res.writeHead(206, { ...head, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
    if (req.method === 'HEAD') res.end(); else fs.createReadStream(p, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { ...head, 'Content-Length': size });
  if (req.method === 'HEAD') res.end(); else fs.createReadStream(p).pipe(res);
}

http.createServer((req, res) => {
  const fail = (e) => { if (!res.headersSent) res.writeHead(500); res.end(String(e && e.message)); };
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname.startsWith('/api/')) api(req, res, url.pathname).catch(fail); else file(req, res, url);
  } catch (e) { fail(e); }
}).listen(PORT, process.env.HOST || '0.0.0.0', () => console.log(`BreakFit: http://localhost:${PORT}  data: ${DATA_DIR}  sign-in: ${GCID ? 'Google' : 'off'}`));
