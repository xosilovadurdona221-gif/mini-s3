'use strict';

const { generateToken } = require('./crypto');

const USER_COOKIE = 'buluts3_user_session';
const ADMIN_COOKIE = 'buluts3_admin_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

function parseCookies(req) {
  const header = req.headers.cookie;
  const cookies = {};
  if (!header) return cookies;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    cookies[key] = decodeURIComponent(val);
  }
  return cookies;
}

function setSessionCookie(res, cookieName, token, maxAgeSeconds) {
  const cookie = `${cookieName}=${encodeURIComponent(
    token
  )}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}`;
  const existing = res.getHeader('Set-Cookie');
  if (!existing) {
    res.setHeader('Set-Cookie', cookie);
  } else if (Array.isArray(existing)) {
    res.setHeader('Set-Cookie', [...existing, cookie]);
  } else {
    res.setHeader('Set-Cookie', [existing, cookie]);
  }
}

function clearSessionCookie(res, cookieName) {
  setSessionCookie(res, cookieName, '', 0);
}

function createUserSession(db, res, userId) {
  const token = generateToken(32);
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_TTL_MS);
  db.prepare(
    'INSERT INTO user_sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)'
  ).run(token, userId, now.toISOString(), expires.toISOString());
  setSessionCookie(res, USER_COOKIE, token, Math.floor(SESSION_TTL_MS / 1000));
  return token;
}

function createAdminSession(db, res, adminId) {
  const token = generateToken(32);
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_TTL_MS);
  db.prepare(
    'INSERT INTO admin_sessions (token, admin_id, created_at, expires_at) VALUES (?, ?, ?, ?)'
  ).run(token, adminId, now.toISOString(), expires.toISOString());
  setSessionCookie(res, ADMIN_COOKIE, token, Math.floor(SESSION_TTL_MS / 1000));
  return token;
}

function getAuthenticatedUser(db, req) {
  const cookies = parseCookies(req);
  const token = cookies[USER_COOKIE];
  if (!token) return null;

  const row = db
    .prepare(
      `SELECT u.id, u.email, u.username, u.enc_salt, u.wrapped_vault_key, u.wrap_iv,
              u.bonus_bytes, u.bonus_expires_at, u.bonus_notice_seen, u.created_at,
              s.expires_at AS session_expires_at
       FROM user_sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token = ?`
    )
    .get(token);

  if (!row) return null;
  if (row.session_expires_at <= new Date().toISOString()) {
    db.prepare('DELETE FROM user_sessions WHERE token = ?').run(token);
    return null;
  }
  return { ...row, sessionToken: token };
}

function getAuthenticatedAdmin(db, req) {
  const cookies = parseCookies(req);
  const token = cookies[ADMIN_COOKIE];
  if (!token) return null;

  const row = db
    .prepare(
      `SELECT a.id, a.username, a.full_name, a.created_at, s.expires_at AS session_expires_at
       FROM admin_sessions s
       JOIN admins a ON a.id = s.admin_id
       WHERE s.token = ?`
    )
    .get(token);

  if (!row) return null;
  if (row.session_expires_at <= new Date().toISOString()) {
    db.prepare('DELETE FROM admin_sessions WHERE token = ?').run(token);
    return null;
  }
  return { ...row, sessionToken: token };
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
  return true;
}

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new Error('PAYLOAD_TOO_LARGE'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', reject);
  });
}

module.exports = {
  USER_COOKIE,
  ADMIN_COOKIE,
  parseCookies,
  clearSessionCookie,
  createUserSession,
  createAdminSession,
  getAuthenticatedUser,
  getAuthenticatedAdmin,
  sendJson,
  readJsonBody,
};
