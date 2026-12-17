'use strict';

const {
  hashPassword,
  verifyPassword,
  validatePasswordStrength,
  validateEmail,
  validateUsername,
} = require('../crypto');
const { BONUS_BYTES, BONUS_DAYS, calculateUserQuota } = require('../pricing');
const { getServerCapacity } = require('../db');
const {
  USER_COOKIE,
  clearSessionCookie,
  createUserSession,
  getAuthenticatedUser,
  sendJson,
  readJsonBody,
} = require('../auth');

async function handleUserAuthRoutes(db, req, res, pathname, query) {
  // Check username availability in real time
  if (req.method === 'GET' && pathname === '/api/auth/check-username') {
    const username = (query.get('username') || '').trim();
    if (!validateUsername(username)) {
      return sendJson(res, 200, {
        available: false,
        reason: "Login 3-32 belgi bo'lishi va faqat harf, raqam, _, ., - belgilardan iborat bo'lishi kerak",
      });
    }
    const existing = db
      .prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?)')
      .get(username);
    return sendJson(res, 200, {
      available: !existing,
      reason: existing ? 'Bu login allaqachon band qilingan' : "Bu login bo'sh!",
    });
  }

  // Register a new user
  if (req.method === 'POST' && pathname === '/api/auth/register') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch {
      return sendJson(res, 400, { error: "Noto'g'ri so'rov formati" });
    }

    const email = String(body.email || '').trim().toLowerCase();
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    const acceptedPrivacy = Boolean(body.acceptedPrivacy);
    const encSalt = String(body.encSalt || '');
    const wrappedVaultKey = String(body.wrappedVaultKey || '');
    const wrapIv = String(body.wrapIv || '');

    if (!validateEmail(email)) {
      return sendJson(res, 400, { error: "Yaroqli email manzilini kiriting" });
    }

    if (!validateUsername(username)) {
      return sendJson(res, 400, {
        error: "Login 3-32 belgi (harf, raqam, _, ., -) bo'lishi kerak",
      });
    }

    const pwdCheck = validatePasswordStrength(password);
    if (!pwdCheck.valid) {
      return sendJson(res, 400, {
        error: pwdCheck.errors[0],
        details: pwdCheck.errors,
      });
    }

    if (!acceptedPrivacy) {
      return sendJson(res, 400, {
        error: "Ro'yxatdan o'tish uchun Maxfiylik siyosati va foydalanish shartlariga rozilik bildiring",
      });
    }

    if (!encSalt || !wrappedVaultKey || !wrapIv) {
      return sendJson(res, 400, {
        error: 'Shifrlash kaliti yaratilmadi. Qayta urinib ko\'ring.',
      });
    }

    const dupUser = db
      .prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?)')
      .get(username);
    if (dupUser) {
      return sendJson(res, 409, {
        error: 'Bu login bazada mavjud. Boshqa login tanlang.',
      });
    }

    const dupEmail = db
      .prepare('SELECT id FROM users WHERE LOWER(email) = LOWER(?)')
      .get(email);
    if (dupEmail) {
      return sendJson(res, 409, {
        error: "Bu email bilan allaqachon ro'yxatdan o'tilgan.",
      });
    }

    // 500 MB bonus uchun serverda joy bormi?
    const capBefore = getServerCapacity(db);
    if (capBefore.freeBytes < BONUS_BYTES) {
      return sendJson(res, 507, {
        error: "Serverda yangi foydalanuvchi uchun 500 MB bo'sh joy qolmadi. Keyinroq urinib ko'ring.",
      });
    }

    const now = new Date();
    const bonusExpires = new Date(now.getTime() + BONUS_DAYS * 24 * 60 * 60 * 1000);
    const passwordHash = hashPassword(password);

    const result = db
      .prepare(
        `INSERT INTO users
         (email, username, password_hash, enc_salt, wrapped_vault_key, wrap_iv,
          accepted_privacy, privacy_accepted_at, bonus_bytes, bonus_expires_at, bonus_notice_seen, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, 0, ?)`
      )
      .run(
        email,
        username,
        passwordHash,
        encSalt,
        wrappedVaultKey,
        wrapIv,
        now.toISOString(),
        BONUS_BYTES,
        bonusExpires.toISOString(),
        now.toISOString()
      );

    const userId = Number(result.lastInsertRowid);

    // Bonusni server xotirasidan ayirish va jurnalga yozish
    const capAfter = getServerCapacity(db);
    db.prepare(
      `INSERT INTO bonus_ledger (user_id, bytes, server_free_before, server_free_after, created_at)
       VALUES (?, ?, ?, ?, ?)`
    ).run(userId, BONUS_BYTES, capBefore.freeBytes, capAfter.freeBytes, now.toISOString());
    const MBf = (b) => (b / 1024 / 1024).toFixed(0);
    console.log(
      `[BONUS] ${username}: -${MBf(BONUS_BYTES)} MB | server bo'sh joyi ${MBf(capBefore.freeBytes)} MB -> ${MBf(capAfter.freeBytes)} MB`
    );

    createUserSession(db, res, userId);

    const quota = calculateUserQuota(db, userId);

    return sendJson(res, 201, {
      message: "Tabriklaymiz! Siz muvaffaqiyatli ro'yxatdan o'tdingiz va 1 oy muddatga 500 MB bepul bulut xotirasi bonus sifatida berildi!",
      user: {
        id: userId,
        email,
        username,
        encSalt,
        wrappedVaultKey,
        wrapIv,
        bonusNoticeSeen: false,
        createdAt: now.toISOString(),
      },
      quota,
    });
  }

  // Login user (accepts login by username OR email)
  if (req.method === 'POST' && pathname === '/api/auth/login') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch {
      return sendJson(res, 400, { error: "Noto'g'ri so'rov formati" });
    }

    const identifier = String(body.identifier || body.username || '').trim();
    const password = String(body.password || '');

    if (!identifier || !password) {
      return sendJson(res, 400, { error: 'Login/email va parolni kiriting' });
    }

    const user = db
      .prepare(
        `SELECT id, email, username, password_hash, enc_salt, wrapped_vault_key, wrap_iv,
                bonus_bytes, bonus_expires_at, bonus_notice_seen, created_at
         FROM users
         WHERE LOWER(username) = LOWER(?) OR LOWER(email) = LOWER(?)`
      )
      .get(identifier, identifier);

    if (!user || !verifyPassword(password, user.password_hash)) {
      return sendJson(res, 401, { error: "Login/email yoki parol noto'g'ri" });
    }

    createUserSession(db, res, user.id);
    const quota = calculateUserQuota(db, user.id);

    return sendJson(res, 200, {
      user: {
        id: user.id,
        email: user.email,
        username: user.username,
        encSalt: user.enc_salt,
        wrappedVaultKey: user.wrapped_vault_key,
        wrapIv: user.wrap_iv,
        bonusNoticeSeen: Boolean(user.bonus_notice_seen),
        createdAt: user.created_at,
      },
      quota,
    });
  }

  // Logout
  if (req.method === 'POST' && pathname === '/api/auth/logout') {
    const user = getAuthenticatedUser(db, req);
    if (user) {
      db.prepare('DELETE FROM user_sessions WHERE token = ?').run(user.sessionToken);
    }
    clearSessionCookie(res, USER_COOKIE);
    return sendJson(res, 200, { ok: true });
  }

  // Current authenticated user + vault wrapping params + quota
  if (req.method === 'GET' && pathname === '/api/auth/me') {
    const user = getAuthenticatedUser(db, req);
    if (!user) {
      return sendJson(res, 401, { error: 'Avtorizatsiya talab qilinadi' });
    }
    const quota = calculateUserQuota(db, user.id);
    return sendJson(res, 200, {
      user: {
        id: user.id,
        email: user.email,
        username: user.username,
        encSalt: user.enc_salt,
        wrappedVaultKey: user.wrapped_vault_key,
        wrapIv: user.wrap_iv,
        bonusNoticeSeen: Boolean(user.bonus_notice_seen),
        createdAt: user.created_at,
      },
      quota,
    });
  }

  // Mark 500MB welcome bonus notice as acknowledged
  if (req.method === 'POST' && pathname === '/api/auth/ack-bonus') {
    const user = getAuthenticatedUser(db, req);
    if (!user) {
      return sendJson(res, 401, { error: 'Avtorizatsiya talab qilinadi' });
    }
    db.prepare('UPDATE users SET bonus_notice_seen = 1 WHERE id = ?').run(user.id);
    return sendJson(res, 200, { ok: true });
  }

  return false;
}

module.exports = { handleUserAuthRoutes };
