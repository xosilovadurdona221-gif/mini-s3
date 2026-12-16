'use strict';

const { verifyPassword } = require('../crypto');
const { calculateUserQuota } = require('../pricing');
const {
  ADMIN_COOKIE,
  clearSessionCookie,
  createAdminSession,
  getAuthenticatedAdmin,
  sendJson,
  readJsonBody,
} = require('../auth');

/**
 * Admin routes are strictly isolated from user storage data.
 * Admins can ONLY inspect user accounts, storage quotas, usage sizes,
 * plan purchases, and aggregate encrypted object counts.
 * Zero access to decryption keys, filenames, descriptions, or file blobs.
 */
async function handleAdminRoutes(db, req, res, pathname) {
  if (!pathname.startsWith('/api/admin')) return false;

  // Admin login
  if (req.method === 'POST' && pathname === '/api/admin/login') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch {
      return sendJson(res, 400, { error: "Noto'g'ri so'rov formati" });
    }

    const username = String(body.username || '').trim();
    const password = String(body.password || '');

    const admin = db
      .prepare('SELECT id, username, password_hash, full_name, created_at FROM admins WHERE username = ?')
      .get(username);

    if (!admin || !verifyPassword(password, admin.password_hash)) {
      return sendJson(res, 401, { error: "Administrator login yoki paroli noto'g'ri" });
    }

    createAdminSession(db, res, admin.id);
    return sendJson(res, 200, {
      admin: {
        id: admin.id,
        username: admin.username,
        fullName: admin.full_name,
      },
    });
  }

  // Admin logout
  if (req.method === 'POST' && pathname === '/api/admin/logout') {
    const admin = getAuthenticatedAdmin(db, req);
    if (admin) {
      db.prepare('DELETE FROM admin_sessions WHERE token = ?').run(admin.sessionToken);
    }
    clearSessionCookie(res, ADMIN_COOKIE);
    return sendJson(res, 200, { ok: true });
  }

  // Check admin session
  const admin = getAuthenticatedAdmin(db, req);
  if (!admin) {
    return sendJson(res, 401, { error: 'Administrator avtorizatsiyasi talab qilinadi' });
  }

  if (req.method === 'GET' && pathname === '/api/admin/me') {
    return sendJson(res, 200, {
      admin: {
        id: admin.id,
        username: admin.username,
        fullName: admin.full_name,
      },
    });
  }

  // Admin overview: platform metrics + every registered user's storage quota & usage
  if (req.method === 'GET' && pathname === '/api/admin/overview') {
    const users = db
      .prepare(
        `SELECT id, username, email, accepted_privacy, privacy_accepted_at,
                bonus_bytes, bonus_expires_at, created_at
         FROM users
         ORDER BY created_at DESC`
      )
      .all();

    let totalAllocatedBytes = 0;
    let totalBonusBytes = 0;
    let totalMonthlyBytes = 0;
    let totalPermanentBytes = 0;
    let totalUsedBytes = 0;
    let totalEncryptedObjects = 0;
    let totalBuckets = 0;
    let totalRevenueUsd = 0;
    let monthlyRevenueUsd = 0;
    let permanentRevenueUsd = 0;

    const userSummaries = users.map((u) => {
      const q = calculateUserQuota(db, u.id);
      totalAllocatedBytes += q.totalBytes;
      totalBonusBytes += q.bonusBytes;
      totalMonthlyBytes += q.monthlyBytes;
      totalPermanentBytes += q.permanentBytes;
      totalUsedBytes += q.usedBytes;
      totalEncryptedObjects += q.objectCount;
      totalBuckets += q.bucketCount;
      totalRevenueUsd += q.totalSpentUsd;

      for (const p of q.purchases) {
        if (p.plan_type === 'monthly') monthlyRevenueUsd += Number(p.price_usd);
        else permanentRevenueUsd += Number(p.price_usd);
      }

      return {
        id: u.id,
        username: u.username,
        email: u.email,
        acceptedPrivacy: Boolean(u.accepted_privacy),
        privacyAcceptedAt: u.privacy_accepted_at,
        createdAt: u.created_at,
        storage: {
          bonusActive: q.bonusActive,
          bonusBytes: q.bonusBytes,
          bonusExpiresAt: q.bonusExpiresAt,
          bonusDaysRemaining: q.bonusDaysRemaining,
          monthlyBytes: q.monthlyBytes,
          permanentBytes: q.permanentBytes,
          totalBytes: q.totalBytes,
          usedBytes: q.usedBytes,
          freeBytes: q.freeBytes,
          usedPercent: q.usedPercent,
          bucketCount: q.bucketCount,
          objectCount: q.objectCount,
          totalSpentUsd: q.totalSpentUsd,
          activePlansCount: q.activePlans.length,
        },
      };
    });

    const recentPurchases = db
      .prepare(
        `SELECT sp.id, sp.plan_label, sp.plan_type, sp.storage_bytes, sp.price_usd,
                sp.payment_method, sp.card_last4, sp.purchased_at, sp.expires_at,
                u.username, u.email
         FROM storage_purchases sp
         JOIN users u ON u.id = sp.user_id
         ORDER BY sp.purchased_at DESC
         LIMIT 25`
      )
      .all();

    return sendJson(res, 200, {
      admin: {
        id: admin.id,
        username: admin.username,
        fullName: admin.full_name,
      },
      privacyGuarantee: {
        encryptionAlgorithm: 'AES-256-GCM (End-to-End Zero-Knowledge)',
        adminFileAccess: false,
        note: "Foydalanuvchi fayllari, nomlari va tavsiflari brauzerda shifrlanadi. Administrator faqat xotira hajmi va tarif statistikasini ko'ra oladi.",
      },
      stats: {
        totalUsers: users.length,
        totalAllocatedBytes,
        totalBonusBytes,
        totalMonthlyBytes,
        totalPermanentBytes,
        totalUsedBytes,
        totalFreeBytes: Math.max(0, totalAllocatedBytes - totalUsedBytes),
        totalEncryptedObjects,
        totalBuckets,
        totalRevenueUsd: Number(totalRevenueUsd.toFixed(2)),
        monthlyRevenueUsd: Number(monthlyRevenueUsd.toFixed(2)),
        permanentRevenueUsd: Number(permanentRevenueUsd.toFixed(2)),
      },
      users: userSummaries,
      recentPurchases,
    });
  }

  // Detailed storage report for one user (NO file contents, NO filenames, NO descriptions!)
  const userDetailMatch = pathname.match(/^\/api\/admin\/users\/(\d+)$/);
  if (userDetailMatch && req.method === 'GET') {
    const userId = Number(userDetailMatch[1]);
    const user = db
      .prepare(
        `SELECT id, username, email, accepted_privacy, privacy_accepted_at,
                bonus_bytes, bonus_expires_at, created_at
         FROM users WHERE id = ?`
      )
      .get(userId);

    if (!user) {
      return sendJson(res, 404, { error: 'Foydalanuvchi topilmadi' });
    }

    const quota = calculateUserQuota(db, user.id);

    // Return ONLY opaque encrypted object telemetry (ID, size, checksum, date) — zero plaintext!
    const encryptedTelemetry = db
      .prepare(
        `SELECT id, size_bytes, ciphertext_bytes, checksum_sha256, created_at
         FROM objects
         WHERE user_id = ?
         ORDER BY created_at DESC
         LIMIT 50`
      )
      .all(user.id);

    return sendJson(res, 200, {
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        acceptedPrivacy: Boolean(user.accepted_privacy),
        privacyAcceptedAt: user.privacy_accepted_at,
        createdAt: user.created_at,
      },
      quota,
      encryptedTelemetry,
    });
  }

  return false;
}

module.exports = { handleAdminRoutes };
