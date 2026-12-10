'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');

const { initDb, DEFAULT_ADMIN_USERNAME } = require('./src/db');
const { sendJson } = require('./src/auth');
const { handleUserAuthRoutes } = require('./src/routes/userAuth');
const { handleStorageRoutes } = require('./src/routes/storage');
const { handleBillingRoutes } = require('./src/routes/billing');
const { handleAdminRoutes } = require('./src/routes/admin');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

const db = initDb();

function serveFile(res, filePath) {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Sahifa topilmadi');
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'no-referrer',
  });
  fs.createReadStream(filePath).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = parsedUrl.pathname;
    const query = parsedUrl.searchParams;

    // API routing
    if (pathname.startsWith('/api/')) {
      const handled =
        (await handleUserAuthRoutes(db, req, res, pathname, query)) ||
        (await handleStorageRoutes(db, req, res, pathname)) ||
        (await handleBillingRoutes(db, req, res, pathname)) ||
        (await handleAdminRoutes(db, req, res, pathname));

      if (!handled && !res.headersSent) {
        sendJson(res, 404, { error: 'API manzili topilmadi' });
      }
      return;
    }

    // Page routes (Admin portal is strictly separate at /admin)
    if (pathname === '/' || pathname === '/index.html') {
      return serveFile(res, path.join(PUBLIC_DIR, 'index.html'));
    }
    if (pathname === '/dashboard' || pathname === '/dashboard.html') {
      return serveFile(res, path.join(PUBLIC_DIR, 'dashboard.html'));
    }
    if (pathname === '/admin' || pathname === '/admin/' || pathname === '/admin.html') {
      return serveFile(res, path.join(PUBLIC_DIR, 'admin.html'));
    }

    // Static assets inside /public (prevent directory traversal)
    const normalized = path.normalize(pathname).replace(/^(\.\.[/\\])+/, '');
    const assetPath = path.join(PUBLIC_DIR, normalized);
    if (assetPath.startsWith(PUBLIC_DIR) && fs.existsSync(assetPath) && fs.statSync(assetPath).isFile()) {
      return serveFile(res, assetPath);
    }

    res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<h1>404 — Sahifa topilmadi</h1><p><a href="/">Bosh sahifaga qaytish</a></p>');
  } catch (err) {
    console.error('[BulutS3 Server Error]', err);
    if (!res.headersSent) {
      sendJson(res, 500, { error: 'Ichki server xatoligi yuz berdi' });
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`\n🚀 BulutS3 Cloud Storage server ishga tushdi!`);
  console.log(`   Foydalanuvchi sahifasi : http://${HOST}:${PORT}`);
  console.log(`   Foydalanuvchi kabineti : http://${HOST}:${PORT}/dashboard`);
  console.log(`   Alohida Admin Panel    : http://${HOST}:${PORT}/admin (login: ${DEFAULT_ADMIN_USERNAME})\n`);
});
