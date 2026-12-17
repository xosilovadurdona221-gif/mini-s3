'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { hashPassword } = require('./crypto');

const DATA_DIR = path.join(__dirname, '..', 'data');
const OBJECTS_DIR = path.join(DATA_DIR, 'objects');
const DB_PATH = path.join(DATA_DIR, 'buluts3.db');

// Default pre-configured Admin credentials (also overridable via env)
const DEFAULT_ADMIN_USERNAME = process.env.ADMIN_USERNAME || 'admin';
const DEFAULT_ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'Admin@BulutS3!2026';

// Serverning umumiy xotira sig'imi (MB). O'zgartirish: SERVER_CAPACITY_MB=20480 node server.js
const SERVER_CAPACITY_BYTES = (Number(process.env.SERVER_CAPACITY_MB) || 10240) * 1024 * 1024;

let dbInstance = null;

function initDb() {
  if (dbInstance) return dbInstance;

  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(OBJECTS_DIR, { recursive: true });

  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      enc_salt TEXT NOT NULL,
      wrapped_vault_key TEXT NOT NULL,
      wrap_iv TEXT NOT NULL,
      accepted_privacy INTEGER NOT NULL DEFAULT 1,
      privacy_accepted_at TEXT NOT NULL,
      bonus_bytes INTEGER NOT NULL,
      bonus_expires_at TEXT NOT NULL,
      bonus_notice_seen INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS admins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      full_name TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS admin_sessions (
      token TEXT PRIMARY KEY,
      admin_id INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      FOREIGN KEY (admin_id) REFERENCES admins(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS buckets (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      encrypted_name TEXT NOT NULL,
      name_iv TEXT NOT NULL,
      encrypted_description TEXT,
      desc_iv TEXT,
      icon TEXT NOT NULL DEFAULT 'folder',
      color TEXT NOT NULL DEFAULT '#6366f1',
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS objects (
      id TEXT PRIMARY KEY,
      bucket_id TEXT NOT NULL,
      user_id INTEGER NOT NULL,
      storage_filename TEXT NOT NULL UNIQUE,
      encrypted_name TEXT NOT NULL,
      name_iv TEXT NOT NULL,
      encrypted_description TEXT,
      desc_iv TEXT,
      encrypted_mime TEXT NOT NULL,
      mime_iv TEXT NOT NULL,
      file_iv TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      ciphertext_bytes INTEGER NOT NULL,
      checksum_sha256 TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (bucket_id) REFERENCES buckets(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS storage_purchases (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      plan_id TEXT NOT NULL,
      plan_type TEXT NOT NULL,
      plan_label TEXT NOT NULL,
      storage_bytes INTEGER NOT NULL,
      price_usd REAL NOT NULL,
      payment_method TEXT NOT NULL,
      card_last4 TEXT,
      purchased_at TEXT NOT NULL,
      expires_at TEXT,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    -- Har bir yangi foydalanuvchiga berilgan 500 MB bonus server xotirasidan
    -- qancha ayirilganini qayd etuvchi jurnal (ledger)
    CREATE TABLE IF NOT EXISTS bonus_ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      bytes INTEGER NOT NULL,
      server_free_before INTEGER NOT NULL,
      server_free_after INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_buckets_user ON buckets(user_id);
    CREATE INDEX IF NOT EXISTS idx_objects_user ON objects(user_id);
    CREATE INDEX IF NOT EXISTS idx_objects_bucket ON objects(bucket_id);
    CREATE INDEX IF NOT EXISTS idx_purchases_user ON storage_purchases(user_id);
  `);

  // Seed default admin if not present
  const existingAdmin = db
    .prepare('SELECT id FROM admins WHERE username = ?')
    .get(DEFAULT_ADMIN_USERNAME);

  if (!existingAdmin) {
    db.prepare(
      'INSERT INTO admins (username, password_hash, full_name, created_at) VALUES (?, ?, ?, ?)'
    ).run(
      DEFAULT_ADMIN_USERNAME,
      hashPassword(DEFAULT_ADMIN_PASSWORD),
      'Tizim Administratori',
      new Date().toISOString()
    );
  }

  // Jurnal paydo bo'lishidan oldin ro'yxatdan o'tgan foydalanuvchilar uchun yozuvlarni tiklash
  const missing = db
    .prepare(
      `SELECT id, bonus_bytes, created_at FROM users
       WHERE id NOT IN (SELECT user_id FROM bonus_ledger) ORDER BY created_at`
    )
    .all();
  if (missing.length) {
    const already = Number(
      db.prepare('SELECT COALESCE(SUM(bytes),0) AS s FROM bonus_ledger').get().s
    );
    let free = SERVER_CAPACITY_BYTES - already;
    for (const u of missing) {
      const after = free - Number(u.bonus_bytes);
      db.prepare(
        `INSERT INTO bonus_ledger (user_id, bytes, server_free_before, server_free_after, created_at)
         VALUES (?, ?, ?, ?, ?)`
      ).run(u.id, u.bonus_bytes, free, after, u.created_at);
      free = after;
    }
  }

  dbInstance = db;
  return db;
}

/**
 * Server xotirasining joriy taqsimoti.
 *  bo'sh joy = umumiy sig'im − faol bonuslar − faol pullik tariflar
 * Muddati tugagan bonus/tarif avtomatik ravishda serverga qaytariladi.
 */
function getServerCapacity(db) {
  const nowIso = new Date().toISOString();
  const bonus = db
    .prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(bonus_bytes),0) AS s
       FROM users WHERE bonus_expires_at > ?`
    )
    .get(nowIso);
  const plans = db
    .prepare(
      `SELECT COALESCE(SUM(storage_bytes),0) AS s FROM storage_purchases
       WHERE plan_type = 'permanent' OR expires_at > ?`
    )
    .get(nowIso);
  const totalBytes = SERVER_CAPACITY_BYTES;
  const bonusBytes = Number(bonus.s);
  const planBytes = Number(plans.s);
  return {
    totalBytes,
    activeBonusUsers: Number(bonus.n),
    bonusBytes,
    planBytes,
    freeBytes: totalBytes - bonusBytes - planBytes,
  };
}

module.exports = {
  initDb,
  getServerCapacity,
  SERVER_CAPACITY_BYTES,
  DATA_DIR,
  OBJECTS_DIR,
  DB_PATH,
  DEFAULT_ADMIN_USERNAME,
  DEFAULT_ADMIN_PASSWORD,
};
