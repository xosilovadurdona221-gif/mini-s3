'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { OBJECTS_DIR } = require('../db');
const { generateId } = require('../crypto');
const { calculateUserQuota } = require('../pricing');
const { getAuthenticatedUser, sendJson, readJsonBody } = require('../auth');

const MAX_UPLOAD_BYTES = 500 * 1024 * 1024; // 500 MB single object limit
const THREE_DAYS_MS = 3 * 24 * 60 * 60 * 1000; // 3 kunlik bepul muddat

function isFreeTrialExpired(user, quota) {
  const hasPaidPlan = Number(quota.monthlyBytes || 0) > 0 || Number(quota.permanentBytes || 0) > 0;
  if (hasPaidPlan) return false;

  if (quota.bonusActive === false) return true;

  if (user.created_at) {
    const regTime = new Date(user.created_at).getTime();
    if (Number.isFinite(regTime) && Date.now() - regTime > THREE_DAYS_MS) {
      return true;
    }
  }
  return false;
}

async function handleStorageRoutes(db, req, res, pathname) {
  if (!pathname.startsWith('/api/storage')) return false;

  const user = getAuthenticatedUser(db, req);
  if (!user) {
    return sendJson(res, 401, { error: 'Avtorizatsiya talab qilinadi' });
  }

  // GET /api/storage/overview -> quota + buckets with per-bucket usage + all encrypted objects metadata
  if (req.method === 'GET' && pathname === '/api/storage/overview') {
    const quota = calculateUserQuota(db, user.id);
    const buckets = db
      .prepare(
        `SELECT b.id, b.encrypted_name, b.name_iv, b.encrypted_description, b.desc_iv,
                b.icon, b.color, b.created_at,
                COUNT(o.id) AS object_count,
                COALESCE(SUM(o.size_bytes), 0) AS used_bytes
         FROM buckets b
         LEFT JOIN objects o ON o.bucket_id = b.id AND o.user_id = b.user_id
         WHERE b.user_id = ?
         GROUP BY b.id
         ORDER BY b.created_at DESC`
      )
      .all(user.id);

    const objects = db
      .prepare(
        `SELECT id, bucket_id, encrypted_name, name_iv, encrypted_description, desc_iv,
                encrypted_mime, mime_iv, file_iv, size_bytes, ciphertext_bytes,
                checksum_sha256, created_at, updated_at
         FROM objects
         WHERE user_id = ?
         ORDER BY created_at DESC`
      )
      .all(user.id);

    return sendJson(res, 200, { quota, buckets, objects });
  }

  // POST /api/storage/buckets -> create a new encrypted bucket
  if (req.method === 'POST' && pathname === '/api/storage/buckets') {
    let body;
    try {
      body = await readJsonBody(req);
    } catch {
      return sendJson(res, 400, { error: "Noto'g'ri so'rov formati" });
    }

    const { encryptedName, nameIv, encryptedDescription, descIv, icon, color } = body;
    if (!encryptedName || !nameIv) {
      return sendJson(res, 400, { error: 'Bucket nomi shifrlangan holda yuborilishi kerak' });
    }

    const id = generateId();
    const now = new Date().toISOString();
    const safeIcon = String(icon || 'folder').slice(0, 32);
    const safeColor = /^#[0-9a-fA-F]{6}$/.test(color || '') ? color : '#6366f1';

    db.prepare(
      `INSERT INTO buckets
       (id, user_id, encrypted_name, name_iv, encrypted_description, desc_iv, icon, color, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      user.id,
      String(encryptedName),
      String(nameIv),
      encryptedDescription ? String(encryptedDescription) : null,
      descIv ? String(descIv) : null,
      safeIcon,
      safeColor,
      now
    );

    const bucket = db
      .prepare(
        `SELECT id, encrypted_name, name_iv, encrypted_description, desc_iv, icon, color, created_at
         FROM buckets WHERE id = ?`
      )
      .get(id);

    return sendJson(res, 201, {
      bucket: { ...bucket, object_count: 0, used_bytes: 0 },
    });
  }

  // PATCH /api/storage/buckets/:bucketId -> rename / update encrypted bucket metadata
  const bucketMatch = pathname.match(/^\/api\/storage\/buckets\/([a-zA-Z0-9-]+)$/);
  if (bucketMatch && req.method === 'PATCH') {
    const bucketId = bucketMatch[1];
    const existing = db
      .prepare('SELECT id FROM buckets WHERE id = ? AND user_id = ?')
      .get(bucketId, user.id);
    if (!existing) {
      return sendJson(res, 404, { error: 'Bucket topilmadi' });
    }

    let body;
    try {
      body = await readJsonBody(req);
    } catch {
      return sendJson(res, 400, { error: "Noto'g'ri so'rov formati" });
    }

    const { encryptedName, nameIv, encryptedDescription, descIv, icon, color } = body;
    if (!encryptedName || !nameIv) {
      return sendJson(res, 400, { error: 'Bucket nomi talab qilinadi' });
    }

    const safeIcon = String(icon || 'folder').slice(0, 32);
    const safeColor = /^#[0-9a-fA-F]{6}$/.test(color || '') ? color : '#6366f1';

    db.prepare(
      `UPDATE buckets
       SET encrypted_name = ?, name_iv = ?, encrypted_description = ?, desc_iv = ?, icon = ?, color = ?
       WHERE id = ? AND user_id = ?`
    ).run(
      String(encryptedName),
      String(nameIv),
      encryptedDescription ? String(encryptedDescription) : null,
      descIv ? String(descIv) : null,
      safeIcon,
      safeColor,
      bucketId,
      user.id
    );

    return sendJson(res, 200, { ok: true });
  }

  // DELETE /api/storage/buckets/:bucketId -> delete bucket and all encrypted blobs in it
  if (bucketMatch && req.method === 'DELETE') {
    const bucketId = bucketMatch[1];
    const existing = db
      .prepare('SELECT id FROM buckets WHERE id = ? AND user_id = ?')
      .get(bucketId, user.id);
    if (!existing) {
      return sendJson(res, 404, { error: 'Bucket topilmadi' });
    }

    const bucketObjects = db
      .prepare('SELECT storage_filename FROM objects WHERE bucket_id = ? AND user_id = ?')
      .all(bucketId, user.id);

    for (const obj of bucketObjects) {
      const filePath = path.join(OBJECTS_DIR, obj.storage_filename);
      try {
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      } catch {
        // Ignore cleanup errors for missing files
      }
    }

    db.prepare('DELETE FROM buckets WHERE id = ? AND user_id = ?').run(bucketId, user.id);
    const quota = calculateUserQuota(db, user.id);
    return sendJson(res, 200, { ok: true, quota });
  }

  // POST /api/storage/buckets/:bucketId/objects -> upload raw encrypted ciphertext binary
  const uploadMatch = pathname.match(/^\/api\/storage\/buckets\/([a-zA-Z0-9-]+)\/objects$/);
  if (uploadMatch && req.method === 'POST') {
    const bucketId = uploadMatch[1];
    const bucket = db
      .prepare('SELECT id FROM buckets WHERE id = ? AND user_id = ?')
      .get(bucketId, user.id);
    if (!bucket) {
      return sendJson(res, 404, { error: 'Bucket topilmadi' });
    }

    const quota = calculateUserQuota(db, user.id);

    // 1. 3 kunlik bepul muddat tekshiruvi
    if (isFreeTrialExpired(user, quota)) {
      return sendJson(res, 403, {
        error: "⏳ 3 kunlik bepul sinov muddatingiz tugadi! Kech qolganingiz sababli fayl qabul qilinmaydi. Davom etish uchun tarif sotib oling.",
        quota,
      });
    }

    const metaHeader = req.headers['x-object-meta'];
    if (!metaHeader) {
      return sendJson(res, 400, { error: 'Shifrlangan metadata yetishmayapti' });
    }

    let meta;
    try {
      const decoded = Buffer.from(String(metaHeader), 'base64').toString('utf8');
      meta = JSON.parse(decoded);
    } catch {
      return sendJson(res, 400, { error: "Metadata noto'g'ri formatda" });
    }

    const {
      encryptedName,
      nameIv,
      encryptedDescription,
      descIv,
      encryptedMime,
      mimeIv,
      fileIv,
      originalSize,
    } = meta;

    if (!encryptedName || !nameIv || !encryptedMime || !mimeIv || !fileIv) {
      return sendJson(res, 400, { error: "Majburiy shifrlash maydonlari to'liq emas" });
    }

    const reportedSize = Number(originalSize);
    if (!Number.isFinite(reportedSize) || reportedSize < 0) {
      return sendJson(res, 400, { error: "Fayl hajmi noto'g'ri" });
    }

    // 2. 500 MB dan katta faylni qabul qilmaslik
    if (reportedSize > MAX_UPLOAD_BYTES) {
      return sendJson(res, 413, {
        error: "❌ Fayl hajmi 500 MB dan katta! Tizim 500 MB dan katta fayllarni qabul qilmaydi.",
      });
    }

    if (reportedSize > quota.freeBytes) {
      return sendJson(res, 403, {
        error:
          "Bulut xotirangizda yetarli bo'sh joy mavjud emas. Yangi tarif sotib oling yoki eski fayllarni o'chiring.",
        quota,
      });
    }

    const objectId = generateId();
    const storageFilename = `${objectId}.enc`;
    const destPath = path.join(OBJECTS_DIR, storageFilename);

    const hash = crypto.createHash('sha256');
    let ciphertextBytes = 0;

    try {
      await new Promise((resolve, reject) => {
        const ws = fs.createWriteStream(destPath);
        let aborted = false;

        req.on('data', (chunk) => {
          if (aborted) return;
          ciphertextBytes += chunk.length;
          if (ciphertextBytes > MAX_UPLOAD_BYTES + 1024 * 64 || ciphertextBytes - 64 > quota.freeBytes) {
            aborted = true;
            ws.destroy();
            req.destroy();
            reject(new Error('QUOTA_OR_LIMIT_EXCEEDED'));
            return;
          }
          hash.update(chunk);
          ws.write(chunk);
        });

        req.on('end', () => {
          if (!aborted) ws.end();
        });

        req.on('error', (err) => {
          aborted = true;
          ws.destroy();
          reject(err);
        });

        ws.on('finish', resolve);
        ws.on('error', reject);
      });
    } catch (err) {
      try {
        if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
      } catch {
        // ignore
      }
      if (err.message === 'QUOTA_OR_LIMIT_EXCEEDED') {
        return sendJson(res, 403, { error: "Xotira kvotasi yoki 500 MB fayl hajmi chegarasidan oshib ketdi" });
      }
      return sendJson(res, 500, { error: 'Faylni saqlashda xatolik yuz berdi' });
    }

    // Actual accounted size = max(reportedSize, ciphertextBytes - 16) so quota cannot be spoofed
    const accountedSize = Math.max(reportedSize, Math.max(0, ciphertextBytes - 16));
    if (accountedSize > quota.freeBytes) {
      try {
        if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
      } catch {
        // ignore
      }
      return sendJson(res, 403, { error: "Bulut xotirangizda yetarli joy yo'q" });
    }

    const now = new Date().toISOString();
    const checksum = hash.digest('hex');

    db.prepare(
      `INSERT INTO objects
       (id, bucket_id, user_id, storage_filename, encrypted_name, name_iv,
        encrypted_description, desc_iv, encrypted_mime, mime_iv, file_iv,
        size_bytes, ciphertext_bytes, checksum_sha256, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      objectId,
      bucketId,
      user.id,
      storageFilename,
      String(encryptedName),
      String(nameIv),
      encryptedDescription ? String(encryptedDescription) : null,
      descIv ? String(descIv) : null,
      String(encryptedMime),
      String(mimeIv),
      String(fileIv),
      accountedSize,
      ciphertextBytes,
      checksum,
      now,
      now
    );

    const created = db
      .prepare(
        `SELECT id, bucket_id, encrypted_name, name_iv, encrypted_description, desc_iv,
                encrypted_mime, mime_iv, file_iv, size_bytes, ciphertext_bytes,
                checksum_sha256, created_at, updated_at
         FROM objects WHERE id = ?`
      )
      .get(objectId);

    const updatedQuota = calculateUserQuota(db, user.id);
    return sendJson(res, 201, { object: created, quota: updatedQuota });
  }

  // GET /api/storage/objects/:objectId/blob -> download raw encrypted blob (user owner ONLY)
  const blobMatch = pathname.match(/^\/api\/storage\/objects\/([a-zA-Z0-9-]+)\/blob$/);
  if (blobMatch && req.method === 'GET') {
    const objectId = blobMatch[1];
    const obj = db
      .prepare(
        'SELECT id, storage_filename, ciphertext_bytes FROM objects WHERE id = ? AND user_id = ?'
      )
      .get(objectId, user.id);

    if (!obj) {
      return sendJson(res, 404, { error: 'Obyekt topilmadi' });
    }

    const filePath = path.join(OBJECTS_DIR, obj.storage_filename);
    if (!fs.existsSync(filePath)) {
      return sendJson(res, 404, { error: 'Shifrlangan fayl diskda topilmadi' });
    }

    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': obj.ciphertext_bytes,
      'Cache-Control': 'no-store',
    });
    fs.createReadStream(filePath).pipe(res);
    return true;
  }

  // PATCH /api/storage/objects/:objectId -> update encrypted description/name or move bucket
  const objMatch = pathname.match(/^\/api\/storage\/objects\/([a-zA-Z0-9-]+)$/);
  if (objMatch && req.method === 'PATCH') {
    const objectId = objMatch[1];
    const obj = db
      .prepare('SELECT id, bucket_id FROM objects WHERE id = ? AND user_id = ?')
      .get(objectId, user.id);
    if (!obj) {
      return sendJson(res, 404, { error: 'Obyekt topilmadi' });
    }

    let body;
    try {
      body = await readJsonBody(req);
    } catch {
      return sendJson(res, 400, { error: "Noto'g'ri so'rov formati" });
    }

    let targetBucketId = obj.bucket_id;
    if (body.bucketId && body.bucketId !== obj.bucket_id) {
      const targetBucket = db
        .prepare('SELECT id FROM buckets WHERE id = ? AND user_id = ?')
        .get(body.bucketId, user.id);
      if (!targetBucket) {
        return sendJson(res, 404, { error: 'Tanlangan bucket topilmadi' });
      }
      targetBucketId = body.bucketId;
    }

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE objects
       SET bucket_id = ?,
           encrypted_name = COALESCE(?, encrypted_name),
           name_iv = COALESCE(?, name_iv),
           encrypted_description = ?,
           desc_iv = ?,
           updated_at = ?
       WHERE id = ? AND user_id = ?`
    ).run(
      targetBucketId,
      body.encryptedName ? String(body.encryptedName) : null,
      body.nameIv ? String(body.nameIv) : null,
      body.encryptedDescription ? String(body.encryptedDescription) : null,
      body.descIv ? String(body.descIv) : null,
      now,
      objectId,
      user.id
    );

    const updated = db
      .prepare(
        `SELECT id, bucket_id, encrypted_name, name_iv, encrypted_description, desc_iv,
                encrypted_mime, mime_iv, file_iv, size_bytes, ciphertext_bytes,
                checksum_sha256, created_at, updated_at
         FROM objects WHERE id = ?`
      )
      .get(objectId);

    return sendJson(res, 200, { object: updated });
  }

  // DELETE /api/storage/objects/:objectId
  if (objMatch && req.method === 'DELETE') {
    const objectId = objMatch[1];
    const obj = db
      .prepare('SELECT id, storage_filename FROM objects WHERE id = ? AND user_id = ?')
      .get(objectId, user.id);
    if (!obj) {
      return sendJson(res, 404, { error: 'Obyekt topilmadi' });
    }

    const filePath = path.join(OBJECTS_DIR, obj.storage_filename);
    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
      // ignore
    }

    db.prepare('DELETE FROM objects WHERE id = ? AND user_id = ?').run(objectId, user.id);
    const quota = calculateUserQuota(db, user.id);
    return sendJson(res, 200, { ok: true, quota });
  }

  return false;
}

module.exports = { handleStorageRoutes };