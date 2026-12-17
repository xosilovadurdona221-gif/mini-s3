'use strict';

/**
 * BulutS3 — HTTP server (qayta tiklangan).
 *
 * Arxivdagi server.js ichida server kodi emas, brauzer (frontend) kodi bor edi
 * (localStorage, document...), shuning uchun `npm start` ishlamas edi.
 * Bu fayl src/ dagi tayyor backend modullarini (auth, storage, billing, admin)
 * bitta node:http serverga ulaydi va public/ papkasini xizmat qiladi.
 *
 * Bundan tashqari, yangi dizayndagi sahifalar (dashboard.html, admin.html,
 * payment.html) chaqiradigan, lekin src/ da yo'q bo'lgan endpointlar uchun
 * kichik "moslik" (compat) qatlami qo'shilgan. Ular ham sessiya cookie'si
 * bilan himoyalangan.
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const { initDb, DATA_DIR, getServerCapacity } = require('./src/db');
const { generateId } = require('./src/crypto');
const { calculateUserQuota } = require('./src/pricing');
const {
  getAuthenticatedUser,
  getAuthenticatedAdmin,
  sendJson,
  readJsonBody,
} = require('./src/auth');
const { handleUserAuthRoutes } = require('./src/routes/userAuth');
const { handleStorageRoutes } = require('./src/routes/storage');
const { handleBillingRoutes } = require('./src/routes/billing');
const { handleAdminRoutes } = require('./src/routes/admin');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const MAX_UPLOAD_BYTES = 500 * 1024 * 1024;
const DEFAULT_BUCKETS = ['Mening rasmlarim', 'Videolarim', 'Hujjatlar'];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

const PAGE_ALIASES = {
  '/': 'index.html',
  '/dashboard': 'dashboard.html',
  '/admin': 'admin.html',
  '/payment': 'payment.html',
};

// ---------------------------------------------------------------------------
// Static files (path traversal himoyasi bilan)
// ---------------------------------------------------------------------------
function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  const rel = PAGE_ALIASES[pathname] || pathname.replace(/^\/+/, '');
  const filePath = path.resolve(PUBLIC_DIR, rel);
  if (!filePath.startsWith(PUBLIC_DIR + path.sep)) return false;

  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return false;
  }
  if (!stat.isFile()) return false;

  res.writeHead(200, {
    'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
    'Content-Length': stat.size,
    'X-Content-Type-Options': 'nosniff',
  });
  if (req.method === 'HEAD') return res.end(), true;
  fs.createReadStream(filePath).pipe(res);
  return true;
}

// ---------------------------------------------------------------------------
// Compat qatlami: yangi dashboard.html / admin.html / payment.html uchun
// Har bir foydalanuvchining fayllari data/uploads/<userId>/ ichida,
// ro'yxati esa data/uploads/<userId>/index.json da saqlanadi.
// ---------------------------------------------------------------------------
function userDir(userId) {
  const dir = path.join(UPLOADS_DIR, String(Number(userId)));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function loadIndex(userId) {
  const file = path.join(userDir(userId), 'index.json');
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return { buckets: [...DEFAULT_BUCKETS], files: [] };
  }
}

function saveIndex(userId, index) {
  fs.writeFileSync(path.join(userDir(userId), 'index.json'), JSON.stringify(index, null, 2));
}

function cleanName(value, max = 200) {
  return String(value || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, max);
}

async function handleCompatRoutes(db, req, res, pathname, query) {
  const isCompat =
    pathname === '/api/buckets' ||
    pathname === '/api/storage/upload' ||
    pathname === '/api/storage/files' ||
    pathname.startsWith('/api/storage/files/') ||
    pathname.startsWith('/api/storage/download/') ||
    pathname === '/api/admin/stats';
  if (!isCompat) return false;

  // Admin statistikasi (admin.html uchun) — admin sessiyasi talab qilinadi
  if (pathname === '/api/admin/stats') {
    const admin = getAuthenticatedAdmin(db, req);
    if (!admin) return sendJson(res, 401, { error: 'Administrator avtorizatsiyasi talab qilinadi' });
    const MBn = (b) => Math.round(Number(b) / 1024 / 1024);
    const nowIso = new Date().toISOString();
    const cap = getServerCapacity(db);
    const users = db
      .prepare('SELECT id, username, email, bonus_bytes, bonus_expires_at FROM users ORDER BY created_at DESC')
      .all();
    const ledger = db
      .prepare(
        `SELECT l.id, l.bytes, l.server_free_before, l.server_free_after, l.created_at,
                u.username, u.bonus_expires_at
         FROM bonus_ledger l JOIN users u ON u.id = l.user_id
         ORDER BY l.id DESC LIMIT 100`
      )
      .all();
    return sendJson(res, 200, {
      totalServerMB: MBn(cap.totalBytes),
      usersCount: users.length,
      activeBonusUsers: cap.activeBonusUsers,
      reservedBonusMB: MBn(cap.bonusBytes),
      soldPlansMB: MBn(cap.planBytes),
      remainingFreeMB: MBn(cap.freeBytes),
      users: users.map((u) => {
        const q = calculateUserQuota(db, u.id);
        const plan = q.activePlans.length ? q.activePlans.map((p) => p.plan_label).join(', ') : 'S3 Standard (Bonus)';
        const active = u.bonus_expires_at > nowIso;
        return { name: u.username, email: u.email, plan, bonusMB: active ? MBn(u.bonus_bytes) : 0, bonusActive: active };
      }),
      ledger: ledger.map((l) => ({
        id: l.id,
        username: l.username,
        deductedMB: MBn(l.bytes),
        beforeMB: MBn(l.server_free_before),
        afterMB: MBn(l.server_free_after),
        at: l.created_at,
        active: l.bonus_expires_at > nowIso,
        expiresAt: l.bonus_expires_at,
      })),
    });
  }

  const user = getAuthenticatedUser(db, req);
  if (!user) return sendJson(res, 401, { error: 'Avtorizatsiya talab qilinadi' });

  const index = loadIndex(user.id);

  if (pathname === '/api/buckets') {
    if (req.method === 'GET') return sendJson(res, 200, index.buckets);
    if (req.method === 'POST') {
      let body;
      try {
        body = await readJsonBody(req);
      } catch {
        return sendJson(res, 400, { error: "Noto'g'ri so'rov formati" });
      }
      const name = cleanName(body.name, 64);
      if (!name) return sendJson(res, 400, { error: 'Bucket nomi kerak' });
      if (!index.buckets.includes(name)) index.buckets.push(name);
      saveIndex(user.id, index);
      return sendJson(res, 201, { name });
    }
  }

  if (req.method === 'POST' && pathname === '/api/storage/upload') {
    const bucket = cleanName(query.get('bucket'), 64) || DEFAULT_BUCKETS[0];
    const name = cleanName(query.get('name')) || 'fayl';
    const encrypted = query.get('encrypted') === '1';
    let description = '';
    try {
      description = cleanName(decodeURIComponent(req.headers['x-description'] || ''), 500);
    } catch {}
    const mime = cleanName(req.headers['x-file-type'], 100) || 'application/octet-stream';

    const declared = Number(req.headers['content-length'] || 0);
    if (declared > MAX_UPLOAD_BYTES) return sendJson(res, 413, { error: 'Fayl 500 MB limitdan katta' });

    const quota = calculateUserQuota(db, user.id);
    const usedCompat = index.files.reduce((s, f) => s + f.size, 0);
    const free = quota.totalBytes - quota.usedBytes - usedCompat;
    if (declared > free) return sendJson(res, 413, { error: "Xotirada bo'sh joy yetarli emas" });

    const id = generateId();
    const dest = path.join(userDir(user.id), id + '.bin');
    const out = fs.createWriteStream(dest);
    let size = 0;
    let aborted = false;

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_UPLOAD_BYTES && !aborted) {
        aborted = true;
        out.destroy();
        fs.rm(dest, { force: true }, () => {});
        sendJson(res, 413, { error: 'Fayl 500 MB limitdan katta' });
        req.destroy();
      }
    });
    req.pipe(out);
    out.on('finish', () => {
      if (aborted) return;
      if (!index.buckets.includes(bucket)) index.buckets.push(bucket);
      index.files.push({ id, bucket, name, description, mime, size, encrypted, uploadedAt: new Date().toISOString() });
      saveIndex(user.id, index);
      sendJson(res, 201, { id, name, size });
    });
    out.on('error', () => {
      if (!aborted) sendJson(res, 500, { error: 'Faylni saqlashda xatolik' });
    });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/storage/files') {
    const bucket = query.get('bucket');
    const files = index.files.filter((f) => !bucket || f.bucket === bucket);
    return sendJson(res, 200, files);
  }

  const dl = pathname.match(/^\/api\/storage\/download\/([a-f0-9-]{36})$/);
  if (dl && req.method === 'GET') {
    const f = index.files.find((x) => x.id === dl[1]);
    if (!f) return sendJson(res, 404, { error: 'Fayl topilmadi' });
    const filePath = path.join(userDir(user.id), f.id + '.bin');
    res.writeHead(200, {
      'Content-Type': f.encrypted ? 'application/octet-stream' : f.mime,
      'Content-Length': fs.statSync(filePath).size,
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(f.name + (f.encrypted ? '.enc' : ''))}`,
      'X-Content-Type-Options': 'nosniff',
    });
    fs.createReadStream(filePath).pipe(res);
    return true;
  }

  const del = pathname.match(/^\/api\/storage\/files\/([a-f0-9-]{36})$/);
  if (del && req.method === 'DELETE') {
    const i = index.files.findIndex((x) => x.id === del[1]);
    if (i === -1) return sendJson(res, 404, { error: 'Fayl topilmadi' });
    const [f] = index.files.splice(i, 1);
    fs.rmSync(path.join(userDir(user.id), f.id + '.bin'), { force: true });
    saveIndex(user.id, index);
    return sendJson(res, 200, { ok: true });
  }

  return sendJson(res, 404, { error: 'Endpoint topilmadi' });
}

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------
const db = initDb();
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

const server = http.createServer(async (req, res) => {
  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch {
    res.writeHead(400);
    return res.end('Bad request');
  }
  const pathname = decodeURIComponent(url.pathname);
  const query = url.searchParams;

  try {
    if (pathname.startsWith('/api/')) {
      if (await handleCompatRoutes(db, req, res, pathname, query)) return;
      if (await handleUserAuthRoutes(db, req, res, pathname, query)) return;
      if (await handleBillingRoutes(db, req, res, pathname, query)) return;
      if (await handleStorageRoutes(db, req, res, pathname, query)) return;
      if (await handleAdminRoutes(db, req, res, pathname, query)) return;
      return sendJson(res, 404, { error: 'Endpoint topilmadi' });
    }
    if (serveStatic(req, res, pathname)) return;
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 — sahifa topilmadi');
  } catch (err) {
    console.error('Server xatosi:', err);
    if (!res.headersSent) sendJson(res, 500, { error: 'Ichki server xatosi' });
    else res.end();
  }
});

server.listen(PORT, HOST, () => {
  console.log(`BulutS3 ishga tushdi: http://localhost:${PORT}`);
  console.log(`  Bosh sahifa:  http://localhost:${PORT}/`);
  console.log(`  Kabinet:      http://localhost:${PORT}/dashboard`);
  console.log(`  Admin panel:  http://localhost:${PORT}/admin`);
});
